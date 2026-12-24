import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { Definition } from '../../plugin-workflows/src/host/definitions.ts'
import { requestMainStep } from '../../plugin-workflows/src/host/executors.ts'
import { DefinitionsRegistry } from '../../plugin-workflows/src/host/registry.ts'
import { createRun } from '../../plugin-workflows/src/host/runs.ts'
import { renderMainSteer } from '../../plugin-workflows/src/host/steer.ts'
import {
  readWorkflowContribution,
  registerWorkflowsContribution,
  type WorkflowsContribution,
} from '../src/host/workflows.ts'

interface AssetDefinition {
  id: string
  trigger: { match: { tool?: string; command?: string } }
  settings?: { gate?: string }
  steps: Array<{
    id: string
    executor?: string
    ownership?: string
    prompt?: string
    legacy?: { plugin?: string; signal?: string }
    review?: Record<string, string>
    evidence?: {
      kind?: string
      rule?: string
      path?: string
      digest?: string
      command?: string
      glob?: boolean
      items?: Array<{ kind?: string; path?: string; glob?: boolean; command?: string }>
    }
  }>
}

interface FakeRegistry {
  register(contribution: WorkflowsContribution): () => void
}

interface FakeRegistryState {
  registry: FakeRegistry
  registered: WorkflowsContribution[]
  disposals: () => number
}

function fakeRegistry(options: { failure?: Error } = {}): FakeRegistryState {
  const registered: WorkflowsContribution[] = []
  let disposals = 0
  return {
    registry: {
      register(contribution) {
        if (options.failure !== undefined) throw options.failure
        registered.push(contribution)
        return () => {
          disposals += 1
        }
      },
    },
    registered,
    disposals: () => disposals,
  }
}

interface FakeContextState {
  ctx: Context
  injections: string[][]
  effectDisposers: Array<() => void>
}

function pluginContext(registry: FakeRegistry | undefined, effectEnabled = true): FakeContextState {
  const injections: string[][] = []
  const effectDisposers: Array<() => void> = []
  const serviceCtx: Record<string, unknown> = {
    get(name: string): unknown {
      return name === 'workflowsDefinitions' ? registry : undefined
    },
  }
  if (effectEnabled) {
    serviceCtx.effect = (callback: () => () => void): (() => void) => {
      const dispose = callback()
      effectDisposers.push(dispose)
      return dispose
    }
  }
  const ctx = {
    inject(deps: readonly string[], callback: (serviceCtx: unknown) => void): () => void {
      injections.push([...deps])
      callback(serviceCtx)
      return () => {}
    },
  }
  return { ctx: ctx as unknown as Context, injections, effectDisposers }
}

describe('OpenSpec workflow contribution', () => {
  it('parses the read-only definition and the four OpenSpec shadow triggers', () => {
    const contribution = readWorkflowContribution()
    expect(contribution.source).toBe('@dsh-studio/plugin-openspec')
    expect(contribution.definitions).toHaveLength(1)

    const definition = contribution.definitions[0] as AssetDefinition
    expect(definition.id).toBe('change-intake')
    expect(definition.steps).toHaveLength(7)
    expect(definition.steps.map((step) => step.id)).toEqual([
      'requirements',
      'architecture',
      'interface',
      'create-change',
      'spec',
      'spec-review',
      'approval',
    ])
    const step = definition.steps.find((entry) => entry.id === 'spec-review')
    expect(step?.executor).toBe('review')
    expect(step?.ownership).toBeUndefined()
    expect(step?.legacy).toBeUndefined()
    expect(step?.review).toEqual({
      target: 'codex',
      instruction: 'review-spec',
      scope: 'whole',
      phase: 'spec',
    })
    expect(step?.evidence).toMatchObject({
      kind: 'record',
      rule: 'spec-review',
      path: '.dsh/workflows/records/spec-review/{name}/spec.json',
      digest: 'current',
    })
    // The spec step accepts a delta spec or the skip_specs marker, requires the
    // CLI's strict validation, and captures an owner-approved mockup when one is
    // recorded (the check itself passes when none is).
    const specStep = definition.steps.find((entry) => entry.id === 'spec')
    expect(specStep?.prompt).toContain('skip_specs: true')
    expect(specStep?.prompt).toContain('mockups/README.md')
    expect(specStep?.prompt).toContain('pnpm design:mockups:check {name}')
    // The command satisfies the step evidence for every change, so it follows
    // the recorded-mockup conditional paragraph instead of failing before the
    // copy/checklist step has run.
    const prompt = specStep?.prompt ?? ''
    const normalizedPrompt = prompt.replace(/\s+/gu, ' ')
    expect(normalizedPrompt).toContain('final serial implementation-conformance task')
    expect(normalizedPrompt).toContain(
      'proposal goals, design decisions, and every delta-spec requirement and scenario',
    )
    expect(normalizedPrompt).toContain('concrete code and test/check evidence')
    expect(normalizedPrompt).toContain('fix every discrepancy before closing')
    expect(normalizedPrompt).toContain('also when skip_specs: true')
    expect(normalizedPrompt).toContain('needs no project-local OpenSpec config rule')
    const conditionalAt = prompt.indexOf('When the interface draft records')
    const commandAt = prompt.indexOf('pnpm design:mockups:check {name}')
    expect(conditionalAt).toBeGreaterThan(-1)
    expect(commandAt).toBeGreaterThan(conditionalAt)
    expect(prompt.slice(0, conditionalAt)).not.toContain('pnpm design:mockups:check')
    expect(prompt).toContain('required for every change')
    expect(specStep?.evidence?.items?.map((item) => item.kind)).toEqual([
      'file',
      'file',
      'file',
      'spec',
      'check',
      'check',
    ])
    expect(specStep?.evidence?.items?.[3]).toEqual({ kind: 'spec' })
    expect(specStep?.evidence?.items?.[4]).toEqual({
      kind: 'check',
      command: 'openspec validate {name} --strict',
    })
    expect(specStep?.evidence?.items?.[5]).toEqual({
      kind: 'check',
      command: 'pnpm design:mockups:check {name}',
    })
    expect(definition.trigger.match).toEqual({
      tool: 'shell',
      command: 'openspec new change {name}',
    })
    expect(definition.settings?.gate).toBe('intake')

    expect(contribution.triggers.map((trigger) => (trigger as { id: string }).id)).toEqual([
      'openspec-tasks-checked',
      'openspec-review-recorded',
      'openspec-change-created',
      'openspec-change-archived',
    ])
  })

  it('registers through inject and disposes through the context effect', () => {
    const fake = fakeRegistry()
    const { ctx, injections, effectDisposers } = pluginContext(fake.registry)

    registerWorkflowsContribution(ctx)

    expect(injections).toEqual([['workflowsDefinitions']])
    expect(fake.registered[0]?.source).toBe('@dsh-studio/plugin-openspec')
    expect(fake.registered).toEqual([readWorkflowContribution()])
    expect(effectDisposers).toHaveLength(1)
    expect(fake.disposals()).toBe(0)
    effectDisposers[0]?.()
    expect(fake.disposals()).toBe(1)
  })

  it('registers nothing when the registry service is absent', () => {
    const { ctx, effectDisposers } = pluginContext(undefined)
    expect(() => registerWorkflowsContribution(ctx)).not.toThrow()
    expect(effectDisposers).toHaveLength(0)
  })

  it('registers nothing on a host without inject', () => {
    const ctx = {} as unknown as Context
    expect(() => registerWorkflowsContribution(ctx)).not.toThrow()
  })

  it('surfaces a refusal from the engine registry', () => {
    const failure = new Error('workflow definition "change-intake" is refused: duplicate id')
    const fake = fakeRegistry({ failure })
    const { ctx } = pluginContext(fake.registry, false)
    expect(() => registerWorkflowsContribution(ctx)).toThrow(failure)
  })

  it('validates the assets through the engine closed schema', () => {
    const registry = new DefinitionsRegistry()
    const dispose = registry.register(readWorkflowContribution())
    try {
      const installed = registry.installed('change-intake')
      expect(installed?.source).toBe('plugin')
      expect(installed?.plugin).toBe('@dsh-studio/plugin-openspec')
      expect(installed?.definition.settings.gate).toBe('intake')
      expect(installed?.definition.trigger.match.command).toBe('openspec new change {name}')
      expect(registry.installedTrigger('openspec-tasks-checked')?.plugin).toBe(
        '@dsh-studio/plugin-openspec',
      )
    } finally {
      dispose()
    }

    // A malformed trigger refuses the whole contribution, naming the field.
    const refused = new DefinitionsRegistry()
    expect(() =>
      refused.register({
        source: '@acme/plugin',
        definitions: [],
        triggers: [{ id: 'bad-trigger', event: 'intent.change', mode: 'shadow', dedupe: 'none' }],
      }),
    ).toThrow(/workflow trigger "bad-trigger".*field "event"/u)
    expect(refused.installedTrigger('bad-trigger')).toBeUndefined()

    // A malformed definition registers no part of the contribution either.
    const malformed = {
      ...(readWorkflowContribution().definitions[0] as Record<string, unknown>),
      id: 'bad-def',
      unknown: true,
    }
    expect(() =>
      refused.register({ source: '@acme/plugin', definitions: [malformed], triggers: [] }),
    ).toThrow(/not a known field/u)
    expect(refused.installed('bad-def')).toBeUndefined()
  })

  it('delivers the final conformance rule in the actually requested spec steer', () => {
    const definition = readWorkflowContribution().definitions[0] as Definition
    const step = definition.steps.find((entry) => entry.id === 'spec')
    if (step === undefined) throw new Error('the spec step is missing')
    const created = createRun({
      definition: definition.id,
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace: '/workspace',
      steps: [step.id],
    })
    const run = { ...created, id: 'run-m1234567-12345678' }
    for (const skipSpecs of [false, true]) {
      const evidenceContext = {
        workspace: '/workspace',
        values: { name: 'add-foo', skipSpecs },
      }
      const text = renderMainSteer({ run, definition, step, evidenceContext })
      expect(text.length).toBeLessThanOrEqual(2000)
      expect(text).toContain('Evidence required:')
      expect(text).toContain('final serial implementation-conformance task')
      expect(text).toContain('also when skip_specs: true')
      expect(text).toContain(
        'proposal goals, design decisions, and every delta-spec requirement and scenario',
      )
      expect(text).toContain('concrete code and test/check evidence')
      expect(text).toContain('fix every discrepancy before closing')
      expect(text).toContain('needs no project-local OpenSpec config rule')
      expect(text).toContain('pnpm design:mockups:check add-foo')
      expect(text).toContain('openspec validate add-foo --strict')
      expect(text).not.toContain('{name}')
    }
    const steered: string[] = []
    const requested = requestMainStep({
      run,
      definition,
      step,
      agent: { steer: (message) => steered.push(message) },
      evidenceContext: { workspace: '/workspace', values: { name: 'add-foo' } },
      turn: 1,
    })
    expect(requested.steered).toBe(true)
    if (requested.steered) {
      expect(steered[0]).toBe(requested.text)
      expect(requested.text).toContain('final serial implementation-conformance task')
      expect(requested.text).toContain('also when skip_specs: true')
      expect(requested.text).toContain('needs no project-local OpenSpec config rule')
    }
  })
})
