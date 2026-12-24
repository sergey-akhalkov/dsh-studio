import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import {
  ensureReleaseIncident,
  incidentMarker,
  releaseIdentityOf,
  releaseIncidentSignature,
} from '../src/host/release-incident.ts'
import { initialReleaseState, type ReleaseState } from '../src/host/release-state.ts'

const NOW = Date.parse('2026-12-14T08:15:00.000Z')
const HEAD = 'a1'.repeat(20)
const COMMIT = 'b2'.repeat(20)
const BASE = 'c3'.repeat(20)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-incident-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return root
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function failed(stderr = 'api outage'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

interface Issue {
  readonly number: number
  readonly body: string
  readonly url: string
}

function ghStub(state: {
  issues: Issue[]
  listFail?: boolean
  createFail?: boolean
  createActuallyPersists?: boolean
  editFail?: boolean
  listDelayMs?: number
}) {
  const calls: Array<{ readonly args: readonly string[]; readonly env?: NodeJS.ProcessEnv }> = []
  let creates = 0
  let edits = 0
  const gh: CommandRunner = {
    run(_command, args, options) {
      calls.push({ args: [...args], ...(options?.env === undefined ? {} : { env: options.env }) })
      if (args[0] === 'api') {
        if (state.listFail === true) return Promise.resolve(failed('list failed'))
        const snapshot = [...state.issues]
        const delay = state.listDelayMs ?? 0
        return new Promise((resolve) => {
          setTimeout(
            () =>
              resolve(
                ok(
                  JSON.stringify([
                    snapshot.slice(0, 100).map((issue) => ({
                      number: issue.number,
                      body: issue.body,
                      url: issue.url,
                    })),
                    snapshot.slice(100).map((issue) => ({
                      number: issue.number,
                      body: issue.body,
                      url: issue.url,
                    })),
                  ]),
                ),
              ),
            delay,
          )
        })
      }
      if (args[0] === 'issue' && args[1] === 'list') {
        if (state.listFail === true) return Promise.resolve(failed('list failed'))
        return Promise.resolve(ok(JSON.stringify(state.issues)))
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        creates += 1
        if (state.createFail === true) return Promise.resolve(failed('create failed'))
        const body = args[args.indexOf('--body') + 1] ?? ''
        const issue = {
          number: 99,
          body,
          url: 'https://github.com/owner/repo/issues/99',
        }
        if (state.createActuallyPersists !== false) state.issues.push(issue)
        return Promise.resolve(ok(`${issue.url}\n`))
      }
      if (args[0] === 'issue' && args[1] === 'view') {
        const number = Number(args[2])
        const issue = state.issues.find((entry) => entry.number === number)
        return Promise.resolve(
          issue === undefined
            ? failed('missing')
            : ok(JSON.stringify({ number, body: issue.body, url: issue.url })),
        )
      }
      if (args[0] === 'issue' && args[1] === 'edit') {
        edits += 1
        if (state.editFail === true) return Promise.resolve(failed('edit failed'))
        const number = Number(args[2])
        const body = args[args.indexOf('--body') + 1] ?? ''
        const issue = state.issues.find((entry) => entry.number === number)
        if (issue !== undefined) state.issues[state.issues.indexOf(issue)] = { ...issue, body }
        return Promise.resolve(ok())
      }
      return Promise.resolve(failed(`unexpected gh ${args.join(' ')}`))
    },
  }
  return { gh, calls, counts: () => ({ creates, edits }) }
}

function failedState(overrides: Partial<ReleaseState> = {}): ReleaseState {
  return {
    ...initialReleaseState({
      repository: 'owner/repo',
      occurrence: '2026-12-14',
      runId: 'run-1',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: HEAD,
      version: '1.2.4',
      expectedIssues: [7],
      phase: 'failed',
      now: NOW,
      lastErrorStage: 'ci',
      lastError: 'the release workflow concluded failure',
    }),
    preparedCommit: COMMIT,
    ...overrides,
  }
}

describe('release incident escalation', () => {
  it('derives one stable hidden marker from repository and release identity', () => {
    const first = incidentMarker('owner/repo', 'run-1/v1.2.3/1.2.4/head')
    expect(first).toBe(incidentMarker('owner/repo', 'run-1/v1.2.3/1.2.4/head'))
    expect(first).not.toBe(incidentMarker('owner/other', 'run-1/v1.2.3/1.2.4/head'))
    expect(first).not.toBe(incidentMarker('owner/repo', 'run-2/v1.2.3/1.2.4/head'))
    expect(first).toMatch(
      /^<!-- dsh-studio:release-incident repo=[0-9a-f]+ release=[0-9a-f]+ -->$/u,
    )
    expect(releaseIdentityOf(failedState())).toBe(`v1.2.3/1.2.4/${HEAD}`)
    expect(releaseIdentityOf({ ...failedState(), runId: 'recovered' })).toBe(
      releaseIdentityOf(failedState()),
    )
    expect(releaseIncidentSignature(failedState())).toContain('failed|ci|')
  })

  it('creates one app-authored issue with read-back and reuses it on repeated checks', async () => {
    const root = await tempRoot()
    const state = { issues: [] as Issue[] }
    const stub = ghStub(state)
    const release = failedState()
    const first = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: release,
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(first).toMatchObject({
      status: 'created',
      issue: 99,
      marker: incidentMarker('owner/repo', releaseIdentityOf(release)),
    })
    expect(first.status === 'created' ? first.url : undefined).toBe(
      'https://github.com/owner/repo/issues/99',
    )
    expect(stub.counts()).toEqual({ creates: 1, edits: 0 })
    const created = state.issues[0]
    expect(created?.body).toContain('Baseline: v1.2.3')
    expect(created?.body).toContain('Intended version: 1.2.4')
    expect(created?.body).toContain('Affected stage: ci')
    expect(created?.body).toContain(`Prepared commit: ${COMMIT}`)
    expect(created?.body).toContain('backlog_release status')
    expect(created?.body).toContain(first.marker)
    const createCall = stub.calls.find(
      (call) => call.args[0] === 'issue' && call.args[1] === 'create',
    )
    expect(createCall?.env?.GH_TOKEN).toBe('app-token')
    expect(createCall?.args.join(' ')).not.toContain('app-token')
    const repeated = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: {
        ...release,
        escalation: {
          marker: first.marker,
          issue: 99,
          lastSubstantive: releaseIncidentSignature(release),
        },
      },
      now: NOW + 60_000,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(repeated.status).toBe('unchanged')
    expect(stub.counts()).toEqual({ creates: 1, edits: 0 })
  })

  it('updates an existing incident at most once when the substantive state changes', async () => {
    const root = await tempRoot()
    const release = failedState()
    const marker = incidentMarker('owner/repo', releaseIdentityOf(release))
    const state = {
      issues: [
        { number: 42, body: `old body\n${marker}`, url: 'https://github.com/o/r/issues/42' },
      ] as Issue[],
    }
    const stub = ghStub(state)
    const changed = failedState({ lastErrorStage: 'publish', lastError: 'push refused' })
    const updated = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: {
        ...changed,
        escalation: { marker, issue: 42, lastSubstantive: releaseIncidentSignature(release) },
      },
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(updated).toMatchObject({ status: 'updated', issue: 42 })
    expect(stub.counts()).toEqual({ creates: 0, edits: 1 })
    const again = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: {
        ...changed,
        escalation: { marker, issue: 42, lastSubstantive: releaseIncidentSignature(changed) },
      },
      now: NOW + 60_000,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(again.status).toBe('unchanged')
    expect(stub.counts()).toEqual({ creates: 0, edits: 1 })
  })

  it('leaves the escalation pending during an API outage without creating anything', async () => {
    const root = await tempRoot()
    const state = { issues: [] as Issue[], listFail: true }
    const stub = ghStub(state)
    const result = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: failedState(),
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(result.status).toBe('pending')
    expect(result.reason).toContain('list could not be read')
    expect(stub.counts()).toEqual({ creates: 0, edits: 0 })
  })

  it('checks the stable marker before creating again after an uncertain create response', async () => {
    const root = await tempRoot()
    const release = failedState()
    const marker = incidentMarker('owner/repo', releaseIdentityOf(release))
    const state = {
      issues: [] as Issue[],
      createFail: true,
      createActuallyPersists: false,
    }
    const stub = ghStub(state)
    const first = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: release,
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(first.status).toBe('pending')
    expect(stub.counts().creates).toBe(1)
    // The lost create response actually reached GitHub; the next attempt sees it.
    state.issues.push({
      number: 77,
      body: `created despite the lost response\n${marker}`,
      url: 'https://github.com/owner/repo/issues/77',
    })
    state.createFail = false
    const next = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: release,
      now: NOW + 60_000,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(next.status).toBe('updated')
    expect(next.issue).toBe(77)
    expect(stub.counts().creates).toBe(1)
  })

  it('drops a private last error from the public incident body instead of publishing it', async () => {
    const root = await tempRoot()
    const state = { issues: [] as Issue[] }
    const stub = ghStub(state)
    const privatePath = ['C:', 'Users', 'owner', 'private', 'repo', 'file.txt'].join(
      String.fromCharCode(92),
    )
    const result = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: failedState({ lastError: `failed at ${privatePath}` }),
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(result.status).toBe('created')
    const body = state.issues[0]?.body ?? ''
    expect(body).not.toContain(privatePath)
    expect(body).not.toContain('private')
    expect(body).toContain('Recovery: run `backlog_release status`')
  })

  it('checks the saved incident number directly even when 100 newer issues exist', async () => {
    const root = await tempRoot()
    const release = failedState()
    const marker = incidentMarker('owner/repo', releaseIdentityOf(release))
    const state = {
      issues: [
        {
          number: 42,
          body: `saved incident\n${marker}`,
          url: 'https://github.com/owner/repo/issues/42',
        },
        ...Array.from({ length: 150 }, (_, index) => ({
          number: index + 100,
          body: `filler ${String(index)}`,
          url: `https://github.com/owner/repo/issues/${String(index + 100)}`,
        })),
      ] as Issue[],
    }
    const stub = ghStub(state)
    const result = await ensureReleaseIncident({
      root,
      repository: 'owner/repo',
      state: {
        ...release,
        escalation: {
          marker,
          issue: 42,
          lastSubstantive: releaseIncidentSignature(release),
        },
      },
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(result).toMatchObject({ status: 'unchanged', issue: 42 })
    expect(stub.counts().creates).toBe(0)
  })

  it('finds an existing marker on a later paginated page and serializes concurrent checks', async () => {
    const root = await tempRoot()
    const release = failedState()
    const marker = incidentMarker('owner/repo', releaseIdentityOf(release))
    const state = {
      issues: [
        ...Array.from({ length: 120 }, (_, index) => ({
          number: index + 1,
          body: `filler ${String(index)}`,
          url: `https://github.com/owner/repo/issues/${String(index + 1)}`,
        })),
        {
          number: 143,
          body: `old body\n${marker}`,
          url: 'https://github.com/owner/repo/issues/143',
        },
      ] as Issue[],
      listDelayMs: 30,
    }
    const stub = ghStub(state)
    const [first, second] = await Promise.all([
      ensureReleaseIncident({
        root,
        repository: 'owner/repo',
        state: release,
        now: NOW,
        token: 'app-token',
        gh: stub.gh,
      }),
      ensureReleaseIncident({
        root,
        repository: 'owner/repo',
        state: release,
        now: NOW,
        token: 'app-token',
        gh: stub.gh,
      }),
    ])
    expect([first, second].map((entry) => entry.issue)).toEqual([143, 143])
    expect(stub.counts().creates).toBe(0)
    const emptyRoot = await tempRoot()
    const parallelState = { issues: [] as Issue[], listDelayMs: 30 }
    const parallelStub = ghStub(parallelState)
    const results = await Promise.all([
      ensureReleaseIncident({
        root: emptyRoot,
        repository: 'owner/repo',
        state: release,
        now: NOW,
        token: 'app-token',
        gh: parallelStub.gh,
      }),
      ensureReleaseIncident({
        root: emptyRoot,
        repository: 'owner/repo',
        state: release,
        now: NOW,
        token: 'app-token',
        gh: parallelStub.gh,
      }),
    ])
    expect(parallelStub.counts().creates).toBe(1)
    expect(new Set(results.map((entry) => entry.issue)).size).toBe(1)
  })

  it('serializes concurrent incident checks across a slow GitHub response', async () => {
    const root = await tempRoot()
    const release = failedState()
    const state = { issues: [] as Issue[], listDelayMs: 5500 }
    const stub = ghStub(state)
    const results = await Promise.all([
      ensureReleaseIncident({
        root,
        repository: 'owner/repo',
        state: release,
        now: NOW,
        token: 'app-token',
        gh: stub.gh,
      }),
      ensureReleaseIncident({
        root,
        repository: 'owner/repo',
        state: release,
        now: NOW,
        token: 'app-token',
        gh: stub.gh,
      }),
    ])
    expect(stub.counts().creates).toBe(1)
    expect(new Set(results.map((entry) => entry.issue)).size).toBe(1)
  })

  it('keeps an escalation pending without publishing when the repository identity is empty', async () => {
    const root = await tempRoot()
    const release = failedState({ repository: '' })
    const state = { issues: [] as Issue[] }
    const stub = ghStub(state)
    const result = await ensureReleaseIncident({
      root,
      repository: '',
      state: release,
      now: NOW,
      token: 'app-token',
      gh: stub.gh,
    })
    expect(result.status).toBe('pending')
    expect(result.reason).toContain('repository identity')
    expect(stub.calls).toEqual([])
    expect(stub.counts()).toEqual({ creates: 0, edits: 0 })
  })
})
