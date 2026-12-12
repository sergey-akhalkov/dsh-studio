import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { readBacklogConfig } from '../src/host/config.ts'
import { publishDraft } from '../src/host/publisher.ts'
import { writeIdentity } from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

interface FakeIssue {
  number: number
  title: string
  body: string
  labels: string[]
  comments: string[]
}

/** The smallest app-authored `gh` the publisher needs: list, create, view, comment. */
class FakeGithub implements CommandRunner {
  readonly calls: Array<readonly string[]> = []
  readonly issues: FakeIssue[] = []
  private next = 100

  run(command: string, args: readonly string[]): Promise<CommandResult> {
    expect(command).toBe('gh')
    this.calls.push(args)
    const [group, action] = args
    if (group === 'issue' && action === 'list') return Promise.resolve(ok('[]'))
    if (group === 'issue' && action === 'create') {
      const title = this.option(args, '--title')
      const body = this.option(args, '--body')
      const labels = this.options(args, '--label')
      const number = this.next
      this.next += 1
      this.issues.push({ number, title, body, labels, comments: [] })
      return Promise.resolve(ok(`https://github.com/owner/repo/issues/${String(number)}`))
    }
    if (group === 'issue' && action === 'view') {
      const issue = this.issues.find((entry) => entry.number === Number(args[2]))
      if (issue === undefined)
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
      return Promise.resolve(
        ok(
          JSON.stringify({
            number: issue.number,
            title: issue.title,
            body: issue.body,
            state: 'OPEN',
            labels: issue.labels.map((name) => ({ name })),
            author: { login: 'dsh-agent[bot]', is_bot: true },
            comments: issue.comments.map((body) => ({ body })),
          }),
        ),
      )
    }
    if (group === 'issue' && action === 'comment') {
      const issue = this.issues.find((entry) => entry.number === Number(args[2]))
      if (issue !== undefined) issue.comments.push(this.option(args, '--body'))
      return Promise.resolve(ok('https://github.com/owner/repo/issues/1#issuecomment-1'))
    }
    return Promise.resolve({ exitCode: 1, stdout: '', stderr: `unsupported gh ${args.join(' ')}` })
  }

  private option(args: readonly string[], name: string): string {
    const index = args.indexOf(name)
    return index === -1 ? '' : (args[index + 1] ?? '')
  }

  private options(args: readonly string[], name: string): string[] {
    const values: string[] = []
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === name && args[index + 1] !== undefined) values.push(args[index + 1] ?? '')
    }
    return values
  }
}

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-discovery-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(join(directory, 'openspec', 'changes'), { recursive: true })
  await writeFile(join(directory, 'README.md'), '# fixture\n', 'utf8')
  await writeIdentity(directory, {
    appLogin: 'dsh-agent[bot]',
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
  })
  return directory
}

const findingBody = [
  '## What',
  '',
  'The fixture renders a blank cell for an undeclared value.',
  '',
  '## Evidence',
  '',
  'The reproduction fails before the change.',
  '',
  '## Proposed change',
  '',
  'Render an explicit marker.',
  '',
  '## Acceptance',
  '',
  'A fixture expects the marker.',
  '',
  '## Environment',
  '',
  'DSH 0.2.2-rc.2; tracked paths only.',
].join('\n')

describe('discovery job publication', () => {
  it('files exploratory findings with the configured label and priority, capped per run', async () => {
    const root = await tempRoot()
    const fake = new FakeGithub()
    const config = readBacklogConfig(root)
    const published: string[] = []
    for (let index = 1; index <= 4; index += 1) {
      const result = await publishDraft({
        root,
        config,
        jobId: 'exploratory',
        title: `Exploratory finding ${String(index)}`,
        body: findingBody,
        labels: ['priority:2'],
        runId: 'run-1',
        token: 'token',
        gh: fake,
      })
      published.push(result.action)
    }
    expect(published).toEqual(['created', 'created', 'created', 'capped'])
    expect(fake.issues).toHaveLength(3)
    for (const issue of fake.issues) {
      expect(issue.labels).toContain('exploratory testing')
      expect(issue.labels).toContain('priority:2')
    }
  })

  it('files refactoring candidates with the refactoring label and no working-tree write', async () => {
    const root = await tempRoot()
    const fake = new FakeGithub()
    const before = (await readdir(root)).filter((name) => name !== '.dsh').sort()
    const result = await publishDraft({
      root,
      config: readBacklogConfig(root),
      jobId: 'refactoring',
      title: 'Extract the duplicated scan rule',
      body: findingBody,
      runId: 'run-2',
      token: 'token',
      gh: fake,
    })
    expect(result.action).toBe('created')
    expect(fake.issues[0]?.labels).toContain('refactoring')
    // Publication writes only private `.dsh` state: no working-tree file and no
    // change directory appears.
    const after = (await readdir(root)).filter((name) => name !== '.dsh').sort()
    expect(after).toEqual(before)
    expect(await readdir(join(root, 'openspec', 'changes'))).toEqual([])
  })

  it('publishes no issue beyond the registry cap even for distinct findings', async () => {
    const root = await tempRoot()
    const fake = new FakeGithub()
    const config = readBacklogConfig(root)
    const cap = config.jobs.find((job) => job.id === 'refactoring')?.cap ?? 0
    const actions: string[] = []
    for (let index = 1; index <= cap + 1; index += 1) {
      actions.push(
        (
          await publishDraft({
            root,
            config,
            jobId: 'refactoring',
            title: `Candidate ${String(index)}`,
            body: findingBody,
            runId: 'run-3',
            token: 'token',
            gh: fake,
          })
        ).action,
      )
    }
    expect(actions.filter((action) => action === 'created')).toHaveLength(cap)
    expect(actions.at(-1)).toBe('capped')
    expect(fake.issues).toHaveLength(cap)
  })
})
