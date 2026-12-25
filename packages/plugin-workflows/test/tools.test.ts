import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runWorkflowCommand } from '../src/host/commands.ts'
import { type Definition, validateDefinition } from '../src/host/definitions.ts'
import type { ExecutionResponse } from '../src/host/execution/contracts.ts'
import {
  captureAssessmentInputs,
  createAssessmentSchedule,
  recordAssessmentTrigger,
} from '../src/host/execution/planning.ts'
import type {
  ExecutionBeginResult,
  ExecutionStatusResult,
  ExecutionStopResult,
} from '../src/host/execution/scope.ts'
import { createInMemoryExecutionService, type ScopeResolver } from '../src/host/execution/scope.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { Config } from '../src/host/index.ts'
import { registerActiveRunsContext, renderActiveRunsContext } from '../src/host/prompt.ts'
import { FINDINGS_REPAIR_GUIDANCE } from '../src/host/review-guidance.ts'
import { createRun, type WorkflowRun } from '../src/host/runs.ts'
import {
  type DueReviewStart,
  executeWorkflowsTool,
  parseWorkflowsToolArgs,
  type WorkflowsToolHost,
} from '../src/host/tools.ts'

const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

function definition(id: string, overrides: Record<string, unknown> = {}): Definition {
  return validateDefinition({
    v: 1,
    id,
    name: id,
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
    },
    steps: [
      {
        id: 'requirements',
        title: 'Requirements',
        executor: 'main',
        prompt: 'Write the requirements.',
        evidence: { kind: 'file', path: 'out.md' },
        next: 'end',
      },
    ],
    ...overrides,
  })
}

function runFor(workspace: string, id = 'run-1', session = 'session-1'): WorkflowRun {
  return createRun({
    definition: 'model-start',
    trigger: 'turn.stopping',
    session,
    workspace,
    context: { name: 'auth' },
    steps: ['requirements'],
    now: 1_000,
    id,
  })
}

interface Calls {
  starts: number
  resumes: number
  cancels: number
}

function host(
  definitions: readonly Definition[],
  runs: WorkflowRun[] = [],
  calls: Calls = { starts: 0, resumes: 0, cancels: 0 },
  sessionExecuting: (session: string) => boolean = () => true,
): WorkflowsToolHost {
  return {
    workspace: '/workspace',
    session: 'session-1',
    definitions,
    auth: HostAuth.fromKey('test-tools-host-key-0123456789'),
    maxRuns: 5,
    sessionExecuting,
    listRuns: async () => runs,
    readRun: async (runId) => runs.find((run) => run.id === runId),
    readRunForStatus: async (runId) => runs.find((run) => run.id === runId),
    startRun: async (entry) => {
      calls.starts += 1
      const run = createRun({
        definition: entry.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace: '/workspace',
        steps: entry.steps.map((step) => step.id),
        now: 1_000,
      })
      runs.push(run)
      return { run, firstStep: entry.steps[0]?.id ?? 'requirements' }
    },
    resumeRun: async (runId) => {
      calls.resumes += 1
      return { run: runs.find((run) => run.id === runId) as WorkflowRun, stepId: 'requirements' }
    },
    cancelRun: async (runId) => {
      calls.cancels += 1
      return runs.find((run) => run.id === runId) as WorkflowRun
    },
    questions: {
      ask: async () => ({ answer: 'yes' }),
    },
  }
}

describe('workflows tool', () => {
  it('lists definitions and starts an allowed definition exactly once', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('model-start')
    const target = host([entry], [], calls)
    const listed = await executeWorkflowsTool({ action: 'list' }, target)
    expect(listed).toContain('model-start')
    expect(listed).toContain('model-start allowed')
    const started = await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start' },
      target,
    )
    expect(started).toContain('started at step "requirements"')
    expect(calls.starts).toBe(1)
  })

  it('starts a review without reading the generic run listing', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const review = definition('review-change', {
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'task-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the checked task',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-task', scope: 'task' },
          evidence: {
            kind: 'record',
            rule: 'task-review',
            change: '{name}',
            scope: 'task',
            task: '{taskId}',
            verdicts: ['PASS', 'ERROR'],
            path: '.dsh/workflows/records/review-change/{name}/tasks/{taskId}.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const generic = definition('model-start')
    const target = host([review, generic], [], calls)
    let listings = 0
    const listRuns = target.listRuns
    target.listRuns = async () => {
      listings += 1
      return await listRuns()
    }
    // A review start is bounded by the plan, not by the run history, so the
    // generic limit listing must run at neither boundary.
    await executeWorkflowsTool(
      { action: 'start', definitionId: 'review-change', change: 'auth' },
      target,
    )
    expect(listings).toBe(0)
    await executeWorkflowsTool({ action: 'start', definitionId: 'model-start' }, target)
    expect(listings).toBe(1)
  })

  it('passes no review selection to a generic model start', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('model-start')
    const target = host([entry], [], calls)
    const selections: Array<unknown> = []
    const start = target.startRun
    target.startRun = async (definitionEntry, at, selection) => {
      selections.push(selection)
      return start(definitionEntry, at, selection)
    }
    const started = await executeWorkflowsTool(
      { action: 'start', definitionId: 'model-start' },
      target,
    )
    expect(started).toContain('started at step "requirements"')
    expect(selections).toEqual([undefined])
  })

  it('refuses a definition that disallows a model start and a high-risk start without yes', async () => {
    const noStart = definition('no-start', {
      settings: {
        allowModelStart: false,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
      },
    })
    await expect(
      executeWorkflowsTool({ action: 'start', definitionId: 'no-start' }, host([noStart])),
    ).rejects.toThrow(/refuses a model start/u)
    const listed = await executeWorkflowsTool({ action: 'list' }, host([noStart]))
    expect(listed).toContain('user-started')
    expect(listed).not.toContain('refused')
    const high = definition('high-risk', {
      settings: {
        allowModelStart: true,
        risk: 'high',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
      },
    })
    const refusing: WorkflowsToolHost = { ...host([high]), questions: undefined }
    await expect(
      executeWorkflowsTool({ action: 'start', definitionId: 'high-risk' }, refusing),
    ).rejects.toThrow(/direct user yes/u)
  })

  it('resumes and cancels an authenticated run in the same session without starting a new one', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const runs = [runFor('/workspace')]
    const target = host([definition('model-start')], runs, calls)
    expect(await executeWorkflowsTool({ action: 'resume', runId: 'run-1' }, target)).toContain(
      'resumed at step',
    )
    expect(await executeWorkflowsTool({ action: 'cancel', runId: 'run-1' }, target)).toContain(
      'cancelled',
    )
    expect(calls.starts).toBe(0)
    expect(calls.resumes).toBe(1)
    expect(calls.cancels).toBe(1)
    const other = runFor('/workspace', 'run-other', 'session-2')
    await expect(
      executeWorkflowsTool(
        { action: 'resume', runId: 'run-other' },
        host([definition('model-start')], [other]),
      ),
    ).rejects.toThrow(/another session/u)
    await expect(
      executeWorkflowsTool(
        { action: 'resume', runId: 'missing' },
        host([definition('model-start')], []),
      ),
    ).rejects.toThrow(/unsigned, modified, or unreadable/u)
  })

  it('cancels an idle-owner run and still refuses an executing foreign one', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const other = runFor('/workspace', 'run-dead', 'session-2')
    const dead = host([definition('model-start')], [other], calls, () => false)
    expect(await executeWorkflowsTool({ action: 'cancel', runId: 'run-dead' }, dead)).toContain(
      'cancelled',
    )
    expect(calls.cancels).toBe(1)
    await expect(
      executeWorkflowsTool(
        { action: 'cancel', runId: 'run-dead' },
        host([definition('model-start')], [other], calls, () => true),
      ),
    ).rejects.toThrow(/another session/u)
    expect(calls.cancels).toBe(1)
    expect(await executeWorkflowsTool({ action: 'status', runId: 'run-dead' }, dead)).toContain(
      'run-dead',
    )
  })

  it('bounds status text', async () => {
    const entry = definition('model-start')
    const many = Array.from({ length: 200 }, (_, index) => ({
      id: `step-${String(index)}`,
      state: 'open' as const,
    }))
    const runs = [
      {
        ...runFor('/workspace'),
        steps: many,
      },
    ]
    const text = await executeWorkflowsTool(
      { action: 'status', runId: 'run-1' },
      host([entry], runs),
    )
    expect(text.length).toBeLessThanOrEqual(1200)
  })

  it('reports measured review-cycle intervals without retrying recovery', async () => {
    const run = {
      ...runFor('/workspace'),
      steps: [
        {
          id: 'review',
          state: 'done' as const,
          reviewMode: 'live' as const,
          fallbackReason: 'scratch-ignore',
          phases: {
            requestedAt: 100,
            admittedAt: 150,
            snapshotPreparedAt: 200,
            activationAt: 300,
            verdictAt: 400,
            coverageAt: 450,
            settledAt: 500,
          },
        },
      ],
    }
    const target = host([definition('model-start')], [run])
    let statusReads = 0
    let recoveringReads = 0
    target.readRunForStatus = async (runId) => {
      statusReads += 1
      return runId === run.id ? run : undefined
    }
    const readRun = target.readRun
    target.readRun = async (runId) => {
      recoveringReads += 1
      return await readRun(runId)
    }
    const text = await executeWorkflowsTool({ action: 'status', runId: run.id }, target)
    expect(text).toContain(`run ${run.id}`)
    expect(text).toContain('mode live (scratch-ignore)')
    expect(text).toContain('admission=50ms')
    expect(text).toContain('snapshotPreparation=50ms')
    expect(text).toContain('providerActivation=100ms')
    expect(text).toContain('reviewerExecution=100ms')
    expect(text).toContain('verdictToCoverage=50ms')
    expect(text).toContain('coverageToSettlement=50ms')
    expect(text).toContain('postVerdictCompletion=100ms')
    expect(text).toContain('totalCycle=400ms')
    expect(statusReads).toBe(1)
    expect(recoveringReads).toBe(0)
  })

  it('refuses a text claim, a raw script, and a non-verifiable evidence kind', async () => {
    const target = host([definition('model-start')], [runFor('/workspace')])
    await expect(
      executeWorkflowsTool({ action: 'evidence', runId: 'run-1', stepId: 'requirements' }, target),
    ).rejects.toThrow(/text claim is not evidence/u)
    await expect(
      executeWorkflowsTool(
        { action: 'start', definitionId: 'model-start', script: 'rm -rf .' },
        target,
      ),
    ).rejects.toThrow(/no raw script/u)
    await expect(
      executeWorkflowsTool(
        {
          action: 'evidence',
          runId: 'run-1',
          stepId: 'requirements',
          evidence: { kind: 'declaration', ref: 'x' },
        },
        target,
      ),
    ).rejects.toThrow(/evidence kind must be "file"/u)
    expect(parseWorkflowsToolArgs({ action: 'adopt', change: 'auth' })).toMatchObject({
      action: 'adopt',
      change: 'auth',
    })
    expect(() => parseWorkflowsToolArgs({ action: 'adopt', name: 'auth' })).toThrow(
      /unknown field/u,
    )
    await expect(executeWorkflowsTool({ action: 'adopt' }, target)).rejects.toThrow(
      /needs a change name/u,
    )
    expect(() => parseWorkflowsToolArgs({ action: 'install', path: 'x' })).toThrow(
      /action must be|unknown field/u,
    )
  })

  it('asks the user before a high-risk model start and refuses no, timeout, cancel, and failure', async () => {
    const high = definition('high-risk', {
      settings: {
        allowModelStart: true,
        risk: 'high',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
      },
    })
    const asks: string[] = []
    const yesCalls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const yesHost: WorkflowsToolHost = {
      ...host([high], [], yesCalls),
      questions: {
        ask: async () => {
          asks.push('ask')
          return { answer: 'yes' }
        },
      },
      startRun: async (entry) => {
        asks.push('start')
        yesCalls.starts += 1
        const run = runFor('/workspace', `run-${String(yesCalls.starts)}`)
        return {
          run: { ...run, definition: { id: entry.id, name: entry.id, version: 0 } },
          firstStep: 'requirements',
        }
      },
    }
    expect(
      await executeWorkflowsTool({ action: 'start', definitionId: 'high-risk' }, yesHost),
    ).toContain('started')
    expect(yesCalls.starts).toBe(1)
    expect(asks).toEqual(['ask', 'start'])

    for (const answer of [
      { answer: 'no' },
      { timedOut: true },
      { cancelled: true },
      new Error('the question service failed'),
    ]) {
      const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
      const refusing: WorkflowsToolHost = {
        ...host([high], [], calls),
        questions: {
          ask: async () => {
            if (answer instanceof Error) throw answer
            return answer
          },
        },
        startRun: async () => {
          calls.starts += 1
          throw new Error('the high-risk start must not run')
        },
      }
      await expect(
        executeWorkflowsTool({ action: 'start', definitionId: 'high-risk' }, refusing),
      ).rejects.toThrow()
      expect(calls.starts).toBe(0)
    }
  })

  it('verifies tool, check, human, and file evidence and binds the submitted reference', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-tools-'))
    TEMP_DIRECTORIES.push(workspace)
    await writeFile(join(workspace, 'out.md'), 'evidence\n', 'utf8')
    const entry = validateDefinition({
      v: 1,
      id: 'evidence-demo',
      name: 'Evidence demo',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: false,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
      },
      steps: [
        {
          id: 'tool-step',
          title: 'Tool',
          executor: 'main',
          prompt: 'Run it.',
          evidence: { kind: 'tool', name: 'shell', command: 'openspec validate auth --strict' },
          next: 'check-step',
        },
        {
          id: 'check-step',
          title: 'Check',
          executor: 'main',
          prompt: 'Check it.',
          evidence: { kind: 'check', command: 'openspec validate {name} --strict' },
          next: 'human-step',
        },
        {
          id: 'human-step',
          title: 'Human',
          executor: 'main',
          prompt: 'Ask it.',
          evidence: { kind: 'human', answer: 'yes' },
          next: 'file-step',
        },
        {
          id: 'file-step',
          title: 'File',
          executor: 'main',
          prompt: 'Write it.',
          evidence: { kind: 'file', path: 'out.md' },
          next: 'end',
        },
      ],
    })
    const run = createRun({
      definition: entry.id,
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: entry.steps.map((step) => step.id),
      id: 'run-evidence',
      now: 1_000,
    })
    const target: WorkflowsToolHost = {
      ...host([entry], [run]),
      workspace,
      evidenceContext: () => ({
        toolCalls: [
          {
            callId: 'call-tool',
            name: 'pwsh',
            arguments: { command: 'openspec validate auth --strict' },
            ok: true,
          },
        ],
        shellResults: [
          {
            callId: 'call-check',
            command: 'openspec validate auth --strict',
            at: 200,
            exitCode: 0,
            foreground: true,
          },
        ],
        stepStartedAt: 100,
        answers: [{ answer: 'yes' }],
      }),
    }
    const evidence = (stepId: string, kind: string, ref: string): unknown => ({
      action: 'evidence',
      runId: 'run-evidence',
      stepId,
      evidence: { kind, ref },
    })
    expect(
      await executeWorkflowsTool(evidence('tool-step', 'tool', 'call-tool') as never, target),
    ).toContain('verified')
    expect(
      await executeWorkflowsTool(evidence('check-step', 'check', 'call-check') as never, target),
    ).toContain('verified')
    expect(
      await executeWorkflowsTool(evidence('human-step', 'human', 'yes') as never, target),
    ).toContain('verified')
    expect(
      await executeWorkflowsTool(evidence('file-step', 'file', 'out.md') as never, target),
    ).toContain('verified')
    await expect(
      executeWorkflowsTool(evidence('tool-step', 'tool', 'other-call') as never, target),
    ).rejects.toThrow(/not the host-verified evidence/u)
    await expect(
      executeWorkflowsTool(evidence('file-step', 'file', '../outside.txt') as never, target),
    ).rejects.toThrow(/not workspace-relative/u)
    await expect(
      executeWorkflowsTool(evidence('file-step', 'file', 'missing.md') as never, target),
    ).rejects.toThrow(/not the host-verified evidence/u)
  })
})

describe('execution review scheduler compatibility', () => {
  it('accepts legacy continuousExecution alongside sessionReview and arms no second periodic timer', () => {
    const config = Config({
      continuousExecution: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 1 },
      sessionReview: { activeIntervalMinutes: 30 },
    }) as unknown as {
      continuousExecution: Record<string, unknown>
      sessionReview: Record<string, unknown>
    }
    expect(config.continuousExecution).toEqual({
      enabled: false,
      maxWriteLanes: 8,
      assessmentIntervalSeconds: 1,
    })
    expect(() =>
      Config({
        continuousExecution: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 1 },
      } as never),
    ).toThrow(/continuousExecution\.enabled.*qualification/u)
    expect(config.sessionReview).toEqual({ enabled: true, activeIntervalMinutes: 30 })
    let schedule = createAssessmentSchedule({
      executionId: 'exec-1',
      scopeRevision: 1,
      intervalSeconds: 1,
    })
    expect(schedule.nextAssessmentAt).toBeNull()
    schedule = recordAssessmentTrigger(schedule, {
      triggerId: 'intake-1',
      kind: 'intake',
      observedAt: 0,
      scopeRevision: 1,
    }).schedule
    const captured = captureAssessmentInputs(schedule, 0, { inputDigest: 'd0' })
    expect(captured.capture?.triggerIds).toEqual(['intake-1'])
    const later = captureAssessmentInputs(captured.schedule, 3_600_000, { inputDigest: 'd-hour' })
    expect(later.capture).toBeNull()
    expect(later.schedule.nextAssessmentAt).toBeNull()
    expect(later.schedule.expiryCount).toBe(0)
    expect(later.schedule.triggers.some((trigger) => trigger.kind === 'progress_expiry')).toBe(
      false,
    )
  })
})
describe('requestOwnerOverride arguments', () => {
  it('accepts an explicit review unit start with the flag', () => {
    expect(
      parseWorkflowsToolArgs({
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        task: '0123456789abcdef',
        requestOwnerOverride: true,
      }),
    ).toMatchObject({ requestOwnerOverride: true, task: '0123456789abcdef' })
  })

  it('rejects batch starts, other actions, missing targets, and non-boolean values', () => {
    expect(() =>
      parseWorkflowsToolArgs({ action: 'start', all: true, requestOwnerOverride: true }),
    ).toThrow(/not available to batch starts/u)
    expect(() =>
      parseWorkflowsToolArgs({
        action: 'resume',
        runId: 'run-1',
        requestOwnerOverride: true,
      }),
    ).toThrow(/only to the start action/u)
    expect(() =>
      parseWorkflowsToolArgs({
        action: 'start',
        definitionId: 'task-review',
        requestOwnerOverride: true,
      }),
    ).toThrow(/needs the change/u)
    expect(() =>
      parseWorkflowsToolArgs({
        action: 'start',
        change: 'auth',
        requestOwnerOverride: true,
      }),
    ).toThrow(/needs a review definitionId/u)
    expect(() =>
      parseWorkflowsToolArgs({
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        requestOwnerOverride: 'yes',
      }),
    ).toThrow(/must be a boolean/u)
  })

  it('rejects non-review definitions, task reviews without a selector, and whole-scope selectors', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const taskReview = definition('task-review', {
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'task-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the checked task',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-task', scope: 'task' },
          evidence: {
            kind: 'record',
            rule: 'task-review',
            change: '{name}',
            scope: 'task',
            task: '{taskId}',
            verdicts: ['PASS', 'ERROR'],
            path: '.dsh/workflows/records/task-review/{name}/tasks/{taskId}.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const wholeReview = definition('spec-review', {
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'spec-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole' },
          evidence: {
            kind: 'record',
            rule: 'spec-review',
            change: '{name}',
            scope: 'whole',
            phase: 'spec',
            verdict: 'PASS',
            digest: 'current',
            path: '.dsh/workflows/records/spec-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const plain = definition('plain')
    const target = host([taskReview, wholeReview, plain], [], calls)
    await expect(
      executeWorkflowsTool(
        {
          action: 'start',
          definitionId: 'plain',
          change: 'auth',
          requestOwnerOverride: true,
        },
        target,
      ),
    ).rejects.toThrow(/only to a review start/u)
    await expect(
      executeWorkflowsTool(
        {
          action: 'start',
          definitionId: 'task-review',
          change: 'auth',
          requestOwnerOverride: true,
        },
        target,
      ),
    ).rejects.toThrow(/needs one explicit task or section selector/u)
    await expect(
      executeWorkflowsTool(
        {
          action: 'start',
          definitionId: 'spec-review',
          change: 'auth',
          section: '1',
          requestOwnerOverride: true,
        },
        target,
      ),
    ).rejects.toThrow(/omit task and section/u)
    expect(calls.starts).toBe(0)
  })
})
describe('batch review start', () => {
  function settings(allowModelStart = true): Record<string, unknown> {
    return { allowModelStart, risk: 'low', gateOwnership: 'own', maxBlocks: 3, allowIntent: false }
  }

  it('parses the batch form and refuses a mixed or non-boolean call', () => {
    expect(parseWorkflowsToolArgs({ action: 'start', all: true })).toEqual({
      action: 'start',
      all: true,
    })
    expect(
      parseWorkflowsToolArgs({ action: 'start', all: false, definitionId: 'x' }),
    ).toMatchObject({ all: false, definitionId: 'x' })
    expect(() => parseWorkflowsToolArgs({ action: 'start', all: 'yes' })).toThrow(
      /all must be a boolean/u,
    )
    for (const extra of [
      { definitionId: 'task-review' },
      { change: 'auth' },
      { change: 'auth', task: '1.1 Task' },
      { change: 'auth', section: '1' },
    ]) {
      expect(() => parseWorkflowsToolArgs({ action: 'start', all: true, ...extra })).toThrow(
        /all: true starts every due review unit; omit definitionId, change, task, and section/u,
      )
    }
    expect(() => parseWorkflowsToolArgs({ action: 'list', all: true })).toThrow(
      /available only to the start action/u,
    )
  })

  it('starts an allowed unit, reports a live and two refused units, and never asks', async () => {
    const allowed = definition('spec-review', { settings: settings() })
    const noStart = definition('no-start', { settings: settings(false) })
    const high = definition('high-risk', { settings: { ...settings(), risk: 'high' } })
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const asks: string[] = []
    const due: DueReviewStart[] = [
      { definition: 'spec-review', change: 'auth', unit: 'spec', selection: { change: 'auth' } },
      { definition: 'no-start', change: 'auth', unit: 'spec', selection: { change: 'auth' } },
      {
        definition: 'high-risk',
        change: 'auth',
        unit: 'integration',
        selection: { change: 'auth' },
      },
      {
        definition: 'spec-review',
        change: 'auth',
        unit: 'spec-live',
        selection: { change: 'auth' },
        live: true,
      },
    ]
    const target: WorkflowsToolHost = {
      ...host([allowed, noStart, high], [], calls),
      questions: {
        ask: async () => {
          asks.push('ask')
          return { answer: 'yes' }
        },
      },
      dueReviewStarts: async () => due,
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text.split('\n')[0]).toBe('4 due review units: 1 started, 2 refused, 1 already live')
    expect(text).toContain('- auth spec-review spec: started')
    expect(text).toContain('- auth no-start spec: refused (')
    expect(text).toContain('refuses a model start')
    expect(text).toContain('needs a direct user yes')
    expect(text).toContain('- auth spec-review spec-live: live')
    expect(asks).toEqual([])
    expect(calls.starts).toBe(1)
  })

  it('reports a coverage reuse as already live and starts nothing for it', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => [
        {
          definition: 'task-review',
          change: 'auth',
          unit: '1.1 Task',
          selection: { change: 'auth', task: 'task-1' },
        },
      ],
      startRun: async () => ({
        run: runFor('/workspace'),
        firstStep: 'requirements',
        reused: true,
      }),
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text.split('\n')[0]).toBe('1 due review unit: 0 started, 0 refused, 1 already live')
    expect(text).toContain('- auth task-review 1.1 Task: live')
    expect(calls.starts).toBe(0)
  })

  it('reports five unchanged blocking units with stored dispositions and starts zero reviewers', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    let starts = 0
    const due: DueReviewStart[] = [
      ...Array.from({ length: 4 }, (_, index) => ({
        definition: 'task-review',
        change: `change-${String(index)}`,
        unit: `1.${String(index + 1)} Unit ${String(index)}`,
        selection: { change: `change-${String(index)}`, section: `1` },
        disposition: 'needs_repair' as const,
        detail: `FINDINGS at digest ${'a'.repeat(12)}…; findings 2`,
      })),
      {
        definition: 'task-review',
        change: 'change-error',
        unit: '1.5 Error',
        selection: { change: 'change-error', section: '1' },
        disposition: 'review_error' as const,
        recovery: 'owner_exception' as const,
        detail: `ERROR (invalid-output) at digest ${'b'.repeat(12)}…; findings 0`,
      },
    ]
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => due,
      startRun: async () => {
        starts += 1
        return { run: runFor('/workspace'), firstStep: 'review' }
      },
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text.split('\n')[0]).toBe(
      '5 due review units: 0 started, 5 suppressed, 0 refused, 0 already live',
    )
    expect(text).toContain('change-0 task-review 1.1 Unit 0: suppressed (needs_repair:')
    expect(text).toContain('change-3 task-review 1.4 Unit 3: suppressed (needs_repair:')
    expect(text).toContain(
      'change-error task-review 1.5 Error: suppressed (review_error: ERROR (invalid-output) at digest bbbbbbbbbbbb…; findings 0)',
    )
    expect(text).toContain('FINDINGS at digest aaaaaaaaaaaa')
    expect(text).toContain(
      '0 reviews started: every due review unit is suppressed at its current reviewed inputs.',
    )
    expect(text).toContain(`- needs_repair: ${FINDINGS_REPAIR_GUIDANCE}.`)
    expect(text).toContain(
      '- review_error (invalid-output): request the separate host-mediated owner exception for one unchanged round; it grants no approval and is not an ordinary retry.',
    )
    expect(text).not.toContain('no due review units')
    expect(text).not.toMatch(/\bPASS\b|\bVIOLATION\b/u)
    expect(text).not.toContain('requestOwnerOverride: true')
    expect(starts).toBe(0)
    expect(calls.starts).toBe(0)
  })

  it('retains every suppressed unit and disposition beyond the ordinary report cap', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    const due: DueReviewStart[] = Array.from({ length: 15 }, (_, index) => ({
      definition: 'task-review',
      change: `change-${String(index)}`,
      unit: `1.${String(index + 1)} Unit ${String(index)}`,
      selection: { change: `change-${String(index)}`, section: '1' },
      disposition: index % 2 === 0 ? ('needs_repair' as const) : ('review_error' as const),
      detail: index % 2 === 0 ? 'FINDINGS at digest aaaaaaaaaaaa…' : 'ERROR (invalid-output)',
    }))
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => due,
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    const lines = text.split('\n')
    expect(lines[0]).toBe(
      '15 due review units: 0 started, 15 suppressed, 0 refused, 0 already live',
    )
    const unitLines = lines.filter((line) => line.startsWith('- change-'))
    expect(unitLines).toHaveLength(15)
    for (const [index] of due.entries()) {
      expect(unitLines[index]).toContain(`change-${String(index)} task-review`)
      expect(unitLines[index]).toContain(
        index % 2 === 0 ? 'suppressed (needs_repair:' : 'suppressed (review_error:',
      )
    }
    expect(text).toContain('0 reviews started: every due review unit is suppressed')
    expect(text).not.toContain('more due review units not shown')
    expect(calls.starts).toBe(0)
  })

  it('directs a confirmed CYBER_POLICY refusal to operator-confirmed recovery, not owner override', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => [
        {
          definition: 'task-review',
          change: 'change-policy',
          unit: '1.1 Policy',
          selection: { change: 'change-policy', section: '1' },
          disposition: 'review_error',
          recovery: 'operator_policy',
          detail: 'ERROR (permission) at digest bbbbbbbbbbbb…; findings 0',
        },
      ],
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text).toContain('0 reviews started')
    expect(text).toContain(
      '- review_error (confirmed CYBER_POLICY refusal): use operator-confirmed /workflows retry-policy for the refused run after external resolution; no approval is granted.',
    )
    expect(text).not.toContain('owner exception')
    expect(text).not.toContain('requestOwnerOverride')
    expect(calls.starts).toBe(0)
  })

  it('keeps suppressed disposition guidance alongside started units in a mixed batch', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    const due: DueReviewStart[] = [
      {
        definition: 'task-review',
        change: 'change-start',
        unit: '1.1 Start',
        selection: { change: 'change-start', section: '1' },
      },
      {
        definition: 'task-review',
        change: 'change-repair',
        unit: '1.2 Repair',
        selection: { change: 'change-repair', section: '1' },
        disposition: 'needs_repair',
        detail: 'FINDINGS at digest aaaaaaaaaaaa…; findings 1',
      },
      {
        definition: 'task-review',
        change: 'change-error',
        unit: '1.3 Error',
        selection: { change: 'change-error', section: '1' },
        disposition: 'review_error',
        recovery: 'owner_exception',
        detail: 'ERROR (invalid-output) at digest bbbbbbbbbbbb…; findings 0',
      },
    ]
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => due,
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text.split('\n')[0]).toBe(
      '3 due review units: 1 started, 2 suppressed, 0 refused, 0 already live',
    )
    expect(text).not.toContain('0 reviews started: every due review unit')
    expect(text).toContain(`- needs_repair: ${FINDINGS_REPAIR_GUIDANCE}.`)
    expect(text).toContain('- review_error (invalid-output):')
    expect(calls.starts).toBe(1)
  })

  it('bounds the report and turns one failed start into its own refusal line', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    const due: DueReviewStart[] = Array.from({ length: 15 }, (_, index) => ({
      definition: 'task-review',
      change: `change-${String(index)}`,
      unit: `1.${String(index)} Task${index === 9 || index === 10 ? ` ${'x'.repeat(300)}` : ''}`,
      selection: { change: `change-${String(index)}`, task: `task-${String(index)}` },
    }))
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => due,
      startRun: async (_definition, _at, selection) => {
        calls.starts += 1
        if (selection?.change === 'change-9') {
          throw new Error('the reviewer provider is unavailable')
        }
        return {
          run: runFor('/workspace', `run-${String(calls.starts)}`),
          firstStep: 'requirements',
        }
      },
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    const lines = text.split('\n')
    expect(lines[0]).toBe('15 due review units: 14 started, 1 refused, 0 already live')
    expect(lines).toHaveLength(1 + 12 + 1)
    expect(lines.at(-1)).toBe('- and 3 more due review units not shown')
    for (const line of lines.slice(1)) expect(line.length).toBeLessThanOrEqual(200)
    // The outcome and the reason survive a long label; only the label is clipped.
    expect(lines.some((line) => line.includes('…: started'))).toBe(true)
    expect(
      lines.some((line) => line.includes('…: refused (the reviewer provider is unavailable)')),
    ).toBe(true)
    // One failure never fails the call or stops another unit's start.
    expect(calls.starts).toBe(15)
  })

  it('reports a run that failed before activation as refused with its reason', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => [
        {
          definition: 'task-review',
          change: 'auth',
          unit: '1.1 Task',
          selection: { change: 'auth', task: 'task-1' },
        },
        {
          definition: 'task-review',
          change: 'auth',
          unit: '1.2 Task',
          selection: { change: 'auth', task: 'task-2' },
        },
      ],
      startRun: async (_definition, _at, selection) => {
        calls.starts += 1
        const run = runFor('/workspace', `run-${String(calls.starts)}`)
        if (selection?.task === 'task-1') {
          return {
            run: {
              ...run,
              status: 'failed',
              steps: [
                {
                  id: 'requirements',
                  state: 'failed' as const,
                  reason: 'the host subagent service is unavailable',
                },
              ],
            },
            firstStep: 'requirements',
          }
        }
        return { run, firstStep: 'requirements' }
      },
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text.split('\n')[0]).toBe('2 due review units: 1 started, 1 refused, 0 already live')
    expect(text).toContain('refused (the host subagent service is unavailable)')
    expect(calls.starts).toBe(2)
  })

  it('reports a policy-refused unit with its guidance while other batch units start', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('spec-review', { settings: settings() })
    const asks: string[] = []
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      questions: {
        ask: async () => {
          asks.push('ask')
          return { answer: 'yes' }
        },
      },
      dueReviewStarts: async () => [
        {
          definition: 'spec-review',
          change: 'auth',
          unit: 'spec',
          selection: { change: 'auth' },
        },
        {
          definition: 'spec-review',
          change: 'other',
          unit: 'spec',
          selection: { change: 'other' },
        },
      ],
      startRun: async (_definition, _at, selection) => {
        calls.starts += 1
        if (selection?.change === 'auth') {
          throw new Error(
            'CYBER_POLICY permission refusal for auth phase spec: no approval was produced and unchanged redispatch is suspended; use /workflows retry-policy run-a',
          )
        }
        return { run: runFor('/workspace', 'run-other'), firstStep: 'requirements' }
      },
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    expect(text.split('\n')[0]).toBe('2 due review units: 1 started, 1 refused, 0 already live')
    expect(text).toContain('refused (CYBER_POLICY')
    expect(text).toContain(': started')
    expect(asks).toEqual([])
    expect(calls.starts).toBe(2)
  })

  it('keeps the definition and the unit distinguishable in a refusal line', async () => {
    const calls: Calls = { starts: 0, resumes: 0, cancels: 0 }
    const entry = definition('task-review', { settings: settings() })
    // A long shared change name would previously clip the definition and both
    // task numbers, making two refusals read the same.
    const longChange = 'c'.repeat(61)
    const target: WorkflowsToolHost = {
      ...host([entry], [], calls),
      dueReviewStarts: async () => [
        {
          definition: 'task-review',
          change: longChange,
          unit: '1.1 Task',
          selection: { change: longChange, task: 'task-1' },
        },
        {
          definition: 'task-review',
          change: longChange,
          unit: '1.2 Task',
          selection: { change: longChange, task: 'task-2' },
        },
      ],
      startRun: async () => {
        throw new Error('the reviewer provider is unavailable')
      },
    }
    const text = await executeWorkflowsTool({ action: 'start', all: true }, target)
    const lines = text.split('\n').slice(1)
    expect(lines).toHaveLength(2)
    expect(lines[0]).not.toBe(lines[1])
    expect(lines[0]).toContain('task-review')
    expect(lines[0]).toContain('1.1 Task')
    expect(lines[1]).toContain('1.2 Task')
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(200)
      expect(line).toContain('refused (the reviewer provider is unavailable)')
    }
  })

  it('reports no due units without failing the call', async () => {
    const target: WorkflowsToolHost = {
      ...host([definition('task-review', { settings: settings() })]),
      dueReviewStarts: async () => [],
    }
    expect(await executeWorkflowsTool({ action: 'start', all: true }, target)).toBe(
      'no due review units',
    )
  })
})

describe('workflows command and prompt context', () => {
  function commandHost(calls: Record<string, number>) {
    return {
      workspace: '/workspace',
      session: 'session-1',
      questions: { ask: async () => ({ answer: 'yes' }) },
      openView: () => 'view opened',
      run: async (id: string) => {
        calls.run = (calls.run ?? 0) + 1
        return { runId: `run-${id}`, firstStep: 'requirements' }
      },
      resume: async () => {
        calls.resume = (calls.resume ?? 0) + 1
        return { stepId: 'spec' }
      },
      install: async (path: string) => {
        calls.install = (calls.install ?? 0) + 1
        return { id: path.split('/').at(-1)?.replace('.json', '') ?? 'mine' }
      },
      adopt: async () => {
        calls.adopt = (calls.adopt ?? 0) + 1
        return { ok: true }
      },
      status: async () => 'bounded status',
    }
  }

  it('opens the view and starts nothing for a display-only command', async () => {
    const calls: Record<string, number> = {}
    const result = await runWorkflowCommand('', commandHost(calls))
    expect(result).toEqual({ kind: 'view', text: 'view opened' })
    expect(calls).toEqual({})
  })

  it('runs, resumes, installs after confirmation, and adopts', async () => {
    const calls: Record<string, number> = {}
    const host = commandHost(calls)
    expect(await runWorkflowCommand('run model-start', host)).toMatchObject({ kind: 'result' })
    expect(await runWorkflowCommand('resume run-1', host)).toMatchObject({ kind: 'result' })
    expect(await runWorkflowCommand('status', host)).toEqual({
      kind: 'result',
      text: 'bounded status',
    })
    expect(await runWorkflowCommand('install .dsh/workflows/drafts/mine.json', host)).toMatchObject(
      {
        kind: 'result',
      },
    )
    expect(await runWorkflowCommand('adopt auth', host)).toMatchObject({ kind: 'result' })
    expect(calls).toEqual({ run: 1, resume: 1, install: 1, adopt: 1 })

    const silent = { ...commandHost({}), questions: undefined }
    expect(await runWorkflowCommand('install x.json', silent)).toMatchObject({ kind: 'error' })
    const no = { ...commandHost({}), questions: { ask: async () => ({ answer: 'no' }) } }
    expect(await runWorkflowCommand('install x.json', no)).toMatchObject({ kind: 'error' })
    expect(await runWorkflowCommand('unknown', host)).toMatchObject({ kind: 'error' })
  })

  it('confirms policy recovery only on an explicit non-timeout yes and passes the token once', async () => {
    const calls: Record<string, number> = {}
    const recovered: Array<readonly [string, string | undefined]> = []
    const asked: string[] = []
    const base = commandHost(calls)
    const host = {
      ...base,
      questions: {
        ask: async (request: { question: string }) => {
          asked.push(request.question)
          return { answer: 'yes' }
        },
      },
      retryPolicyQuestion: async (runId: string) => ({
        question: `Confirm one recovery for ${runId}?`,
        token: 'single-use-token',
      }),
      retryPolicy: async (runId: string, token?: string) => {
        recovered.push([runId, token])
        return { ok: true, text: 'one-review policy recovery authorized' }
      },
    }
    expect(await runWorkflowCommand('retry-policy run-1', host)).toEqual({
      kind: 'result',
      text: 'one-review policy recovery authorized',
    })
    expect(recovered).toEqual([['run-1', 'single-use-token']])
    expect(asked).toEqual(['Confirm one recovery for run-1?'])

    for (const answer of [
      { answer: 'no' },
      { answer: 'yes!' },
      { timedOut: true, answer: 'yes' },
      {},
    ]) {
      const refusedHost = {
        ...host,
        questions: { ask: async () => answer },
        retryPolicy: async (runId: string, token?: string) => {
          recovered.push([runId, token])
          return { ok: true, text: 'must not dispatch' }
        },
      }
      const result = await runWorkflowCommand('retry-policy run-2', refusedHost)
      expect(result.kind).toBe('error')
      expect(result.text).toContain('not confirmed')
    }
    expect(recovered).toEqual([['run-1', 'single-use-token']])

    const unavailable = await runWorkflowCommand('retry-policy run-1', base)
    expect(unavailable.kind).toBe('error')
    expect(unavailable.text).toContain('unavailable')
    expect(await runWorkflowCommand('retry-policy', host)).toMatchObject({ kind: 'error' })
    expect(await runWorkflowCommand('retry-policy run-1 extra', host)).toMatchObject({
      kind: 'error',
    })
  })

  it('renders no context when no run is active and caps the active lines', () => {
    expect(renderActiveRunsContext([])).toBe('')
    const run = runFor('/workspace')
    const one = renderActiveRunsContext([run])
    expect(one).toContain('model-start')
    expect(one).toContain('requirements')
    expect(one.split('\n')).toHaveLength(1)
    const many = Array.from({ length: 9 }, (_, index) => ({
      ...runFor('/workspace', `run-${String(index)}`),
    }))
    const lines = renderActiveRunsContext(many).split('\n')
    expect(lines.length).toBeLessThanOrEqual(5)
    expect(lines.at(-1)).toContain('more active run')
    // Multiline and oversized identifiers stay on one bounded line.
    const multiline = {
      ...runFor('/workspace'),
      definition: { id: 'a\\nb\\nc', name: 'a\\nb\\nc', version: 0 },
      id: 'run-multiline',
    }
    const normalized = renderActiveRunsContext([multiline])
    expect(normalized.split('\n')).toHaveLength(1)
    expect(normalized.length).toBeLessThanOrEqual(240)
    const huge = {
      ...runFor('/workspace'),
      definition: { id: 'x'.repeat(100_000), name: 'x'.repeat(100_000), version: 0 },
    }
    const bounded = renderActiveRunsContext([huge])
    expect(bounded.split('\n')).toHaveLength(1)
    expect(bounded.length).toBeLessThanOrEqual(240)
    // Unicode line separators are normalized too.
    const baseStep = runFor('/workspace').steps[0]!
    const unicode = {
      ...runFor('/workspace'),
      steps: [
        { ...baseStep, id: 'a\u2028b\u2028c\u2028d\u2028e\u2028f\u2028g', state: 'open' as const },
      ],
    }
    const unicodeText = renderActiveRunsContext([unicode])
    expect(unicodeText.split('\n')).toHaveLength(1)
    expect(unicodeText).not.toContain('\u2028')
    // A long definition still leaves room for the current step.
    const longDefinition = {
      ...runFor('/workspace'),
      definition: { id: 'd'.repeat(240), name: 'd'.repeat(240), version: 0 },
      steps: [{ ...baseStep, id: 'requirements', state: 'open' as const }],
    }
    const longText = renderActiveRunsContext([longDefinition])
    expect(longText.split('\n')).toHaveLength(1)
    expect(longText.length).toBeLessThanOrEqual(240)
    expect(longText).toContain('step requirements')
    expect(longText).toContain('dddd')
  })

  it('registers data-derived text without interpolation', () => {
    const registered: Array<{
      name: string
      interpolate?: boolean
      text: (context?: { scope?: unknown }) => string
    }> = []
    const ok = registerActiveRunsContext(
      {
        systemPrompt: {
          context: (contribution) => {
            registered.push(contribution)
            return () => {}
          },
        },
        effect: (callback) => callback(),
      },
      () => [
        {
          ...runFor('/workspace'),
          steps: [{ ...runFor('/workspace').steps[0]!, id: '{{unknown_workflow_step}}' }],
        },
      ],
    )
    expect(ok).toBe(true)
    expect(registered[0]?.interpolate).toBe(false)
    expect(registered[0]?.text()).toContain('{{unknown_workflow_step}}')
  })

  it('names the branch pending step, not the array-first one', () => {
    const base = runFor('/workspace')
    const run = {
      ...base,
      branchPath: ['yes', 'join'],
      steps: [
        { ...base.steps[0], id: 'join', state: 'open' as const },
        { ...base.steps[0], id: 'yes', state: 'blocked' as const },
      ],
    }
    const text = renderActiveRunsContext([run])
    expect(text).toContain('step yes')
    expect(text).not.toContain('step join')
  })

  it('registers the dynamic context only when the system-prompt service exists', () => {
    const registered: Array<{
      name: string
      text: (context?: { scope?: unknown }) => string
    }> = []
    const ok = registerActiveRunsContext(
      {
        systemPrompt: {
          context: (contribution) => {
            registered.push(contribution)
            return () => {}
          },
        },
        effect: (callback) => callback(),
      },
      () => [],
    )
    expect(ok).toBe(true)
    expect(registered[0]?.name).toBe('workflows-active-runs')
    expect(registered[0]?.text()).toBe('')
    expect(registerActiveRunsContext({}, () => [])).toBe(false)
  })

  it('keeps the service receiver and passes the assembly scope to the provider', () => {
    const layers: Array<{ name: string; text: (context?: { scope?: unknown }) => string }> = []
    const service = {
      layers,
      context(contribution: { name: string; text: (context?: { scope?: unknown }) => string }) {
        if (this.layers === undefined) throw new TypeError('lost receiver')
        this.layers.push(contribution)
        return () => {}
      },
    }
    expect(
      registerActiveRunsContext(
        { systemPrompt: service, effect: (callback) => callback() },
        (context) => (context?.scope === 'session-1' ? [runFor('/workspace')] : []),
      ),
    ).toBe(true)
    expect(layers).toHaveLength(1)
    expect(layers[0]?.text({ scope: 'session-1' })).toContain('model-start')
    expect(layers[0]?.text({ scope: 'other' })).toBe('')
  })
})

describe('note action', () => {
  it('validates the note fields and routes to the host note writer', async () => {
    const calls: Array<Record<string, unknown>> = []
    const target: WorkflowsToolHost = {
      ...host([]),
      note: async (input) => {
        calls.push({ ...input })
        return 'note written'
      },
    }
    expect(
      await executeWorkflowsTool(
        {
          action: 'note',
          change: 'auth',
          task: '1.1 First task',
          status: 'in-progress',
          reason: 'why',
        },
        target,
      ),
    ).toBe('note written')
    expect(calls).toEqual([
      { change: 'auth', task: '1.1 First task', status: 'in-progress', reason: 'why' },
    ])
    await expect(
      executeWorkflowsTool(
        { action: 'note', change: 'auth', task: '1.1 x', status: 'done' },
        target,
      ),
    ).rejects.toThrow(/status must be one of/u)
    await expect(
      executeWorkflowsTool({ action: 'note', change: 'auth', status: 'blocked' }, target),
    ).rejects.toThrow(/note needs a change, a task/u)
    await expect(
      executeWorkflowsTool(
        { action: 'note', change: 'auth', task: '1.1 x', status: 'blocked' },
        host([]),
      ),
    ).rejects.toThrow(/cannot record a progress note/u)
  })
})

describe('observational review diagnostics', () => {
  it('reports equal endpoints as zero and missing or invalid intervals as unknown', async () => {
    const run = {
      ...runFor('/workspace'),
      steps: [
        {
          id: 'review',
          state: 'open' as const,
          phases: { requestedAt: 500, admittedAt: 100, snapshotPreparedAt: 100 },
          reviewMode: 'live' as const,
          fallbackReason: 'raw error /secret/path',
        },
      ],
    }
    const target = host([definition('model-start')], [run])
    const text = await executeWorkflowsTool({ action: 'status', runId: run.id }, target)
    expect(text).toContain('mode live')
    expect(text).not.toContain('raw error')
    expect(text).toContain('admission=unknown')
    expect(text).toContain('snapshotPreparation=0ms')
    expect(text).toContain('providerActivation=unknown')
    expect(text).toContain('reviewerExecution=unknown')
    expect(text).toContain('postVerdictCompletion=unknown')
    expect(text).toContain('totalCycle=unknown')
    expect(text).not.toContain('verdictToCoverage')
    const equal = {
      ...run,
      steps: [
        {
          id: 'review',
          state: 'open' as const,
          phases: { requestedAt: 100, admittedAt: 100 },
          reviewMode: 'snapshot' as const,
        },
      ],
    }
    const equalText = await executeWorkflowsTool(
      { action: 'status', runId: equal.id },
      host([definition('model-start')], [equal]),
    )
    expect(equalText).toContain('mode snapshot')
    expect(equalText).toContain('admission=0ms')
    expect(equalText).toContain('snapshotPreparation=unknown')
  })

  it('refuses status when no observational authenticated lookup is supplied', async () => {
    const run = runFor('/workspace')
    const target = host([definition('model-start')], [run])
    delete target.readRunForStatus
    await expect(executeWorkflowsTool({ action: 'status', runId: run.id }, target)).rejects.toThrow(
      /authenticated run lookup/u,
    )
    target.readRunForStatus = async () => undefined
    await expect(executeWorkflowsTool({ action: 'status', runId: run.id }, target)).rejects.toThrow(
      /not authenticated/u,
    )
  })

  it('reports the executing review step diagnostics for a multi-phase run', async () => {
    const run = {
      ...runFor('/workspace'),
      steps: [
        {
          id: 'spec-review',
          state: 'done' as const,
          reviewMode: 'snapshot' as const,
          phases: { requestedAt: 100, admittedAt: 110 },
        },
        {
          id: 'integration-review',
          state: 'open' as const,
          reviewMode: 'live' as const,
          fallbackReason: 'unmerged-index' as const,
          phases: { requestedAt: 200, admittedAt: 250 },
        },
      ],
    }
    const text = await executeWorkflowsTool(
      { action: 'status', runId: run.id },
      host([definition('model-start')], [run]),
    )
    expect(text).toContain('next integration-review')
    expect(text).toContain('mode live (unmerged-index)')
    expect(text).toContain('admission=50ms')
    expect(text).not.toContain('mode snapshot')
  })
})

describe('workflows execution tool actions', () => {
  it('parses the three execution actions and refuses malformed selectors', () => {
    expect(
      parseWorkflowsToolArgs({
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['add-x'] },
        completion: 'implement',
        parallel: false,
      }),
    ).toEqual({
      action: 'execution_begin',
      scope: { kind: 'changes', changes: ['add-x'] },
      completion: 'implement',
      parallel: false,
    })
    expect(
      parseWorkflowsToolArgs({
        action: 'execution_begin',
        scope: { kind: 'active_changes' },
        completion: 'archive',
      }),
    ).toMatchObject({ action: 'execution_begin', completion: 'archive' })
    expect(
      parseWorkflowsToolArgs({
        action: 'execution_begin',
        scope: { kind: 'task', description: 'Do the task', paths: ['packages/x/'] },
        completion: 'integrate',
      }),
    ).toMatchObject({ action: 'execution_begin', completion: 'integrate' })
    expect(parseWorkflowsToolArgs({ action: 'execution_status', executionId: 'exec-1' })).toEqual({
      action: 'execution_status',
      executionId: 'exec-1',
    })
    expect(parseWorkflowsToolArgs({ action: 'execution_stop', executionId: 'exec-1' })).toEqual({
      action: 'execution_stop',
      executionId: 'exec-1',
    })
    for (const invalid of [
      { action: 'execution_begin', completion: 'implement' },
      { action: 'execution_begin', scope: { kind: 'changes', changes: ['add-x'] } },
      { action: 'execution_begin', scope: { kind: 'other' }, completion: 'implement' },
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: [] },
        completion: 'implement',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['../bad'] },
        completion: 'implement',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'active_changes', changes: ['extra'] },
        completion: 'implement',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'task', description: '', paths: ['packages/x/'] },
        completion: 'implement',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'task', description: 'x', paths: [] },
        completion: 'implement',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['add-x'] },
        completion: 'publish',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['add-x'] },
        completion: 'implement',
        parallel: 'yes',
      },
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['add-x'] },
        completion: 'implement',
        executionId: 'exec-1',
      },
      { action: 'execution_status' },
      { action: 'execution_stop' },
      { action: 'execution_status', executionId: 'exec-1', scope: { kind: 'active_changes' } },
    ]) {
      expect(() => parseWorkflowsToolArgs(invalid), JSON.stringify(invalid)).toThrow()
    }
  })

  it('returns bounded begin, status and stop responses and refuses foreign callers', async () => {
    const secret = 'SUPER-SECRET-TOKEN-98765'
    const resolver: ScopeResolver = {
      activeChanges: () => ['alpha', 'beta'],
      readChange: (_workspace, change) =>
        change === 'alpha'
          ? { tasks: [{ id: 'a1', text: 'Alpha one' }], paths: ['packages/alpha/'] }
          : change === 'beta'
            ? { tasks: [{ id: 'b1', text: 'Beta one' }], paths: ['packages/beta/'] }
            : undefined,
    }
    const service = createInMemoryExecutionService({
      config: { enabled: true, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver,
      hooks: { now: () => 1_000 },
    })
    const intake = await service.recordOwnerEvent({
      eventId: 'evt-1',
      sourceKind: 'direct_owner_event',
      rootSessionId: 'session-1',
      originTurn: 1,
      workspaceId: '/workspace',
      repositoryId: '/workspace',
      text: `implement alpha and beta with credential ${secret}`,
      scope: { kind: 'changes', changes: ['alpha', 'beta'] },
    })
    expect(intake.status).toBe('authorized')
    if (intake.status !== 'authorized') return
    const target: WorkflowsToolHost = {
      ...host([], []),
      execution: service,
      executionCaller: {
        sessionId: 'session-1',
        workspace: '/workspace',
        repositoryId: '/workspace',
        originTurn: 1,
      },
    }
    const beginText = await executeWorkflowsTool(
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['alpha', 'beta'] },
        completion: 'implement',
      },
      target,
    )
    expect(beginText).not.toContain(secret)
    const begin = JSON.parse(beginText) as ExecutionResponse<ExecutionBeginResult>
    expect(begin.ok).toBe(true)
    if (!begin.ok) return
    expect(begin.executionId).toBe(intake.executionId)
    expect(begin.scopeRevision).toBe(1)
    expect(begin.state).toBe('planning')
    expect(begin.scope).toEqual({ kind: 'changes', changes: ['alpha', 'beta'] })
    expect(begin.completion).toBe('implement')
    expect(begin.parallel).toBe(true)
    expect(begin.writingLimit).toBe(8)
    expect(begin.assessmentIntervalSeconds).toBe(900)
    expect(begin.units.map((unit) => unit.id)).toEqual(['alpha', 'beta'])

    const partialText = await executeWorkflowsTool(
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['alpha'] },
        completion: 'implement',
      },
      target,
    )
    const partial = JSON.parse(partialText) as ExecutionResponse<ExecutionBeginResult>
    expect(partial.ok).toBe(false)
    if (!partial.ok) {
      expect(partial.error.code).toBe('SCOPE_INCOMPLETE')
      expect(partial.error.details).toMatchObject({
        gaps: [{ id: 'beta', description: 'Implement change beta' }],
      })
      expect(Object.keys(partial.error).sort()).toEqual([
        'code',
        'details',
        'executionId',
        'laneId',
        'message',
        'requiresOwner',
        'retryable',
      ])
    }
    expect(partialText).not.toContain(secret)

    const statusText = await executeWorkflowsTool(
      { action: 'execution_status', executionId: intake.executionId },
      target,
    )
    expect(statusText).not.toContain(secret)
    const status = JSON.parse(statusText) as ExecutionResponse<ExecutionStatusResult>
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.state).toBe('planning')
      expect(status.coverage).toMatchObject({ total: 2, remaining: 2 })
      expect(status.capacity.availableWriters).toBe(8)
      expect(status.assessmentsDue.map((trigger) => trigger.kind)).toEqual(['intake'])
    }

    const missingText = await executeWorkflowsTool(
      { action: 'execution_status', executionId: 'exec-missing' },
      target,
    )
    const missing = JSON.parse(missingText) as ExecutionResponse<ExecutionStatusResult>
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error).toMatchObject({
        code: 'EXECUTION_NOT_FOUND',
        executionId: null,
        laneId: null,
        retryable: false,
        requiresOwner: false,
        details: {},
      })
    }

    const foreign: WorkflowsToolHost = {
      ...target,
      executionCaller: {
        sessionId: 'session-foreign',
        workspace: '/workspace',
        repositoryId: '/workspace',
      },
    }
    for (const args of [
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['alpha', 'beta'] },
        completion: 'implement',
      },
      { action: 'execution_status', executionId: intake.executionId },
      { action: 'execution_stop', executionId: intake.executionId },
    ]) {
      const text = await executeWorkflowsTool(args, foreign)
      const response = JSON.parse(text) as ExecutionResponse<unknown>
      expect(response.ok).toBe(false)
      if (!response.ok) {
        expect(response.error.code).toBe('SCOPE_NOT_AUTHORIZED')
        expect(response.error.executionId).toBeNull()
      }
      expect(text).not.toContain('alpha')
      expect(text).not.toContain(secret)
    }

    const stopText = await executeWorkflowsTool(
      { action: 'execution_stop', executionId: intake.executionId },
      target,
    )
    const stopped = JSON.parse(stopText) as ExecutionResponse<ExecutionStopResult>
    expect(stopped).toMatchObject({
      ok: true,
      executionId: intake.executionId,
      state: 'stopped',
      admissionEnabled: false,
      cancellationRequested: true,
      preservedWorktrees: [],
    })
    const repeatedText = await executeWorkflowsTool(
      { action: 'execution_stop', executionId: intake.executionId },
      target,
    )
    expect(JSON.parse(repeatedText)).toEqual(stopped)
    const afterStopText = await executeWorkflowsTool(
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['alpha', 'beta'] },
        completion: 'implement',
      },
      target,
    )
    const afterStop = JSON.parse(afterStopText) as ExecutionResponse<ExecutionBeginResult>
    expect(afterStop.ok).toBe(false)
    if (!afterStop.ok) expect(afterStop.error.code).toBe('EXECUTION_STOPPED')
  })

  it('returns CAPABILITY_UNAVAILABLE without a service or when disabled', async () => {
    const withoutService = host([], [])
    const disabledService = createInMemoryExecutionService({
      config: { enabled: false, maxWriteLanes: 8, assessmentIntervalSeconds: 900 },
      resolver: {
        activeChanges: () => ['alpha'],
        readChange: () => ({ tasks: [], paths: ['packages/alpha/'] }),
      },
    })
    for (const args of [
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: ['alpha'] },
        completion: 'implement',
      },
      { action: 'execution_status', executionId: 'exec-1' },
      { action: 'execution_stop', executionId: 'exec-1' },
    ]) {
      const text = await executeWorkflowsTool(args, withoutService)
      const response = JSON.parse(text) as ExecutionResponse<unknown>
      expect(response.ok).toBe(false)
      if (!response.ok) {
        expect(response.error.code).toBe('CAPABILITY_UNAVAILABLE')
        expect(response.error.executionId).toBeNull()
        expect(response.error.laneId).toBeNull()
        expect(response.error.details).toEqual({})
      }
    }
    const disabledTarget: WorkflowsToolHost = { ...withoutService, execution: disabledService }
    for (const [args, code] of [
      [
        {
          action: 'execution_begin',
          scope: { kind: 'changes', changes: ['alpha'] },
          completion: 'implement',
        },
        'CAPABILITY_UNAVAILABLE',
      ],
      [{ action: 'execution_status', executionId: 'exec-1' }, 'EXECUTION_NOT_FOUND'],
      [{ action: 'execution_stop', executionId: 'exec-1' }, 'EXECUTION_NOT_FOUND'],
    ] as readonly [Record<string, unknown>, string][]) {
      const text = await executeWorkflowsTool(args, disabledTarget)
      const response = JSON.parse(text) as ExecutionResponse<unknown>
      expect(response.ok).toBe(false)
      if (!response.ok) {
        expect(response.error.code).toBe(code)
        expect(response.error.executionId).toBeNull()
        expect(response.error.laneId).toBeNull()
        expect(response.error.details).toEqual({})
      }
    }
  })

  it('turns execution selector parse errors into bounded ExecutionResponse failures', async () => {
    const target = host([], [])
    for (const invalid of [
      {
        action: 'execution_begin',
        scope: { kind: 'changes', changes: [] },
        completion: 'implement',
      },
      { action: 'execution_begin', scope: { kind: 'other' }, completion: 'implement' },
      { action: 'execution_begin', completion: 'implement' },
      { action: 'execution_status' },
      { action: 'execution_stop', executionId: '   ' },
      { action: 'execution_stop', executionId: '' },
    ]) {
      const text = await executeWorkflowsTool(invalid, target)
      expect(text.length).toBeLessThanOrEqual(16_000)
      const response = JSON.parse(text) as ExecutionResponse<unknown>
      expect(response.ok).toBe(false)
      if (response.ok) continue
      expect(response.error.code).toBe('OWNER_DECISION_REQUIRED')
      expect(typeof response.error.message).toBe('string')
      expect(response.error.message.length).toBeLessThanOrEqual(500)
      expect(response.error.executionId).toBeNull()
      expect(response.error.laneId).toBeNull()
      expect(typeof response.error.retryable).toBe('boolean')
      expect(typeof response.error.requiresOwner).toBe('boolean')
      expect(response.error.details).toEqual({ field: 'arguments' })
    }
  })
})
