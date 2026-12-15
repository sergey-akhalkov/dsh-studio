import { describe, expect, it } from 'vitest'
import { checkpointRecordDigest } from '../../plugin-workflows/src/host/parity.ts'
import { CheckpointHarness, type CheckpointHarnessOptions } from './checkpoint-harness.js'

/**
 * Managed checkpoint consumption in goal-continuity: Host coverage and
 * deferral binding, done refusal before persistence, standalone lane-start
 * resolution and legacy silence when Workflows does not provide the service.
 */

const MANAGED_EXECUTION_SERVICE = 'workflowsExecution'
const CHECKPOINT_ID = 'checkpoint-1-abcdefgh'

async function create(options: CheckpointHarnessOptions = {}): Promise<{
  harness: CheckpointHarness
  cleanup: () => Promise<void>
}> {
  return CheckpointHarness.create(options)
}

const CONTINUE_ARGS = {
  outcome: 'continue',
  lanes: [{ id: 'edit', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
  bottleneck: {
    id: 'bn-1',
    owner: 'lead',
    action: 'lead_action',
    blockingLanes: ['edit'],
    targets: ['src/a.ts'],
  },
  next: 'finish the edit',
}

const COVERAGE = {
  executionId: 'exec-1',
  scopeRevision: 1,
  snapshotGeneration: 7,
  inventoryDigest: 'a'.repeat(64),
  queuedCount: 1,
  queuedDigest: 'b'.repeat(64),
  liveOverflowCount: 0,
  liveOverflowDigest: 'c'.repeat(64),
  remainingCount: 1,
  remainingDigest: 'd'.repeat(64),
}

const DEFERRAL = {
  version: 1,
  executionId: 'exec-1',
  scopeRevision: 1,
  generation: 2,
  checkpointId: CHECKPOINT_ID,
  callId: 'call-10',
  bottleneckId: 'bn-1',
  action: 'worker_start',
  laneId: 'lane-7',
  targetFingerprint: 'fp-lane-7',
  releaseCondition: 'compatible worker slot released',
  issuedAt: 1000,
  assessmentDeadline: 100_000,
  capacityEvidenceExpiresAt: 61_000,
  evidenceGeneration: 7,
  occupyingReservationIds: ['assign-1', 'assign-2'],
  effectiveLimit: 2,
  requiredResource: 'writing',
}

describe('managed checkpoint consumption', () => {
  it('refuses a done checkpoint before persistence and preserves the previous record', async () => {
    const { harness, cleanup } = await create()
    try {
      harness.turnStart()
      const requests: unknown[] = []
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        completionRefusal: async (request: unknown) => {
          requests.push(request)
          return 'managed completion refused: outcome "outcome-b" is missing'
        },
      } as never)
      await harness.checkpoint(CONTINUE_ARGS)
      const previous = await harness.readRecord()
      expect(previous.outcome).toBe('continue')

      const message = await harness.failedCheckpoint({ outcome: 'done', next: 'done' })
      expect(message).toContain('outcome-b')
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        workspace: expect.any(String),
        sessionId: harness.sessionId,
        turn: 1,
        checkpointId: expect.stringMatching(/^checkpoint-1-[a-f0-9]{8}$/),
        outcome: 'done',
        legacyAutomation: true,
      })
      // No done record replaced the previous authentic checkpoint.
      const after = await harness.readRecord()
      expect(after).toEqual(previous)
      expect(after.outcome).toBe('continue')
    } finally {
      await cleanup()
    }
  })

  it('fails closed when the managed completion guard cannot be verified', async () => {
    const { harness, cleanup } = await create()
    try {
      harness.turnStart()
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        completionRefusal: async () => {
          throw new Error('registry unreadable')
        },
      } as never)
      await harness.checkpoint(CONTINUE_ARGS)
      const previous = await harness.readRecord()
      const message = await harness.failedCheckpoint({ outcome: 'done', next: 'done' })
      expect(message).toContain('could not be verified')
      expect(await harness.readRecord()).toEqual(previous)
    } finally {
      await cleanup()
    }
  })

  it('binds Host coverage and deferral into the record and its write-time digest', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      const requests: Array<Record<string, unknown>> = []
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        prepareCheckpoint: async (request: Record<string, unknown>) => {
          requests.push(request)
          return { coverage: COVERAGE, deferral: DEFERRAL }
        },
      } as never)
      const result = await harness.checkpoint(CONTINUE_ARGS)
      expect(result.text).toContain('Work checkpoint')
      const record = await harness.readRecord()
      expect(record.managedCoverage).toEqual(COVERAGE)
      expect(record.managedDeferral).toEqual(DEFERRAL)
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        workspace: expect.any(String),
        sessionId: harness.sessionId,
        turn: 1,
        checkpointId: expect.stringMatching(/^checkpoint-1-[a-f0-9]{8}$/),
        outcome: 'continue',
        legacyAutomation: false,
      })
      expect(requests[0]?.arguments).toEqual(CONTINUE_ARGS)
      // Workflows' gate digest verifier reproduces goal-continuity's write-time digest.
      expect(checkpointRecordDigest(record as never)).toBe(record.digest)
      // Editing the Host coverage reference invalidates the digest.
      expect(
        checkpointRecordDigest({
          ...record,
          managedCoverage: { ...COVERAGE, queuedCount: 9 },
        } as never),
      ).not.toBe(record.digest)
      // No checkpoint wake occurs while binding coverage or a waiting disposition.
      await harness.turnStopping()
      expect(harness.steers).toHaveLength(0)
    } finally {
      await cleanup()
    }
  })

  it('never attaches a Host deferral while legacy checkpoint automation owns the close', async () => {
    const { harness, cleanup } = await create()
    try {
      harness.turnStart()
      const requests: Array<Record<string, unknown>> = []
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        prepareCheckpoint: async (request: Record<string, unknown>) => {
          requests.push(request)
          return { coverage: COVERAGE, deferral: DEFERRAL }
        },
      } as never)
      await harness.checkpoint(CONTINUE_ARGS)
      const record = await harness.readRecord()
      expect(record.managedCoverage).toEqual(COVERAGE)
      expect(record.managedDeferral).toBeUndefined()
      expect(requests[0]?.legacyAutomation).toBe(true)
      // The legacy close gate still applies ordinary checks, not a managed wait.
      expect(harness.steers).toHaveLength(0)
    } finally {
      await cleanup()
    }
  })

  it('keeps the ordinary checkpoint record when continue preparation throws', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        prepareCheckpoint: async () => {
          throw new Error('snapshot unavailable')
        },
      } as never)
      await harness.checkpoint(CONTINUE_ARGS)
      const record = await harness.readRecord()
      expect(record.outcome).toBe('continue')
      expect(record.managedCoverage).toBeUndefined()
      expect(checkpointRecordDigest(record as never)).toBe(record.digest)
    } finally {
      await cleanup()
    }
  })

  it('resolves a standalone tagged lane through the Host binding before the record exists', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      const requests: Array<Record<string, unknown>> = []
      let resolution: Record<string, unknown> | undefined = {
        laneKey: 'lane-adhoc',
        fingerprint: 'fp-adhoc',
        mode: 'write',
        root: '/missing-worktree',
        scope: ['src/a.ts'],
        assignmentId: 'assign-adhoc',
        checkpointId: CHECKPOINT_ID,
        confirmed: true,
      }
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        resolveLaneStart: async (request: Record<string, unknown>) => {
          requests.push(request)
          return resolution
        },
      } as never)
      const denied = await harness.preExecute(
        'subagent',
        { description: `checkpoint-lane: ${CHECKPOINT_ID}/lane-adhoc` },
        'call-early',
      )
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        kind: 'checkpoint',
        checkpointId: CHECKPOINT_ID,
        laneId: 'lane-adhoc',
        sessionId: harness.sessionId,
        turn: 1,
      })
      expect(denied).toMatchObject({ kind: 'deny' })
      // A read resolution shares the lead root and is admitted without a checkpoint record.
      resolution = {
        laneKey: 'lane-read',
        fingerprint: 'fp-read',
        mode: 'read',
        scope: ['src/a.ts'],
        assignmentId: 'assign-read',
        checkpointId: CHECKPOINT_ID,
        confirmed: true,
      }
      const admitted = await harness.preExecute(
        'subagent',
        { description: `checkpoint-lane: ${CHECKPOINT_ID}/lane-read` },
        'call-late',
      )
      expect(admitted).toMatchObject({ kind: 'continue' })
      expect(requests).toHaveLength(2)
    } finally {
      await cleanup()
    }
  })

  it('keeps legacy behavior when no managed service and no managed fields exist', async () => {
    const { harness, cleanup } = await create()
    try {
      harness.turnStart()
      await harness.checkpoint(CONTINUE_ARGS)
      const record = await harness.readRecord()
      expect(record.managedCoverage).toBeUndefined()
      expect(record.managedDeferral).toBeUndefined()
      expect(record.managedRemedyLineage).toBeUndefined()
      expect(checkpointRecordDigest(record as never)).toBe(record.digest)
      expect(harness.steers).toHaveLength(0)
    } finally {
      await cleanup()
    }
  })

  it('rejects an unbound or foreign-checkpoint managed lane resolution before any record exists', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      let resolution: Record<string, unknown> = {
        laneKey: 'lane-adhoc',
        fingerprint: 'fp-adhoc',
        mode: 'write',
        root: '/missing-worktree',
        scope: ['src/a.ts'],
      }
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        resolveLaneStart: async () => resolution,
      } as never)
      const unbound = await harness.preExecute(
        'subagent',
        { description: `checkpoint-lane: ${CHECKPOINT_ID}/lane-adhoc` },
        'call-unbound',
      )
      // Without a confirmed checkpoint-bound assignment the resolution grants nothing.
      expect(unbound).toMatchObject({ kind: 'continue' })

      resolution = {
        laneKey: 'lane-adhoc',
        fingerprint: 'fp-adhoc',
        mode: 'write',
        root: '/missing-worktree',
        scope: ['src/a.ts'],
        assignmentId: 'assign-adhoc',
        checkpointId: 'checkpoint-other-12345678',
        confirmed: true,
      }
      const foreign = await harness.preExecute(
        'subagent',
        { description: `checkpoint-lane: ${CHECKPOINT_ID}/lane-adhoc` },
        'call-foreign',
      )
      expect(foreign).toMatchObject({ kind: 'continue' })
    } finally {
      await cleanup()
    }
  })

  it('writes a done record once the managed completion guard returns no refusal', async () => {
    const { harness, cleanup } = await create()
    try {
      harness.turnStart()
      let checked = 0
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        completionRefusal: async () => {
          checked += 1
          return undefined
        },
      } as never)
      const result = await harness.checkpoint({ outcome: 'done', next: 'report' })
      expect(result.text).toContain('Work checkpoint')
      expect(checked).toBe(1)
      const record = await harness.readRecord()
      expect(record.outcome).toBe('done')
      expect(harness.steers).toHaveLength(0)
    } finally {
      await cleanup()
    }
  })

  it('merges verified queue, overflow and other pending identities into the bounded remaining summary', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        prepareCheckpoint: async () => ({
          coverage: {
            ...COVERAGE,
            queuedCount: 2,
            liveOverflowCount: 1,
            remainingCount: 1,
          },
          pending: {
            queuedLaneIds: ['lane-7', 'lane-8'],
            overflowLaneIds: ['lane-9'],
            obligationIds: ['outcome-2', 'lane-7'],
          },
        }),
      } as never)
      const result = await harness.checkpoint({
        ...CONTINUE_ARGS,
        lanes: [{ id: 'edit', owner: 'lead', scope: ['src/a.ts'], state: 'done' }],
      })
      const record = await harness.readRecord()
      expect(record.derivedRemaining).toEqual(['lane-7', 'lane-8', 'lane-9', 'outcome-2'])
      expect(result.text).toContain('1 lanes, 4 remaining (queue 2, overflow 1, other 1)')
    } finally {
      await cleanup()
    }
  })

  it('adds a waiting queue to unfinished inline lanes without double counting', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        prepareCheckpoint: async () => ({
          coverage: { ...COVERAGE, queuedCount: 1, liveOverflowCount: 0, remainingCount: 0 },
          pending: { queuedLaneIds: ['lane-9'], overflowLaneIds: [], obligationIds: [] },
        }),
      } as never)
      const result = await harness.checkpoint(CONTINUE_ARGS)
      const record = await harness.readRecord()
      expect(record.derivedRemaining).toEqual(['edit', 'lane-9'])
      expect(result.text).toContain('1 lanes, 2 remaining (queue 1, overflow 0, other 0)')
    } finally {
      await cleanup()
    }
  })

  it('forwards the previous checkpoint digest to Host preparation for remedy lineage', async () => {
    const { harness, cleanup } = await create({
      config: { checkpoint: { automation: false } },
    })
    try {
      harness.turnStart()
      const requests: Array<Record<string, unknown>> = []
      harness.ctx.provide(MANAGED_EXECUTION_SERVICE, {
        prepareCheckpoint: async (request: Record<string, unknown>) => {
          requests.push(request)
          return { coverage: COVERAGE }
        },
      } as never)
      await harness.checkpoint(CONTINUE_ARGS)
      const first = await harness.readRecord()
      await harness.checkpoint(CONTINUE_ARGS)
      expect(requests).toHaveLength(2)
      const previous = requests[1]?.previousRecord as Record<string, unknown> | undefined
      expect(previous?.callId).toBe(first.callId)
      expect(previous?.managedDigest).toBe(first.digest)
    } finally {
      await cleanup()
    }
  })
})
