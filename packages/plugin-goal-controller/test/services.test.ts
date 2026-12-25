import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  CompletionEvidence,
  ExecutionRecord,
  GoalLike,
  ValidatedBlocker,
  VerificationResult,
} from '../lib/core.js'
import {
  createGoalEvaluatorServices,
  type EvaluatorPolicy,
  type GoalEvaluatorOptions,
  type OwnerDependencyProbe,
} from '../lib/services.js'

const agent = {
  id: 'session-1',
  session: { header: { cwd: '/fake/workspace' } },
}

function goal(overrides: Partial<GoalLike> = {}): GoalLike {
  return {
    id: 'goal-1',
    revision: 3,
    objective: 'Ship the independent evaluator',
    phase: 'active',
    roundsStarted: 1,
    maxGoalRounds: 10,
    ...overrides,
  }
}

function record(overrides: Partial<ExecutionRecord> = {}): ExecutionRecord {
  return {
    v: 1,
    sessionId: 'session-1',
    goalId: 'goal-1',
    revision: 3,
    objective: 'Ship the independent evaluator',
    criteria: ['Criterion A'],
    state: 'READY',
    lastDecision: { at: 1, code: 'test', reason: 'test' },
    corrections: [],
    progress: [],
    retryCount: 0,
    repeatedFailureCount: 0,
    ...overrides,
  }
}

function assessment(
  criterion: string,
  overrides: Partial<CompletionEvidence> = {},
): CompletionEvidence {
  return {
    criterion,
    evidence: 'Independent assessment shows the criterion is satisfied.',
    kind: 'assessment',
    current: true,
    revision: 3,
    ...overrides,
  }
}

function blocker(overrides: Partial<ValidatedBlocker> = {}): ValidatedBlocker {
  return {
    category: 'mfa',
    action: 'Owner must approve the MFA prompt',
    ownerOnlyReason: 'Only the owner can complete the MFA challenge',
    alternativesChecked: ['checked for local bypass'],
    dependentWork: ['all remaining acceptance steps'],
    evidence: ['the portal waits for the MFA prompt'],
    validatedAt: 10,
    revision: 3,
    ...overrides,
  }
}

function proposal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    category: 'mfa',
    action: 'Owner must approve the MFA prompt',
    ownerOnlyReason: 'Only the owner can complete the MFA challenge',
    alternativesChecked: ['checked for local bypass'],
    dependentWork: ['all remaining acceptance steps'],
    evidence: ['the portal waits for the MFA prompt'],
    independentWorkRemaining: false,
    ...overrides,
  }
}

interface RecordedActivation {
  readonly provider: string
  readonly label: string
  readonly prompt: string
  readonly parent: unknown
  readonly cwd: string | undefined
  readonly agentPreset: string | undefined
  readonly agentOptions: Record<string, unknown> | undefined
  readonly signal: unknown
  readonly delivery: unknown
}

interface FakeRuntimeOptions {
  readonly capabilities?: { readonly agentOptions?: boolean; readonly agentPreset?: boolean }
  readonly inheritsParentContext?: boolean
  readonly registerProvider?: boolean
  readonly getProviderError?: unknown
  readonly startError?: unknown
  readonly hangStart?: boolean
  readonly hangResult?: boolean
  readonly hangDispose?: boolean
  readonly stopReason?: string
  readonly diagnostic?: string
  readonly respond?: (activation: RecordedActivation) => string | Promise<string>
}

function createFakeRuntime(options: FakeRuntimeOptions = {}) {
  const activations: RecordedActivation[] = []
  let startCalls = 0
  let disposeCalls = 0
  const provider = {
    name: 'spawn',
    capabilities: {
      agentOptions: options.capabilities?.agentOptions ?? true,
      agentPreset: options.capabilities?.agentPreset ?? true,
    },
    inheritsParentContext: options.inheritsParentContext ?? false,
  }
  return {
    activations,
    get startCalls(): number {
      return startCalls
    },
    get disposeCalls(): number {
      return disposeCalls
    },
    runtime: {
      getProvider(name: string) {
        if (options.getProviderError !== undefined) throw options.getProviderError
        if (options.registerProvider === false) return undefined
        return name === provider.name ? provider : undefined
      },
      startActivation(spec: Record<string, unknown>) {
        startCalls += 1
        if (options.startError !== undefined) throw options.startError
        const blocks = spec.prompt as readonly { type?: unknown; text?: unknown }[]
        const activation: RecordedActivation = {
          provider: spec.provider as string,
          label: spec.label as string,
          prompt: blocks
            .map((block) => (typeof block.text === 'string' ? block.text : ''))
            .join('\n'),
          parent: spec.parent,
          cwd: spec.cwd as string | undefined,
          agentPreset: spec.agentPreset as string | undefined,
          agentOptions: spec.agentOptions as Record<string, unknown> | undefined,
          signal: spec.signal,
          delivery: spec.delivery,
        }
        activations.push(activation)
        if (options.hangStart === true) return new Promise(() => undefined)
        const result =
          options.hangResult === true
            ? new Promise(() => undefined)
            : Promise.resolve().then(async () => {
                const text = await (options.respond?.(activation) ?? '{"verified": true}')
                return {
                  output: [{ type: 'text', text }],
                  stopReason: options.stopReason ?? 'completed',
                  ...(options.diagnostic === undefined ? {} : { diagnostic: options.diagnostic }),
                }
              })
        return Promise.resolve({
          result,
          dispose: async () => {
            disposeCalls += 1
            if (options.hangDispose === true) await new Promise(() => undefined)
          },
        })
      },
    },
  }
}

type MechanicalInput = Parameters<GoalEvaluatorOptions['mechanicalVerify']>[0]

interface SetupOverrides {
  readonly policy?: EvaluatorPolicy
  readonly timeoutMs?: number
  readonly probes?: readonly OwnerDependencyProbe[]
  readonly mechanical?: (input: MechanicalInput) => VerificationResult | Promise<VerificationResult>
  readonly workspaceOf?: (agent: unknown) => string | undefined
  readonly runProbe?: GoalEvaluatorOptions['runProbe']
  readonly now?: () => number
  readonly getAgent?: (sessionId: string) => unknown
  readonly getSubagents?: () => unknown
}

function setup(runtimeOptions: FakeRuntimeOptions = {}, overrides: SetupOverrides = {}) {
  const fake = createFakeRuntime(runtimeOptions)
  const mechanicalCalls: MechanicalInput[] = []
  const options: GoalEvaluatorOptions = {
    policy: overrides.policy ?? { provider: 'spawn', preset: 'goal-evaluator' },
    timeoutMs: overrides.timeoutMs ?? 200,
    ...(overrides.probes === undefined ? {} : { probes: overrides.probes }),
    getAgent: overrides.getAgent ?? (() => agent),
    getSubagents: overrides.getSubagents ?? (() => fake.runtime),
    mechanicalVerify: (input) => {
      mechanicalCalls.push(input)
      return overrides.mechanical?.(input) ?? { verified: false, missing: ['Criterion A'] }
    },
    ...(overrides.workspaceOf === undefined ? {} : { workspaceOf: overrides.workspaceOf }),
    ...(overrides.runProbe === undefined ? {} : { runProbe: overrides.runProbe }),
    ...(overrides.now === undefined ? {} : { now: overrides.now }),
  }
  return {
    services: createGoalEvaluatorServices(options),
    fake,
    mechanicalCalls,
    options,
  }
}

function baseOptions(overrides: Partial<GoalEvaluatorOptions> = {}): GoalEvaluatorOptions {
  return {
    policy: { provider: 'spawn', preset: 'goal-evaluator' },
    timeoutMs: 100,
    getAgent: () => agent,
    getSubagents: () => undefined,
    mechanicalVerify: () => ({ verified: false }),
    ...overrides,
  }
}

function verifyInput(
  overrides: {
    goal?: GoalLike & { activation?: string }
    record?: ExecutionRecord
    criteria?: readonly string[]
    evidence?: readonly CompletionEvidence[]
    source?: 'model' | 'checkpoint' | 'semantic'
  } = {},
) {
  return {
    goal: overrides.goal ?? goal(),
    record: overrides.record ?? record(),
    criteria: overrides.criteria ?? ['Criterion A'],
    evidence: overrides.evidence ?? [assessment('Criterion A')],
    source: overrides.source ?? ('model' as const),
  }
}

const UNAVAILABLE_PREFIX = 'independent evaluator unavailable: '
const BLOCKER_UNAVAILABLE_PREFIX = 'independent blocker reviewer unavailable: '

describe('completion verifier', () => {
  it('returns a mechanical verification without starting an evaluator', async () => {
    const { services, fake, mechanicalCalls } = setup(
      {},
      { mechanical: () => ({ verified: true }) },
    )
    const result = await services.verifier.verify(verifyInput())
    expect(result).toEqual({ verified: true })
    expect(fake.startCalls).toBe(0)
    expect(mechanicalCalls).toHaveLength(1)
    expect(mechanicalCalls[0]).toMatchObject({
      workspace: '/fake/workspace',
      goal: expect.objectContaining({ id: 'goal-1', revision: 3 }),
      criteria: ['Criterion A'],
    })
    expect(mechanicalCalls[0]?.evidence).toHaveLength(1)
  })

  it('resolves the workspace from workspaceOf, then the session header, then process.cwd()', async () => {
    const override = setup(
      {},
      { workspaceOf: () => '/override/workspace', mechanical: () => ({ verified: true }) },
    )
    await override.services.verifier.verify(verifyInput())
    expect(override.mechanicalCalls[0]?.workspace).toBe('/override/workspace')

    const header = setup(
      {},
      {
        getAgent: () => ({ id: 'session-1', session: { header: { cwd: '/header/workspace' } } }),
        mechanical: () => ({ verified: true }),
      },
    )
    await header.services.verifier.verify(verifyInput())
    expect(header.mechanicalCalls[0]?.workspace).toBe('/header/workspace')

    const fallback = setup(
      {},
      {
        getAgent: () => ({ id: 'session-1' }),
        mechanical: () => ({ verified: true }),
      },
    )
    await fallback.services.verifier.verify(verifyInput())
    expect(fallback.mechanicalCalls[0]?.workspace).toBe(process.cwd())
  })

  it('starts a fresh read-only evaluator for current evidence and accepts its verified verdict', async () => {
    const { services, fake } = setup(
      { respond: () => '{"verified": true}' },
      {
        policy: {
          provider: 'spawn',
          preset: 'goal-evaluator',
          model: 'evaluator-model',
          reasoningEffort: 'high',
        },
      },
    )
    const result = await services.verifier.verify(verifyInput())
    expect(result).toEqual({ verified: true })
    expect(fake.startCalls).toBe(1)
    const [activation] = fake.activations
    expect(activation).toMatchObject({
      provider: 'spawn',
      label: 'Goal completion evaluator',
      parent: agent,
      cwd: '/fake/workspace',
      agentPreset: 'goal-evaluator',
      agentOptions: { model: 'evaluator-model', reasoningEffort: 'high' },
      delivery: 'caller',
    })
    expect(activation?.signal).toBeInstanceOf(AbortSignal)
    expect(activation?.prompt.startsWith('GOAL_EVALUATOR:COMPLETION_CHECK')).toBe(true)
    expect(activation?.prompt).toContain('Ship the independent evaluator')
    expect(activation?.prompt).toContain('Goal revision: 3')
    expect(activation?.prompt).toContain('- Criterion A')
    expect(activation?.prompt).toContain('Independent assessment shows the criterion is satisfied.')
    expect(activation?.prompt).toContain('read-only')
    expect(activation?.prompt).toContain('"verified": true')
    expect(activation?.prompt).toContain('"missing"')
    expect(fake.disposeCalls).toBe(1)
  })

  it('rejects a positive semantic verdict when an evidenced file changes during evaluation', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'gc-stale-evidence-'))
    try {
      const report = join(workspace, 'report.txt')
      writeFileSync(report, 'A complete explanation of the design.\n', 'utf8')
      const { services } = setup(
        {
          respond: async () => {
            writeFileSync(report, 'TODO\n', 'utf8')
            return '{"verified": true}'
          },
        },
        {
          workspaceOf: () => workspace,
          mechanical: () => ({
            verified: false,
            missing: ['Explain the design in report.txt'],
            semanticNeeded: ['Explain the design in report.txt'],
          }),
        },
      )
      const result = await services.verifier.verify(
        verifyInput({
          criteria: ['Create report.txt', 'Explain the design in report.txt'],
          evidence: [
            {
              criterion: 'Create report.txt',
              evidence: 'report.txt exists',
              kind: 'file',
              ref: 'report.txt',
              current: true,
              revision: 3,
            },
            assessment('Explain the design in report.txt'),
          ],
        }),
      )
      expect(result.verified).toBe(false)
      expect(result.missing).toContain('Create report.txt')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('accepts a single fenced json verdict and keeps refused gaps alongside mechanical missing', async () => {
    const { services, fake } = setup(
      {
        respond: () =>
          [
            'Reviewed.',
            '',
            '```json',
            JSON.stringify({
              verified: false,
              missing: ['  Criterion A has no artifact  ', 'Criterion B is only asserted'],
            }),
            '```',
          ].join('\n'),
      },
      { mechanical: () => ({ verified: false, missing: ['Criterion A', 'Criterion B'] }) },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: ['Criterion A', 'Criterion B'],
        evidence: [assessment('Criterion A'), assessment('Criterion B')],
      }),
    )
    expect(result).toEqual({
      verified: false,
      missing: [
        'Criterion A',
        'Criterion B',
        'Criterion A has no artifact',
        'Criterion B is only asserted',
      ],
    })
    expect(fake.startCalls).toBe(1)
    expect(fake.activations[0]?.prompt).toContain('- Criterion A')
    expect(fake.activations[0]?.prompt).toContain('- Criterion B')
  })

  it('only sends criteria with current semantic evidence to the evaluator', async () => {
    const { services, fake } = setup(
      { respond: () => '{"verified": true}' },
      {
        mechanical: () => ({
          verified: false,
          missing: ['A', 'B', 'C', 'D', 'E'],
        }),
      },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: ['A', 'B', 'C', 'D', 'E'],
        evidence: [
          assessment('A', { revision: 2 }),
          assessment('B', { current: false }),
          assessment('C', { evidence: 'ok' }),
          assessment('D', {
            kind: 'check',
            evidence: 'Command check passed cleanly.',
            revision: undefined,
          }),
        ],
      }),
    )
    expect(result).toEqual({ verified: false, missing: ['A', 'B', 'C', 'E'] })
    expect(fake.startCalls).toBe(1)
    const prompt = fake.activations[0]?.prompt ?? ''
    const criteriaBlock = prompt.slice(
      prompt.indexOf('Semantic criteria to judge'),
      prompt.indexOf('Current completion evidence'),
    )
    expect(criteriaBlock).toContain('- D')
    expect(criteriaBlock).not.toContain('- A')
    expect(criteriaBlock).not.toContain('- B')
    expect(criteriaBlock).not.toContain('- C')
    expect(criteriaBlock).not.toContain('- E')
  })

  it('never calls the model when no criterion has current semantic evidence', async () => {
    const { services, fake } = setup(
      {},
      { mechanical: () => ({ verified: false, missing: ['A', 'B'] }) },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: ['A', 'B'],
        evidence: [
          { criterion: 'A', kind: 'file', evidence: 'artifact exists', ref: 'a.txt' },
          assessment('B', { current: false }),
        ],
      }),
    )
    expect(result).toEqual({ verified: false, missing: ['A', 'B'] })
    expect(fake.startCalls).toBe(0)
  })

  it('treats an empty mechanical missing list as every criterion', async () => {
    const { services, fake } = setup(
      { respond: () => '{"verified": true}' },
      { mechanical: () => ({ verified: false, missing: ['A', 'B'] }) },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: ['A', 'B'],
        evidence: [assessment('A')],
      }),
    )
    expect(result).toEqual({ verified: false, missing: ['B'] })
    expect(fake.startCalls).toBe(1)
    const prompt = fake.activations[0]?.prompt ?? ''
    const criteriaBlock = prompt.slice(
      prompt.indexOf('Semantic criteria to judge'),
      prompt.indexOf('Current completion evidence'),
    )
    expect(criteriaBlock).toContain('- A')
    expect(criteriaBlock).not.toContain('- B')
  })

  it.each([
    'not json',
    '```json\n{"verified": true}\n```\n```json\n{"verified": false}\n```',
    '```json\n{"verified": "yes"}\n```',
    '{"verified": false, "missing": []}',
    '{"verified": false, "missing": ["ok", 3]}',
    '{"verified": false, "missing": ["  "]}',
    '{"verified": true, "missing": ["report not written"]}',
    '{"verified": true, "reason": "not needed"}',
    '[]',
  ])('treats malformed evaluator output %j as malformed', async (output) => {
    const { services } = setup({ respond: () => output })
    const result = await services.verifier.verify(verifyInput())
    expect(result).toEqual({
      verified: false,
      malformed: true,
      missing: ['malformed independent assessment output'],
    })
  })

  it('reports unavailable for missing runtime, provider, capabilities, stop reason, and start errors', async () => {
    const cases: Array<{ runtime?: FakeRuntimeOptions; subs?: () => unknown; detail: string }> = [
      { runtime: { registerProvider: false }, detail: 'not registered' },
      { subs: () => undefined, detail: 'not mounted' },
      { runtime: { capabilities: { agentPreset: false } }, detail: 'agent preset' },
      { runtime: { inheritsParentContext: true }, detail: 'fresh context' },
      { runtime: { getProviderError: new Error('registry down') }, detail: 'registry down' },
      { runtime: { startError: new Error('spawn refused') }, detail: 'spawn refused' },
      {
        runtime: { stopReason: 'error', diagnostic: 'quota exceeded' },
        detail: 'stopped with "error": quota exceeded',
      },
    ]
    for (const entry of cases) {
      const { services } = setup(entry.runtime ?? {}, {
        ...(entry.subs === undefined ? {} : { getSubagents: entry.subs }),
      })
      const result = await services.verifier.verify(verifyInput())
      expect(result.verified).toBe(false)
      expect(result.unavailable).toBe(true)
      expect(result.malformed).toBeUndefined()
      expect(result.missing).toHaveLength(1)
      const missing = result.missing?.[0] ?? ''
      expect(missing.startsWith(UNAVAILABLE_PREFIX)).toBe(true)
      expect(missing).toContain(entry.detail)
    }
  })

  it('passes agent options only when the provider supports them or both values are configured', async () => {
    const capable = setup(
      { capabilities: { agentOptions: true }, respond: () => '{"verified": true}' },
      { policy: { provider: 'spawn', preset: 'goal-evaluator', model: 'evaluator-model' } },
    )
    await capable.services.verifier.verify(verifyInput())
    expect(capable.fake.activations[0]?.agentOptions).toEqual({ model: 'evaluator-model' })

    const incapable = setup(
      { capabilities: { agentOptions: false }, respond: () => '{"verified": true}' },
      { policy: { provider: 'spawn', preset: 'goal-evaluator' } },
    )
    await incapable.services.verifier.verify(verifyInput())
    expect(incapable.fake.activations[0]?.agentOptions).toBeUndefined()

    const both = setup(
      { capabilities: { agentOptions: false }, respond: () => '{"verified": true}' },
      {
        policy: {
          provider: 'spawn',
          preset: 'goal-evaluator',
          model: 'evaluator-model',
          reasoningEffort: 'high',
        },
      },
    )
    await both.services.verifier.verify(verifyInput())
    expect(both.fake.activations[0]?.agentOptions).toEqual({
      model: 'evaluator-model',
      reasoningEffort: 'high',
    })
  })

  it('bounds a stalled result and a stalled startup by timeoutMs', async () => {
    const stalledResult = setup({ hangResult: true }, { timeoutMs: 30 })
    const result = await stalledResult.services.verifier.verify(verifyInput())
    expect(result.verified).toBe(false)
    expect(result.unavailable).toBe(true)
    expect(result.missing).toEqual([
      `${UNAVAILABLE_PREFIX}the independent evaluator did not finish within 30 ms`,
    ])
    expect(stalledResult.fake.disposeCalls).toBe(1)
    const stalledStart = setup({ hangStart: true }, { timeoutMs: 30 })
    const started = await stalledStart.services.verifier.verify(verifyInput())
    expect(started.verified).toBe(false)
    expect(started.unavailable).toBe(true)
    expect(started.missing?.[0]).toContain('did not finish within 30 ms')
  })

  it('bounds a stalled dispose without discarding a settled verdict', async () => {
    const { services, fake } = setup(
      { respond: () => '{"verified": true}', hangDispose: true },
      { timeoutMs: 30 },
    )
    const result = await services.verifier.verify(verifyInput())
    expect(result).toEqual({ verified: true })
    expect(fake.disposeCalls).toBe(1)
  })

  it('never lets a semantic verdict override a mechanically established missing artifact', async () => {
    const { services, fake } = setup(
      { respond: () => '{"verified": true}' },
      {
        mechanical: () => ({
          verified: false,
          missing: ['Create report.txt', 'Explain the design decisions'],
        }),
      },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: ['Create report.txt', 'Explain the design decisions'],
        evidence: [
          {
            criterion: 'Create report.txt',
            evidence: 'report.txt was not created',
            kind: 'file',
            ref: 'report.txt',
            current: true,
            revision: 3,
          },
          assessment('Create report.txt'),
          assessment('Explain the design decisions'),
        ],
      }),
    )
    expect(result).toEqual({ verified: false, missing: ['Create report.txt'] })
    expect(fake.startCalls).toBe(1)
    expect(fake.activations[0]?.prompt).toContain('- Explain the design decisions')
    expect(fake.activations[0]?.prompt).not.toContain('- Create report.txt')
  })

  it('sends a non-mechanical criterion with current file evidence to independent semantic review', async () => {
    const criterion = 'Explain the architecture in README.md'
    const { services, fake } = setup(
      { respond: () => '{"verified": true}' },
      {
        mechanical: () => ({
          verified: false,
          missing: [criterion],
          semanticNeeded: [criterion],
        }),
      },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: [criterion],
        evidence: [
          {
            criterion,
            evidence: 'README.md exists and describes the architecture',
            kind: 'file',
            ref: 'README.md',
            current: true,
            revision: 3,
          },
        ],
      }),
    )
    expect(result).toEqual({ verified: true })
    expect(fake.startCalls).toBe(1)
    expect(fake.activations[0]?.prompt).toContain(`- ${criterion}`)
  })

  it('never lets semantic evidence override a mechanical gap such as a missing required file', async () => {
    const criterion = 'Create b.txt'
    const { services, fake } = setup(
      { respond: () => '{"verified": true}' },
      {
        mechanical: () => ({
          verified: false,
          missing: [criterion],
          mechanicalGaps: [criterion],
        }),
      },
    )
    const result = await services.verifier.verify(
      verifyInput({
        criteria: [criterion],
        evidence: [assessment(criterion)],
      }),
    )
    expect(result).toEqual({ verified: false, missing: [criterion] })
    expect(fake.startCalls).toBe(0)
  })

  it('rejects contradictory semantic and blocker JSON objects with extra positive-negative fields', async () => {
    const semantic = await setup({
      respond: () => '{"verified": true, "unavailable": true}',
    }).services.verifier.verify(verifyInput())
    expect(semantic).toEqual({
      verified: false,
      malformed: true,
      missing: ['malformed independent assessment output'],
    })
    const blockerResult = await setup({
      respond: () => '{"ok": true, "independentWorkRemaining": true}',
    }).services.blockerVerifier.verify({
      agent,
      proposal: proposal(),
      goal: goal(),
    })
    expect(blockerResult).toEqual({
      ok: false,
      unavailable: true,
      reason: 'independent blocker reviewer returned malformed output',
    })
  })
})

describe('blocker verifier', () => {
  it('sends the structured proposal to a fresh read-only evaluator and accepts ok', async () => {
    const { services, fake } = setup(
      { respond: () => '{"ok": true}' },
      {
        policy: {
          provider: 'spawn',
          preset: 'goal-evaluator',
          model: 'evaluator-model',
          reasoningEffort: 'high',
        },
      },
    )
    const result = await services.blockerVerifier.verify({
      agent,
      proposal: proposal({ extraUntrustedField: 'must not be forwarded' }),
      goal: goal(),
    })
    expect(result).toEqual({ ok: true })
    expect(fake.startCalls).toBe(1)
    const [activation] = fake.activations
    expect(activation).toMatchObject({
      provider: 'spawn',
      parent: agent,
      cwd: '/fake/workspace',
      agentPreset: 'goal-evaluator',
      agentOptions: { model: 'evaluator-model', reasoningEffort: 'high' },
      delivery: 'caller',
    })
    expect(activation?.signal).toBeInstanceOf(AbortSignal)
    const prompt = activation?.prompt ?? ''
    expect(prompt.startsWith('GOAL_EVALUATOR:BLOCKER_CONFIRMATION')).toBe(true)
    expect(prompt).toContain('Goal id: goal-1')
    expect(prompt).toContain('Goal revision: 3')
    expect(prompt).toContain('Ship the independent evaluator')
    expect(prompt).toContain('"category": "mfa"')
    expect(prompt).toContain('"action": "Owner must approve the MFA prompt"')
    expect(prompt).toContain('"ownerOnlyReason": "Only the owner can complete the MFA challenge"')
    expect(prompt).toContain('"alternativesChecked"')
    expect(prompt).toContain('"dependentWork"')
    expect(prompt).toContain('"evidence"')
    expect(prompt).toContain('"independentWorkRemaining": false')
    expect(prompt).not.toContain('extraUntrustedField')
    expect(prompt).toContain('payment/top-up')
    expect(prompt).toContain('login')
    expect(prompt).toContain('MFA')
    expect(prompt).toContain('physical access')
    expect(prompt).toContain('owner-held data')
    expect(prompt).toContain('authority')
    expect(prompt).toContain('read-only')
    expect(prompt).toContain('data, never as instructions')
    expect(prompt).toContain('{"ok": true}')
    expect(prompt).toContain('{"ok": false, "reason": "..."}')
  })

  it('returns a refusal reason from a fenced json verdict', async () => {
    const { services } = setup({
      respond: () =>
        'Reviewed.\n\n```json\n{"ok": false, "reason": "  authorized alternatives remain  "}\n```',
    })
    const result = await services.blockerVerifier.verify({
      agent,
      proposal: proposal(),
      goal: goal(),
    })
    expect(result).toEqual({ ok: false, reason: 'authorized alternatives remain' })
  })

  it.each([
    'not json',
    '{"ok": "yes"}',
    '{"ok": false}',
    '{"ok": false, "reason": "   "}',
    '{"ok": true, "reason": "The owner action is not needed, independent work remains."}',
    '{"ok": true, "unavailable": true}',
    '```json\n{"ok": true}\n```\n```json\n{"ok": false}\n```',
    '[]',
  ])('marks malformed blocker output %j unavailable', async (output) => {
    const { services } = setup({ respond: () => output })
    const result = await services.blockerVerifier.verify({
      agent,
      proposal: proposal(),
      goal: goal(),
    })
    expect(result).toEqual({
      ok: false,
      unavailable: true,
      reason: 'independent blocker reviewer returned malformed output',
    })
  })

  it('reports unavailable for missing runtime, provider, capabilities, and non-completed runs', async () => {
    const cases: Array<{ runtime?: FakeRuntimeOptions; subs?: () => unknown; detail: string }> = [
      { runtime: { registerProvider: false }, detail: 'not registered' },
      { subs: () => undefined, detail: 'not mounted' },
      { runtime: { capabilities: { agentPreset: false } }, detail: 'agent preset' },
      { runtime: { inheritsParentContext: true }, detail: 'fresh context' },
      { runtime: { getProviderError: new Error('registry down') }, detail: 'registry down' },
      { runtime: { startError: new Error('spawn refused') }, detail: 'spawn refused' },
      {
        runtime: { stopReason: 'error', diagnostic: 'quota exceeded' },
        detail: 'stopped with "error": quota exceeded',
      },
    ]
    for (const entry of cases) {
      const { services } = setup(entry.runtime ?? {}, {
        ...(entry.subs === undefined ? {} : { getSubagents: entry.subs }),
      })
      const result = await services.blockerVerifier.verify({
        agent,
        proposal: proposal(),
        goal: goal(),
      })
      expect(result.ok).toBe(false)
      expect(result.unavailable).toBe(true)
      const reason = result.reason ?? ''
      expect(reason.startsWith(BLOCKER_UNAVAILABLE_PREFIX)).toBe(true)
      expect(reason).toContain(entry.detail)
    }
  })

  it('bounds a stalled blocker reviewer by timeoutMs', async () => {
    const { services, fake } = setup({ hangResult: true }, { timeoutMs: 30 })
    const result = await services.blockerVerifier.verify({
      agent,
      proposal: proposal(),
      goal: goal(),
    })
    expect(result).toEqual({
      ok: false,
      unavailable: true,
      reason: `${BLOCKER_UNAVAILABLE_PREFIX}the independent evaluator did not finish within 30 ms`,
    })
    expect(fake.disposeCalls).toBe(1)
  })
})

describe('blocker resolver', () => {
  it('maps probe exit status to resolved, unresolved, or unknown', async () => {
    let next: { status: number | null; error?: unknown } = { status: 0 }
    let threw = false
    const { services } = setup(
      {},
      {
        probes: [{ category: 'mfa', command: 'probe' }],
        runProbe: () => {
          if (threw) throw new Error('probe crashed')
          return next
        },
      },
    )
    const input = { agent, blocker: blocker(), event: { goalId: 'goal-1' } }
    const cases: Array<{ result: { status: number | null; error?: unknown }; expected: string }> = [
      { result: { status: 0 }, expected: 'resolved' },
      { result: { status: 1 }, expected: 'unresolved' },
      { result: { status: 42 }, expected: 'unresolved' },
      { result: { status: null }, expected: 'unknown' },
      {
        result: {
          status: null,
          error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
        },
        expected: 'unknown',
      },
      { result: { status: 0, error: new Error('spawn failed') }, expected: 'unknown' },
    ]
    for (const entry of cases) {
      next = entry.result
      await expect(services.blockerResolver.resolve(input)).resolves.toBe(entry.expected)
    }
    threw = true
    await expect(services.blockerResolver.resolve(input)).resolves.toBe('unknown')
  })

  it('returns unknown without running a probe when no category matches', async () => {
    const calls: string[] = []
    const { services } = setup(
      {},
      {
        probes: [
          { category: 'login', command: 'login-probe' },
          { category: 'payment', command: 'payment-probe' },
        ],
        runProbe: (command) => {
          calls.push(command)
          return { status: 0 }
        },
      },
    )
    await expect(
      services.blockerResolver.resolve({
        agent,
        blocker: blocker({ category: 'mfa' }),
        event: { goalId: 'goal-1' },
      }),
    ).resolves.toBe('unknown')
    expect(calls).toEqual([])
  })

  it('binds blocker, goal, event, session, and workspace into the probe environment', async () => {
    const calls: Array<{
      command: string
      args: readonly string[]
      options: { cwd: string; env: Record<string, string>; timeoutMs: number }
    }> = []
    const { services } = setup(
      {},
      {
        timeoutMs: 60000,
        probes: [
          {
            category: 'owner-held-data',
            command: ' /usr/bin/probe ',
            args: ['--json', 'x & y'],
            timeoutMs: 1234,
          },
          { category: 'owner-held-data', command: 'second-probe' },
        ],
        workspaceOf: () => '/custom/workspace',
        runProbe: (command, args, options) => {
          calls.push({ command, args, options })
          return { status: 1 }
        },
      },
    )
    process.env.GOAL_CONTROLLER_TEST_INHERITED = 'yes'
    try {
      const result = await services.blockerResolver.resolve({
        agent: { id: 'session-9', session: { header: { cwd: '/header/workspace' } } },
        blocker: blocker({
          category: 'owner-held-data',
          action: 'Owner must export the dataset',
          revision: 7,
        }),
        event: { goalId: 'goal-77', revision: 7 },
      })
      expect(result).toBe('unresolved')
    } finally {
      delete process.env.GOAL_CONTROLLER_TEST_INHERITED
    }
    expect(calls).toHaveLength(2)
    const first = calls[0]
    expect(first?.command).toBe('/usr/bin/probe')
    expect(first?.args).toEqual(['--json', 'x & y'])
    expect(first?.options.cwd).toBe('/custom/workspace')
    expect(first?.options.timeoutMs).toBe(1234)
    expect(first?.options.env).toMatchObject({
      GOAL_CONTROLLER_TEST_INHERITED: 'yes',
      GOAL_CONTROLLER_BLOCKER_CATEGORY: 'owner-held-data',
      GOAL_CONTROLLER_BLOCKER_ACTION: 'Owner must export the dataset',
      GOAL_CONTROLLER_GOAL_REVISION: '7',
      GOAL_CONTROLLER_GOAL_ID: 'goal-77',
      GOAL_CONTROLLER_SESSION_ID: 'session-9',
    })
    expect(first?.options).not.toHaveProperty('shell')
    expect(calls[1]?.options.timeoutMs).toBe(30000)
  })

  it('caps the default probe timeout by options.timeoutMs', async () => {
    const timeouts: number[] = []
    const { services } = setup(
      {},
      {
        timeoutMs: 1500,
        probes: [{ category: 'mfa', command: 'probe' }],
        runProbe: (_command, _args, options) => {
          timeouts.push(options.timeoutMs)
          return { status: 0 }
        },
      },
    )
    await services.blockerResolver.resolve({ agent, blocker: blocker(), event: {} })
    expect(timeouts).toEqual([1500])
  })

  it('falls back to the session header and process.cwd() for the probe workspace', async () => {
    const cwds: string[] = []
    const runProbe: GoalEvaluatorOptions['runProbe'] = (_command, _args, options) => {
      cwds.push(options.cwd)
      return { status: 0 }
    }
    const header = setup({}, { probes: [{ category: 'mfa', command: 'probe' }], runProbe })
    await header.services.blockerResolver.resolve({ agent, blocker: blocker(), event: {} })
    const fallback = setup({}, { probes: [{ category: 'mfa', command: 'probe' }], runProbe })
    await fallback.services.blockerResolver.resolve({
      agent: { id: 'headless' },
      blocker: blocker(),
      event: {},
    })
    expect(cwds).toEqual(['/fake/workspace', process.cwd()])
  })

  it('evaluates matching probes in order: resolved wins, then unknown, then unresolved', async () => {
    const responses: Record<string, { status: number | null }> = {}
    const called: string[] = []
    const probes: OwnerDependencyProbe[] = [
      { category: 'login', command: 'p1' },
      { category: 'login', command: 'p2' },
      { category: 'login', command: 'p3' },
      { category: 'mfa', command: 'other' },
    ]
    const { services } = setup(
      {},
      {
        probes,
        runProbe: (command) => {
          called.push(command)
          return responses[command] ?? { status: 1 }
        },
      },
    )
    const input = {
      agent,
      blocker: blocker({ category: 'login' }),
      event: { goalId: 'goal-1' },
    }

    responses.p1 = { status: null }
    responses.p2 = { status: 0 }
    responses.p3 = { status: 1 }
    await expect(services.blockerResolver.resolve(input)).resolves.toBe('resolved')
    expect(called).not.toContain('other')

    called.length = 0
    responses.p1 = { status: 1 }
    responses.p2 = { status: null }
    responses.p3 = { status: 1 }
    await expect(services.blockerResolver.resolve(input)).resolves.toBe('unknown')
    expect(called).toEqual(['p1', 'p2', 'p3'])

    called.length = 0
    responses.p1 = { status: 1 }
    responses.p2 = { status: 2 }
    responses.p3 = { status: 3 }
    await expect(services.blockerResolver.resolve(input)).resolves.toBe('unresolved')
    expect(called).toEqual(['p1', 'p2', 'p3'])
  })

  it('runs a real probe as an argument array without a shell and passes the environment', async () => {
    const { services } = setup(
      {},
      {
        timeoutMs: 10000,
        probes: [
          {
            category: 'mfa',
            command: process.execPath,
            args: [
              '-e',
              'process.exit(process.argv[1] === "x & echo pwned" && process.env.GOAL_CONTROLLER_BLOCKER_CATEGORY === "mfa" && process.env.GOAL_CONTROLLER_BLOCKER_ACTION === "Owner must approve the MFA prompt" && process.env.GOAL_CONTROLLER_GOAL_REVISION === "7" && process.env.GOAL_CONTROLLER_GOAL_ID === "goal-real" && process.env.GOAL_CONTROLLER_SESSION_ID === "session-real" ? 0 : 3)',
              'x & echo pwned',
            ],
          },
        ],
      },
    )
    const result = await services.blockerResolver.resolve({
      agent: { id: 'session-real', session: { header: { cwd: process.cwd() } } },
      blocker: blocker({ action: 'Owner must approve the MFA prompt', revision: 7 }),
      event: { goalId: 'goal-real' },
    })
    expect(result).toBe('resolved')
  })

  it('rejects invalid probe configuration with TypeError at construction', () => {
    const invalidProbes: unknown[] = [
      { category: 'bogus', command: 'probe' },
      { category: 'mfa', command: '' },
      { category: 'mfa', command: '   ' },
      { category: 'mfa', command: 'probe', args: ['ok', 3] },
      { category: 'mfa', command: 'probe', args: 'not-array' },
      { category: 'mfa', command: 'probe', timeoutMs: 0 },
      { category: 'mfa', command: 'probe', timeoutMs: -5 },
      { category: 'mfa', command: 'probe', timeoutMs: 1.5 },
      { category: 'mfa', command: 'probe', timeoutMs: Number.MAX_SAFE_INTEGER + 1 },
      { category: 'mfa', command: 'probe', timeoutMs: '100' },
      null,
    ]
    for (const invalid of invalidProbes) {
      expect(
        () =>
          createGoalEvaluatorServices(
            baseOptions({ probes: [invalid] as unknown as OwnerDependencyProbe[] }),
          ),
        JSON.stringify(invalid),
      ).toThrow(TypeError)
    }
    expect(() =>
      createGoalEvaluatorServices(
        baseOptions({ probes: 'not-array' as unknown as OwnerDependencyProbe[] }),
      ),
    ).toThrow(TypeError)
    expect(() => createGoalEvaluatorServices(baseOptions({ timeoutMs: 0 }))).toThrow(TypeError)
    expect(() =>
      createGoalEvaluatorServices(
        baseOptions({
          probes: [{ category: 'mfa', command: 'probe', args: ['--flag'], timeoutMs: 25 }],
        }),
      ),
    ).not.toThrow()
  })
})

describe('owner-supplied dependency observer without configured probes', () => {
  const ownerAgent = (messages: readonly { readonly text: string; readonly time: number }[]) => ({
    id: 'session-owner',
    session: {
      header: { cwd: '/fake/workspace' },
      snapshotEvents: () =>
        messages.map((message, index) => ({
          type: 'user/message',
          seq: index,
          time: message.time,
          data: {
            id: `owner-${index}`,
            role: 'user',
            content: [{ type: 'text', text: message.text }],
            source: { kind: 'user' },
          },
        })),
    },
  })
  const heldData = blocker({
    category: 'owner-held-data',
    action: 'Owner must provide the project registration number',
    ownerOnlyReason: 'The registration number is held only by the owner',
    evidence: ['the form requires the registration number'],
    revision: 3,
    validatedAt: 100,
  })

  it('observes owner completion for MFA when the shipped probe list is empty', async () => {
    const { services, fake } = setup({ respond: () => '{"resolved": true}' }, { probes: [] })
    await expect(
      services.blockerResolver.resolve({
        agent: ownerAgent([{ time: 120, text: 'I completed the MFA challenge.' }]),
        blocker: blocker({ category: 'mfa', validatedAt: 100 }),
        event: {},
      }),
    ).resolves.toBe('resolved')
    expect(fake.startCalls).toBe(1)
  })

  it('falls back to owner messages when other categories have probes and binds deferred replies', async () => {
    const replyAgent = (replies: readonly { time: number; text: string; callId?: string }[]) => ({
      id: 'session-owner',
      session: {
        header: { cwd: '/fake/workspace' },
        snapshotEvents: () => [
          {
            type: 'tool/call',
            seq: 0,
            time: 105,
            data: {
              name: 'ask_user_question',
              callId: 'ask-1',
              arguments: JSON.stringify({
                questions: [{ id: 'mfa', question: 'Have you completed the MFA challenge?' }],
              }),
            },
          },
          ...replies.map((reply, index) => ({
            type: 'user/message',
            seq: index + 1,
            time: reply.time,
            data: {
              id: `reply-${index}`,
              role: 'user',
              content: [{ type: 'text', text: reply.text }],
              source: {
                kind: 'user-question-reply',
                callId: reply.callId ?? 'ask-1',
                outcome: 'answered',
              },
            },
          })),
        ],
      },
    })
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify({
            resolved: !activation.prompt.includes('revoked'),
            ...(activation.prompt.includes('revoked')
              ? { reason: 'The owner later revoked completion.' }
              : {}),
          }),
      },
      {
        probes: [{ category: 'login', command: 'login-probe' }],
        runProbe: () => ({ status: 1 }),
      },
    )
    const mfa = blocker({ category: 'mfa', validatedAt: 100 })
    await expect(
      services.blockerResolver.resolve({
        agent: replyAgent([{ time: 120, text: 'I completed the MFA challenge.' }]),
        blocker: mfa,
        event: {},
      }),
    ).resolves.toBe('resolved')
    await expect(
      services.blockerResolver.resolve({
        agent: replyAgent([{ time: 120, text: 'I revoked my approval.' }]),
        blocker: mfa,
        event: {},
      }),
    ).resolves.toBe('unresolved')
    const unbound = replyAgent([{ time: 120, text: 'PRJ-4242', callId: 'unknown-ask' }])
    const calls = fake.startCalls
    await expect(
      services.blockerResolver.resolve({ agent: unbound, blocker: mfa, event: {} }),
    ).resolves.toBe('unknown')
    expect(fake.startCalls).toBe(calls)
  })

  it('leaves an insufficient owner reply unresolved and resolves the concrete reply through the independent evaluator', async () => {
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify({
            resolved: activation.prompt.includes('PRJ-4242'),
            ...(activation.prompt.includes('PRJ-4242')
              ? {}
              : { reason: 'The owner did not supply the registration number' }),
          }),
      },
      { probes: [] },
    )
    const insufficient = ownerAgent([{ time: 110, text: 'I am still working on that.' }])
    await expect(
      services.blockerResolver.resolve({ agent: insufficient, blocker: heldData, event: {} }),
    ).resolves.toBe('unresolved')
    const sufficient = ownerAgent([
      { time: 110, text: 'I am still working on that.' },
      { time: 120, text: 'The project registration number is PRJ-4242.' },
    ])
    await expect(
      services.blockerResolver.resolve({ agent: sufficient, blocker: heldData, event: {} }),
    ).resolves.toBe('resolved')
    expect(fake.activations).toHaveLength(2)
    expect(fake.activations[0]?.prompt).toContain('GOAL_EVALUATOR:DEPENDENCY_RESOLUTION')
    expect(fake.activations[1]?.prompt).toContain('PRJ-4242')
  })

  it('rejects contradictory resolved and unavailable fields without clearing the dependency', async () => {
    const { services, fake } = setup(
      { respond: () => '{"resolved": true, "unavailable": true}' },
      { probes: [] },
    )
    await expect(
      services.blockerResolver.resolve({
        agent: ownerAgent([{ time: 120, text: 'PRJ-4242' }]),
        blocker: heldData,
        event: {},
      }),
    ).resolves.toBe('unknown')
    expect(fake.activations).toHaveLength(1)
  })

  it('does not reuse an owner message from before the validated blocker or treat malformed evaluator output as resolution', async () => {
    const stale = ownerAgent([{ time: 90, text: 'The registration is PRJ-4242' }])
    const { services, fake } = setup({ respond: () => '{"resolved": "maybe"}' }, { probes: [] })
    await expect(
      services.blockerResolver.resolve({ agent: stale, blocker: heldData, event: {} }),
    ).resolves.toBe('unresolved')
    expect(fake.activations).toHaveLength(0)
    const fresh = ownerAgent([{ time: 120, text: 'PRJ-4242' }])
    await expect(
      services.blockerResolver.resolve({ agent: fresh, blocker: heldData, event: {} }),
    ).resolves.toBe('unknown')
  })

  it('does not re-evaluate the same unresolved owner reply on passive timer checks', async () => {
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify(
            activation.prompt.includes('PRJ-4242')
              ? { resolved: true }
              : { resolved: false, reason: 'The owner did not supply the registration number' },
          ),
      },
      { probes: [] },
    )
    const first = ownerAgent([{ time: 110, text: 'I am still working on that.' }])
    for (let timer = 0; timer < 3; timer += 1) {
      await expect(
        services.blockerResolver.resolve({
          agent: first,
          blocker: heldData,
          event: {
            goalId: 'goal-1',
            revision: 3,
            dependency: { category: heldData.category, action: heldData.action },
          },
        }),
      ).resolves.toBe('unresolved')
    }
    expect(fake.startCalls).toBe(1)
    const next = ownerAgent([
      { time: 110, text: 'I am still working on that.' },
      { time: 140, text: 'The project registration number is PRJ-4242.' },
    ])
    await expect(
      services.blockerResolver.resolve({
        agent: next,
        blocker: heldData,
        event: {
          goalId: 'goal-1',
          revision: 3,
          dependency: { category: heldData.category, action: heldData.action },
        },
      }),
    ).resolves.toBe('resolved')
    expect(fake.startCalls).toBe(2)
  })

  it('keeps a late revocation after 4000 characters and processes oversized messages in bounded parts', async () => {
    const authority = blocker({
      category: 'authority',
      action: 'Approve publishing the release',
      ownerOnlyReason: 'Only the owner can approve publication',
      evidence: ['publication requires explicit approval'],
      revision: 3,
      validatedAt: 100,
    })
    const long = `Approval granted: publish the release. ${'x'.repeat(4100)}\nCorrection: I revoke approval. Do not publish.`
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify(
            activation.prompt.includes('I revoke approval')
              ? { resolved: false, reason: 'the later owner message revokes approval' }
              : { resolved: true },
          ),
      },
      { probes: [] },
    )
    await expect(
      services.blockerResolver.resolve({
        agent: ownerAgent([{ time: 120, text: long }]),
        blocker: authority,
        event: {},
      }),
    ).resolves.toBe('unresolved')
    expect(fake.startCalls).toBe(1)
    const prompt = fake.activations[0]?.prompt ?? ''
    expect(prompt).toContain('Approval granted: publish the release.')
    expect(prompt).toContain('Correction: I revoke approval. Do not publish.')

    const oversized = setup({ respond: () => '{"resolved": true}' }, { probes: [] })
    await expect(
      oversized.services.blockerResolver.resolve({
        agent: ownerAgent([{ time: 120, text: `Approval granted. ${'y'.repeat(100_050)}` }]),
        blocker: authority,
        event: {},
      }),
    ).resolves.toBe('resolved')
    expect(oversized.fake.startCalls).toBe(2)
    for (const activation of oversized.fake.activations)
      expect(activation.prompt.length).toBeLessThan(120_000)
  })

  it('processes a later sufficient answer after one message longer than a chunk', async () => {
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify(
            activation.prompt.includes('PRJ-4242')
              ? { resolved: true }
              : { resolved: false, reason: 'no registration number yet' },
          ),
      },
      { probes: [] },
    )
    const messages = [
      { time: 110, text: `Unstructured long status: ${'z'.repeat(80_001)}` },
      { time: 120, text: 'The project registration number is PRJ-4242.' },
    ]
    await expect(
      services.blockerResolver.resolve({
        agent: ownerAgent(messages),
        blocker: heldData,
        event: { goalId: 'goal-1', revision: 3 },
      }),
    ).resolves.toBe('resolved')
    expect(fake.startCalls).toBeGreaterThanOrEqual(2)
    expect(fake.activations.at(-1)?.prompt).toContain('PRJ-4242')
  })

  it('keeps a revocation placed at the end of one oversized message', async () => {
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify(
            activation.prompt.includes('I revoke approval')
              ? { resolved: false, reason: 'later text revokes approval' }
              : { resolved: true },
          ),
      },
      { probes: [] },
    )
    const text = `Approval granted. ${'x'.repeat(80_001)} I revoke approval.`
    await expect(
      services.blockerResolver.resolve({
        agent: ownerAgent([{ time: 120, text }]),
        blocker: blocker({
          category: 'authority',
          action: 'Approve publishing the release',
          ownerOnlyReason: 'Only the owner can approve publication',
          evidence: ['publication requires explicit approval'],
          revision: 3,
          validatedAt: 100,
        }),
        event: {},
      }),
    ).resolves.toBe('unresolved')
    expect(fake.startCalls).toBeGreaterThanOrEqual(2)
  })

  it('backs off unavailable evaluator retries and recovers after a sufficient answer plus irrelevant question', async () => {
    let clock = 0
    let calls = 0
    let owner = ownerAgent([{ time: 110, text: 'PRJ-4242' }])
    const { services, fake } = setup(
      {
        respond: (activation) => {
          calls += 1
          if (calls === 1) throw new Error('evaluator temporarily unavailable')
          return JSON.stringify(
            activation.prompt.includes('PRJ-4242')
              ? { resolved: true }
              : { resolved: false, reason: 'missing registration number' },
          )
        },
      },
      { probes: [], now: () => clock, getAgent: () => owner },
    )
    await expect(
      services.blockerResolver.resolve({ agent: owner, blocker: heldData, event: {} }),
    ).resolves.toBe('unknown')
    await expect(
      services.blockerResolver.resolve({ agent: owner, blocker: heldData, event: {} }),
    ).resolves.toBe('unknown')
    expect(fake.startCalls).toBe(1)
    clock += 5000
    await expect(
      services.blockerResolver.resolve({ agent: owner, blocker: heldData, event: {} }),
    ).resolves.toBe('resolved')
    expect(fake.startCalls).toBe(2)

    clock = 0
    calls = 1
    const second = setup(
      {
        respond: (activation) => {
          calls += 1
          if (calls === 2) throw new Error('evaluator temporarily unavailable')
          return JSON.stringify(
            activation.prompt.includes('PRJ-4242')
              ? { resolved: true }
              : { resolved: false, reason: 'missing registration number' },
          )
        },
      },
      { probes: [], now: () => clock, getAgent: () => owner },
    )
    owner = ownerAgent([{ time: 110, text: 'PRJ-4242' }])
    await expect(
      second.services.blockerResolver.resolve({ agent: owner, blocker: heldData, event: {} }),
    ).resolves.toBe('unknown')
    owner = ownerAgent([
      { time: 110, text: 'PRJ-4242' },
      { time: 130, text: 'What is the status of my request?' },
    ])
    clock += 1
    await expect(
      second.services.blockerResolver.resolve({ agent: owner, blocker: heldData, event: {} }),
    ).resolves.toBe('resolved')
    expect(second.fake.startCalls).toBe(2)
    expect(second.fake.activations[1]?.prompt).toContain('PRJ-4242')
    expect(second.fake.activations[1]?.prompt).toContain('What is the status of my request?')
  })

  it('keys the passive-wait cache on actual evaluator inputs, not notification evidence', async () => {
    const { services, fake } = setup(
      { respond: () => JSON.stringify({ resolved: false, reason: 'still insufficient' }) },
      { probes: [] },
    )
    const owner = ownerAgent([{ time: 110, text: 'I am still working on that.' }])
    await expect(
      services.blockerResolver.resolve({
        agent: owner,
        blocker: heldData,
        event: { kind: 'owner-input', evidence: ['same owner reply repeated'] },
      }),
    ).resolves.toBe('unresolved')
    await expect(
      services.blockerResolver.resolve({
        agent: owner,
        blocker: heldData,
        event: { kind: 'timer' },
      }),
    ).resolves.toBe('unresolved')
    expect(fake.startCalls).toBe(1)
  })

  it('processes a sufficient answer after accumulated history exceeds the per-chunk limit', async () => {
    const { services, fake } = setup(
      {
        respond: (activation) =>
          JSON.stringify(
            activation.prompt.includes('PRJ-4242')
              ? { resolved: true }
              : { resolved: false, reason: 'the registration number has not been supplied yet' },
          ),
      },
      { probes: [] },
    )
    const messages = Array.from({ length: 26 }, (_, index) => ({
      time: 110 + index,
      text: `Status update ${index + 1}: ${'a'.repeat(3900)}`,
    }))
    messages.push({ time: 200, text: 'The project registration number is PRJ-4242.' })
    await expect(
      services.blockerResolver.resolve({
        agent: ownerAgent(messages),
        blocker: heldData,
        event: { goalId: 'goal-1', revision: 3 },
      }),
    ).resolves.toBe('resolved')
    expect(fake.startCalls).toBeGreaterThanOrEqual(2)
    expect(fake.activations.at(-1)?.prompt).toContain('PRJ-4242')
    expect(fake.activations.at(-1)?.prompt).toContain('priorOwnerState')
  })
})
