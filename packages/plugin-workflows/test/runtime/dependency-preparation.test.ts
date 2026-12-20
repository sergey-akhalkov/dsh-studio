import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearWorktreeDigestCache, defaultGit } from '../../src/host/git.js'
import {
  type PreparationStageContext,
  type PreparedReviewPreparation,
  ReviewPreparationOrchestrator,
  type ReviewPreparationRequest,
} from '../../src/host/review/dependency-preparation.js'
import {
  clearPreparedReviewInputs,
  invalidatePreparedReviewInputs,
  type PreparedReviewInputs,
  prepareReviewInputs,
} from '../../src/host/review/preparation.js'
import type { PreventivePreparation } from '../../src/host/runtime/run-acceleration.js'
import { RuntimeScheduler } from '../../src/host/runtime/scheduler.js'

type SnapshotInput = { readonly frozen: string }

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.useRealTimers()
  clearPreparedReviewInputs()
  clearWorktreeDigestCache()
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined)
  }
})

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function identity(overrides: Partial<PreventivePreparation> = {}): PreventivePreparation {
  return {
    workspaceId: 'workspace-1',
    scopeId: 'task:unit-1',
    generation: 1,
    inputDigest: 'rev-1',
    ...overrides,
  }
}

function fakeInputs(
  options: {
    readonly generation?: number
    readonly digest?: string
    readonly completeness?: boolean
    readonly headOid?: string | undefined
  } = {},
): PreparedReviewInputs {
  const generation = options.generation ?? 1
  const verifiedInputsDigest = options.digest ?? 'a'.repeat(64)
  const completeness = options.completeness ?? true
  const headOid = 'headOid' in options ? options.headOid : '1'.repeat(40)
  return {
    root: 'worktree',
    completeness,
    headOid,
    repositoryIdentity: 'repository-1',
    worktreeIdentity: 'worktree-1',
    verifiedInputsDigest,
    generation,
    changedPaths: [],
    changed: [],
    snapshotKeyInputs: {
      repositoryIdentity: 'repository-1',
      worktreeIdentity: 'worktree-1',
      headOid,
      verifiedInputsDigest,
      completeness,
    },
  } as unknown as PreparedReviewInputs
}

function makeRequest(
  prep: PreventivePreparation,
  overrides: Partial<ReviewPreparationRequest<SnapshotInput>> = {},
): ReviewPreparationRequest<SnapshotInput> {
  return {
    identity: prep,
    worktree: 'worktree',
    reviewScope: 'task:unit-1',
    changeDigest: 'c'.repeat(64),
    verifyHistory: () => ({ verified: true, revision: prep.inputDigest }),
    prepareSnapshotInputs: () => ({ frozen: 'snapshot-1' }),
    prepareInputs: () => fakeInputs(),
    lookupEvidence: () => [{ id: 'evidence-1', text: 'evidence text' }],
    lookupChangedFiles: () => [{ path: 'src/a.ts', diff: 'diff' }],
    verifyFreshness: () => true,
    ...overrides,
  }
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' })
}

async function repository(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wf-dependency-preparation-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'core.autocrlf', 'false'])
  git(dir, ['config', 'user.name', 'dependency-preparation-test'])
  git(dir, ['config', 'user.email', 'dependency-preparation@example.test'])
  return dir
}

describe('ReviewPreparationOrchestrator', () => {
  it('overlaps independent stages and activates only when the slowest required input is ready', async () => {
    vi.useFakeTimers({ now: 0 })
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const started: Record<string, number> = {}
    let gitCalls = 0
    const request = makeRequest(identity(), {
      verifyHistory: async (context) => {
        started.history = Date.now()
        await delay(60)
        context.signal.throwIfAborted()
        return { verified: true, revision: 'rev-1' }
      },
      prepareInputs: async (context) => {
        gitCalls += 1
        if (gitCalls === 1) {
          started.gitDigest = Date.now()
          await delay(40)
          context.signal.throwIfAborted()
        }
        return fakeInputs()
      },
      lookupEvidence: async (context) => {
        started.evidence = Date.now()
        await delay(50)
        context.signal.throwIfAborted()
        return [{ id: 'evidence-1', text: 'proof' }]
      },
      lookupChangedFiles: async (context) => {
        started.changedFiles = Date.now()
        await delay(30)
        context.signal.throwIfAborted()
        return [{ path: 'src/a.ts', diff: 'diff' }]
      },
      prepareSnapshotInputs: async (context) => {
        started.snapshot = Date.now()
        await delay(20)
        context.signal.throwIfAborted()
        return { frozen: 'snapshot-1' }
      },
      mandatoryPaths: ['src/a.ts'],
      mandatoryEvidenceIds: ['evidence-1'],
    })

    let activatedAt: number | undefined
    const pending = orchestrator.prepare(request).then((prepared) => {
      activatedAt = Date.now()
      return prepared
    })
    await vi.advanceTimersByTimeAsync(19)
    expect(started).toEqual({
      history: 0,
      gitDigest: 0,
      evidence: 0,
      changedFiles: 0,
      snapshot: 0,
    })
    expect(activatedAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(40)
    expect(activatedAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    const prepared = await pending
    expect(activatedAt).toBe(60)
    expect(Date.now()).toBe(60)
    expect(Date.now()).toBeLessThan(60 + 40 + 50 + 30 + 20)
    expect(prepared.history.verified).toBe(true)
    expect(prepared.snapshot).toEqual({ frozen: 'snapshot-1' })
    expect(prepared.context.files).toEqual({ 'src/a.ts': 'diff' })
    expect(prepared.context.evidence).toEqual({ 'evidence-1': 'proof' })
  })

  it('shares one history verification per revision across prewarm and concurrent triggers', async () => {
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const historyCalls: string[] = []
    const gate = deferred()
    const verifyHistory = vi.fn(async (context: PreparationStageContext) => {
      historyCalls.push(context.identity.inputDigest)
      await gate.promise
      return { verified: true, revision: context.identity.inputDigest }
    })
    const lookupEvidence = vi.fn(() => [{ id: 'evidence-1', text: 'proof' }])
    const lookupChangedFiles = vi.fn(() => [{ path: 'src/a.ts', diff: 'diff' }])
    const prepareSnapshotInputs = vi.fn(() => ({ frozen: 'snapshot-1' }))
    const verifyFreshness = vi.fn(() => true)
    const request = makeRequest(identity(), {
      verifyHistory,
      lookupEvidence,
      lookupChangedFiles,
      prepareSnapshotInputs,
      verifyFreshness,
    })

    const prewarm = orchestrator.prewarm(request)
    const first = orchestrator.prepare(request)
    const second = orchestrator.prepare(request)
    await new Promise((resolve) => setImmediate(resolve))
    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(lookupEvidence).toHaveBeenCalledTimes(1)
    expect(lookupChangedFiles).toHaveBeenCalledTimes(1)
    expect(prepareSnapshotInputs).toHaveBeenCalledTimes(1)
    gate.resolve()
    const [firstResult, secondResult] = await Promise.all([first, second])
    await prewarm
    expect(historyCalls).toEqual(['rev-1'])
    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(lookupEvidence).toHaveBeenCalledTimes(1)
    expect(lookupChangedFiles).toHaveBeenCalledTimes(1)
    expect(prepareSnapshotInputs).toHaveBeenCalledTimes(1)
    expect(verifyFreshness).toHaveBeenCalledTimes(2)
    expect(firstResult).toBe(secondResult)
    expect(firstResult.history.revision).toBe('rev-1')

    const nextPreparation = identity({ generation: 2, inputDigest: 'rev-2' })
    const next = await orchestrator.prepare(
      makeRequest(nextPreparation, {
        prepareInputs: () => fakeInputs({ generation: 2, digest: 'b'.repeat(64) }),
        verifyHistory: (context) => {
          historyCalls.push(context.identity.inputDigest)
          return { verified: true, revision: context.identity.inputDigest }
        },
      }),
    )
    expect(next.history.revision).toBe('rev-2')
    expect(historyCalls).toEqual(['rev-1', 'rev-2'])
  })

  it('rechecks each consumer mandatory inputs against shared prewarm data', async () => {
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const verifyHistory = vi.fn(() => ({ verified: true, revision: 'rev-1' }))
    const prepareInputs = vi.fn(() => fakeInputs())
    const lookupEvidence = vi.fn(() => [
      { id: 'evidence-1', text: 'proof one' },
      { id: 'evidence-2', text: 'proof two' },
    ])
    const lookupChangedFiles = vi.fn(() => [
      { path: 'src/a.ts', diff: 'diff a' },
      { path: 'src/b.ts', diff: 'diff b' },
    ])
    const base = makeRequest(identity({ scopeId: 'task:shared-mandatory' }), {
      verifyHistory,
      prepareInputs,
      lookupEvidence,
      lookupChangedFiles,
    })
    await orchestrator.prewarm(base)
    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(lookupEvidence).toHaveBeenCalledTimes(1)
    expect(lookupChangedFiles).toHaveBeenCalledTimes(1)
    expect(prepareInputs).toHaveBeenCalledTimes(1)

    const first = await orchestrator.prepare({
      ...base,
      mandatoryPaths: ['src/a.ts'],
      mandatoryEvidenceIds: ['evidence-1'],
    })
    expect(first.context.files).toEqual({ 'src/a.ts': 'diff a', 'src/b.ts': 'diff b' })
    expect(first.context.evidence).toEqual({
      'evidence-1': 'proof one',
      'evidence-2': 'proof two',
    })
    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(prepareInputs).toHaveBeenCalledTimes(2)

    await expect(
      orchestrator.prepare({
        ...base,
        mandatoryPaths: ['src/a.ts', 'src/missing.ts'],
        mandatoryEvidenceIds: ['evidence-1', 'evidence-missing'],
      }),
    ).rejects.toThrow('Missing mandatory review input: src/missing.ts, evidence-missing')

    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(lookupEvidence).toHaveBeenCalledTimes(1)
    expect(lookupChangedFiles).toHaveBeenCalledTimes(1)
    expect(prepareInputs).toHaveBeenCalledTimes(2)
  })

  it('rejects invalidated worktree inputs and recomputes from the fresh revision', async () => {
    const dir = await repository()
    await writeFile(join(dir, 'dirty.txt'), 'aaaa')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-qm', 'base'])
    await writeFile(join(dir, 'dirty.txt'), 'bbbb')
    const initial = await prepareReviewInputs(dir, defaultGit)
    expect(initial.completeness).toBe(true)

    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const verifyHistory = vi.fn(() => ({ verified: true, revision: 'rev-1' }))
    const request = makeRequest(
      identity({
        workspaceId: 'workspace-git',
        scopeId: 'task:git-1',
        generation: initial.generation,
        inputDigest: initial.verifiedInputsDigest,
      }),
      {
        worktree: dir,
        runGit: defaultGit,
        prepareInputs: undefined,
        verifyHistory,
      },
    )

    await orchestrator.prewarm(request)
    const before = await orchestrator.prepare(request)
    expect(before.inputs.verifiedInputsDigest).toBe(initial.verifiedInputsDigest)
    expect(verifyHistory).toHaveBeenCalledTimes(1)

    await writeFile(join(dir, 'dirty.txt'), 'cccc')
    invalidatePreparedReviewInputs(dir, ['dirty.txt'])
    await expect(orchestrator.prepare(request)).rejects.toThrow('Stale preparation')

    const fresh = await orchestrator.prepare(request)
    expect(verifyHistory).toHaveBeenCalledTimes(2)
    expect(fresh.inputs.generation).toBe(before.inputs.generation + 1)
    expect(fresh.inputs.verifiedInputsDigest).not.toBe(before.inputs.verifiedInputsDigest)
    expect(fresh.snapshotKey).not.toBe(before.snapshotKey)

    await expect(
      orchestrator.prepare({ ...request, verifyFreshness: () => false }),
    ).rejects.toThrow('Stale preparation')
  })

  it('cancels an obsolete prewarm when its scope is invalidated', async () => {
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const started = deferred()
    let observedAbort = false
    const stalled = prepareStalledHistory(started, () => {
      observedAbort = true
    })
    const request = makeRequest(identity({ scopeId: 'task:cancel' }), {
      verifyHistory: stalled,
    })
    const prewarm = orchestrator.prewarm(request)
    await started.promise
    expect(orchestrator.invalidate({ workspaceId: 'workspace-1', scopeId: 'task:cancel' })).toBe(
      true,
    )
    await expect(prewarm).rejects.toMatchObject({ name: 'AbortError' })
    expect(observedAbort).toBe(true)
    expect(orchestrator.invalidate({ workspaceId: 'workspace-1', scopeId: 'task:cancel' })).toBe(
      false,
    )
    const fresh = await orchestrator.prepare(
      makeRequest(identity({ scopeId: 'task:cancel' }), {
        verifyHistory: () => ({ verified: true, revision: 'rev-1' }),
      }),
    )
    expect(fresh.history.verified).toBe(true)
  })

  it('fails closed on missing mandatory history, snapshot, Git or context inputs', async () => {
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const historyOk = () => ({ verified: true, revision: 'rev-1' })
    const snapshotOk = () => ({ frozen: 'snapshot-1' })

    await expect(
      orchestrator.prepare(
        makeRequest(identity({ scopeId: 'missing-evidence' }), {
          verifyHistory: historyOk,
          prepareSnapshotInputs: snapshotOk,
          lookupEvidence: () => [{ id: 'evidence-1', text: 'only' }],
          lookupChangedFiles: () => [{ path: 'src/a.ts', diff: 'diff' }],
          mandatoryPaths: ['src/a.ts'],
          mandatoryEvidenceIds: ['evidence-1', 'evidence-missing'],
        }),
      ),
    ).rejects.toThrow('Missing mandatory review input: evidence-missing')

    await expect(
      orchestrator.prepare(
        makeRequest(identity({ scopeId: 'missing-path' }), {
          verifyHistory: historyOk,
          prepareSnapshotInputs: snapshotOk,
          lookupEvidence: () => [{ id: 'evidence-1', text: 'only' }],
          lookupChangedFiles: () => [{ path: 'src/other.ts', diff: 'diff' }],
          mandatoryPaths: ['src/required.ts'],
          mandatoryEvidenceIds: ['evidence-1'],
        }),
      ),
    ).rejects.toThrow('Missing mandatory review input: src/required.ts')

    await expect(
      orchestrator.prepare(
        makeRequest(identity({ scopeId: 'unverified-history' }), {
          verifyHistory: () => ({ verified: false, revision: 'rev-1' }),
          prepareSnapshotInputs: snapshotOk,
        }),
      ),
    ).rejects.toThrow('Missing mandatory review input: history verification')

    await expect(
      orchestrator.prepare(
        makeRequest(identity({ scopeId: 'missing-snapshot' }), {
          verifyHistory: historyOk,
          prepareSnapshotInputs: () => undefined as unknown as SnapshotInput,
        }),
      ),
    ).rejects.toThrow('Missing mandatory review input: snapshot inputs')

    await expect(
      orchestrator.prepare(
        makeRequest(identity({ scopeId: 'incomplete-git' }), {
          verifyHistory: historyOk,
          prepareSnapshotInputs: snapshotOk,
          prepareInputs: () => fakeInputs({ completeness: false, headOid: undefined }),
        }),
      ),
    ).rejects.toThrow('Missing mandatory review input: complete Git inputs')
  })

  it('promotes close-blocking preparation above queued prewarm work', async () => {
    const scheduler = new RuntimeScheduler({ maxHeavy: 1 })
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>(scheduler)
    const occupierStarted = deferred()
    const occupierGate = deferred()
    const occupier = orchestrator.prepare(
      makeRequest(identity({ scopeId: 'occupier' }), {
        prepareInputs: async (context) => {
          occupierStarted.resolve()
          await occupierGate.promise
          context.signal.throwIfAborted()
          return fakeInputs()
        },
      }),
    )
    await occupierStarted.promise

    const runs: string[] = []
    const background = orchestrator.prewarm(
      makeRequest(identity({ scopeId: 'background' }), {
        verifyHistory: (context) => {
          runs.push(`${context.identity.scopeId}:${String(context.priority)}`)
          return { verified: true, revision: 'rev-1' }
        },
      }),
    )
    const blockingRequest = makeRequest(identity({ scopeId: 'blocking' }), {
      verifyHistory: (context) => {
        runs.push(`${context.identity.scopeId}:${String(context.priority)}`)
        return { verified: true, revision: 'rev-1' }
      },
    })
    const blockingPrewarm = orchestrator.prewarm(blockingRequest)
    const blockingPrepare = orchestrator.prepare({ ...blockingRequest, blocks: 'close' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(runs).toEqual([])

    occupierGate.resolve()
    const [, , blockingResult] = await Promise.all([
      occupier,
      background,
      blockingPrepare,
      blockingPrewarm,
    ])
    expect(runs).toEqual(['blocking:1', 'background:4'])
    expect(blockingResult.history.verified).toBe(true)
  })

  it('prewarms only shared preparation and never activates reviewers or publishes evidence', async () => {
    const orchestrator = new ReviewPreparationOrchestrator<SnapshotInput>()
    const verifyHistory = vi.fn(() => ({ verified: true, revision: 'rev-1' }))
    const prepareSnapshotInputs = vi.fn(() => ({ frozen: 'snapshot-1' }))
    const prepareInputs = vi.fn(() => fakeInputs())
    const lookupEvidence = vi.fn(() => [{ id: 'evidence-1', text: 'proof' }])
    const lookupChangedFiles = vi.fn(() => [{ path: 'src/a.ts', diff: 'diff' }])
    const verifyFreshness = vi.fn(() => true)
    const activateReviewer = vi.fn()
    const publishEvidence = vi.fn()
    const request = makeRequest(identity({ scopeId: 'task:prewarm-only' }), {
      verifyHistory,
      prepareSnapshotInputs,
      prepareInputs,
      lookupEvidence,
      lookupChangedFiles,
      verifyFreshness,
    })

    const firstPrewarm = orchestrator.prewarm(request)
    const secondPrewarm = orchestrator.prewarm(request)
    await expect(firstPrewarm).resolves.toBeUndefined()
    await expect(secondPrewarm).resolves.toBeUndefined()
    expect(verifyFreshness).not.toHaveBeenCalled()
    expect(activateReviewer).not.toHaveBeenCalled()
    expect(publishEvidence).not.toHaveBeenCalled()
    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(prepareSnapshotInputs).toHaveBeenCalledTimes(1)
    expect(prepareInputs).toHaveBeenCalledTimes(1)
    expect(lookupEvidence).toHaveBeenCalledTimes(1)
    expect(lookupChangedFiles).toHaveBeenCalledTimes(1)

    const prepared: PreparedReviewPreparation<SnapshotInput> = await orchestrator.prepare(request)
    expect(verifyFreshness).toHaveBeenCalledTimes(1)
    expect(prepareInputs).toHaveBeenCalledTimes(2)
    expect(verifyHistory).toHaveBeenCalledTimes(1)
    expect(activateReviewer).not.toHaveBeenCalled()
    expect(publishEvidence).not.toHaveBeenCalled()
    expect(prepared).not.toHaveProperty('verdict')
    expect(prepared).not.toHaveProperty('authorization')
    expect(prepared).not.toHaveProperty('admission')
    expect(prepared.history.verified).toBe(true)
    if (prepared.history.verified && prepared.context.evidence['evidence-1'] === 'proof') {
      activateReviewer()
      publishEvidence()
    }
    expect(activateReviewer).toHaveBeenCalledTimes(1)
    expect(publishEvidence).toHaveBeenCalledTimes(1)
  })
})

function prepareStalledHistory(started: { readonly resolve: () => void }, onAbort: () => void) {
  return async (context: PreparationStageContext) => {
    started.resolve()
    await new Promise<void>((_resolve, reject) => {
      if (context.signal.aborted) {
        onAbort()
        reject(context.signal.reason)
        return
      }
      context.signal.addEventListener(
        'abort',
        () => {
          onAbort()
          reject(context.signal.reason)
        },
        { once: true },
      )
    })
    return { verified: true, revision: 'rev-1' }
  }
}
