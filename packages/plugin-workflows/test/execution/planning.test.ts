import { describe, expect, it } from 'vitest'
import type {
  AssessmentResult,
  AssessmentTrigger,
  AssignmentAttempt,
  AuthorizationRecord,
  ChangeDependency,
  ExecutableUnit,
  ExecutionChild,
  ExecutionLane,
} from '../../src/host/execution/contracts.ts'
import {
  analyzeWriteConflicts,
  type DependencyFact,
  type DependencyWorld,
  dependencyClosure,
  evaluateChangeDependencies,
  evaluateReadiness,
  findDependencyCycles,
  findWriteConflicts,
  type LaneDependencyInput,
  pathsOverlap,
  reconcileDependentInputs,
  revisionContains,
} from '../../src/host/execution/dependencies.ts'
import {
  ASSESSMENT_BOUNDS,
  ASSESSMENT_OVERDUE_AFTER_MS,
  type AssessmentContext,
  acceptedObligations,
  assessmentSummaryFields,
  buildAssessmentLaunch,
  buildAssessmentRequest,
  captureAssessmentInputs,
  completeAssessment,
  createAssessmentSchedule,
  createExecutionChild,
  disarmAssessmentSchedule,
  evaluateAssessmentStatus,
  outcomeObligationId,
  type PartitionParent,
  recordAssessmentTrigger,
  recordEmptyRemainderAssessment,
  releaseAssessmentSuspension,
  resolveAssessmentRoute,
  resolveMandatoryReview,
  reviewObligationId,
  runAssessmentWithRunner,
  runBoundedAssessment,
  suspendAssessment,
  taskObligationId,
  toExecutionError,
  validateAssessmentResult,
  validateExecutionPartition,
  validateProposedPartitions,
} from '../../src/host/execution/planning.ts'
import {
  advanceSessionReviewClocks,
  claimDueSessions,
  emptySessionReviewState,
  observeSessionReview,
} from '../../src/host/execution/session-review.ts'
import { hostSubagentRunner } from '../../src/host/subagent-adapter.ts'

const shippedReviewers = {
  codex: {
    provider: 'spawn',
    agentOptions: { provider: 'codex-cli' },
    model: 'gpt-6.3-astra',
    reasoningEffort: 'xhigh',
    fallback: 'flash',
  },
  flash: { provider: 'spawn', model: 'deepseek-flash', reasoningEffort: 'max' },
} as const

function makeAuthorization(overrides: Partial<AuthorizationRecord> = {}): AuthorizationRecord {
  return {
    authorizationId: 'auth-1',
    sourceKind: 'direct_owner_event',
    sourceEventId: 'event-1',
    rootSessionId: 'root-1',
    originTurn: 1,
    repositoryId: 'repo-1',
    workspaceId: 'ws-1',
    scopeRevision: 1,
    scopeKind: 'changes',
    outcomeDigest: 'outcomes-1',
    outcomes: [
      { id: 'A', description: 'Outcome A' },
      { id: 'B', description: 'Outcome B' },
    ],
    units: ['A', 'B'],
    allowedPaths: { A: ['packages/a/'], B: ['packages/b/'] },
    completion: 'implement',
    parallel: true,
    generation: 1,
    ...overrides,
  }
}

const units: readonly ExecutableUnit[] = [
  { id: 'A', change: 'A', tasks: ['1.1', '1.2'], paths: ['packages/a/'] },
  { id: 'B', change: 'B', tasks: ['2.1'], paths: ['packages/b/'] },
]

const reviewObligation = {
  id: reviewObligationId('A#1'),
  kind: 'derived' as const,
  description: 'Review unit A#1',
}

const parentA: PartitionParent = {
  planKey: 'A#1',
  parentLaneId: 'A#1',
  headingFingerprint: 'headA',
  unfinishedTaskIds: ['1.1', '1.2'],
  paths: ['packages/a/'],
  mode: 'write',
}

const parentB: PartitionParent = {
  planKey: 'B#1',
  parentLaneId: 'B#1',
  headingFingerprint: 'headB',
  unfinishedTaskIds: ['2.1'],
  paths: ['packages/b/'],
  mode: 'write',
}

const childA: ExecutionChild = createExecutionChild({
  childId: 'a-child-1',
  parentPlanKey: 'A#1',
  parentHeadingFingerprint: 'headA',
  partitionRevision: 1,
  taskIds: ['1.1', '1.2'],
  deliverableSubsets: [],
  paths: ['packages/a/src/'],
  mode: 'write',
})

const childB: ExecutionChild = createExecutionChild({
  childId: 'b-child-1',
  parentPlanKey: 'B#1',
  parentHeadingFingerprint: 'headB',
  partitionRevision: 1,
  taskIds: ['2.1'],
  deliverableSubsets: [],
  paths: ['packages/b/src/'],
  mode: 'write',
})

const intakeTrigger: AssessmentTrigger = {
  triggerId: 'intake-1',
  executionId: 'exec-1',
  kind: 'intake',
  observedAt: 0,
  scopeRevision: 1,
}

function makeContext(overrides: Partial<AssessmentContext> = {}): AssessmentContext {
  return {
    executionId: 'exec-1',
    authorization: makeAuthorization(),
    units,
    inputDigest: 'digest-1',
    assessmentId: 'assessment-1',
    capturedTriggers: [intakeTrigger],
    derivedObligations: [reviewObligation],
    partitionParents: { 'A#1': parentA, 'B#1': parentB },
    ...overrides,
  }
}

function constraint(obligationId: string, reason: string, releaseCondition: string) {
  return { obligationId, reason, releaseCondition }
}

const concreteBConstraint = constraint(
  taskObligationId('B', '2.1'),
  'requires committed contract B-api@C1 in consumer checkout',
  'contract_committed:B-api@C1 observed in checkout B',
)
const reviewConstraint = constraint(
  reviewObligationId('A#1'),
  'review unit A#1 awaits verified implementation delivery',
  'all A tasks verified and review:A#1 accepted',
)

function makeResult(overrides: Partial<AssessmentResult> = {}): AssessmentResult {
  return {
    assessmentId: 'assessment-1',
    triggerIds: ['intake-1'],
    scopeRevision: 1,
    inputDigest: 'digest-1',
    coveredObligations: [
      outcomeObligationId('A'),
      outcomeObligationId('B'),
      taskObligationId('A', '1.1'),
      taskObligationId('A', '1.2'),
      taskObligationId('B', '2.1'),
      reviewObligationId('A#1'),
    ],
    proposedPartitions: [childA],
    retainedConstraints: [concreteBConstraint, reviewConstraint],
    alternatives: [],
    bottlenecks: [],
    actions: [],
    releaseConditions: [],
    uncovered: [],
    nextReviewAt: null,
    ...overrides,
  }
}

describe('bounded assessment route', () => {
  it('targets the configured Flash subagent read-only with no review authority', () => {
    const decision = resolveAssessmentRoute(shippedReviewers, {
      childDelegation: 'allowed',
      providerAvailable: () => true,
    })
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.route).toEqual({
      kind: 'flash_subagent',
      targetId: 'flash',
      provider: 'spawn',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      readOnly: true,
      reviewAuthority: false,
      bounds: ASSESSMENT_BOUNDS,
    })
    expect(decision.route.reviewAuthority).toBe(false)
    expect(ASSESSMENT_BOUNDS.timeoutMs).toBeGreaterThan(0)
    expect(ASSESSMENT_BOUNDS.maxAttempts).toBeGreaterThan(1)
  })

  it('keeps a visible capability gap without silently falling back to lead or Codex', () => {
    const missing = resolveAssessmentRoute(
      { codex: shippedReviewers.codex },
      { childDelegation: 'allowed' },
      'exec-1',
    )
    expect(missing.ok).toBe(false)
    if (missing.ok) return
    expect(missing.error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(missing.error.executionCode).toBe('CAPABILITY_UNAVAILABLE')
    expect(missing.error.retryable).toBe(true)
    expect(missing.error.details.target).toBe('flash')
    expect(missing.error.details.recovery).toMatchObject({
      action: 'configure_reviewers_flash',
    })
    expect(toExecutionError(missing.error)).toMatchObject({
      code: 'CAPABILITY_UNAVAILABLE',
      retryable: true,
      requiresOwner: false,
      details: { issue: 'CAPABILITY_UNAVAILABLE' },
    })
    const unavailable = resolveAssessmentRoute(shippedReviewers, {
      childDelegation: 'allowed',
      providerAvailable: () => false,
    })
    expect(unavailable.ok).toBe(false)
    if (unavailable.ok) return
    expect(unavailable.error.code).toBe('CAPABILITY_UNAVAILABLE')
  })

  it('allows lead-only implementation with Flash assessment and independent review', () => {
    const decision = resolveAssessmentRoute(shippedReviewers, {
      childDelegation: 'allowed',
      implementationDelegationAllowed: false,
    })
    expect(decision.ok).toBe(true)
    if (decision.ok) expect(decision.route.kind).toBe('flash_subagent')
    expect(
      resolveMandatoryReview({
        required: true,
        restrictions: { childDelegation: 'allowed' },
      }),
    ).toEqual({ required: true, status: 'available', route: 'child_reviewer' })
  })

  it('uses lead assessment under a full child ban and blocks mandatory child review', () => {
    const decision = resolveAssessmentRoute(shippedReviewers, {
      childDelegation: 'forbidden',
    })
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.route.kind).toBe('lead_read_only')
    expect(decision.route.readOnly).toBe(true)
    expect(decision.route.reviewAuthority).toBe(false)
    const blocked = resolveMandatoryReview({
      required: true,
      restrictions: { childDelegation: 'forbidden' },
    })
    expect(blocked).toEqual({
      required: true,
      status: 'blocked',
      code: 'OWNER_DECISION_REQUIRED',
      message:
        'independent review requires a child while every child is forbidden; authenticated owner resolution is required',
      requiresOwner: true,
      noChildStarted: true,
    })
    expect(
      resolveMandatoryReview({
        required: false,
        restrictions: { childDelegation: 'forbidden' },
      }),
    ).toEqual({ required: false, status: 'not_required' })
    expect(
      resolveMandatoryReview({
        required: true,
        restrictions: { childDelegation: 'forbidden' },
        authenticatedResolution: true,
      }),
    ).toEqual({ required: true, status: 'available', route: 'authenticated_alternative' })
  })

  it('builds a bounded read-only request and enforces timeout and retry bounds', async () => {
    const decision = resolveAssessmentRoute(shippedReviewers, { childDelegation: 'allowed' })
    const built = buildAssessmentRequest(makeContext(), decision)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.request.readOnly).toBe(true)
    expect(built.request.reviewAuthority).toBe(false)
    expect(built.request.bounds).toBe(ASSESSMENT_BOUNDS)
    expect(built.request.prompt).toContain('no review authority')
    expect(built.request.obligations).toContain(outcomeObligationId('B'))
    expect(built.request.payload.length).toBeGreaterThan(0)

    let attempts = 0
    const retried = await runBoundedAssessment({
      request: built.request,
      timeoutMs: 50,
      retryDelayMs: 0,
      run: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('transient provider failure')
        return { ok: true }
      },
    })
    expect(retried.ok).toBe(true)
    expect(retried.attempts).toBe(2)

    const timedOut = await runBoundedAssessment({
      request: built.request,
      timeoutMs: 5,
      retryDelayMs: 0,
      run: () => new Promise(() => undefined),
    })
    expect(timedOut.ok).toBe(false)
    if (timedOut.ok) return
    expect(timedOut.error.code).toBe('TIMEOUT')
    expect(timedOut.error.retryable).toBe(true)
    expect(timedOut.attempts).toBe(2)
    expect(timedOut.boundedRecovery).toMatchObject({
      action: 'retry_bounded_assessment',
      maxAttempts: 2,
    })

    const controller = new AbortController()
    controller.abort()
    const stopped = await runBoundedAssessment({
      request: built.request,
      signal: controller.signal,
      run: async () => ({ ok: true }),
    })
    expect(stopped.ok).toBe(false)
    if (!stopped.ok) expect(stopped.error.code).toBe('EXECUTION_STOPPED')
  })

  it('preserves effective Flash options through the real adapter boundary without fallback', async () => {
    const reviewers = {
      ...shippedReviewers,
      flash: {
        provider: 'spawn',
        model: 'deepseek-flash',
        reasoningEffort: 'max',
        agentOptions: { provider: 'spawn', maxTokens: 8192 },
      },
    }
    const decision = resolveAssessmentRoute(reviewers, { childDelegation: 'allowed' })
    expect(decision.ok).toBe(true)
    if (!decision.ok) return
    expect(decision.route).toMatchObject({
      provider: 'spawn',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      agentOptions: { provider: 'spawn', maxTokens: 8192 },
    })
    const built = buildAssessmentRequest(makeContext(), decision)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(buildAssessmentLaunch(built.request)).toMatchObject({
      provider: 'spawn',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      agentOptions: { provider: 'spawn', maxTokens: 8192 },
      delivery: 'caller',
      readOnly: true,
      reviewAuthority: false,
      bounds: ASSESSMENT_BOUNDS,
    })

    const activations: Array<Record<string, unknown>> = []
    const requestedProviders: string[] = []
    const runtime = {
      getProvider: (provider: string) => {
        requestedProviders.push(provider)
        return { id: 'spawn', capabilities: { agentOptions: true } }
      },
      startActivation: async (options: Record<string, unknown>) => {
        activations.push(options)
        return {
          childId: 'child-assess-1',
          name: 'assessment',
          messageId: 'msg-1',
          dispose: async () => undefined,
          result: Promise.resolve({
            output: [{ type: 'text', text: '{}' }],
            stopReason: 'completed',
            structured: { assessmentId: 'assessment-1' },
          }),
        }
      },
    }
    const agent = { id: 'root', session: { id: 'root' }, ctx: { on: () => () => undefined } }
    const ran = await runAssessmentWithRunner({
      request: built.request,
      runner: hostSubagentRunner(runtime as never, agent as never),
      retryDelayMs: 0,
    })
    expect(ran.ok).toBe(true)
    if (ran.ok) expect(ran.route.kind).toBe('flash_subagent')
    expect(requestedProviders).toEqual(['spawn'])
    expect(activations).toHaveLength(1)
    expect(activations[0]).toMatchObject({
      provider: 'spawn',
      delivery: 'caller',
      agentOptions: {
        provider: 'spawn',
        model: 'deepseek-flash',
        reasoningEffort: 'max',
        maxTokens: 4096,
      },
    })
    const prompt = JSON.stringify(activations[0]?.prompt)
    expect(prompt).toContain('Do not edit files')
    expect(prompt).toContain('no review authority')

    const missingRuntime = {
      getProvider: () => undefined,
      startActivation: async () => {
        throw new Error('must not start a substitute route')
      },
    }
    const missing = await runAssessmentWithRunner({
      request: built.request,
      runner: hostSubagentRunner(missingRuntime as never, agent as never),
      retryDelayMs: 0,
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.route.kind).toBe('flash_subagent')
      expect(missing.route.reviewAuthority).toBe(false)
      expect(missing.error.code).toBe('CAPABILITY_UNAVAILABLE')
    }
  })
})

describe('whole-scope assessment validation', () => {
  it('accepts complete validated coverage and rejects stale or partial results', () => {
    const context = makeContext()
    const valid = validateAssessmentResult(context, makeResult())
    expect(valid.ok).toBe(true)
    if (!valid.ok) return
    expect(valid.acceptedPartitions).toEqual([childA])
    expect(valid.rejectedPartitions).toEqual([])
    expect(valid.complete).toBe(true)
    expect(valid.coverageRatio).toBe(1)
    expect(valid.examinedObligationIds).toContain(reviewObligationId('A#1'))

    const staleRevision = validateAssessmentResult(context, makeResult({ scopeRevision: 0 }))
    expect(staleRevision.ok).toBe(false)
    if (!staleRevision.ok) {
      expect(staleRevision.error.code).toBe('STALE_REVISION')
      expect(staleRevision.error.executionCode).toBe('SCOPE_REVISION_STALE')
    }

    const staleInput = validateAssessmentResult(context, makeResult({ inputDigest: 'old' }))
    expect(staleInput.ok).toBe(false)
    if (!staleInput.ok) expect(staleInput.error.code).toBe('STALE_INPUT')

    const staleTrigger = validateAssessmentResult(
      makeContext({
        capturedTriggers: [{ ...intakeTrigger, scopeRevision: 0 }],
      }),
      makeResult(),
    )
    expect(staleTrigger.ok).toBe(false)
    if (!staleTrigger.ok) expect(staleTrigger.error.code).toBe('STALE_REVISION')

    const missingTrigger = validateAssessmentResult(
      makeContext({
        capturedTriggers: [
          intakeTrigger,
          { ...intakeTrigger, triggerId: 'worker-1', kind: 'worker_end', observedAt: 10 },
        ],
      }),
      makeResult(),
    )
    expect(missingTrigger.ok).toBe(false)
    if (!missingTrigger.ok) {
      expect(missingTrigger.error.code).toBe('PARTIAL_COVERAGE')
      expect(missingTrigger.error.details.missingTriggers).toEqual(['worker-1'])
    }

    const extraTrigger = validateAssessmentResult(
      context,
      makeResult({ triggerIds: ['intake-1', 'later-1'] }),
    )
    expect(extraTrigger.ok).toBe(false)
    if (!extraTrigger.ok) {
      expect(extraTrigger.error.code).toBe('STALE_INPUT')
      expect(extraTrigger.error.details.extraTriggers).toEqual(['later-1'])
    }

    const missingOutcome = validateAssessmentResult(
      context,
      makeResult({
        coveredObligations: makeResult().coveredObligations.filter(
          (id) => id !== outcomeObligationId('B'),
        ),
      }),
    )
    expect(missingOutcome.ok).toBe(false)
    if (!missingOutcome.ok) {
      expect(missingOutcome.error.code).toBe('PARTIAL_COVERAGE')
      expect(missingOutcome.error.details.missingObligations).toContain(outcomeObligationId('B'))
    }

    const unknownObligation = validateAssessmentResult(
      context,
      makeResult({ coveredObligations: [...makeResult().coveredObligations, 'outcome:ghost'] }),
    )
    expect(unknownObligation.ok).toBe(false)
    if (!unknownObligation.ok) {
      expect(unknownObligation.error.code).toBe('PARTIAL_COVERAGE')
      expect(unknownObligation.error.details.unknownObligations).toEqual(['outcome:ghost'])
    }
  })

  it('rejects evidence-free serial and busy-pool explanations', () => {
    const context = makeContext({ planHeadings: ['Implement core engine'] })
    for (const claim of [
      constraint(taskObligationId('B', '2.1'), 'sequential work', 'later'),
      constraint(taskObligationId('B', '2.1'), 'same as the existing heading', 'when free'),
      constraint(
        taskObligationId('B', '2.1'),
        'all writing slots are occupied',
        'when a slot is free',
      ),
      constraint(taskObligationId('B', '2.1'), 'Implement core engine.', 'next deadline'),
      constraint(taskObligationId('B', '2.1'), 'bare busy pool', 'when capacity is available'),
      constraint(taskObligationId('B', '2.1'), 'All six writers are busy', 'when a slot is free'),
      constraint(
        taskObligationId('B', '2.1'),
        'every writer is occupied',
        'once capacity becomes available',
      ),
    ]) {
      const outcome = validateAssessmentResult(
        context,
        makeResult({ retainedConstraints: [claim, reviewConstraint] }),
      )
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expect(outcome.error.code).toBe('UNSUPPORTED_SERIAL_CLAIM')
    }
    const supported = validateAssessmentResult(
      context,
      makeResult({ retainedConstraints: [concreteBConstraint, reviewConstraint] }),
    )
    expect(supported.ok).toBe(true)
  })

  it('rejects stale attempts, foreign captured events and missing required deliverables', () => {
    const context = makeContext()
    const wrongAttempt = validateAssessmentResult(
      context,
      makeResult({ assessmentId: 'superseded' }),
    )
    expect(wrongAttempt.ok).toBe(false)
    if (!wrongAttempt.ok) expect(wrongAttempt.error.code).toBe('STALE_INPUT')

    const foreignTrigger = validateAssessmentResult(
      makeContext({
        capturedTriggers: [{ ...intakeTrigger, executionId: 'exec-other' }],
      }),
      makeResult(),
    )
    expect(foreignTrigger.ok).toBe(false)
    if (!foreignTrigger.ok) expect(foreignTrigger.error.code).toBe('STALE_INPUT')

    const duplicateTrigger = validateAssessmentResult(
      makeContext({ capturedTriggers: [intakeTrigger, { ...intakeTrigger }] }),
      makeResult(),
    )
    expect(duplicateTrigger.ok).toBe(false)
    if (!duplicateTrigger.ok) expect(duplicateTrigger.error.code).toBe('INVALID_ASSESSMENT')

    const parentWithDeliverables: PartitionParent = {
      ...parentA,
      requiredDeliverables: ['api', 'ui'],
    }
    const apiChild = createExecutionChild({
      childId: 'a-api-child',
      parentPlanKey: 'A#1',
      parentHeadingFingerprint: 'headA',
      partitionRevision: 1,
      taskIds: ['1.1', '1.2'],
      deliverableSubsets: ['api'],
      paths: ['packages/a/src/'],
      mode: 'write',
    })
    const missingDeliverable = validateAssessmentResult(
      makeContext({
        partitionParents: { 'A#1': parentWithDeliverables, 'B#1': parentB },
      }),
      makeResult({ proposedPartitions: [apiChild] }),
    )
    expect(missingDeliverable.ok).toBe(true)
    if (missingDeliverable.ok) {
      expect(missingDeliverable.complete).toBe(false)
      expect(missingDeliverable.missingDeliverables).toEqual(['ui'])
      expect(missingDeliverable.coverageGaps).toContainEqual(
        expect.objectContaining({
          deliverable: 'ui',
          parentPlanKey: 'A#1',
          source: 'missing_deliverable',
        }),
      )
    }
    const rejectedUi = createExecutionChild({
      childId: 'a-ui-child',
      parentPlanKey: 'A#1',
      parentHeadingFingerprint: 'headA',
      partitionRevision: 1,
      taskIds: ['1.1', '1.2'],
      deliverableSubsets: ['ui'],
      paths: ['../escape/'],
      mode: 'write',
    })
    const rejectedDeliverable = validateAssessmentResult(
      makeContext({
        partitionParents: { 'A#1': parentWithDeliverables, 'B#1': parentB },
      }),
      makeResult({ proposedPartitions: [apiChild, rejectedUi] }),
    )
    expect(rejectedDeliverable.ok).toBe(true)
    if (rejectedDeliverable.ok) {
      expect(rejectedDeliverable.complete).toBe(false)
      expect(rejectedDeliverable.missingDeliverables).toEqual(['ui'])
      expect(rejectedDeliverable.rejectedPartitions).toHaveLength(1)
      expect(rejectedDeliverable.coverageGaps).toContainEqual(
        expect.objectContaining({ deliverable: 'ui', source: 'missing_deliverable' }),
      )
    }
  })

  it('does not substitute a confirmed assignment for decomposition or a justified constraint', () => {
    const lane: ExecutionLane = {
      id: 'b-lane',
      executionId: 'exec-1',
      unitId: 'B',
      kind: 'plan',
      state: 'running',
      owner: 'worker-b',
      taskCoverage: ['2.1'],
      paths: ['packages/b/'],
      mode: 'write',
      dependencies: [],
      fingerprint: 'new',
    }
    const baseAttempt: AssignmentAttempt = {
      assignmentId: 'attempt-1',
      executionId: 'exec-1',
      laneId: 'b-lane',
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'root-1',
      fingerprint: 'new',
      tag: 'lane-tag: B#1',
      generation: 1,
      confirmedAt: 5,
    }
    for (const assignment of [
      baseAttempt,
      { ...baseAttempt, fingerprint: 'old' },
      { ...baseAttempt, endedAt: 6 },
      { ...baseAttempt, confirmedAt: undefined },
    ] as AssignmentAttempt[]) {
      const outcome = validateAssessmentResult(
        {
          ...makeContext(),
          lanes: [lane],
          assignments: [assignment],
        },
        makeResult({ proposedPartitions: [childA], retainedConstraints: [reviewConstraint] }),
      )
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) {
        expect(outcome.error.code).toBe('UNCOVERED_WORK')
        expect(outcome.error.details.unaccountedObligations).toContain(taskObligationId('B', '2.1'))
      }
    }
    const justified = validateAssessmentResult(
      {
        ...makeContext(),
        lanes: [lane],
        assignments: [baseAttempt],
      },
      makeResult({
        proposedPartitions: [childA],
        retainedConstraints: [
          constraint(
            taskObligationId('B', '2.1'),
            'owned by confirmed write lane b-lane under fingerprint new for packages/b/',
            'worker settlement for b-lane observed with verification of task 2.1',
          ),
          reviewConstraint,
        ],
      }),
    )
    expect(justified.ok).toBe(true)
    if (justified.ok) expect(justified.complete).toBe(true)
  })

  it('rejects proposals under an unknown parent key or forged heading fingerprint', () => {
    const forged = createExecutionChild({
      childId: 'a-forged-child',
      parentPlanKey: 'A#2',
      parentHeadingFingerprint: 'forged',
      partitionRevision: 1,
      taskIds: ['1.1', '1.2'],
      deliverableSubsets: [],
      paths: ['packages/a/src/'],
      mode: 'write',
    })
    const unknownParent = validateAssessmentResult(
      makeContext({ partitionParents: { 'A#1': parentA, 'B#1': parentB } }),
      makeResult({ proposedPartitions: [forged] }),
    )
    expect(unknownParent.ok).toBe(true)
    if (unknownParent.ok) {
      expect(unknownParent.acceptedPartitions).toEqual([])
      expect(unknownParent.complete).toBe(false)
      expect(unknownParent.rejectedPartitions[0]?.issues.map((item) => item.code)).toContain(
        'INVALID_PARTITION',
      )
      expect(unknownParent.coverageGaps.length).toBeGreaterThan(0)
    }
    const forgedFingerprint = validateAssessmentResult(
      makeContext({
        partitionParents: {
          'A#1': { ...parentA, headingFingerprint: '' },
          'B#1': parentB,
        },
      }),
      makeResult({ proposedPartitions: [childA] }),
    )
    expect(forgedFingerprint.ok).toBe(true)
    if (forgedFingerprint.ok) {
      expect(forgedFingerprint.acceptedPartitions).toEqual([])
      expect(forgedFingerprint.complete).toBe(false)
      expect(forgedFingerprint.rejectedPartitions[0]?.issues.map((item) => item.code)).toContain(
        'INVALID_FINGERPRINT',
      )
    }
  })

  it('holds cross-parent write conflicts unless dependency ordering is confirmed', () => {
    const sharedAuth = makeAuthorization({
      allowedPaths: { A: ['packages/demo/'], B: ['packages/demo/'] },
    })
    const sharedParentA: PartitionParent = { ...parentA, paths: ['packages/demo/'] }
    const sharedParentB: PartitionParent = { ...parentB, paths: ['packages/demo/'] }
    const sharedA = createExecutionChild({
      childId: 'shared-a',
      parentPlanKey: 'A#1',
      parentHeadingFingerprint: 'headA',
      partitionRevision: 1,
      taskIds: ['1.1', '1.2'],
      deliverableSubsets: [],
      paths: ['packages/demo/shared/'],
      mode: 'write',
    })
    const sharedB = createExecutionChild({
      childId: 'shared-b',
      parentPlanKey: 'B#1',
      parentHeadingFingerprint: 'headB',
      partitionRevision: 1,
      taskIds: ['2.1'],
      deliverableSubsets: [],
      paths: ['packages/demo/shared/'],
      mode: 'write',
    })
    const base = {
      executionId: 'exec-1',
      scopeRevision: 1,
      authorization: sharedAuth,
      units,
      partitionParents: { 'A#1': sharedParentA, 'B#1': sharedParentB },
      proposed: [sharedA, sharedB],
    }
    const conflict = validateProposedPartitions(base)
    expect(conflict.accepted).toEqual([])
    expect(conflict.rejected).toHaveLength(2)
    expect(conflict.rejected.flatMap((item) => item.issues.map((x) => x.code))).toEqual([
      'WRITE_CONFLICT',
      'WRITE_CONFLICT',
    ])
    const ordered = validateProposedPartitions({
      ...base,
      partitionDependencies: { 'shared-b': ['shared-a'] },
    })
    expect(ordered.accepted.map((child) => child.childId)).toEqual(['shared-a', 'shared-b'])
    expect(ordered.ordering).toContainEqual({
      before: 'shared-a',
      after: 'shared-b',
      path: 'packages/demo/shared/',
    })
  })

  it('returns structured errors for malformed partition payloads instead of throwing', () => {
    const malformed = validateAssessmentResult(makeContext(), {
      ...makeResult(),
      proposedPartitions: [{ childId: 7 }],
    })
    expect(malformed.ok).toBe(false)
    if (!malformed.ok) expect(malformed.error.code).toBe('INVALID_ASSESSMENT')

    const malformedChild = validateAssessmentResult(makeContext(), {
      ...makeResult(),
      proposedPartitions: [{ ...childA, taskIds: 't1' }],
    })
    expect(malformedChild.ok).toBe(false)
    if (!malformedChild.ok) expect(malformedChild.error.code).toBe('INVALID_ASSESSMENT')

    const suspendedWithDeadline = validateAssessmentResult(
      makeContext(),
      makeResult({ suspension: 'owner_decision', nextReviewAt: 100 }),
    )
    expect(suspendedWithDeadline.ok).toBe(false)
    if (!suspendedWithDeadline.ok) {
      expect(suspendedWithDeadline.error.code).toBe('INVALID_ASSESSMENT')
    }
  })

  it('requires every unfinished obligation to have a route, assignment, constraint or explicit gap', () => {
    const missing = validateAssessmentResult(
      makeContext(),
      makeResult({ retainedConstraints: [reviewConstraint] }),
    )
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error.code).toBe('UNCOVERED_WORK')
      expect(missing.error.details.unaccountedObligations).toContain(taskObligationId('B', '2.1'))
    }

    const explicit = validateAssessmentResult(
      makeContext(),
      makeResult({
        retainedConstraints: [reviewConstraint],
        uncovered: [`${taskObligationId('B', '2.1')}: awaiting authenticated owner decision`],
      }),
    )
    expect(explicit.ok).toBe(true)
    if (!explicit.ok) return
    expect(explicit.complete).toBe(false)
    expect(explicit.coverageGaps).toContainEqual({
      obligationId: taskObligationId('B', '2.1'),
      reason: 'awaiting authenticated owner decision',
      source: 'uncovered',
    })

    const unknownGap = validateAssessmentResult(
      makeContext(),
      makeResult({ uncovered: ['task:ghost:9: no such obligation'] }),
    )
    expect(unknownGap.ok).toBe(false)
    if (!unknownGap.ok) expect(unknownGap.error.code).toBe('UNCOVERED_WORK')
  })

  it('withholds invalid partitions while releasing valid siblings', () => {
    const unauthorizedChild: ExecutionChild = createExecutionChild({
      childId: 'b-child-bad-path',
      parentPlanKey: 'B#1',
      parentHeadingFingerprint: 'headB',
      partitionRevision: 1,
      taskIds: ['2.1'],
      deliverableSubsets: [],
      paths: ['packages/outside/'],
      mode: 'write',
    })
    const badPath = validateAssessmentResult(
      makeContext(),
      makeResult({
        proposedPartitions: [childA, unauthorizedChild],
        retainedConstraints: [reviewConstraint],
      }),
    )
    expect(badPath.ok).toBe(true)
    if (!badPath.ok) return
    expect(badPath.acceptedPartitions).toEqual([childA])
    expect(badPath.rejectedPartitions).toHaveLength(1)
    expect(badPath.rejectedPartitions[0]?.issues.map((item) => item.code)).toContain(
      'PATH_NOT_AUTHORIZED',
    )
    expect(badPath.complete).toBe(false)
    expect(badPath.coverageGaps).toContainEqual(
      expect.objectContaining({
        obligationId: taskObligationId('B', '2.1'),
        source: 'rejected_partition',
      }),
    )

    const badPrerequisite = validateAssessmentResult(
      makeContext({ partitionDependencies: { 'b-child-1': ['missing-target'] } }),
      makeResult({
        proposedPartitions: [childA, childB],
        retainedConstraints: [reviewConstraint],
      }),
    )
    expect(badPrerequisite.ok).toBe(true)
    if (!badPrerequisite.ok) return
    expect(badPrerequisite.acceptedPartitions).toEqual([childA])
    expect(badPrerequisite.rejectedPartitions[0]?.issues.map((item) => item.code)).toContain(
      'UNKNOWN_PREREQUISITE',
    )
    expect(badPrerequisite.complete).toBe(false)
  })

  it('requires decomposition or a justified limitation for a working large lane', () => {
    const lane: ExecutionLane = {
      id: 'b-lane',
      executionId: 'exec-1',
      unitId: 'B',
      kind: 'plan',
      state: 'running',
      owner: 'worker-b',
      taskCoverage: ['2.1'],
      paths: ['packages/b/'],
      mode: 'write',
      dependencies: [],
      fingerprint: 'fingerprint-b',
    }
    const attempt = (attemptState: AssignmentAttempt['attemptState']): AssignmentAttempt => ({
      assignmentId: 'attempt-1',
      executionId: 'exec-1',
      laneId: 'b-lane',
      kind: 'activation',
      attemptState,
      parentSessionId: 'root-1',
      fingerprint: 'fingerprint-b',
      tag: 'lane-tag: B#1',
      generation: 1,
    })
    const baseContext = makeContext()
    const submitted = validateAssessmentResult(
      {
        ...baseContext,
        lanes: [lane],
        assignments: [attempt('submitted')],
      },
      makeResult({ proposedPartitions: [childA], retainedConstraints: [reviewConstraint] }),
    )
    expect(submitted.ok).toBe(false)
    if (!submitted.ok) {
      expect(submitted.error.code).toBe('UNCOVERED_WORK')
      expect(submitted.error.details.unaccountedObligations).toContain(taskObligationId('B', '2.1'))
    }
    const confirmed = validateAssessmentResult(
      {
        ...baseContext,
        lanes: [lane],
        assignments: [{ ...attempt('confirmed'), confirmedAt: 5 }],
      },
      makeResult({ proposedPartitions: [childA], retainedConstraints: [reviewConstraint] }),
    )
    expect(confirmed.ok).toBe(false)
    if (!confirmed.ok) {
      expect(confirmed.error.code).toBe('UNCOVERED_WORK')
      expect(confirmed.error.details.unaccountedObligations).toContain(taskObligationId('B', '2.1'))
    }
    const constrained = validateAssessmentResult(
      {
        ...baseContext,
        lanes: [lane],
        assignments: [{ ...attempt('confirmed'), confirmedAt: 5 }],
      },
      makeResult({
        proposedPartitions: [childA],
        retainedConstraints: [concreteBConstraint, reviewConstraint],
      }),
    )
    expect(constrained.ok).toBe(true)
    if (constrained.ok) expect(constrained.complete).toBe(true)
  })

  it('records a proven empty remainder synchronously and rejects an unproven one', () => {
    const settled = acceptedObligations(makeAuthorization(), units, [reviewObligation]).map(
      (item) => item.id,
    )
    const empty = recordEmptyRemainderAssessment(
      makeContext({ settledObligations: settled, derivedObligations: [reviewObligation] }),
    )
    expect(empty.ok).toBe(true)
    if (!empty.ok) return
    expect(empty.assessment.proposedPartitions).toEqual([])
    expect(empty.assessment.retainedConstraints).toEqual([])
    expect(empty.assessment.uncovered).toEqual([])
    expect(empty.assessment.coveredObligations).toEqual(
      expect.arrayContaining([outcomeObligationId('A'), taskObligationId('B', '2.1')]),
    )
    expect(empty.assessment.nextReviewAt).toBeNull()

    const unproven = recordEmptyRemainderAssessment(
      makeContext({
        settledObligations: settled.filter((id) => id !== outcomeObligationId('B')),
      }),
    )
    expect(unproven.ok).toBe(false)
    if (!unproven.ok) {
      expect(unproven.error.code).toBe('EMPTY_REMAINDER_UNPROVEN')
      expect(unproven.error.details.remainingObligations).toContain(outcomeObligationId('B'))
    }

    const claimsEmpty = validateAssessmentResult(
      makeContext({ derivedObligations: [] }),
      makeResult({
        coveredObligations: makeResult().coveredObligations.filter(
          (id) => id !== reviewObligationId('A#1'),
        ),
        proposedPartitions: [],
        retainedConstraints: [],
        uncovered: [],
      }),
    )
    expect(claimsEmpty.ok).toBe(false)
    if (!claimsEmpty.ok) expect(claimsEmpty.error.code).toBe('EMPTY_REMAINDER_UNPROVEN')
  })

  it('releases a validated unit immediately while another planner is slow', async () => {
    const fast = Promise.resolve(childA)
    let releaseSlow: ((child: ExecutionChild) => void) | undefined
    let slowResolved = false
    const slow = new Promise<ExecutionChild>((resolve) => {
      releaseSlow = (child) => {
        slowResolved = true
        resolve(child)
      }
    })
    const dispatched: string[] = []
    const validateChild = (child: ExecutionChild): void => {
      const outcome = validateProposedPartitions({
        executionId: 'exec-1',
        scopeRevision: 1,
        authorization: makeAuthorization(),
        units,
        partitionParents: {
          [child.parentPlanKey]: child.parentPlanKey === 'A#1' ? parentA : parentB,
        },
        proposed: [child],
      })
      for (const accepted of outcome.accepted) dispatched.push(accepted.childId)
    }
    await fast.then(validateChild)
    expect(dispatched).toEqual(['a-child-1'])
    expect(slowResolved).toBe(false)
    releaseSlow?.(childB)
    await slow.then(validateChild)
    expect(dispatched).toEqual(['a-child-1', 'b-child-1'])
  })
})

describe('execution-child partitions', () => {
  const parent: PartitionParent = {
    planKey: 'add-feature#7',
    parentLaneId: 'add-feature#7',
    headingFingerprint: 'head7',
    unfinishedTaskIds: ['t7', 't8', 't9'],
    paths: ['packages/demo/'],
    mode: 'write',
  }
  const child = (
    childId: string,
    taskIds: readonly string[],
    paths: readonly string[],
    extra: Partial<Omit<ExecutionChild, 'fingerprint'>> = {},
  ): ExecutionChild =>
    createExecutionChild({
      childId,
      parentPlanKey: 'add-feature#7',
      parentHeadingFingerprint: 'head7',
      partitionRevision: 1,
      taskIds,
      deliverableSubsets: [],
      paths,
      mode: 'write',
      ...extra,
    })
  const c1 = child('demo-7-a', ['t7'], ['packages/demo/a/'])
  const c2 = child('demo-7-b', ['t8', 't9'], ['packages/demo/b/'])

  it('validates a complete disjoint child partition of the unfinished parent scope', () => {
    const outcome = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [c1, c2],
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.accepted).toEqual([c1, c2])
    expect(outcome.uncoveredTaskIds).toEqual([])
  })

  it('rejects incomplete partitions, unknown tasks, bad ids, fingerprints and paths', () => {
    const incomplete = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [c1],
    })
    expect(incomplete.ok).toBe(false)
    expect(incomplete.accepted).toEqual([c1])
    expect(incomplete.uncoveredTaskIds).toEqual(['t8', 't9'])
    expect(incomplete.issues.map((item) => item.code)).toContain('INCOMPLETE_PARTITION')

    const unknownTask = child('demo-7-x', ['t99'], ['packages/demo/x/'])
    const unknown = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [unknownTask],
    })
    expect(unknown.rejected[0]?.issues.map((item) => item.code)).toContain('UNKNOWN_TASK')

    const badId = child('Bad Id', ['t7'], ['packages/demo/x/'])
    const badIdOutcome = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [badId],
    })
    expect(badIdOutcome.rejected[0]?.issues.map((item) => item.code)).toContain('INVALID_CHILD_ID')

    const staleFingerprint = { ...c1, fingerprint: 'deadbeefdeadbeef' }
    const fingerprintOutcome = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [staleFingerprint],
    })
    expect(fingerprintOutcome.rejected[0]?.issues.map((item) => item.code)).toContain(
      'INVALID_FINGERPRINT',
    )

    const badPath = child('demo-7-p', ['t7'], ['../escape.ts'])
    const pathOutcome = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [badPath],
    })
    expect(pathOutcome.rejected[0]?.issues.map((item) => item.code)).toContain('INVALID_PATH')

    const outside = child('demo-7-o', ['t7'], ['packages/other/'])
    const outsideOutcome = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [outside],
    })
    expect(outsideOutcome.rejected[0]?.issues.map((item) => item.code)).toContain(
      'PATH_NOT_AUTHORIZED',
    )

    const duplicate = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [c1, c1, c2],
    })
    const duplicateCodes = duplicate.rejected.flatMap((item) => item.issues.map((x) => x.code))
    expect(duplicateCodes).toContain('DUPLICATE_CHILD_ID')
  })

  it('allows a shared task only with disjoint deliverable subsets and required deliverables', () => {
    const sharedParent: PartitionParent = {
      ...parent,
      unfinishedTaskIds: ['t7'],
      requiredDeliverables: ['api', 'ui'],
    }
    const api = child('demo-7-api', ['t7'], ['packages/demo/api/'], {
      deliverableSubsets: ['api'],
    })
    const ui = child('demo-7-ui', ['t7'], ['packages/demo/ui/'], {
      deliverableSubsets: ['ui'],
    })
    const valid = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: sharedParent,
      proposed: [api, ui],
    })
    expect(valid.ok).toBe(true)
    expect(valid.accepted).toEqual([api, ui])

    const missingDeliverable = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: { ...sharedParent, requiredDeliverables: ['api', 'ui', 'docs'] },
      proposed: [api, ui],
    })
    expect(missingDeliverable.ok).toBe(false)
    expect(missingDeliverable.missingDeliverables).toEqual(['docs'])

    const overlappingDeliverable = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: sharedParent,
      proposed: [api, { ...ui, deliverableSubsets: ['api'] }],
    })
    expect(overlappingDeliverable.ok).toBe(false)
    const codes = overlappingDeliverable.rejected.flatMap((item) => item.issues.map((x) => x.code))
    expect(codes).toContain('DUPLICATE_TASK_COVERAGE')
  })

  it('rejects overlapping writes unless dependency ordering serializes ownership', () => {
    const a = child('demo-7-up-a', ['t7'], ['packages/demo/shared/output.ts'])
    const b = child('demo-7-up-b', ['t8'], ['packages/demo/shared/output.ts'])
    const disjoint = child('demo-7-up-c', ['t9'], ['packages/demo/other.ts'])
    const unordered = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [a, b, disjoint],
    })
    expect(unordered.ok).toBe(false)
    expect(unordered.accepted).toEqual([disjoint])
    expect(unordered.rejected).toHaveLength(2)
    for (const rejected of unordered.rejected) {
      expect(rejected.issues.map((item) => item.code)).toContain('WRITE_CONFLICT')
    }
    expect(unordered.uncoveredTaskIds).toEqual(['t7', 't8'])

    const ordered = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [a, b, disjoint],
      dependencies: { 'demo-7-up-b': ['demo-7-up-a'] },
    })
    expect(ordered.ok).toBe(true)
    expect(ordered.accepted).toEqual([a, b, disjoint])
    expect(ordered.ordering).toEqual([
      { before: 'demo-7-up-a', after: 'demo-7-up-b', path: 'packages/demo/shared/output.ts' },
    ])
  })

  it('requires explicit ownership or serialized integration for shared outputs', () => {
    const sharedPath = 'packages/setup/cordis.patch.yml'
    const a = child('demo-7-sh-a', ['t7'], [sharedPath, 'packages/demo/a/'])
    const b = child('demo-7-sh-b', ['t8'], [sharedPath, 'packages/demo/b/'])
    const scopedParent: PartitionParent = {
      ...parent,
      unfinishedTaskIds: ['t7', 't8', 't9'],
      paths: ['packages/demo/', sharedPath],
    }
    const unowned = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: scopedParent,
      proposed: [a, b],
      sharedOutputPaths: [sharedPath],
    })
    expect(unowned.ok).toBe(false)
    expect(unowned.rejected.flatMap((item) => item.issues.map((x) => x.code))).toContain(
      'SHARED_OUTPUT_CONFLICT',
    )

    const ownedParent: PartitionParent = {
      ...scopedParent,
      unfinishedTaskIds: ['t7'],
    }
    const ownedChild = child('demo-7-sh-owner', ['t7'], [sharedPath])
    const owned = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: ownedParent,
      proposed: [ownedChild],
      sharedOutputPaths: [sharedPath],
      sharedOutputs: { [sharedPath]: { ownerChildId: 'demo-7-sh-owner' } },
    })
    expect(owned.ok).toBe(true)

    const nonOwner = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: { ...scopedParent, unfinishedTaskIds: ['t7', 't8'] },
      proposed: [
        child('demo-7-sh-a', ['t7'], ['packages/demo/a/']),
        child('demo-7-sh-b', ['t8'], [sharedPath, 'packages/demo/b/']),
      ],
      sharedOutputPaths: [sharedPath],
      sharedOutputs: { [sharedPath]: { ownerChildId: 'demo-7-sh-b' } },
    })
    expect(nonOwner.ok).toBe(true)
    expect(nonOwner.accepted.map((item) => item.childId).sort()).toEqual([
      'demo-7-sh-a',
      'demo-7-sh-b',
    ])

    const serializedOrdered = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: { ...scopedParent, unfinishedTaskIds: ['t7', 't8'] },
      proposed: [a, b],
      sharedOutputPaths: [sharedPath],
      sharedOutputs: { [sharedPath]: { serializedIntegration: 'integration-lane' } },
      dependencies: { 'demo-7-sh-b': ['demo-7-sh-a'] },
    })
    expect(serializedOrdered.ok).toBe(true)
    const serializedUnordered = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: { ...scopedParent, unfinishedTaskIds: ['t7', 't8'] },
      proposed: [a, b],
      sharedOutputPaths: [sharedPath],
      sharedOutputs: { [sharedPath]: { serializedIntegration: 'integration-lane' } },
    })
    expect(serializedUnordered.ok).toBe(false)
  })

  it('withholds a split of an active broad writer until verified relinquishment', () => {
    const activeParent: PartitionParent = {
      planKey: 'add-feature#7',
      parentLaneId: 'demo-7-b',
      headingFingerprint: 'head7',
      unfinishedTaskIds: ['t8', 't9'],
      paths: ['packages/demo/b/'],
      mode: 'write',
      state: 'running',
    }
    const existingLane: ExecutionLane = {
      id: 'demo-7-b',
      executionId: 'exec-1',
      unitId: 'add-feature',
      kind: 'child',
      state: 'running',
      owner: 'worker-b',
      taskCoverage: ['t8', 't9'],
      paths: ['packages/demo/b/'],
      mode: 'write',
      dependencies: [],
      fingerprint: 'lane-b',
      child: c2,
    }
    const confirmed: AssignmentAttempt = {
      assignmentId: 'attempt-b',
      executionId: 'exec-1',
      laneId: 'demo-7-b',
      kind: 'activation',
      attemptState: 'confirmed',
      parentSessionId: 'root-1',
      fingerprint: 'lane-b',
      tag: 'lane-tag: add-feature#7',
      generation: 1,
      startedAt: 2,
      confirmedAt: 2,
    }
    const b1 = child('demo-7-b1', ['t8'], ['packages/demo/b/api/'], {
      partitionRevision: 2,
    })
    const b2 = child('demo-7-b2', ['t9'], ['packages/demo/b/ui/'], {
      partitionRevision: 2,
    })
    const blocked = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: activeParent,
      proposed: [b1, b2],
      existingLanes: [existingLane],
      assignments: [confirmed],
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.accepted).toEqual([])
    expect(blocked.rejected).toHaveLength(2)
    for (const rejected of blocked.rejected) {
      expect(rejected.issues.map((item) => item.code)).toContain('RELINQUISHMENT_REQUIRED')
    }
    const partialRelease = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: activeParent,
      proposed: [b1, b2],
      existingLanes: [existingLane],
      assignments: [confirmed],
      verifiedRelinquishments: [
        {
          laneId: 'demo-7-b',
          verifiedAt: 10,
          revision: 'rev-b',
          releasedTaskIds: ['t8'],
          releasedPaths: ['packages/demo/b/'],
          executionId: 'exec-1',
          scopeRevision: 1,
          attemptId: 'attempt-b',
          generation: 1,
          fingerprint: 'lane-b',
        },
      ],
    })
    expect(partialRelease.ok).toBe(false)
    const released = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: activeParent,
      proposed: [b1, b2],
      existingLanes: [existingLane],
      assignments: [confirmed],
      verifiedRelinquishments: [
        {
          laneId: 'demo-7-b',
          verifiedAt: 10,
          revision: 'rev-b',
          releasedTaskIds: ['t8', 't9'],
          releasedPaths: ['packages/demo/b/'],
          executionId: 'exec-1',
          scopeRevision: 1,
          attemptId: 'attempt-b',
          generation: 1,
          fingerprint: 'lane-b',
        },
      ],
    })
    expect(released.ok).toBe(true)
    expect(released.accepted).toEqual([b1, b2])

    const staleOldOwner = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: activeParent,
      proposed: [b1, b2],
      existingLanes: [existingLane],
      assignments: [{ ...confirmed, startedAt: 12, confirmedAt: 12 }],
      verifiedRelinquishments: [
        {
          laneId: 'demo-7-b',
          verifiedAt: 10,
          revision: 'old',
          releasedTaskIds: ['t8', 't9'],
          releasedPaths: ['packages/demo/b/'],
          executionId: 'exec-1',
          scopeRevision: 1,
          attemptId: 'attempt-b',
          generation: 1,
          fingerprint: 'lane-b',
        },
      ],
    })
    expect(staleOldOwner.ok).toBe(false)
    expect(staleOldOwner.accepted).toEqual([])
    for (const rejected of staleOldOwner.rejected) {
      expect(rejected.issues.map((item) => item.code)).toContain('RELINQUISHMENT_REQUIRED')
    }

    const unbound = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent: activeParent,
      proposed: [b1, b2],
      existingLanes: [existingLane],
      assignments: [confirmed],
      verifiedRelinquishments: [
        {
          laneId: 'demo-7-b',
          verifiedAt: 10,
          revision: 'rev-b',
          releasedTaskIds: ['t8', 't9'],
          releasedPaths: ['packages/demo/b/'],
        },
      ],
    })
    expect(unbound.ok).toBe(false)
    expect(unbound.accepted).toEqual([])
  })

  it('rejects unknown prerequisites and dependency cycles among children', () => {
    const unknown = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [c1, c2],
      dependencies: { 'demo-7-b': ['not-a-lane'] },
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.accepted).toEqual([c1])
    expect(unknown.rejected[0]?.issues.map((item) => item.code)).toContain('UNKNOWN_PREREQUISITE')

    const cycle = validateExecutionPartition({
      executionId: 'exec-1',
      scopeRevision: 1,
      parent,
      proposed: [c1, c2],
      dependencies: { 'demo-7-a': ['demo-7-b'], 'demo-7-b': ['demo-7-a'] },
    })
    expect(cycle.ok).toBe(false)
    expect(cycle.accepted).toEqual([])
    const cycleCodes = cycle.rejected.flatMap((item) => item.issues.map((x) => x.code))
    expect(cycleCodes).toContain('DEPENDENCY_CYCLE')
  })
})

describe('dependency release and conflict analysis', () => {
  const commits = {
    base: [],
    contract: ['base'],
    contractDescendant: ['contract'],
    behaviorImpl: ['contractDescendant'],
    behaviorDescendant: ['behaviorImpl'],
  }

  it('releases interface consumers on a committed contract while holding behavior and stale checkouts', () => {
    const contract: DependencyFact = {
      kind: 'contract_committed',
      targetId: 'feature-api',
      revision: 'contract',
      verifiedAt: 100,
    }
    const world: DependencyWorld = {
      facts: [contract],
      commitParents: commits,
      checkouts: {
        interfaceA: 'contract',
        interfaceB: 'contractDescendant',
        behavior: 'behaviorDescendant',
        stale: 'base',
      },
    }
    const lanes: readonly LaneDependencyInput[] = [
      {
        laneId: 'interfaceA',
        prerequisites: [
          { kind: 'contract_committed', targetId: 'feature-api', requiredRevision: 'contract' },
        ],
      },
      {
        laneId: 'interfaceB',
        prerequisites: [
          { kind: 'contract_committed', targetId: 'feature-api', requiredRevision: 'contract' },
        ],
      },
      {
        laneId: 'behavior',
        prerequisites: [
          {
            kind: 'implementation_ready',
            targetId: 'feature-api',
            requiredRevision: 'behaviorImpl',
          },
        ],
      },
      {
        laneId: 'stale',
        prerequisites: [
          { kind: 'contract_committed', targetId: 'feature-api', requiredRevision: 'contract' },
        ],
      },
    ]
    const early = evaluateReadiness(lanes, world)
    expect(early.readyLaneIds).toEqual(['interfaceA', 'interfaceB'])
    expect(early.lanes.find((item) => item.laneId === 'behavior')?.blockers[0]).toMatchObject({
      code: 'PREREQUISITE_UNSATISFIED',
      prerequisite: { kind: 'implementation_ready' },
    })
    expect(early.lanes.find((item) => item.laneId === 'stale')?.blockers[0]).toMatchObject({
      code: 'REVISION_UNAVAILABLE',
      prerequisite: { kind: 'contract_committed' },
    })

    const withBehavior: DependencyWorld = {
      ...world,
      facts: [
        contract,
        {
          kind: 'implementation_ready',
          targetId: 'feature-api',
          revision: 'behaviorImpl',
          verifiedAt: 200,
        },
      ],
    }
    const afterBehavior = evaluateReadiness(lanes, withBehavior)
    expect(afterBehavior.readyLaneIds).toEqual(['interfaceA', 'interfaceB', 'behavior'])
    expect(afterBehavior.lanes.find((item) => item.laneId === 'stale')?.ready).toBe(false)

    const refreshed: DependencyWorld = {
      ...withBehavior,
      checkouts: { ...withBehavior.checkouts, stale: 'contractDescendant' },
    }
    expect(evaluateReadiness(lanes, refreshed).readyLaneIds).toContain('stale')

    expect(revisionContains(commits, 'behaviorDescendant', 'contract')).toBe(true)
    expect(revisionContains(commits, 'base', 'contract')).toBe(false)
    expect(
      evaluateReadiness(
        [
          {
            laneId: 'unverified',
            prerequisites: [{ kind: 'contract_committed', targetId: 'feature-api' }],
          },
        ],
        { ...world, checkouts: {} },
      ).lanes[0]?.blockers[0]?.code,
    ).toBe('CHECKOUT_UNVERIFIED')
    expect(
      evaluateReadiness(
        [
          {
            laneId: 'mismatch',
            prerequisites: [
              { kind: 'contract_committed', targetId: 'feature-api', requiredRevision: 'other' },
            ],
          },
        ],
        world,
      ).lanes[0]?.blockers[0]?.code,
    ).toBe('PREREQUISITE_REVISION_MISMATCH')
  })

  it('evaluates review, integration, resource and authenticated owner-decision prerequisites', () => {
    const facts: DependencyFact[] = [
      { kind: 'review_passed', targetId: 'A#1', revision: 'revR', verifiedAt: 1 },
      { kind: 'integrated', targetId: 'A#1', revision: 'revI', verifiedAt: 2 },
      { kind: 'resource_released', targetId: 'resource:integration-build', verifiedAt: 3 },
      {
        kind: 'owner_decision_received',
        targetId: 'decision-1',
        authenticated: true,
        verifiedAt: 4,
      },
    ]
    const world: DependencyWorld = { facts }
    const lanes: readonly LaneDependencyInput[] = [
      {
        laneId: 'reviewed',
        prerequisites: [{ kind: 'review_passed', targetId: 'A#1', requiredRevision: 'revR' }],
      },
      {
        laneId: 'integrated',
        prerequisites: [{ kind: 'integrated', targetId: 'A#1', requiredRevision: 'revI' }],
      },
      {
        laneId: 'resource',
        prerequisites: [{ kind: 'resource_released', targetId: 'resource:integration-build' }],
      },
      {
        laneId: 'decided',
        prerequisites: [{ kind: 'owner_decision_received', targetId: 'decision-1' }],
      },
      {
        laneId: 'wrongIntegration',
        prerequisites: [{ kind: 'integrated', targetId: 'A#1', requiredRevision: 'revOther' }],
      },
      {
        laneId: 'waitingResource',
        prerequisites: [{ kind: 'resource_released', targetId: 'resource:other' }],
      },
    ]
    const readiness = evaluateReadiness(lanes, world)
    expect(readiness.readyLaneIds).toEqual(['reviewed', 'integrated', 'resource', 'decided'])
    expect(
      readiness.lanes.find((item) => item.laneId === 'wrongIntegration')?.blockers[0]?.code,
    ).toBe('PREREQUISITE_REVISION_MISMATCH')
    expect(
      readiness.lanes.find((item) => item.laneId === 'waitingResource')?.blockers[0]?.code,
    ).toBe('PREREQUISITE_UNSATISFIED')

    const unauthenticated = evaluateReadiness(
      [
        {
          laneId: 'decided',
          prerequisites: [{ kind: 'owner_decision_received', targetId: 'owner-q' }],
        },
      ],
      {
        facts: [
          {
            kind: 'owner_decision_received',
            targetId: 'owner-q',
            authenticated: false,
            verifiedAt: 5,
          },
        ],
      },
    )
    expect(unauthenticated.lanes[0]?.blockers[0]?.code).toBe('OWNER_DECISION_UNAUTHENTICATED')
  })

  it('identifies dependency cycles while unrelated lanes stay runnable', () => {
    const lanes: readonly LaneDependencyInput[] = [
      {
        laneId: 'a',
        prerequisites: [{ kind: 'implementation_ready', targetId: 'b' }],
      },
      {
        laneId: 'b',
        prerequisites: [{ kind: 'implementation_ready', targetId: 'a' }],
      },
      { laneId: 'c', prerequisites: [] },
      { laneId: 'self', prerequisites: [{ kind: 'implementation_ready', targetId: 'self' }] },
    ]
    const readiness = evaluateReadiness(lanes, { facts: [] })
    expect(readiness.cycles).toEqual([['a', 'b'], ['self']])
    expect(readiness.readyLaneIds).toEqual(['c'])
    expect(readiness.lanes.find((item) => item.laneId === 'a')?.blockers[0]?.code).toBe(
      'DEPENDENCY_CYCLE',
    )
    expect(readiness.lanes.find((item) => item.laneId === 'self')?.blockers[0]?.code).toBe(
      'DEPENDENCY_CYCLE',
    )
    expect(findDependencyCycles({ a: ['b'], b: ['a'], c: ['a'] })).toEqual([['a', 'b']])
  })

  it('builds waiting cycles only from unsatisfied prerequisites after fact and revision checks', () => {
    const lanes: readonly LaneDependencyInput[] = [
      {
        laneId: 'a',
        prerequisites: [
          { kind: 'implementation_ready', targetId: 'feature-b', requiredRevision: 'b-impl' },
        ],
      },
      {
        laneId: 'b',
        prerequisites: [
          { kind: 'contract_committed', targetId: 'interface-a', requiredRevision: 'contract' },
        ],
      },
    ]
    const interfaceFact: DependencyFact = {
      kind: 'contract_committed',
      targetId: 'interface-a',
      revision: 'contract',
      verifiedAt: 1,
    }
    const initially: DependencyWorld = {
      facts: [interfaceFact],
      checkouts: { a: 'b-impl', b: 'contract' },
    }
    const first = evaluateReadiness(lanes, initially)
    expect(first.cycles).toEqual([])
    expect(first.readyLaneIds).toEqual(['b'])
    expect(first.lanes.find((item) => item.laneId === 'a')?.blockers[0]?.code).toBe(
      'PREREQUISITE_UNSATISFIED',
    )
    const released = evaluateReadiness(lanes, {
      ...initially,
      facts: [
        interfaceFact,
        { kind: 'implementation_ready', targetId: 'feature-b', revision: 'b-impl', verifiedAt: 2 },
      ],
    })
    expect(released.cycles).toEqual([])
    expect(released.readyLaneIds).toEqual(['a', 'b'])

    const stillCyclic = evaluateReadiness(
      [
        {
          laneId: 'x',
          prerequisites: [{ kind: 'implementation_ready', targetId: 'y' }],
        },
        {
          laneId: 'y',
          prerequisites: [{ kind: 'contract_committed', targetId: 'x' }],
        },
      ],
      { facts: [] },
    )
    expect(stillCyclic.cycles).toEqual([['x', 'y']])
    expect(stillCyclic.readyLaneIds).toEqual([])
  })

  it('splits conflicting write claims by dependency ordering and ignores read lanes', () => {
    const claims = [
      { laneId: 'a', paths: ['packages/x/shared.ts'], mode: 'write' as const },
      { laneId: 'b', paths: ['packages/x/shared.ts'], mode: 'write' as const },
      { laneId: 'r', paths: ['packages/x/shared.ts'], mode: 'read' as const },
    ]
    expect(findWriteConflicts(claims)).toEqual([
      { path: 'packages/x/shared.ts', lanes: ['a', 'b'] },
    ])
    const ordered = analyzeWriteConflicts(claims, { b: ['a'] })
    expect(ordered.conflicts).toEqual([])
    expect(ordered.ordered).toEqual([{ before: 'a', after: 'b', path: 'packages/x/shared.ts' }])
    expect(pathsOverlap('packages/x', 'packages/x/a.ts')).toBe(true)
    expect(pathsOverlap('packages/x', 'packages/xy/a.ts')).toBe(false)
    expect(dependencyClosure({ a: ['b'], b: ['a'], c: ['a'] }).get('c')).toEqual(
      new Set(['a', 'b']),
    )
  })
})

describe('change-level dependency scheduling', () => {
  const dependency = (
    change: string,
    predecessor: string,
    kind: ChangeDependency['kind'],
    requiredRevision?: string,
  ): ChangeDependency => ({
    id: `${change}:${predecessor}:${kind}`,
    change,
    predecessor,
    kind,
    prerequisite: kind === 'completion' ? 'archive and accepted main spec' : `${kind} input`,
    ...(requiredRevision === undefined ? {} : { requiredRevision }),
  })
  const parentRevision = (childCheckoutParents: Record<string, readonly string[]>) => ({
    facts: [
      {
        kind: 'contract_committed' as const,
        targetId: 'backlog',
        revision: 'contract-v1',
        verifiedAt: 1,
      },
      {
        kind: 'implementation_ready' as const,
        targetId: 'backlog',
        revision: 'impl-v1',
        verifiedAt: 2,
      },
    ],
    commitParents: {
      'child-base': ['impl-v1'],
      'impl-v1': ['contract-v1'],
      ...childCheckoutParents,
    },
    checkouts: { daily: 'child-base' },
  })

  it('releases contract and implementation work against a pinned parent revision while completion waits for archive and main spec', () => {
    const changes = [
      { change: 'backlog' },
      {
        change: 'daily',
        dependencies: [
          dependency('daily', 'backlog', 'contract', 'contract-v1'),
          dependency('daily', 'backlog', 'implementation', 'impl-v1'),
          dependency('daily', 'backlog', 'completion', 'archive-v1'),
        ],
      },
      { change: 'unrelated', dependencies: [] },
    ]
    const waiting = evaluateChangeDependencies({ changes, world: parentRevision({}) })
    const daily = waiting.changes.find((entry) => entry.change === 'daily')
    expect(daily).toMatchObject({
      implementationReady: true,
      completionReady: false,
      deferredOperations: ['completion'],
    })
    expect(waiting.readyChangeIds).toEqual(['backlog', 'daily', 'unrelated'])
    expect(waiting.completionReadyChangeIds).toEqual(['backlog', 'unrelated'])

    const completeWorld = {
      ...parentRevision({}),
      facts: [
        ...parentRevision({}).facts,
        {
          kind: 'change_archived' as const,
          targetId: 'backlog',
          revision: 'archive-v1',
          verifiedAt: 3,
        },
        {
          kind: 'main_spec_accepted' as const,
          targetId: 'backlog',
          revision: 'archive-v1',
          verifiedAt: 4,
        },
      ],
    }
    const complete = evaluateChangeDependencies({ changes, world: completeWorld })
    expect(complete.changes.find((entry) => entry.change === 'daily')).toMatchObject({
      implementationReady: true,
      completionReady: true,
      deferredOperations: [],
    })
    expect(complete.completionReadyChangeIds).toContain('daily')

    const archiveOnly = evaluateChangeDependencies({
      changes,
      world: {
        ...completeWorld,
        facts: completeWorld.facts.filter((fact) => fact.kind !== 'main_spec_accepted'),
      },
    })
    expect(archiveOnly.changes.find((entry) => entry.change === 'daily')).toMatchObject({
      implementationReady: true,
      completionReady: false,
      deferredOperations: ['completion'],
    })
    const stalePinned = evaluateChangeDependencies({
      changes,
      world: {
        ...parentRevision({}),
        facts: parentRevision({}).facts.map((fact) =>
          fact.kind === 'implementation_ready' ? { ...fact, revision: 'impl-v2' } : fact,
        ),
      },
    })
    expect(stalePinned.changes.find((entry) => entry.change === 'daily')?.implementationReady).toBe(
      false,
    )
  })

  it('reports missing predecessors and cycles without blocking unrelated changes', () => {
    const missing = evaluateChangeDependencies({
      changes: [
        {
          change: 'dependent',
          dependencies: [dependency('dependent', 'absent-parent', 'contract')],
        },
        { change: 'other', dependencies: [] },
      ],
      world: { facts: [] },
    })
    expect(missing.missingPredecessors).toEqual([
      { change: 'dependent', predecessor: 'absent-parent', kind: 'contract' },
    ])
    expect(missing.readyChangeIds).toEqual(['other'])
    expect(missing.changes.find((entry) => entry.change === 'dependent')).toMatchObject({
      ready: false,
      deferredOperations: ['implementation', 'completion'],
    })

    const cyclic = evaluateChangeDependencies({
      changes: [
        { change: 'a', dependencies: [dependency('a', 'b', 'implementation')] },
        { change: 'b', dependencies: [dependency('b', 'a', 'implementation')] },
        { change: 'other', dependencies: [] },
      ],
      world: { facts: [] },
    })
    expect(cyclic.cycles.length).toBeGreaterThan(0)
    expect(cyclic.readyChangeIds).toEqual(['other'])
    expect(cyclic.changes.find((entry) => entry.change === 'a')?.ready).toBe(false)
    expect(cyclic.changes.find((entry) => entry.change === 'b')?.ready).toBe(false)
  })

  it('reconsiders only affected consumers when a parent revision changes', () => {
    const result = reconcileDependentInputs({
      tracked: [
        {
          consumer: 'daily',
          predecessor: 'backlog',
          kind: 'implementation',
          pinnedRevision: 'impl-v1',
          inputPaths: ['packages/backlog/src'],
        },
        {
          consumer: 'docs-consumer',
          predecessor: 'backlog',
          kind: 'contract',
          pinnedRevision: 'impl-v1',
          inputPaths: ['docs'],
        },
        {
          consumer: 'other-consumer',
          predecessor: 'other-parent',
          kind: 'implementation',
          pinnedRevision: 'other-v1',
        },
        {
          consumer: 'already-refreshed',
          predecessor: 'backlog',
          kind: 'implementation',
          pinnedRevision: 'impl-v2',
          inputPaths: ['packages/backlog/src'],
        },
      ],
      updates: [
        {
          change: 'backlog',
          previousRevision: 'impl-v1',
          newRevision: 'impl-v2',
          changedPaths: ['packages/backlog/src/index.ts'],
        },
      ],
    })
    expect(result.affected).toEqual([
      {
        consumer: 'daily',
        predecessor: 'backlog',
        kind: 'implementation',
        previousRevision: 'impl-v1',
        newRevision: 'impl-v2',
        affectedPaths: ['packages/backlog/src/index.ts'],
        requiresReconciliation: true,
        requiresFreshVerification: true,
      },
    ])
    expect(result.unaffected).toEqual(['docs-consumer', 'other-consumer'])
    expect(result.alreadyReconciled).toEqual(['already-refreshed'])

    const unpinned = reconcileDependentInputs({
      tracked: [
        {
          consumer: 'daily',
          predecessor: 'backlog',
          kind: 'contract',
          pinnedRevision: 'impl-v1',
        },
      ],
      updates: [{ change: 'backlog', previousRevision: 'impl-v1', newRevision: 'impl-v2' }],
    })
    expect(unpinned.affected[0]).toMatchObject({
      consumer: 'daily',
      requiresReconciliation: true,
      requiresFreshVerification: true,
    })
  })

  it('reconciles across the full parent revision chain and requires reconciliation when the chain is incomplete', () => {
    const tracked = [
      {
        consumer: 'daily',
        predecessor: 'backlog',
        kind: 'implementation' as const,
        pinnedRevision: 'impl-v1',
        inputPaths: ['packages/backlog/src'],
      },
    ]
    const sequential = reconcileDependentInputs({
      tracked,
      updates: [
        {
          change: 'backlog',
          previousRevision: 'impl-v1',
          newRevision: 'impl-v2',
          changedPaths: ['packages/backlog/src/index.ts'],
        },
        {
          change: 'backlog',
          previousRevision: 'impl-v2',
          newRevision: 'impl-v3',
          changedPaths: ['docs/backlog.md'],
        },
      ],
    })
    expect(sequential.affected).toEqual([
      {
        consumer: 'daily',
        predecessor: 'backlog',
        kind: 'implementation',
        previousRevision: 'impl-v1',
        newRevision: 'impl-v3',
        affectedPaths: ['packages/backlog/src/index.ts'],
        requiresReconciliation: true,
        requiresFreshVerification: true,
      },
    ])
    expect(sequential.unaffected).toEqual([])
    expect(sequential.alreadyReconciled).toEqual([])

    const incomplete = reconcileDependentInputs({
      tracked,
      updates: [
        {
          change: 'backlog',
          previousRevision: 'impl-v2',
          newRevision: 'impl-v3',
          changedPaths: ['docs/backlog.md'],
        },
      ],
    })
    expect(incomplete.affected).toHaveLength(1)
    expect(incomplete.affected[0]).toMatchObject({
      consumer: 'daily',
      previousRevision: 'impl-v1',
      newRevision: 'impl-v3',
      requiresReconciliation: true,
      requiresFreshVerification: true,
    })
    expect(incomplete.unaffected).toEqual([])

    const alreadyCurrent = reconcileDependentInputs({
      tracked: [
        {
          consumer: 'daily',
          predecessor: 'backlog',
          kind: 'implementation',
          pinnedRevision: 'impl-v2',
          inputPaths: ['packages/backlog/src'],
        },
      ],
      updates: [
        {
          change: 'backlog',
          previousRevision: 'impl-v1',
          newRevision: 'impl-v2',
          changedPaths: ['packages/backlog/src/index.ts'],
        },
        {
          change: 'backlog',
          previousRevision: 'impl-v2',
          newRevision: 'impl-v3',
          changedPaths: ['docs/backlog.md'],
        },
      ],
    })
    expect(alreadyCurrent.affected).toEqual([])
    expect(alreadyCurrent.unaffected).toEqual(['daily'])
  })
})

describe('assessment triggers, deadlines and suspension', () => {
  function armedSchedule(intervalSeconds?: number) {
    let schedule = createAssessmentSchedule({
      executionId: 'exec-1',
      scopeRevision: 1,
      ...(intervalSeconds === undefined ? {} : { intervalSeconds }),
    })
    const record = recordAssessmentTrigger(schedule, {
      triggerId: 'intake-1',
      kind: 'intake',
      observedAt: 0,
      scopeRevision: 1,
    })
    expect(record.accepted).toBe(true)
    expect(record.shouldInitiate).toBe(true)
    schedule = record.schedule
    const capture = captureAssessmentInputs(schedule, 0, { inputDigest: 'digest-0' })
    expect(capture.capture?.triggerIds).toEqual(['intake-1'])
    return {
      schedule: completeAssessment(
        capture.schedule,
        { triggerIds: capture.capture?.triggerIds ?? [] },
        { ok: true, complete: true },
        0,
      ),
      capture: capture.capture,
    }
  }

  it('never arms a legacy periodic timer and preserves event-driven milestone triggers', () => {
    let schedule = createAssessmentSchedule({ executionId: 'exec-1', scopeRevision: 1 })
    expect(schedule.intervalSeconds).toBe(900)
    expect(schedule.nextAssessmentAt).toBeNull()
    schedule = recordAssessmentTrigger(schedule, {
      triggerId: 'intake-1',
      kind: 'intake',
      observedAt: 0,
      scopeRevision: 1,
    }).schedule
    const intake = captureAssessmentInputs(schedule, 0, { inputDigest: 'digest-0' })
    expect(intake.capture?.triggerIds).toEqual(['intake-1'])
    expect(intake.schedule.nextAssessmentAt).toBeNull()
    schedule = completeAssessment(
      intake.schedule,
      { triggerIds: intake.capture?.triggerIds ?? [] },
      { ok: true, complete: true },
      0,
    )
    for (const at of [35_000, 900_000, 1_800_000, 2_700_000, 3_600_000, 86_400_000]) {
      const quiet = captureAssessmentInputs(schedule, at, { inputDigest: 'poll-' + String(at) })
      expect(quiet.capture, String(at)).toBeNull()
      expect(quiet.schedule.nextAssessmentAt).toBeNull()
      expect(quiet.schedule.expiryCount).toBe(0)
      expect(quiet.schedule.triggers.some((trigger) => trigger.kind === 'progress_expiry')).toBe(
        false,
      )
      schedule = quiet.schedule
    }
    const kinds: readonly AssessmentTrigger['kind'][] = [
      'turn_close',
      'checkpoint',
      'worker_end',
      'review_result',
      'goal_change',
    ]
    for (const [index, kind] of kinds.entries()) {
      const event = recordAssessmentTrigger(schedule, {
        triggerId: 'event-' + String(index),
        kind,
        observedAt: 100_000 + index * 10_000,
        scopeRevision: 1,
      })
      expect(event.accepted).toBe(true)
      expect(event.shouldInitiate).toBe(true)
      schedule = event.schedule
    }
    const eventCapture = captureAssessmentInputs(schedule, 200_000, { inputDigest: 'events' })
    expect(eventCapture.capture?.triggerIds).toEqual([
      'event-0',
      'event-1',
      'event-2',
      'event-3',
      'event-4',
    ])
    expect(eventCapture.schedule.nextAssessmentAt).toBeNull()
    expect(eventCapture.schedule.expiryCount).toBe(0)
  })

  it('accepts the legacy interval setting for compatibility without arming a timer', () => {
    for (const intervalSeconds of [0, -1, 1.5, 901, Number.NaN]) {
      expect(() =>
        createAssessmentSchedule({ executionId: 'exec-1', scopeRevision: 1, intervalSeconds }),
      ).toThrow(/assessmentIntervalSeconds/u)
    }
    for (const intervalSeconds of [1, 60, 900]) {
      const schedule = createAssessmentSchedule({
        executionId: 'exec-1',
        scopeRevision: 1,
        intervalSeconds,
      })
      expect(schedule.intervalSeconds).toBe(intervalSeconds)
      expect(schedule.nextAssessmentAt).toBeNull()
    }
  })

  it('captures coincident event triggers together, then requires another pass for later events', () => {
    const { schedule: initial } = armedSchedule()
    const checkpoint = recordAssessmentTrigger(initial, {
      triggerId: 'checkpoint-1',
      kind: 'checkpoint',
      observedAt: 900_000,
      scopeRevision: 1,
    })
    const worker = recordAssessmentTrigger(checkpoint.schedule, {
      triggerId: 'worker-1',
      kind: 'worker_end',
      observedAt: 900_000,
      scopeRevision: 1,
    })
    const coincident = captureAssessmentInputs(worker.schedule, 900_000, { inputDigest: 'd900' })
    expect(coincident.capture?.triggerIds).toEqual(['checkpoint-1', 'worker-1'])
    expect(coincident.schedule.nextAssessmentAt).toBeNull()
    const schedule = completeAssessment(
      coincident.schedule,
      { triggerIds: coincident.capture?.triggerIds ?? [] },
      { ok: true, complete: true },
      900_000,
    )
    const late = recordAssessmentTrigger(schedule, {
      triggerId: 'review-1',
      kind: 'review_result',
      observedAt: 901_000,
      scopeRevision: 1,
    })
    expect(late.accepted).toBe(true)
    const second = captureAssessmentInputs(late.schedule, 901_000, { inputDigest: 'd901' })
    expect(second.capture?.triggerIds).toEqual(['review-1'])
    expect(second.schedule.nextAssessmentAt).toBeNull()
  })

  it('persists pending event triggers across restart and keeps overdue debt without resetting the oldest trigger', () => {
    const { schedule: initial } = armedSchedule()
    const schedule = recordAssessmentTrigger(initial, {
      triggerId: 'milestone-1',
      kind: 'worker_end',
      observedAt: 100_000,
      scopeRevision: 1,
    }).schedule
    const restarted = JSON.parse(JSON.stringify(schedule)) as typeof schedule
    const capture = captureAssessmentInputs(restarted, 200_000, { inputDigest: 'd200' })
    expect(capture.capture?.triggerIds).toEqual(['milestone-1'])
    expect(capture.schedule.nextAssessmentAt).toBeNull()
    const failed = completeAssessment(
      capture.schedule,
      { triggerIds: capture.capture?.triggerIds ?? [] },
      { ok: false, complete: false },
      200_000,
    )
    expect(failed.coveredTriggerIds).toEqual(['intake-1'])
    expect(failed.pendingTriggerIds).toEqual([])
    expect(evaluateAssessmentStatus(failed, 130_000).state).toBe('pending')
    const status = evaluateAssessmentStatus(failed, 200_001)
    expect(status.state).toBe('overdue')
    expect(status.uncoveredTriggerIds).toEqual(['milestone-1'])
    expect(status.nextReviewAt).toBeNull()
  })

  it('reports overdue coverage within 60 seconds without resetting the oldest trigger', () => {
    // Leave the intake trigger uncovered to observe diagnostic coverage.
    let fresh = createAssessmentSchedule({ executionId: 'exec-1', scopeRevision: 1 })
    fresh = recordAssessmentTrigger(fresh, {
      triggerId: 'intake-1',
      kind: 'intake',
      observedAt: 0,
      scopeRevision: 1,
    }).schedule
    const captured = captureAssessmentInputs(fresh, 0, { inputDigest: 'd0' })
    const schedule = captured.schedule
    expect(evaluateAssessmentStatus(schedule, 59_999).state).toBe('pending')
    expect(evaluateAssessmentStatus(schedule, 59_999).overdue).toBeNull()
    const overdue = evaluateAssessmentStatus(schedule, ASSESSMENT_OVERDUE_AFTER_MS)
    expect(overdue.state).toBe('overdue')
    expect(overdue.nextReviewAt).toBeNull()
    expect(overdue.oldestUncoveredAt).toBe(0)
    expect(overdue.overdue).toMatchObject({
      oldestTriggerId: 'intake-1',
      oldestObservedAt: 0,
      overdueSince: 60_000,
      uncoveredTriggerIds: ['intake-1'],
      outstandingCoverage: ['intake-1'],
      cause: 'assessment_in_flight',
    })
    expect(overdue.overdue?.boundedRecovery).toEqual({
      action: 'retry_bounded_assessment',
      maxAttempts: ASSESSMENT_BOUNDS.maxAttempts,
      retryAfterMs: 5_000,
    })

    const retrySchedule = completeAssessment(
      schedule,
      { triggerIds: captured.capture?.triggerIds ?? [] },
      { ok: false, complete: false },
      60_000,
    )
    const restarted = JSON.parse(JSON.stringify(retrySchedule)) as typeof schedule
    const stillOverdue = evaluateAssessmentStatus(restarted, 120_000)
    expect(stillOverdue.state).toBe('overdue')
    expect(stillOverdue.oldestUncoveredAt).toBe(0)
    expect(stillOverdue.overdue?.overdueSince).toBe(60_000)

    const later = recordAssessmentTrigger(restarted, {
      triggerId: 'worker-late',
      kind: 'worker_end',
      observedAt: 70_000,
      scopeRevision: 1,
    })
    const laterCapture = captureAssessmentInputs(later.schedule, 70_000, {
      inputDigest: 'later',
    })
    expect(laterCapture.capture?.triggerIds).toEqual(['worker-late'])
    const coveredLater = completeAssessment(
      laterCapture.schedule,
      { triggerIds: ['worker-late'] },
      { ok: true, complete: true },
      70_100,
    )
    const debt = evaluateAssessmentStatus(coveredLater, 70_100)
    expect(debt.state).toBe('overdue')
    expect(debt.uncoveredTriggerIds).toEqual(['intake-1'])
    expect(debt.oldestUncoveredAt).toBe(0)
    expect(debt.overdue?.oldestTriggerId).toBe('intake-1')
    const allCovered = completeAssessment(
      coveredLater,
      { triggerIds: ['intake-1'] },
      { ok: true, complete: true },
      70_200,
    )
    expect(evaluateAssessmentStatus(allCovered, 70_200)).toMatchObject({
      state: 'validated',
      uncoveredTriggerIds: [],
      overdue: null,
      nextReviewAt: null,
    })
  })

  it('suspends only for a sole Host-verified wait and immediately reassesses on release', () => {
    const { schedule } = armedSchedule()
    const rejected = [
      {
        reason: 'owner_decision' as const,
        remainingWork: ['internal_queue' as const],
        verified: true,
      },
      {
        reason: 'owner_decision' as const,
        remainingWork: ['unexplored_split' as const],
        verified: true,
      },
      {
        reason: 'owner_decision' as const,
        remainingWork: ['owner_decision' as const, 'active_assignment' as const],
        verified: true,
      },
      {
        reason: 'external_wait' as const,
        remainingWork: ['external_wait' as const],
        verified: false,
      },
    ]
    for (const request of rejected) {
      const outcome = suspendAssessment(
        schedule,
        {
          ...request,
          releaseCondition: 'verified release',
        },
        1,
      )
      expect(outcome.suspended).toBe(false)
      expect(outcome.schedule.nextAssessmentAt).toBeNull()
      expect(outcome.schedule.suspended).toBeNull()
    }

    const suspended = suspendAssessment(
      schedule,
      {
        reason: 'owner_decision',
        remainingWork: ['owner_decision'],
        releaseCondition: 'authenticated owner answer recorded',
        verified: true,
        evidenceRef: 'question-1',
      },
      10_000,
    )
    expect(suspended.suspended).toBe(true)
    expect(suspended.schedule.nextAssessmentAt).toBeNull()
    expect(suspended.schedule.suspended).toMatchObject({
      reason: 'owner_decision',
      releaseCondition: 'authenticated owner answer recorded',
      since: 10_000,
      evidenceRef: 'question-1',
    })
    const status = evaluateAssessmentStatus(suspended.schedule, 1_000_000)
    expect(status.state).toBe('suspended')
    expect(status.nextReviewAt).toBeNull()
    expect(status.suspension?.releaseCondition).toBe('authenticated owner answer recorded')
    expect(
      captureAssessmentInputs(suspended.schedule, 1_000_000, { inputDigest: 'x' }).capture,
    ).toBeNull()
    expect(suspended.schedule.expiryCount).toBe(0)

    const held = recordAssessmentTrigger(suspended.schedule, {
      triggerId: 'goal-change-held',
      kind: 'goal_change',
      observedAt: 20_000,
      scopeRevision: 1,
    })
    expect(held.accepted).toBe(true)
    expect(held.shouldInitiate).toBe(false)

    const released = releaseAssessmentSuspension(held.schedule, {
      now: 1_100_000,
      inputDigest: 'released',
    })
    expect(released.trigger?.kind).toBe('goal_change')
    expect(released.capture).not.toBeNull()
    expect(released.capture?.capturedAt).toBe(1_100_000)
    expect(released.capture?.triggerIds).toEqual(['goal-change-held', 'exec-1:release:3'])
    expect(released.schedule.suspended).toBeNull()
    expect(released.schedule.nextAssessmentAt).toBeNull()

    const external = suspendAssessment(
      schedule,
      {
        reason: 'external_wait',
        remainingWork: ['external_wait'],
        releaseCondition: 'external CI check completes',
        verified: true,
      },
      20_000,
    )
    expect(external.suspended).toBe(true)
    const releasedExternal = releaseAssessmentSuspension(external.schedule, {
      now: 30_000,
      inputDigest: 'ci-complete',
    })
    expect(releasedExternal.trigger?.kind).toBe('resource_release')
    expect(releasedExternal.capture).not.toBeNull()
    expect(releasedExternal.schedule.nextAssessmentAt).toBeNull()
  })

  it('disarms the timer on stop or completion and rejects late callbacks', () => {
    for (const terminal of ['stopped', 'completed'] as const) {
      const { schedule } = armedSchedule()
      const disarmed = disarmAssessmentSchedule(schedule, terminal)
      expect(disarmed.terminal).toBe(terminal)
      expect(disarmed.nextAssessmentAt).toBeNull()
      expect(disarmed.suspended).toBeNull()
      const status = evaluateAssessmentStatus(disarmed, 10_000_000)
      expect(status.state).toBe('disarmed')
      expect(status.nextAssessmentAt).toBeNull()
      expect(status.nextReviewAt).toBeNull()
      expect(status.overdue).toBeNull()
      const capture = captureAssessmentInputs(disarmed, 10_000_000, { inputDigest: 'late' })
      expect(capture.capture).toBeNull()
      expect(capture.schedule.expiryCount).toBe(0)
      const late = recordAssessmentTrigger(disarmed, {
        triggerId: 'late-trigger',
        kind: 'worker_end',
        observedAt: 10_000_000,
        scopeRevision: 1,
      })
      expect(late.accepted).toBe(false)
      expect(late.reason).toBe('terminal')
      expect(late.schedule.nextAssessmentAt).toBeNull()
      const lateResult = completeAssessment(
        late.schedule,
        { triggerIds: ['intake-1'] },
        { ok: true, complete: true },
        10_000_001,
      )
      expect(lateResult.nextAssessmentAt).toBeNull()
      expect(evaluateAssessmentStatus(lateResult, 20_000_000).state).toBe('disarmed')
      expect(assessmentSummaryFields(disarmed, 10_000_000)).toMatchObject({
        nextAssessmentAt: null,
        assessmentsDue: [],
      })
      expect(assessmentSummaryFields(disarmed, 10_000_000).status.state).toBe('disarmed')
    }
  })

  it('keeps overdue debt and assessmentsDue when validation coverage is incomplete', () => {
    let schedule = createAssessmentSchedule({ executionId: 'exec-1', scopeRevision: 1 })
    schedule = recordAssessmentTrigger(schedule, {
      triggerId: 'intake-1',
      kind: 'intake',
      observedAt: 0,
      scopeRevision: 1,
    }).schedule
    const captured = captureAssessmentInputs(schedule, 0, { inputDigest: 'd0' })
    schedule = captured.schedule
    const partial = completeAssessment(
      schedule,
      { triggerIds: captured.capture?.triggerIds ?? [] },
      { ok: true, complete: false },
      ASSESSMENT_OVERDUE_AFTER_MS,
    )
    expect(partial).toBe(schedule)
    expect(partial.nextAssessmentAt).toBeNull()
    expect(evaluateAssessmentStatus(partial, ASSESSMENT_OVERDUE_AFTER_MS).state).toBe('overdue')
    expect(assessmentSummaryFields(partial, ASSESSMENT_OVERDUE_AFTER_MS).assessmentsDue).toEqual([
      expect.objectContaining({ triggerId: 'intake-1' }),
    ])
    const complete = completeAssessment(
      schedule,
      { triggerIds: captured.capture?.triggerIds ?? [] },
      { ok: true, complete: true },
      ASSESSMENT_OVERDUE_AFTER_MS,
    )
    expect(evaluateAssessmentStatus(complete, ASSESSMENT_OVERDUE_AFTER_MS).state).toBe('validated')
    expect(assessmentSummaryFields(complete, ASSESSMENT_OVERDUE_AFTER_MS).assessmentsDue).toEqual(
      [],
    )
  })

  it('reuses a release event already captured during suspension without duplicate trigger ids', () => {
    const { schedule } = armedSchedule()
    const suspended = suspendAssessment(
      schedule,
      {
        reason: 'external_wait',
        remainingWork: ['external_wait'],
        releaseCondition: 'verified external wait released',
        verified: true,
      },
      20_000,
    )
    expect(suspended.suspended).toBe(true)
    const held = recordAssessmentTrigger(suspended.schedule, {
      triggerId: 'release-id',
      kind: 'resource_release',
      observedAt: 30_000,
      scopeRevision: 1,
    })
    expect(held.accepted).toBe(true)
    expect(held.shouldInitiate).toBe(false)
    const released = releaseAssessmentSuspension(held.schedule, {
      now: 40_000,
      inputDigest: 'released',
      triggerId: 'release-id',
    })
    expect(released.capture).not.toBeNull()
    expect(released.capture?.triggerIds).toEqual(['release-id'])
    expect(released.triggers.map((trigger) => trigger.triggerId)).toEqual(['release-id'])
    expect(released.trigger?.triggerId).toBe('release-id')
    expect(
      released.schedule.triggers.filter((item) => item.triggerId === 'release-id'),
    ).toHaveLength(1)
    const covered = completeAssessment(
      released.schedule,
      { triggerIds: released.capture?.triggerIds ?? [] },
      { ok: true, complete: true },
      45_000,
    )
    const again = suspendAssessment(
      covered,
      {
        reason: 'external_wait',
        remainingWork: ['external_wait'],
        releaseCondition: 'verified external wait released',
        verified: true,
      },
      50_000,
    )
    const repeated = releaseAssessmentSuspension(again.schedule, {
      now: 60_000,
      inputDigest: 'repeated',
      triggerId: 'release-id',
    })
    expect(repeated.capture).not.toBeNull()
    expect(new Set(repeated.capture?.triggerIds).size).toBe(repeated.capture?.triggerIds.length)
    expect(repeated.capture?.triggerIds).not.toContain('release-id')
  })

  it('asserts 30- and 60-minute active-time boundaries without a legacy timer', () => {
    const interval = 30 * 60_000
    let state = emptySessionReviewState()
    state = observeSessionReview(
      state,
      {
        workspaceId: 'ws',
        sessionId: 'root-boundary',
        ownerRequest: 'Implement the ordinary request',
      },
      0,
      interval,
    ).state
    let advanced = advanceSessionReviewClocks(state, 29 * 60_000, interval)
    expect(advanced.sessions['root-boundary']?.due).toBe(false)
    advanced = advanceSessionReviewClocks(advanced, 30 * 60_000, interval)
    expect(advanced.sessions['root-boundary']?.due).toBe(true)
    expect(advanced.sessions['root-boundary']?.activeMs).toBe(30 * 60_000)
    expect(advanced.sessions['root-boundary']?.dueSince).toBe(30 * 60_000)
    expect(advanced.sessions['root-boundary']?.nextDueActiveMs).toBe(60 * 60_000)
    const claimed = claimDueSessions(advanced, 'root-boundary', 30 * 60_000)
    expect(claimed.sessions['root-boundary']?.due).toBe(false)
    advanced = advanceSessionReviewClocks(claimed, 60 * 60_000, interval)
    expect(advanced.sessions['root-boundary']?.due).toBe(true)
    expect(advanced.sessions['root-boundary']?.activeMs).toBe(60 * 60_000)
    expect(advanced.sessions['root-boundary']?.dueSince).toBe(60 * 60_000)
    expect(advanced.sessions['root-boundary']?.nextDueActiveMs).toBe(90 * 60_000)
    const beforeSecond = advanceSessionReviewClocks(claimed, 59 * 60_000, interval)
    expect(beforeSecond.sessions['root-boundary']?.activeMs).toBe(59 * 60_000)
    expect(beforeSecond.sessions['root-boundary']?.due).toBe(false)
  })
})
describe('change-lead dependency contract regressions', () => {
  it('aggregates mixed consumer classification as affected only', () => {
    const result = reconcileDependentInputs({
      tracked: [
        {
          consumer: 'daily',
          predecessor: 'backlog',
          kind: 'implementation',
          pinnedRevision: 'impl-v1',
          inputPaths: ['packages/backlog/src'],
        },
        {
          consumer: 'daily',
          predecessor: 'docs',
          kind: 'contract',
          pinnedRevision: 'contract-v1',
          inputPaths: ['packages/docs'],
        },
      ],
      updates: [
        {
          change: 'backlog',
          previousRevision: 'impl-v1',
          newRevision: 'impl-v2',
          changedPaths: ['packages/backlog/src/index.ts'],
        },
      ],
    })
    expect(result.affected.map((entry) => entry.consumer)).toEqual(['daily'])
    expect(result.unaffected).toEqual([])
    expect(result.alreadyReconciled).toEqual([])
  })

  it('checks separate contract and implementation revisions against pinned inputs with Git ancestry', () => {
    const report = evaluateChangeDependencies({
      changes: [
        { change: 'backlog' },
        {
          change: 'daily',
          dependencies: [
            {
              id: 'daily-contract',
              change: 'daily',
              predecessor: 'backlog',
              kind: 'contract',
              prerequisite: 'contract input',
              requiredRevision: 'contract-v1',
            },
            {
              id: 'daily-implementation',
              change: 'daily',
              predecessor: 'backlog',
              kind: 'implementation',
              prerequisite: 'implementation input',
              requiredRevision: 'impl-v1',
            },
          ],
        },
      ],
      world: {
        facts: [
          { kind: 'contract_committed', targetId: 'backlog', revision: 'contract-v2' },
          { kind: 'implementation_ready', targetId: 'backlog', revision: 'impl-v1' },
        ],
        commitParents: {
          'contract-v2': ['contract-v1'],
          'impl-v1': ['contract-v2'],
          'child-base': ['impl-v1'],
        },
        checkouts: { daily: 'child-base' },
      },
    })
    expect(report.changes.find((entry) => entry.change === 'daily')).toMatchObject({
      implementationReady: true,
      completionReady: true,
    })
    const mismatched = evaluateChangeDependencies({
      changes: [
        { change: 'backlog' },
        {
          change: 'daily',
          dependencies: [
            {
              id: 'daily-contract',
              change: 'daily',
              predecessor: 'backlog',
              kind: 'contract',
              prerequisite: 'contract input',
              requiredRevision: 'contract-v1',
            },
          ],
        },
      ],
      world: {
        facts: [{ kind: 'contract_committed', targetId: 'backlog', revision: 'contract-v9' }],
        commitParents: { 'contract-v9': ['contract-v8'] },
        checkouts: { daily: 'child-base' },
      },
    })
    expect(mismatched.changes.find((entry) => entry.change === 'daily')?.implementationReady).toBe(
      false,
    )
  })
})
