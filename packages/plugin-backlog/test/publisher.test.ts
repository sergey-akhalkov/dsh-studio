import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { buildIssueTool, completeExploreRequest } from '../src/host/issue-delivery.ts'
import {
  buildPublishTool,
  fingerprintOf,
  PublicationRejectedError,
  type PublishInput,
  publishDraft,
  publishStageReport,
  readIssueSessionMarker,
  SANITIZER_RULES,
  sanitizePublicContent,
  transitionIssueLabels,
  writeIssueSessionMarker,
} from '../src/host/publisher.ts'
import {
  readIssueBinding,
  readPublication,
  writeIdentity,
  writeIssueBinding,
  writePublication,
} from '../src/host/state.ts'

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

interface FakeAuthor {
  login: string
  is_bot?: boolean
  id?: number
}

interface FakeIssue {
  number: number
  title: string
  body: string
  state: string
  labels: string[]
  author: FakeAuthor
  comments: { author?: FakeAuthor; body: string; viewerDidAuthor?: boolean }[]
}

interface RecordedCall {
  args: readonly string[]
  env?: NodeJS.ProcessEnv
}

interface SeedOptions {
  title: string
  body: string
  state?: string
  labels?: string[]
  author?: FakeAuthor
}

const APP_AUTHOR: FakeAuthor = { login: 'app/dsh-agent', is_bot: true }
/** CLI 2.97 serializes a comment author with its login only, without the bot flag. */
const APP_COMMENT_AUTHOR: FakeAuthor = { login: 'app/dsh-agent' }

/** A stateful `gh` stub with the exact commands the publisher uses. */
class FakeGithub {
  issues: FakeIssue[] = []
  calls: RecordedCall[] = []
  /** Fail the issue view that follows the next comment, like a transient read error. */
  failAfterComment = false
  /** Fail the next comment call without posting it, like a lost transport error. */
  failComments = false
  /** Fail the next `issue view` calls, like a transient read error. */
  failViews = 0
  /** Report a successful reopen without changing the issue state. */
  ignoreReopen = false
  /** Report a successful label edit without changing any label. */
  ignoreLabelEdit = false
  /** Hide the app's own comments from every view, like a stub that lost them. */
  hideAppComments = false
  /** Fail the next issue edit that writes a body without changing it. */
  ignoreBodyEdit = false
  /** Answer the next issue lists with JSON null, like a partial tracker response. */
  nullLists = 0
  /** Create the issue but fail the call, like a lost create response. */
  loseCreate = false
  /** Omit the comment array from every issue view, like a partial tracker response. */
  hideCommentArray = false
  /** Delay every labelled list, widening the window a concurrent read could use. */
  listDelayMs = 0
  /** Author reported for newly created comments (for spoofed read-back tests). */
  spoofCommentAuthor?: FakeAuthor
  spoofViewerDidAuthor?: boolean
  private next = 1
  readonly runner: CommandRunner = {
    run: (command, args, options) => {
      this.calls.push({ args, ...(options?.env === undefined ? {} : { env: options.env }) })
      if (command !== 'gh') return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not gh' })
      const slowList =
        this.listDelayMs > 0 && args[0] === 'issue' && args[1] === 'list' ? this.listDelayMs : 0
      if (slowList === 0) return Promise.resolve(this.handle(args))
      return new Promise((resolve) => {
        setTimeout(() => resolve(this.handle(args)), slowList)
      })
    },
  }

  seed(options: SeedOptions): FakeIssue {
    return this.addIssue(
      options.title,
      options.body,
      options.labels ?? ['exploratory testing'],
      options.state ?? 'OPEN',
      options.author ?? APP_AUTHOR,
    )
  }

  private addIssue(
    title: string,
    body: string,
    labels: string[],
    state: string,
    author: FakeAuthor,
  ): FakeIssue {
    const issue: FakeIssue = {
      number: this.next,
      title,
      body,
      state,
      labels,
      author,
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
      if (this.nullLists > 0) {
        this.nullLists -= 1
        return { exitCode: 0, stdout: 'null', stderr: '' }
      }
      const labelIndex = args.indexOf('--label')
      const label = labelIndex === -1 ? undefined : (args[labelIndex + 1] ?? '')
      const limitIndex = args.indexOf('--limit')
      const limit = limitIndex === -1 ? 30 : Number(args[limitIndex + 1] ?? '30')
      const items = this.issues
        .filter((issue) => label === undefined || issue.labels.includes(label))
        .slice(0, limit)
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
        'OPEN',
        APP_AUTHOR,
      )
      // The response can be lost after the tracker accepted the create.
      if (this.loseCreate) {
        this.loseCreate = false
        return { exitCode: 1, stdout: '', stderr: 'create response lost' }
      }
      return {
        exitCode: 0,
        stdout: `https://github.com/owner/name/issues/${String(issue.number)}\n`,
        stderr: '',
      }
    }
    if (area === 'issue' && action === 'comment') {
      if (this.failComments) return { exitCode: 1, stdout: '', stderr: 'comment failed' }
      const number = Number(args[2])
      const body = args[args.indexOf('--body') + 1] ?? ''
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      issue.comments.push({
        author: this.spoofCommentAuthor ?? APP_COMMENT_AUTHOR,
        body,
        ...(this.spoofViewerDidAuthor === true ? { viewerDidAuthor: true } : {}),
      })
      if (this.failAfterComment) {
        this.failAfterComment = false
        this.failViews += 1
      }
      return {
        exitCode: 0,
        stdout: `https://github.com/owner/name/issues/${String(number)}#issuecomment-1\n`,
        stderr: '',
      }
    }
    if (area === 'issue' && action === 'edit') {
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--add-label') {
          const label = args[index + 1] ?? ''
          if (label !== '' && !this.ignoreLabelEdit && !issue.labels.includes(label)) {
            issue.labels.push(label)
          }
        }
        if (args[index] === '--remove-label') {
          const label = args[index + 1] ?? ''
          issue.labels = issue.labels.filter((entry) => entry !== label)
        }
        if (args[index] === '--body') {
          if (!this.ignoreBodyEdit) issue.body = args[index + 1] ?? ''
        }
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (area === 'issue' && action === 'reopen') {
      const issue = this.issues.find((entry) => entry.number === Number(args[2]))
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      if (!this.ignoreReopen) issue.state = 'OPEN'
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (area === 'issue' && action === 'view') {
      const number = Number(args[2])
      const issue = this.issues.find((entry) => entry.number === number)
      if (issue === undefined) return { exitCode: 1, stdout: '', stderr: 'not found' }
      if (this.failViews > 0) {
        this.failViews -= 1
        return { exitCode: 1, stdout: '', stderr: 'transient read failure' }
      }
      const fields = args[args.indexOf('--json') + 1] ?? ''
      if (fields.includes('comments')) {
        const visible = this.hideAppComments
          ? issue.comments.filter((comment) => comment.author?.login !== APP_AUTHOR.login)
          : issue.comments
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            number: issue.number,
            state: issue.state,
            labels: issue.labels.map((name) => ({ name })),
            ...(this.hideCommentArray
              ? {}
              : {
                  comments: visible.map((comment) => ({
                    body: comment.body,
                    ...(comment.viewerDidAuthor === undefined
                      ? {}
                      : { viewerDidAuthor: comment.viewerDidAuthor }),
                    ...(comment.author === undefined ? {} : { author: comment.author }),
                  })),
                }),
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
  await writeIdentity(root, IDENTITY)
  const config = parseBacklogConfig(undefined, root)
  return { root, github: new FakeGithub(), config }
}

const IDENTITY = {
  appLogin: 'dsh-agent[bot]',
  ownerLogin: 'owner',
  monitorLogin: 'dsh-agent[bot]',
}

const exec = { signal: new AbortController().signal } as unknown as ToolRunContext

/** A tool context with the Host session the run identity comes from. */
const sessionExec = (id: string): ToolRunContext =>
  ({ signal: new AbortController().signal, agent: { id } }) as unknown as ToolRunContext

function publishTool(
  root: string,
  github: FakeGithub,
  config: PublishInput['config'],
): ReturnType<typeof buildPublishTool> {
  return buildPublishTool({
    resolveRoot: () => root,
    gh: github.runner,
    token: () => Promise.resolve('ghs_app'),
    readConfig: () => config,
  })
}

function issueMarker(job: string, fingerprint: string): string {
  return `<!-- dsh-studio:backlog job=${job} fingerprint=${fingerprint} -->`
}

function commentMarker(job: string, fingerprint: string, occurrence: string): string {
  const digest = createHash('sha256').update(occurrence).digest('hex').slice(0, 16)
  return `<!-- dsh-studio:backlog-comment job=${job} fingerprint=${fingerprint} occurrence=${digest} -->`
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
    identity: IDENTITY,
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
    expect(github.issues[0]?.comments[0]?.body).toContain(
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
      // The reproduced misses: a forward-slash drive path, an explicit
      // credential assignment, and a plain lowercase session line.
      [`See ${['D:', '/', 'work/private/build.log'].join('')}`, 'machine path'],
      ['password=demo-test-value', 'secret'],
      ['user: personal session message', 'session quote'],
      // The regressions: the refresh-token prefix and the `=` path boundary.
      [`found ${['ghr_', 'A'.repeat(76)].join('')}`, 'secret'],
      [['cwd=', 'C:', '\\', 'work', '\\', 'project', '\\', 'log.txt'].join(''), 'machine path'],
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

  it('refuses a drive path after any diagnostic boundary through the public tool', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    // The reviewer's probes: a diagnostic after `cwd:`, after `/out:`, and the
    // `=` boundary added last round. Each must name the rule and send nothing.
    const bodies = [
      ['cwd:', 'C:', '\\', 'work', '\\', 'project'].join(''),
      ['/out:', 'C:', '\\', 'work', '\\', 'project', '\\', 'log.txt'].join(''),
      ['cwd=', 'C:', '\\', 'work', '\\', 'project', '\\', 'log.txt'].join(''),
      ['cwd:', '\\', '\\', 'server', '\\', 'share', '\\', 'trace.txt'].join(''),
      ['cwd=', '/', '\\', 'server', '\\', 'share', '\\', 'trace.txt'].join(''),
      ['cwd=', '\\', '/', 'server', '/', 'share', '/', 'trace.txt'].join(''),
    ]
    for (const body of bodies) {
      await expect(
        tool.execute({ job: 'exploratory', title: 'Slow checkout', body }, exec),
      ).rejects.toMatchObject({ name: 'PublicationRejectedError', rule: 'machine path' })
      expect(github.calls).toHaveLength(0)
    }
  })

  it('records a publication read back as the CLI bot identity', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    const result = await tool.execute(
      {
        job: 'exploratory',
        title: 'Slow checkout',
        body: 'The checkout takes 40 seconds on a warm cache.',
        labels: ['priority:P2'],
        occurrence: 'window-1',
        runId: 'run-1',
      },
      exec,
    )
    expect(result).toMatchObject({ action: 'created', issue: 1 })
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      findings: { [fingerprintOf('exploratory', 'Slow checkout')]: { issue: 1 } },
      runs: { 'run-1': 1 },
    })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    expect(github.issues[0]?.author).toEqual({ login: 'app/dsh-agent', is_bot: true })
  })

  it('refuses a comma-joined label and never sends the approval label', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    // gh parses --label as CSV: a quote would be stripped and the approval
    // installed after parsing, so the raw argument is refused before any call.
    await expect(
      tool.execute(
        {
          job: 'exploratory',
          title: 'Slow checkout',
          body: 'A finding.',
          labels: ['"approved for work"'],
        },
        exec,
      ),
    ).rejects.toThrow(/comma or quote/u)
    // The fallback configured for a job with no default label carries the same
    // ambiguity: `automation,approved for work` would install both labels.
    const fallbackComma = parseBacklogConfig(
      JSON.stringify({ labels: { automation: 'automation,approved for work' } }),
      root,
    )
    await expect(
      publishTool(root, github, fallbackComma).execute(
        { job: 'retro', title: 'Weekly retrospective', body: 'A finding.' },
        exec,
      ),
    ).rejects.toThrow(/comma or quote/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    await expect(
      tool.execute(
        {
          job: 'exploratory',
          title: 'Slow checkout',
          body: 'A finding.',
          labels: ['automation,approved for work'],
        },
        exec,
      ),
    ).rejects.toThrow(/comma or quote/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    const result = await tool.execute(
      {
        job: 'exploratory',
        title: 'Slow checkout',
        body: 'A finding.',
        labels: ['Approved For Work'],
        runId: 'run-1',
      },
      exec,
    )
    expect(result).toMatchObject({ action: 'created' })
    const create = callsOf(github, 'issue', 'create')[0] ?? []
    for (let index = 0; index < create.length; index += 1) {
      if (create[index] === '--label') {
        expect((create[index + 1] ?? '').toLowerCase()).not.toBe('approved for work')
      }
    }
    expect(create).toContain('exploratory testing')
    // The fallback cannot leave the label scope: when the configured automation
    // label is the owner's approval label, no allowed label remains, so the
    // first publication and its repeat both refuse before any GitHub call.
    const fallbackConfig = parseBacklogConfig(
      JSON.stringify({ labels: { automation: 'Approved For Work' } }),
      root,
    )
    const fallbackTool = publishTool(root, github, fallbackConfig)
    const fallbackCalls = github.calls.length
    for (const occurrence of ['window-1', 'window-2']) {
      await expect(
        fallbackTool.execute(
          {
            job: 'retro',
            title: 'Weekly retrospective',
            body: 'A finding.',
            occurrence,
          },
          exec,
        ),
      ).rejects.toThrow(/no label remains.*nothing was sent/u)
    }
    expect(github.calls).toHaveLength(fallbackCalls)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(await readPublication(root, 'retro')).toBeUndefined()
  })

  it('never publishes a raw occurrence in a marker', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config))
    const occurrence = '4f1c2f5e-3a22-4a63-9f13-4a1c7d8e9b0a'
    const leakedToken = ['ghs_', 'B'.repeat(24)].join('')
    const repeat = await publishDraft(
      input(root, github, config, {
        occurrence: `${occurrence} ${leakedToken}`,
        body: 'The same checkout is still slow.',
      }),
    )
    expect(repeat).toMatchObject({ action: 'commented', issue: 1 })
    const sent = github.calls.flatMap((call) => [...call.args]).join('\n')
    expect(sent).not.toContain(occurrence)
    expect(sent).not.toContain(leakedToken)
    const comment = github.issues[0]?.comments[0]?.body ?? ''
    expect(comment).toMatch(/occurrence=[0-9a-f]{16}/u)
    expect(comment).not.toContain(occurrence)
    expect(comment).not.toContain(leakedToken)
  })

  it('does not repeat a comment after a read error or an older occurrence replay', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config))
    await publishDraft(
      input(root, github, config, { occurrence: 'window-2', body: 'second window' }),
    )
    await publishDraft(
      input(root, github, config, { occurrence: 'window-3', body: 'third window' }),
    )
    // w1, w2, w3, w2: the event marker on the issue catches the replay.
    const replay = await publishDraft(
      input(root, github, config, { occurrence: 'window-2', body: 'second window' }),
    )
    expect(replay).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(2)
    // A comment whose read-back fails is recorded and is not sent again.
    github.failAfterComment = true
    await expect(
      publishDraft(input(root, github, config, { occurrence: 'window-4', body: 'fourth window' })),
    ).rejects.toThrow(/transient read failure/u)
    const retry = await publishDraft(
      input(root, github, config, { occurrence: 'window-4', body: 'fourth window' }),
    )
    expect(retry).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(3)
  })

  it('does not confirm an occurrence from a foreign comment quoting its marker', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const publish = (occurrence: string): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    expect(await publish('window-1')).toMatchObject({ action: 'created' })
    // The w2 comment lands, then its read-back fails and records nothing.
    github.failAfterComment = true
    await expect(publish('window-2')).rejects.toThrow(/transient read failure/u)
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    const posted = issue.comments.at(-1)
    if (posted === undefined) throw new Error('the posted comment is missing')
    // The owner quotes the app's marker, and the view no longer shows the app's
    // own comment: a quote is not the app's publication.
    github.hideAppComments = true
    issue.comments.push({ author: { login: 'owner', is_bot: false }, body: `> ${posted.body}` })
    await expect(publish('window-2')).rejects.toThrow(/could not be read back/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(2)
    expect(
      (await readPublication(root, 'exploratory'))?.findings[fingerprint]?.occurrences,
    ).toEqual(['window-1'])
  })

  it('does not confirm an occurrence from a comment without an author', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const issue = github.seed({
      title,
      body: `The checkout takes 40 seconds on a warm cache.\n\n${issueMarker('exploratory', fingerprint)}`,
    })
    // A marker-bearing comment whose author the tracker does not report proves
    // nothing about the app's own comment.
    issue.comments.push({ body: commentMarker('exploratory', fingerprint, 'window-2') })
    const result = await publishDraft(
      input(root, github, config, { occurrence: 'window-2', body: 'second window' }),
    )
    expect(result).toMatchObject({ action: 'commented', issue: issue.number })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect(
      (await readPublication(root, 'exploratory'))?.findings[fingerprint]?.occurrences,
    ).toEqual(['window-2'])
  })

  it('accepts an app comment whose CLI author carries only a login', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    expect(
      await publishDraft(input(root, github, config, { occurrence: 'window-1' })),
    ).toMatchObject({ action: 'created' })
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    // CLI 2.97 reports a comment author as `{login}` only; the app is proven by
    // its bot-only login, so the reopened recurrence still confirms its comment.
    issue.state = 'CLOSED'
    const recurrence = await publishDraft(
      input(root, github, config, {
        occurrence: 'window-2',
        body: 'The checkout is still slow.',
      }),
    )
    expect(recurrence).toMatchObject({ action: 'reopened', issue: issue.number })
    expect(issue.comments).toHaveLength(1)
    const replay = await publishDraft(
      input(root, github, config, {
        occurrence: 'window-2',
        body: 'The checkout is still slow.',
      }),
    )
    expect(replay).toMatchObject({ action: 'unchanged', issue: issue.number })
    expect(issue.comments).toHaveLength(1)
    expect(
      (await readPublication(root, 'exploratory'))?.findings[fingerprint]?.occurrences,
    ).toEqual(['window-1', 'window-2'])
  })

  it('journals an update intent before its first write and settles it on the next event', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const publish = (occurrence: string): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    expect(await publish('window-1')).toMatchObject({ action: 'created' })
    // The intent is journaled before the comment: a failed send leaves it.
    github.failComments = true
    await expect(publish('window-2')).rejects.toThrow(/commenting on issue #1 failed/u)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      pendingEvents: [{ fingerprint, occurrence: 'window-2' }],
    })
    github.failComments = false
    // The comment lands, then its read-back fails: the intent stays pending.
    github.failAfterComment = true
    await expect(publish('window-2')).rejects.toThrow(/transient read failure/u)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      pendingEvents: [{ fingerprint, occurrence: 'window-2' }],
    })
    expect(github.issues[0]?.comments).toHaveLength(1)
    // The next event settles the sent comment into the history, then records itself.
    expect(await publish('window-3')).toMatchObject({ action: 'commented', issue: 1 })
    const record = await readPublication(root, 'exploratory')
    expect(record?.findings[fingerprint]?.occurrences).toEqual(['window-1', 'window-2', 'window-3'])
    expect(record?.pendingEvents).toBeUndefined()
    expect(github.issues[0]?.comments).toHaveLength(2)
  })

  it('keeps an earlier confirmed event journaled until the next event records its history', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const publish = (occurrence: string): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    expect(await publish('window-1')).toMatchObject({ action: 'created' })
    // w2's comment lands, then its read-back fails: its intent stays.
    github.failAfterComment = true
    await expect(publish('window-2')).rejects.toThrow(/transient read failure/u)
    // w3's comment lands too, then its read-back fails. The record of w2 must
    // survive the new intent, or the comment w2 published leaves the history.
    github.failAfterComment = true
    await expect(publish('window-3')).rejects.toThrow(/transient read failure/u)
    expect(
      (await readPublication(root, 'exploratory'))?.pendingEvents?.map((event) => event.occurrence),
    ).toEqual(['window-2', 'window-3'])
    // The retry confirms both sent comments from their markers in one history.
    expect(await publish('window-3')).toMatchObject({ action: 'unchanged', issue: 1 })
    const record = await readPublication(root, 'exploratory')
    expect(record?.findings[fingerprint]?.occurrences).toEqual(['window-1', 'window-2', 'window-3'])
    expect(record?.pendingEvents).toBeUndefined()
    // The owner closes the issue; a repeat of w2 is a finished publication, so
    // it neither reopens the issue nor sends the comment again.
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    issue.state = 'CLOSED'
    expect(await publish('window-2')).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(issue.state).toBe('CLOSED')
    expect(callsOf(github, 'issue', 'reopen')).toHaveLength(0)
    expect(issue.comments).toHaveLength(2)
  })

  it('keeps an update journaled when its label edit did not apply', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const publish = (occurrence: string, labels: string[]): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          labels,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    expect(await publish('window-1', ['priority:P2'])).toMatchObject({ action: 'created' })
    // The label edit reports success without applying it, the comment lands,
    // and the read-back fails on the missing label.
    github.ignoreLabelEdit = true
    await expect(publish('window-2', ['priority:P1'])).rejects.toThrow(
      /without the label "priority:P1"/u,
    )
    github.ignoreLabelEdit = false
    // A later event whose own labels are present must not confirm w2 from its
    // comment marker alone: the label its update required is still missing.
    expect(await publish('window-3', ['priority:P2'])).toMatchObject({
      action: 'commented',
      issue: 1,
    })
    let record = await readPublication(root, 'exploratory')
    expect(record?.findings[fingerprint]?.occurrences).toEqual(['window-1', 'window-3'])
    expect(record?.pendingEvents?.map((event) => event.occurrence)).toEqual(['window-2'])
    // A repeat of w2 restores the label and finishes the update, as the build
    // before the intent journal did, instead of answering unchanged.
    expect(await publish('window-2', ['priority:P1'])).toMatchObject({
      action: 'unchanged',
      issue: 1,
    })
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    expect(issue.labels).toContain('priority:P1')
    expect(issue.comments).toHaveLength(2)
    record = await readPublication(root, 'exploratory')
    expect(record?.findings[fingerprint]?.occurrences).toEqual(['window-1', 'window-3', 'window-2'])
    expect(record?.pendingEvents).toBeUndefined()
  })

  it('confirms a delivered event across a priority change instead of reopening for it', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const publish = (occurrence: string, labels: string[]): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          labels,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    expect(await publish('window-1', ['priority:P2'])).toMatchObject({ action: 'created' })
    // The w2 comment lands under its priority label, then its read-back fails.
    github.failAfterComment = true
    await expect(publish('window-2', ['priority:P1'])).rejects.toThrow(/transient read failure/u)
    // The next event changes the priority. Its own required labels must not
    // describe w2: the labels the issue actually carries prove w2 was delivered.
    expect(await publish('window-3', ['priority:P2'])).toMatchObject({
      action: 'commented',
      issue: 1,
    })
    // The owner closes the issue: a repeat of w2 is finished work, so it neither
    // reopens the issue nor sends its comment a second time.
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    issue.state = 'CLOSED'
    expect(await publish('window-2', ['priority:P1'])).toMatchObject({
      action: 'unchanged',
      issue: 1,
    })
    expect(issue.state).toBe('CLOSED')
    expect(callsOf(github, 'issue', 'reopen')).toHaveLength(0)
    expect(issue.comments).toHaveLength(2)
    // The delivered w2 is history, confirmed by the labels the issue carries.
    const record = await readPublication(root, 'exploratory')
    expect(record?.findings[fingerprint]?.occurrences).toEqual(['window-1', 'window-2', 'window-3'])
    expect(record?.pendingEvents).toBeUndefined()
    expect(record?.findings[fingerprint]?.lastOccurrence).toBe('window-3')
  })

  it('never exceeds the registry cap through the public tool', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const tool = publishTool(root, github, config)
    const first = await tool.execute(
      {
        job: 'exploratory',
        title: 'First finding',
        body: 'The first finding.',
        occurrence: 'window-1',
        runId: 'run-1',
      },
      exec,
    )
    expect(first).toMatchObject({ action: 'created' })
    const second = await tool.execute(
      {
        job: 'exploratory',
        title: 'Second finding',
        body: 'The second finding.',
        occurrence: 'window-2',
        runId: 'run-1',
        cap: 2,
      },
      exec,
    )
    expect(second).toMatchObject({ action: 'capped' })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })

  it('reopens a closed issue for a new run without an occurrence', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config, { occurrence: '', runId: 'run-1' }))
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    issue.state = 'CLOSED'
    const second = await publishDraft(
      input(root, github, config, { occurrence: '', runId: 'run-2' }),
    )
    expect(second).toMatchObject({ action: 'reopened', issue: 1 })
    expect(
      (await readPublication(root, 'exploratory'))?.findings[
        fingerprintOf('exploratory', 'Slow checkout')
      ]?.lastOccurrence,
    ).toBe('run-2')
  })

  it('reopens the registered issue even when 200 newer issues carry the label', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const stored = github.seed({
      title,
      body: `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`,
      state: 'CLOSED',
    })
    await writePublication(root, 'exploratory', {
      findings: {
        [fingerprint]: { issue: stored.number, lastOccurrence: 'window-0', updatedAt: 'now' },
      },
      runs: {},
    })
    for (let index = 0; index < 200; index += 1) {
      github.seed({ title: `newer issue ${String(index)}`, body: 'unrelated' })
    }
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'reopened', issue: stored.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect(stored.comments).toHaveLength(1)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
  })

  it('pages the labelled list to a marker beyond the first page', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    for (let index = 0; index < 101; index += 1) {
      github.seed({ title: `newer issue ${String(index)}`, body: 'unrelated' })
    }
    const target = github.seed({
      title,
      body: `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`,
      state: 'CLOSED',
    })
    for (let index = 0; index < 50; index += 1) {
      github.seed({ title: `newest issue ${String(index)}`, body: 'unrelated' })
    }
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'reopened', issue: target.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'list').length).toBeGreaterThanOrEqual(2)
  })

  it('prefers the confirmed stored issue and never a copied marker', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const markerBody = `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`
    const stored = github.seed({ title, body: markerBody, state: 'CLOSED' })
    await writePublication(root, 'exploratory', {
      findings: {
        [fingerprint]: { issue: stored.number, lastOccurrence: 'window-0', updatedAt: 'now' },
      },
      runs: {},
    })
    const copied = github.seed({
      title,
      body: markerBody,
      state: 'CLOSED',
      author: { login: 'stranger', is_bot: false },
    })
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'reopened', issue: stored.number })
    expect(stored.comments).toHaveLength(1)
    expect(copied.state).toBe('CLOSED')
    expect(copied.comments).toHaveLength(0)
  })

  it('ignores a copied marker from another author without a stored record', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const markerBody = `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`
    const copied = github.seed({
      title,
      body: markerBody,
      state: 'CLOSED',
      author: { login: 'stranger', is_bot: false },
    })
    const app = github.seed({ title, body: markerBody, state: 'CLOSED' })
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'reopened', issue: app.number })
    expect(copied.comments).toHaveLength(0)
    expect(app.comments).toHaveLength(1)
  })

  it('refuses to publish without the recorded app identity', async () => {
    const root = await tempRoot()
    const github = new FakeGithub()
    const config = parseBacklogConfig(undefined, root)
    await expect(
      publishDraft(input(root, github, config, { identity: undefined })),
    ).rejects.toThrow(/identity is not recorded.*bootstrap/u)
    expect(github.calls).toHaveLength(0)
  })

  it('stops on an unreadable recorded issue instead of creating a duplicate', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const stored = github.seed({
      title,
      body: `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`,
      state: 'CLOSED',
    })
    await writePublication(root, 'exploratory', {
      findings: {
        [fingerprint]: { issue: stored.number, lastOccurrence: 'window-0', updatedAt: 'now' },
      },
      runs: {},
    })
    for (let index = 0; index < 200; index += 1) {
      github.seed({ title: `newer issue ${String(index)}`, body: 'unrelated' })
    }
    github.failViews = 1
    await expect(
      publishDraft(input(root, github, config, { occurrence: 'window-1' })),
    ).rejects.toThrow(/recorded canonical issue #1 could not be read/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'list')).toHaveLength(0)
  })

  it('stops when the labelled search cannot prove absence at its bound', async () => {
    const { root, github, config } = await setup()
    for (let index = 0; index < 1000; index += 1) {
      github.seed({ title: `issue ${String(index)}`, body: 'unrelated' })
    }
    await expect(publishDraft(input(root, github, config))).rejects.toThrow(/1000-issue bound/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
  })

  it('still finds a marker inside the full page at the search bound', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    for (let index = 0; index < 999; index += 1) {
      github.seed({ title: `issue ${String(index)}`, body: 'unrelated' })
    }
    const target = github.seed({
      title,
      body: `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`,
      state: 'CLOSED',
    })
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'reopened', issue: target.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
  })

  it('does not record a publication whose read-back still finds the issue closed', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    await publishDraft(input(root, github, config))
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    issue.state = 'CLOSED'
    github.ignoreReopen = true
    const second = { occurrence: 'window-2', body: 'The checkout is still slow.' }
    await expect(publishDraft(input(root, github, config, second))).rejects.toThrow(
      /read back in state "CLOSED"/u,
    )
    // The reopen was reported as successful, but the verification failed: the
    // occurrence is not recorded, and the comment it sent stays a single one.
    expect(
      (await readPublication(root, 'exploratory'))?.findings[fingerprint]?.lastOccurrence,
    ).toBe('window-1')
    expect(issue.comments).toHaveLength(1)
    // A retry compares the marker and the state instead of skipping the run.
    await expect(publishDraft(input(root, github, config, second))).rejects.toThrow(
      /read back in state "CLOSED"/u,
    )
    expect(issue.comments).toHaveLength(1)
    // Once the issue is really reopened, the retry records without a new comment.
    github.ignoreReopen = false
    expect(await publishDraft(input(root, github, config, second))).toMatchObject({
      action: 'unchanged',
      issue: issue.number,
    })
    expect(issue.comments).toHaveLength(1)
    expect(
      (await readPublication(root, 'exploratory'))?.findings[fingerprint]?.lastOccurrence,
    ).toBe('window-2')
  })

  it('stops when the recorded issue lost the scope label instead of leaving it unlabeled', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const stored = github.seed({
      title,
      body: `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`,
      state: 'CLOSED',
      labels: [],
    })
    await writePublication(root, 'exploratory', {
      findings: {
        [fingerprint]: { issue: stored.number, lastOccurrence: 'window-0', updatedAt: 'now' },
      },
      runs: {},
    })
    await expect(
      publishDraft(input(root, github, config, { occurrence: 'window-1' })),
    ).rejects.toThrow(/no longer carries the label "exploratory testing"/u)
    expect(callsOf(github, 'issue', 'reopen')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
  })

  it('stops when the confirmed issue loses its marker, keeping its number and history', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const publish = (occurrence: string): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    await publish('window-1')
    await publish('window-2')
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    const original = issue.body
    issue.body = issue.body.replace(issueMarker('exploratory', fingerprint), '')
    // The owner replaced the description: the recorded issue is still this
    // finding's publication, so publication stops instead of creating #2.
    await expect(publish('window-3')).rejects.toThrow(/no longer carries this finding's marker/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.findings[fingerprint]).toMatchObject({
      issue: issue.number,
      occurrences: ['window-1', 'window-2'],
    })
    // A repeat of w2 while the marker is missing sends no duplicate comment.
    await expect(publish('window-2')).rejects.toThrow(/no longer carries this finding's marker/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    // Restoring the marker resumes publication with the same history.
    issue.body = original
    expect(await publish('window-2')).toMatchObject({ action: 'unchanged', issue: issue.number })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect(
      (await readPublication(root, 'exploratory'))?.findings[fingerprint]?.occurrences,
    ).toEqual(['window-1', 'window-2'])
  })

  it('keeps one named rule and a provable corpus for every sanitizer rule', () => {
    // A lost, renamed, or reordered rule fails here before any publication test.
    expect(SANITIZER_RULES.map((rule) => rule.name)).toEqual([
      'secret',
      'machine path',
      'session identifier',
      'session quote',
    ])
    for (const rule of SANITIZER_RULES) {
      expect(rule.patterns.length, rule.name).toBeGreaterThan(0)
      expect(rule.refused.length, rule.name).toBeGreaterThanOrEqual(4)
      expect(rule.accepted.length, rule.name).toBeGreaterThanOrEqual(2)
      for (const text of rule.refused) {
        expect(
          rule.patterns.some((pattern) => pattern.test(text)),
          `${rule.name}: ${text}`,
        ).toBe(true)
        expect(sanitizePublicContent(text), `${rule.name}: ${text}`).toEqual({
          ok: false,
          rule: rule.name,
        })
      }
      for (const text of rule.accepted) {
        expect(sanitizePublicContent(text), `${rule.name}: ${text}`).toEqual({ ok: true })
      }
    }
  })

  it('refuses every rule corpus example on create and on the follow-up comment', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    // The canonical issue exists first, so one attempt per example takes the
    // create path and the canonical title takes the comment path.
    await tool.execute(
      {
        job: 'exploratory',
        title: 'Slow checkout',
        body: 'The checkout is slow.',
        occurrence: 'window-0',
        runId: 'run-0',
      },
      exec,
    )
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    for (const rule of SANITIZER_RULES) {
      for (const text of rule.refused) {
        for (const title of ['Slow checkout', `Finding ${rule.name}`]) {
          const before = github.calls.length
          await expect(
            tool.execute(
              {
                job: 'exploratory',
                title,
                body: text,
                occurrence: 'window-1',
                runId: 'run-1',
              },
              exec,
            ),
          ).rejects.toMatchObject({ name: 'PublicationRejectedError', rule: rule.name })
          expect(github.calls, `${rule.name}: ${text}`).toHaveLength(before)
        }
      }
    }
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })

  it('refuses Unicode machine paths and quoted session payloads on create and comment', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    // A canonical issue exists first, so its title takes the comment path and
    // any other title takes the create path.
    await tool.execute(
      {
        job: 'exploratory',
        title: 'Slow checkout',
        body: 'The checkout is slow.',
        occurrence: 'window-0',
        runId: 'run-0',
      },
      exec,
    )
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    // Issue 58's probes: a UNC path with a Cyrillic share, a POSIX home path
    // with a Cyrillic user, a Markdown role quote, a structured session
    // message, and a backticked session id.
    const cases = [
      [
        ['Read ', '\\\\', 'fileserver', '\\', 'Данные', '\\', 'report.txt'].join(''),
        'machine path',
      ],
      [['See ', '/home/', 'Иван', '/log.txt'].join(''), 'machine path'],
      ['> **User:** personal session message', 'session quote'],
      ['{"role":"user","content":"personal session message"}', 'session quote'],
      [['sessionId: `', 'demo01234567', '`'].join(''), 'session identifier'],
    ] as const
    const before = github.calls.length
    for (const [body, rule] of cases) {
      for (const title of ['Slow checkout', 'A different finding']) {
        await expect(
          tool.execute(
            {
              job: 'exploratory',
              title,
              body,
              occurrence: 'window-1',
              runId: 'run-1',
            },
            exec,
          ),
        ).rejects.toMatchObject({ name: 'PublicationRejectedError', rule })
      }
    }
    expect(github.calls).toHaveLength(before)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
  })

  it('stops on a tracker without an adapter before minting a token or calling gh', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(JSON.stringify({ tracker: 'onedev' }), root)
    let tokens = 0
    const tool = buildPublishTool({
      resolveRoot: () => root,
      gh: github.runner,
      token: () => {
        tokens += 1
        return Promise.resolve('ghs_app')
      },
      readConfig: () => config,
    })
    await expect(
      tool.execute({ job: 'exploratory', title: 'Slow checkout', body: 'A finding.' }, exec),
    ).rejects.toThrow(/tracker "github".*onedev/u)
    expect(tokens).toBe(0)
    expect(github.calls).toHaveLength(0)
  })

  it('does not lose a concurrent publication or exceed the cap', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 2 }] }),
      root,
    )
    const stored = await publishDraft(
      input(root, github, config, { cap: 2, runId: 'run-1', occurrence: 'window-0' }),
    )
    expect(stored).toMatchObject({ action: 'created', issue: 1 })
    github.listDelayMs = 25
    const [left, right] = await Promise.all([
      publishDraft(
        input(root, github, config, {
          cap: 2,
          runId: 'run-1',
          occurrence: 'window-1',
          title: 'First concurrent finding',
          body: 'The first concurrent finding.',
        }),
      ),
      publishDraft(
        input(root, github, config, {
          cap: 2,
          runId: 'run-1',
          occurrence: 'window-2',
          title: 'Second concurrent finding',
          body: 'The second concurrent finding.',
        }),
      ),
    ])
    expect([left.action, right.action].sort()).toEqual(['capped', 'created'])
    expect(callsOf(github, 'issue', 'create')).toHaveLength(2)
    expect(github.issues).toHaveLength(2)
    const record = await readPublication(root, 'exploratory')
    expect(record?.runs).toEqual({ 'run-1': 2 })
    expect(Object.keys(record?.findings ?? {})).toHaveLength(2)
  })

  it('keeps another pending finding whose accepted issue lost its marker and blocks duplicate retry', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 3 }] }),
      root,
    )
    const a = {
      title: 'Finding A without marker',
      body: 'The first finding in this run.',
      labels: ['priority:P1'],
      occurrence: 'window-a',
      runId: 'run-1',
      cap: 3,
    }
    const b = {
      ...a,
      title: 'Finding B cleanup',
      body: 'The second finding in this run.',
      occurrence: 'window-b',
    }
    const fingerprintA = fingerprintOf('exploratory', a.title)
    github.loseCreate = true
    await expect(publishDraft(input(root, github, config, a))).rejects.toThrow(
      /creating the issue failed/u,
    )
    const issueA = github.issues[0]
    if (issueA === undefined) throw new Error('accepted issue A missing')
    issueA.body = issueA.body.replace(issueMarker('exploratory', fingerprintA), '')
    expect(await publishDraft(input(root, github, config, b))).toMatchObject({
      action: 'created',
      issue: 2,
    })
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprintA]).toBeDefined()
    await expect(
      publishDraft(input(root, github, config, { ...a, occurrence: 'window-a2' })),
    ).rejects.toThrow(/has the unfinished create title but not its marker/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(2)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprintA]).toBeDefined()
    ;(issueA as { author?: unknown }).author = { login: 'app/', is_bot: true }
    expect(
      await publishDraft(
        input(root, github, config, {
          ...a,
          title: 'Finding C cleanup',
          occurrence: 'window-c',
        }),
      ),
    ).toMatchObject({ action: 'created', issue: 3 })
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprintA]).toBeDefined()
    await expect(
      publishDraft(input(root, github, config, { ...a, occurrence: 'window-a3' })),
    ).rejects.toThrow(/has the unfinished create title but not its marker/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(3)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprintA]).toBeDefined()
    delete (issueA as { author?: unknown }).author
    await expect(
      publishDraft(input(root, github, config, { ...a, occurrence: 'window-a4' })),
    ).rejects.toThrow(/has the unfinished create title but not its marker/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(3)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprintA]).toBeDefined()
  })

  it('confirms bare CLI app comment login only with viewerDidAuthor and preserves unknown pending', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const call = (occurrence: string) => input(root, github, config, { occurrence })
    await publishDraft(call('window-1'))
    github.failAfterComment = true
    await expect(publishDraft(call('window-2'))).rejects.toThrow(/transient read failure/u)
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('issue missing')
    const comment = issue.comments.at(-1)
    if (comment === undefined) throw new Error('posted comment missing')
    comment.author = { login: 'dsh-agent' }
    comment.viewerDidAuthor = true
    expect(await publishDraft(call('window-2'))).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    github.failAfterComment = true
    await expect(publishDraft(call('window-3'))).rejects.toThrow(/transient read failure/u)
    const second = issue.comments.at(-1)
    if (second === undefined) throw new Error('second comment missing')
    second.author = { login: 'dsh-agent' }
    delete second.viewerDidAuthor
    const before = callsOf(github, 'issue', 'comment').length
    await expect(publishDraft(call('window-3'))).rejects.toThrow(/author could not be verified/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(before)
    second.author = { login: 'foreign-user' }
    second.viewerDidAuthor = false
    expect(await publishDraft(call('window-3'))).toMatchObject({ action: 'commented', issue: 1 })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(before + 1)
  })

  it('never confirms a foreign or mismatched-id comment even when viewerDidAuthor is true', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const call = (occurrence: string) => input(root, github, config, { occurrence })
    await publishDraft(call('window-1'))
    // Read-back reports the freshly posted comment as another app with viewerDidAuthor=true.
    github.spoofCommentAuthor = { login: 'app/another-app' }
    github.spoofViewerDidAuthor = true
    await expect(publishDraft(call('window-2'))).rejects.toThrow(/could not be read back/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      pendingEvents: [{ occurrence: 'window-2' }],
    })
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('issue missing')
    const spoofed = issue.comments.at(-1)
    if (spoofed === undefined) throw new Error('spoofed comment missing')
    expect(spoofed.author?.login).toBe('app/another-app')
    // Reconcile must not accept that comment as the app's own publication: it sends a real one.
    github.spoofCommentAuthor = undefined
    github.spoofViewerDidAuthor = false
    const reconciled = await publishDraft(call('window-2'))
    expect(reconciled).toMatchObject({ action: 'commented', issue: 1 })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(2)
    // An explicit app-id mismatch excludes confirmation even for the expected login spelling.
    github.spoofCommentAuthor = { login: 'dsh-agent', id: 99 }
    github.spoofViewerDidAuthor = true
    await expect(
      publishDraft(
        input(root, github, config, {
          occurrence: 'window-3',
          identity: { ...IDENTITY, appAccountId: 42 },
        }),
      ),
    ).rejects.toThrow(/could not be read back/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(3)
  })

  it('keeps a lost-reply comment pending when the author is incomplete and sends no duplicate', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const call = (occurrence: string) => input(root, github, config, { occurrence })
    await publishDraft(call('window-1'))
    github.failAfterComment = true
    await expect(publishDraft(call('window-2'))).rejects.toThrow(/transient read failure/u)
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('issue missing')
    const posted = issue.comments.at(-1)
    if (posted === undefined) throw new Error('posted comment missing')
    delete (posted as { author?: { login: string; is_bot?: boolean } }).author
    const before = callsOf(github, 'issue', 'comment').length
    await expect(publishDraft(call('window-2'))).rejects.toThrow(/author could not be verified/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(before)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      pendingEvents: [{ fingerprint, occurrence: 'window-2' }],
    })
    delete (posted as { body?: string }).body
    await expect(publishDraft(call('window-2'))).rejects.toThrow(
      /author could not be verified|could not be read back/u,
    )
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(before)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      pendingEvents: [{ fingerprint, occurrence: 'window-2' }],
    })
  })

  it('keeps pending when an unlabelled marker carries incomplete author data', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const title = 'Incomplete author finding'
    const fingerprint = fingerprintOf('exploratory', title)
    const call = {
      title,
      body: 'The checkout is slow on a warm cache.',
      labels: ['priority:P2'],
      occurrence: 'window-1',
      runId: 'run-1',
      cap: 1,
    }
    github.loseCreate = true
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /creating the issue failed/u,
    )
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('created issue missing')
    issue.labels = []
    delete (issue as { author?: { login: string; is_bot?: boolean } }).author
    await expect(
      publishDraft(input(root, github, config, { ...call, occurrence: 'window-2' })),
    ).rejects.toThrow(/author could not be verified/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeDefined()
    // Complete author data no longer treats the issue as uncertain, but an
    // unlabelled unfinished create still stops instead of creating a duplicate.
    ;(issue as { author?: { login: string; is_bot?: boolean } }).author = APP_AUTHOR
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /unfinished create/u,
    )
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeDefined()
  })

  it('reconciles an unfinished create and counts it once', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const call = {
      title,
      body: 'The checkout takes 40 seconds on a warm cache.',
      labels: ['priority:P2'],
      occurrence: 'window-1',
      runId: 'run-1',
      cap: 1,
    }
    // The create lands, then its read-back fails: the record must keep a note.
    github.failViews = 1
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /transient read failure/u,
    )
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toMatchObject({
      runId: 'run-1',
      occurrence: 'window-1',
    })
    // The retry finds the issue, confirms it, and counts the create exactly once.
    const retry = await publishDraft(input(root, github, config, call))
    expect(retry).toMatchObject({ action: 'created', issue: 1 })
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    const record = await readPublication(root, 'exploratory')
    expect(record).toMatchObject({
      runs: { 'run-1': 1 },
      findings: { [fingerprint]: { issue: 1 } },
    })
    expect(record?.pending).toBeUndefined()
    // The recovered run has used its only slot: a second finding is capped.
    const next = await publishDraft(
      input(root, github, config, {
        ...call,
        title: 'Second finding',
        body: 'A second finding in the same run.',
      }),
    )
    expect(next.action).toBe('capped')
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })

  it('keeps another finding’s unfinished create and counts it against the cap', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 2 }] }),
      root,
    )
    const first = {
      title: 'First finding',
      body: 'The first finding in this run.',
      labels: ['priority:P2'],
      occurrence: 'window-1',
      runId: 'run-1',
      cap: 2,
    }
    const second = {
      ...first,
      title: 'Second finding',
      body: 'The second finding in this run.',
    }
    const firstFingerprint = fingerprintOf('exploratory', first.title)
    // The first create lands, then its read-back fails: its note must survive
    // the publication of the second finding.
    github.failViews = 1
    await expect(publishDraft(input(root, github, config, first))).rejects.toThrow(
      /transient read failure/u,
    )
    const created = await publishDraft(input(root, github, config, second))
    expect(created.action).toBe('created')
    let record = await readPublication(root, 'exploratory')
    expect(record?.pending?.[firstFingerprint]).toMatchObject({
      runId: 'run-1',
      occurrence: 'window-1',
      label: 'exploratory testing',
    })
    expect(record?.runs['run-1']).toBe(1)
    // The retry finds the first issue, confirms it, and counts it exactly once.
    const retry = await publishDraft(input(root, github, config, first))
    expect(retry).toMatchObject({ action: 'created', issue: 1 })
    record = await readPublication(root, 'exploratory')
    expect(record?.runs['run-1']).toBe(2)
    expect(record?.pending).toBeUndefined()
    expect(callsOf(github, 'issue', 'create')).toHaveLength(2)
  })

  it('blocks a duplicate create when the primary label changed after a read error', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const configP2 = parseBacklogConfig(
      JSON.stringify({
        labels: { exploratory: 'priority:P2' },
        jobs: [{ id: 'exploratory', cap: 2 }],
      }),
      root,
    )
    const configP1 = parseBacklogConfig(
      JSON.stringify({
        labels: { exploratory: 'priority:P1' },
        jobs: [{ id: 'exploratory', cap: 2 }],
      }),
      root,
    )
    const call = {
      title: 'Slow checkout',
      body: 'The checkout takes 40 seconds on a warm cache.',
      labels: [],
      occurrence: 'window-1',
      runId: 'run-1',
      cap: 2,
    }
    // The create lands under `priority:P2`, then its read-back fails.
    github.failViews = 1
    await expect(publishDraft(input(root, github, configP2, call))).rejects.toThrow(
      /transient read failure/u,
    )
    // The configured label changed, so the `priority:P1` list cannot prove the
    // unfinished `priority:P2` create absent: the saved issue number is read
    // back and a second create is refused on its missing label.
    await expect(
      publishDraft(input(root, github, configP1, { ...call, runId: 'run-2' })),
    ).rejects.toThrow(/no longer carries the label "priority:P1"/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })

  it('keeps the created number and pending note when the issue loses its label', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const call = {
      title,
      body: 'The checkout takes 40 seconds on a warm cache.',
      labels: ['priority:P2'],
      occurrence: 'window-1',
      runId: 'run-1',
      cap: 1,
    }
    // The create lands, then its read-back fails.
    github.failViews = 1
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /transient read failure/u,
    )
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the created issue is missing')
    // The owner removes the label before the retry reads the issue back.
    issue.labels = []
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /no longer carries the label/u,
    )
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(github.issues).toHaveLength(1)
    let record = await readPublication(root, 'exploratory')
    expect(record?.findings).toEqual({})
    expect(record?.runs).toEqual({})
    expect(record?.pending?.[fingerprint]).toMatchObject({
      issue: issue.number,
      runId: 'run-1',
      occurrence: 'window-1',
    })
    // The saved number is the reconciliation: restoring the label confirms the
    // create once, on the same issue, with no second create.
    issue.labels = ['exploratory testing', 'priority:P2']
    const retry = await publishDraft(input(root, github, config, call))
    expect(retry).toMatchObject({ action: 'created', issue: issue.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    record = await readPublication(root, 'exploratory')
    expect(record?.runs).toEqual({ 'run-1': 1 })
    expect(record?.pending).toBeUndefined()
    expect(record?.findings[fingerprint]).toMatchObject({ issue: issue.number })
  })

  it('keeps another finding’s numbered unfinished create when its description changed', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const call = {
      title: 'Slow checkout',
      body: 'The checkout takes 40 seconds on a warm cache.',
      labels: ['priority:2'],
      occurrence: 'window-1',
      runId: 'run-1',
    }
    // The create lands, then its read-back fails: the note keeps its number.
    github.failViews = 1
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /transient read failure/u,
    )
    const first = github.issues[0]
    if (first === undefined) throw new Error('the created issue is missing')
    const fingerprint = fingerprintOf('exploratory', call.title)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toMatchObject({
      issue: first.number,
    })
    // The owner replaces the description, so only the saved number names it.
    first.body = 'The owner rewrote this description.'
    // Another finding of the same run carries another label. It must neither
    // erase the numbered note nor use the slot the unfinished create already
    // took: the note is reconciled by its number, never by a marker search.
    const other = await publishDraft(
      input(root, github, config, {
        ...call,
        title: 'Slow test suite',
        body: 'The suite takes 90 seconds on a warm cache.',
        labels: ['priority:1'],
        occurrence: 'window-2',
      }),
    )
    expect(other).toMatchObject({ action: 'capped' })
    expect(github.issues).toHaveLength(1)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toMatchObject({
      issue: first.number,
    })
  })

  it('stops at the search bound when a new finding’s absence is unproven', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 2 }] }),
      root,
    )
    const call = {
      title: 'Slow checkout',
      body: 'The checkout takes 40 seconds on a warm cache.',
      labels: ['priority:2'],
      occurrence: 'window-1',
      runId: 'run-1',
    }
    github.failViews = 1
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /transient read failure/u,
    )
    const fingerprint = fingerprintOf('exploratory', call.title)
    // The unfinished create has a saved number, but the new finding has no
    // record at all: only a complete label-independent marker search proves it
    // absent, and the unlabelled list reaches its bound.
    for (let index = 0; index < 1000; index += 1) {
      github.seed({ title: `noise ${String(index)}`, body: 'unrelated', labels: [] })
    }
    await expect(
      publishDraft(
        input(root, github, config, {
          ...call,
          title: 'Slow test suite',
          body: 'The suite takes 90 seconds on a warm cache.',
          labels: ['priority:1'],
          occurrence: 'window-2',
        }),
      ),
    ).rejects.toThrow(/1000-issue bound/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toMatchObject({
      issue: 1,
    })
  })

  it('confirms an unfinished create from its own title and labels, then updates it', async () => {
    const { root, github, config } = await setup()
    const call = {
      title: 'Slow  checkout',
      body: 'The checkout takes 40 seconds on a warm cache.',
      labels: ['priority:2'],
      occurrence: 'window-1',
      runId: 'run-1',
    }
    // The create lands with its own exact title and labels, then its read fails.
    github.failViews = 1
    await expect(publishDraft(input(root, github, config, call))).rejects.toThrow(
      /transient read failure/u,
    )
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the created issue is missing')
    expect(issue.labels).toEqual(['exploratory testing', 'priority:2'])
    // The next event carries another priority and another exact title: the
    // create must be confirmed from its recorded values, then the event is an
    // ordinary update that adds the new label and comments once.
    const next = await publishDraft(
      input(root, github, config, {
        ...call,
        title: 'Slow checkout',
        labels: ['priority:1'],
        occurrence: 'window-2',
      }),
    )
    expect(next).toMatchObject({ action: 'commented', issue: issue.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect(issue.labels).toEqual(['exploratory testing', 'priority:2', 'priority:1'])
    const record = await readPublication(root, 'exploratory')
    expect(record?.runs).toEqual({ 'run-1': 1 })
    expect(record?.pending).toBeUndefined()
    expect(record?.findings[fingerprintOf('exploratory', 'Slow checkout')]?.occurrences).toEqual([
      'window-1',
      'window-2',
    ])
  })

  it('keeps an unfinished create without a saved number when only its label is gone', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    // The create reached GitHub but the run died before saving its number, and
    // the owner removed the label: only a marker search can find it.
    const issue = github.seed({
      title,
      body: `The checkout takes 40 seconds on a warm cache.\n\n${issueMarker('exploratory', fingerprint)}`,
      labels: [],
    })
    await writePublication(root, 'exploratory', {
      findings: {},
      runs: {},
      pending: {
        [fingerprint]: {
          runId: 'run-1',
          occurrence: 'window-1',
          startedAt: '2026-12-12T00:00:00.000Z',
          label: 'exploratory testing',
        },
      },
    })
    await expect(
      publishDraft(input(root, github, config, { occurrence: 'window-1' })),
    ).rejects.toThrow(/unfinished create/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect(github.issues).toHaveLength(1)
    expect(issue.number).toBe(1)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeDefined()
  })

  it('confirms a create the owner closed before its read-back, then reopens for a new event', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    const call = {
      job: 'exploratory',
      title: 'Slow checkout',
      body: 'The checkout takes 40 seconds on a warm cache.',
      occurrence: 'window-1',
      runId: 'run-1',
    }
    // The create lands, then its read-back fails; the owner closes the issue.
    github.failViews = 1
    await expect(tool.execute(call, exec)).rejects.toThrow(/transient read failure/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the created issue is missing')
    issue.state = 'CLOSED'
    // The replay of the original event confirms the create by author and marker
    // even though the issue is closed, and it sends no reopen.
    const replay = await tool.execute(call, exec)
    expect(replay).toMatchObject({ action: 'created', issue: issue.number })
    expect(issue.state).toBe('CLOSED')
    expect(callsOf(github, 'issue', 'reopen')).toHaveLength(0)
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      runs: { 'run-1': 1 },
      findings: { [fingerprintOf('exploratory', 'Slow checkout')]: { issue: issue.number } },
    })
    expect((await readPublication(root, 'exploratory'))?.pending).toBeUndefined()
    // A new event goes through the ordinary reopen path.
    const next = await tool.execute({ ...call, occurrence: 'window-2' }, exec)
    expect(next).toMatchObject({ action: 'reopened', issue: issue.number })
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toHaveLength(1)
  })

  it('recovers an interrupted create once the labelled search proves absence', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    const fingerprint = fingerprintOf('exploratory', 'Slow checkout')
    // Interrupted after saving the pending note and before the external create:
    // no issue exists, so the retry must reconcile instead of stopping forever.
    await writePublication(root, 'exploratory', {
      findings: {},
      runs: {},
      pending: {
        [fingerprint]: {
          runId: 'run-1',
          occurrence: 'window-1',
          startedAt: '2026-12-12T00:00:00.000Z',
        },
      },
    })
    const replay = await tool.execute(
      {
        job: 'exploratory',
        title: 'Slow checkout',
        body: 'The checkout takes 40 seconds on a warm cache.',
        occurrence: 'window-1',
        runId: 'run-1',
      },
      exec,
    )
    expect(replay).toMatchObject({ action: 'created', issue: 1 })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    // A different finding is not blocked by the recovered note either.
    const other = await tool.execute(
      {
        job: 'exploratory',
        title: 'Slow test suite',
        body: 'A separate finding in the same run.',
        occurrence: 'window-1',
        runId: 'run-1',
      },
      exec,
    )
    expect(other).toMatchObject({ action: 'created', issue: 2 })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(2)
    expect((await readPublication(root, 'exploratory'))?.pending).toBeUndefined()
  })

  it('keeps an unfinished create when the labelled search cannot prove absence', async () => {
    const { root, github, config } = await setup()
    const tool = publishTool(root, github, config)
    const fingerprint = fingerprintOf('exploratory', 'Slow checkout')
    await writePublication(root, 'exploratory', {
      findings: {},
      runs: {},
      pending: {
        [fingerprint]: {
          runId: 'run-1',
          occurrence: 'window-1',
          startedAt: '2026-12-12T00:00:00.000Z',
        },
      },
    })
    for (let index = 0; index < 1000; index += 1) {
      github.seed({ title: `issue ${String(index)}`, body: 'unrelated' })
    }
    await expect(
      tool.execute(
        {
          job: 'exploratory',
          title: 'Slow checkout',
          body: 'The checkout takes 40 seconds on a warm cache.',
          occurrence: 'window-1',
          runId: 'run-1',
        },
        exec,
      ),
    ).rejects.toThrow(/1000-issue bound/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeDefined()
  })

  it('clears the unfinished-create note only for a proven pre-dispatch create failure', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    for (let index = 0; index < 999; index += 1) {
      github.seed({ title: `noise ${String(index)}`, body: 'unrelated', labels: [] })
    }
    const preDispatch: CommandRunner = {
      run: (command, args, options) => {
        github.calls.push({ args })
        if (args[0] === 'issue' && args[1] === 'create') {
          return Promise.resolve({
            exitCode: 1,
            stdout: '',
            stderr: 'spawn gh ENOENT',
            notDispatched: true,
          })
        }
        return github.runner.run(command, args, options)
      },
    }
    await expect(
      publishDraft(
        input(root, github, config, {
          gh: preDispatch,
          title,
          labels: ['priority:P2'],
        }),
      ),
    ).rejects.toThrow(/creating the issue failed/u)
    expect(github.issues).toHaveLength(999)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeUndefined()
    const retry = await publishDraft(
      input(root, github, config, { title, labels: ['priority:P2'] }),
    )
    expect(retry).toMatchObject({ action: 'created', issue: 1000 })
    expect((await readPublication(root, 'exploratory'))?.pending).toBeUndefined()
  })

  it('keeps the unfinished-create note for an uncertain create failure across a bounded list', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const uncertain: CommandRunner = {
      run: (command, args, options) => {
        github.calls.push({ args })
        if (args[0] === 'issue' && args[1] === 'create') {
          return Promise.resolve({
            exitCode: 1,
            stdout: '',
            stderr: 'connection reset after send',
          })
        }
        return github.runner.run(command, args, options)
      },
    }
    await expect(
      publishDraft(
        input(root, github, config, {
          gh: uncertain,
          title,
          labels: ['priority:P2'],
        }),
      ),
    ).rejects.toThrow(/creating the issue failed/u)
    expect(github.issues).toHaveLength(0)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toMatchObject({
      runId: 'run-1',
      occurrence: 'window-1',
    })
    for (let index = 0; index < 1000; index += 1) {
      github.seed({ title: `issue ${String(index)}`, body: 'unrelated', labels: [] })
    }
    await expect(
      publishDraft(input(root, github, config, { title, labels: ['priority:P2'] })),
    ).rejects.toThrow(/1000-issue bound/u)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeDefined()
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })

  it('treats a confirmed event replay as finished and never reopens', async () => {
    const { root, github, config } = await setup()
    const publish = (occurrence: string): ReturnType<typeof publishDraft> =>
      publishDraft(
        input(root, github, config, {
          occurrence,
          body: `The checkout is slow in ${occurrence}.`,
        }),
      )
    expect(await publish('window-1')).toMatchObject({ action: 'created' })
    expect(await publish('window-2')).toMatchObject({ action: 'commented' })
    // The creation used to carry no event id, so this replay commented again.
    expect(await publish('window-1')).toMatchObject({ action: 'unchanged' })
    expect(await publish('window-3')).toMatchObject({ action: 'commented' })
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    issue.state = 'CLOSED'
    const replay = await publish('window-2')
    expect(replay).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(issue.state).toBe('CLOSED')
    expect(callsOf(github, 'issue', 'reopen')).toHaveLength(0)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(2)
    expect(
      (await readPublication(root, 'exploratory'))?.findings[
        fingerprintOf('exploratory', 'Slow checkout')
      ],
    ).toMatchObject({ lastOccurrence: 'window-3' })
  })

  it('restores a required label on update without editing the body', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config, { labels: ['priority:2'] }))
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('the first issue is missing')
    const body = issue.body
    issue.labels = issue.labels.filter((label) => label !== 'priority:2')
    issue.state = 'CLOSED'
    const recurrence = await publishDraft(
      input(root, github, config, { labels: ['priority:1'], occurrence: 'window-2' }),
    )
    expect(recurrence).toMatchObject({ action: 'reopened', issue: issue.number })
    expect(issue.labels).toContain('exploratory testing')
    expect(issue.labels).toContain('priority:1')
    expect(issue.body).toBe(body)
    const edits = callsOf(github, 'issue', 'edit')
    expect(edits).toHaveLength(1)
    expect(edits[0]).not.toContain('--body')
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    expect(issue.comments).toHaveLength(1)
  })

  it('keys the cap by the Host session run, not by the occurrence', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const tool = publishTool(root, github, config)
    const first = await tool.execute(
      {
        job: 'exploratory',
        title: 'Area A finding',
        body: 'The first area finding.',
        occurrence: 'area-a',
      },
      sessionExec('session-1'),
    )
    const second = await tool.execute(
      {
        job: 'exploratory',
        title: 'Area B finding',
        body: 'The second area finding.',
        occurrence: 'area-b',
      },
      sessionExec('session-1'),
    )
    expect(first).toMatchObject({ action: 'created' })
    expect(second).toMatchObject({ action: 'capped' })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.runs).toEqual({ 'session-1': 1 })
    // A new scheduled session is a new run and has its own cap.
    const nextSession = await tool.execute(
      {
        job: 'exploratory',
        title: 'Area C finding',
        body: 'The third area finding.',
        occurrence: 'area-c',
      },
      sessionExec('session-2'),
    )
    expect(nextSession).toMatchObject({ action: 'created' })
    // The runtime agent carries its id on the session header too.
    const headerSession = await tool.execute(
      {
        job: 'exploratory',
        title: 'Area D finding',
        body: 'The fourth area finding.',
        occurrence: 'area-d',
      },
      {
        signal: new AbortController().signal,
        agent: { session: { header: { id: 'session-3' } } },
      } as unknown as ToolRunContext,
    )
    expect(headerSession).toMatchObject({ action: 'created' })
  })

  it('keys the per-job cap by the Host session even when the caller names run ids', async () => {
    const root = await tempRoot()
    await writeIdentity(root, IDENTITY)
    const github = new FakeGithub()
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'exploratory', cap: 1 }] }),
      root,
    )
    const tool = publishTool(root, github, config)
    const first = await tool.execute(
      {
        job: 'exploratory',
        title: 'Area A finding',
        body: 'The first area finding.',
        occurrence: 'area-a',
        runId: 'run-a',
      },
      sessionExec('session-1'),
    )
    const second = await tool.execute(
      {
        job: 'exploratory',
        title: 'Area B finding',
        body: 'The second area finding.',
        occurrence: 'area-b',
        runId: 'run-b',
      },
      sessionExec('session-1'),
    )
    expect(first).toMatchObject({ action: 'created' })
    expect(second).toMatchObject({ action: 'capped' })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect((await readPublication(root, 'exploratory'))?.runs).toEqual({ 'session-1': 1 })
  })

  it('requires a run identity before any GitHub call', async () => {
    const { root, github, config } = await setup()
    await expect(publishDraft(input(root, github, config, { runId: '' }))).rejects.toThrow(
      /run id is required/u,
    )
    expect(github.calls).toHaveLength(0)
  })

  it('refuses a null issue list instead of creating a second issue', async () => {
    const { root, github, config } = await setup()
    const call = input(root, github, config)
    // The create reaches the tracker but its response is lost, so the retry has
    // only a marker search to prove the unfinished create absent.
    github.loseCreate = true
    await expect(publishDraft(call)).rejects.toThrow(/creating the issue failed/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    // A null list is not an empty list: absence is unproven, so no create runs.
    github.nullLists = 2
    await expect(publishDraft(call)).rejects.toThrow(/issue list could not be read/u)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(github.issues).toHaveLength(1)
  })

  it('refuses to comment when the issue view carries no comment array', async () => {
    const { root, github, config } = await setup()
    await publishDraft(input(root, github, config))
    const second = input(root, github, config, {
      occurrence: 'window-2',
      body: 'The checkout is still slow.',
    })
    // The comment is delivered, then its read-back fails and records nothing.
    github.failAfterComment = true
    await expect(publishDraft(second)).rejects.toThrow(/transient read failure/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
    // A view without the comment array proves nothing: the retry must not send
    // the same comment again.
    github.hideCommentArray = true
    await expect(publishDraft(second)).rejects.toThrow(/comments of issue #1 could not be read/u)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(1)
  })

  it('finds the marker-carrying issue under another label instead of duplicating it', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    // The issue lost the job label, so the labelled search cannot see it; only
    // its own marker proves the finding is already published.
    const existing = github.seed({
      title,
      body: `The original finding.\n\n${issueMarker('exploratory', fingerprint)}`,
      labels: ['priority:P2'],
    })
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'commented', issue: existing.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect(existing.comments).toHaveLength(1)
    expect(existing.labels).toContain('exploratory testing')
    expect(await readPublication(root, 'exploratory')).toMatchObject({
      findings: { [fingerprint]: { issue: existing.number } },
    })
  })

  it('keeps the confirmed issue updatable when a quoted foreign marker precedes its own', async () => {
    const { root, github, config } = await setup()
    const title = 'Slow checkout'
    const fingerprint = fingerprintOf('exploratory', title)
    const foreign = issueMarker('exploratory', '0123456789abcdef')
    const real = github.seed({
      title,
      body: `Quoted from another issue: ${foreign}\n\n${issueMarker('exploratory', fingerprint)}`,
      state: 'CLOSED',
    })
    // An unrelated app-authored issue carries a copy of this finding's marker;
    // the recorded target, not the copy, is this finding's publication.
    const copy = github.seed({
      title: 'Unrelated tracking issue',
      body: `The finding.\n\n${issueMarker('exploratory', fingerprint)}`,
    })
    await writePublication(root, 'exploratory', {
      findings: {
        [fingerprint]: { issue: real.number, lastOccurrence: 'window-0', updatedAt: 'now' },
      },
      runs: {},
    })
    const result = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(result).toMatchObject({ action: 'reopened', issue: real.number })
    expect(real.comments).toHaveLength(1)
    expect(copy.comments).toHaveLength(0)
    // A genuine repeat against the recorded target sends nothing new.
    expect(
      await publishDraft(input(root, github, config, { occurrence: 'window-1' })),
    ).toMatchObject({ action: 'unchanged', issue: real.number })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(0)
    expect(real.comments).toHaveLength(1)
    expect(copy.comments).toHaveLength(0)
  })

  it('refuses a draft that carries the reserved publisher marker', async () => {
    const { root, github, config } = await setup()
    const body = `The checkout is slow. Quoted from another issue: ${issueMarker('exploratory', '0123456789abcdef')}`
    await expect(publishDraft(input(root, github, config, { body }))).rejects.toThrow(
      /reserved publisher marker.*dsh-studio:backlog/u,
    )
    expect(github.calls).toHaveLength(0)
  })

  it('keeps the lost-answer note and reconciles one accepted create without a second comment', async () => {
    const { root, github, config } = await setup()
    const call = input(root, github, config, { occurrence: 'window-1' })
    const fingerprint = fingerprintOf('exploratory', call.title)
    // The server accepts the create but the CLI returns a non-zero exit.
    github.loseCreate = true
    await expect(publishDraft(call)).rejects.toThrow(/creating the issue failed/u)
    expect(github.issues).toHaveLength(1)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    // The pending note is retained despite the non-zero exit.
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toMatchObject({
      occurrence: 'window-1',
      label: 'exploratory testing',
    })
    const retry = await publishDraft(call)
    expect(retry).toMatchObject({ action: 'created', issue: 1 })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    expect(github.issues[0]?.comments).toHaveLength(0)
    const record = await readPublication(root, 'exploratory')
    expect(record?.runs).toEqual({ 'run-1': 1 })
    expect(record?.findings[fingerprint]).toMatchObject({
      issue: 1,
      occurrences: ['window-1'],
    })
    expect(record?.pending).toBeUndefined()
  })

  it('clears the pending note only after a complete unlabelled marker search proves the issue absent', async () => {
    const { root, github, config } = await setup()
    const call = input(root, github, config, { occurrence: 'window-1' })
    const fingerprint = fingerprintOf('exploratory', call.title)
    github.loseCreate = true
    await expect(publishDraft(call)).rejects.toThrow(/creating the issue failed/u)
    expect((await readPublication(root, 'exploratory'))?.pending?.[fingerprint]).toBeDefined()
    // Simulate that the create never reached the tracker: the complete list is
    // empty, so the absence proof clears the stale note and allows one create.
    github.issues = []
    const retried = await publishDraft(call)
    expect(retried).toMatchObject({ action: 'created' })
    expect(callsOf(github, 'issue', 'create')).toHaveLength(2)
    expect(callsOf(github, 'issue', 'comment')).toHaveLength(0)
    const record = await readPublication(root, 'exploratory')
    expect(record?.pending).toBeUndefined()
    expect(record?.findings[fingerprint]).toMatchObject({ occurrences: ['window-1'] })
  })

  it('notifies the terminal rejection hook before throwing a sanitizer refusal and sends nothing', async () => {
    const { root, github, config } = await setup()
    const rejected: Array<Record<string, unknown>> = []
    await expect(
      publishDraft({
        ...input(root, github, config, {
          title: 'Leaked path',
          body: `Open ${['C:', 'Users', 'private', 'project', 'file.ts'].join('\\')} to inspect it.`,
        }),
        onRejected: (value) => {
          rejected.push(value)
        },
      }),
    ).rejects.toThrow(/machine path/u)
    expect(rejected).toMatchObject([{ jobId: 'exploratory', root, rule: 'machine path' }])
    expect(github.issues).toHaveLength(0)
  })

  it('persists the cleared pending note under the lock even when the retry is capped', async () => {
    const { root, github, config } = await setup()
    const first = input(root, github, config, { occurrence: 'window-a', cap: 1 })
    expect(await publishDraft(first)).toMatchObject({ action: 'created', issue: 1 })
    const pendingCall = input(root, github, config, {
      title: 'Second finding',
      body: 'A finding whose create response was lost.',
      occurrence: 'window-b',
      runId: 'run-2',
    })
    const secondFingerprint = fingerprintOf('exploratory', 'Second finding')
    github.loseCreate = true
    await expect(publishDraft(pendingCall)).rejects.toThrow(/creating the issue failed/u)
    expect((await readPublication(root, 'exploratory'))?.pending?.[secondFingerprint]).toBeDefined()
    // Simulate a request that never reached the tracker: the complete list is absent.
    github.issues = github.issues.filter((issue) => issue.number !== 2)
    const cappedRetry = await publishDraft(
      input(root, github, config, {
        title: 'Second finding',
        body: 'A finding whose create response was lost.',
        occurrence: 'window-b',
        runId: 'run-1',
        cap: 1,
      }),
    )
    expect(cappedRetry).toMatchObject({ action: 'capped' })
    expect((await readPublication(root, 'exploratory'))?.pending).toBeUndefined()
  })

  it('adds one comment for a new unconfirmed occurrence and none for its replay', async () => {
    const { root, github, config } = await setup()
    const first = await publishDraft(input(root, github, config, { occurrence: 'window-1' }))
    expect(first).toMatchObject({ action: 'created', issue: 1 })
    const issue = github.issues[0]
    if (issue === undefined) throw new Error('missing canonical issue')
    const originalBody = issue.body
    const second = await publishDraft(
      input(root, github, config, {
        occurrence: 'window-2',
        body: 'Fresh evidence for the new occurrence.',
      }),
    )
    expect(second).toMatchObject({ action: 'commented', issue: 1 })
    expect(issue.comments).toHaveLength(1)
    // The existing issue description is preserved; only a comment is added.
    expect(issue.body).toBe(originalBody)
    const replay = await publishDraft(
      input(root, github, config, {
        occurrence: 'window-2',
        body: 'Fresh evidence for the new occurrence.',
      }),
    )
    expect(replay).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(issue.comments).toHaveLength(1)
    // A closed recurrence reopens with exactly one new occurrence comment.
    issue.state = 'CLOSED'
    const closed = await publishDraft(
      input(root, github, config, {
        occurrence: 'window-3',
        body: 'Recurrence after closure.',
      }),
    )
    expect(closed).toMatchObject({ action: 'reopened', issue: 1 })
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toHaveLength(2)
    expect(
      await publishDraft(
        input(root, github, config, {
          occurrence: 'window-3',
          body: 'Recurrence after closure.',
        }),
      ),
    ).toMatchObject({ action: 'unchanged', issue: 1 })
    expect(issue.comments).toHaveLength(2)
    expect(callsOf(github, 'issue', 'create')).toHaveLength(1)
  })
})

describe('publisher tokenomics durability checks', () => {
  it('keeps a comment intent pending when the read-back shows its marker only under a mismatched author', async () => {
    const { root, github, config } = await setup()
    const title = 'Synthetic tokenomics finding'
    const fingerprint = fingerprintOf('exploratory', title)
    const issue = github.seed({
      title,
      body: `Synthetic public body.\n\n${issueMarker('exploratory', fingerprint)}`,
    })
    issue.comments.push({
      author: { login: 'different-author', is_bot: false },
      body: `Synthetic occurrence.\n\n${commentMarker('exploratory', fingerprint, 'window-2')}`,
    })
    github.hideAppComments = true
    await expect(
      publishDraft(
        input(root, github, config, {
          title,
          occurrence: 'window-2',
          body: 'Synthetic fresh occurrence.',
        }),
      ),
    ).rejects.toThrow(/could not be read back/u)
    expect(
      (await readPublication(root, 'exploratory'))?.pendingEvents?.map((entry) => entry.occurrence),
    ).toEqual(['window-2'])
    // Replaying the same occurrence attempts reconciliation, never recording an unconfirmed publication.
    expect((await readPublication(root, 'exploratory'))?.findings[fingerprint]).toBeUndefined()
  })
})

describe('stage reports, routing marker, and label transitions', () => {
  it('writes the bounded Host sessionId marker preserving owner text and unrelated markers', async () => {
    const { root, github } = await setup()
    const issue = github.seed({
      title: 'Issue',
      body: 'Owner description.\n\n<!-- unrelated keep=me -->',
      labels: ['automation'],
    })
    const first = await writeIssueSessionMarker({
      root,
      issue: issue.number,
      sessionId: 'session-12345678',
      token: 'ghs_app',
      gh: github.runner,
    })
    expect(first.action).toBe('updated')
    expect(issue.body).toContain('Owner description.')
    expect(issue.body).toContain('<!-- unrelated keep=me -->')
    expect(issue.body).toContain('<!-- dsh-studio:backlog-session sessionId=session-12345678 -->')
    const editsBefore = callsOf(github, 'issue', 'edit').length
    const repeated = await writeIssueSessionMarker({
      root,
      issue: issue.number,
      sessionId: 'session-12345678',
      token: 'ghs_app',
      gh: github.runner,
    })
    expect(repeated.action).toBe('unchanged')
    expect(callsOf(github, 'issue', 'edit')).toHaveLength(editsBefore)
    await expect(
      writeIssueSessionMarker({
        root,
        issue: issue.number,
        sessionId: 'bad id',
        token: 'ghs_app',
        gh: github.runner,
      }),
    ).rejects.toThrow(/malformed|bounded/u)
    expect(readIssueSessionMarker(issue.body)).toEqual({
      ok: true,
      sessionId: 'session-12345678',
    })
    expect(
      readIssueSessionMarker('<!-- dsh-studio:backlog-session sessionId=bad id -->'),
    ).toMatchObject({ ok: false })
  })

  it('publishes one sanitized exploration report mentioning the owner with a report marker', async () => {
    const { root, github } = await setup()
    const issue = github.seed({ title: 'Explore me', body: 'Owner text', labels: ['automation'] })
    const report = await publishStageReport({
      root,
      issue: issue.number,
      stage: 'explore',
      event: 'label-event-1',
      ownerLogin: 'owner',
      body: '@owner Findings: the failure reproduces on a warm cache. Possible approach: reuse the cache key.',
      token: 'ghs_app',
      gh: github.runner,
      identity: IDENTITY,
    })
    expect(report.action).toBe('commented')
    expect(issue.comments).toHaveLength(1)
    expect(issue.comments[0]?.body).toContain('@owner')
    expect(issue.comments[0]?.body).toContain(report.marker)
    expect(issue.comments[0]?.author?.login).toBe('app/dsh-agent')
    const repeated = await publishStageReport({
      root,
      issue: issue.number,
      stage: 'explore',
      event: 'label-event-1',
      ownerLogin: 'owner',
      body: '@owner Findings: the failure reproduces on a warm cache. Possible approach: reuse the cache key.',
      token: 'ghs_app',
      gh: github.runner,
      identity: IDENTITY,
    })
    expect(repeated.action).toBe('unchanged')
    expect(issue.comments).toHaveLength(1)
    await expect(
      publishStageReport({
        root,
        issue: issue.number,
        stage: 'explore',
        event: 'label-event-2',
        ownerLogin: 'owner',
        body: 'No owner mention here',
        token: 'ghs_app',
        gh: github.runner,
        identity: IDENTITY,
      }),
    ).rejects.toThrow(/mention/u)
    await expect(
      publishStageReport({
        root,
        issue: issue.number,
        stage: 'explore',
        event: 'label-event-3',
        ownerLogin: 'owner',
        body: '@owner token ghp_AAAAAAAAAAAAAAAAAAAAAAAA',
        token: 'ghs_app',
        gh: github.runner,
        identity: IDENTITY,
      }),
    ).rejects.toBeInstanceOf(PublicationRejectedError)
  })

  it('does not duplicate an exploration report after an uncertain write', async () => {
    const { root, github } = await setup()
    const issue = github.seed({ title: 'Explore me', body: 'Owner text', labels: ['automation'] })
    github.failAfterComment = true
    await expect(
      publishStageReport({
        root,
        issue: issue.number,
        stage: 'explore',
        event: 'label-event-1',
        ownerLogin: 'owner',
        body: '@owner Findings: one report.',
        token: 'ghs_app',
        gh: github.runner,
        identity: IDENTITY,
      }),
    ).rejects.toThrow(/transient read failure/u)
    expect(issue.comments).toHaveLength(1)
    const recovered = await publishStageReport({
      root,
      issue: issue.number,
      stage: 'explore',
      event: 'label-event-1',
      ownerLogin: 'owner',
      body: '@owner Findings: one report.',
      token: 'ghs_app',
      gh: github.runner,
      identity: IDENTITY,
    })
    expect(recovered.action).toBe('unchanged')
    expect(issue.comments).toHaveLength(1)
  })

  it('requires the destination label confirmed before removing the consumed label and resumes each interrupted replacement', async () => {
    const { root, github } = await setup()
    const issue = github.seed({
      title: 'Issue',
      body: 'Owner text',
      labels: ['openspec-propose', 'unrelated'],
    })
    github.ignoreLabelEdit = true
    await expect(
      transitionIssueLabels({
        root,
        issue: issue.number,
        add: ['openspec-propose-done'],
        remove: ['openspec-propose'],
        token: 'ghs_app',
        gh: github.runner,
      }),
    ).rejects.toThrow(/did not confirm the destination label/u)
    expect(issue.labels).toContain('openspec-propose')
    expect(issue.labels).toContain('unrelated')
    github.ignoreLabelEdit = false
    const changed = await transitionIssueLabels({
      root,
      issue: issue.number,
      add: ['openspec-propose-done'],
      remove: ['openspec-propose'],
      token: 'ghs_app',
      gh: github.runner,
    })
    expect(changed.action).toBe('changed')
    expect(issue.labels).toEqual(['unrelated', 'openspec-propose-done'])
    // Destination already present, consumed label still present: resume removal.
    issue.labels.push('openspec-propose')
    const resumed = await transitionIssueLabels({
      root,
      issue: issue.number,
      add: ['openspec-propose-done'],
      remove: ['openspec-propose'],
      token: 'ghs_app',
      gh: github.runner,
    })
    expect(resumed.action).toBe('changed')
    expect(issue.labels).not.toContain('openspec-propose')
    expect(issue.labels).toContain('openspec-propose-done')
    expect(issue.labels).toContain('unrelated')
  })

  it('still refuses session identifiers, transcripts, private paths and credentials in ordinary publications', async () => {
    const { root, github, config } = await setup()
    for (const body of [
      'sessionId=abcdef123456',
      'assistant: personal session message',
      ['See C:', '\\\\', 'Users', '\\', 'owner', '\\', 'private.txt'].join(''),
      'client_secret=synthetic-example',
    ]) {
      await expect(
        publishDraft(
          input(root, github, config, {
            occurrence: `rejected-${body}`,
            body,
          }),
        ),
      ).rejects.toBeInstanceOf(PublicationRejectedError)
    }
    expect(github.calls).toEqual([])
  })

  it('publishes an exploration report and then replaces its request label without a proposal or discovery charge', async () => {
    const { root, github, config } = await setup()
    const issue = github.seed({
      title: 'Explore issue',
      body: 'Owner description',
      labels: ['openspec-explore', 'unrelated'],
    })
    const first = await completeExploreRequest({
      root,
      config,
      issue: issue.number,
      event: 'explore-label-1',
      ownerLogin: 'owner',
      body: 'Findings: reproduced on a warm cache. Possible approach: reuse the cache key.',
      token: 'ghs_app',
      gh: github.runner,
      identity: IDENTITY,
    })
    expect(first.report.action).toBe('commented')
    expect(first.labels.action).toBe('changed')
    expect(issue.comments).toHaveLength(1)
    expect(issue.comments[0]?.body).toContain('@owner')
    expect(issue.comments[0]?.body).toContain(first.report.marker)
    expect(issue.comments[0]?.author?.login).toBe('app/dsh-agent')
    expect(issue.labels).toEqual(['unrelated', 'openspec-explore-done'])
    // Exploration creates no change, proposal pull request, or discovery budget record.
    expect(github.calls.some((call) => call.args[0] === 'pr')).toBe(false)
    expect(github.calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'create')).toBe(
      false,
    )
    expect(await readPublication(root, 'exploratory')).toBeUndefined()
    const replay = await completeExploreRequest({
      root,
      config,
      issue: issue.number,
      event: 'explore-label-1',
      ownerLogin: 'owner',
      body: 'Findings: reproduced on a warm cache. Possible approach: reuse the cache key.',
      token: 'ghs_app',
      gh: github.runner,
      identity: IDENTITY,
    })
    expect(replay.report.action).toBe('unchanged')
    expect(replay.labels.action).toBe('unchanged')
    expect(issue.comments).toHaveLength(1)
  })

  it('publishes exploration only through the bound issue session tool action', async () => {
    const { root, github, config } = await setup()
    const issue = github.seed({
      title: 'Explore issue',
      body: 'Owner description',
      labels: ['openspec-explore', 'unrelated'],
    })
    await writeIssueBinding(root, {
      version: 1,
      repository: 'owner/repo',
      issue: issue.number,
      checkout: root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      participation: 'label-driven',
      stage: 'explore',
      stageHistory: [],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const tool = buildIssueTool({
      resolveRoot: () => root,
      gh: github.runner,
      token: () => Promise.resolve('ghs_app'),
      readConfig: () => config,
      now: () => 0,
      callerSessionId: (exec) => (exec.agent as { readonly id?: string } | undefined)?.id,
    })
    const args = {
      action: 'complete-explore',
      issue: issue.number,
      event: 'event-explore-1',
      body: 'Findings: reproduced on a warm cache. Possible approach: reuse the cache key.',
    }
    await expect(tool.execute(args, sessionExec('session-other'))).rejects.toThrow(/bound session/u)
    expect(github.calls).toEqual([])
    const first = (await tool.execute(args, sessionExec('session-7'))) as {
      report: { action: string; marker: string }
      labels: { action: string }
    }
    expect(first.report.action).toBe('commented')
    expect(first.labels.action).toBe('changed')
    expect(issue.comments).toHaveLength(1)
    expect(issue.comments[0]?.body).toContain('@owner')
    expect(issue.comments[0]?.body).toContain(first.report.marker)
    expect(issue.labels).toEqual(['unrelated', 'openspec-explore-done'])
    const binding = await readIssueBinding(root, issue.number)
    expect(binding?.stageHistory.at(-1)).toMatchObject({
      stage: 'explore',
      event: 'event-explore-1',
      status: 'completed',
      report: first.report.marker,
    })
    const replay = (await tool.execute(args, sessionExec('session-7'))) as {
      report: { action: string }
      labels: { action: string }
    }
    expect(replay.report.action).toBe('unchanged')
    expect(replay.labels.action).toBe('unchanged')
    expect(issue.comments).toHaveLength(1)
  })
})
