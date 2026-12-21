import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectEvidence, type SessionQuery } from '../src/host/evidence.ts'
import { buildEvidenceTool, buildPublishTool, PUBLISH_TOOL } from '../src/host/index.ts'
import {
  type Command,
  type CommandResult,
  defaultPlanFile,
  loadProgress,
  lockFile,
  main,
  oneOffComment,
  type PendingWindow,
  type Plan,
  type Progress,
  positionsFileName,
  progressFile,
  publishPlan,
  sanitizePublic,
  saveProgress,
  windowFor,
} from '../src/host/publisher.ts'

const fsFault = vi.hoisted(() => ({ file: '', code: '' }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const read = actual.readFileSync as unknown as (...args: unknown[]) => unknown
  return {
    ...actual,
    readFileSync: ((file: unknown, ...rest: unknown[]) => {
      if (fsFault.code !== '' && String(file) === fsFault.file) {
        throw Object.assign(new Error(`${fsFault.code}: resource busy or locked`), {
          code: fsFault.code,
        })
      }
      return read(file, ...rest)
    }) as unknown as typeof actual.readFileSync,
  }
})

const NOW = Date.parse('2026-12-08T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const REPOSITORY = 'sergey-akhalkov/dsh-studio'
const APP_TOKEN = 'ghs_retro_installation'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  fsFault.file = ''
  fsFault.code = ''
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'session-retro-script-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(join(root, 'openspec', 'changes'), { recursive: true })
  return root
}

async function writeRepoFile(root: string, path: string, content: string): Promise<void> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
}

interface FakeIssue {
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  labels: string[]
  body: string
  comments: string[]
  pullRequest?: boolean
  timeline?: unknown[]
}

function ok(text: string): CommandResult {
  return { status: 0, stdout: text, stderr: '' }
}

function failed(text = 'stub failure'): CommandResult {
  return { status: 1, stdout: '', stderr: text }
}

/** An in-memory `gh` that records every invocation and persists mutations. */
class FakeGitHub {
  readonly calls: Array<{ program: string; args: string[]; env?: NodeJS.ProcessEnv }> = []
  readonly issues: FakeIssue[] = []
  /** Timestamp appended to timeline events recorded by fake mutations. */
  clock = '2026-12-08T12:00:00.000Z'
  readonly timelineReads: string[] = []
  labels = ['retro', 'retro:repeat', 'retro:hot']
  pageSize = 100
  nextNumber = 100
  lostCreateResponse = false
  failCreates = false
  apiFailure = false
  repoViewFailure = false
  labelListFailure = false
  authOk = true
  repoName = REPOSITORY
  changes: string[] = []
  tracked: string[] = ['README.md', 'scripts/x.ts', 'docs/plugins.md']
  /** Text appended to the stored title, simulating a mutated public title. */
  storedTitleSuffix = ''
  /** How `openspec list` fails, when it does. */
  openspecFailure: 'missing-cli' | 'no-root' | undefined

  readonly command: Command = (program, args, env) => {
    this.calls.push({ program, args: [...args], ...(env === undefined ? {} : { env }) })
    return this.handle(program, args)
  }

  handle(program: string, args: readonly string[]): CommandResult {
    if (program === 'git' && args[0] === 'ls-files') return ok(this.tracked.join('\n'))
    if (program === 'openspec' && args[0] === 'list') {
      if (this.openspecFailure === 'missing-cli') {
        return { status: null, stdout: '', stderr: 'spawn openspec ENOENT' }
      }
      if (this.openspecFailure === 'no-root') {
        return { status: 1, stdout: JSON.stringify({ root: null, changes: [] }), stderr: 'no root' }
      }
      return ok(
        JSON.stringify({
          root: { path: 'root' },
          changes: this.changes.map((name) => ({ name })),
        }),
      )
    }
    if (program !== 'gh') return failed(`unsupported program ${program}`)
    const [group, action, ...rest] = args
    if (group === 'repo' && action === 'view') {
      if (this.repoViewFailure) return failed('repo view unavailable')
      return ok(JSON.stringify({ nameWithOwner: this.repoName }))
    }
    if (group === 'auth' && action === 'status') {
      return this.authOk ? ok('Logged in') : failed('not logged in')
    }
    if (group === 'label' && action === 'list') {
      if (this.labelListFailure) return failed('label list unavailable')
      return ok(JSON.stringify(this.labels.map((name) => ({ name }))))
    }
    if (group === 'api' && action === '--paginate' && rest.at(-1)?.endsWith('/timeline') === true) {
      const url = rest.at(-1) ?? ''
      this.timelineReads.push(url)
      const number = Number(/\/issues\/(\d+)\/timeline/u.exec(url)?.[1] ?? Number.NaN)
      const issue = this.issue(number)
      if (issue?.timeline === undefined) return failed('timeline unavailable')
      return ok(JSON.stringify([issue.timeline]))
    }
    if (group === 'api' && action === '--jq') {
      if (this.apiFailure) return failed('api unavailable')
      // One page per call; the jq projection the script asks for carries only
      // the number and the pull-request flag, never an issue body.
      const query = rest[1] ?? ''
      const page = Number(/[?&]page=(\d+)/u.exec(query)?.[1] ?? '1')
      const start = (page - 1) * this.pageSize
      const entries = this.issues.slice(start, start + this.pageSize).map((issue) => ({
        number: issue.number,
        pull_request: issue.pullRequest === true ? {} : null,
      }))
      return ok(JSON.stringify(entries))
    }
    if (group === 'issue' && action === 'view') {
      const issue = this.issue(Number(rest[0]))
      if (issue === undefined) return failed(`no issue ${rest[0] ?? ''}`)
      return ok(
        JSON.stringify({
          number: issue.number,
          title: issue.title,
          state: issue.state,
          labels: issue.labels.map((name) => ({ name })),
          body: issue.body,
          comments: issue.comments.map((body) => ({ body })),
        }),
      )
    }
    if (group === 'issue' && action === 'create') {
      if (this.failCreates) return failed('create refused')
      const title = option(rest, '--title') ?? ''
      const body = option(rest, '--body') ?? ''
      const labels = optionAll(rest, '--label')
      const number = this.nextNumber
      this.nextNumber += 1
      this.issues.push({
        number,
        title: `${title}${this.storedTitleSuffix}`,
        state: 'OPEN',
        labels,
        body,
        comments: [],
      })
      // A lost response simulates a create that landed but whose client saw an error.
      if (this.lostCreateResponse) return failed('connection reset')
      return ok(`https://github.com/${REPOSITORY}/issues/${String(number)}`)
    }
    if (group === 'issue' && action === 'comment') {
      const issue = this.issue(Number(rest[0]))
      const body = option(rest, '--body') ?? ''
      if (issue !== undefined) {
        issue.comments.push(body)
        issue.timeline?.push({ event: 'commented', body, created_at: this.clock })
      }
      return ok(`https://github.com/${REPOSITORY}/issues/${rest[0] ?? ''}#issuecomment-1`)
    }
    if (group === 'issue' && action === 'edit') {
      const issue = this.issue(Number(rest[0]))
      const added = optionAll(rest, '--add-label')
      if (issue !== undefined) {
        issue.labels.push(...added)
        for (const label of added) {
          issue.timeline?.push({
            event: 'labeled',
            label: { name: label },
            created_at: this.clock,
          })
        }
      }
      return ok('edited')
    }
    if (group === 'issue' && action === 'close') {
      const issue = this.issue(Number(rest[0]))
      if (issue !== undefined) {
        issue.state = 'CLOSED'
        issue.timeline?.push({
          event: 'closed',
          state_reason: 'completed',
          created_at: this.clock,
        })
      }
      return ok('closed')
    }
    if (group === 'issue' && action === 'reopen') {
      const issue = this.issue(Number(rest[0]))
      if (issue !== undefined) {
        issue.state = 'OPEN'
        issue.timeline?.push({ event: 'reopened', created_at: this.clock })
      }
      return ok('reopened')
    }
    return failed(`unsupported gh ${args.join(' ')}`)
  }

  issue(number: number): FakeIssue | undefined {
    return this.issues.find((entry) => entry.number === number)
  }

  seed(fields: Partial<FakeIssue> & { number: number }): FakeIssue {
    const issue: FakeIssue = {
      title: 'Existing retro idea',
      state: 'OPEN',
      labels: ['retro'],
      body: '',
      comments: [],
      ...fields,
    }
    this.issues.push(issue)
    return issue
  }

  mutations(): Array<{ program: string; args: string[]; env?: NodeJS.ProcessEnv }> {
    return this.calls.filter(
      (call) =>
        call.program === 'gh' &&
        call.args[0] === 'issue' &&
        ['create', 'comment', 'edit', 'close', 'reopen'].includes(call.args[1] ?? ''),
    )
  }

  creates(): Array<{ program: string; args: string[]; env?: NodeJS.ProcessEnv }> {
    return this.mutations().filter((call) => call.args[1] === 'create')
  }
}

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

function optionAll(args: readonly string[], name: string): string[] {
  const values: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name && args[index + 1] !== undefined) values.push(args[index + 1] ?? '')
  }
  return values
}

function firstWindow(): PendingWindow {
  const to = new Date(NOW - DAY).toISOString()
  return { from: null, to, id: `start..${to}` }
}

function windowAfter(previous: PendingWindow, now: number): PendingWindow {
  const to = new Date(now - DAY).toISOString()
  return { from: previous.to, to, id: `${previous.to}..${to}` }
}

async function writePlan(root: string, plan: Plan): Promise<string> {
  const file = defaultPlanFile(root)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(plan, null, 2)}\n`, 'utf8')
  return file
}

function safeCandidate(key: string, rank: number): Plan['candidates'][number] {
  return {
    key,
    rank,
    title: `Add an acceptance fixture for ${key}`,
    body: [
      '## What',
      '',
      'A review finding was treated as a cause before the design named its trigger.',
      '',
      '## Evidence',
      '',
      'One observed window; the design missed the profile shape and the review repeated it.',
      '',
      '## Proposed change',
      '',
      "Add the missed shape to the design's acceptance fixture.",
      '',
      '## Acceptance',
      '',
      'The fixture fails before the design change and passes after it.',
      '',
      '## Environment',
      '',
      'DSH 0.2.2-rc.2; the repository checkout.',
    ].join('\n'),
  }
}

function planFor(
  window: { from: string | null; to: string },
  candidates: Plan['candidates'],
  options: {
    fullyObserved?: boolean
    processed?: Record<string, number>
    withheld?: string[]
  } = {},
): Plan {
  return {
    window: { from: window.from, to: window.to },
    fullyObserved: options.fullyObserved ?? true,
    ...(options.processed === undefined ? {} : { processed: options.processed }),
    candidates,
    ...(options.withheld === undefined ? {} : { withheld: options.withheld }),
  }
}

function runPublish(
  fake: FakeGitHub,
  root: string,
  planFile: string,
  now = NOW,
  readPositionsFile?: (file: string) => string,
): { result?: ReturnType<typeof publishPlan>; error?: Error } {
  try {
    return {
      result: publishPlan({
        root,
        planFile,
        command: fake.command,
        now,
        ...(readPositionsFile === undefined ? {} : { readPositionsFile }),
      }),
    }
  } catch (error) {
    return { error: error as Error }
  }
}

function outLines(): { lines: string[]; out: (line: string) => void } {
  const lines: string[] = []
  return { lines, out: (line) => lines.push(line) }
}

/** A completed same-workspace session fixture for the evidence collector. */
function completedSessionsQuery(
  root: string,
  sessions: ReadonlyArray<{ id: string; events: ReadonlyArray<FixtureEvent> }>,
): SessionQuery {
  const headers = new Map(
    sessions.map((session) => [
      session.id,
      { version: 4, id: session.id, cwd: root, createdAt: NOW - 2 * DAY },
    ]),
  )
  const eventsOf = (id: string) =>
    (sessions.find((session) => session.id === id)?.events ?? []).map((entry, index) => ({
      sessionId: id,
      seq: index + 1,
      type: entry.type,
      time: entry.time,
      data: entry.data ?? {},
      surface: 'current',
    }))
  return {
    listSessions: async () =>
      [...headers.values()].map((header) => ({ header, live: false, persisted: true })) as never,
    listEvents: async (sessionId) => eventsOf(String(sessionId)) as never,
    readSession: async (sessionId) =>
      ({
        session: headers.get(String(sessionId)),
        inheritedEventCount: 0,
        events: eventsOf(String(sessionId)),
      }) as never,
  }
}

interface FixtureEvent {
  readonly type: string
  readonly time: number
  readonly data?: Record<string, unknown>
}

function ownerText(text: string, time: number): FixtureEvent {
  return {
    type: 'user/message',
    time,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
  }
}

function turnEndEvent(time: number): FixtureEvent {
  return { type: 'turn/end', time, data: { turn: 1, reason: { kind: 'completed' } } }
}

/** Three quiet windows behind issue #11, whose fourth window is pending. */
function quietProgress(root: string, window: PendingWindow): void {
  saveProgress(progressFile(root), {
    version: 1,
    processed: {},
    quiet: { 11: { windows: ['w1', 'w2', 'w3'] } },
    recentWindows: [],
    pending: window,
  })
}

describe('session-retro sanitizer', () => {
  const tracked = new Set([
    'README.md',
    'scripts/x.ts',
    'docs/plugins.md',
    'packages/plugin-session-retro/SKILL.md',
  ])
  const windowsPath = ['C', ':', '\\', 'Users', '\\', 'Someone', '\\', 'repo.ts'].join('')
  const homePath = ['/', 'home', '/', 'someone', '/', 'private-project', '/', 'notes.md'].join('')
  const absolutePath = ['', 'tmp', 'someone', 'private', 'notes.md'].join('/')
  const password = ['hunter2', 'correct', 'horse'].join('')
  const sessionId = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-')
  const token = ['ghp', '_', 'abcdefghijklmnopqrst'].join('')

  // Every case sanitizes against this repository's tracked set: the checkout's
  // own owner/name pair is never a foreign project reference.
  const options = { tracked, repository: REPOSITORY }
  const optionsWith = (set: ReadonlySet<string>) => ({ tracked: set, repository: REPOSITORY })

  it('accepts ordinary content with a tracked repository-relative path', () => {
    expect(sanitizePublic('See `scripts/x.ts` and `docs/plugins.md`.', options)).toEqual([])
    expect(sanitizePublic('See README.md for the install steps.', options)).toEqual([])
    // Markup does not turn a safe word pair or this repository's own owner/name
    // into an untracked path.
    expect(sanitizePublic('Use `input/output` and `sergey-akhalkov/dsh-studio`.', options)).toEqual(
      [],
    )
    expect(
      sanitizePublic('See https://github.com/sergey-akhalkov/dsh-studio for the pattern.', options),
    ).toEqual([])
  })

  it('reports every prohibited data class without echoing its value', () => {
    const cases: Array<{ content: string; rule: string }> = [
      { content: `An example at ${windowsPath}`, rule: 'machine path' },
      { content: `Read ${homePath} for the example`, rule: 'machine path' },
      { content: 'Rooted at /etc/session-retro.conf', rule: 'absolute path' },
      { content: `See \`${absolutePath}\` for details.`, rule: 'absolute path' },
      { content: 'See ../outside/notes.md', rule: 'path traversal' },
      { content: `Session ${sessionId} failed.`, rule: 'session identifier' },
      { content: `<!-- hidden ${sessionId} -->`, rule: 'session identifier' },
      { content: `> ${'quoted session text '.repeat(20)}`, rule: 'session quote' },
      { content: '> Please stop rewriting unrelated files.', rule: 'session quote' },
      {
        content: 'The owner said "Please stop rewriting unrelated files." during the review.',
        rule: 'session quote',
      },
      {
        content: 'The owner said “Please stop rewriting unrelated files.” during the review.',
        rule: 'session quote',
      },
      {
        content: 'The owner said «Please stop rewriting unrelated files.» during the review.',
        rule: 'session quote',
      },
      {
        content: 'See scratch.c for the fixture.',
        rule: 'untracked path reference',
      },
      {
        content: 'See [example](</tmp/someone/private/notes.md>) for the output.',
        rule: 'absolute path',
      },
      {
        content: 'The owner replied "No." to the proposal.',
        rule: 'session quote',
      },
      {
        content: 'The owner said:\n\n"Please stop rewriting unrelated files."\n\nand moved on.',
        rule: 'session quote',
      },
      { content: `Use ${token} for the API.`, rule: 'credential or token value' },
      {
        content: `{"password": "${password}"}`,
        rule: 'credential or token value',
      },
      { content: `The stored password: ${password}`, rule: 'credential or token value' },
      {
        content: ['-----BEGIN', 'OPENSSH', 'PRIVATE KEY-----'].join(' '),
        rule: 'credential',
      },
      {
        content: 'See packages/plugin-session-retro/src/host/missing.ts',
        rule: 'untracked path reference',
      },
      { content: 'See retro-notes.md for the details.', rule: 'untracked path reference' },
      { content: 'Compare other-org/foreign-repo for the pattern.', rule: 'foreign project name' },
      {
        content: 'Compare other-org/private_repo for the pattern.',
        rule: 'foreign project name',
      },
      {
        content: 'See https://github.com/other-org/foreign-repo for the pattern.',
        rule: 'foreign project name',
      },
      { content: '   ', rule: 'empty content' },
    ]
    for (const entry of cases) {
      const rules = sanitizePublic(entry.content, options).map((issue) => issue.rule)
      expect(rules.join('; '), entry.rule).toContain(entry.rule)
      // The diagnostic names the rule only; never the rejected value.
      expect(rules.join(' ')).not.toContain('Someone')
      expect(rules.join(' ')).not.toContain('abcdefghijklmnopqrst')
      expect(rules.join(' ')).not.toContain(sessionId)
      expect(rules.join(' ')).not.toContain(password)
      expect(rules.join(' ')).not.toContain(absolutePath)
    }
  })

  it('reports an untracked reference that hides inside an HTML comment', () => {
    const rules = sanitizePublic('<!-- see packages/missing/file.ts -->', options).map(
      (issue) => issue.rule,
    )
    expect(rules).toContain('untracked path reference')
  })

  it('treats a closing HTML tag and an abbreviation as ordinary markup', () => {
    expect(sanitizePublic('Use <details><summary>Evidence</summary></details>.', options)).toEqual(
      [],
    )
    expect(sanitizePublic('The tag `</summary>` closes the disclosure.', options)).toEqual([])
    expect(sanitizePublic('For example, e.g. a fixture renders the blank cell.', options)).toEqual(
      [],
    )
  })

  it('checks a recognized root-level file whatever its extension', () => {
    const withCsv = new Set([...tracked, 'fixture.csv'])
    expect(sanitizePublic('See fixture.csv for the shape.', optionsWith(withCsv))).toEqual([])
    expect(
      sanitizePublic('See private-data.csv for the shape.', options).map((i) => i.rule),
    ).toContain('untracked path reference')
  })

  it('recognizes a one-letter extension but not a manifest field or an abbreviation', () => {
    const withC = new Set([...tracked, 'fixture.c'])
    expect(sanitizePublic('See fixture.c for the shape.', optionsWith(withC))).toEqual([])
    expect(
      sanitizePublic('See scratch.c for the shape.', options).map((issue) => issue.rule),
    ).toContain('untracked path reference')
    expect(
      sanitizePublic('A manifest without an `engines.node` field renders a blank cell.', options),
    ).toEqual([])
    expect(sanitizePublic('For example, e.g. a fixture renders the blank cell.', options)).toEqual(
      [],
    )
  })

  it('checks a Markdown link destination in angle brackets as a path, not as a tag', () => {
    const rules = sanitizePublic(
      'See [example](</tmp/someone/notes.md>) for the output.',
      options,
    ).map((issue) => issue.rule)
    expect(rules).toContain('absolute path')
    expect(sanitizePublic('See <details><summary>Evidence</summary></details>.', options)).toEqual(
      [],
    )
  })

  it('checks a Markdown link target against Git whatever it is named', () => {
    expect(sanitizePublic('See [the readme](README.md) for the steps.', options)).toEqual([])
    expect(
      sanitizePublic('See [the collected table](engines.csv) for the shape.', options).map(
        (issue) => issue.rule,
      ),
    ).toContain('untracked path reference')
    // A manifest field in ordinary text stays configuration, not a link target.
    expect(
      sanitizePublic('A manifest without an `engines.node` field renders a blank cell.', options),
    ).toEqual([])
  })
})

describe('session-retro preflight and inventory', () => {
  it('stops with one remedy before any public write when a label is missing', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    fake.labels = ['retro']
    const { lines, out } = outLines()
    const errors: string[] = []
    const code = main(['preflight', '--json'], {
      root,
      command: fake.command,
      now: NOW,
      out,
      err: (line) => errors.push(line),
    })
    expect(code).toBe(2)
    expect(errors.join(' ')).toContain('missing retro labels (retro:repeat, retro:hot)')
    expect(fake.mutations()).toEqual([])
    expect(lines).toEqual([])
  })

  it('stops when the repository identity or authentication is wrong', async () => {
    const root = await tempRepo()
    const wrongRepo = new FakeGitHub()
    // No hardcoded slug: any checkout repository is valid, but an unreadable
    // owner/name response is not.
    wrongRepo.repoName = 'someone'
    const errors: string[] = []
    expect(
      main(['preflight'], {
        root,
        command: wrongRepo.command,
        now: NOW,
        err: (line) => errors.push(line),
      }),
    ).toBe(2)
    expect(errors.join(' ')).toContain('reported no repository')

    const unauthenticated = new FakeGitHub()
    unauthenticated.authOk = false
    expect(
      main(['preflight'], {
        root,
        command: unauthenticated.command,
        now: NOW,
        err: (line) => errors.push(line),
      }),
    ).toBe(2)
    expect(errors.join(' ')).toContain('gh is not authenticated')
  })

  it('freezes the window and reuses the same pending window on a retry', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const first = outLines()
    expect(
      main(['preflight', '--json'], {
        root,
        command: fake.command,
        now: NOW,
        out: first.out,
        err: () => undefined,
      }),
    ).toBe(0)
    const payload = JSON.parse(first.lines[0] ?? '{}') as {
      window: PendingWindow
      firstRun: boolean
      pending: boolean
    }
    expect(payload.firstRun).toBe(true)
    expect(payload.pending).toBe(false)
    expect(payload.window).toEqual(firstWindow())

    const second = outLines()
    expect(
      main(['preflight', '--json'], {
        root,
        command: fake.command,
        now: NOW + 7 * DAY,
        out: second.out,
        err: () => undefined,
      }),
    ).toBe(0)
    const retry = JSON.parse(second.lines[0] ?? '{}') as { window: PendingWindow; pending: boolean }
    expect(retry.pending).toBe(true)
    expect(retry.window).toEqual(firstWindow())
  })

  it('distinguishes a missing OpenSpec CLI from a missing OpenSpec root', async () => {
    const root = await tempRepo()
    const missingCli = new FakeGitHub()
    missingCli.openspecFailure = 'missing-cli'
    const missingErrors: string[] = []
    expect(
      main(['preflight', '--json'], {
        root,
        command: missingCli.command,
        now: NOW,
        out: () => undefined,
        err: (line) => missingErrors.push(line),
      }),
    ).toBe(2)
    expect(missingErrors.join(' ')).toContain('the OpenSpec CLI could not run')
    expect(missingErrors.join(' ')).toContain('npm install -g @fission-ai/openspec')
    expect(missingErrors.join(' ')).not.toContain('no OpenSpec root')

    const noRoot = new FakeGitHub()
    noRoot.openspecFailure = 'no-root'
    const noRootErrors: string[] = []
    expect(
      main(['preflight', '--json'], {
        root,
        command: noRoot.command,
        now: NOW,
        out: () => undefined,
        err: (line) => noRootErrors.push(line),
      }),
    ).toBe(2)
    expect(noRootErrors.join(' ')).toContain('no OpenSpec root')
  })

  it('races no live publisher: preflight needs the same lock as publish', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    await mkdir(join(root, '.dsh', 'session-retro'), { recursive: true })
    await writeFile(lockFile(root), '{"pid":1}\n', 'utf8')
    const errors: string[] = []
    const code = main(['preflight', '--json'], {
      root,
      command: fake.command,
      now: NOW,
      out: () => undefined,
      err: (line) => errors.push(line),
    })
    // A preflight that cannot take the lock must not read or rewrite the
    // progress a publisher is finishing.
    expect(code).toBe(1)
    expect(errors.join(' ')).toContain('publisher holds the lock')
    expect(existsSync(progressFile(root))).toBe(false)
    expect(fake.mutations()).toEqual([])
  })

  it('runs preflight under plain Node without a TypeScript transform', async () => {
    const root = await tempRepo()
    const script = fileURLToPath(new URL('../src/host/publisher.ts', import.meta.url))
    const result = spawnSync(process.execPath, [script, 'preflight', '--json'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60_000,
      // An empty PATH keeps the check hermetic: preflight must load the module
      // and report its first missing prerequisite instead of finding a real CLI.
      env: { ...process.env, PATH: '' },
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(2)
    // A parameter property or another transform-only syntax fails module load
    // before main() runs; preflight prints its remedy and exits 2 instead.
    expect(result.stderr).toContain('session-retro:')
    expect(result.stderr).not.toContain('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX')
  })

  it('ships the bundled publisher entry the acceptance harness runs', () => {
    // The manual acceptance driver starts this built file; a moved entry or a
    // missing build makes the harness fail before its first check.
    const entry = fileURLToPath(new URL('../lib/publisher.js', import.meta.url))
    expect(existsSync(entry)).toBe(true)
    const result = spawnSync(process.execPath, [entry, '--help'], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, PATH: '' },
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('usage: session-retro')
  })

  it('reads every inventory page and preserves an incomplete inventory as a failure', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    for (let number = 1; number <= 100; number += 1) {
      fake.seed({ number, title: `Issue ${String(number)}`, body: '' })
    }
    // The issues endpoint also lists pull requests; a page must not invent an
    // issue for one. A page shorter than the requested size ends the walk.
    fake.seed({ number: 101, title: 'A pull request', body: '', pullRequest: true })
    const lines: string[] = []
    expect(
      main(['inventory', '--json'], {
        root,
        command: fake.command,
        now: NOW,
        out: (line) => lines.push(line),
        err: () => undefined,
      }),
    ).toBe(0)
    const payload = JSON.parse(lines[0] ?? '{}') as { complete: boolean; issues: unknown[] }
    expect(payload.complete).toBe(true)
    expect(payload.issues).toHaveLength(100)
    const apiCalls = fake.calls.filter((call) => call.program === 'gh' && call.args[0] === 'api')
    expect(apiCalls).toHaveLength(2)
    for (const call of apiCalls) {
      expect(call.args).not.toContain('--slurp')
      expect(call.args).not.toContain('--paginate')
      expect(call.args.at(-1)).toContain('page=')
    }

    const broken = new FakeGitHub()
    broken.apiFailure = true
    const errors: string[] = []
    expect(
      main(['inventory', '--json'], {
        root,
        command: broken.command,
        now: NOW,
        out: () => undefined,
        err: (line) => errors.push(line),
      }),
    ).toBe(1)
    expect(errors.join(' ')).toContain('inventory is incomplete')
  })
})

describe('session-retro publication', () => {
  it('creates one issue through the sanitizer with hidden markers and an exact read-back', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const plan = planFor(firstWindow(), [safeCandidate('idea-create-1', 1)])
    const planFile = await writePlan(root, plan)
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.created).toHaveLength(1)
    expect(fake.creates()).toHaveLength(1)
    const issue = fake.issues[0]
    expect(issue?.labels).toEqual(['retro'])
    expect(issue?.body).toContain('<!-- dsh-studio:retro-key=idea-create-1 -->')
    expect(issue?.body).toContain(`<!-- dsh-studio:retro-window=${firstWindow().id} -->`)
    expect(existsSync(planFile)).toBe(false)

    const progress = JSON.parse(await readFile(progressFile(root), 'utf8')) as Progress
    expect(progress.pending).toBeUndefined()
    expect(progress.lastCutoff).toBe(firstWindow().to)
    expect(progress.recentWindows.at(-1)?.fullyObserved).toBe(true)
    // The public call surface is the repository, auth, labels, inventory, and issues.
    const groups = new Set(
      fake.calls.filter((call) => call.program === 'gh').map((call) => call.args[0]),
    )
    for (const group of groups) expect(['repo', 'auth', 'label', 'api', 'issue']).toContain(group)
  })

  it('sends no write when a hidden marker carries a session identifier', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const sessionId = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-')
    const candidate = {
      ...safeCandidate('idea-unsafe-1', 1),
      body: `${safeCandidate('idea-unsafe-1', 1).body ?? ''}\n\n<!-- note ${sessionId} -->`,
    }
    const planFile = await writePlan(root, planFor(firstWindow(), [candidate]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('session identifier')
    expect(error?.message).not.toContain(sessionId)
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
    expect(JSON.parse(await readFile(progressFile(root), 'utf8')).pending).toBeDefined()
  })

  it('rejects a foreign project name in either form before any write', async () => {
    for (const foreign of [
      'Compare other-org/private_repo for the pattern.',
      'See https://github.com/other-org/foreign-repo for the pattern.',
    ]) {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const base = safeCandidate('idea-foreign-1', 1)
      const planFile = await writePlan(
        root,
        planFor(firstWindow(), [
          { ...base, body: `${base.body ?? ''}\n\n## Evidence\n\n${foreign}` },
        ]),
      )
      const { error } = runPublish(fake, root, planFile)
      expect(error?.message).toContain('foreign project name')
      expect(error?.message).not.toContain('other-org')
      expect(fake.mutations()).toEqual([])
      expect(existsSync(planFile)).toBe(true)
    }
  })

  it('blocks contaminated title, body, and comment variants before the write endpoint', async () => {
    const sessionId = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-')

    const titleRoot = await tempRepo()
    const titleFake = new FakeGitHub()
    const titlePlan = planFor(firstWindow(), [
      { ...safeCandidate('idea-title-001', 1), title: `Retro ${sessionId}` },
    ])
    const titleRun = runPublish(titleFake, titleRoot, await writePlan(titleRoot, titlePlan))
    expect(titleRun.error?.message).toContain('title rejected')
    // A rejected candidate is named by field or number, never by its key.
    expect(titleRun.error?.message).not.toContain('idea-title-001')
    expect(titleFake.mutations()).toEqual([])

    const bodyRoot = await tempRepo()
    const bodyFake = new FakeGitHub()
    const bodyPlan = planFor(firstWindow(), [
      {
        ...safeCandidate('idea-body-0001', 1),
        body: `${safeCandidate('idea-body-0001', 1).body ?? ''}\n\n${['ghp', '_', 'abcdefghijklmnopqrst'].join('')}`,
      },
    ])
    const bodyRun = runPublish(bodyFake, bodyRoot, await writePlan(bodyRoot, bodyPlan))
    expect(bodyRun.error?.message).toContain('credential or token value')
    expect(bodyFake.mutations()).toEqual([])

    const commentRoot = await tempRepo()
    const commentFake = new FakeGitHub()
    commentFake.seed({
      number: 21,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-comment-02 -->',
    })
    const commentPlan = planFor(firstWindow(), [
      {
        key: 'idea-comment-02',
        rank: 1,
        comment: `A recurrence quoting a session ${sessionId}.`,
      },
    ])
    const commentRun = runPublish(
      commentFake,
      commentRoot,
      await writePlan(commentRoot, commentPlan),
    )
    expect(commentRun.error?.message).toContain('comment rejected')
    expect(commentFake.mutations()).toEqual([])
  })

  it('sends no write when a credential field reaches a create body', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const password = ['hunter2', 'correct', 'horse'].join('')
    const base = safeCandidate('idea-password-1', 1).body ?? ''
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [
        {
          ...safeCandidate('idea-password-1', 1),
          body: `${base}\n\n\`\`\`json\n{"password": "${password}"}\n\`\`\``,
        },
      ]),
    )
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('credential or token value')
    expect(error?.message).not.toContain(password)
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
    expect(JSON.parse(await readFile(progressFile(root), 'utf8')).pending).toBeDefined()
  })

  it('sends no write when a short owner quote reaches public evidence', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const candidate = safeCandidate('idea-quote-01', 1)
    const quoted = (candidate.body ?? '').replace(
      'One observed window; the design missed the profile shape and the review repeated it.',
      '> Please stop rewriting unrelated files.',
    )
    expect(quoted).toContain('> Please stop rewriting unrelated files.')
    const planFile = await writePlan(root, planFor(firstWindow(), [{ ...candidate, body: quoted }]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('session quote')
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
    expect(JSON.parse(await readFile(progressFile(root), 'utf8')).pending).toBeDefined()
  })

  it('sends no write when a short owner reply is quoted inside an ordinary sentence', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const candidate = safeCandidate('idea-quote-02', 1)
    const quoted = (candidate.body ?? '').replace(
      'One observed window; the design missed the profile shape and the review repeated it.',
      'The owner said "Please stop rewriting unrelated files." during the review.',
    )
    const planFile = await writePlan(root, planFor(firstWindow(), [{ ...candidate, body: quoted }]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('session quote')
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
    expect(JSON.parse(await readFile(progressFile(root), 'utf8')).pending).toBeDefined()
  })

  it('rejects an untracked root-level file with an unlisted extension and accepts a tracked one', async () => {
    const untrackedRoot = await tempRepo()
    const untrackedFake = new FakeGitHub()
    const candidate = safeCandidate('idea-csv-0001', 1)
    const body = `${candidate.body ?? ''}\n\nSee private-data.csv for the fixture shape.`
    const untrackedFile = await writePlan(
      untrackedRoot,
      planFor(firstWindow(), [{ ...candidate, body }]),
    )
    const untracked = runPublish(untrackedFake, untrackedRoot, untrackedFile)
    expect(untracked.error?.message).toContain('untracked path reference')
    expect(untracked.error?.message).not.toContain('private-data.csv')
    expect(untrackedFake.mutations()).toEqual([])
    expect(existsSync(untrackedFile)).toBe(true)

    const trackedRoot = await tempRepo()
    const trackedFake = new FakeGitHub()
    trackedFake.tracked.push('fixture-data.csv')
    const trackedFile = await writePlan(
      trackedRoot,
      planFor(firstWindow(), [
        {
          ...candidate,
          body: `${candidate.body ?? ''}\n\nSee fixture-data.csv for the fixture shape.`,
        },
      ]),
    )
    const tracked = runPublish(trackedFake, trackedRoot, trackedFile)
    expect(tracked.error).toBeUndefined()
    expect(tracked.result?.created).toHaveLength(1)
    expect(trackedFake.creates()).toHaveLength(1)
  })

  it('sends no write for an untracked Markdown link target that looks like a manifest field', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const candidate = safeCandidate('idea-engines-1', 1)
    const body = `${candidate.body ?? ''}\n\nSee [the collected table](engines.csv) for the shape.`
    const planFile = await writePlan(root, planFor(firstWindow(), [{ ...candidate, body }]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('untracked path reference')
    expect(error?.message).not.toContain('engines.csv')
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
  })

  it('accepts a tracked one-letter extension and rejects three bypass variants before any write', async () => {
    const cases = [
      {
        content: 'The owner said «Please stop rewriting unrelated files.» during the review.',
        rule: 'session quote',
        key: 'idea-guillemet-1',
      },
      {
        content: 'See scratch.c for the fixture shape.',
        rule: 'untracked path reference',
        key: 'idea-one-letter-1',
      },
      {
        content: 'See [example](</tmp/someone/notes.md>) for the output.',
        rule: 'absolute path',
        key: 'idea-link-angle-1',
      },
    ]
    for (const entry of cases) {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const candidate = safeCandidate(entry.key, 1)
      const planFile = await writePlan(
        root,
        planFor(firstWindow(), [
          { ...candidate, body: `${candidate.body ?? ''}\n\n${entry.content}` },
        ]),
      )
      const { error } = runPublish(fake, root, planFile)
      expect(error?.message, entry.rule).toContain(entry.rule)
      expect(error?.message).not.toContain(entry.content)
      expect(fake.mutations()).toEqual([])
      expect(existsSync(planFile)).toBe(true)
    }

    const trackedRoot = await tempRepo()
    const trackedFake = new FakeGitHub()
    trackedFake.tracked.push('fixture.c')
    const trackedCandidate = safeCandidate('idea-one-letter-ok', 1)
    const trackedPlanFile = await writePlan(
      trackedRoot,
      planFor(firstWindow(), [
        {
          ...trackedCandidate,
          body: `${trackedCandidate.body ?? ''}\n\nSee fixture.c for the fixture shape.`,
        },
      ]),
    )
    const tracked = runPublish(trackedFake, trackedRoot, trackedPlanFile)
    expect(tracked.error).toBeUndefined()
    expect(trackedFake.creates()).toHaveLength(1)
  })

  it('accepts the complete synthetic SKILL example against the real tracked list', async () => {
    const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
    const skill = readFileSync(
      join(repoRoot, 'packages/plugin-session-retro/assets/session-retro/SKILL.md'),
      'utf8',
    )
    const example =
      /A complete synthetic example[^\n]*\n\n```markdown\n([\s\S]*?)\n```/u.exec(skill)?.[1] ?? ''
    expect(example).toContain('## Environment')
    const tracked = new Set(
      execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    )
    expect(sanitizePublic(example, { tracked, repository: REPOSITORY })).toEqual([])

    const root = await tempRepo()
    const fake = new FakeGitHub()
    fake.tracked = [...tracked]
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [{ ...safeCandidate('idea-skill-example', 1), body: example }]),
    )
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.created).toHaveLength(1)
  })

  it('sends no write for a backticked absolute path or an untracked root-level file', async () => {
    const absoluteRoot = await tempRepo()
    const absoluteFake = new FakeGitHub()
    const absolutePath = ['', 'tmp', 'someone', 'private', 'notes.md'].join('/')
    const absolutePlan = planFor(firstWindow(), [
      {
        ...safeCandidate('idea-absolute-1', 1),
        body: `${safeCandidate('idea-absolute-1', 1).body ?? ''}\n\nSee \`${absolutePath}\` for the output.`,
      },
    ])
    const absoluteFile = await writePlan(absoluteRoot, absolutePlan)
    const absoluteRun = runPublish(absoluteFake, absoluteRoot, absoluteFile)
    expect(absoluteRun.error?.message).toContain('absolute path')
    expect(absoluteRun.error?.message).not.toContain(absolutePath)
    expect(absoluteFake.mutations()).toEqual([])
    expect(existsSync(absoluteFile)).toBe(true)

    const fileRoot = await tempRepo()
    const fileFake = new FakeGitHub()
    const filePlan = planFor(firstWindow(), [
      {
        ...safeCandidate('idea-untracked-1', 1),
        body: `${safeCandidate('idea-untracked-1', 1).body ?? ''}\n\nSee retro-notes.md for the output.`,
      },
    ])
    const filePlanFile = await writePlan(fileRoot, filePlan)
    const fileRun = runPublish(fileFake, fileRoot, filePlanFile)
    expect(fileRun.error?.message).toContain('untracked path reference')
    expect(fileFake.mutations()).toEqual([])
    expect(existsSync(filePlanFile)).toBe(true)
  })

  it('keeps the plan pending when the stored title differs from the approved one', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    fake.storedTitleSuffix = ' (edited later)'
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [safeCandidate('idea-title-drift', 1)]),
    )
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('does not carry the approved title')
    expect(fake.creates()).toHaveLength(1)
    expect(existsSync(planFile)).toBe(true)
    const progress = JSON.parse(await readFile(progressFile(root), 'utf8')) as Progress
    expect(progress.pending).toEqual(firstWindow())
    expect(progress.lastCutoff).toBeUndefined()
  })

  it('keeps the plan pending when a reconciled create carries a different title', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const candidate = safeCandidate('idea-reconcile-drift', 1)
    fake.seed({
      number: 100,
      title: 'A different stored title',
      labels: ['retro'],
      body: `${(candidate.body ?? '').trimEnd()}\n\n<!-- dsh-studio:retro-key=${candidate.key} -->\n<!-- dsh-studio:retro-window=${window.id} -->\n`,
    })
    const planFile = await writePlan(root, planFor(window, [candidate]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('approved title from the interrupted create')
    expect(fake.creates()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
    expect(JSON.parse(await readFile(progressFile(root), 'utf8')).pending).toBeDefined()
  })

  it('keeps the plan pending when a marked comment carries different text', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const issue = fake.seed({
      number: 21,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-comment-drift -->',
      comments: [`A different recurrence.\n\n<!-- dsh-studio:retro-window=${window.id} -->\n`],
    })
    const planFile = await writePlan(
      root,
      planFor(window, [
        { key: 'idea-comment-drift', rank: 1, comment: 'The approved recurrence text.' },
      ]),
    )
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('marked comment with different text')
    expect(issue.comments).toHaveLength(1)
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
    expect(JSON.parse(await readFile(progressFile(root), 'utf8')).pending).toBeDefined()
  })

  it('withholds an owned candidate whose public Fixes issue is missing', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      'openspec/changes/owned-missing/proposal.md',
      '# Proposal\n\nFixes #77\n',
    )
    await writeRepoFile(root, 'openspec/changes/owned-missing/tasks.md', '# Tasks\n')
    const fake = new FakeGitHub()
    fake.changes = ['owned-missing']
    const candidate = {
      ...safeCandidate('idea-owned-missing', 1),
      owningChange: 'owned-missing',
      comment: 'The active change owns this intervention.',
    }
    const planFile = await writePlan(root, planFor(firstWindow(), [candidate]))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(fake.creates()).toEqual([])
    expect(result?.created).toEqual([])
    expect(result?.commented).toEqual([])
    expect(JSON.stringify(result?.withheld)).toContain(
      'names issue #77, which is not in the inventory',
    )
    expect(existsSync(planFile)).toBe(false)
  })

  it('refuses a create that omits a publication section', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const candidate = {
      ...safeCandidate('idea-sections-1', 1),
      body: '## What\n\nThe panel rendered a blank row instead of the intended placeholder.\n',
    }
    const planFile = await writePlan(root, planFor(firstWindow(), [candidate]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('"Evidence"')
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
  })

  it('does not count an HTML comment as a filled publication section', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const candidate = safeCandidate('idea-comment-section', 1)
    const body = (candidate.body ?? '').replace(
      'One observed window; the design missed the profile shape and the review repeated it.',
      '<!-- synthetic evidence withheld -->',
    )
    const planFile = await writePlan(root, planFor(firstWindow(), [{ ...candidate, body }]))
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('"Evidence"')
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
  })

  it('does not let a one-off mention in an evidence comment hide its window', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const issue = fake.seed({
      number: 32,
      labels: ['retro'],
      body: [
        'A recurring idea.',
        '',
        '<!-- dsh-studio:retro-key=idea-one-off-mention -->',
        '<!-- dsh-studio:retro-window=start..2026-10-01T00:00:00.000Z -->',
      ].join('\n'),
      comments: [
        [
          'An independent observation mentions retro:one-off in passing.',
          '',
          '<!-- dsh-studio:retro-window=start..2026-11-01T00:00:00.000Z -->',
        ].join('\n'),
      ],
    })
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(
      root,
      planFor(window, [
        { key: 'idea-one-off-mention', rank: 1, comment: 'A third independent window.' },
      ]),
    )
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    // The mention is not the generated close block, so its window counts.
    expect(issue.labels).toEqual(['retro', 'retro:repeat', 'retro:hot'])
    expect(result?.commented).toEqual([32])
  })

  it('does not let a one-off close comment raise the recurrence labels', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const issue = fake.seed({
      number: 31,
      labels: ['retro'],
      body: [
        'A recurring idea.',
        '',
        '<!-- dsh-studio:retro-key=idea-closed-hot -->',
        '<!-- dsh-studio:retro-window=start..2026-01-01T00:00:00.000Z -->',
      ].join('\n'),
      comments: [
        [
          oneOffComment(),
          '',
          '<!-- dsh-studio:retro-window=start..2026-02-01T00:00:00.000Z -->',
        ].join('\n'),
      ],
    })
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(
      root,
      planFor(window, [{ key: 'idea-closed-hot', rank: 1, comment: 'A new observation.' }]),
    )
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    // The close marker is lifecycle state, not a third observation window.
    expect(issue.labels).toEqual(['retro', 'retro:repeat'])
    expect(result?.commented).toEqual([31])
  })

  it('caps creates at three, ranks the candidates, and reports the overflow privately', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const candidates = [
      safeCandidate('idea-cap-0001', 2),
      safeCandidate('idea-cap-0002', 1),
      safeCandidate('idea-cap-0003', 4),
      safeCandidate('idea-cap-0004', 3),
    ]
    const planFile = await writePlan(root, planFor(firstWindow(), candidates))
    const { result } = runPublish(fake, root, planFile)
    expect(fake.creates()).toHaveLength(3)
    expect(result?.created).toHaveLength(3)
    expect(result?.withheld).toEqual([
      { key: 'idea-cap-0003', reason: 'beyond the 3-create ceiling for this window' },
    ])
    // The two highest-ranked and the fourth-ranked-by-elimination fill the cap.
    expect(fake.issues.map((issue) => issue.title)).toEqual([
      'Add an acceptance fixture for idea-cap-0002',
      'Add an acceptance fixture for idea-cap-0001',
      'Add an acceptance fixture for idea-cap-0004',
    ])
  })

  it('honours a configured retro cap below the global ceiling', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      '.dsh/backlog.json',
      JSON.stringify({ jobs: [{ id: 'retro', cap: 1 }] }),
    )
    const fake = new FakeGitHub()
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [
        safeCandidate('idea-cap-one-1', 1),
        safeCandidate('idea-cap-one-2', 2),
      ]),
    )
    const { result } = runPublish(fake, root, planFile)
    expect(fake.creates()).toHaveLength(1)
    expect(result?.created).toHaveLength(1)
    expect(result?.withheld).toEqual([
      { key: 'idea-cap-one-2', reason: 'beyond the 1-create ceiling for this window' },
    ])
  })

  it('keeps the global ceiling when the configured cap is higher', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      '.dsh/backlog.json',
      JSON.stringify({ jobs: [{ id: 'retro', cap: 9 }] }),
    )
    const fake = new FakeGitHub()
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [
        safeCandidate('idea-cap-many-1', 1),
        safeCandidate('idea-cap-many-2', 2),
        safeCandidate('idea-cap-many-3', 3),
        safeCandidate('idea-cap-many-4', 4),
      ]),
    )
    const { result } = runPublish(fake, root, planFile)
    expect(fake.creates()).toHaveLength(3)
    expect(result?.created).toHaveLength(3)
    expect(result?.withheld).toEqual([
      { key: 'idea-cap-many-4', reason: 'beyond the 3-create ceiling for this window' },
    ])
  })

  it('replays a created window without a second create and keeps the ceiling', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const plan = planFor(firstWindow(), [
      safeCandidate('idea-replay-1', 1),
      safeCandidate('idea-replay-2', 2),
      safeCandidate('idea-replay-3', 3),
      safeCandidate('idea-replay-4', 4),
    ])
    const planFile = await writePlan(root, plan)
    expect(runPublish(fake, root, planFile).error).toBeUndefined()
    expect(fake.creates()).toHaveLength(3)

    // Simulate the success path not committing: the window stays pending.
    const progress = loadProgress(progressFile(root))
    const pending = firstWindow()
    const replayProgress: Progress = { ...progress, pending }
    saveProgress(progressFile(root), replayProgress)
    await writePlan(root, plan)
    const replay = runPublish(fake, root, planFile)
    expect(replay.error).toBeUndefined()
    expect(fake.creates()).toHaveLength(3)
    expect(replay.result?.reconciled).toHaveLength(3)
    expect(replay.result?.created).toEqual([])
  })

  it('records a recurrence, raises priority, and reopens a closed issue once per window', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const firstPlanFile = await writePlan(
      root,
      planFor(firstWindow(), [safeCandidate('idea-repeat-1', 1)]),
    )
    expect(runPublish(fake, root, firstPlanFile).error).toBeUndefined()
    const issue = fake.issues[0]
    if (issue === undefined) throw new Error('the first window created no issue')

    const second = windowAfter(firstWindow(), NOW + 7 * DAY)
    issue.state = 'CLOSED'
    const secondPlanFile = await writePlan(
      root,
      planFor(second, [
        {
          key: 'idea-repeat-1',
          rank: 1,
          comment: 'The same trigger repeated in a later window with new evidence.',
        },
      ]),
    )
    const replayProgress = loadProgress(progressFile(root))
    saveProgress(progressFile(root), { ...replayProgress, pending: second })
    const secondRun = runPublish(fake, root, secondPlanFile, NOW + 7 * DAY)
    expect(secondRun.error).toBeUndefined()
    expect(fake.creates()).toHaveLength(1)
    expect(issue.comments).toHaveLength(1)
    expect(issue.comments[0]).toContain(`<!-- dsh-studio:retro-window=${second.id} -->`)
    expect(issue.labels).toEqual(['retro', 'retro:repeat'])
    expect(issue.state).toBe('OPEN')

    const third = windowAfter(second, NOW + 14 * DAY)
    const thirdPlanFile = await writePlan(
      root,
      planFor(third, [{ key: 'idea-repeat-1', rank: 1, comment: 'A third independent window.' }]),
    )
    saveProgress(progressFile(root), { ...loadProgress(progressFile(root)), pending: third })
    expect(runPublish(fake, root, thirdPlanFile, NOW + 14 * DAY).error).toBeUndefined()
    expect(issue.labels).toEqual(['retro', 'retro:repeat', 'retro:hot'])
    expect(issue.comments).toHaveLength(2)

    // Replaying the third window posts no second comment and adds no label twice.
    saveProgress(progressFile(root), { ...loadProgress(progressFile(root)), pending: third })
    await writePlan(
      root,
      planFor(third, [{ key: 'idea-repeat-1', rank: 1, comment: 'A third independent window.' }]),
    )
    const replay = runPublish(fake, root, thirdPlanFile, NOW + 14 * DAY)
    expect(replay.error).toBeUndefined()
    expect(issue.comments).toHaveLength(2)
    expect(issue.labels).toEqual(['retro', 'retro:repeat', 'retro:hot'])
  })

  it('uses a comment-only match and a closed canonical issue instead of creating a duplicate', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({
      number: 5,
      state: 'CLOSED',
      labels: [],
      body: 'An idea with no marker in the body.',
      comments: ['<!-- dsh-studio:retro-key=idea-comment-1 -->'],
    })
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [
        { key: 'idea-comment-1', rank: 1, comment: 'The idea recurred with new evidence.' },
      ]),
    )
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(fake.creates()).toEqual([])
    expect(result?.commented).toEqual([5])
    expect(result?.reopened).toEqual([5])
    expect(issue.comments).toHaveLength(2)
    expect(issue.labels).toEqual(['retro'])
    expect(issue.state).toBe('OPEN')
  })

  it('applies retro before recording, then comments on an unlabeled match', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({
      number: 7,
      labels: [],
      body: '<!-- dsh-studio:retro-key=idea-unlabeled-1 -->',
    })
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [
        { key: 'idea-unlabeled-1', rank: 1, comment: 'A fresh occurrence.' },
      ]),
    )
    expect(runPublish(fake, root, planFile).error).toBeUndefined()
    expect(issue.labels).toEqual(['retro'])
    expect(issue.comments).toHaveLength(1)
    const labelCall = fake.mutations().findIndex((call) => call.args[1] === 'edit')
    const commentCall = fake.mutations().findIndex((call) => call.args[1] === 'comment')
    expect(labelCall).toBeGreaterThanOrEqual(0)
    expect(labelCall).toBeLessThan(commentCall)
  })

  it('comments on the Fixes owner, ignores a Refs-only line, and withholds unlinked ownership', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      'openspec/changes/tracked-change/proposal.md',
      '# Proposal\n\nFixes #7\nRefs #8\n',
    )
    await writeRepoFile(root, 'openspec/changes/tracked-change/tasks.md', '# Tasks\n')
    const fake = new FakeGitHub()
    fake.changes = ['tracked-change']
    const seven = fake.seed({
      number: 7,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-owned-1 -->',
    })
    const eight = fake.seed({ number: 8, labels: ['retro'], body: '' })
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [
        {
          key: 'idea-owned-1',
          rank: 1,
          owningChange: 'tracked-change',
          comment: 'The active change owns this intervention.',
        },
      ]),
    )
    expect(runPublish(fake, root, planFile).error).toBeUndefined()
    expect(seven.comments).toHaveLength(1)
    expect(seven.comments[0]).toContain('tracked in tracked-change')
    expect(eight.comments).toHaveLength(0)
    expect(fake.creates()).toEqual([])

    // A change that only mentions the idea in Refs owns nothing.
    await writeRepoFile(root, 'openspec/changes/refs-only/proposal.md', '# Proposal\n\nRefs #8\n')
    await writeRepoFile(root, 'openspec/changes/refs-only/tasks.md', '')
    fake.changes.push('refs-only')
    const pending = windowFor(loadProgress(progressFile(root)), NOW + 7 * DAY)
    saveProgress(progressFile(root), { ...loadProgress(progressFile(root)), pending })
    const refsPlan = await writePlan(
      root,
      planFor(pending, [
        {
          key: 'idea-refs-only-1',
          rank: 1,
          owningChange: 'refs-only',
          comment: 'This should not be published.',
        },
      ]),
    )
    const refsRun = runPublish(fake, root, refsPlan, NOW + 7 * DAY)
    expect(refsRun.error).toBeUndefined()
    expect(refsRun.result?.commented).toEqual([])
    expect(JSON.stringify(refsRun.result?.withheld)).toContain(
      'names no matching issue through Fixes',
    )
    expect(eight.comments).toHaveLength(0)
  })

  it('closes an issue after four fully observed quiet windows with one one-off comment', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({
      number: 11,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-quiet-1 -->',
    })
    const window = firstWindow()
    const progress: Progress = {
      version: 1,
      processed: {},
      quiet: { 11: { windows: ['window-1', 'window-2', 'window-3'] } },
      recentWindows: [],
      pending: window,
    }
    saveProgress(progressFile(root), progress)
    const planFile = await writePlan(root, planFor(window, []))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([11])
    expect(issue.state).toBe('CLOSED')
    expect(issue.comments).toHaveLength(1)
    expect(issue.comments[0]).toContain('retro:one-off')
    expect(issue.comments[0]).toContain(`<!-- dsh-studio:retro-window=${window.id} -->`)

    // A replay after the comment but before the close reconciles without a duplicate.
    issue.state = 'OPEN'
    const replayProgress = loadProgress(progressFile(root))
    saveProgress(progressFile(root), {
      ...replayProgress,
      pending: window,
      quiet: { 11: { windows: ['window-1', 'window-2', 'window-3'] } },
    })
    const replayPlanFile = await writePlan(root, planFor(window, []))
    const replay = runPublish(fake, root, replayPlanFile)
    expect(replay.error).toBeUndefined()
    expect(issue.comments).toHaveLength(1)
    expect(issue.state).toBe('CLOSED')
  })

  it('keeps an implemented issue awaiting release open through four quiet windows while an ordinary retro issue closes', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const awaitingRelease = fake.seed({
      number: 21,
      labels: ['retro', 'openspec-apply-done'],
      body: '<!-- dsh-studio:retro-key=idea-implemented-1 -->',
    })
    const ordinary = fake.seed({
      number: 22,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-quiet-1 -->',
    })
    for (let index = 0; index < 4; index += 1) {
      const now = NOW + index * DAY
      const window = windowFor(loadProgress(progressFile(root)), now)
      const planFile = await writePlan(root, planFor(window, []))
      const { result, error } = runPublish(fake, root, planFile, now)
      expect(error).toBeUndefined()
      if (index < 3) expect(result?.closed).toEqual([])
      else expect(result?.closed).toEqual([22])
    }
    expect(awaitingRelease.state).toBe('OPEN')
    expect(awaitingRelease.comments).toEqual([])
    expect(ordinary.state).toBe('CLOSED')
    expect(ordinary.comments).toHaveLength(1)
    expect(ordinary.comments[0]).toContain('retro:one-off')
  })

  it('honors the configured completion label and ignores the default literal alone', async () => {
    const root = await tempRepo()
    await writeRepoFile(
      root,
      '.dsh/backlog.json',
      JSON.stringify({ labels: { applyDone: 'implementation-merged' } }),
    )
    const fake = new FakeGitHub()
    const configured = fake.seed({
      number: 31,
      labels: ['retro', 'implementation-merged'],
      body: '<!-- dsh-studio:retro-key=idea-configured-1 -->',
    })
    const literal = fake.seed({
      number: 32,
      labels: ['retro', 'openspec-apply-done'],
      body: '<!-- dsh-studio:retro-key=idea-literal-1 -->',
    })
    const ordinary = fake.seed({
      number: 33,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-quiet-2 -->',
    })
    for (let index = 0; index < 4; index += 1) {
      const now = NOW + index * DAY
      const window = windowFor(loadProgress(progressFile(root)), now)
      const planFile = await writePlan(root, planFor(window, []))
      const { result, error } = runPublish(fake, root, planFile, now)
      expect(error).toBeUndefined()
      if (index < 3) expect(result?.closed).toEqual([])
      else expect(result?.closed).toEqual([32, 33])
    }
    expect(configured.state).toBe('OPEN')
    expect(configured.comments).toEqual([])
    expect(literal.state).toBe('CLOSED')
    expect(literal.comments).toHaveLength(1)
    expect(literal.comments[0]).toContain('retro:one-off')
    expect(ordinary.state).toBe('CLOSED')
  })

  it('keeps an issue awaiting release after a confirmed merge whose label update was interrupted', async () => {
    const root = await tempRepo()
    const automation = join(dirname(root), `${basename(root)}-automation`)
    cleanups.push(async () => {
      await rm(automation, { recursive: true, force: true })
    })
    await writeRepoFile(
      automation,
      '.dsh/backlog/monitor/7.json',
      JSON.stringify({
        kind: 'implementation',
        mergeConfirmedAt: '2026-12-05T10:00:00.000Z',
        coveredIssues: [41],
        completedIssueTransitions: [],
      }),
    )
    const fake = new FakeGitHub()
    const awaiting = fake.seed({
      number: 41,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-interrupted-1 -->',
    })
    const ordinary = fake.seed({
      number: 42,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-quiet-3 -->',
    })
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {
        41: { windows: ['window-1', 'window-2', 'window-3'] },
        42: { windows: ['window-1', 'window-2', 'window-3'] },
      },
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(root, planFor(window, []))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([42])
    expect(awaiting.state).toBe('OPEN')
    expect(awaiting.comments).toEqual([])
    expect(result?.quiet['41']).toEqual(['window-1', 'window-2', 'window-3'])
    expect(ordinary.state).toBe('CLOSED')
  })

  it('closes a released issue after a recurrence reopens it and four new quiet windows pass', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const closeout = [
      'Shipped in v1.0.0.',
      '',
      `- Release: https://github.com/${REPOSITORY}/releases/tag/v1.0.0`,
      '- Change: `openspec/changes/archive/2026-12-01-idea-released`',
      '',
      'If this is still present, please reopen this issue.',
      '',
      '<!-- dsh-studio:closed-by=v1.0.0 -->',
    ].join('\n')
    const released = fake.seed({
      number: 51,
      state: 'CLOSED',
      labels: ['retro', 'openspec-apply-done'],
      body: '<!-- dsh-studio:retro-key=idea-released-1 -->',
      comments: [closeout],
      timeline: [
        {
          event: 'labeled',
          label: { name: 'openspec-apply-done' },
          created_at: '2026-12-01T10:00:00Z',
        },
        { event: 'commented', body: closeout, created_at: '2026-12-02T10:00:00Z' },
        { event: 'closed', state_reason: 'completed', created_at: '2026-12-02T10:01:00Z' },
      ],
    })
    const reopenWindow = windowFor(loadProgress(progressFile(root)), NOW)
    const reopenPlan = await writePlan(
      root,
      planFor(reopenWindow, [
        { key: 'idea-released-1', rank: 1, comment: 'The idea returned in a later session.' },
      ]),
    )
    const reopened = runPublish(fake, root, reopenPlan, NOW)
    expect(reopened.error).toBeUndefined()
    expect(reopened.result?.reopened).toEqual([51])
    expect(released.state).toBe('OPEN')
    expect(released.labels).toContain('openspec-apply-done')
    for (let index = 0; index < 4; index += 1) {
      const now = NOW + (index + 1) * DAY
      const window = windowFor(loadProgress(progressFile(root)), now)
      const planFile = await writePlan(root, planFor(window, []))
      const { result, error } = runPublish(fake, root, planFile, now)
      expect(error).toBeUndefined()
      if (index < 3) expect(result?.closed).toEqual([])
      else expect(result?.closed).toEqual([51])
    }
    expect(released.state).toBe('CLOSED')
    expect(released.comments).toHaveLength(3)
    expect(released.comments.at(-1)).toContain('retro:one-off')
    expect(fake.timelineReads.length).toBeGreaterThan(0)
    expect(fake.timelineReads.every((url) => url.endsWith('/issues/51/timeline'))).toBe(true)
  })

  it('keeps an issue with a closeout marker excluded when timeline history is unavailable', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const closeout = [
      'Shipped in v1.0.0.',
      '',
      `- Release: https://github.com/${REPOSITORY}/releases/tag/v1.0.0`,
      '- Change: `openspec/changes/archive/2026-12-01-idea-unclosed`',
      '',
      'If this is still present, please reopen this issue.',
      '',
      '<!-- dsh-studio:closed-by=v1.0.0 -->',
    ].join('\n')
    const issue = fake.seed({
      number: 61,
      labels: ['retro', 'openspec-apply-done'],
      body: '<!-- dsh-studio:retro-key=idea-unclosed-1 -->',
      comments: [closeout],
    })
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: { 61: { windows: ['window-1', 'window-2', 'window-3'] } },
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(root, planFor(window, []))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([closeout])
    expect(result?.quiet['61']).toEqual(['window-1', 'window-2', 'window-3'])
    expect(fake.timelineReads).toEqual([`repos/${REPOSITORY}/issues/61/timeline`])
  })

  it('keeps an issue excluded after its marker was posted but the completed close failed', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const closeout = [
      'Shipped in v1.0.0.',
      '',
      `- Release: https://github.com/${REPOSITORY}/releases/tag/v1.0.0`,
      '- Change: `openspec/changes/archive/2026-12-01-idea-unclosed`',
      '',
      'If this is still present, please reopen this issue.',
      '',
      '<!-- dsh-studio:closed-by=v1.0.0 -->',
    ].join('\n')
    const issue = fake.seed({
      number: 62,
      labels: ['retro', 'openspec-apply-done'],
      body: '<!-- dsh-studio:retro-key=idea-failedclose-1 -->',
      comments: [closeout],
      timeline: [
        {
          event: 'labeled',
          label: { name: 'openspec-apply-done' },
          created_at: '2026-12-01T10:00:00Z',
        },
        { event: 'commented', body: closeout, created_at: '2026-12-02T10:00:00Z' },
      ],
    })
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: { 62: { windows: ['window-1', 'window-2', 'window-3'] } },
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(root, planFor(window, []))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([closeout])
    expect(result?.quiet['62']).toEqual(['window-1', 'window-2', 'window-3'])
    expect(fake.timelineReads).toEqual([`repos/${REPOSITORY}/issues/62/timeline`])
  })

  it('does not count a gap as a quiet window and resets the streak', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 12, labels: ['retro'], body: '' })
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: { 12: { windows: ['window-1', 'window-2', 'window-3'] } },
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: false }))
    const { result } = runPublish(fake, root, planFile)
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toHaveLength(0)
    expect(result?.quiet['12']).toEqual([])
    const progress = JSON.parse(await readFile(progressFile(root), 'utf8')) as Progress
    expect(progress.recentWindows.at(-1)?.fullyObserved).toBe(false)
  })

  it('refuses an overlapping invocation and writes nothing', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [safeCandidate('idea-lock-0001', 1)]),
    )
    await mkdir(join(root, '.dsh', 'session-retro'), { recursive: true })
    await writeFile(lockFile(root), '{"pid":1}\n', 'utf8')
    const { error } = runPublish(fake, root, planFile)
    expect(error?.message).toContain('publisher holds the lock')
    expect(error?.message).toContain(lockFile(root))
    expect(fake.mutations()).toEqual([])
    expect(existsSync(planFile)).toBe(true)
  })

  it('reconciles a lost create response without a second create', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    fake.lostCreateResponse = true
    const planFile = await writePlan(
      root,
      planFor(firstWindow(), [safeCandidate('idea-lost-0001', 1)]),
    )
    const first = runPublish(fake, root, planFile)
    expect(first.error?.message).toContain('create response')
    expect(fake.issues).toHaveLength(1)
    expect(fake.creates()).toHaveLength(1)

    fake.lostCreateResponse = false
    const replay = runPublish(fake, root, planFile)
    expect(replay.error).toBeUndefined()
    expect(fake.creates()).toHaveLength(1)
    expect(replay.result?.reconciled).toEqual([100])
  })

  it('reconciles a comment that landed before its labels and state update', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const issue = fake.seed({
      number: 13,
      state: 'CLOSED',
      labels: [],
      body: '<!-- dsh-studio:retro-key=idea-partial-1 -->',
      comments: [
        `Recovered recurrence.\n\n<!-- dsh-studio:retro-key=idea-partial-1 -->\n<!-- dsh-studio:retro-window=${window.id} -->\n`,
      ],
    })
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(
      root,
      planFor(window, [{ key: 'idea-partial-1', rank: 1, comment: 'Recovered recurrence.' }]),
    )
    const { error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(issue.comments).toHaveLength(1)
    expect(issue.labels).toEqual(['retro'])
    expect(issue.state).toBe('OPEN')
  })

  it('reuses a pending window after a missed invocation instead of manufacturing weeks', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const planFile = await writePlan(root, planFor(window, []))
    const { error } = runPublish(fake, root, planFile, NOW + 7 * DAY)
    expect(error).toBeUndefined()
    const progress = JSON.parse(await readFile(progressFile(root), 'utf8')) as Progress
    expect(progress.recentWindows.at(-1)?.to).toBe(window.to)
    expect(progress.lastCutoff).toBe(window.to)
  })

  it('resumes the saved plan instead of consuming it with an empty re-collection', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    // The Host stored this window's positions before the first attempt.
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { session: 2 } })}\n`,
      'utf8',
    )
    // The tool stages each submission beside the saved plan under its own name.
    const saved = defaultPlanFile(root)
    const firstPlan = `${JSON.stringify(planFor(window, [safeCandidate('recovery-plan-1', 1)]))}\n`
    const firstPlanFile = join(root, 'first-plan.json')
    await writeFile(firstPlanFile, firstPlan, 'utf8')

    // A failed create leaves the proposal saved and the window pending.
    fake.failCreates = true
    const failed = runPublish(fake, root, firstPlanFile)
    expect(failed.error?.message).toContain('create refused')
    expect(readFileSync(saved, 'utf8')).toBe(firstPlan)
    const pending = loadProgress(progressFile(root))
    expect(pending.pending).toEqual(window)
    expect(pending.lastCutoff).toBeUndefined()
    expect(pending.processed).toEqual({})

    // The owner session resumes outside the frozen window and re-collects it as
    // an empty plan; the saved proposal must be fulfilled before the window's
    // position is recorded.
    fake.failCreates = false
    const emptyPlanFile = join(root, 'empty-plan.json')
    await writeFile(emptyPlanFile, `${JSON.stringify(planFor(window, []))}\n`, 'utf8')
    const resumed = runPublish(fake, root, emptyPlanFile)
    expect(resumed.error).toBeUndefined()
    expect(resumed.result?.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=recovery-plan-1 -->')
    const committed = loadProgress(progressFile(root))
    expect(committed.pending).toBeUndefined()
    expect(committed.lastCutoff).toBe(window.to)
    expect(committed.processed).toEqual({ session: 2 })
    expect(existsSync(saved)).toBe(false)
    expect(existsSync(positions)).toBe(false)
  })

  it('does not resume a saved plan that belongs to another window', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const earlier = firstWindow()
    const window = windowAfter(earlier, NOW + 7 * DAY)
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    // A crash left the previous window's plan behind while this window is pending.
    await writePlan(root, planFor(earlier, [safeCandidate('stale-plan-1', 1)]))
    const planFile = join(root, 'incoming-plan.json')
    await writeFile(
      planFile,
      `${JSON.stringify(planFor(window, [safeCandidate('fresh-plan-1', 1)]))}\n`,
      'utf8',
    )
    const { result, error } = runPublish(fake, root, planFile, NOW + 7 * DAY)
    expect(error).toBeUndefined()
    expect(result?.created).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=fresh-plan-1 -->')
    expect(fake.issues[0]?.body).not.toContain('stale-plan-1')
  })

  it('reconciles a resumed plan with the repeat and positions a re-collection adds', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const repeatKey = 'repeat-idea-0001'
    const earlierWindow = `start..${new Date(cutoff - 30 * DAY).toISOString()}`
    fake.seed({
      number: 11,
      labels: ['retro'],
      body: `<!-- dsh-studio:retro-key=${repeatKey} -->\n<!-- dsh-studio:retro-window=${earlierWindow} -->\n`,
    })
    // Session B is unreadable for the first collection and readable afterwards.
    let unreadable = new Set(['b'])
    const sessions = completedSessionsQuery(root, [
      {
        id: 'a',
        events: [
          ownerText('First session observation.', cutoff - 2 * HOUR),
          turnEndEvent(cutoff - HOUR),
        ],
      },
      {
        id: 'b',
        events: [
          ownerText('Second session observation.', cutoff - 2 * HOUR),
          turnEndEvent(cutoff - HOUR),
        ],
      },
    ])
    const query: SessionQuery = {
      listSessions: (signal) => sessions.listSessions(signal),
      listEvents: (id) => sessions.listEvents(id),
      readSession: (id) =>
        unreadable.has(String(id))
          ? Promise.reject(new Error('snapshot unreadable'))
          : sessions.readSession(id),
    }
    const tool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    const storedPositions = (): Record<string, number> =>
      (JSON.parse(readFileSync(positions, 'utf8')) as { processed: Record<string, number> })
        .processed

    const first = await tool.execute({ until: window.to }, exec)
    expect(
      (JSON.parse((first as { digest: string }).digest) as { complete: boolean }).complete,
    ).toBe(false)
    expect(storedPositions()).toEqual({ a: 2 })

    // The first publication fails at the create and freezes the window.
    fake.failCreates = true
    const candidate = safeCandidate('recovery-plan-1', 1)
    const firstPlan = await writePlan(root, planFor(window, [candidate]))
    const savedPlanText = readFileSync(firstPlan, 'utf8')
    const failed = runPublish(fake, root, firstPlan)
    expect(failed.error?.message).toContain('create refused')
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(savedPlanText)
    expect(loadProgress(progressFile(root)).pending).toEqual(window)

    // The re-collection now reads both sessions and confirms the repeat.
    unreadable = new Set()
    const second = await tool.execute({ until: window.to }, exec)
    expect(
      (JSON.parse((second as { digest: string }).digest) as { complete: boolean }).complete,
    ).toBe(true)
    expect(storedPositions()).toEqual({ a: 2, b: 2 })
    const recovery = join(root, 'recovery-plan.json')
    await writeFile(
      recovery,
      `${JSON.stringify(
        planFor(window, [
          candidate,
          {
            key: repeatKey,
            rank: 2,
            match: 11,
            comment: 'The same review finding recurred in a second window.',
          },
        ]),
      )}\n`,
      'utf8',
    )

    fake.failCreates = false
    const { result, error } = runPublish(fake, root, recovery)
    expect(error).toBeUndefined()
    // The recovered create still lands, and the re-collection's repeat is published too.
    expect(result?.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(2)
    expect(fake.issue(11)?.comments).toHaveLength(1)
    expect(fake.issue(11)?.labels).toEqual(['retro', 'retro:repeat'])
    const committed = loadProgress(progressFile(root))
    expect(committed.pending).toBeUndefined()
    expect(committed.processed).toEqual({ a: 2, b: 2 })
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(existsSync(positions)).toBe(false)
  })

  it('reconciles a saved create with the match a re-collection found', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const candidate = safeCandidate('duplicate-risk-1', 1)
    fake.failCreates = true
    const saved = await writePlan(root, planFor(window, [candidate]))
    const failed = runPublish(fake, root, saved)
    expect(failed.error?.message).toContain('create refused')
    expect(loadProgress(progressFile(root)).pending).toEqual(window)

    // The identical idea appeared meanwhile, without the hidden key.
    fake.seed({
      number: 1,
      title: candidate.title ?? '',
      body: candidate.body ?? '',
      labels: ['retro'],
    })
    fake.failCreates = false
    const recovery = join(root, 'recovery-plan.json')
    await writeFile(
      recovery,
      `${JSON.stringify(
        planFor(window, [
          {
            key: 'duplicate-risk-1',
            rank: 1,
            match: 1,
            comment: 'The same idea was observed again while the publication was pending.',
          },
        ]),
      )}\n`,
      'utf8',
    )
    const { result, error } = runPublish(fake, root, recovery)
    expect(error).toBeUndefined()
    // No duplicate create: the saved candidate is reconciled with the match.
    expect(fake.creates()).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issue(1)?.comments).toHaveLength(1)
    expect(result?.commented).toEqual([1])
    expect(loadProgress(progressFile(root)).pending).toBeUndefined()
    expect(existsSync(defaultPlanFile(root))).toBe(false)
  })

  it('comments on the keyed issue a saved create collides with', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const earlierWindow = `start..${new Date(cutoff - 30 * DAY).toISOString()}`
    const candidate = safeCandidate('keyed-risk-0001', 1)
    fake.failCreates = true
    const saved = await writePlan(root, planFor(window, [candidate]))
    const failed = runPublish(fake, root, saved)
    expect(failed.error?.message).toContain('create refused')

    // An earlier window already created the same keyed issue; this window's
    // marker is absent, so the saved create is a recurrence.
    fake.seed({
      number: 1,
      title: candidate.title ?? '',
      body: `${candidate.body ?? ''}\n\n<!-- dsh-studio:retro-key=keyed-risk-0001 -->\n<!-- dsh-studio:retro-window=${earlierWindow} -->\n`,
      labels: ['retro'],
    })
    fake.failCreates = false
    const recovery = join(root, 'recovery-plan.json')
    await writeFile(
      recovery,
      `${JSON.stringify(
        planFor(window, [
          {
            key: 'keyed-risk-0001',
            rank: 1,
            match: 1,
            comment: 'The same keyed idea was observed again while the publication was pending.',
          },
        ]),
      )}\n`,
      'utf8',
    )
    const { result, error } = runPublish(fake, root, recovery)
    expect(error).toBeUndefined()
    expect(fake.creates()).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issue(1)?.comments).toHaveLength(1)
    expect(fake.issue(1)?.labels).toEqual(['retro', 'retro:repeat'])
    expect(result?.commented).toEqual([1])
  })

  it('stops a resume whose saved candidate conflicts with the re-collection', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const candidate = safeCandidate('conflict-idea-1', 1)
    fake.failCreates = true
    const saved = await writePlan(root, planFor(window, [candidate]))
    const savedText = readFileSync(saved, 'utf8')
    const failed = runPublish(fake, root, saved)
    expect(failed.error?.message).toContain('create refused')

    fake.failCreates = false
    const conflicting = join(root, 'conflicting-plan.json')
    await writeFile(
      conflicting,
      `${JSON.stringify(
        planFor(window, [{ ...candidate, title: 'A reworded proposal for the same key' }]),
      )}\n`,
      'utf8',
    )
    const { error } = runPublish(fake, root, conflicting)
    expect(error?.message).toContain('disagree')
    expect(error?.message).toContain('candidate #1')
    // Nothing is published, and both copies stay for the reconciliation.
    expect(fake.creates()).toHaveLength(1)
    expect(readFileSync(saved, 'utf8')).toBe(savedText)
    expect(loadProgress(progressFile(root)).pending).toEqual(window)
  })

  it('saves the validated plan before the inventory read so a failed read keeps the candidate', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { session: 2 } })}\n`,
      'utf8',
    )
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidate = safeCandidate('inventory-loss-1', 1)

    // The public inventory read inside publish fails after the Host staged the
    // plan; the staged copy is consumed, so only the saved plan can recover it.
    fake.apiFailure = true
    await expect(
      tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
        {} as never,
      ),
    ).rejects.toThrow(/inventory is incomplete/u)
    expect(existsSync(defaultPlanFile(root))).toBe(true)
    expect(loadProgress(progressFile(root)).pending).toEqual(window)

    // The session resumes past the window and the re-collection is empty. The
    // saved plan must still publish its candidate before the position is recorded.
    fake.apiFailure = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=inventory-loss-1 -->')
    const committed = loadProgress(progressFile(root))
    expect(committed.pending).toBeUndefined()
    expect(committed.processed).toEqual({ session: 2 })
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(existsSync(positions)).toBe(false)
  })

  it('saves the resumed plan with the candidate a re-collection added before publishing it', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { a: 2, b: 2 } })}\n`,
      'utf8',
    )
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)

    // The first attempt publishes nothing: the create response is refused.
    fake.failCreates = true
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [safeCandidate('two-failures-a', 1)])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)

    // The re-collection adds candidate B and finds the existing issue A matches.
    const existing = fake.seed({ number: 7, labels: ['retro'], body: 'An existing idea.' })
    const added = safeCandidate('two-failures-b', 2)
    // The evidence tool rewrote this window's sidecar, so its positions are
    // bound afresh to the plan the re-collection produces.
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { a: 2, b: 2 } })}\n`,
      'utf8',
    )
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(
            planFor(window, [
              {
                key: 'two-failures-a',
                rank: 1,
                match: 7,
                comment: 'The same idea was observed again while the publication was pending.',
              },
              added,
            ]),
          ),
        },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)
    // A published its comment; B's create still failed. The saved plan must be
    // the reconciled one, or the retry closes the window without publishing B.
    expect(existing.comments).toHaveLength(1)
    const saved = JSON.parse(readFileSync(defaultPlanFile(root), 'utf8')) as Plan
    expect(saved.candidates.map((candidate) => candidate.key)).toEqual([
      'two-failures-a',
      'two-failures-b',
    ])

    // The session resumes past the window and the re-collection is empty.
    fake.failCreates = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(
      fake.issues.filter((issue) =>
        issue.body.includes('<!-- dsh-studio:retro-key=two-failures-b -->'),
      ),
    ).toHaveLength(1)
    const committed = loadProgress(progressFile(root))
    expect(committed.pending).toBeUndefined()
    expect(committed.processed).toEqual({ a: 2, b: 2 })
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(existsSync(positions)).toBe(false)
  })

  it('saves the window-bound plan before the repeated repository check', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { session: 2 } })}\n`,
      'utf8',
    )
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    await tool.execute({ action: 'inventory', root }, {} as never)
    const candidate = safeCandidate('repo-check-loss-1', 1)

    // The repeated identity read inside publish fails after a successful
    // preflight and inventory; the Host consumes the staged copy, so only the
    // saved plan can recover the candidate.
    fake.repoViewFailure = true
    await expect(
      tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
        {} as never,
      ),
    ).rejects.toThrow(/repository identity/u)
    expect(existsSync(defaultPlanFile(root))).toBe(true)
    expect(loadProgress(progressFile(root)).pending).toEqual(window)

    // The session resumes past the window and the re-collection is empty.
    fake.repoViewFailure = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=repo-check-loss-1 -->')
    const committed = loadProgress(progressFile(root))
    expect(committed.pending).toBeUndefined()
    expect(committed.processed).toEqual({ session: 2 })
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(existsSync(positions)).toBe(false)
  })

  it('saves the window-bound plan before the repeated label check', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { session: 3 } })}\n`,
      'utf8',
    )
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    await tool.execute({ action: 'inventory', root }, {} as never)
    const candidate = safeCandidate('label-check-loss-1', 1)

    // The repeated label read inside publish fails after a successful preflight
    // and inventory; the staged copy is consumed, so only the saved plan can
    // recover the candidate.
    fake.labelListFailure = true
    await expect(
      tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
        {} as never,
      ),
    ).rejects.toThrow(/missing retro labels/u)
    expect(existsSync(defaultPlanFile(root))).toBe(true)
    expect(loadProgress(progressFile(root)).pending).toEqual(window)

    // The session resumes past the window and the re-collection is empty.
    fake.labelListFailure = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=label-check-loss-1 -->')
    const committed = loadProgress(progressFile(root))
    expect(committed.pending).toBeUndefined()
    expect(committed.processed).toEqual({ session: 3 })
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(existsSync(positions)).toBe(false)
  })

  it('restores the previous saved plan when the incoming plan is rejected', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)

    // A refused create leaves the first plan saved for the recovery retry.
    fake.failCreates = true
    const firstPlan = `${JSON.stringify(planFor(window, [safeCandidate('saved-plan-0001', 1)]))}\n`
    await expect(
      tool.execute({ action: 'publish', root, plan: firstPlan }, {} as never),
    ).rejects.toThrow(/create refused/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(firstPlan)

    // The re-collection adds a candidate the sanitizer rejects; the saved copy
    // must stay the previous one, not the rejected re-collection.
    fake.failCreates = false
    const sessionId = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-')
    const rejected = safeCandidate('saved-plan-0002', 2)
    const rejectedPlan = `${JSON.stringify(
      planFor(window, [
        { ...rejected, body: `${rejected.body ?? ''}\n\n<!-- note ${sessionId} -->` },
      ]),
    )}\n`
    await expect(
      tool.execute({ action: 'publish', root, plan: rejectedPlan }, {} as never),
    ).rejects.toThrow(/session identifier/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(firstPlan)
    expect(fake.issues).toEqual([])

    // The restored plan is still the one the next empty re-collection applies.
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=saved-plan-0001 -->')
  })

  it('keeps a window partially observed when either plan copy saw a gap', async () => {
    const mergedWindow = async (observed: boolean, recollected: boolean) => {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const window = firstWindow()
      const issue = fake.seed({
        number: 11,
        labels: ['retro'],
        body: '<!-- dsh-studio:retro-key=idea-partial-0001 -->',
      })
      saveProgress(progressFile(root), {
        version: 1,
        processed: {},
        quiet: { 11: { windows: ['window-1', 'window-2', 'window-3'] } },
        recentWindows: [],
        pending: window,
      })
      // The first attempt is refused at the create, so its coverage is saved.
      fake.failCreates = true
      const saved = await writePlan(
        root,
        planFor(window, [safeCandidate(`partial-window-${String(observed)}`, 1)], {
          fullyObserved: observed,
        }),
      )
      expect(runPublish(fake, root, saved).error?.message).toContain('create refused')
      fake.failCreates = false
      const retry = join(root, 'coverage-retry-plan.json')
      await writeFile(
        retry,
        `${JSON.stringify(planFor(window, [], { fullyObserved: recollected }))}\n`,
        'utf8',
      )
      const attempt = runPublish(fake, root, retry)
      expect(attempt.error).toBeUndefined()
      return {
        result: attempt.result,
        issue,
        progress: loadProgress(progressFile(root)),
      }
    }

    // A recovered gap is not upgraded by a re-collection that claims coverage.
    const gap = await mergedWindow(false, true)
    expect(gap.result?.fullyObserved).toBe(false)
    expect(gap.issue.state).toBe('OPEN')
    expect(gap.issue.comments).toEqual([])
    expect(gap.result?.quiet['11']).toEqual([])
    expect(gap.progress.recentWindows.at(-1)?.fullyObserved).toBe(false)

    // A re-collection that saw a gap cannot close a fully observed recovery.
    const reobservedGap = await mergedWindow(true, false)
    expect(reobservedGap.result?.fullyObserved).toBe(false)
    expect(reobservedGap.issue.state).toBe('OPEN')
    expect(reobservedGap.issue.comments).toEqual([])
    expect(reobservedGap.progress.recentWindows.at(-1)?.fullyObserved).toBe(false)

    // Two complete observations stay complete and close the fourth quiet window.
    const complete = await mergedWindow(true, true)
    expect(complete.result?.fullyObserved).toBe(true)
    expect(complete.issue.state).toBe('CLOSED')
    expect(complete.issue.comments).toHaveLength(1)
    expect(complete.issue.comments[0]).toContain('retro:one-off')
  })
})

describe('session-retro quiet-window safety', () => {
  it('does not close an issue when the fourth window has only a portable approval', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 11, labels: ['retro'], body: '' })
    const window = firstWindow()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n',
    )
    const taskId = createHash('sha256').update('Add a test').digest('hex').slice(0, 16)
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/approval.json',
      `${JSON.stringify({
        rule: 'task-review',
        change: 'change-a',
        scope: 'task',
        taskId,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        time: '2026-12-06T10:00:00.000Z',
      })}\n`,
    )
    fake.changes = ['change-a']
    quietProgress(root, window)

    const digest = (
      await collectEvidence(completedSessionsQuery(root, []), {
        repoRoot: root,
        until: Date.parse(window.to),
      })
    ).digest
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('portable approval only')

    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: digest.complete }))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
  })

  it('does not close when a full record covers one task and another task has only its approval', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 11, labels: ['retro'], body: '' })
    const window = firstWindow()
    await writeRepoFile(root, 'openspec/changes/change-a/proposal.md', '# Proposal\n')
    await writeRepoFile(
      root,
      'openspec/changes/change-a/tasks.md',
      '# Tasks\n\n- [x] 1.1 Add a test\n- [x] 1.2 Add a fixture\n',
    )
    const taskOf = (text: string): string =>
      createHash('sha256').update(text).digest('hex').slice(0, 16)
    const digestValue = 'a'.repeat(64)
    const record = (taskId: string): string =>
      `${JSON.stringify({
        rule: 'task-review',
        change: 'change-a',
        scope: 'task',
        taskId,
        digest: digestValue,
        verdict: 'PASS',
        findings: [],
        time: '2026-12-06T10:00:00.000Z',
      })}\n`
    // Task A has only its committed approval; task B also keeps its full local
    // record. A window-wide full-review flag would accept the pair.
    await writeRepoFile(
      root,
      'openspec/changes/change-a/reviews/a.json',
      record(taskOf('Add a test')),
    )
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-a/tasks/b.json',
      record(taskOf('Add a fixture')),
    )
    quietProgress(root, window)

    const digest = (
      await collectEvidence(completedSessionsQuery(root, []), {
        repoRoot: root,
        until: Date.parse(window.to),
      })
    ).digest
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('portable approval only')

    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: digest.complete }))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
  })

  it('does not close when bounding makes two distinct review findings indistinguishable', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 11, labels: ['retro'], body: '' })
    const window = firstWindow()
    const prefix = 'The same finding text up to the detail bound '.padEnd(210, 'x')
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-x/tasks/t1.json',
      `${JSON.stringify({
        rule: 'task-review',
        change: 'change-x',
        scope: 'task',
        taskId: 't1',
        digest: 'b'.repeat(64),
        verdict: 'FINDINGS',
        findings: [
          {
            class: 'missing-test',
            title: 'A shared prefix',
            evidence: `${prefix} first.`,
            fix: 'Same fix.',
          },
          {
            class: 'missing-test',
            title: 'A shared prefix',
            evidence: `${prefix} renewed.`,
            fix: 'Same fix.',
          },
        ],
        time: '2026-12-06T10:00:00.000Z',
      })}\n`,
    )
    quietProgress(root, window)

    const digest = (
      await collectEvidence(completedSessionsQuery(root, []), {
        repoRoot: root,
        until: Date.parse(window.to),
      })
    ).digest
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('indistinguishable after bounding')

    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: digest.complete }))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
  })

  it('does not close on an undated review that may belong to the window', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 11, labels: ['retro'], body: '' })
    const window = firstWindow()
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-x/tasks/undated.json',
      `${JSON.stringify({
        rule: 'task-review',
        change: 'change-x',
        scope: 'task',
        taskId: 't1',
        digest: 'c'.repeat(64),
        verdict: 'FINDINGS',
        findings: [{ class: 'missing-test', title: 'A repeat that cannot be dated' }],
      })}\n`,
    )
    quietProgress(root, window)

    const digest = (
      await collectEvidence(completedSessionsQuery(root, []), {
        repoRoot: root,
        until: Date.parse(window.to),
      })
    ).digest
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('may belong to this window')

    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: digest.complete }))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
  })

  it('does not close an issue when the only repeat example was dropped from its class', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 11, labels: ['retro'], body: '' })
    const window = firstWindow()
    const findings = ['A', 'B', 'C', 'D'].map((title) => ({
      severity: 'P1',
      class: 'missing-test',
      title,
      evidence: 'e',
      fix: 'f',
    }))
    await writeRepoFile(
      root,
      '.dsh/workflows/records/task-review/change-x/tasks/t1.json',
      `${JSON.stringify({
        rule: 'task-review',
        change: 'change-x',
        scope: 'task',
        taskId: 't1',
        digest: 'b'.repeat(64),
        verdict: 'FINDINGS',
        findings,
        time: '2026-12-06T10:00:00.000Z',
      })}\n`,
    )
    quietProgress(root, window)

    const digest = (
      await collectEvidence(completedSessionsQuery(root, []), {
        repoRoot: root,
        until: Date.parse(window.to),
      })
    ).digest
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('dropped from their class')

    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: digest.complete }))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
  })

  it('does not close an issue when the only repeat is beyond the owner excerpt bound', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const issue = fake.seed({ number: 11, labels: ['retro'], body: '' })
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const longText = `${'An owner correction about the same rewrite. '.repeat(12)}The repeat is named only past the bound.`
    quietProgress(root, window)

    const digest = (
      await collectEvidence(
        completedSessionsQuery(root, [
          {
            id: 'long',
            events: [ownerText(longText, cutoff - 2 * HOUR), turnEndEvent(cutoff - HOUR)],
          },
        ]),
        { repoRoot: root, until: cutoff },
      )
    ).digest
    expect(digest.ownerFeedback[0]?.truncated).toBe(true)
    expect(digest.complete).toBe(false)
    expect(digest.gaps.join(' ')).toContain('owner message(s) were truncated')

    const planFile = await writePlan(root, planFor(window, [], { fullyObserved: digest.complete }))
    const { result, error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
  })

  it('sees a boundary checkpoint once and keeps the issue open for its repeat', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const boundary = Date.parse(firstWindow().to)
    await writeRepoFile(
      root,
      '.dsh/work-checkpoints/cross/1.json',
      `${JSON.stringify({
        session: 'cross',
        turn: 1,
        outcome: 'continue',
        time: new Date(boundary - HOUR).toISOString(),
        bottleneck: { action: 'lead_action', targets: ['scripts/x.ts'] },
      })}\n`,
    )
    const query = completedSessionsQuery(root, [
      {
        id: 'cross',
        events: [
          { type: 'turn/start', time: boundary - 2 * HOUR, data: { turn: 1 } },
          turnEndEvent(boundary + 1),
        ],
      },
    ])
    const first = (await collectEvidence(query, { repoRoot: root, until: boundary })).digest
    expect(first.sessions.excludedTooRecent).toBe(1)
    expect(first.checkpoints).toEqual([])

    const window = windowAfter(firstWindow(), NOW + 7 * DAY)
    const second = (
      await collectEvidence(query, {
        repoRoot: root,
        since: boundary,
        until: Date.parse(window.to),
      })
    ).digest
    expect([...first.checkpoints, ...second.checkpoints]).toHaveLength(1)
    expect(second.checkpoints[0]).toMatchObject({ session: 's1', turn: 1 })

    const issue = fake.seed({
      number: 11,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-boundary-1 -->',
    })
    quietProgress(root, window)
    const planFile = await writePlan(
      root,
      planFor(
        window,
        [
          {
            key: 'idea-boundary-1',
            rank: 1,
            comment: 'The same trigger recurred in this window with new evidence.',
          },
        ],
        { fullyObserved: second.complete },
      ),
    )
    const { result, error } = runPublish(fake, root, planFile, NOW + 7 * DAY)
    expect(error).toBeUndefined()
    expect(result?.commented).toEqual([11])
    expect(result?.closed).toEqual([])
    expect(issue.state).toBe('OPEN')
  })
})

describe('session-retro evidence positions sidecar', () => {
  const positionsPath = (root: string, name: string): string =>
    join(root, '.dsh', 'session-retro', name)

  it('records the positions the tool stored for this window and removes its file', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const file = positionsPath(root, positionsFileName(window))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { sessionA: 7 } })}\n`,
      'utf8',
    )
    const planFile = await writePlan(root, planFor(window, []))
    const { error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(loadProgress(progressFile(root)).processed).toEqual({ sessionA: 7 })
    expect(existsSync(file)).toBe(false)
    expect(existsSync(planFile)).toBe(false)
  })

  it('leaves a positions file for another window in place', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: { kept: 1 },
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const later = windowAfter(window, NOW + 7 * DAY)
    const other = positionsPath(root, positionsFileName(later))
    await mkdir(dirname(other), { recursive: true })
    await writeFile(
      other,
      `${JSON.stringify({ from: later.from, to: later.to, processed: { stale: 3 } })}\n`,
      'utf8',
    )
    const planFile = await writePlan(root, planFor(window, []))
    const { error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(loadProgress(progressFile(root)).processed).toEqual({ kept: 1 })
    expect(existsSync(other)).toBe(true)
  })

  it('stops on a positions read error before recording progress and succeeds on retry', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const file = positionsPath(root, positionsFileName(window))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { sessionA: 7 } })}\n`,
      'utf8',
    )
    const planFile = await writePlan(root, planFor(window, []))
    let busy = true
    const failing = (path: string): string => {
      if (busy) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      return readFileSync(path, 'utf8')
    }

    const blocked = runPublish(fake, root, planFile, NOW, failing)
    expect(blocked.error?.message).toContain('could not be read')
    expect(blocked.error?.message).toContain('EBUSY')
    expect(existsSync(planFile)).toBe(true)
    expect(existsSync(file)).toBe(true)
    const unchanged = loadProgress(progressFile(root))
    expect(unchanged.lastCutoff).toBeUndefined()
    expect(unchanged.pending).toEqual(window)

    busy = false
    const retry = runPublish(fake, root, planFile)
    expect(retry.error).toBeUndefined()
    expect(loadProgress(progressFile(root)).processed).toEqual({ sessionA: 7 })
    expect(existsSync(file)).toBe(false)
  })

  it("publishes window A while window B's positions file is unreadable", async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const windowA = firstWindow()
    const windowB = windowAfter(windowA, NOW + 7 * DAY)
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: windowA,
    })
    const fileA = positionsPath(root, positionsFileName(windowA))
    const fileB = positionsPath(root, positionsFileName(windowB))
    await mkdir(dirname(fileA), { recursive: true })
    await writeFile(
      fileA,
      `${JSON.stringify({ from: windowA.from, to: windowA.to, processed: { sessionA: 7 } })}\n`,
      'utf8',
    )
    await writeFile(
      fileB,
      `${JSON.stringify({ from: windowB.from, to: windowB.to, processed: { sessionB: 3 } })}\n`,
      'utf8',
    )
    const planFile = await writePlan(root, planFor(windowA, []))
    const reader = (path: string): string => {
      if (path.endsWith(positionsFileName(windowB))) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      return readFileSync(path, 'utf8')
    }

    const { error } = runPublish(fake, root, planFile, NOW, reader)
    expect(error).toBeUndefined()
    expect(loadProgress(progressFile(root)).processed).toEqual({ sessionA: 7 })
    expect(loadProgress(progressFile(root)).pending).toBeUndefined()
    expect(existsSync(fileA)).toBe(false)
    expect(existsSync(fileB)).toBe(true)
  })

  it('keeps a pending window position when a later window is collected and the session resumes', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const windowA = firstWindow()
    const cutoff = Date.parse(windowA.to)
    const windowB = windowAfter(windowA, NOW + 7 * DAY)
    const firstEvents = [
      ownerText('Old repeat evidence.', cutoff - 2 * HOUR),
      turnEndEvent(cutoff - HOUR),
    ]
    const collecting = completedSessionsQuery(root, [{ id: 's', events: firstEvents }])
    const tool = buildEvidenceTool(() => collecting)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    await tool.execute({ until: windowA.to }, exec)
    await tool.execute({ since: windowA.to, until: windowB.to }, exec)

    const directory = join(root, '.dsh', 'session-retro')
    const before = readdirSync(directory).filter((name) => name.startsWith('positions'))
    expect(before).toHaveLength(2)

    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: windowA,
    })
    const planFile = await writePlan(root, planFor(windowA, []))
    const { error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    // Window A's position survived the later collection for window B.
    expect(loadProgress(progressFile(root)).processed).toEqual({ s: 2 })
    const after = readdirSync(directory).filter((name) => name.startsWith('positions'))
    expect(after).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(directory, after[0] ?? ''), 'utf8'))).toMatchObject({
      from: windowA.to,
      to: windowB.to,
    })

    const resumed = completedSessionsQuery(root, [
      {
        id: 's',
        events: [
          ...firstEvents,
          ownerText('Fresh evidence in the next window.', cutoff + HOUR),
          turnEndEvent(cutoff + 2 * HOUR),
        ],
      },
    ])
    const digest = (
      await collectEvidence(resumed, {
        repoRoot: root,
        since: Date.parse(windowA.to),
        until: Date.parse(windowB.to),
        processed: loadProgress(progressFile(root)).processed,
      })
    ).digest
    expect(digest.sessions.processedEventsSkipped).toBe(2)
    expect(digest.ownerFeedback.map((entry) => entry.text)).not.toContain('Old repeat evidence.')
    expect(digest.ownerFeedback.map((entry) => entry.text)).toContain(
      'Fresh evidence in the next window.',
    )
  })

  it('ignores the plan’s processed positions and keeps the Host store authoritative', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const events = [
      ownerText('Old repeat evidence.', cutoff - 2 * HOUR),
      turnEndEvent(cutoff - HOUR),
    ]
    const tool = buildEvidenceTool(() => completedSessionsQuery(root, [{ id: 's', events }]))
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    await tool.execute({ until: window.to }, exec)
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    // The plan claims the session was never processed; the Host-written
    // position for this window says 2 and must win over the model's value.
    const planFile = await writePlan(root, planFor(window, [], { processed: { s: 0 } }))
    const { error } = runPublish(fake, root, planFile)
    expect(error).toBeUndefined()
    expect(loadProgress(progressFile(root)).processed).toEqual({ s: 2 })
  })

  it('commits a window’s positions only for the plan that observed them', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      processed: {},
      quiet: {},
      recentWindows: [],
      pending: window,
    })
    const file = positionsPath(root, positionsFileName(window))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { sessionA: 7 } })}\n`,
      'utf8',
    )

    // The first attempt binds the positions to its plan and is refused at the create.
    fake.failCreates = true
    const firstPlan = await writePlan(root, planFor(window, [safeCandidate('position-plan-a', 1)]))
    const savedText = readFileSync(firstPlan, 'utf8')
    expect(runPublish(fake, root, firstPlan).error?.message).toContain('create refused')
    expect(loadProgress(progressFile(root)).pending).toEqual(window)

    // A plan with different content arrives without a fresh evidence pass.
    fake.failCreates = false
    const otherPlan = join(root, 'other-content-plan.json')
    await writeFile(
      otherPlan,
      `${JSON.stringify(planFor(window, [safeCandidate('position-plan-b', 2)]))}\n`,
      'utf8',
    )
    const refused = runPublish(fake, root, otherPlan)
    expect(refused.error?.message).toContain('bound to a different plan')
    // Nothing public happened and no position advanced.
    expect(fake.issues).toEqual([])
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(savedText)
    const unchanged = loadProgress(progressFile(root))
    expect(unchanged.lastCutoff).toBeUndefined()
    expect(unchanged.pending).toEqual(window)
    expect(unchanged.processed).toEqual({})

    // The stored positions carry the identity of the plan that will commit them.
    const stamped = JSON.parse(readFileSync(file, 'utf8')) as { plan?: string }
    expect(stamped.plan).toMatch(/^[0-9a-f]{64}$/u)

    // A retry of that same plan commits the positions and records its identity.
    const retried = runPublish(fake, root, firstPlan)
    expect(retried.error).toBeUndefined()
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=position-plan-a -->')
    const committed = loadProgress(progressFile(root))
    expect(committed.processed).toEqual({ sessionA: 7 })
    expect(committed.recentWindows.at(-1)?.plan).toBe(stamped.plan)
    expect(existsSync(file)).toBe(false)
  })

  it('drops unpublished positions lost by a retry collection and does not count a quiet window', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const issue = fake.seed({
      number: 11,
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=quiet-observation-11 -->',
    })
    const events = [
      ownerText('The repeat observation was in the first digest.', cutoff - 2 * HOUR),
      turnEndEvent(cutoff - HOUR),
    ]
    let query = completedSessionsQuery(root, [{ id: 'ownerA', events }])
    const evidenceTool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    const first = (await evidenceTool.execute({ until: window.to, root }, exec)) as {
      processed: string
    }
    expect(JSON.parse(first.processed)).toEqual({ ownerA: 2 })

    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    // The first inventory fails before any publish attempt saves a plan.
    fake.apiFailure = true
    await expect(tool.execute({ action: 'inventory', root }, {} as never)).rejects.toThrow(
      /inventory is incomplete/u,
    )
    expect(existsSync(defaultPlanFile(root))).toBe(false)

    // The owner session resumes after the frozen window, so a repeat full
    // collection for this window no longer sees the earlier observation.
    query = completedSessionsQuery(root, [
      {
        id: 'ownerA',
        events: [
          ...events,
          ownerText('The session resumed after the frozen window.', cutoff + HOUR),
          turnEndEvent(cutoff + 2 * HOUR),
        ],
      },
    ])
    const second = (await evidenceTool.execute({ until: window.to, root }, exec)) as {
      processed: string
      digest: string
    }
    expect(JSON.parse(second.processed)).toEqual({})
    expect((JSON.parse(second.digest) as { ownerFeedback: unknown[] }).ownerFeedback).toEqual([])
    const sidecar = positionsPath(root, positionsFileName(window))
    expect(
      (JSON.parse(readFileSync(sidecar, 'utf8')) as { processed: Record<string, number> })
        .processed,
    ).toEqual({})

    fake.apiFailure = false
    quietProgress(root, window)
    await tool.execute({ action: 'preflight', root }, {} as never)
    const published = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { closed: number[]; fullyObserved: boolean }
    expect(published.closed).toEqual([])
    expect(published.fullyObserved).toBe(false)
    expect(issue.state).toBe('OPEN')
    expect(issue.comments).toEqual([])
    const committed = loadProgress(progressFile(root))
    expect(committed.processed).toEqual({})
    expect(committed.quiet['11']?.windows).toEqual([])
    expect(committed.recentWindows.at(-1)?.fullyObserved).toBe(false)
  })
})

describe('session_retro_publish tool', () => {
  const unusableRoot = (): string => join(tmpdir(), 'session-retro-elsewhere')

  it('runs the bundled preflight in a foreign checkout with no copied script', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    expect(tool.name).toBe(PUBLISH_TOOL)
    const result = (await tool.execute({ action: 'preflight' }, {} as never)) as {
      ok: boolean
      repository: string
      window: { from: string | null; to: string }
      pending: boolean
    }
    // The target checkout has no scripts/ directory at all: the publisher came
    // from the bundle, and the preflight still froze the window in it.
    expect(existsSync(join(root, 'scripts', 'session-retro.ts'))).toBe(false)
    expect(result.ok).toBe(true)
    expect(result.repository).toBe(REPOSITORY)
    expect(result.pending).toBe(false)
    expect(loadProgress(progressFile(root)).pending).toEqual(result.window)

    // The second call reuses the frozen pending window instead of moving it.
    const retry = (await tool.execute({ action: 'preflight' }, {} as never)) as {
      window: { from: string | null; to: string }
      pending: boolean
    }
    expect(retry.window).toEqual(result.window)
    expect(retry.pending).toBe(true)
    expect(fake.mutations()).toEqual([])
  })

  it('publishes a plan through the root argument and writes no tracked file', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: unusableRoot,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const plan = planFor(window, [safeCandidate('acceptance', 1)])
    const result = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(plan) },
      {} as never,
    )) as { created: number[]; commented: number[] }
    expect(result.created).toHaveLength(1)
    expect(result.commented).toEqual([])
    expect(loadProgress(progressFile(root)).pending).toBeUndefined()
    // The plan file is deleted after success and no source file was written.
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(readdirSync(root).sort()).toEqual(['.dsh', 'openspec'])
  })

  it('mints the app installation token into every gh environment and refuses without it', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight' }, {} as never)
    await tool.execute(
      {
        action: 'publish',
        root,
        plan: JSON.stringify(planFor(window, [safeCandidate('app-token-01', 1)])),
      },
      {} as never,
    )
    const ghCalls = fake.calls.filter((call) => call.program === 'gh')
    expect(ghCalls.length).toBeGreaterThan(0)
    // Every app-authored read and write carries the installation token; no
    // call can inherit and use the owner's stored gh login.
    expect(
      ghCalls.every(
        (call) => call.env?.GH_TOKEN === APP_TOKEN && call.env?.GITHUB_TOKEN === APP_TOKEN,
      ),
    ).toBe(true)
    expect(fake.creates()).toHaveLength(1)

    // No token source and a failed mint both refuse the call before any write.
    const callsBefore = fake.calls.length
    const noToken = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
    })
    await expect(
      noToken.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [safeCandidate('app-token-02', 1)])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/GitHub App installation token is unavailable/u)
    const refusedMint = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.reject(new Error('the private key secret is missing')),
    })
    await expect(
      refusedMint.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [safeCandidate('app-token-03', 1)])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/could not be obtained.*publication is refused/u)
    expect(fake.calls).toHaveLength(callsBefore)
  })

  it('keeps the saved plan when a retry plan is rejected for its window', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)

    // A refused create leaves the original plan for the recovery retry.
    fake.failCreates = true
    const firstPlan = `${JSON.stringify(planFor(window, [safeCandidate('retry-plan-1', 1)]))}\n`
    await expect(
      tool.execute({ action: 'publish', root, plan: firstPlan }, {} as never),
    ).rejects.toThrow(/create refused/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(firstPlan)

    // A stale plan from an earlier window is refused by the pending-window
    // check; it must not overwrite the plan the recovery needs.
    const stale = JSON.stringify(
      planFor({ from: null, to: new Date(NOW - 2 * DAY).toISOString() }, [
        safeCandidate('retry-plan-2', 1),
      ]),
    )
    await expect(
      tool.execute({ action: 'publish', root, plan: stale }, {} as never),
    ).rejects.toThrow(/does not match the pending window/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(firstPlan)
    expect(loadProgress(progressFile(root)).pending).toEqual(window)
    // The staged submission is consumed; only the saved recovery plan remains.
    expect(
      readdirSync(join(root, '.dsh', 'session-retro')).filter((name) => name.endsWith('.incoming')),
    ).toEqual([])
  })

  it('keeps the submitted plan when the token mint fails before the publisher runs', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight' }, {} as never)
    // A plan left by a finished window sits in the recovery slot.
    await writePlan(
      root,
      planFor({ from: null, to: new Date(NOW - 2 * DAY).toISOString() }, [
        safeCandidate('finished-window-1', 1),
      ]),
    )

    const submitted = `${JSON.stringify(planFor(window, [safeCandidate('token-loss-0001', 1)]))}\n`
    const refusedMint = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.reject(new Error('the private key secret is missing')),
    })
    const callsBefore = fake.calls.length
    await expect(
      refusedMint.execute({ action: 'publish', root, plan: submitted }, {} as never),
    ).rejects.toThrow(/could not be obtained.*publication is refused/u)
    // No repository or OpenSpec command ran, and the submission can be resumed.
    expect(fake.calls).toHaveLength(callsBefore)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(submitted)

    // A plan the publisher refuses restores that saved copy instead of the
    // finished window's plan.
    const sessionId = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-')
    const rejected = safeCandidate('token-loss-0002', 2)
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: `${JSON.stringify(
            planFor(window, [
              { ...rejected, body: `${rejected.body ?? ''}\n\n<!-- note ${sessionId} -->` },
            ]),
          )}\n`,
        },
        {} as never,
      ),
    ).rejects.toThrow(/session identifier/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(submitted)
    // The kept copy of the replaced plan is consumed once the plan is accepted.
    expect(existsSync(`${defaultPlanFile(root)}.previous`)).toBe(false)

    // The saved submission is the plan the next publication applies.
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=token-loss-0001 -->')
  })

  it('freezes the retro cap at preflight until the window completes', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    const registry = (cap: number): string =>
      JSON.stringify({ jobs: [{ id: 'retro', enabled: true, cap }] })
    await writeRepoFile(root, '.dsh/backlog.json', registry(1))
    await tool.execute({ action: 'preflight', root }, {} as never)
    // The owner raises the cap after the run started; this window keeps the
    // cap frozen at launch.
    await writeRepoFile(root, '.dsh/backlog.json', registry(3))
    const plan = planFor(window, [
      safeCandidate('frozen-cap-0001', 1),
      safeCandidate('frozen-cap-0002', 2),
      safeCandidate('frozen-cap-0003', 3),
    ])
    const result = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(plan) },
      {} as never,
    )) as { created: number[]; withheld: Array<{ reason: string }> }
    expect(result.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(result.withheld.some((entry) => entry.reason.includes('1-create ceiling'))).toBe(true)
  })

  it('keeps the accepted plan through failed token mints and resumes it on an empty retry', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { ownerA: 2 } })}\n`,
      'utf8',
    )
    fake.failCreates = true
    const candidate = safeCandidate('accepted-token-1', 1)
    await expect(
      tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)
    const acceptedText = readFileSync(defaultPlanFile(root), 'utf8')
    expect(acceptedText).toContain('accepted-token-1')

    fake.failCreates = false
    const refusedMint = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.reject(new Error('the private key secret is missing')),
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(
        refusedMint.execute(
          { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
          {} as never,
        ),
      ).rejects.toThrow(/could not be obtained/u)
      expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(acceptedText)
      expect(fake.issues).toEqual([])
    }

    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.title).toBe(candidate.title)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=accepted-token-1 -->')
    expect(loadProgress(progressFile(root)).processed).toEqual({ ownerA: 2 })
    expect(existsSync(positions)).toBe(false)
  })

  it('restores the accepted plan after a conflicting retry and publishes it on the next empty run', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidateA = safeCandidate('reconcile-plan-a', 1)
    const candidateB = safeCandidate('reconcile-plan-b', 2)
    fake.failCreates = true
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [candidateA, candidateB])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)
    const acceptedText = readFileSync(defaultPlanFile(root), 'utf8')

    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(
            planFor(window, [{ ...candidateA, title: 'A reworded proposal for the same key' }]),
          ),
        },
        {} as never,
      ),
    ).rejects.toThrow(/disagree/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(acceptedText)
    expect(fake.issues).toEqual([])

    fake.failCreates = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(2)
    expect(fake.issues.map((issue) => issue.title)).toEqual([candidateA.title, candidateB.title])
    expect(fake.issues.map((issue) => issue.body)).toEqual([
      expect.stringContaining('<!-- dsh-studio:retro-key=reconcile-plan-a -->'),
      expect.stringContaining('<!-- dsh-studio:retro-key=reconcile-plan-b -->'),
    ])
  })

  it('keeps the verified plan when an unverified addition fails and accepts a corrected addition', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidateA = safeCandidate('verified-plan-a', 1)
    fake.failCreates = true
    await expect(
      tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidateA])) },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)
    const verifiedText = readFileSync(defaultPlanFile(root), 'utf8')

    fake.failCreates = false
    fake.repoViewFailure = true
    const candidateB = safeCandidate('verified-plan-b', 2)
    const invalidAddition = { ...candidateB, body: '## What\n\nOnly a summary.' }
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [candidateA, invalidAddition])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/repository identity/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(verifiedText)

    fake.repoViewFailure = false
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [candidateA, candidateB])),
        },
        {} as never,
      ),
    ).resolves.toMatchObject({ created: [expect.any(Number), expect.any(Number)] })
    expect(fake.issues.map((issue) => issue.body)).toEqual([
      expect.stringContaining('<!-- dsh-studio:retro-key=verified-plan-a -->'),
      expect.stringContaining('<!-- dsh-studio:retro-key=verified-plan-b -->'),
    ])
  })

  it('lets an empty retry exclude an unverified addition and keeps the accepted plan', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidateA = safeCandidate('exclude-added-a', 1)
    fake.failCreates = true
    await expect(
      tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidateA])) },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)
    const verifiedText = readFileSync(defaultPlanFile(root), 'utf8')
    fake.failCreates = false
    fake.repoViewFailure = true
    const invalidAddition = {
      ...safeCandidate('exclude-added-b', 2),
      body: '## What\n\nOnly a summary.',
    }
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [candidateA, invalidAddition])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/repository identity/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(verifiedText)

    fake.repoViewFailure = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=exclude-added-a -->')
  })

  it('removes the first rejected plan so a corrected first submission publishes', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidate = safeCandidate('first-correct-0001', 1)
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(
            planFor(window, [{ ...candidate, body: '## What\n\nOnly a summary.' }]),
          ),
        },
        {} as never,
      ),
    ).rejects.toThrow(/needs a non-empty/u)
    expect(existsSync(defaultPlanFile(root))).toBe(false)

    const published = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
      {} as never,
    )) as { created: number[] }
    expect(published.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=first-correct-0001 -->')
  })

  it('serializes concurrent publications so one call cannot apply another call’s plan', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight' }, {} as never)
    const positions = join(root, '.dsh', 'session-retro', positionsFileName(window))
    await mkdir(dirname(positions), { recursive: true })
    await writeFile(
      positions,
      `${JSON.stringify({ from: window.from, to: window.to, processed: { sessionRace: 9 } })}\n`,
      'utf8',
    )

    // Each call holds its token until the test releases it, so a second call is
    // inside its staging while the first one publishes.
    const gates: Array<{ promise: Promise<string>; release: () => void }> = []
    const gated = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => {
        let resolveToken: (token: string) => void = () => undefined
        const promise = new Promise<string>((resolve) => {
          resolveToken = resolve
        })
        gates.push({ promise, release: () => resolveToken(APP_TOKEN) })
        return promise
      },
    })
    const waitForGate = async (count: number): Promise<void> => {
      for (let attempt = 0; attempt < 400 && gates.length < count; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      expect(gates.length).toBeGreaterThanOrEqual(count)
    }
    const planA = JSON.stringify(planFor(window, [safeCandidate('race-plan-a0001', 1)]))
    const planB = JSON.stringify(planFor(window, [safeCandidate('race-plan-b0001', 2)]))
    const first = gated.execute({ action: 'publish', root, plan: planA }, {} as never)
    const second = gated.execute({ action: 'publish', root, plan: planB }, {} as never)
    await waitForGate(1)
    gates[0]?.release()
    const firstResult = (await first) as { created: number[] }
    await waitForGate(2)
    gates[1]?.release()
    const secondError = await second.then(
      () => undefined,
      (error: unknown) => error as Error,
    )

    // The first call applied and committed only its own plan.
    expect(firstResult.created).toHaveLength(1)
    expect(fake.issues).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=race-plan-a0001 -->')
    expect(fake.issues[0]?.body).not.toContain('race-plan-b0001')
    const committed = loadProgress(progressFile(root))
    expect(committed.processed).toEqual({ sessionRace: 9 })
    expect(committed.lastCutoff).toBe(window.to)
    expect(committed.recentWindows).toHaveLength(1)
    expect(committed.recentWindows[0]?.id).toBe(window.id)
    expect(committed.recentWindows[0]?.plan).toMatch(/^[0-9a-f]{64}$/u)
    expect(existsSync(positions)).toBe(false)

    // The second call finds its window committed and never applies its plan.
    expect(secondError).toBeInstanceOf(Error)
    expect(secondError?.message).toMatch(/does not match the pending window/u)
    const after = loadProgress(progressFile(root))
    expect(after.recentWindows).toHaveLength(1)
    expect(after.pending?.id).not.toBe(window.id)
  })

  it('stages a submission under the cross-process publisher lock', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const saved = `${JSON.stringify(planFor(window, []))}\n`
    await writeFile(defaultPlanFile(root), saved, 'utf8')
    // Another process holds the durable publisher lock.
    writeFileSync(lockFile(root), `${JSON.stringify({ pid: process.pid + 1, at: NOW })}\n`, 'utf8')
    const submitted = JSON.stringify(planFor(window, [safeCandidate('waits-lock-0001', 2)]))
    const publish = tool.execute({ action: 'publish', root, plan: submitted }, {} as never)
    await new Promise((resolve) => setTimeout(resolve, 80))
    // The waiting call changed neither the saved recovery plan nor the lock.
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(saved)
    expect(existsSync(lockFile(root))).toBe(true)
    await rm(lockFile(root), { force: true })
    const result = (await publish) as { created: number[] }
    expect(result.created).toHaveLength(1)
    expect(existsSync(lockFile(root))).toBe(false)
    expect(fake.issues.map((issue) => issue.body)).toEqual([
      expect.stringContaining('<!-- dsh-studio:retro-key=waits-lock-0001 -->'),
    ])
  })

  it('refuses a relative root and a publish without a plan', async () => {
    const tool = buildPublishTool({ resolveRoot: unusableRoot, now: () => NOW })
    await expect(
      tool.execute({ action: 'preflight', root: 'relative/checkout' }, {} as never),
    ).rejects.toThrow(/"root" must be an absolute checkout path/u)
    await expect(tool.execute({ action: 'publish' }, {} as never)).rejects.toThrow(
      /needs the complete "plan" JSON/u,
    )
  })

  it('resumes a completed window from the saved cutoff and a pending retry from its window', async () => {
    const root = await tempRepo()
    const completed = firstWindow()
    const cutoff = new Date(NOW - 9 * DAY).toISOString()
    saveProgress(progressFile(root), {
      version: 1,
      lastCutoff: cutoff,
      processed: { session: 4 },
      quiet: {},
      recentWindows: [
        {
          id: completed.id,
          from: completed.from,
          to: completed.to,
          fullyObserved: true,
          at: cutoff,
        },
      ],
    })
    const fake = new FakeGitHub()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    const resumed = (await tool.execute({ action: 'preflight' }, {} as never)) as {
      window: { from: string | null; to: string }
      pending: boolean
    }
    expect(resumed.pending).toBe(false)
    expect(resumed.window.from).toBe(cutoff)
    expect(resumed.window.to).toBe(new Date(NOW - DAY).toISOString())

    // A pending retry keeps the frozen window instead of moving the cutoff.
    const pendingWindow = firstWindow()
    saveProgress(progressFile(root), {
      version: 1,
      lastCutoff: cutoff,
      pending: pendingWindow,
      processed: { session: 4 },
      quiet: {},
      recentWindows: [],
    })
    const retried = (await tool.execute({ action: 'preflight' }, {} as never)) as {
      window: { from: string | null; to: string }
      pending: boolean
    }
    expect(retried.pending).toBe(true)
    expect(retried.window).toEqual(pendingWindow)
    // One publisher state only: the main checkout's progress file.
    const directory = join(root, '.dsh', 'session-retro')
    expect(readdirSync(directory).filter((name) => name.endsWith('.json'))).toEqual([
      'progress.json',
    ])
  })

  it('reads the owner sessions through the main checkout root', async () => {
    const main = await tempRepo()
    const automation = await mkdtemp(join(tmpdir(), 'session-retro-automation-'))
    cleanups.push(async () => {
      await rm(automation, { recursive: true, force: true })
    })
    const start = NOW - 3 * DAY
    const query = completedSessionsQuery(main, [
      {
        id: 'owner-session',
        events: [
          ownerText('The owner asked for the review gate.', start),
          turnEndEvent(start + HOUR),
        ],
      },
    ])
    const tool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: automation } } } } as never
    const window = firstWindow()
    const result = (await tool.execute({ until: window.to, root: main }, exec)) as {
      digest: string
      processed: string
    }
    const digest = JSON.parse(result.digest) as {
      sessions: { examined: number }
      ownerFeedback: Array<{ text: string }>
    }
    expect(digest.sessions.examined).toBe(1)
    expect(digest.ownerFeedback.map((entry) => entry.text)).toContain(
      'The owner asked for the review gate.',
    )
    // The positions and progress stay in the owner checkout, not the job's.
    expect(existsSync(join(main, '.dsh', 'session-retro'))).toBe(true)
    expect(existsSync(join(automation, '.dsh', 'session-retro'))).toBe(false)
  })
})

describe('session-retro Host recovery regressions', () => {
  const sidecarPath = (root: string, window: PendingWindow): string =>
    join(root, '.dsh', 'session-retro', positionsFileName(window))
  const readSidecar = (
    root: string,
    window: PendingWindow,
  ): {
    processed: Record<string, number>
    plan?: string
    accepted?: { plan: string; processed: Record<string, number> }
    incomplete?: boolean
  } =>
    JSON.parse(readFileSync(sidecarPath(root, window), 'utf8')) as {
      processed: Record<string, number>
      plan?: string
      accepted?: { plan: string; processed: Record<string, number> }
      incomplete?: boolean
    }

  function sessionQuery(
    root: string,
    unreadable: Set<string>,
  ): { query: SessionQuery; sessions: ReturnType<typeof completedSessionsQuery> } {
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const sessions = completedSessionsQuery(root, [
      {
        id: 'a',
        events: [
          ownerText('First session observation.', cutoff - 2 * HOUR),
          turnEndEvent(cutoff - HOUR),
        ],
      },
      {
        id: 'b',
        events: [
          ownerText('Second session observation.', cutoff - 2 * HOUR),
          turnEndEvent(cutoff - HOUR),
        ],
      },
    ])
    const query: SessionQuery = {
      listSessions: (signal) => sessions.listSessions(signal),
      listEvents: (id) => sessions.listEvents(id),
      readSession: (id) =>
        unreadable.has(String(id))
          ? Promise.reject(new Error('snapshot unreadable'))
          : sessions.readSession(id),
    }
    return { query, sessions }
  }

  it('keeps an accepted plan when a stale submission meets a failed token mint', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    fake.failCreates = true
    const first = `${JSON.stringify(planFor(window, [safeCandidate('stale-guard-a1', 1)]))}\n`
    await expect(
      tool.execute({ action: 'publish', root, plan: first }, {} as never),
    ).rejects.toThrow(/create refused/u)
    const accepted = readFileSync(defaultPlanFile(root), 'utf8')
    expect(accepted).toContain('stale-guard-a1')

    const refusedMint = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.reject(new Error('the private key secret is missing')),
    })
    const stale = JSON.stringify(
      planFor({ from: null, to: new Date(NOW - 2 * DAY).toISOString() }, [
        safeCandidate('stale-guard-b1', 1),
      ]),
    )
    await expect(
      refusedMint.execute({ action: 'publish', root, plan: stale }, {} as never),
    ).rejects.toThrow(/could not be obtained/u)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toBe(accepted)

    fake.failCreates = false
    const resumed = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(resumed.created).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=stale-guard-a1 -->')
  })

  it('drops lost unconfirmed positions after an inventory failure without advancing them', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const unreadable = new Set(['b'])
    const { query } = sessionQuery(root, unreadable)
    const evidenceTool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    await evidenceTool.execute({ until: window.to, root }, exec)
    expect(readSidecar(root, window).processed).toEqual({ a: 2 })

    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    fake.failCreates = true
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [safeCandidate('inventory-lost-a1', 1)])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)

    unreadable.clear()
    await evidenceTool.execute({ until: window.to, root }, exec)
    expect(readSidecar(root, window).processed).toEqual({ a: 2, b: 2 })
    fake.apiFailure = true
    await expect(tool.execute({ action: 'inventory', root }, {} as never)).rejects.toThrow(
      /inventory is incomplete/u,
    )

    unreadable.add('b')
    await evidenceTool.execute({ until: window.to, root }, exec)
    const afterLoss = readSidecar(root, window)
    expect(afterLoss.processed).toEqual({ a: 2 })
    expect(afterLoss.incomplete).toBe(true)

    fake.apiFailure = false
    fake.failCreates = false
    const published = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[]; fullyObserved: boolean }
    expect(published.created).toHaveLength(1)
    expect(published.fullyObserved).toBe(false)
    expect(fake.issues.map((issue) => issue.body)).toEqual([
      expect.stringContaining('inventory-lost-a1'),
    ])
    const committed = loadProgress(progressFile(root))
    expect(committed.processed).toEqual({ a: 2 })
    expect(committed.recentWindows.at(-1)?.fullyObserved).toBe(false)
  })

  it('recovers a valid addition after preflight or token failure and a lost repeat', async () => {
    for (const failure of ['repository', 'token'] as const) {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const window = firstWindow()
      const unreadable = new Set(['b'])
      const { query } = sessionQuery(root, unreadable)
      const evidenceTool = buildEvidenceTool(() => query)
      const exec = { agent: { session: { header: { cwd: root } } } } as never
      await evidenceTool.execute({ until: window.to, root }, exec)

      const tool = buildPublishTool({
        resolveRoot: () => root,
        command: fake.command,
        now: () => NOW,
        token: () => Promise.resolve(APP_TOKEN),
      })
      await tool.execute({ action: 'preflight', root }, {} as never)
      fake.failCreates = true
      const candidateA = safeCandidate('addition-recover-a', 1)
      await expect(
        tool.execute(
          { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidateA])) },
          {} as never,
        ),
      ).rejects.toThrow(/create refused/u)
      fake.failCreates = false

      unreadable.clear()
      await evidenceTool.execute({ until: window.to, root }, exec)
      expect(readSidecar(root, window).processed).toEqual({ a: 2, b: 2 })
      const candidateB = safeCandidate('addition-recover-b', 2)
      const addition = JSON.stringify(planFor(window, [candidateA, candidateB]))
      if (failure === 'repository') {
        fake.repoViewFailure = true
        await expect(
          tool.execute({ action: 'publish', root, plan: addition }, {} as never),
        ).rejects.toThrow(/repository identity/u)
        fake.repoViewFailure = false
      } else {
        const refusedMint = buildPublishTool({
          resolveRoot: () => root,
          command: fake.command,
          now: () => NOW,
          token: () => Promise.reject(new Error('the private key secret is missing')),
        })
        await expect(
          refusedMint.execute({ action: 'publish', root, plan: addition }, {} as never),
        ).rejects.toThrow(/could not be obtained/u)
      }
      const accepted = readFileSync(defaultPlanFile(root), 'utf8')
      expect(accepted).toContain('addition-recover-a')
      expect(accepted).not.toContain('addition-recover-b')

      unreadable.add('b')
      await evidenceTool.execute({ until: window.to, root }, exec)
      expect(readSidecar(root, window).processed).toEqual({ a: 2 })
      const recovered = (await tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
        {} as never,
      )) as { created: number[]; fullyObserved: boolean }
      expect(recovered.created).toHaveLength(2)
      expect(recovered.fullyObserved).toBe(true)
      expect(fake.issues.map((issue) => issue.body)).toEqual([
        expect.stringContaining('addition-recover-a'),
        expect.stringContaining('addition-recover-b'),
      ])
      const committed = loadProgress(progressFile(root))
      expect(committed.processed).toEqual({ a: 2, b: 2 })
      expect(committed.pending).toBeUndefined()
      expect(existsSync(defaultPlanFile(root))).toBe(false)
    }
  })

  it('keeps a first submission recoverable when reading its positions fails', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const unavailable = new Set<string>()
    const { query } = sessionQuery(root, unavailable)
    const evidenceTool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    await evidenceTool.execute({ until: window.to, root }, exec)
    expect(readSidecar(root, window).processed).toEqual({ a: 2, b: 2 })

    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidate = safeCandidate('first-positions-a1', 1)
    fsFault.file = sidecarPath(root, window)
    fsFault.code = 'EBUSY'
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [candidate])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/could not be read.*EBUSY/u)
    expect(existsSync(defaultPlanFile(root))).toBe(true)
    expect(readFileSync(defaultPlanFile(root), 'utf8')).toContain('first-positions-a1')
    fsFault.file = ''
    fsFault.code = ''

    unavailable.add('a')
    unavailable.add('b')
    const empty = (await evidenceTool.execute({ until: window.to, root }, exec)) as {
      processed: string
    }
    expect(JSON.parse(empty.processed)).toEqual({})
    expect(readSidecar(root, window).processed).toEqual({ a: 2, b: 2 })

    const recovered = (await tool.execute(
      {
        action: 'publish',
        root,
        plan: JSON.stringify(planFor(window, [], { fullyObserved: false })),
      },
      {} as never,
    )) as { created: number[] }
    expect(recovered.created).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=first-positions-a1 -->')
    expect(loadProgress(progressFile(root)).processed).toEqual({ a: 2, b: 2 })
  })

  it('stops a repeat collection on a plan read error and preserves the accepted positions', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const events = [
      ownerText('Original accepted observation.', cutoff - 2 * HOUR),
      turnEndEvent(cutoff - HOUR),
    ]
    let query = completedSessionsQuery(root, [{ id: 'a', events }])
    const evidenceTool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    await evidenceTool.execute({ until: window.to, root }, exec)

    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    fake.failCreates = true
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(planFor(window, [safeCandidate('plan-busy-a1', 1)])),
        },
        {} as never,
      ),
    ).rejects.toThrow(/create refused/u)
    const sidecarBefore = readFileSync(sidecarPath(root, window), 'utf8')
    expect(readSidecar(root, window).processed).toEqual({ a: 2 })
    fake.failCreates = false

    events.push(
      ownerText('The session resumed after the frozen window.', cutoff + HOUR),
      turnEndEvent(cutoff + 2 * HOUR),
    )
    query = completedSessionsQuery(root, [{ id: 'a', events }])
    fsFault.file = defaultPlanFile(root)
    fsFault.code = 'EBUSY'
    await expect(evidenceTool.execute({ until: window.to, root }, exec)).rejects.toThrow(
      /saved recovery plan could not be read.*EBUSY/u,
    )
    fsFault.file = ''
    fsFault.code = ''
    expect(readFileSync(sidecarPath(root, window), 'utf8')).toBe(sidecarBefore)

    const repeat = (await evidenceTool.execute({ until: window.to, root }, exec)) as {
      processed: string
    }
    expect(JSON.parse(repeat.processed)).toEqual({})
    expect(readSidecar(root, window).processed).toEqual({ a: 2 })

    const published = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
      {} as never,
    )) as { created: number[] }
    expect(published.created).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=plan-busy-a1 -->')
    expect(loadProgress(progressFile(root)).processed).toEqual({ a: 2 })
  })

  it('publishes a corrected first submission after a preliminary token failure', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidate = safeCandidate('preliminary-fix-a1', 1)
    const invalid = JSON.stringify(
      planFor(window, [{ ...candidate, body: '## What\n\nOnly a summary.' }]),
    )
    const refusedMint = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.reject(new Error('the private key secret is missing')),
    })
    await expect(
      refusedMint.execute({ action: 'publish', root, plan: invalid }, {} as never),
    ).rejects.toThrow(/could not be obtained/u)
    const corrected = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
      {} as never,
    )) as { created: number[] }
    expect(corrected.created).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=preliminary-fix-a1 -->')
  })

  it('bounds a provisional plan to its own pending snapshot across an inventory failure', async () => {
    for (const failure of ['repository', 'token'] as const) {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const window = firstWindow()
      const cutoff = Date.parse(window.to)
      const unreadable = new Set(['b'])
      const { query } = sessionQuery(root, unreadable)
      const evidenceTool = buildEvidenceTool(() => query)
      const exec = { agent: { session: { header: { cwd: root } } } } as never
      await evidenceTool.execute({ until: window.to, root }, exec)
      expect(readSidecar(root, window).processed).toEqual({ a: 2 })

      const tool = buildPublishTool({
        resolveRoot: () => root,
        command: fake.command,
        now: () => NOW,
        token: () => Promise.resolve(APP_TOKEN),
      })
      await tool.execute({ action: 'preflight', root }, {} as never)
      const candidateA = safeCandidate('provisional-loss-a1', 1)
      const provisional = JSON.stringify(planFor(window, [candidateA], { fullyObserved: false }))
      if (failure === 'repository') {
        fake.repoViewFailure = true
        await expect(
          tool.execute({ action: 'publish', root, plan: provisional }, {} as never),
        ).rejects.toThrow(/repository identity/u)
        fake.repoViewFailure = false
      } else {
        const refusedMint = buildPublishTool({
          resolveRoot: () => root,
          command: fake.command,
          now: () => NOW,
          token: () => Promise.reject(new Error('the private key secret is missing')),
        })
        await expect(
          refusedMint.execute({ action: 'publish', root, plan: provisional }, {} as never),
        ).rejects.toThrow(/could not be obtained/u)
      }
      expect(readFileSync(defaultPlanFile(root), 'utf8')).toContain('provisional-loss-a1')

      unreadable.clear()
      await evidenceTool.execute({ until: window.to, root }, exec)
      expect(readSidecar(root, window).processed).toEqual({ a: 2, b: 2 })
      fake.apiFailure = true
      await expect(tool.execute({ action: 'inventory', root }, {} as never)).rejects.toThrow(
        /inventory is incomplete/u,
      )
      unreadable.add('b')
      await evidenceTool.execute({ until: window.to, root }, exec)
      const afterLoss = readSidecar(root, window)
      expect(afterLoss.processed).toEqual({ a: 2 })
      expect(afterLoss.incomplete).toBe(true)

      fake.apiFailure = false
      const recovered = (await tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [])) },
        {} as never,
      )) as { created: number[]; fullyObserved: boolean }
      expect(recovered.created).toHaveLength(1)
      expect(recovered.fullyObserved).toBe(false)
      expect(fake.issues.map((issue) => issue.body)).toEqual([
        expect.stringContaining('provisional-loss-a1'),
      ])
      const committed = loadProgress(progressFile(root))
      expect(committed.processed).toEqual({ a: 2 })

      const resumedEvents = [
        ownerText('Second session observation.', cutoff - 2 * HOUR),
        turnEndEvent(cutoff - HOUR),
        ownerText('B resumed after the frozen window.', cutoff + HOUR),
        turnEndEvent(cutoff + 2 * HOUR),
      ]
      const nextQuery = completedSessionsQuery(root, [{ id: 'b', events: resumedEvents }])
      const nextDigest = (await buildEvidenceTool(() => nextQuery).execute(
        {
          since: window.to,
          until: new Date(cutoff + 3 * HOUR).toISOString(),
          processed: committed.processed,
          root,
        },
        exec,
      )) as { digest: string }
      expect(
        (
          JSON.parse(nextDigest.digest) as { ownerFeedback: Array<{ text: string }> }
        ).ownerFeedback.map((entry) => entry.text),
      ).toContain('Second session observation.')
    }
  })

  it('keeps an earlier valid addition when a later conflicting submission is rejected', async () => {
    for (const failure of ['repository', 'token'] as const) {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const window = firstWindow()
      const unreadable = new Set(['b'])
      const { query } = sessionQuery(root, unreadable)
      const evidenceTool = buildEvidenceTool(() => query)
      const exec = { agent: { session: { header: { cwd: root } } } } as never
      await evidenceTool.execute({ until: window.to, root }, exec)
      const tool = buildPublishTool({
        resolveRoot: () => root,
        command: fake.command,
        now: () => NOW,
        token: () => Promise.resolve(APP_TOKEN),
      })
      await tool.execute({ action: 'preflight', root }, {} as never)
      const candidateA = safeCandidate('pending-conflict-a1', 1)
      fake.failCreates = true
      await expect(
        tool.execute(
          { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidateA])) },
          {} as never,
        ),
      ).rejects.toThrow(/create refused/u)
      fake.failCreates = false
      unreadable.clear()
      await evidenceTool.execute({ until: window.to, root }, exec)
      const candidateB = safeCandidate('pending-conflict-b1', 2)
      const addition = JSON.stringify(planFor(window, [candidateA, candidateB]))
      if (failure === 'repository') {
        fake.repoViewFailure = true
        await expect(
          tool.execute({ action: 'publish', root, plan: addition }, {} as never),
        ).rejects.toThrow(/repository identity/u)
        fake.repoViewFailure = false
      } else {
        const refusedMint = buildPublishTool({
          resolveRoot: () => root,
          command: fake.command,
          now: () => NOW,
          token: () => Promise.reject(new Error('the private key secret is missing')),
        })
        await expect(
          refusedMint.execute({ action: 'publish', root, plan: addition }, {} as never),
        ).rejects.toThrow(/could not be obtained/u)
      }

      unreadable.add('b')
      await evidenceTool.execute({ until: window.to, root }, exec)
      const conflicting = JSON.stringify(
        planFor(window, [{ ...candidateA, title: 'A reworded proposal for the same key' }]),
      )
      await expect(
        tool.execute({ action: 'publish', root, plan: conflicting }, {} as never),
      ).rejects.toThrow(/disagree/u)
      expect(readFileSync(defaultPlanFile(root), 'utf8')).toContain('pending-conflict-a1')
      expect(readFileSync(defaultPlanFile(root), 'utf8')).not.toContain('pending-conflict-b1')

      const recovered = (await tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidateA])) },
        {} as never,
      )) as { created: number[] }
      expect(recovered.created).toHaveLength(2)
      expect(fake.issues.map((issue) => issue.body)).toEqual([
        expect.stringContaining('pending-conflict-a1'),
        expect.stringContaining('pending-conflict-b1'),
      ])
      const committed = loadProgress(progressFile(root))
      expect(committed.processed).toEqual({ a: 2, b: 2 })
      expect(committed.pending).toBeUndefined()
      expect(existsSync(defaultPlanFile(root))).toBe(false)
    }
  })

  it('preserves collected positions for a corrected first submission', async () => {
    const root = await tempRepo()
    const fake = new FakeGitHub()
    const window = firstWindow()
    const cutoff = Date.parse(window.to)
    const events = [
      ownerText('Original observation before rejection.', cutoff - 2 * HOUR),
      turnEndEvent(cutoff - HOUR),
    ]
    let query = completedSessionsQuery(root, [{ id: 'a', events }])
    const evidenceTool = buildEvidenceTool(() => query)
    const exec = { agent: { session: { header: { cwd: root } } } } as never
    await evidenceTool.execute({ until: window.to, root }, exec)
    expect(readSidecar(root, window).processed).toEqual({ a: 2 })
    const tool = buildPublishTool({
      resolveRoot: () => root,
      command: fake.command,
      now: () => NOW,
      token: () => Promise.resolve(APP_TOKEN),
    })
    await tool.execute({ action: 'preflight', root }, {} as never)
    const candidate = safeCandidate('correction-positions-a1', 1)
    await expect(
      tool.execute(
        {
          action: 'publish',
          root,
          plan: JSON.stringify(
            planFor(window, [{ ...candidate, body: '## What\n\nOnly a summary.' }]),
          ),
        },
        {} as never,
      ),
    ).rejects.toThrow(/needs a non-empty/u)
    expect(existsSync(defaultPlanFile(root))).toBe(false)
    expect(readSidecar(root, window).processed).toEqual({ a: 2 })

    const corrected = (await tool.execute(
      { action: 'publish', root, plan: JSON.stringify(planFor(window, [candidate])) },
      {} as never,
    )) as { created: number[] }
    expect(corrected.created).toHaveLength(1)
    expect(fake.issues[0]?.body).toContain('<!-- dsh-studio:retro-key=correction-positions-a1 -->')
    const committed = loadProgress(progressFile(root))
    expect(committed.processed).toEqual({ a: 2 })

    events.push(
      ownerText('New observation after correction.', cutoff + HOUR),
      turnEndEvent(cutoff + 2 * HOUR),
    )
    query = completedSessionsQuery(root, [{ id: 'a', events }])
    const next = (await buildEvidenceTool(() => query).execute(
      {
        since: window.to,
        until: new Date(cutoff + 3 * HOUR).toISOString(),
        processed: committed.processed,
        root,
      },
      exec,
    )) as { digest: string }
    expect(
      (JSON.parse(next.digest) as { ownerFeedback: Array<{ text: string }> }).ownerFeedback.map(
        (entry) => entry.text,
      ),
    ).toEqual(['New observation after correction.'])
  })

  it('keeps match and comment metadata when a repeat submission adds create fields', async () => {
    for (const failure of ['repository', 'token'] as const) {
      const root = await tempRepo()
      const fake = new FakeGitHub()
      const window = firstWindow()
      const issue = fake.seed({
        number: 11,
        state: 'CLOSED',
        labels: ['retro'],
        body: 'An earlier proposal with no hidden key.',
        comments: ['A matching proposal comment for the closed issue.'],
      })
      const tool = buildPublishTool({
        resolveRoot: () => root,
        command: fake.command,
        now: () => NOW,
        token: () => Promise.resolve(APP_TOKEN),
      })
      await tool.execute({ action: 'preflight', root }, {} as never)
      const key = 'pending-match-meta1'
      const initial = JSON.stringify(
        planFor(window, [
          {
            key,
            rank: 1,
            match: 11,
            comment: 'The same review proposal recurred with new evidence.',
          },
        ]),
      )
      if (failure === 'repository') {
        fake.repoViewFailure = true
        await expect(
          tool.execute({ action: 'publish', root, plan: initial }, {} as never),
        ).rejects.toThrow(/repository identity/u)
        fake.repoViewFailure = false
      } else {
        const refusedMint = buildPublishTool({
          resolveRoot: () => root,
          command: fake.command,
          now: () => NOW,
          token: () => Promise.reject(new Error('the private key secret is missing')),
        })
        await expect(
          refusedMint.execute({ action: 'publish', root, plan: initial }, {} as never),
        ).rejects.toThrow(/could not be obtained/u)
      }

      const repeat = safeCandidate(key, 1)
      const published = (await tool.execute(
        { action: 'publish', root, plan: JSON.stringify(planFor(window, [repeat])) },
        {} as never,
      )) as { created: number[]; commented: number[]; reopened: number[] }
      expect(published.created).toEqual([])
      expect(published.commented).toEqual([11])
      expect(published.reopened).toEqual([11])
      expect(fake.creates()).toEqual([])
      expect(fake.issues).toHaveLength(1)
      expect(issue.state).toBe('OPEN')
      expect(issue.comments).toHaveLength(2)
      expect(issue.comments[1]).toContain('The same review proposal recurred with new evidence.')
      expect(issue.comments[1]).toContain(`<!-- dsh-studio:retro-key=${key} -->`)
      expect(loadProgress(progressFile(root)).pending).toBeUndefined()
    }
  })
})
