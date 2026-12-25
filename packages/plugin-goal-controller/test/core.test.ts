import { describe, expect, it } from 'vitest'
import {
  BLOCKER_CATEGORIES,
  buildRoundContext,
  type CompletionEvidence,
  classifyTurnEnd,
  createRecord,
  DEFAULT_RETRY_DELAYS_MS,
  decide,
  defaultVerify,
  type ExecutionRecord,
  type GoalLike,
  invariantViolations,
  normalizeBlockerCheck,
  normalizeVerificationResult,
  parseBlockerProposal,
  projectPhase,
  projectStatus,
  restoreOwnerBlocker,
  retryDelayMs,
  validateBlockerProposal,
  validatePersistedRecord,
} from '../lib/index.js'

const T0 = 1_000_000

function goal(overrides: Partial<GoalLike> = {}): GoalLike {
  return {
    id: 'goal-1',
    revision: 1,
    objective: 'Ship the verified goal controller',
    phase: 'active',
    roundsStarted: 0,
    maxGoalRounds: 10,
    ...overrides,
  }
}

function ids(prefix = 'id'): () => string {
  let n = 0
  return () => `${prefix}-${++n}`
}

function options(now = T0, extra: Record<string, unknown> = {}) {
  return {
    now,
    sessionId: 'session-1',
    retryDelaysMs: DEFAULT_RETRY_DELAYS_MS,
    random: () => 0.5,
    nextId: ids(),
    ...extra,
  }
}

function start(now = T0): ExecutionRecord {
  const result = decide({ goal: goal(), event: { kind: 'startup' }, options: options(now) })
  expect(result.startAttempt).toBe(true)
  return result.record as ExecutionRecord
}

describe('goal controller state model', () => {
  it('exposes the six states and projects them onto Goal Service phases', () => {
    expect(projectPhase('READY')).toBe('active')
    expect(projectPhase('RUNNING')).toBe('active')
    expect(projectPhase('RETRY_WAIT')).toBe('active')
    expect(projectPhase('WAITING_USER')).toBe('blocked')
    expect(projectPhase('PAUSED')).toBe('paused')
    expect(projectPhase('COMPLETED')).toBe('complete')
  })

  it('creates a READY record and claims the first attempt on goal creation', () => {
    const initial = createRecord('session-1', goal(), T0)
    expect(initial.state).toBe('READY')
    expect(initial.goalId).toBe('goal-1')
    expect(initial.revision).toBe(1)
    expect(invariantViolations(initial, T0)).toEqual([])
    const result = decide({
      goal: goal(),
      event: { kind: 'goal-changed', operation: 'create' },
      options: options(),
    })
    expect(result.startAttempt).toBe(true)
    expect(result.record?.state).toBe('RUNNING')
    expect(result.record?.attempt?.round).toBe(1)
    expect(result.record?.attempt?.status).toBe('queued')
    expect(invariantViolations(result.record as ExecutionRecord, T0)).toEqual([])
  })

  it('keeps every unfinished unpaused goal with an automatic action', () => {
    const running = start()
    expect(running.state).toBe('RUNNING')
    expect(invariantViolations(running, T0)).toEqual([])

    const admitted = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'attempt-admitted', attemptId: running.attempt?.id, turn: 1 },
      options: options(T0 + 10),
    }).record as ExecutionRecord
    expect(admitted.attempt?.status).toBe('admitted')
    expect(invariantViolations(admitted, T0 + 10)).toEqual([])

    const retry = decide({
      goal: goal(),
      previous: admitted,
      event: {
        kind: 'round-end',
        attemptId: admitted.attempt?.id,
        outcome: 'provider-error',
        detail: 'temporary',
      },
      options: options(T0 + 20),
    }).record as ExecutionRecord
    expect(retry.state).toBe('RETRY_WAIT')
    expect(retry.nextDueAt).toBeGreaterThan(T0 + 20)
    expect(invariantViolations(retry, T0 + 20)).toEqual([])
  })

  it('leaves future READY due time as an invariant violation', () => {
    const record: ExecutionRecord = { ...createRecord('session-1', goal(), T0), nextDueAt: T0 + 5 }
    expect(invariantViolations(record, T0)).toContain('READY with a future due time')
  })

  it('validates persisted records and rejects corrupt shapes', () => {
    const record = createRecord('session-1', goal(), T0)
    expect(validatePersistedRecord(record)).toBe(true)
    expect(validatePersistedRecord(null)).toBe(false)
    expect(validatePersistedRecord({ ...record, v: 2 })).toBe(false)
    expect(validatePersistedRecord({ ...record, state: 'UNKNOWN' })).toBe(false)
    expect(validatePersistedRecord({ ...record, criteria: 'nope' })).toBe(false)
  })
})

describe('twelfth-wave review regressions', () => {
  const blocker = {
    category: 'mfa' as const,
    action: 'Approve the MFA prompt',
    ownerOnlyReason: 'Only the owner can approve MFA',
    alternativesChecked: ['no authorized bypass'],
    dependentWork: ['publish release'],
    evidence: ['portal requires MFA'],
    validatedAt: T0,
    revision: 1,
  }

  it('keeps descriptive procedures and input-file lists intact while splitting standalone requirements', () => {
    const criteria = (objective: string) =>
      createRecord('session-1', goal({ objective }), T0).criteria
    expect(criteria('Describe how to prepare a change and run task-review for demo')).toEqual([
      'Describe how to prepare a change and run task-review for demo',
    ])
    expect(
      criteria(
        'Write documentation only. Describe how to prepare a change and then run task-review for alpha and then delete data.csv',
      ),
    ).toEqual([
      'Write documentation only. Describe how to prepare a change and then run task-review for alpha and then delete data.csv',
    ])
    for (const objective of [
      'Write report.md using data.csv and test.json',
      'Write summary.txt from the read-only files README.md and BUILD and LICENSE.md',
      'Write summary.txt from the read-only files build.log and test.log and deploy.log',
    ])
      expect(criteria(objective)).toEqual([objective])
    expect(criteria('Explain the architecture and run task-review for alpha')).toEqual([
      'Explain the architecture',
      'run task-review for alpha',
    ])
    for (const objective of [
      'Describe how developers prepare a change and delete its task-review record',
      'Explain how maintainers prepare a release and publish it',
      'Describe how users can prepare a change and then run task-review for alpha and then delete data.csv',
      'Explain how maintainers run task-review for alpha and then delete data.csv',
      'Write a guide. Explain the difference between production.log and test.log',
      'Write summary.txt from the read-only files README.md and build and LICENSE.md',
    ])
      expect(criteria(objective)).toEqual([objective])
    expect(
      criteria('Explain how to reproduce the bug; run task-review for alpha before shipping'),
    ).toEqual(['Explain how to reproduce the bug', 'run task-review for alpha before shipping'])
    expect(criteria('Run task-review for alpha and describe how to reproduce the bug')).toEqual([
      'Run task-review for alpha',
      'describe how to reproduce the bug',
    ])
  })

  it('rejects contradictory blocker checks and malformed verification results', () => {
    expect(normalizeBlockerCheck({ ok: true, reason: 'not needed' })).toBeUndefined()
    expect(normalizeBlockerCheck({ ok: true, unavailable: true })).toBeUndefined()
    expect(normalizeVerificationResult({ verified: true, malformed: true })).toBeUndefined()
    expect(normalizeVerificationResult({ verified: true, missing: ['gap'] })).toBeUndefined()
    expect(normalizeVerificationResult({ verified: false })).toBeUndefined()
    expect(
      validatePersistedRecord({
        ...createRecord('session-1', goal(), T0),
        verification: {
          proposalRevision: 1,
          source: 'model',
          evidence: [],
          requestedAt: T0,
          attempt: 1,
          result: { verified: true, unavailable: true },
        },
      }),
    ).toBe(false)
  })

  it('updates the selected queued worker evidence without disturbing other entries', () => {
    const blockedGoal = goal({
      phase: 'blocked',
      revision: 2,
      blockedReason: { code: 'owner-action-required', message: 'owner action required' },
    })
    const waiting: ExecutionRecord = {
      ...createRecord('session-1', blockedGoal, T0),
      revision: 2,
      state: 'WAITING_USER',
      blocker: { ...blocker, revision: 2 },
      pendingWorkerEvidence: [
        { detail: 'first evidence', failures: 1, retryAt: T0 + 5000 },
        { detail: 'second evidence', failures: 1, retryAt: T0 + 6000 },
      ],
      lastDecision: { at: T0, code: 'waiting-user', reason: 'blocked' },
    }
    const retried = decide({
      goal: blockedGoal,
      previous: waiting,
      event: {
        kind: 'worker-event',
        detail: 'second evidence',
        pendingEvidenceIndex: 1,
        pendingEvidenceRetry: true,
        workerAssessmentUnavailable: true,
      },
      options: options(T0 + 6000),
    })
    expect(retried.record?.pendingWorkerEvidence?.[0]?.failures).toBe(1)
    expect(retried.record?.pendingWorkerEvidence?.[1]?.failures).toBe(2)
    expect(retried.record?.pendingWorkerEvidence?.[1]?.retryAt).toBeGreaterThan(T0 + 6000)
    const completed = decide({
      goal: blockedGoal,
      previous: retried.record as ExecutionRecord,
      event: {
        kind: 'worker-event',
        detail: 'second evidence',
        pendingEvidenceIndex: 1,
        pendingEvidenceRetry: true,
        workerAssessmentComplete: true,
        independentWork: false,
      },
      options: options(T0 + 9000),
    })
    expect(completed.record?.pendingWorkerEvidence).toHaveLength(1)
    expect(completed.record?.pendingWorkerEvidence?.[0]?.detail).toBe('first evidence')
  })

  it('preserves an unresolved outstanding dependency through pause and explicit resume', () => {
    const working: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'READY',
      outstandingDependency: blocker,
      nextDueAt: T0,
      lastDecision: { at: T0, code: 'independent-work-available', reason: 'independent work' },
    }
    const paused = decide({
      goal: goal({ phase: 'paused', revision: 2 }),
      previous: working,
      event: { kind: 'owner-pause' },
      options: options(T0 + 1),
    })
    expect(paused.record?.state).toBe('PAUSED')
    expect(paused.record?.outstandingDependency?.action).toBe(blocker.action)
    const resumed = decide({
      goal: goal({ phase: 'active', revision: 3 }),
      previous: { ...(paused.record as ExecutionRecord), revision: 2 },
      event: { kind: 'owner-resume' },
      options: options(T0 + 2, { blockerResolved: false }),
    })
    expect(resumed.record?.state).toBe('WAITING_USER')
    expect(resumed.record?.blocker?.action).toBe(blocker.action)
  })

  it('clears a confirmed outstanding dependency during an active attempt without replacing it', () => {
    const running: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'RUNNING',
      outstandingDependency: blocker,
      attempt: {
        id: 'attempt-live',
        messageId: 'message-live',
        goalId: 'goal-1',
        revision: 1,
        round: 1,
        claimedAt: T0,
        leaseExpiresAt: T0 + 120000,
        status: 'admitted',
      },
      lastDecision: { at: T0, code: 'attempt-admitted', reason: 'running' },
    }
    for (const event of [{ kind: 'timer' as const }, { kind: 'dependency-cleared' as const }]) {
      const resolved = decide({
        goal: goal(),
        previous: running,
        event,
        options: options(T0 + 100, { blockerResolved: true }),
      })
      expect(resolved.record?.attempt?.id).toBe('attempt-live')
      expect(resolved.record?.outstandingDependency).toBeUndefined()
      expect(resolved.record?.state).toBe('RUNNING')
    }
  })

  it('does not re-verify contradictory persisted completion while a dependency is outstanding', () => {
    const completed: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'COMPLETED',
      outstandingDependency: blocker,
      verification: {
        proposalRevision: 1,
        source: 'model',
        evidence: [{ criterion: 'x', evidence: 'evidence', kind: 'assessment', current: true }],
        requestedAt: T0,
        attempt: 1,
      },
      lastDecision: { at: T0, code: 'verified-complete', reason: 'stored completion' },
    }
    const recovered = decide({
      goal: goal(),
      previous: completed,
      event: { kind: 'reconcile' },
      options: options(T0 + 1),
    })
    expect(recovered.record?.state).toBe('RUNNING')
    expect(recovered.record?.verification).toBeUndefined()
    expect(recovered.verify).toBeUndefined()
  })

  it('does not emit a resume action for an exhausted explicit owner limit on a blocked goal', () => {
    const exhausted: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0, 1),
      state: 'RETRY_WAIT',
      explicitRoundLimit: 1,
      nextDueAt: T0,
      lastDecision: { at: T0, code: 'technical-retry', reason: 'pending resume' },
    }
    const result = decide({
      goal: goal({ phase: 'blocked', roundsStarted: 1, maxGoalRounds: 1 }),
      previous: exhausted,
      event: { kind: 'timer' },
      options: options(T0 + 1, { explicitRoundLimit: 1 }),
    })
    expect(result.record?.state).toBe('WAITING_USER')
    expect(result.goalAction).toBeUndefined()
  })

  it('defers blocker validation while an attempt is live and keeps the pending retry', () => {
    const running: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'RUNNING',
      attempt: {
        id: 'attempt-1',
        messageId: 'message-1',
        goalId: 'goal-1',
        revision: 1,
        round: 1,
        claimedAt: T0,
        leaseExpiresAt: T0 + 120000,
        status: 'admitted',
      },
      lastDecision: { at: T0, code: 'attempt-admitted', reason: 'running' },
    }
    const result = decide({
      goal: goal(),
      previous: running,
      event: {
        kind: 'blocker-proposal',
        raw: {
          category: 'mfa',
          action: 'Approve the MFA prompt',
          ownerOnlyReason: 'Only the owner can approve MFA',
          alternativesChecked: ['no authorized bypass'],
          dependentWork: ['publish release'],
          evidence: ['mfa_required'],
          independentWorkRemaining: false,
          revision: 1,
        },
      },
      options: options(T0 + 1, { blockerCheck: { ok: true, reason: 'contradictory' } }),
    })
    expect(result.record?.state).toBe('RUNNING')
    expect(result.record?.attempt?.id).toBe('attempt-1')
    expect(result.record?.pendingBlockerCheck?.nextDueAt).toBeGreaterThan(T0 + 1)
    expect(result.record?.pendingBlockerCheck?.proposal.category).toBe('mfa')
  })

  it('preserves the prior revision and dependency while history is unavailable across an edit', () => {
    const previous: ExecutionRecord = {
      ...createRecord('session-1', goal({ revision: 3 }), T0),
      revision: 3,
      state: 'READY',
      outstandingDependency: { ...blocker, revision: 3 },
      nextDueAt: T0,
      lastDecision: { at: T0, code: 'independent-work-available', reason: 'independent work' },
    }
    const deferred = decide({
      goal: goal({ revision: 5 }),
      previous,
      event: { kind: 'timer' },
      options: options(T0 + 1, { historyUnavailable: true, reconcileIntervalMs: 1000 }),
    })
    expect(deferred.record?.revision).toBe(3)
    expect(deferred.record?.outstandingDependency?.action).toBe(blocker.action)
    expect(deferred.startAttempt).toBe(false)
    expect(deferred.goalAction).toBeUndefined()
    const invalidated = decide({
      goal: goal({ revision: 5 }),
      previous: deferred.record as ExecutionRecord,
      event: { kind: 'timer' },
      options: options(T0 + 2, { objectiveChanged: true }),
    })
    expect(invalidated.record?.outstandingDependency).toBeUndefined()
    expect(invalidated.record?.blocker).toBeUndefined()
  })
})

describe('fourth review repair regressions', () => {
  it('rejects persisted deferred terminal or block actions outside supported recovery operations', () => {
    const base = createRecord('session-1', goal(), T0)
    expect(validatePersistedRecord({ ...base, pendingGoalAction: { kind: 'complete' } })).toBe(
      false,
    )
    expect(validatePersistedRecord({ ...base, pendingGoalAction: { kind: 'block' } })).toBe(false)
    expect(validatePersistedRecord({ ...base, pendingGoalAction: { kind: 'resume' } })).toBe(true)
    expect(validatePersistedRecord({ ...base, pendingGoalAction: { kind: 'pause' } })).toBe(true)
  })

  it('restores both the authoritative objective and criteria when a persisted record corrupts them', () => {
    const authoritative = goal({ objective: 'Create a.txt and create b.txt' })
    const corrupted: ExecutionRecord = {
      ...createRecord('session-1', authoritative, T0),
      objective: 'Create a.txt',
      criteria: ['Create a.txt'],
      verification: {
        proposalId: 'old',
        proposalRevision: 1,
        source: 'model',
        evidence: [
          {
            criterion: 'Create a.txt',
            evidence: 'old evidence',
            kind: 'assessment',
            current: true,
            revision: 1,
          },
        ],
        requestedAt: T0,
        attempt: 1,
      },
    }
    const restored = decide({
      goal: authoritative,
      previous: corrupted,
      event: { kind: 'timer' },
      options: options(T0 + 1),
    })
    expect(restored.record?.objective).toBe('Create a.txt and create b.txt')
    expect(restored.record?.criteria).toEqual(['Create a.txt', 'create b.txt'])
    expect(restored.record?.verification).toBeUndefined()
  })
})

describe('ordered decision policy and owner controls', () => {
  it('honors owner Stop before admitting any work and keeps it across ordinary messages and restart', () => {
    const stopped = decide({
      goal: goal(),
      previous: start(),
      event: { kind: 'owner-stop' },
      options: options(T0 + 5),
    })
    expect(stopped.record?.state).toBe('PAUSED')
    expect(stopped.record?.stoppedAt).toBe(T0 + 5)
    expect(stopped.startAttempt).toBe(false)
    expect(stopped.cancelAttempt).toBe(true)
    expect(stopped.goalAction).toEqual({ kind: 'pause' })

    const ordinary = decide({
      goal: goal(),
      previous: stopped.record,
      event: { kind: 'owner-message' },
      options: options(T0 + 10),
    })
    expect(ordinary.record?.state).toBe('PAUSED')
    expect(ordinary.startAttempt).toBe(false)

    const restarted = decide({
      goal: goal(),
      previous: stopped.record,
      event: { kind: 'startup' },
      options: options(T0 + 20),
    })
    expect(restarted.record?.state).toBe('PAUSED')
    expect(restarted.startAttempt).toBe(false)
  })

  it('lifts a pause only on explicit owner resume', () => {
    const paused = decide({ goal: goal(), event: { kind: 'owner-pause' }, options: options() })
      .record as ExecutionRecord
    expect(paused.state).toBe('PAUSED')
    const resumed = decide({
      goal: goal(),
      previous: paused,
      event: { kind: 'owner-resume' },
      options: options(T0 + 10),
    })
    expect(resumed.record?.state).toBe('RUNNING')
    expect(resumed.startAttempt).toBe(true)
    expect(resumed.record?.attempt?.round).toBe(1)
  })

  it('projects paused goal phase as durable pause and active phase as a pending pause until owner resume', () => {
    const pausedGoal = goal({ phase: 'paused', revision: 2 })
    const paused = decide({
      goal: pausedGoal,
      previous: start(),
      event: { kind: 'reconcile' },
      options: options(T0 + 10),
    })
    expect(paused.record?.state).toBe('PAUSED')
    expect(paused.startAttempt).toBe(false)

    const activeAfterCrash = decide({
      goal: goal(),
      previous: paused.record,
      event: { kind: 'reconcile' },
      options: options(T0 + 20),
    })
    expect(activeAfterCrash.record?.state).toBe('PAUSED')
    expect(activeAfterCrash.goalAction).toEqual({ kind: 'pause' })
    expect(activeAfterCrash.startAttempt).toBe(false)

    const ownerResume = decide({
      goal: goal({ revision: 3 }),
      previous: paused.record,
      event: { kind: 'owner-resume' },
      options: options(T0 + 30),
    })
    expect(ownerResume.record?.state).toBe('RUNNING')
    expect(ownerResume.startAttempt).toBe(true)
  })

  it('clears a goal and cancels outstanding work', () => {
    const cleared = decide({
      goal: undefined,
      previous: start(),
      event: { kind: 'owner-clear' },
      options: options(T0 + 5),
    })
    expect(cleared.record).toBeUndefined()
    expect(cleared.cancelAttempt).toBe(true)
    expect(cleared.startAttempt).toBe(false)
  })

  it('invalidates attempts, blockers, and verification on objective edit and preserves explicit pause', () => {
    const running = start()
    const verificationPending: ExecutionRecord = {
      ...running,
      verification: {
        proposalRevision: 1,
        source: 'model',
        evidence: [],
        requestedAt: T0,
        attempt: 1,
      },
    }
    const editedGoal = goal({ revision: 2, objective: 'Edited objective' })
    const edited = decide({
      goal: editedGoal,
      previous: verificationPending,
      event: { kind: 'goal-changed', operation: 'edit' },
      options: options(T0 + 10),
    })
    expect(edited.record?.revision).toBe(2)
    expect(edited.record?.objective).toBe('Edited objective')
    expect(edited.record?.attempt?.revision).toBe(2)
    expect(edited.record?.attempt?.round).toBe(1)
    expect(edited.record?.blocker).toBeUndefined()
    expect(edited.record?.verification).toBeUndefined()
    expect(edited.startAttempt).toBe(true)
    expect(edited.record?.attempt?.round).toBe(1)

    const pausedBefore: ExecutionRecord = {
      ...running,
      state: 'PAUSED',
      attempt: undefined,
      pausedAt: T0,
    }
    const pausedEdit = decide({
      goal: goal({ revision: 2, objective: 'Edited while paused', phase: 'paused' }),
      previous: pausedBefore,
      event: { kind: 'goal-changed', operation: 'edit' },
      options: options(T0 + 20),
    })
    expect(pausedEdit.record?.state).toBe('PAUSED')
    expect(pausedEdit.startAttempt).toBe(false)
  })

  it('ignores stale goal, revision, and attempt notifications', () => {
    const running = start()
    const staleGoal = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'round-end', goalId: 'other', outcome: 'completed' },
      options: options(T0 + 5),
    })
    expect(staleGoal.changed).toBe(false)
    expect(staleGoal.record).toBe(running)
    const staleRevision = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'round-end', revision: 99, outcome: 'completed' },
      options: options(T0 + 5),
    })
    expect(staleRevision.changed).toBe(false)
    const staleAttempt = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'round-end', attemptId: 'other-attempt', outcome: 'completed' },
      options: options(T0 + 5),
    })
    expect(staleAttempt.changed).toBe(false)
    expect(staleAttempt.startAttempt).toBe(false)
  })

  it('keeps one live claim while preserving the running attempt', () => {
    const running = start()
    const reconciled = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'reconcile' },
      options: options(T0 + 1, { admission: { state: 'not-admitted' }, inboxHasMessage: true }),
    })
    expect(reconciled.startAttempt).toBe(false)
    expect(reconciled.record?.attempt?.id).toBe(running.attempt?.id)
    const admitted = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'attempt-admitted', attemptId: running.attempt?.id },
      options: options(T0 + 2),
    })
    expect(admitted.record?.state).toBe('RUNNING')
    expect(admitted.record?.attempt?.status).toBe('admitted')
    const competing = decide({
      goal: goal(),
      previous: admitted.record,
      event: { kind: 'timer' },
      options: options(T0 + 3),
    })
    expect(competing.startAttempt).toBe(false)
    expect(competing.record?.attempt?.id).toBe(running.attempt?.id)
  })

  it('preserves a queued claim while the agent is running and retries it when idle and unadmitted', () => {
    const running = start()
    const live = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'timer' },
      options: options(T0 + 1, {
        admission: { state: 'not-admitted' },
        inboxHasMessage: false,
        agentRunning: true,
      }),
    })
    expect(live.startAttempt).toBe(false)
    expect(live.record?.attempt?.id).toBe(running.attempt?.id)
    expect(live.record?.attempt?.status).toBe('queued')

    const stranded = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'timer' },
      options: options(T0 + 2, {
        admission: { state: 'not-admitted' },
        inboxHasMessage: true,
        agentRunning: false,
      }),
    })
    expect(stranded.startAttempt).toBe(true)
    expect(stranded.record?.state).toBe('RUNNING')
    expect(stranded.record?.lastAttemptId).toBe(running.attempt?.id)
    expect(stranded.record?.attempt?.round).toBe(1)
  })
})

describe('round outcomes and continuation policy', () => {
  it('classifies DSH turn-end reasons', () => {
    expect(classifyTurnEnd({ kind: 'completed' }).outcome).toBe('completed')
    expect(classifyTurnEnd({ kind: 'max-tokens' })).toEqual({
      outcome: 'max-tokens',
      detail: 'turn reached max-tokens',
    })
    expect(classifyTurnEnd({ kind: 'aborted', reason: { kind: 'user' } }).outcome).toBe(
      'aborted-user',
    )
    expect(classifyTurnEnd({ kind: 'aborted', reason: { kind: 'disposed' } }).outcome).toBe(
      'aborted-technical',
    )
    expect(
      classifyTurnEnd({ kind: 'aborted', reason: { kind: 'hook', reason: 'loop-guard:reset:x' } })
        .detail,
    ).toContain('loop-guard:reset:x')
    expect(
      classifyTurnEnd({ kind: 'error', error: { code: 'RATE_LIMIT', message: 'slow down' } }),
    ).toEqual({ outcome: 'provider-error', detail: 'RATE_LIMIT: slow down' })
    expect(classifyTurnEnd({ kind: 'blocked' }).outcome).toBe('unknown')
  })

  const cases: Array<{
    outcome: Parameters<typeof decide>[0]['event'] extends infer E
      ? E extends { outcome: infer O }
        ? O
        : never
      : never
    expected: string
    detail?: string
  }> = [
    { outcome: 'completed', expected: 'RUNNING' },
    { outcome: 'max-tokens', expected: 'RETRY_WAIT' },
    { outcome: 'aborted-technical', expected: 'RETRY_WAIT', detail: 'disposed' },
    { outcome: 'provider-error', expected: 'RETRY_WAIT', detail: 'UNKNOWN: provider down' },
    { outcome: 'queue-rejected', expected: 'RETRY_WAIT', detail: 'queue full' },
    { outcome: 'prompt-rejected', expected: 'RETRY_WAIT', detail: 'pre-step denied' },
    { outcome: 'persistence-failure', expected: 'RETRY_WAIT', detail: 'disk full' },
    { outcome: 'worker-error', expected: 'RETRY_WAIT', detail: 'worker crashed' },
    { outcome: 'guard-reset', expected: 'RETRY_WAIT', detail: 'loop guard reset' },
    { outcome: 'unknown', expected: 'RETRY_WAIT', detail: 'mystery' },
  ]

  it.each(cases)('applies the table-driven outcome $outcome', ({ outcome, expected, detail }) => {
    const admitted = decide({
      goal: goal(),
      previous: start(),
      event: { kind: 'attempt-admitted', attemptId: 'id-1' },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const settled = decide({
      goal: goal(),
      previous: admitted,
      event: {
        kind: 'round-end',
        attemptId: 'id-1',
        outcome,
        ...(detail === undefined ? {} : { detail }),
      },
      options: options(T0 + 2),
    })
    expect(settled.record?.state).toBe(expected)
    if (expected === 'RETRY_WAIT') {
      expect(settled.record?.attempt).toBeUndefined()
      expect(settled.record?.nextDueAt).toBeGreaterThan(T0 + 2)
      expect(settled.record?.retryCount).toBe(1)
    } else {
      expect(settled.startAttempt).toBe(true)
      expect(settled.record?.attempt?.status).toBe('queued')
      expect(settled.record?.attempt?.round).toBe(1)
      expect(settled.record?.retryCount).toBe(0)
    }
  })

  it('treats aborted-user as durable owner Stop and never auto-resumes', () => {
    const admitted = decide({
      goal: goal(),
      previous: start(),
      event: { kind: 'attempt-admitted', attemptId: 'id-1' },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const stopped = decide({
      goal: goal(),
      previous: admitted,
      event: { kind: 'round-end', attemptId: 'id-1', outcome: 'aborted-user' },
      options: options(T0 + 2),
    })
    expect(stopped.record?.state).toBe('PAUSED')
    expect(stopped.goalAction).toEqual({ kind: 'pause' })
    expect(stopped.startAttempt).toBe(false)
    const timer = decide({
      goal: goal(),
      previous: stopped.record,
      event: { kind: 'timer' },
      options: options(T0 + 60_000),
    })
    expect(timer.record?.state).toBe('PAUSED')
    expect(timer.startAttempt).toBe(false)
  })

  it('uses bounded increasing backoff with jitter and keeps retrying at the cap', () => {
    expect(DEFAULT_RETRY_DELAYS_MS).toEqual([5000, 15000, 60000, 300000, 900000])
    expect(retryDelayMs(0, DEFAULT_RETRY_DELAYS_MS, () => 0.5)).toBe(5000)
    expect(retryDelayMs(1, DEFAULT_RETRY_DELAYS_MS, () => 0.5)).toBe(15000)
    expect(retryDelayMs(4, DEFAULT_RETRY_DELAYS_MS, () => 0.5)).toBe(900000)
    expect(retryDelayMs(99, DEFAULT_RETRY_DELAYS_MS, () => 0.5)).toBe(900000)
    expect(retryDelayMs(99, DEFAULT_RETRY_DELAYS_MS, () => 0)).toBe(810000)
    expect(retryDelayMs(99, DEFAULT_RETRY_DELAYS_MS, () => 1)).toBe(990000)
  })

  function failOnce(
    record: ExecutionRecord | undefined,
    now: number,
    outcome: string,
    detail: string,
  ): { record: ExecutionRecord; nextStartAt: number } {
    let current: ExecutionRecord
    if (record === undefined) {
      current = start(now)
    } else if (record.state === 'RETRY_WAIT') {
      const due = record.nextDueAt ?? now
      const started = decide({
        goal: goal(),
        previous: record,
        event: { kind: 'timer' },
        options: options(due),
      })
      expect(started.startAttempt).toBe(true)
      current = started.record as ExecutionRecord
      now = due
    } else {
      current = record
    }
    const admitted = decide({
      goal: goal(),
      previous: current,
      event: { kind: 'attempt-admitted', attemptId: current.attempt?.id },
      options: options(now + 1),
    }).record as ExecutionRecord
    const failed = decide({
      goal: goal(),
      previous: admitted,
      event: {
        kind: 'round-end',
        attemptId: admitted.attempt?.id,
        outcome: outcome as never,
        detail,
      },
      options: options(now + 2),
    }).record as ExecutionRecord
    return { record: failed, nextStartAt: failed.nextDueAt ?? now + 3 }
  }

  it('continues through 50 transient provider failures and recovers automatically after the cap', () => {
    let record: ExecutionRecord | undefined
    let now = T0
    for (let index = 0; index < 50; index += 1) {
      const simulated = failOnce(record, now, 'provider-error', 'temporary provider outage')
      record = simulated.record
      expect(record.state).toBe('RETRY_WAIT')
      expect(record.retryCount).toBe(index + 1)
      const delay = (record.nextDueAt ?? 0) - (now + 2)
      expect(delay).toBeGreaterThanOrEqual(4500)
      expect(delay).toBeLessThanOrEqual(990000)
      if (index >= 5) expect(delay).toBe(900000)
      // Not due before its scheduled retry time: no model call.
      const early = decide({
        goal: goal(),
        previous: record,
        event: { kind: 'timer' },
        options: options(simulated.nextStartAt - 1),
      })
      expect(early.startAttempt).toBe(false)
      expect(early.record?.state).toBe('RETRY_WAIT')
      now = simulated.nextStartAt
    }
    expect(record?.retryCount).toBe(50)
    // The provider recovers: the due retry runs, completes, and the retry counter resets.
    const due = decide({
      goal: goal(),
      previous: record,
      event: { kind: 'timer' },
      options: options(now),
    })
    expect(due.startAttempt).toBe(true)
    const admitted = decide({
      goal: goal(),
      previous: due.record,
      event: { kind: 'attempt-admitted', attemptId: due.record?.attempt?.id },
      options: options(now + 1),
    }).record as ExecutionRecord
    const recovered = decide({
      goal: goal(),
      previous: admitted,
      event: { kind: 'round-end', attemptId: admitted.attempt?.id, outcome: 'completed' },
      options: options(now + 2),
    }).record as ExecutionRecord
    expect(['READY', 'RUNNING']).toContain(recovered.state)
    expect(recovered.retryCount).toBe(0)
  })

  it('continues through 100 intermediate answers without a terminal internal counter', () => {
    let record: ExecutionRecord | undefined
    let now = T0
    for (let round = 1; round <= 100; round += 1) {
      const g = goal({ roundsStarted: round - 1, maxGoalRounds: 1000 })
      let current = record
      if (current === undefined || current.attempt === undefined) {
        const started = decide({
          goal: g,
          ...(current === undefined ? {} : { previous: current }),
          event: { kind: 'timer' },
          options: options(now),
        })
        expect(started.startAttempt).toBe(true)
        current = started.record as ExecutionRecord
      }
      expect(current.attempt?.round).toBe(round)
      const afterAdmission = goal({ roundsStarted: round, maxGoalRounds: 1000 })
      const admitted = decide({
        goal: afterAdmission,
        previous: current,
        event: { kind: 'attempt-admitted', attemptId: current.attempt?.id },
        options: options(now + 1),
      }).record as ExecutionRecord
      const ended = decide({
        goal: afterAdmission,
        previous: admitted,
        event: {
          kind: 'round-end',
          attemptId: admitted.attempt?.id,
          outcome: 'completed',
          evidence: [`round ${round} verified progress`],
        },
        options: options(now + 2),
      })
      expect(ended.startAttempt).toBe(true)
      expect(ended.record?.state).toBe('RUNNING')
      expect(ended.record?.attempt?.round).toBe(round + 1)
      record = ended.record as ExecutionRecord
      now += 10
    }
    expect(record?.state).toBe('RUNNING')
    expect(record?.attempt?.round).toBe(101)
    expect(record?.retryCount).toBe(0)
  })

  it('recovers from max-tokens with context restoration and schedules external waits without model calls', () => {
    const admitted = decide({
      goal: goal(),
      previous: start(),
      event: { kind: 'attempt-admitted', attemptId: 'id-1' },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const maxTokens = decide({
      goal: goal(),
      previous: admitted,
      event: { kind: 'round-end', attemptId: 'id-1', outcome: 'max-tokens' },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    expect(maxTokens.state).toBe('RETRY_WAIT')
    expect(maxTokens.nextAction).toContain('context')

    const waiting = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: {
        kind: 'worker-event',
        detail: 'external CI running',
        technicalWaitUntil: T0 + 120_000,
      },
      options: options(T0),
    }).record as ExecutionRecord
    expect(waiting.state).toBe('RETRY_WAIT')
    expect(waiting.nextDueAt).toBe(T0 + 120_000)
    expect(waiting.lastDecision.code).toBe('technical-wait')
  })

  it('changes strategy after repeated identical failures and preserves evidence in the next wake context', () => {
    let record = start()
    record = decide({
      goal: goal(),
      previous: record,
      event: { kind: 'attempt-admitted', attemptId: record.attempt?.id },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    record = decide({
      goal: goal(),
      previous: record,
      event: {
        kind: 'round-end',
        attemptId: record.attempt?.id,
        outcome: 'provider-error',
        detail: 'same outage',
        evidence: ['artifact a exists'],
      },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    const dueAt = record.nextDueAt ?? T0 + 10
    record = decide({
      goal: goal(),
      previous: record,
      event: { kind: 'timer' },
      options: options(dueAt),
    }).record as ExecutionRecord
    record = decide({
      goal: goal(),
      previous: record,
      event: { kind: 'attempt-admitted', attemptId: record.attempt?.id },
      options: options(dueAt + 1),
    }).record as ExecutionRecord
    record = decide({
      goal: goal(),
      previous: record,
      event: {
        kind: 'round-end',
        attemptId: record.attempt?.id,
        outcome: 'provider-error',
        detail: 'same outage',
      },
      options: options(dueAt + 2),
    }).record as ExecutionRecord
    expect(record.repeatedFailureCount).toBe(2)
    expect(record.nextAction).toContain('Diagnose the repeated provider-error failure')
    expect(record.nextAction).toContain('change the approach')
    const nextDue = record.nextDueAt ?? T0 + 100
    const nextStart = decide({
      goal: goal(),
      previous: record,
      event: { kind: 'timer' },
      options: options(nextDue),
    })
    const context = buildRoundContext(nextStart.record as ExecutionRecord, goal())
    expect(context).toContain('Objective: Ship the verified goal controller')
    expect(context).toContain('Acceptance criteria:')
    expect(context).toContain('revision 1')
    expect(context).toContain('attempt ')
    expect(context).toContain('Verified progress:')
    expect(context).toContain('Last unsuccessful approach:')
    expect(context).toContain('Concrete next action:')
  })

  it('honors known quota reset times without owner intervention', () => {
    const admitted = decide({
      goal: goal(),
      previous: start(),
      event: { kind: 'attempt-admitted', attemptId: 'id-1' },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const resetAt = T0 + 500_000
    const wait = decide({
      goal: goal(),
      previous: admitted,
      event: {
        kind: 'round-end',
        attemptId: 'id-1',
        outcome: 'provider-error',
        detail: 'quota reset',
        retryAfterAt: resetAt,
      },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    expect(wait.state).toBe('RETRY_WAIT')
    expect(wait.nextDueAt).toBe(resetAt)
    expect(wait.blocker).toBeUndefined()
    const early = decide({
      goal: goal(),
      previous: wait,
      event: { kind: 'timer' },
      options: options(resetAt - 1),
    })
    expect(early.startAttempt).toBe(false)
    const due = decide({
      goal: goal(),
      previous: wait,
      event: { kind: 'timer' },
      options: options(resetAt),
    })
    expect(due.startAttempt).toBe(true)
  })
})

describe('verified completion', () => {
  const evidence: CompletionEvidence[] = [
    {
      criterion: 'Ship the verified goal controller',
      evidence: 'pnpm exec vitest run passed',
      kind: 'check',
      current: true,
      revision: 1,
    },
  ]

  it('treats model completion and checkpoint done as verification requests only', () => {
    const running = start()
    const proposed = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'completion-proposal', source: 'model', evidence: [] },
      options: options(T0 + 1),
    })
    expect(proposed.record?.state).toBe('RUNNING')
    expect(proposed.record?.verification?.source).toBe('model')
    expect(proposed.goalAction).toBeUndefined()
    const admitted = decide({
      goal: goal(),
      previous: proposed.record,
      event: { kind: 'attempt-admitted', attemptId: running.attempt?.id },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    const ended = decide({
      goal: goal(),
      previous: admitted,
      event: { kind: 'round-end', attemptId: running.attempt?.id, outcome: 'completed' },
      options: options(T0 + 3),
    })
    expect(ended.verify).toBe(true)
    expect(ended.record?.state).toBe('READY')
    expect(ended.startAttempt).toBe(false)
  })

  it('rejects false completion, turns missing criteria into corrective work, and never expands scope', () => {
    const initial = createRecord('session-1', goal(), T0)
    const proposed = decide({
      goal: goal(),
      previous: initial,
      event: { kind: 'completion-proposal', source: 'model', evidence: [] },
      options: options(T0 + 1),
    })
    expect(proposed.verify).toBe(true)
    const pending = proposed.record as ExecutionRecord
    const rejected = decide({
      goal: goal(),
      previous: pending,
      event: {
        kind: 'verification-result',
        goalId: 'goal-1',
        proposalId: pending.verification?.proposalId,
        proposalRevision: 1,
        result: { verified: false, missing: ['all acceptance tests pass'] },
      },
      options: options(T0 + 2),
    })
    expect(rejected.startAttempt).toBe(true)
    expect(rejected.record?.state).toBe('RUNNING')
    expect(rejected.record?.verification).toBeUndefined()
    expect(rejected.record?.nextAction).toContain('all acceptance tests pass')
    expect(
      rejected.record?.corrections.some((item) => item.includes('all acceptance tests pass')),
    ).toBe(true)
  })

  it('keeps retrying unavailable or malformed verification and never accepts a blocker or completion', () => {
    const pending = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: { kind: 'completion-proposal', source: 'checkpoint', evidence },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    for (const result of [
      { verified: false, unavailable: true },
      { verified: false, malformed: true },
    ]) {
      const retry = decide({
        goal: goal(),
        previous: pending,
        event: {
          kind: 'verification-result',
          goalId: 'goal-1',
          proposalId: pending.verification?.proposalId,
          proposalRevision: 1,
          result,
        },
        options: options(T0 + 2),
      })
      expect(retry.record?.state).toBe('RETRY_WAIT')
      expect(retry.startAttempt).toBe(false)
      expect(retry.record?.blocker).toBeUndefined()
      const early = decide({
        goal: goal(),
        previous: retry.record,
        event: { kind: 'timer' },
        options: options(T0 + 3),
      })
      expect(early.verify).toBeUndefined()
      expect(early.startAttempt).toBe(false)
      const due = decide({
        goal: goal(),
        previous: retry.record,
        event: { kind: 'timer' },
        options: options(retry.record?.nextDueAt ?? T0 + 100),
      })
      expect(due.verify).toBe(true)
      expect(due.startAttempt).toBe(false)
      expect(due.record?.verification?.result).toBeUndefined()
      expect(due.record?.verification?.attempt).toBe(2)
    }
  })

  it('completes only on verified current evidence and cancels further rounds', () => {
    const pending = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: { kind: 'completion-proposal', source: 'model', evidence },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const verified = decide({
      goal: goal(),
      previous: pending,
      event: {
        kind: 'verification-result',
        goalId: 'goal-1',
        proposalId: pending.verification?.proposalId,
        proposalRevision: 1,
        result: {
          verified: true,
          optionalImprovements: ['rename a variable'],
          scopeChanges: ['add a new unrelated feature'],
        },
      },
      options: options(T0 + 2),
    })
    expect(verified.record?.state).toBe('COMPLETED')
    expect(verified.goalAction).toEqual({ kind: 'complete' })
    expect(verified.startAttempt).toBe(false)
    expect(verified.record?.criteria).toEqual(['Ship the verified goal controller'])
    const after = decide({
      goal: goal({ phase: 'complete', revision: 2 }),
      previous: verified.record,
      event: { kind: 'timer' },
      options: options(T0 + 100),
    })
    expect(after.startAttempt).toBe(false)
    expect(after.record?.state).toBe('COMPLETED')
  })

  it('ignores stale verification results and rejects checkpoint-only self-claims in default verification', () => {
    const pending = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: {
        kind: 'completion-proposal',
        source: 'checkpoint',
        evidence: [
          {
            criterion: 'Ship the verified goal controller',
            evidence: 'done',
            kind: 'checkpoint',
            current: true,
            revision: 1,
          },
        ],
      },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const stale = decide({
      goal: goal(),
      previous: pending,
      event: { kind: 'verification-result', proposalRevision: 99, result: { verified: true } },
      options: options(T0 + 2),
    })
    expect(stale.changed).toBe(false)
    expect(stale.record).toBe(pending)
    expect(
      defaultVerify(goal(), ['Ship the verified goal controller'], {
        source: 'checkpoint',
        revision: 1,
        proposedAt: T0,
        evidence: [
          { criterion: 'Ship the verified goal controller', evidence: 'done', kind: 'checkpoint' },
        ],
      }).verified,
    ).toBe(false)
    expect(
      defaultVerify(goal(), ['Ship the verified goal controller'], {
        source: 'model',
        revision: 1,
        proposedAt: T0,
        evidence,
      }).verified,
    ).toBe(true)
    expect(
      defaultVerify(goal(), ['Ship the verified goal controller'], {
        source: 'model',
        revision: 2,
        proposedAt: T0,
        evidence,
      }).verified,
    ).toBe(false)
  })
})

describe('owner-only blockers', () => {
  const validProposal = {
    category: 'payment',
    action: 'Top up the API balance by paying the outstanding invoice',
    ownerOnlyReason: 'Only the account owner can authorize the payment',
    alternativesChecked: ['free local provider unavailable for this task'],
    dependentWork: ['publish the release using the paid API'],
    evidence: ['provider error: insufficient balance; invoice 42 unpaid'],
    independentWorkRemaining: false,
    revision: 1,
  }

  it('accepts a complete structured owner-only proposal and enters WAITING_USER', () => {
    const initial = createRecord('session-1', goal(), T0)
    const result = decide({
      goal: goal(),
      previous: initial,
      event: { kind: 'blocker-proposal', raw: JSON.stringify(validProposal) },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    })
    expect(result.record?.state).toBe('WAITING_USER')
    expect(result.record?.blocker?.category).toBe('payment')
    expect(result.record?.blocker?.action).toContain('Top up')
    expect(result.goalAction).toEqual({
      kind: 'block',
      code: 'owner-action-required',
      message: expect.stringContaining('Top up'),
    })
    expect(result.startAttempt).toBe(false)
    expect(invariantViolations(result.record as ExecutionRecord, T0 + 1)).toEqual([])
  })

  it.each(BLOCKER_CATEGORIES)('supports the eligible category %s', (category) => {
    const proposal = { ...validProposal, category }
    const parsed = parseBlockerProposal(JSON.stringify(proposal))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const validated = validateBlockerProposal(parsed.proposal, goal(), T0, { ok: true })
    expect(validated.ok).toBe(true)
  })

  it('rejects an unconfirmed model blocker claim and continues diagnosis', () => {
    const initial = createRecord('session-1', goal(), T0)
    const result = decide({
      goal: goal(),
      previous: initial,
      event: {
        kind: 'blocker-proposal',
        raw: JSON.stringify({
          ...validProposal,
          category: 'mfa',
          action: 'Complete the login MFA challenge',
          evidence: ['No login was attempted. No MFA challenge was observed.'],
        }),
      },
      options: options(T0 + 1),
    })
    expect(result.record?.state).toBe('RUNNING')
    expect(result.startAttempt).toBe(true)
    expect(result.record?.blocker).toBeUndefined()
    expect(result.goalAction).toBeUndefined()
    expect(result.record?.nextAction).toContain('diagnosis')
  })

  it('rejects unsupported categories and incomplete proposals while continuing diagnosis', () => {
    const initial = createRecord('session-1', goal(), T0)
    for (const raw of [
      JSON.stringify({ ...validProposal, category: 'technical-difficulty' }),
      JSON.stringify({ ...validProposal, action: '' }),
      JSON.stringify({ ...validProposal, ownerOnlyReason: '' }),
      JSON.stringify({ ...validProposal, alternativesChecked: [] }),
      JSON.stringify({ ...validProposal, dependentWork: [] }),
      JSON.stringify({ ...validProposal, evidence: [] }),
      JSON.stringify({ ...validProposal, independentWorkRemaining: 'no' }),
      'not json',
      { ...validProposal, category: 'uncertainty', independentWorkRemaining: true },
    ]) {
      const result = decide({
        goal: goal(),
        previous: initial,
        event: { kind: 'blocker-proposal', raw },
        options: options(T0 + 1),
      })
      expect(result.record?.state).toBe('RUNNING')
      expect(result.startAttempt).toBe(true)
      expect(result.record?.blocker).toBeUndefined()
      expect(result.record?.nextAction).toBeTruthy()
    }
  })

  it('continues independent work when an authorized route remains', () => {
    const initial = createRecord('session-1', goal(), T0)
    const result = decide({
      goal: goal(),
      previous: initial,
      event: {
        kind: 'blocker-proposal',
        raw: { ...validProposal, independentWorkRemaining: true },
      },
      options: options(T0 + 1),
    })
    expect(result.record?.state).toBe('RUNNING')
    expect(result.startAttempt).toBe(true)
    expect(result.record?.blocker).toBeUndefined()
    expect(result.record?.nextAction).toContain('independent work')
  })

  it('treats a reviewer verdict alone without evidence as incomplete and retries an unavailable check', () => {
    const initial = createRecord('session-1', goal(), T0)
    const withoutEvidence = decide({
      goal: goal(),
      previous: initial,
      event: { kind: 'blocker-proposal', raw: { ...validProposal, evidence: [] } },
      options: options(T0 + 1),
    })
    expect(withoutEvidence.startAttempt).toBe(true)
    expect(withoutEvidence.record?.state).toBe('RUNNING')
    const unavailable = decide({
      goal: goal(),
      previous: initial,
      event: { kind: 'blocker-proposal', raw: validProposal },
      options: options(T0 + 1, {
        blockerCheck: { ok: false, reason: 'reviewer down', unavailable: true },
      }),
    })
    expect(unavailable.record?.state).toBe('RETRY_WAIT')
    expect(unavailable.record?.blocker).toBeUndefined()
    expect(unavailable.startAttempt).toBe(false)
  })

  it('makes no model rounds while waiting, ignores insufficient replies, and resumes automatically once cleared', () => {
    const waiting = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: { kind: 'blocker-proposal', raw: validProposal },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    }).record as ExecutionRecord
    for (const event of [
      { kind: 'timer' } as const,
      { kind: 'owner-message' } as const,
      { kind: 'owner-resume', blockerResolved: false } as const,
    ]) {
      const result = decide({ goal: goal(), previous: waiting, event, options: options(T0 + 100) })
      expect(result.startAttempt).toBe(false)
      expect(result.record?.state).toBe('WAITING_USER')
    }
    const blockedGoal = goal({
      phase: 'blocked',
      revision: 2,
      blockedReason: { code: 'owner-action-required', message: 'pay' },
    })
    const rebound = decide({
      goal: blockedGoal,
      previous: waiting,
      event: { kind: 'reconcile' },
      options: options(T0 + 101),
    }).record as ExecutionRecord
    expect(rebound.state).toBe('WAITING_USER')
    expect(rebound.blocker?.revision).toBe(2)
    const unbound = decide({
      goal: blockedGoal,
      previous: rebound,
      event: {
        kind: 'dependency-cleared',
        blockerResolved: true,
        evidence: ['payment cleared'],
      },
      options: options(T0 + 150),
    })
    expect(unbound.record?.state).toBe('WAITING_USER')
    expect(unbound.changed).toBe(false)
    const unconfirmedBound = decide({
      goal: blockedGoal,
      previous: rebound,
      event: {
        kind: 'dependency-cleared',
        goalId: blockedGoal.id,
        revision: blockedGoal.revision,
        dependency: { category: 'payment', action: validProposal.action },
        blockerResolved: true,
        evidence: ['payment cleared'],
      },
      options: options(T0 + 175),
    })
    expect(unconfirmedBound.record?.state).toBe('WAITING_USER')
    expect(unconfirmedBound.changed).toBe(false)
    const cleared = decide({
      goal: blockedGoal,
      previous: rebound,
      event: {
        kind: 'dependency-cleared',
        goalId: blockedGoal.id,
        revision: blockedGoal.revision,
        dependency: { category: 'payment', action: validProposal.action },
        blockerResolved: true,
        evidence: ['payment cleared'],
      },
      options: options(T0 + 200, { blockerResolved: true }),
    })
    expect(cleared.record?.state).toBe('READY')
    expect(cleared.record?.blocker).toBeUndefined()
    expect(cleared.goalAction).toEqual({ kind: 'resume' })
    expect(cleared.startAttempt).toBe(false)
    const resumed = decide({
      goal: goal({ revision: 3 }),
      previous: { ...(cleared.record as ExecutionRecord), revision: 2 },
      event: { kind: 'reconcile' },
      options: options(T0 + 201),
    })
    expect(resumed.startAttempt).toBe(true)
    expect(resumed.record?.attempt?.round).toBe(1)
  })

  it('does not grant missing authority on owner resume while dependency remains unresolved', () => {
    const waiting = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: { kind: 'blocker-proposal', raw: validProposal },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    }).record as ExecutionRecord
    const active = goal({ revision: 2 })
    const result = decide({
      goal: active,
      previous: waiting,
      event: { kind: 'owner-resume', blockerResolved: false, goalPhase: 'active' },
      options: options(T0 + 2),
    })
    expect(result.record?.state).toBe('WAITING_USER')
    expect(result.startAttempt).toBe(false)
    expect(result.goalAction?.kind).toBe('block')
  })

  it('does not let a late resolution proof for cleared goal A clear goal B in the same session', () => {
    const activeA = goal()
    const waitingA = decide({
      goal: activeA,
      previous: createRecord('session-1', activeA, T0),
      event: { kind: 'blocker-proposal', raw: validProposal },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    }).record as ExecutionRecord
    const goalA = goal({
      revision: 2,
      phase: 'blocked',
      blockedReason: { code: 'owner-action-required', message: 'owner action required' },
    })
    const record = decide({
      goal: goalA,
      previous: waitingA,
      event: { kind: 'reconcile' },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    expect(record.state).toBe('WAITING_USER')
    const clearedA = decide({
      goal: goalA,
      previous: record,
      event: {
        kind: 'dependency-cleared',
        goalId: goalA.id,
        revision: goalA.revision,
        dependency: { category: 'payment', action: validProposal.action },
        blockerResolved: true,
        evidence: ['owner cleared goal A payment'],
      },
      options: options(T0 + 2, { blockerResolved: true }),
    })
    expect(clearedA.record?.state).toBe('READY')
    expect(clearedA.goalAction).toEqual({ kind: 'resume' })

    const goalB = goal({
      id: 'goal-2',
      objective: 'Second goal with another owner action',
      revision: 1,
    })
    const secondProposal = {
      ...validProposal,
      category: 'mfa',
      action: 'Approve the second goal MFA prompt',
      ownerOnlyReason: 'Only the owner holds the MFA device for this account',
    }
    const waitingB = decide({
      goal: goalB,
      previous: createRecord('session-1', goalB, T0 + 4),
      event: { kind: 'blocker-proposal', raw: secondProposal },
      options: options(T0 + 4, { blockerCheck: { ok: true } }),
    }).record as ExecutionRecord
    expect(waitingB.state).toBe('WAITING_USER')
    expect(waitingB.blocker?.action).toBe(secondProposal.action)

    for (const { event, independent } of [
      {
        independent: true,
        event: {
          kind: 'dependency-cleared' as const,
          goalId: goalA.id,
          revision: goalA.revision,
          dependency: { category: 'payment' as const, action: validProposal.action },
          blockerResolved: true,
          evidence: ['late proof for goal A'],
        },
      },
      {
        independent: false,
        event: {
          kind: 'dependency-cleared' as const,
          blockerResolved: true,
          evidence: ['unbound late proof for goal A'],
        },
      },
      {
        independent: true,
        event: {
          kind: 'dependency-cleared' as const,
          goalId: goalB.id,
          revision: goalB.revision,
          dependency: { category: 'payment' as const, action: validProposal.action },
          blockerResolved: true,
          evidence: ['wrong dependency for goal B'],
        },
      },
    ]) {
      const stale = decide({
        goal: goalB,
        previous: waitingB,
        event,
        options: options(T0 + 5, independent ? { blockerResolved: true } : {}),
      })
      expect(stale.record?.state).toBe('WAITING_USER')
      expect(stale.record?.blocker?.action).toBe(secondProposal.action)
      expect(stale.startAttempt).toBe(false)
      expect(stale.changed, JSON.stringify({ event, reason: stale.reason })).toBe(false)
    }
  })
})

describe('technical round ceiling', () => {
  it('raises the technical ceiling without changing the objective when the owner set no limit', () => {
    const atCeiling = goal({ maxGoalRounds: 5, roundsStarted: 5 })
    const previous: ExecutionRecord = {
      ...createRecord('session-1', atCeiling, T0),
      state: 'READY',
      nextDueAt: T0,
    }
    const result = decide({
      goal: atCeiling,
      previous,
      event: { kind: 'timer' },
      options: options(T0),
    })
    expect(result.startAttempt).toBe(false)
    expect(result.goalAction).toEqual({ kind: 'edit-cap', maxGoalRounds: 1005 })
    expect(result.record?.state).toBe('READY')
  })

  it('keeps an explicit owner round limit binding and asks the owner for more authority', () => {
    const limited = goal({ maxGoalRounds: 5, roundsStarted: 5 })
    const previous: ExecutionRecord = {
      ...createRecord('session-1', limited, T0, 5),
      state: 'READY',
      nextDueAt: T0,
    }
    const result = decide({
      goal: limited,
      previous,
      event: { kind: 'timer' },
      options: options(T0, { explicitRoundLimit: 5 }),
    })
    expect(result.startAttempt).toBe(false)
    expect(result.record?.state).toBe('WAITING_USER')
    expect(result.record?.blocker?.category).toBe('authority')
    expect(result.record?.blocker?.action).toContain('round limit')
    expect(result.goalAction?.kind).toBe('block')
  })

  it('re-evaluates legacy technical blocks instead of inheriting their authority', () => {
    const blocked = goal({
      phase: 'blocked',
      revision: 2,
      roundsStarted: 3,
      maxGoalRounds: 10,
      blockedReason: { code: 'continuity-stopped', message: 'old budget' },
    })
    const previous: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'PAUSED',
      attempt: undefined,
    }
    const result = decide({
      goal: blocked,
      previous,
      event: { kind: 'reconcile' },
      options: options(T0),
    })
    expect(result.record?.state).toBe('READY')
    expect(result.goalAction).toEqual({ kind: 'resume' })
    expect(result.record?.nextAction).toContain('legacy')
  })

  it('raises the ceiling for a legacy round-limit block without an explicit owner limit', () => {
    const blocked = goal({
      phase: 'blocked',
      revision: 2,
      roundsStarted: 10,
      maxGoalRounds: 10,
      blockedReason: { code: 'round-limit', message: 'cap' },
    })
    const result = decide({
      goal: blocked,
      previous: createRecord('session-1', goal(), T0),
      event: { kind: 'reconcile' },
      options: options(T0),
    })
    expect(result.startAttempt).toBe(false)
    expect(result.goalAction).toEqual({ kind: 'edit-cap', maxGoalRounds: 1010 })
    expect(result.record?.state).toBe('READY')
    const afterCap = goal({
      phase: 'blocked',
      revision: 3,
      roundsStarted: 10,
      maxGoalRounds: 1010,
      blockedReason: { code: 'round-limit', message: 'cap' },
    })
    const resumed = decide({
      goal: afterCap,
      previous: { ...(result.record as ExecutionRecord), revision: 3 },
      event: { kind: 'reconcile' },
      options: options(T0 + 1),
    })
    expect(resumed.goalAction).toEqual({ kind: 'resume' })
  })
})

describe('upgrade from legacy goal state', () => {
  it('reconstructs active, blocked, paused, edited and completed goals without legacy holds', () => {
    const active = decide({
      goal: goal({ phase: 'active', revision: 2 }),
      event: { kind: 'startup' },
      options: options(T0),
    })
    expect(active.record?.state).toBe('RUNNING')
    expect(active.startAttempt).toBe(true)

    const legacyBlocked = decide({
      goal: goal({
        phase: 'blocked',
        revision: 3,
        blockedReason: { code: 'continuity-stopped', message: 'legacy hold' },
      }),
      event: { kind: 'startup' },
      options: options(T0 + 1),
    })
    expect(legacyBlocked.record?.state).toBe('READY')
    expect(legacyBlocked.goalAction).toEqual({ kind: 'resume' })
    expect(legacyBlocked.startAttempt).toBe(false)

    const paused = decide({
      goal: goal({ phase: 'paused', revision: 2 }),
      event: { kind: 'startup' },
      options: options(T0 + 2),
    })
    expect(paused.record?.state).toBe('PAUSED')
    expect(paused.startAttempt).toBe(false)

    const completed = decide({
      goal: goal({ phase: 'complete', revision: 4 }),
      event: { kind: 'startup' },
      options: options(T0 + 3),
    })
    expect(completed.record?.state).toBe('COMPLETED')
    expect(completed.startAttempt).toBe(false)

    const edited = decide({
      goal: goal({ revision: 2, objective: 'Edited objective' }),
      previous: start(),
      event: { kind: 'goal-changed', operation: 'edit' },
      options: options(T0 + 4),
    })
    expect(edited.record?.revision).toBe(2)
    expect(edited.record?.objective).toBe('Edited objective')
    expect(edited.record?.verification).toBeUndefined()
    expect(edited.startAttempt).toBe(true)
    expect(invariantViolations(paused.record as ExecutionRecord, T0 + 2)).toEqual([])
  })
})

describe('read-only status projection', () => {
  it('projects all six states onto phases, next attempt, and required owner action without mutation', () => {
    const initial = createRecord('session-1', goal(), T0)
    const frozen = JSON.stringify(initial)
    expect(projectStatus(initial)).toEqual({
      state: 'READY',
      phase: 'active',
      nextAction: initial.nextAction,
      revision: 1,
    })

    const running = decide({
      goal: goal(),
      event: { kind: 'startup' },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    expect(projectStatus(running)).toEqual({
      state: 'RUNNING',
      phase: 'active',
      attemptId: running.attempt?.id,
      nextAction: running.nextAction,
      revision: 1,
    })

    const admitted = decide({
      goal: goal(),
      previous: running,
      event: { kind: 'attempt-admitted', attemptId: running.attempt?.id },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    const retry = decide({
      goal: goal({ roundsStarted: 1 }),
      previous: admitted,
      event: {
        kind: 'round-end',
        attemptId: running.attempt?.id,
        outcome: 'provider-error',
        detail: 'temporary outage',
      },
      options: options(T0 + 3),
    }).record as ExecutionRecord
    expect(retry.state).toBe('RETRY_WAIT')
    expect(projectStatus(retry)).toEqual({
      state: 'RETRY_WAIT',
      phase: 'active',
      nextDueAt: retry.nextDueAt,
      nextAction: retry.nextAction,
      revision: 1,
    })

    const waiting = decide({
      goal: goal(),
      previous: initial,
      event: {
        kind: 'blocker-proposal',
        raw: {
          category: 'login',
          action: 'Log in to the provider portal',
          ownerOnlyReason: 'Only the owner has credentials',
          alternativesChecked: ['existing token expired'],
          dependentWork: ['fetch the protected report'],
          evidence: ['HTTP 401 from provider'],
          independentWorkRemaining: false,
        },
      },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    }).record as ExecutionRecord
    expect(projectStatus(waiting)).toEqual({
      state: 'WAITING_USER',
      phase: 'blocked',
      requiredOwnerAction: 'Log in to the provider portal',
      revision: 1,
    })

    const paused = decide({
      goal: goal(),
      previous: waiting,
      event: { kind: 'owner-stop' },
      options: options(T0 + 2),
    }).record as ExecutionRecord
    expect(paused.state).toBe('PAUSED')
    expect(paused.blocker).toBeDefined()
    expect(projectStatus(paused)).toEqual({
      state: 'PAUSED',
      phase: 'paused',
      revision: 1,
    })

    expect(
      projectStatus({
        ...initial,
        state: 'COMPLETED',
        nextAction: undefined,
        nextDueAt: undefined,
        completedAt: T0 + 5,
      }),
    ).toEqual({
      state: 'COMPLETED',
      phase: 'complete',
      revision: 1,
    })

    expect(projectStatus(undefined)).toEqual({ state: 'absent', phase: 'absent' })
    expect(JSON.stringify(initial)).toBe(frozen)
  })
})

describe('former internal budgets', () => {
  it('continues past the former 5000-round technical ceiling while keeping an explicit owner limit binding', () => {
    const atCeiling = goal({ maxGoalRounds: 5000, roundsStarted: 5000 })
    const previous: ExecutionRecord = {
      ...createRecord('session-1', atCeiling, T0),
      state: 'READY',
      nextDueAt: T0,
    }
    const raised = decide({
      goal: atCeiling,
      previous,
      event: { kind: 'timer' },
      options: options(T0),
    })
    expect(raised.goalAction).toEqual({ kind: 'edit-cap', maxGoalRounds: 6000 })
    expect(raised.record?.state).toBe('READY')
    const next = decide({
      goal: goal({ maxGoalRounds: 6000, roundsStarted: 5000 }),
      previous: raised.record as ExecutionRecord,
      event: { kind: 'timer' },
      options: options(T0 + 1),
    })
    expect(next.startAttempt).toBe(true)
    expect(next.record?.state).toBe('RUNNING')

    const explicitPrevious: ExecutionRecord = {
      ...createRecord('session-1', atCeiling, T0, 5000),
      state: 'READY',
      nextDueAt: T0,
    }
    const limited = decide({
      goal: atCeiling,
      previous: explicitPrevious,
      event: { kind: 'timer' },
      options: options(T0),
    })
    expect(limited.startAttempt).toBe(false)
    expect(limited.record?.state).toBe('WAITING_USER')
    expect(limited.goalAction?.kind).toBe('block')
  })

  it('keeps scheduling after more retries and repeated failures than the former review and recovery counters', () => {
    const previous: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'RETRY_WAIT',
      retryCount: 100,
      repeatedFailureCount: 12,
      lastFailureSignature: 'provider-error:same',
      nextDueAt: T0 + 10,
      nextAction: 'Retry the accepted objective automatically.',
    }
    const result = decide({
      goal: goal(),
      previous,
      event: { kind: 'timer' },
      options: options(T0 + 10),
    })
    expect(result.startAttempt).toBe(true)
    expect(result.record?.state).toBe('RUNNING')
    expect(result.record?.attempt?.round).toBe(1)
  })
})

describe('goal-controller review repair regressions', () => {
  const blockerProposal = {
    category: 'mfa',
    action: 'Complete the owner MFA challenge for the portal',
    ownerOnlyReason: 'Only the account owner can approve the MFA prompt',
    alternativesChecked: ['no authorized bypass exists'],
    dependentWork: ['submit the protected report'],
    evidence: ['the portal responded with mfa_required'],
    independentWorkRemaining: false,
    revision: 1,
  }

  it('splits composite objectives into independently verifiable criteria', () => {
    const composite = createRecord(
      'session-1',
      goal({
        objective:
          'Create README.md and acceptance-report.txt and explain all design and implementation decisions in the report',
      }),
      T0,
    )
    expect(composite.criteria).toEqual([
      'Create README.md',
      'Create acceptance-report.txt',
      'explain all design and implementation decisions in the report',
    ])
    expect(
      defaultVerify(goal({ objective: composite.objective }), composite.criteria, {
        source: 'model',
        revision: 1,
        proposedAt: T0,
        evidence: [
          {
            criterion: 'Create README.md',
            evidence: 'README.md exists',
            kind: 'file',
            ref: 'README.md',
            current: true,
            revision: 1,
          },
        ],
      }),
    ).toEqual({
      verified: false,
      missing: [
        'Create acceptance-report.txt',
        'explain all design and implementation decisions in the report',
      ],
    })
  })

  it('rejects corrupt or missing retry due timestamps in persisted records', () => {
    const retry: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'RETRY_WAIT',
      nextDueAt: T0 + 1000,
    }
    expect(validatePersistedRecord(retry)).toBe(true)
    expect(validatePersistedRecord({ ...retry, nextDueAt: 10_000_000_000_000_000 })).toBe(false)
    expect(validatePersistedRecord({ ...retry, nextDueAt: Number.POSITIVE_INFINITY })).toBe(false)
    expect(validatePersistedRecord({ ...retry, nextDueAt: undefined })).toBe(false)
  })

  it('treats a contradictory verification result as malformed and retries verification', () => {
    const pending = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: { kind: 'completion-proposal', source: 'model', evidence: [] },
      options: options(T0 + 1),
    }).record as ExecutionRecord
    const retried = decide({
      goal: goal(),
      previous: pending,
      event: {
        kind: 'verification-result',
        goalId: 'goal-1',
        proposalId: pending.verification?.proposalId,
        proposalRevision: 1,
        result: { verified: true, missing: ['report not written'] },
      },
      options: options(T0 + 2),
    })
    expect(retried.record?.state).toBe('RETRY_WAIT')
    expect(retried.startAttempt).toBe(false)
    expect(retried.record?.verification?.result?.malformed).toBe(true)
    expect(retried.goalAction).toBeUndefined()
  })

  it('invalidates incompatible pending verification when a blocker is accepted', () => {
    const pendingVerification: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      verification: {
        proposalRevision: 1,
        source: 'model',
        evidence: [],
        requestedAt: T0,
        attempt: 1,
      },
    }
    const blocked = decide({
      goal: goal(),
      previous: pendingVerification,
      event: { kind: 'blocker-proposal', raw: blockerProposal },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    })
    expect(blocked.record?.state).toBe('WAITING_USER')
    expect(blocked.record?.verification).toBeUndefined()
  })

  it('applies independently confirmed resolution before verification suppression', () => {
    const waiting: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'WAITING_USER',
      blocker: {
        ...blockerProposal,
        alternativesChecked: blockerProposal.alternativesChecked,
        dependentWork: blockerProposal.dependentWork,
        evidence: blockerProposal.evidence,
        ownerOnlyReason: blockerProposal.ownerOnlyReason,
        category: 'mfa',
        action: blockerProposal.action,
        validatedAt: T0,
        revision: 1,
      },
      verification: {
        proposalRevision: 1,
        source: 'model',
        evidence: [],
        requestedAt: T0,
        attempt: 1,
      },
    }
    const blockedGoal = goal({
      phase: 'blocked',
      blockedReason: { code: 'owner-action-required', message: 'owner action required' },
    })
    const resolved = decide({
      goal: blockedGoal,
      previous: waiting,
      event: { kind: 'timer' },
      options: options(T0 + 1, { blockerResolved: true }),
    })
    expect(resolved.record?.state).toBe('READY')
    expect(resolved.record?.blocker).toBeUndefined()
    expect(resolved.goalAction).toEqual({ kind: 'resume' })
    expect(resolved.startAttempt).toBe(false)
  })

  it('holds admission without rolling back the phase while owner resume is in progress', () => {
    const paused: ExecutionRecord = {
      ...createRecord('session-1', goal({ revision: 2 }), T0),
      state: 'PAUSED',
      pausedAt: T0,
      nextAction: undefined,
    }
    const pending = decide({
      goal: goal({ revision: 3 }),
      previous: paused,
      event: { kind: 'owner-resume' },
      options: options(T0 + 1, { ownerResumePending: true }),
    })
    expect(pending.record?.state).toBe('PAUSED')
    expect(pending.startAttempt).toBe(false)
    expect(pending.goalAction).toBeUndefined()
    const confirmed = decide({
      goal: goal({ revision: 3 }),
      previous: pending.record,
      event: { kind: 'reconcile' },
      options: options(T0 + 2, { ownerResumeConfirmed: true }),
    })
    expect(confirmed.record?.state).toBe('RUNNING')
    expect(confirmed.startAttempt).toBe(true)
  })

  it('rejects a stale attempt notification even when no attempt is live', () => {
    const ready = createRecord('session-1', goal(), T0)
    const stale = decide({
      goal: goal(),
      previous: ready,
      event: {
        kind: 'worker-event',
        attemptId: 'completed-attempt',
        detail: 'late worker result',
      },
      options: options(T0 + 1),
    })
    expect(stale.changed).toBe(false)
    expect(stale.record).toBe(ready)
    expect(stale.startAttempt).toBe(false)
  })

  it('preserves a corrective retry action when a worker event repeats during retry wait', () => {
    const previous: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'RETRY_WAIT',
      nextDueAt: T0 + 60_000,
      nextAction: 'Restore working context and resume from verified progress.',
    }
    const repeated = decide({
      goal: goal(),
      previous,
      event: {
        kind: 'worker-event',
        detail: 'worker still waiting',
        technicalWaitUntil: T0 + 60_000,
      },
      options: options(T0 + 100),
    })
    expect(repeated.record?.state).toBe('RETRY_WAIT')
    expect(repeated.record?.nextAction).toBe(
      'Restore working context and resume from verified progress.',
    )
    expect(repeated.record?.lastDecision.code).toBe('technical-wait')
  })

  it('continues independent work on worker evidence while preserving the owner dependency', () => {
    const waiting: ExecutionRecord = {
      ...createRecord('session-1', goal({ phase: 'blocked', revision: 2 }), T0),
      revision: 2,
      state: 'WAITING_USER',
      blocker: {
        category: 'mfa',
        action: blockerProposal.action,
        ownerOnlyReason: blockerProposal.ownerOnlyReason,
        alternativesChecked: blockerProposal.alternativesChecked,
        dependentWork: blockerProposal.dependentWork,
        evidence: blockerProposal.evidence,
        validatedAt: T0,
        revision: 2,
      },
      nextAction: undefined,
    }
    const resumed = decide({
      goal: goal({
        phase: 'blocked',
        revision: 2,
        blockedReason: { code: 'owner-action-required', message: 'owner action required' },
      }),
      previous: waiting,
      event: {
        kind: 'worker-event',
        independentWork: true,
        detail: 'local test failure is independently fixable without the protected API',
      },
      options: options(T0 + 1),
    })
    expect(resumed.record?.state).toBe('READY')
    expect(resumed.record?.blocker).toBeUndefined()
    expect(resumed.record?.outstandingDependency?.category).toBe('mfa')
    expect(resumed.goalAction).toEqual({ kind: 'resume' })
    expect(resumed.startAttempt).toBe(false)
  })

  it('never treats a confirmed owner-action-required block as a legacy technical hold', () => {
    const blockedGoal = goal({
      phase: 'blocked',
      revision: 2,
      blockedReason: {
        code: 'owner-action-required',
        message:
          'Owner action required (mfa): Approve the owner MFA prompt. Only the owner can approve it. Evidence: mfa_required.',
      },
    })
    const restored = decide({
      goal: blockedGoal,
      event: { kind: 'startup' },
      options: options(T0),
    })
    expect(restored.record?.state).toBe('WAITING_USER')
    expect(restored.record?.blocker?.category).toBe('mfa')
    expect(restored.record?.blocker?.action).toBe(
      'Approve the owner MFA prompt. Only the owner can approve it',
    )
    expect(restored.goalAction).toBeUndefined()
    expect(restored.startAttempt).toBe(false)
  })

  it('projects a confirmed owner Stop on a blocked goal to a pause action', () => {
    const blockedGoal = goal({
      phase: 'blocked',
      revision: 2,
      blockedReason: { code: 'owner-action-required', message: 'owner action required' },
    })
    const stopped = decide({
      goal: blockedGoal,
      previous: createRecord('session-1', blockedGoal, T0),
      event: { kind: 'owner-stop' },
      options: options(T0 + 1),
    })
    expect(stopped.record?.state).toBe('PAUSED')
    expect(stopped.goalAction).toEqual({ kind: 'pause' })
    expect(stopped.startAttempt).toBe(false)
  })

  it('keeps a validated dependency through explicit resume until the independent observer resolves it', () => {
    const blocker = {
      category: 'mfa' as const,
      action: blockerProposal.action,
      ownerOnlyReason: blockerProposal.ownerOnlyReason,
      alternativesChecked: blockerProposal.alternativesChecked,
      dependentWork: blockerProposal.dependentWork,
      evidence: blockerProposal.evidence,
      validatedAt: T0,
      revision: 1,
    }
    const waiting: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'WAITING_USER',
      blocker,
      nextAction: undefined,
    }
    const pending = decide({
      goal: goal({ revision: 2 }),
      previous: waiting,
      event: { kind: 'owner-resume' },
      options: options(T0 + 1, { ownerResumePending: true }),
    })
    expect(pending.record?.state).toBe('WAITING_USER')
    expect(pending.record?.blocker?.revision).toBe(2)
    expect(pending.goalAction).toBeUndefined()
    expect(pending.startAttempt).toBe(false)

    const unresolved = decide({
      goal: goal({ revision: 2 }),
      previous: pending.record,
      event: { kind: 'reconcile' },
      options: options(T0 + 2, { ownerResumeConfirmed: true, blockerResolved: false }),
    })
    expect(unresolved.record?.state).toBe('WAITING_USER')
    expect(unresolved.goalAction?.kind).toBe('block')
    expect(unresolved.startAttempt).toBe(false)

    const resolved = decide({
      goal: goal({ revision: 2 }),
      previous: pending.record,
      event: { kind: 'reconcile' },
      options: options(T0 + 3, { ownerResumeConfirmed: true, blockerResolved: true }),
    })
    expect(resolved.record?.state).toBe('RUNNING')
    expect(resolved.record?.blocker).toBeUndefined()
    expect(resolved.startAttempt).toBe(true)
  })

  it('keeps an ambiguous keep/delete objective as one criterion instead of inventing a delete action', () => {
    const objective = 'Delete temp.txt but keep README.md and LICENSE.md'
    const record = createRecord('session-1', goal({ objective }), T0)
    expect(record.criteria).toEqual([objective])
    expect(record.criteria.join(' ')).not.toContain('Delete LICENSE.md')
  })

  it('does not treat a waiting worker notification as confirmed independent work', () => {
    const waiting: ExecutionRecord = {
      ...createRecord('session-1', goal({ phase: 'blocked', revision: 2 }), T0),
      revision: 2,
      state: 'WAITING_USER',
      blocker: {
        category: 'mfa',
        action: blockerProposal.action,
        ownerOnlyReason: blockerProposal.ownerOnlyReason,
        alternativesChecked: blockerProposal.alternativesChecked,
        dependentWork: blockerProposal.dependentWork,
        evidence: blockerProposal.evidence,
        validatedAt: T0,
        revision: 2,
      },
      nextAction: undefined,
    }
    const waitingEvent = decide({
      goal: goal({
        phase: 'blocked',
        revision: 2,
        blockedReason: { code: 'owner-action-required', message: 'owner action required' },
      }),
      previous: waiting,
      event: {
        kind: 'worker-event',
        detail: 'external check pending; no independent work is available',
        technicalWaitUntil: T0 + 60_000,
      },
      options: options(T0 + 1),
    })
    expect(waitingEvent.record?.state).toBe('WAITING_USER')
    expect(waitingEvent.record?.blocker?.category).toBe('mfa')
    expect(waitingEvent.record?.technicalWaitUntil).toBe(T0 + 60_000)
    expect(waitingEvent.goalAction).toBeUndefined()
    expect(waitingEvent.startAttempt).toBe(false)
    expect(waitingEvent.record?.progress.join(' ')).toContain('external check pending')
  })

  it('preserves the corrective next action when an outstanding dependency resolves during retry wait', () => {
    const previous: ExecutionRecord = {
      ...createRecord('session-1', goal(), T0),
      state: 'RETRY_WAIT',
      nextDueAt: T0 + 5000,
      nextAction: 'Restore working context and resume from verified progress.',
      outstandingDependency: {
        category: 'mfa',
        action: blockerProposal.action,
        ownerOnlyReason: blockerProposal.ownerOnlyReason,
        alternativesChecked: blockerProposal.alternativesChecked,
        dependentWork: blockerProposal.dependentWork,
        evidence: blockerProposal.evidence,
        validatedAt: T0,
        revision: 1,
      },
    }
    const resolved = decide({
      goal: goal(),
      previous,
      event: { kind: 'timer' },
      options: options(T0 + 1, { blockerResolved: true }),
    })
    expect(resolved.record?.outstandingDependency).toBeUndefined()
    expect(resolved.record?.nextAction).toBe(
      'Restore working context and resume from verified progress.',
    )
  })

  it('validates that a persisted attempt belongs to the record goal and revision', () => {
    const record: ExecutionRecord = {
      ...createRecord('session-1', goal({ revision: 2 }), T0),
      state: 'WAITING_USER',
      blocker: {
        category: 'mfa',
        action: blockerProposal.action,
        ownerOnlyReason: blockerProposal.ownerOnlyReason,
        alternativesChecked: blockerProposal.alternativesChecked,
        dependentWork: blockerProposal.dependentWork,
        evidence: blockerProposal.evidence,
        validatedAt: T0,
        revision: 2,
      },
      attempt: {
        id: 'attempt-old',
        messageId: 'message-old',
        goalId: 'goal-1',
        revision: 1,
        round: 1,
        claimedAt: T0,
        leaseExpiresAt: T0 + 1000,
        status: 'admitted',
      },
    }
    expect(validatePersistedRecord(record)).toBe(false)
    expect(
      validatePersistedRecord({
        ...record,
        blocker: undefined,
        state: 'RUNNING',
        attempt: { ...record.attempt, revision: 2 },
      }),
    ).toBe(true)
  })

  it('preserves the exact structured blocker action including sentence punctuation on recovery', () => {
    const action = 'Approve the login prompt. Use only request 1234'
    const proposed = decide({
      goal: goal(),
      previous: createRecord('session-1', goal(), T0),
      event: {
        kind: 'blocker-proposal',
        raw: { ...blockerProposal, action },
      },
      options: options(T0 + 1, { blockerCheck: { ok: true } }),
    })
    const blocked = proposed.goalAction
    expect(blocked?.kind).toBe('block')
    const restored = restoreOwnerBlocker(
      goal({
        phase: 'blocked',
        revision: 2,
        blockedReason: {
          code: 'owner-action-required',
          message: blocked?.kind === 'block' ? blocked.message : '',
        },
      }),
      T0 + 10,
    )
    expect(restored.action).toBe(action)
    expect(restored.category).toBe('mfa')
    expect(restored.alternativesChecked).toEqual(blockerProposal.alternativesChecked)
    expect(restored.revision).toBe(2)
  })

  it('keeps an already recorded owner Stop timestamp and record unchanged on repeated stop reconciliation', () => {
    const stopped: ExecutionRecord = {
      ...createRecord('session-1', goal({ phase: 'paused', revision: 2 }), T0),
      revision: 2,
      state: 'PAUSED',
      pausedAt: T0,
      stoppedAt: T0,
      nextAction: undefined,
      lastDecision: { at: T0, code: 'owner-stop', reason: 'owner stopped goal execution' },
    }
    const repeated = decide({
      goal: goal({ phase: 'paused', revision: 2 }),
      previous: stopped,
      event: { kind: 'owner-stop' },
      options: options(T0 + 100),
    })
    expect(repeated.changed).toBe(false)
    expect(repeated.record).toBe(stopped)
    expect(repeated.record?.stoppedAt).toBe(T0)
  })
})
