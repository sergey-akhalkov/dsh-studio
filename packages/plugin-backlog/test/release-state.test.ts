import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  initialReleaseState,
  occurrenceOf,
  RELEASE_REPORTS_DIR,
  RELEASE_STATE_PATH,
  readReleaseState,
  redactReleaseSecrets,
  releaseReportFile,
  releaseRunIdProblem,
  releaseStateFile,
  updateReleaseState,
  writeReleaseReport,
} from '../src/host/release-state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-release-state-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return root
}

function stateFixture(overrides: Partial<ReturnType<typeof initialReleaseState>> = {}) {
  return {
    ...initialReleaseState({
      repository: 'owner/repo',
      occurrence: occurrenceOf(NOW),
      runId: 'run-1',
      baseline: { tag: 'v1.2.3', commit: 'b0'.repeat(20), version: '1.2.3' },
      head: 'a1'.repeat(20),
      version: '1.2.4',
      expectedIssues: [7, 8],
      phase: 'planned',
      now: NOW,
    }),
    ...overrides,
  }
}

describe('durable release state', () => {
  it('uses the exact state and report paths and returns undefined when absent', async () => {
    expect(RELEASE_STATE_PATH).toBe('.dsh/backlog/release/state.json')
    expect(RELEASE_REPORTS_DIR).toBe('.dsh/backlog/release/reports')
    const root = await tempRoot()
    expect(releaseStateFile(root)).toBe(join(root, '.dsh', 'backlog', 'release', 'state.json'))
    expect(releaseReportFile(root, 'run-1')).toBe(
      join(root, '.dsh', 'backlog', 'release', 'reports', 'run-1.json'),
    )
    expect(await readReleaseState(root)).toBeUndefined()
  })

  it('persists identity, occurrence, head, version, issues, phase, and timestamps atomically', async () => {
    const root = await tempRoot()
    const saved = await updateReleaseState(root, () => stateFixture())
    expect(saved).toMatchObject({
      schemaVersion: 1,
      repository: 'owner/repo',
      occurrence: '2026-12-14',
      runId: 'run-1',
      head: 'a1'.repeat(20),
      version: '1.2.4',
      expectedIssues: [7, 8],
      phase: 'planned',
      baseline: { tag: 'v1.2.3', commit: 'b0'.repeat(20), version: '1.2.3' },
    })
    expect(await readReleaseState(root)).toEqual(saved)
    const entries = await readdir(join(root, '.dsh', 'backlog', 'release'))
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('serializes concurrent updates and re-reads under the state lock', async () => {
    const root = await tempRoot()
    await updateReleaseState(root, () => stateFixture({ lastError: '' }))
    await Promise.all(
      Array.from({ length: 20 }, () =>
        updateReleaseState(root, (current) => ({
          ...(current ?? stateFixture()),
          lastError: `${current?.lastError ?? ''}x`,
        })),
      ),
    )
    const state = await readReleaseState(root)
    expect(state?.lastError).toHaveLength(20)
  })

  it('fails closed on a corrupted record without overwriting it', async () => {
    const root = await tempRoot()
    const file = releaseStateFile(root)
    await updateReleaseState(root, () => stateFixture())
    await writeFile(file, '{"schemaVersion":1,"phase":', 'utf8')
    await expect(readReleaseState(root)).rejects.toThrow(/not valid JSON/u)
    await expect(updateReleaseState(root, () => stateFixture())).rejects.toThrow(/not valid JSON/u)
    expect(await readFile(file, 'utf8')).toBe('{"schemaVersion":1,"phase":')
    await writeFile(file, JSON.stringify({ schemaVersion: 2 }), 'utf8')
    await expect(readReleaseState(root)).rejects.toThrow(/unknown schema version/u)
  })

  it('writes bounded reports without authentication material', async () => {
    const root = await tempRoot()
    await writeReleaseReport(root, 'run-1', {
      action: 'prepare',
      token: 'secret-token',
      nested: {
        authorization: 'Bearer abc',
        privateKey: 'pem',
        password: 'pw',
        ok: 'kept',
        long: 'x'.repeat(5000),
      },
      list: Array.from({ length: 150 }, (_, index) => index),
    })
    const file = releaseReportFile(root, 'run-1')
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(parsed.action).toBe('prepare')
    expect(parsed.token).toBeUndefined()
    const nested = parsed.nested as Record<string, unknown>
    expect(nested.authorization).toBeUndefined()
    expect(nested.privateKey).toBeUndefined()
    expect(nested.password).toBeUndefined()
    expect(nested.ok).toBe('kept')
    expect(String(nested.long)).toHaveLength(4000)
    expect(parsed.list as unknown[]).toHaveLength(100)
    expect(JSON.stringify(parsed)).not.toContain('secret-token')
    await writeReleaseReport(root, 'run-1', {
      reason: 'Authorization: Bearer synthetic-secret failed',
      detail: 'https://x-access-token:synthetic-secret@github.com/owner/repo.git',
      lastError: 'token=synthetic-secret',
    })
    const redacted = await readFile(releaseReportFile(root, 'run-1'), 'utf8')
    expect(redacted).not.toContain('synthetic-secret')
    expect(redacted).toContain('[REDACTED]')
    await updateReleaseState(root, () =>
      stateFixture({
        lastError: 'Authorization: Bearer synthetic-secret failed; token=synthetic-secret',
      }),
    )
    const stored = await readFile(releaseStateFile(root), 'utf8')
    expect(stored).not.toContain('synthetic-secret')
    await expect(writeReleaseReport(root, '../escape', {})).rejects.toThrow(/report name/u)
    const longRun = 'a'.repeat(121)
    expect(releaseReportFile(root, longRun)).toContain(`${longRun}.json`)
    expect(releaseReportFile(root, `${longRun}-publish`)).toContain(`${longRun}-publish.json`)
  })

  it('redacts quoted and escaped authorization headers in structured diagnostics', async () => {
    const root = await tempRoot()
    const secret = 'synthetic-basic-secret'
    const stderr = JSON.stringify({
      message: 'push refused',
      headers: { Authorization: `Basic ${secret}` },
    })
    const escaped = JSON.stringify({ stderr })
    expect(redactReleaseSecrets(stderr)).not.toContain(secret)
    expect(redactReleaseSecrets(escaped)).not.toContain(secret)
    const spaced = JSON.stringify({
      message: 'push refused',
      headers: { Authorization: ` Basic ${secret}` },
    })
    const spacedEscaped = JSON.stringify({ stderr: spaced })
    expect(redactReleaseSecrets(spaced)).not.toContain(secret)
    expect(redactReleaseSecrets(spacedEscaped)).not.toContain(secret)
    expect(redactReleaseSecrets(`{headers:{Authorization:' Basic ${secret}'}}`)).not.toContain(
      secret,
    )
    const arrayStderr = JSON.stringify({
      message: 'push refused',
      headers: { Authorization: [`Basic ${secret}`] },
    })
    const escapedArray = JSON.stringify({ stderr: arrayStderr })
    expect(redactReleaseSecrets(arrayStderr)).not.toContain(secret)
    expect(redactReleaseSecrets(escapedArray)).not.toContain(secret)
    await writeReleaseReport(root, 'run-1', {
      raw: stderr,
      escaped,
      array: arrayStderr,
      escapedArray,
      headers: {
        Authorization: [`Basic ${secret}`],
        nested: { ProxyAuthorization: `Basic ${secret}` },
      },
      token: secret,
    })
    const report = await readFile(releaseReportFile(root, 'run-1'), 'utf8')
    expect(report).not.toContain(secret)
    expect(report).toContain('[REDACTED]')
    await updateReleaseState(root, () =>
      stateFixture({ lastError: `remote rejected ${arrayStderr}` }),
    )
    const state = await readFile(releaseStateFile(root), 'utf8')
    expect(state).not.toContain(secret)
    expect(state).toContain('[REDACTED]')
    await updateReleaseState(root, () =>
      stateFixture({ lastError: `remote rejected ${escapedArray}` }),
    )
    const escapedState = await readFile(releaseStateFile(root), 'utf8')
    expect(escapedState).not.toContain(secret)
    expect(escapedState).toContain('[REDACTED]')
  })

  it('scrubs leading-space Basic credentials, header arrays, and escaped diagnostics', async () => {
    const root = await tempRoot()
    const secret = 'SYNTHETIC_1234'
    const objectHeaders = JSON.stringify({
      message: 'push refused',
      headers: {
        Authorization: ` Basic ${secret}`,
        'Proxy-Authorization': ` Basic ${secret}`,
        'x-access-token': ` Basic ${secret}`,
        token: ` Basic ${secret}`,
      },
    })
    const escapedObjectHeaders = JSON.stringify({ stderr: objectHeaders })
    const pairHeaders = JSON.stringify({
      message: 'push refused',
      headers: [
        { name: 'Authorization', value: ` Basic ${secret}` },
        { name: 'Proxy-Authorization', value: ` Basic ${secret}` },
        { name: 'x-access-token', value: ` Basic ${secret}` },
        { name: 'token', value: ` Basic ${secret}` },
      ],
    })
    const escapedPairHeaders = JSON.stringify({ stderr: pairHeaders })
    const unquotedPair = `{ name: 'Authorization', value: ' Basic ${secret}' }`
    const tupleHeaders = JSON.stringify({ headers: [['Authorization', ` Basic ${secret}`]] })

    for (const diagnostic of [
      objectHeaders,
      escapedObjectHeaders,
      pairHeaders,
      escapedPairHeaders,
      unquotedPair,
      tupleHeaders,
    ]) {
      const redacted = redactReleaseSecrets(diagnostic)
      expect(redacted).not.toContain(secret)
      expect(redacted).toContain('[REDACTED]')
    }
    expect(redactReleaseSecrets(objectHeaders)).toContain('push refused')
    expect(redactReleaseSecrets(pairHeaders)).toContain('push refused')

    await writeReleaseReport(root, 'run-1', {
      action: 'publish',
      ok: 'kept',
      message: `failed with ${secret} but kept the note`,
      raw: objectHeaders,
      escaped: escapedObjectHeaders,
      pairs: pairHeaders,
      escapedPairs: escapedPairHeaders,
      unquotedPair,
      tupleHeaders,
      headers: {
        Authorization: ` Basic ${secret}`,
        'Proxy-Authorization': ` Basic ${secret}`,
        'x-access-token': ` Basic ${secret}`,
        token: ` Basic ${secret}`,
        nested: { name: 'Authorization', value: ` Basic ${secret}` },
      },
      headerList: [
        { name: 'Authorization', value: ` Basic ${secret}` },
        { name: 'x-access-token', value: ` Basic ${secret}` },
        ['Proxy-Authorization', ` Basic ${secret}`],
      ],
    })
    const report = await readFile(releaseReportFile(root, 'run-1'), 'utf8')
    expect(report).not.toContain(secret)
    expect(report).toContain('[REDACTED]')
    const parsed = JSON.parse(report) as Record<string, unknown>
    expect(parsed.action).toBe('publish')
    expect(parsed.ok).toBe('kept')
    expect(String(parsed.message)).toContain('kept the note')
    expect(String(parsed.message)).not.toContain(secret)
    expect(String(parsed.raw)).toContain('push refused')
    expect(String(parsed.pairs)).toContain('push refused')

    await updateReleaseState(root, () =>
      stateFixture({
        lastError: `remote rejected ${objectHeaders}`,
        lastErrorStage: `remote rejected ${escapedPairHeaders}`,
      }),
    )
    const state = await readFile(releaseStateFile(root), 'utf8')
    expect(state).not.toContain(secret)
    expect(state).toContain('[REDACTED]')
    const saved = await readReleaseState(root)
    expect(saved?.lastError).toContain('push refused')
    expect(saved?.lastErrorStage).toContain('push refused')
  })

  it('redacts serialized header objects with extra fields and re-escaped JSON', async () => {
    const root = await tempRoot()
    const secret = 'DUMMY_SENTINEL_123'
    const structured = JSON.stringify({
      headers: [{ name: 'Authorization', sensitive: true, value: ` Basic ${secret}` }],
    })
    const reordered = JSON.stringify({
      headers: [{ value: ` Basic ${secret}`, sensitive: true, name: 'Authorization' }],
    })
    const reescaped = JSON.stringify({ stderr: structured })
    const quoted = JSON.stringify(structured)
    const doubleEscaped = JSON.stringify({ stderr: reescaped })

    for (const diagnostic of [structured, reordered, reescaped, quoted, doubleEscaped]) {
      const redacted = redactReleaseSecrets(diagnostic)
      expect(redacted).not.toContain(secret)
      expect(redacted).toContain('[REDACTED]')
      expect(redacted).toContain('Authorization')
      expect(redacted).toContain('sensitive')
    }

    await writeReleaseReport(root, 'run-1', {
      action: 'publish',
      raw: structured,
      escaped: reescaped,
    })
    const report = await readFile(releaseReportFile(root, 'run-1'), 'utf8')
    expect(report).not.toContain(secret)
    expect(report).toContain('[REDACTED]')
    const parsedReport = JSON.parse(report) as Record<string, unknown>
    expect(parsedReport.action).toBe('publish')
    expect(String(parsedReport.raw)).toContain('"sensitive":true')
    expect(String(parsedReport.raw)).toContain('"name":"Authorization"')
    expect(String(parsedReport.raw)).not.toContain(secret)
    expect(String(parsedReport.escaped)).toContain('Authorization')
    expect(String(parsedReport.escaped)).toContain('sensitive')
    expect(String(parsedReport.escaped)).not.toContain(secret)

    await updateReleaseState(root, () =>
      stateFixture({
        lastError: `remote rejected ${structured}`,
        lastErrorStage: `remote rejected ${reescaped}`,
      }),
    )
    const state = await readFile(releaseStateFile(root), 'utf8')
    expect(state).not.toContain(secret)
    expect(state).toContain('[REDACTED]')
    expect(state).toContain('Authorization')
    expect(state).toContain('sensitive')
    const saved = await readReleaseState(root)
    expect(saved?.lastError).toContain('"sensitive":true')
    expect(saved?.lastError).toContain('"name":"Authorization"')
    expect(saved?.lastError).not.toContain(secret)
    expect(saved?.lastErrorStage).toContain('Authorization')
    expect(saved?.lastErrorStage).toContain('sensitive')
    expect(saved?.lastErrorStage).not.toContain(secret)
  })

  it('bounds run ids at 128 characters and validates their derived report names', async () => {
    const root = await tempRoot()
    const max = 'a'.repeat(128)
    const tooLong = 'a'.repeat(129)
    expect(releaseRunIdProblem(max, 'prepare')).toBeUndefined()
    expect(releaseRunIdProblem(max, 'publish')).toBeUndefined()
    expect(releaseRunIdProblem(max, 'status')).toBeUndefined()
    expect(releaseRunIdProblem(tooLong, 'prepare')).toMatch(/128/u)
    expect(releaseRunIdProblem(tooLong, 'publish')).toMatch(/128/u)
    expect(releaseRunIdProblem(tooLong, 'status')).toMatch(/128/u)
    expect(releaseReportFile(root, max)).toContain(`${max}.json`)
    expect(releaseReportFile(root, `${max}-publish`)).toContain(`${max}-publish.json`)
    expect(() => releaseReportFile(root, `${tooLong}-publish`)).toThrow(/report name/u)
    await expect(updateReleaseState(root, () => stateFixture({ runId: tooLong }))).rejects.toThrow(
      /unusable runId/u,
    )
    const saved = await updateReleaseState(root, () => stateFixture({ runId: max }))
    expect(saved?.runId).toBe(max)
  })

  it('derives the UTC occurrence from the scheduled instant', () => {
    expect(occurrenceOf(NOW)).toBe('2026-12-14')
    expect(occurrenceOf(Date.parse('2026-12-14T23:59:59.000Z'))).toBe('2026-12-14')
  })
})
