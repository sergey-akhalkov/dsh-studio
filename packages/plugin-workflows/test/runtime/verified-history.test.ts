import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../../src/host/host-auth.ts'
import {
  createRun,
  runPath,
  runsDirectory,
  verifiedSnapshotPath,
  type WorkflowRun,
  writeRun,
  writeVerifiedSnapshot,
} from '../../src/host/runs.ts'
import {
  createNodeVerifiedHistoryReader,
  executeVerifiedHistoryTask,
  VERIFIED_HISTORY_OPERATIONS,
  VERIFIED_HISTORY_TASK,
  VerifiedHistoryError,
  VerifiedHistoryLoader,
  type VerifiedHistoryOperationRequest,
  type VerifiedHistoryReader,
  verifiedHistoryOperationKey,
  verifiedListingRevision,
} from '../../src/host/runtime/verified-history.ts'

const KEY = 'verified-history-test-host-key-0123456789'
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0).reverse()) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

function auth(): HostAuth {
  return HostAuth.fromKey(KEY)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function tempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wf-verified-history-'))
  roots.push(dir)
  return dir
}

async function writeRuns(
  workspace: string,
  count: number,
  sessionOf: (index: number) => string = (index) => `session-${String(index % 16)}`,
): Promise<WorkflowRun[]> {
  const runs: WorkflowRun[] = []
  const base = 1_700_000_000_000
  for (let index = 0; index < count; index += 1) {
    const created = createRun({
      id: `run-vh-${String(index).padStart(6, '0')}`,
      definition: index % 2 === 0 ? 'task-review' : 'verify',
      trigger: index % 2 === 0 ? 'turn.stopping' : 'fs.change',
      session: sessionOf(index),
      workspace,
      context: { name: `run-${String(index)}` },
      steps: ['prepare', 'review'],
      now: base + index,
      ...(index % 4 === 0 ? { dedupeKey: `dedupe-${String(index)}` } : {}),
      ...(index % 5 === 0 ? { triggerKeys: [`resume-${String(index)}`] } : {}),
    })
    const run: WorkflowRun =
      index % 3 === 0 ? { ...created, status: 'completed', updatedAt: base + index + 1 } : created
    expect(await writeRun(workspace, run, auth())).toBe(true)
    runs.push(run)
  }
  return runs
}

function countingReader(base: VerifiedHistoryReader = createNodeVerifiedHistoryReader()): {
  readonly reader: VerifiedHistoryReader
  readonly counts: {
    scan: number
    probe: number
    readSnapshot: number
    readRun: number
    statRun: number
  }
} {
  const counts = { scan: 0, probe: 0, readSnapshot: 0, readRun: 0, statRun: 0 }
  const reader: VerifiedHistoryReader = {
    ...base,
    async scan(workspace, options) {
      counts.scan += 1
      return base.scan(workspace, options)
    },
    async probe(workspace, signal) {
      counts.probe += 1
      return base.probe(workspace, signal)
    },
    async readSnapshot(workspace, options) {
      counts.readSnapshot += 1
      return base.readSnapshot(workspace, options)
    },
    async readRun(workspace, entry, options) {
      counts.readRun += 1
      return base.readRun(workspace, entry, options)
    },
    async statRun(workspace, id, signal) {
      counts.statRun += 1
      return base.statRun(workspace, id, signal)
    },
  }
  return { reader, counts }
}

describe('VerifiedHistoryLoader', () => {
  it('coalesces 16 cold sessions into one workspace scan and one verified pass', async () => {
    const workspace = await tempWorkspace()
    const written = await writeRuns(workspace, 16, (index) => `session-${String(index)}`)
    const before = await readdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    const base = createNodeVerifiedHistoryReader()
    let scans = 0
    let reads = 0
    const gate = deferred<void>()
    let scanStartedResolve!: () => void
    const scanStarted = new Promise<void>((resolve) => {
      scanStartedResolve = resolve
    })
    const reader: VerifiedHistoryReader = {
      ...base,
      async scan(workspacePath, options) {
        scans += 1
        scanStartedResolve()
        await gate.promise
        return base.scan(workspacePath, options)
      },
      async readRun(workspacePath, entry, options) {
        reads += 1
        return base.readRun(workspacePath, entry, options)
      },
    }
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY, reader, now: () => 1_234 })
    const pending = Array.from({ length: 16 }, (_, index) =>
      loader.loadSession(workspace, `session-${String(index)}`),
    )
    await scanStarted
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(scans).toBe(1)
    gate.resolve()
    const sessions = await Promise.all(pending)

    expect(scans).toBe(1)
    expect(reads).toBe(16)
    expect(new Set(sessions.map((session) => session.revision)).size).toBe(1)
    expect(
      sessions.every((session) => session.source === 'full' && session.loadedAt === 1_234),
    ).toBe(true)
    for (let index = 0; index < 16; index += 1) {
      expect(sessions[index]?.runs.map((run) => run.id)).toEqual([written[index]?.id])
    }
    const stats = loader.stats()
    expect(stats.loads).toBe(16)
    expect(stats.joins).toBe(15)
    expect(stats.scans).toBe(1)
    expect(stats.fullVerifications).toBe(1)

    // A later warm consumer reuses the same projection without another scan or read.
    const warm = await loader.load(workspace)
    expect(warm.loadedAt).toBe(1_234)
    expect(scans).toBe(1)
    expect(reads).toBe(16)
    expect(loader.stats().cacheHits).toBe(1)
    expect(await readdir(join(workspace, '.dsh', 'workflows'), { recursive: true })).toEqual(before)
  })

  it('reuses a warm revision, reloads after a mutation, and rejects superseded projections', async () => {
    const workspace = await tempWorkspace()
    await writeRuns(workspace, 3, (index) => `session-${String(index)}`)
    const { reader, counts } = countingReader()
    let now = 1_000
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY, reader, now: () => now })
    const first = await loader.load(workspace)
    expect(counts.scan).toBe(1)
    expect(counts.readRun).toBe(3)
    expect(first.source).toBe('full')
    expect(first.loadedAt).toBe(1_000)
    expect(loader.acceptProjection(first)).toBe(first)
    expect(first.byId.size).toBe(3)
    expect(first.definitions.get('task-review')).toMatchObject({ id: 'task-review' })
    expect(first.triggerKeys.has('dedupe-0')).toBe(true)
    expect(first.triggerKeys.has('resume-0')).toBe(true)
    expect(first.activeRuns.length).toBeGreaterThan(0)
    expect(first.terminalRuns.length).toBeGreaterThan(0)

    const warm = await loader.load(workspace)
    expect(warm).toBe(first)
    expect(counts.scan).toBe(1)
    expect(counts.readRun).toBe(3)
    expect(counts.probe).toBeGreaterThanOrEqual(2)

    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    now = 2_000
    const added = createRun({
      id: 'run-vh-added-000001',
      definition: 'verify',
      trigger: 'turn.stopping',
      session: 'session-extra',
      workspace,
      steps: ['one'],
      now: 1_700_000_100_000,
    })
    expect(await writeRun(workspace, added, auth())).toBe(true)
    const second = await loader.loadSession(workspace, 'session-extra')
    expect(second.revision).not.toBe(first.revision)
    expect(counts.scan).toBe(2)
    expect(counts.readRun).toBe(7)
    expect(second.runs.map((run) => run.id)).toEqual([added.id])
    expect(loader.isProjectionCurrent(first)).toBe(false)

    let stale: unknown
    try {
      loader.acceptProjection(first)
    } catch (error) {
      stale = error
    }
    expect(stale).toBeInstanceOf(VerifiedHistoryError)
    expect((stale as VerifiedHistoryError).code).toBe('stale-projection')
    await expect(
      loader.load(workspace, { expectedRevision: first.revision }),
    ).rejects.toMatchObject({ code: 'stale-revision' })

    const current = await loader.load(workspace)
    expect(current.revision).toBe(second.revision)
    expect(loader.acceptProjection(current, current.revision)).toBe(current)
    expect(() => loader.acceptProjection(current, first.revision)).toThrowError(
      /expected revision/u,
    )
  })

  it('reuses a valid signed snapshot without run reads and ignores a corrupt snapshot signature', async () => {
    const workspace = await tempWorkspace()
    const runs = await writeRuns(workspace, 4, (index) => `session-${String(index)}`)
    const base = createNodeVerifiedHistoryReader()
    const controller = new AbortController()
    const scan = await base.scan(workspace, { signal: controller.signal, ioConcurrency: 4 })
    const revision = verifiedListingRevision(scan.entries)
    await writeVerifiedSnapshot(workspace, auth(), revision, runs, true)

    const { reader, counts } = countingReader()
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY, reader, now: () => 77 })
    const reused = await loader.load(workspace)
    expect(reused.source).toBe('snapshot')
    expect(reused.revision).toBe(revision)
    expect(counts.readSnapshot).toBe(1)
    expect(counts.readRun).toBe(0)
    expect(reused.runs.map((run) => run.id).sort()).toEqual(runs.map((run) => run.id).sort())
    expect(loader.stats().snapshotReuses).toBe(1)

    const snapshotFile = verifiedSnapshotPath(workspace)
    const record = JSON.parse(await readFile(snapshotFile, 'utf8')) as Record<string, unknown>
    await writeFile(
      snapshotFile,
      `${JSON.stringify({ ...record, signature: '0'.repeat(64) })}\n`,
      'utf8',
    )
    const fresh = countingReader()
    const reloader = new VerifiedHistoryLoader({ hmacKey: KEY, reader: fresh.reader })
    const recovered = await reloader.load(workspace)
    expect(recovered.source).toBe('full')
    expect(fresh.counts.readSnapshot).toBe(1)
    expect(fresh.counts.readRun).toBe(4)
    expect(recovered.runs).toHaveLength(4)
  })

  it('detects an in-place signed run replacement on the next load instead of serving a stale cache', async () => {
    const workspace = await tempWorkspace()
    const runs = await writeRuns(workspace, 2, (index) => `session-${String(index)}`)
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY })
    const first = await loader.load(workspace)
    const original = runs[1] as WorkflowRun
    const replacement: WorkflowRun = {
      ...original,
      status: 'blocked',
      context: { name: 'in-place' },
      updatedAt: original.updatedAt + 10,
    }
    const signed = {
      ...replacement,
      signature: auth().sign('workflows/run/v1', replacement),
    }
    await writeFile(runPath(workspace, original.id), `${JSON.stringify(signed)}\n`, 'utf8')
    const second = await loader.load(workspace)
    expect(second.revision).not.toBe(first.revision)
    expect(loader.isProjectionCurrent(first)).toBe(false)
    expect(second.runs.find((run) => run.id === original.id)).toMatchObject({
      status: 'blocked',
      context: { name: 'in-place' },
    })
  })

  it('fails closed on corrupt run HMAC, unreadable store, and bounded reads without caching failures', async () => {
    const workspace = await tempWorkspace()
    const runs = await writeRuns(workspace, 2, (index) => `session-${String(index)}`)
    const target = runPath(workspace, runs[1]?.id ?? '')
    const parsed = JSON.parse(await readFile(target, 'utf8')) as Record<string, unknown>
    await writeFile(target, `${JSON.stringify({ ...parsed, status: 'completed' })}\n`, 'utf8')
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY })
    await expect(loader.load(workspace)).rejects.toMatchObject({ code: 'corrupt-hmac' })
    expect(loader.stats().cachedProjections).toBe(0)

    expect(await writeRun(workspace, runs[1] as WorkflowRun, auth())).toBe(true)
    const recovered = await loader.load(workspace)
    expect(recovered.runs).toHaveLength(2)

    const broken = await tempWorkspace()
    await mkdir(join(broken, '.dsh', 'workflows'), { recursive: true })
    await writeFile(runsDirectory(broken), 'not a directory')
    const brokenLoader = new VerifiedHistoryLoader({ hmacKey: KEY })
    await expect(brokenLoader.load(broken)).rejects.toMatchObject({ code: 'unreadable-store' })
    expect(brokenLoader.stats().cachedProjections).toBe(0)

    const large = await tempWorkspace()
    await writeRuns(large, 1)
    const bounded = new VerifiedHistoryLoader({ hmacKey: KEY, maxRunFileBytes: 64 })
    await expect(bounded.load(large)).rejects.toMatchObject({ code: 'file-too-large' })
    expect(bounded.stats().cachedProjections).toBe(0)
  })

  it('coalesces a store mutation during verification and retries to the fresh revision', async () => {
    const workspace = await tempWorkspace()
    await writeRuns(workspace, 2, (index) => `session-${String(index)}`)
    const base = createNodeVerifiedHistoryReader()
    let scans = 0
    let reads = 0
    let blocked = false
    const gate = deferred<void>()
    let readStartedResolve!: () => void
    const readStarted = new Promise<void>((resolve) => {
      readStartedResolve = resolve
    })
    const reader: VerifiedHistoryReader = {
      ...base,
      async scan(workspacePath, options) {
        scans += 1
        return base.scan(workspacePath, options)
      },
      async readRun(workspacePath, entry, options) {
        reads += 1
        if (!blocked) {
          blocked = true
          readStartedResolve()
          await gate.promise
        }
        return base.readRun(workspacePath, entry, options)
      },
    }
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY, reader })
    const firstCall = loader.load(workspace)
    const secondCall = loader.load(workspace)
    await readStarted
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    const added = createRun({
      id: 'run-vh-race-000001',
      definition: 'verify',
      trigger: 'turn.stopping',
      session: 'session-race',
      workspace,
      steps: ['one'],
      now: 1_700_000_100_000,
    })
    expect(await writeRun(workspace, added, auth())).toBe(true)
    gate.resolve()
    const [first, second] = await Promise.all([firstCall, secondCall])

    expect(first).toBe(second)
    expect(first.runs.map((run) => run.id)).toContain(added.id)
    expect(first.runs).toHaveLength(3)
    expect(loader.isProjectionCurrent(first)).toBe(true)
    expect(loader.stats().joins).toBe(1)
    expect(loader.stats().staleRetries).toBeGreaterThanOrEqual(1)
    expect(scans).toBeGreaterThanOrEqual(2)
    expect(reads).toBeGreaterThanOrEqual(5)
  })

  it('retries to the fresh state when a listed run is replaced during verification', async () => {
    const workspace = await tempWorkspace()
    const runs = await writeRuns(workspace, 1, () => 'session-0')
    const original = runs[0] as WorkflowRun
    const base = createNodeVerifiedHistoryReader()
    let scans = 0
    let blocked = false
    const gate = deferred<void>()
    let readStartedResolve!: () => void
    const readStarted = new Promise<void>((resolve) => {
      readStartedResolve = resolve
    })
    const reader: VerifiedHistoryReader = {
      ...base,
      async scan(workspacePath, options) {
        scans += 1
        return base.scan(workspacePath, options)
      },
      async readRun(workspacePath, entry, options) {
        if (!blocked) {
          blocked = true
          readStartedResolve()
          await gate.promise
        }
        return base.readRun(workspacePath, entry, options)
      },
    }
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY, reader })
    const pending = loader.load(workspace)
    await readStarted
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    const replacement: WorkflowRun = {
      ...original,
      context: { name: 'replaced' },
      updatedAt: original.updatedAt + 10,
    }
    expect(await writeRun(workspace, replacement, auth())).toBe(true)
    gate.resolve()
    const projection = await pending
    expect(projection.runs[0]).toMatchObject({ context: { name: 'replaced' } })
    expect(loader.stats().staleRetries).toBeGreaterThanOrEqual(1)
    expect(scans).toBe(2)
  })

  it('invalidates in-flight workspace and operation work without caching stale results', async () => {
    const workspace = await tempWorkspace()
    await writeRuns(workspace, 1)
    const base = createNodeVerifiedHistoryReader()
    const scanGate = deferred<void>()
    let scanStartedResolve!: () => void
    const scanStarted = new Promise<void>((resolve) => {
      scanStartedResolve = resolve
    })
    let gated = true
    const reader: VerifiedHistoryReader = {
      ...base,
      async scan(workspacePath, options) {
        if (gated) {
          gated = false
          scanStartedResolve()
          await scanGate.promise
        }
        return base.scan(workspacePath, options)
      },
    }
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY, reader })
    const pending = loader.load(workspace)
    await scanStarted
    expect(loader.invalidate(workspace)).toBe(true)
    await expect(pending).rejects.toMatchObject({ code: 'stale-revision' })
    scanGate.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(loader.stats().cachedProjections).toBe(0)
    const fresh = await loader.load(workspace)
    expect(loader.isProjectionCurrent(fresh)).toBe(true)

    const operationGate = deferred<void>()
    let operationStartedResolve!: () => void
    const operationStarted = new Promise<void>((resolve) => {
      operationStartedResolve = resolve
    })
    let workCalls = 0
    const request = {
      operation: 'definitions',
      workspace,
      definitionsRevision: 'definitions-1',
    } as const
    const operationPending = loader.operation(request, async () => {
      workCalls += 1
      operationStartedResolve()
      await operationGate.promise
      return 'old'
    })
    await operationStarted
    expect(loader.invalidate(workspace)).toBe(true)
    await expect(operationPending).rejects.toMatchObject({ code: 'stale-revision' })
    operationGate.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(loader.stats().cachedOperations).toBe(0)
    expect(
      await loader.operation(request, async () => {
        workCalls += 1
        return 'new'
      }),
    ).toBe('new')
    expect(workCalls).toBe(2)
  })

  it('keys all nine operations by their revision factors and single-flights each', async () => {
    const workspace = await tempWorkspace()
    const requests: VerifiedHistoryOperationRequest[] = [
      { operation: 'definitions', workspace, definitionsRevision: 'definitions-1' },
      { operation: 'history', workspace, listingRevision: 'listing-1' },
      { operation: 'full-hmac', workspace, storeRevision: 'store-1' },
      { operation: 'recovery', workspace, scope: 'scope-1', runtimeEpoch: 1 },
      {
        operation: 'trigger-seeds',
        workspace,
        scope: 'scope-1',
        definitionsRevision: 'definitions-1',
        historyRevision: 'history-1',
      },
      { operation: 'due', workspace, scope: 'scope-1', stateRevision: 'state-1' },
      { operation: 'git-fingerprint', worktree: workspace, generation: 1 },
      { operation: 'snapshot', workspace, snapshotKey: 'snapshot-1' },
      { operation: 'retention', workspace, retentionRevision: 'retention-1' },
    ]
    expect(requests.map((request) => request.operation)).toEqual([...VERIFIED_HISTORY_OPERATIONS])
    const keys = requests.map((request) => verifiedHistoryOperationKey(request))
    expect(new Set(keys).size).toBe(9)

    const keyOf = (request: VerifiedHistoryOperationRequest): string =>
      verifiedHistoryOperationKey(request)
    expect(keyOf({ operation: 'definitions', workspace, definitionsRevision: 'a' })).not.toBe(
      keyOf({ operation: 'definitions', workspace, definitionsRevision: 'b' }),
    )
    expect(keyOf({ operation: 'history', workspace, listingRevision: 'a' })).not.toBe(
      keyOf({ operation: 'history', workspace, listingRevision: 'b' }),
    )
    expect(keyOf({ operation: 'full-hmac', workspace, storeRevision: 'a' })).not.toBe(
      keyOf({ operation: 'full-hmac', workspace, storeRevision: 'b' }),
    )
    expect(keyOf({ operation: 'recovery', workspace, scope: 'scope', runtimeEpoch: 1 })).not.toBe(
      keyOf({ operation: 'recovery', workspace, scope: 'scope', runtimeEpoch: 2 }),
    )
    expect(
      keyOf({
        operation: 'trigger-seeds',
        workspace,
        scope: 'scope',
        definitionsRevision: 'a',
        historyRevision: 'h',
      }),
    ).not.toBe(
      keyOf({
        operation: 'trigger-seeds',
        workspace,
        scope: 'scope',
        definitionsRevision: 'b',
        historyRevision: 'h',
      }),
    )
    expect(keyOf({ operation: 'due', workspace, scope: 'scope', stateRevision: 'a' })).not.toBe(
      keyOf({ operation: 'due', workspace, scope: 'scope', stateRevision: 'b' }),
    )
    expect(keyOf({ operation: 'git-fingerprint', worktree: workspace, generation: 1 })).not.toBe(
      keyOf({ operation: 'git-fingerprint', worktree: workspace, generation: 2 }),
    )
    expect(keyOf({ operation: 'snapshot', workspace, snapshotKey: 'a' })).not.toBe(
      keyOf({ operation: 'snapshot', workspace, snapshotKey: 'b' }),
    )
    expect(keyOf({ operation: 'retention', workspace, retentionRevision: 'a' })).not.toBe(
      keyOf({ operation: 'retention', workspace, retentionRevision: 'b' }),
    )

    const loader = new VerifiedHistoryLoader({ hmacKey: KEY })
    let workCalls = 0
    const gate = deferred<number>()
    const first = loader.operation(requests[0] as VerifiedHistoryOperationRequest, async () => {
      workCalls += 1
      return gate.promise
    })
    const second = loader.operation(requests[0] as VerifiedHistoryOperationRequest, async () => {
      workCalls += 1
      return 999
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(workCalls).toBe(1)
    gate.resolve(42)
    expect(await Promise.all([first, second])).toEqual([42, 42])
    expect(
      await loader.operation(requests[0] as VerifiedHistoryOperationRequest, async () => {
        workCalls += 1
        return 0
      }),
    ).toBe(42)
    expect(workCalls).toBe(1)
    expect(loader.stats().operationJoins).toBe(1)
    expect(loader.stats().operationCacheHits).toBe(1)

    const other = {
      ...(requests[0] as VerifiedHistoryOperationRequest),
      workspace: join(workspace, 'other'),
    }
    expect(await loader.operation(other, () => 7)).toBe(7)
    expect(loader.invalidate(workspace)).toBe(true)
    expect(await loader.operation(other, () => 8)).toBe(7)
    let reran = false
    expect(
      await loader.operation(requests[0] as VerifiedHistoryOperationRequest, () => {
        reran = true
        return 43
      }),
    ).toBe(43)
    expect(reran).toBe(true)
  })

  it('isolates workspace-scoped recovery, trigger-seeds, due, and snapshot operation keys', async () => {
    const workspaceA = join(tmpdir(), 'wf-verified-history-project-a')
    const workspaceB = join(tmpdir(), 'wf-verified-history-project-b')
    const pairs: readonly (readonly [
      VerifiedHistoryOperationRequest,
      VerifiedHistoryOperationRequest,
    ])[] = [
      [
        { operation: 'recovery', workspace: workspaceA, scope: 'scope-1', runtimeEpoch: 7 },
        { operation: 'recovery', workspace: workspaceB, scope: 'scope-1', runtimeEpoch: 7 },
      ],
      [
        {
          operation: 'trigger-seeds',
          workspace: workspaceA,
          scope: 'scope-1',
          definitionsRevision: 'definitions-1',
          historyRevision: 'history-1',
        },
        {
          operation: 'trigger-seeds',
          workspace: workspaceB,
          scope: 'scope-1',
          definitionsRevision: 'definitions-1',
          historyRevision: 'history-1',
        },
      ],
      [
        { operation: 'due', workspace: workspaceA, scope: 'scope-1', stateRevision: 'state-1' },
        { operation: 'due', workspace: workspaceB, scope: 'scope-1', stateRevision: 'state-1' },
      ],
      [
        { operation: 'snapshot', workspace: workspaceA, snapshotKey: 'snapshot-1' },
        { operation: 'snapshot', workspace: workspaceB, snapshotKey: 'snapshot-1' },
      ],
    ]
    const loader = new VerifiedHistoryLoader({ hmacKey: KEY })
    for (const [left, right] of pairs) {
      expect(verifiedHistoryOperationKey(left)).not.toBe(verifiedHistoryOperationKey(right))
      expect(await loader.operation(left, () => 'left')).toBe('left')
      expect(await loader.operation(right, () => 'right')).toBe('right')
      expect(await loader.operation(left, () => 'mixed')).toBe('left')
    }
    expect(loader.stats().operationCacheHits).toBe(pairs.length)
  })

  it('bounds caches, evicts oldest entries, and rejects overflow without queueing', async () => {
    const workspaceA = await tempWorkspace()
    const workspaceB = await tempWorkspace()
    const workspaceC = await tempWorkspace()
    await writeRuns(workspaceA, 1)
    await writeRuns(workspaceB, 1)
    await writeRuns(workspaceC, 1)
    const { reader, counts } = countingReader()
    const loader = new VerifiedHistoryLoader({
      hmacKey: KEY,
      reader,
      maxProjections: 2,
      maxOperations: 2,
      maxInFlight: 1,
    })
    const gate = deferred<number>()
    let startedResolve!: () => void
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    const requestA = {
      operation: 'definitions',
      workspace: workspaceA,
      definitionsRevision: '1',
    } as const
    const requestB = { ...requestA, workspace: workspaceB } as const
    const pending = loader.operation(requestA, async () => {
      startedResolve()
      return gate.promise
    })
    await started
    await expect(loader.operation(requestB, () => 2)).rejects.toMatchObject({
      code: 'queue-overflow',
    })
    const joined = loader.operation(requestA, () => 99)
    await expect(loader.load(workspaceA)).rejects.toMatchObject({ code: 'queue-overflow' })
    gate.resolve(5)
    expect(await pending).toBe(5)
    expect(await joined).toBe(5)
    expect(loader.stats().queueOverflows).toBe(2)

    await loader.operation({ ...requestA, definitionsRevision: '2' }, () => 2)
    await loader.operation({ ...requestA, definitionsRevision: '3' }, () => 3)
    let reran = false
    expect(
      await loader.operation({ ...requestA, definitionsRevision: '1' }, () => {
        reran = true
        return 4
      }),
    ).toBe(4)
    expect(reran).toBe(true)
    expect(loader.stats().cachedOperations).toBeLessThanOrEqual(2)

    const projectionA = await loader.load(workspaceA)
    const projectionB = await loader.load(workspaceB)
    const projectionC = await loader.load(workspaceC)
    expect(loader.stats().cachedProjections).toBe(2)
    expect(loader.isProjectionCurrent(projectionA)).toBe(false)
    expect(loader.isProjectionCurrent(projectionB)).toBe(true)
    expect(loader.isProjectionCurrent(projectionC)).toBe(true)
    const reloadedA = await loader.load(workspaceA)
    expect(reloadedA).not.toBe(projectionA)
    expect(counts.scan).toBe(4)

    let failures = 0
    await expect(
      loader.operation({ ...requestA, definitionsRevision: 'failure' }, () => {
        failures += 1
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(
      await loader.operation({ ...requestA, definitionsRevision: 'failure' }, () => {
        failures += 1
        return 9
      }),
    ).toBe(9)
    expect(failures).toBe(2)
  })

  it('exposes a serializable worker task adapter without writing to the workspace', async () => {
    const workspace = await tempWorkspace()
    const runs = await writeRuns(workspace, 3, (index) => `session-${String(index % 2)}`)
    const before = await readdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    const payload = {
      workspace,
      hmacKeyHex: Buffer.from(KEY, 'utf8').toString('hex'),
      sessionId: 'session-1',
    }
    const result = await executeVerifiedHistoryTask(payload)
    expect(VERIFIED_HISTORY_TASK).toBe('verified-history/load')
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/u)
    expect(result.sessionId).toBe('session-1')
    expect(result.runs.map((run) => run.id).sort()).toEqual(
      runs
        .filter((_, index) => index % 2 === 1)
        .map((run) => run.id)
        .sort(),
    )
    expect(result.complete).toBe(true)

    const again = await executeVerifiedHistoryTask({
      ...payload,
      expectedRevision: result.revision,
      maxRunFileBytes: 1024 * 1024,
    })
    expect(again.revision).toBe(result.revision)
    await expect(executeVerifiedHistoryTask({ ...payload, hmacKeyHex: 'abcd' })).rejects.toThrow(
      TypeError,
    )
    await expect(executeVerifiedHistoryTask({ ...payload, workspace: '' })).rejects.toThrow(
      TypeError,
    )
    expect(await readdir(join(workspace, '.dsh', 'workflows'), { recursive: true })).toEqual(before)

    const fixed = new VerifiedHistoryLoader({ hmacKey: KEY, now: () => 987_654 })
    expect((await fixed.load(workspace)).loadedAt).toBe(987_654)
  })
})
