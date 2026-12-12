import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import {
  fingerprintOf,
  PublicationRejectedError,
  type PublishInput,
  publishDraft,
  sanitizePublicContent,
} from '../src/host/publisher.ts'
import { readPublication, writeIdentity } from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-publish-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

interface FakeIssue {
  number: number
  title: string
  body: string
  state: string
  labels: string[]
  author: { login: string }
  comments: string[]
}

interface RecordedCall {
  args: readonly string[]
  env?: NodeJS.ProcessEnv
}

/** A stateful `gh` stub with the exact commands the publisher uses. */
class FakeGithub {
  issues: FakeIssue[] = []
  calls: RecordedCall[] = []
  private next = 1
  readonly runner: CommandRunner = {
    run: (command, args, options) => {
      this.calls.push({ args, ...(options?.env === undefined ? {} : { env: options.env }) })
      if (command !== 'gh') return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not gh' })
      return Promise.resolve(this.handle(args))
    },
  }

  private addIssue(title: string, body: string, labels: string[]): FakeIssue {
    const issue: FakeIssue = {
      number: this.next,
      title,
      body,
      state: 'OPEN',
      labels,
      author: { login: 'dsh-agent[bot]' },
      comments: [],
    }
    this.next += 1
    this.issues.push(issue)
    return issue
  }

  private handle(args: readonly string[]): {
    exitCode: number
    stdout: string
    stderr: string
  } {
    const [area, action] = args
    if (area === 'issue' && action === 'list') {
      const label = args[args.indexOf('--label') + 1] ?? ''
      const items = this.issues
        .filter((issue) => issue.labels.includes(label))
        .map((issue) => ({
          number: issue.number,
          title: issue.title,
          body: issue.body,
          state: issue.state,
          labels: issue.labels.map((name) => ({ name })),
          author: issue.author,
        }))
      return { exitCode: 0, stdout: JSON.stringify(items), stderr: '' }
    }
    if (area === 'issue' && action === 'create') {
      const title = args[args.indexOf('--title') + 1] ?? ''
      const body = args[args.indexOf('--body') + 1] ?? ''
      const labels: string[] = []
      for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--label') labels.push(args[index + 1] ?? '')
      }
      const issue = this.addIssue(
        title,
        body,
        labels.filter((label) => label !== ''),
      )
      return {
        exitCode: 0,
        stdout: `https://github.com/owner/name/issues/${String(issue.number)}\n`,
        stderr: '',
      }
    }
    if (area === 'issue' && action === 'comment') {
      const number = Number(args[2])
      const body = args[args.indexOf('--body') + 1] ?? ''
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      issue.comments.push(body)
      return {
        exitCode: 0,
        stdout: `https://github.com/owner/name/issues/${String(number)}#issuecomment-1\n`,
        stderr: '',
      }
    }
    if (area === 'issue' && action === 'reopen') {
      const issue = this.issues.find((entry) => entry.number === Number(args[2]))
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      issue.state = 'OPEN'
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (area === 'issue' && action === 'view') {
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      const fields = args[args.indexOf('--json') + 1] ?? ''
      if (fields.includes('comments')) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            number: issue.number,
            state: issue.state,
            comments: issue.comments.map((body) => ({ body })),
          }),
          stderr: '',
        }
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          number: issue.number,
          title: issue.title,
          body: issue.body,
          state: issue.state,
          labels: issue.labels.map((name) => ({ name })),
          author: issue.author,
        }),
        stderr: '',
      }
    }
    return { exitCode: 1, stdout: '', stderr: `unsupported ${args.join(' ')}` }
  }
}

async function setup(): Promise<{
  root: string
  github: FakeGithub
  config: PublishInput['config']
}> {
  const root = await tempRoot()
  await writeIdentity(root, {
    appLogin: 'dsh-agent[bot]',
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
  })
  const config = parseBacklogConfig(undefined, root)
  return { root, github: new FakeGithub(), config }
}

function input(
  root: string,
  github: FakeGithub,
  config: PublishInput['config'],
  overrides: Partial<PublishInput> = {},
): PublishInput {
  return {
    root,
    config,
    jobId: 'exploratory',
    title: 'Slow checkout',
    body: 'The checkout takes 40 seconds on a warm cache.',
    labels: ['priority:P2'],
    occurrence: 'window-1',
    runId: 'run-1',
    token: 'ghs_app',
    gh: github.runner,
    ...overrides,
  }
}

const callsOf = (github: FakeGithub, area: string, action: string): string[][] =>
  github.calls
    .filter((call) => call.args[0] === area && call.args[1] === action)
    .map((call) => [...call.args])

describe('issue publisher', () => {
  it('creates one app-authored issue with the configured labels and a hidden fingerprint', async () => {
    const { root, github, config } = await setup()
    const result = await publishDraft(input(root, github, config))
    expect(result).toMatchObject({ action: 'created', issue: 1 })
    const creates = callsOf(github, 'issue', 'create')
    expect(creates).toHaveLength(1)
    const create = creates[0] ?? []
    expect(create).toContain('--title')
    expect(create).toContain('Slow checkout')
    expect(create).toContain('exploratory testing')
    expect(create).toContain('priority:P2')
    expect(create).not.toContain('approved for work')
    const body = create[create.indexOf('--body') + 1] ?? ''
    expect(body).toContain(
      `<!-- dsh-studio:backlog job=exploratory fingerprint=${fingerprintOf('exploratory', 'Slow checkout')} -->`,
    )
    expect(github.calls.every((call) => call.env?.GH_TOKEN === 'ghs_app')).toBe(true)
    expect(callsOf(github, 'issue', 'edit')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'delete')).toHaveLength(0)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      findings: { [fingerprintOf('exploratory', 'Slow checkout')]: { issue: 1 } },
      runs: { 'run-1': 1 },
    })
  })

  it('adds one comment on a repeat and never a second issue', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config))
    const repeat = await publishDraft(
      input(root, github, config, {
        body: 'The same checkout is still slow after the warm-up change.',
        occurrence: 'window-2',
      }),
    )
    expect(repeat).toMatchObject({ action: 'commented', issue: 1 })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]?.comments[0]).toContain(
      '<!-- dsh-studio:backlog-comment job=exploratory',
    )
  })

  it('reopens a closed recurrence with one comment', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config))
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    issue.state = 'CLOSED'
    const recurrence = await publishDraft(
      input(root, github, config, { occurrence: 'window-3', runId: 'run-3' }),
    )
    expect(recurrence).toMatchObject({ action: 'reopened', issue: 1 })
    const order = github.calls
      .filter(
        (call) => call.args[0] === 'issue' && ['reopen', 'comment'].includes(call.args[1] ?? ''),
      )
      .map((call) => call.args[1])
    expect(order).toEqual(['reopen', 'comment'])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toHaveLength(1)
  })

  it('keeps the per-job cap and sends no second create', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config, { cap: 1 }))
    const overflow = await publishDraft(
      input(root, github, config, {
        title: 'Slow test suite',
        body: 'A separate finding in the same run.',
        cap: 1,
      }),
    )
    expect(overflow.action).toBe('capped')
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })

  it('sends no second comment on a replay of the same occurrence', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config))
    const replay = await publishDraft(input(root, github, config))
    expect(replay).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
  })

  it('rejects private content by rule before any GitHub call', async () => {
    const { root, github, config } = await setup()
    const secret = ['ghp_', 'A'.repeat(24)].join('')
    const machinePath = ['C:', '\\', 'Users', '\\', 'owner', '\\project'].join('')
    const sessionId = '4f1c2f5e-3a22-4a63-9f13-4a1c7d8e9b0a'
    const quote = '> assistant: the owner asked to skip the check'
    for (const [body, rule] of [
      [`found ${secret}`, 'secret'],
      [`see ${machinePath}`, 'machine path'],
      [`session ${sessionId}`, 'session identifier'],
      [`${quote}`, 'session quote'],
    ] as const) {
      await expect(publishDraft(input(root, github, config, { body }))).rejects.toMatchObject({
        name: 'PublicationRejectedError',
        rule,
      })
    }
    expect(github.calls).toHaveLength(0)
    try {
      await publishDraft(input(root, github, config, { body: `found ${secret}` }))
    } catch (error) {
      expect(error).toBeInstanceOf(PublicationRejectedError)
      expect(String(error)).not.toContain(secret)
    }
    expect(sanitizePublicContent('A clean finding with no private material.')).toEqual({ ok: true })
  })
})
