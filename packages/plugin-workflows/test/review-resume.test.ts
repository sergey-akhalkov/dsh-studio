import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Definition, Step } from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../src/host/index.ts'
import { involvementPath, readInvolvement } from '../src/host/involvement.ts'
import {
  localReviewRecordPath,
  type ReviewRecord,
  reviewUnitKey,
  writeLocalReviewRecord,
} from '../src/host/review.ts'
import { cyberPolicyError } from '../src/host/review-policy.ts'
import {
  publishedReviewRunId,
  resumeCandidateFor,
  reviewKeyOfContext,
} from '../src/host/review-restart.ts'
import * as reviewSnapshot from '../src/host/review-snapshot.ts'
import { reviewSnapshotName } from '../src/host/review-snapshot.ts'
import {
  boundContext,
  createRun,
  listAuthenticatedRuns,
  MAX_CONTEXT_BYTES,
  readAuthenticatedRun,
  setRunStatus,
  stampReviewPhase,
  type WorkflowRun,
  writeRun,
} from '../src/host/runs.ts'
import { sectionRecordId, taskIdOf, taskSections } from '../src/host/tasks.ts'
import {
  notifySettlement,
  SettlementSignals,
  waitForSignal as waitFor,
  waitForPathGone,
} from './settlement-signal.ts'

const HOST_SIGNALS = new SettlementSignals()

function apply(
  ctx: never,
  config: Parameters<typeof applyHost>[1] = {},
  observers?: WorkflowsObservers,
): void {
  applyHost(ctx, config, observers ?? HOST_SIGNALS.observers)
}

/**
 * The resume contracts frozen before the two lanes: the captured review key is
 * a top-level run field, so a full section context keeps the existing 4096-byte
 * bound and the key never competes with it for space.
 */

const TASK_ID = 'aaaaaaaaaaaaaaaa'
const SESSION = 'session-1'
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function step(phase = 'spec'): Step {
  return {
    id: 'review',
    executor: 'review',
    review: { scope: 'whole', phase },
  } as unknown as Step
}

function definition(version = 1, phase = 'spec'): Definition {
  return {
    id: 'spec-review',
    name: 'Spec review',
    version,
    settings: { gate: 'review' },
    steps: [step(phase), { id: 'done', executor: 'gate' }],
  } as unknown as Definition
}

function interrupted(
  context: Readonly<Record<string, unknown>>,
  options: {
    session?: string
    definitionId?: string
    version?: number
    reviewKey?: string
    createdAt?: number
  } = {},
): WorkflowRun {
  const run = createRun({
    definition: {
      id: options.definitionId ?? 'spec-review',
      name: 'Spec review',
      version: options.version ?? 1,
    },
    trigger: 'turn.stopping',
    session: options.session ?? SESSION,
    workspace: '/workspace',
    context,
    steps: ['review', 'done'],
    now: options.createdAt ?? 1_000,
    ...(options.reviewKey === undefined ? {} : { reviewKey: options.reviewKey }),
  })
  return setRunStatus(run, 'interrupted', 2_000, 'restart')
}

function candidateOf(
  runs: readonly WorkflowRun[],
  overrides: Partial<{
    definition: Definition
    definitionVersion: number
    session: string
    reviewKey: string
    publishedRunId: string
  }> = {},
): WorkflowRun | undefined {
  const definitionValue = overrides.definition ?? definition()
  return resumeCandidateFor({
    runs,
    definition: definitionValue,
    definitionVersion: overrides.definitionVersion ?? 1,
    session: overrides.session ?? SESSION,
    step: step(),
    reviewKey: overrides.reviewKey ?? 'review:auth:whole:spec',
    ...(overrides.publishedRunId === undefined ? {} : { publishedRunId: overrides.publishedRunId }),
  })
}

describe('resume contract', () => {
  it('keeps a full section context and the captured key within the context bound', () => {
    const change = 'auth'
    const covered = Array.from({ length: 16 }, (_, index) => taskIdOf(`Task ${String(index)}`))
    const recordId = sectionRecordId('1. Resume')
    const context = {
      name: change,
      taskId: recordId,
      section: '1. Resume',
      sectionTitle: 'Resume',
      taskIds: covered,
    }
    const key = reviewUnitKey({ change, scope: 'task', section: { key: '1. Resume' } })
    expect(boundContext(context)).toEqual(context)
    expect(
      Buffer.byteLength(JSON.stringify({ ...context, taskKeys: [key] }), 'utf8'),
    ).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
    // The key is a signed top-level run field, not part of the bounded context.
    expect(key).toBe('review:auth:section:1. Resume')
  })

  it('computes the stable key from a run context for every review unit shape', () => {
    const whole = step()
    const task = {
      id: 'review',
      executor: 'review',
      review: { scope: 'task' },
    } as unknown as Step
    expect(reviewKeyOfContext(whole, { name: 'auth' })).toBe('review:auth:whole:spec')
    expect(reviewKeyOfContext(task, { name: 'auth', taskId: TASK_ID })).toBe(
      `review:auth:task:${TASK_ID}`,
    )
    expect(
      reviewKeyOfContext(task, {
        name: 'auth',
        taskId: sectionRecordId('3'),
        section: '3',
        taskIds: [TASK_ID],
      }),
    ).toBe('review:auth:section:3')
    expect(reviewKeyOfContext(whole, {})).toBeUndefined()
  })
})

describe('resume matcher', () => {
  const KEY = 'review:auth:whole:spec'

  it('returns the newest interrupted run of the same session, definition, and key', () => {
    const older = interrupted({ name: 'auth' }, { reviewKey: KEY, createdAt: 1_000 })
    const newer = interrupted({ name: 'auth' }, { reviewKey: KEY, createdAt: 2_000 })
    expect(candidateOf([older, newer])?.id).toBe(newer.id)
  })

  it('rejects another session, another definition, and a published publisher', () => {
    const otherSession = interrupted({ name: 'auth' }, { reviewKey: KEY, session: 'session-2' })
    const otherDefinition = interrupted(
      { name: 'auth' },
      { reviewKey: KEY, definitionId: 'other-review' },
    )
    const published = interrupted({ name: 'auth' }, { reviewKey: KEY })
    expect(candidateOf([otherSession])).toBeUndefined()
    expect(candidateOf([otherDefinition])).toBeUndefined()
    expect(candidateOf([published], { publishedRunId: published.id })).toBeUndefined()
  })

  it('rejects a candidate whose pending step is earlier than the review step', () => {
    const run = interrupted({ name: 'auth' }, { reviewKey: KEY })
    const earlier = setRunStatus({ ...run, branchPath: ['done'] }, 'interrupted', 2_000, 'restart')
    expect(candidateOf([earlier])).toBeUndefined()
  })

  it('rejects a review step that still carries its own verdict evidence', () => {
    const run = interrupted({ name: 'auth' }, { reviewKey: KEY })
    const carried = setRunStatus(
      {
        ...run,
        steps: run.steps.map((entry) =>
          entry.id === 'review'
            ? {
                ...entry,
                state: 'blocked',
                evidence: { kind: 'record', path: 'record.json', digest: 'a'.repeat(64) },
              }
            : entry,
        ),
      },
      'interrupted',
      2_000,
      'restart',
    )
    expect(candidateOf([carried])).toBeUndefined()
  })

  it('uses the captured key, not a recomputation, across definition versions', () => {
    const captured = interrupted({ name: 'auth' }, { reviewKey: 'review:auth:whole:integration' })
    expect(candidateOf([captured])).toBeUndefined()
    // A new version that changed the whole-review phase does not match the old
    // unit even though the ids and step id are unchanged.
    const sameIds = interrupted({ name: 'auth' }, { reviewKey: undefined, version: 1 })
    expect(
      candidateOf([sameIds], { definition: definition(2, 'integration'), definitionVersion: 2 }),
    ).toBeUndefined()
  })

  it('recomputes a missing captured key only at the recorded definition version', () => {
    const legacy = interrupted({ name: 'auth' })
    expect(candidateOf([legacy])?.id).toBe(legacy.id)
    expect(
      candidateOf([legacy], { definition: definition(2), definitionVersion: 2 }),
    ).toBeUndefined()
  })

  it('rejects a candidate whose recorded rule or store differs from the selected step', () => {
    const run = interrupted({ name: 'auth' }, { reviewKey: KEY })
    const recorded = { ...run, reviewRule: 'spec-review', reviewStore: 'spec-review' }
    expect(candidateOf([recorded])?.id).toBe(run.id)
    // A run created under another rule/store must not be resumed for this unit.
    expect(candidateOf([{ ...recorded, reviewRule: 'other-review' }])).toBeUndefined()
    expect(candidateOf([{ ...recorded, reviewStore: 'other-store' }])).toBeUndefined()
    // The earlier build wrote the same identity inside the signed context.
    const { reviewRule: _rule, ...withoutRule } = recorded
    expect(
      candidateOf([{ ...withoutRule, context: { ...run.context, reviewRule: 'other' } }]),
    ).toBeUndefined()
    // An unrecorded identity is unverifiable and stays with the captured key.
    expect(candidateOf([run])?.id).toBe(run.id)
    // The recorded identity is compared across a definition version too.
    expect(
      candidateOf([{ ...recorded, reviewStore: 'other-store' }], {
        definition: definition(2),
        definitionVersion: 2,
      }),
    ).toBeUndefined()
    expect(candidateOf([recorded], { definition: definition(2), definitionVersion: 2 })?.id).toBe(
      run.id,
    )
  })

  it('matches a section unit by its stable section key', () => {
    const sectionStep = {
      id: 'review',
      executor: 'review',
      review: { scope: 'task' },
    } as unknown as Step
    const run = interrupted({
      name: 'auth',
      taskId: sectionRecordId('3'),
      section: '3',
      sectionTitle: '3. Contract',
      taskIds: [TASK_ID],
    })
    expect(
      resumeCandidateFor({
        runs: [run],
        definition: {
          ...definition(),
          steps: [sectionStep, { id: 'done', executor: 'gate' }],
        } as Definition,
        definitionVersion: 1,
        session: SESSION,
        step: sectionStep,
        reviewKey: 'review:auth:section:3',
      })?.id,
    ).toBe(run.id)
  })

  it('reads the authoritative publisher from the unit record and tolerates a missing one', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-resume-'))
    roots.push(workspace)
    const target = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(target, { recursive: true })
    const definitionValue = definition()
    const stepValue = definitionValue.steps[0] as Step
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        runId: 'run-publisher',
      }),
      'utf8',
    )
    expect(await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth')).toBe(
      'run-publisher',
    )
    // A malformed or wrong-unit object is not publication proof.
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({ runId: 'run-publisher', verdict: 'PASS' }),
      'utf8',
    )
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({
        definition: 'spec-review',
        rule: 'another-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        runId: 'run-publisher',
      }),
      'utf8',
    )
    // A validated record of a previous rule still names a run that must not
    // resume, even though the current rule may start its own fresh round.
    expect(await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth')).toBe(
      'run-publisher',
    )
    await writeFile(join(target, 'spec.json'), '{not json', 'utf8')
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
  })

  it('reads a publication at the store the attempt recorded', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-resume-origin-'))
    roots.push(workspace)
    const target = join(workspace, '.dsh', 'workflows', 'records', 'previous-store', 'auth')
    await mkdir(target, { recursive: true })
    const definitionValue = definition()
    const stepValue = definitionValue.steps[0] as Step
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        runId: 'run-original-store',
      }),
      'utf8',
    )
    // The selected step's store has no record, but the store the run recorded
    // does: the resume reconciles it instead of treating the round as unstarted.
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
    expect(
      await publishedReviewRunId(
        workspace,
        definitionValue,
        stepValue,
        'auth',
        undefined,
        'previous-store',
      ),
    ).toBe('run-original-store')
  })
})

const KEY = 'a'.repeat(64)
const ONLY_TASK = taskIdOf('Only task')

async function writeCanonicalApprovalHook(workspace: string): Promise<void> {
  const hooks = join(workspace, '.githooks')
  await mkdir(hooks, { recursive: true })
  await writeFile(
    join(hooks, 'pre-commit'),
    [
      '#!/bin/sh',
      '# Audit the archived changes this commit stages before the commit exists.',
      '# The audit fails closed: an unreadable staged range or missing approval refuses',
      '# the commit and points at `pnpm reviews:check --all`.',
      'if ! command -v pnpm >/dev/null 2>&1; then',
      '  echo "pre-commit: pnpm was not found; run \'pnpm reviews:check --all\' manually (fails closed)." >&2',
      '  exit 1',
      'fi',
      'exec pnpm reviews:check --staged',
      '',
    ].join('\n'),
    'utf8',
  )
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
    cwd: workspace,
    stdio: 'ignore',
  })
}

async function gitWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-resume-host-'))
  roots.push(workspace)
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n',
    'utf8',
  )
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'resume-test')
  git('config', 'user.email', 'resume@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  await mkdir(join(workspace, '.dsh', 'workflows', 'involvement'), { recursive: true })
  await writeFile(
    join(workspace, '.dsh', 'workflows', 'involvement', 'session-1.json'),
    JSON.stringify({ changes: ['auth'] }),
    'utf8',
  )
  return workspace
}

interface ResumeHost {
  readonly ctx: Record<string, unknown>
  readonly workspace: string
  readonly agent: Record<string, unknown>
  readonly activations: Array<{ prompt: string; digest: string }>
  readonly releases: Array<() => void>
  readonly toolDefinitions: Array<Record<string, unknown>>
  readonly commands: Array<Record<string, unknown>>
  dispose(): void
  /** Latest receipt for a tool mutation queued in this host. */
  mutationReceipt(requestId: string): MutationReceipt | undefined
}

interface MutationReceipt {
  readonly ok: boolean
  readonly requestId: string
  readonly operation: 'start' | 'resume' | 'cancel'
  readonly status: 'submitted' | 'accepted' | 'cancelled' | 'failed'
  readonly durable: boolean
  readonly phase: string
  readonly runId?: string
  readonly stepId?: string
  readonly reason?: string
}

interface MutationReceiptsService {
  receipt(
    scope: { readonly workspace: string; readonly session: string },
    requestId: string,
  ): MutationReceipt | undefined
}

function resumeHost(
  workspace: string,
  options: {
    delayed?: boolean
    threadId?: string
    threadReuse?: 'created' | 'resumed'
    liveCwd?: string
    verdict?: 'PASS' | 'FINDINGS'
    onActivation?: (cwd: string | undefined) => Promise<void> | void
    outcome?: 'diagnostic-free' | 'CYBER_POLICY'
    questions?: { ask(request: unknown): Promise<unknown> }
  } = {},
): ResumeHost {
  const provided = new Map<string, unknown>()
  const activations: Array<{ prompt: string; digest: string }> = []
  const releases: Array<() => void> = []
  const toolDefinitions: Array<Record<string, unknown>> = []
  const commands: Array<Record<string, unknown>> = []
  const effectCleanups: Array<() => void> = []
  const agent = {
    id: 'session-1',
    session: {
      id: 'session-1',
      header: { origin: 'root' as const },
      snapshotEvents: () => [],
    },
    ctx: { on: () => () => {} },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const payloadFor = (digest: string) => {
    if (options.outcome === 'diagnostic-free') {
      return { output: [], stopReason: 'error' }
    }
    if (options.outcome === 'CYBER_POLICY') {
      return {
        output: [
          {
            type: 'text',
            text: `\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``,
          },
        ],
        stopReason: 'error',
        diagnostic: 'Subagent failure (code: CYBER_POLICY)',
      }
    }
    return {
      output: [
        {
          type: 'text',
          text: `\`\`\`json\n${JSON.stringify({
            digest,
            verdict: options.verdict ?? 'PASS',
            findings:
              options.verdict === 'FINDINGS'
                ? [
                    {
                      severity: 'P0',
                      class: 'state-persistence',
                      title: 'a finding',
                      evidence: 'the resumed round found it',
                      fix: 'repair it',
                    },
                  ]
                : [],
          })}\n\`\`\``,
        },
      ],
      stopReason: 'completed',
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.threadReuse === undefined ? {} : { threadReuse: options.threadReuse }),
    }
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => options.liveCwd ?? workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: { prompt: Array<{ text: string }>; cwd?: string }) => {
            const prompt = spec.prompt.map((block) => block.text).join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(prompt)?.[1] ?? ''
            activations.push({ prompt, digest })
            notifySettlement()
            await options.onActivation?.(spec.cwd)
            const payload = payloadFor(digest)
            const result = options.delayed
              ? new Promise((resolve) =>
                  releases.push(() => {
                    notifySettlement()
                    resolve(payload)
                  }),
                )
              : Promise.resolve(payload)
            return {
              childId: `child-${String(activations.length)}`,
              result,
              dispose: async () => undefined,
            }
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: (definition: unknown) => {
            toolDefinitions.push(definition as Record<string, unknown>)
            return () => {}
          },
        }
      }
      if (name === 'commands') {
        return {
          register: (definition: unknown) => {
            commands.push(definition as Record<string, unknown>)
            return () => {}
          },
        }
      }
      if (name === 'userQuestions' && options.questions !== undefined) {
        return options.questions
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on: () => () => {},
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      return () => {}
    },
  }
  return {
    ctx,
    workspace,
    agent,
    activations,
    releases,
    toolDefinitions,
    commands,
    dispose: () => {
      for (const cleanup of effectCleanups.splice(0).reverse()) {
        try {
          cleanup()
        } catch {
          // Test disposal is best effort.
        }
      }
    },
    mutationReceipt: (requestId: string) => {
      const service = provided.get('workflowsMutationReceipts') as
        | MutationReceiptsService
        | undefined
      return service?.receipt({ workspace, session: 'session-1' }, requestId)
    },
  }
}

async function startWorkflows(
  host: ResumeHost,
  args: Record<string, unknown>,
): Promise<MutationReceipt> {
  const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
    | {
        execute: (
          input: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<{ text?: string }>
      }
    | undefined
  if (tool === undefined) throw new Error('the workflows tool was not registered')
  // The live pipeline always supplies a cancellation signal; ordinary starts
  // here exercise the bound-turn path, not the unbound deferral.
  const result = await tool.execute(args, {
    agent: host.agent,
    signal: new AbortController().signal,
  })
  const submitted = JSON.parse(result?.text ?? '') as MutationReceipt
  expect(submitted).toMatchObject({
    ok: true,
    status: 'submitted',
    durable: false,
    phase: 'queued',
  })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const current = host.mutationReceipt(submitted.requestId)
    if (current !== undefined && current.status !== 'submitted') return current
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(
    `the ${submitted.operation} request ${submitted.requestId} did not settle: ${JSON.stringify(host.mutationReceipt(submitted.requestId))}`,
  )
}

function interruptedReview(workspace: string, now = 1_000): WorkflowRun {
  return setRunStatus(
    createRun({
      definition: { id: 'task-review', name: 'Task review', version: 1 },
      trigger: 'fs.change',
      session: 'session-1',
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: [ONLY_TASK],
      },
      steps: ['review', 'complete-review'],
      now,
      reviewKey: 'review:auth:section:1',
    }),
    'interrupted',
    now + 1_000,
    'the host restarted',
  )
}

async function recordPathOf(workspace: string): Promise<string> {
  return join(
    workspace,
    '.dsh',
    'workflows',
    'records',
    'task-review',
    'auth',
    'tasks',
    `${sectionRecordId('1')}.json`,
  )
}

async function writeSpecPolicyRefusal(
  workspace: string,
  runId: string,
): Promise<{ readonly digest: string; readonly recordPath: string; readonly recordError: string }> {
  const digest = await currentSpecDigest(workspace, 'auth')
  if (digest === undefined) throw new Error('the test change digest is unavailable')
  const recordError = cyberPolicyError('Subagent failure (code: CYBER_POLICY)')
  const written = await writeLocalReviewRecord(workspace, {
    definition: 'spec-review',
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    scope: 'whole',
    digest,
    verdict: 'ERROR',
    failureClass: 'permission',
    error: recordError,
    findings: [],
    target: { provider: 'codex-subagent' },
    reviewer: 'codex',
    runId,
    time: new Date().toISOString(),
  })
  expect(written.ok).toBe(true)
  return {
    digest,
    recordPath: localReviewRecordPath({
      definition: 'spec-review',
      change: 'auth',
      scope: 'whole',
      phase: 'spec',
    }),
    recordError,
  }
}

function interruptedExplicitSpec(workspace: string): WorkflowRun {
  return setRunStatus(
    createRun({
      definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
      trigger: 'turn.stopping',
      session: SESSION,
      workspace,
      context: { name: 'auth', explicitReview: true },
      steps: ['review'],
      now: 1_500,
      reviewKey: reviewKeyOfContext(step('spec'), { name: 'auth' }),
    }),
    'interrupted',
    2_500,
    'the host restarted',
  )
}

function publishingSpecRun(workspace: string): WorkflowRun {
  return createRun({
    definition: { id: 'spec-review', name: 'Whole-spec review', version: 1 },
    trigger: 'turn.stopping',
    session: SESSION,
    workspace,
    context: { name: 'auth' },
    steps: ['review'],
    now: 1_200,
    reviewKey: reviewKeyOfContext(step('spec'), { name: 'auth' }),
  })
}

async function runCommand(
  host: ResumeHost,
  rawInput: string,
): Promise<{ readonly kind?: string; readonly text?: string }> {
  const command = host.commands.find((entry) => entry.name === 'workflows') as
    | { handler: (invocation: unknown) => Promise<{ kind?: string; text?: string }> }
    | undefined
  if (command === undefined) throw new Error('the workflows command was not registered')
  return await command.handler({
    agent: host.agent,
    commandId: 'cmd-policy',
    rawInput,
    attachments: [],
    signal: new AbortController().signal,
  })
}

function yesToQuestions(): (request: unknown) => Promise<{ answers: unknown[] }> {
  return async (request) => {
    const questions =
      (request as { readonly questions?: ReadonlyArray<{ readonly id?: unknown }> }).questions ?? []
    return {
      answers: questions.map((question) => ({
        id: String(question.id ?? ''),
        selected: ['yes'],
      })),
    }
  }
}

describe('resume start paths', () => {
  it('resumes an interrupted same-key run from the tool start instead of a second run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = stampReviewPhase(interruptedReview(workspace), 'review', {
        requestedAt: 1_010,
        admittedAt: 1_050,
      })
      await writeRun(workspace, run, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      expect(host.activations).toHaveLength(1)
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      expect(record.runId).toBe(run.id)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs).toHaveLength(1)
      expect(runs[0]?.id).toBe(run.id)
      expect(runs[0]?.status).not.toBe('cancelled')
      const phases = runs[0]?.steps.find((step) => step.id === 'review')?.phases
      expect(phases?.requestedAt).toBe(1_010)
      expect(phases?.admittedAt).toBe(1_050)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('writes no record at resume time; only the reviewer publishes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { delayed: true })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = interruptedReview(workspace)
      await writeRun(workspace, run, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      const recordPath = await recordPathOf(workspace)
      expect(await readFile(recordPath, 'utf8').catch(() => undefined)).toBeUndefined()
      const current = await readAuthenticatedRun(workspace, run.id, auth)
      expect(current?.id).toBe(run.id)
      host.releases[0]?.()
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      expect(host.activations).toHaveLength(1)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('starts a resumed attempt with its own preparation and activation facts', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { delayed: true })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = stampReviewPhase(interruptedReview(workspace), 'review', {
        requestedAt: 10,
        admittedAt: 15,
        snapshotPreparedAt: 20,
        activationAt: 30,
      })
      await writeRun(workspace, run, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      await waitFor(async () => {
        const phases = (await readAuthenticatedRun(workspace, run.id, auth))?.steps.find(
          (step) => step.id === 'review',
        )?.phases
        return phases?.snapshotPreparedAt !== undefined && phases.activationAt !== undefined
      })
      const phases = (await readAuthenticatedRun(workspace, run.id, auth))?.steps.find(
        (step) => step.id === 'review',
      )?.phases
      expect(phases?.requestedAt).toBe(10)
      expect(phases?.admittedAt).toBe(15)
      expect(phases?.snapshotPreparedAt).toBeGreaterThan(30)
      expect(phases?.activationAt).toBeGreaterThanOrEqual(phases?.snapshotPreparedAt ?? 0)
    } finally {
      for (const release of host.releases) release()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it.each([
    {
      name: 'live to snapshot',
      initial: { reviewMode: 'live' as const, fallbackReason: 'unmerged-index' as const },
      expectedMode: 'snapshot' as const,
      liveFallback: false,
    },
    {
      name: 'snapshot to live',
      initial: { reviewMode: 'snapshot' as const },
      expectedMode: 'live' as const,
      liveFallback: true,
    },
  ])(
    'resumes with the newly selected mode and keeps it after completion ($name)',
    async ({ initial, expectedMode, liveFallback }) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await gitWorkspace()
      if (liveFallback) {
        // A project negation defeats the automatic exclude and forces live mode.
        await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
      }
      const host = resumeHost(workspace, { delayed: true })
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const interrupted = interruptedReview(workspace)
        const run: WorkflowRun = {
          ...interrupted,
          steps: interrupted.steps.map((step) =>
            step.id === 'review' ? { ...step, ...initial } : step,
          ),
        }
        await writeRun(workspace, run, auth)
        await startWorkflows(host, {
          action: 'start',
          definitionId: 'task-review',
          change: 'auth',
          section: '1',
        })
        await waitFor(() => host.activations.length === 1)
        const live = (await readAuthenticatedRun(workspace, run.id, auth))?.steps.find(
          (step) => step.id === 'review',
        )
        expect(live?.reviewMode).toBe(expectedMode)
        if (expectedMode === 'live') expect(live?.fallbackReason).toBeDefined()
        else expect(live?.fallbackReason).toBeUndefined()
        host.releases[0]?.()
        const recordPath = await recordPathOf(workspace)
        await waitFor(async () => {
          const text = await readFile(recordPath, 'utf8').catch(() => undefined)
          return text !== undefined
        })
        const settled = (await readAuthenticatedRun(workspace, run.id, auth))?.steps.find(
          (step) => step.id === 'review',
        )
        expect(settled?.reviewMode).toBe(expectedMode)
        if (expectedMode === 'live') {
          expect(settled?.fallbackReason).toBe(live?.fallbackReason)
        } else {
          expect(settled?.fallbackReason).toBeUndefined()
        }
      } finally {
        for (const release of host.releases) release()
        delete process.env.DSH_WORKFLOWS_HOST_KEY
      }
    },
    120_000,
  )

  it('does not reuse an interrupted foreign-session run carrying reservation metadata', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { delayed: true })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const base = interruptedReview(workspace)
      const foreign = stampReviewPhase({ ...base, session: 'session-foreign' }, 'review', {
        requestedAt: 10,
        admittedAt: 15,
      })
      await writeRun(workspace, foreign, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs).toHaveLength(2)
      const foreignStored = runs.find((entry) => entry.id === foreign.id)
      expect(['interrupted', 'cancelled']).toContain(foreignStored?.status)
      const fresh = runs.find((entry) => entry.id !== foreign.id)
      expect(fresh?.session).toBe('session-1')
    } finally {
      for (const release of host.releases) release()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('starts a reviewer when a matching section PASS misses a portable approval', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { delayed: true })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const base = interruptedReview(workspace)
      const run: WorkflowRun = {
        ...base,
        context: { ...base.context, explicitReview: true },
      }
      await writeRun(workspace, run, auth)
      const recordPath = await recordPathOf(workspace)
      await mkdir(dirname(recordPath), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: 'task-review',
          rule: 'task-review',
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: sectionRecordId('1'),
          taskIds: [ONLY_TASK],
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-11-28T00:00:00.000Z',
          runId: 'run-older',
        })}\n`,
        'utf8',
      )
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      // The shortcut was rejected (no portable approval), so the verdict-less
      // run resumed with its request unconsumed and a real reviewer running.
      const current = await readAuthenticatedRun(workspace, run.id, auth)
      expect(['running', 'blocked']).toContain(current?.status)
      expect(['open', 'blocked']).toContain(
        current?.steps.find((step) => step.id === 'review')?.state,
      )
      expect(current?.context.explicitReview).toBe(true)
      expect(current?.context.explicitReviewConsumed).toBeUndefined()
      host.releases[0]?.()
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined && !text.includes('run-older')
      })
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it.each(['FINDINGS', 'invalid-output'] as const)(
    'starts one fresh explicit round after recovering a blocking %s verdict',
    async (kind) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await gitWorkspace()
      const host = resumeHost(workspace, { delayed: true })
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const base = interruptedReview(workspace)
        const run: WorkflowRun = {
          ...base,
          context: { ...base.context, explicitReview: true },
        }
        await writeRun(workspace, run, auth)
        const recordPath = await recordPathOf(workspace)
        await mkdir(dirname(recordPath), { recursive: true })
        const blocking =
          kind === 'FINDINGS'
            ? {
                verdict: 'FINDINGS',
                findings: [
                  {
                    severity: 'P0',
                    class: 'state-persistence',
                    title: 'blocking finding',
                    evidence: 'evidence',
                    fix: 'fix',
                  },
                ],
              }
            : {
                verdict: 'ERROR',
                failureClass: 'invalid-output',
                findings: [],
                error: 'invalid output',
              }
        await writeFile(
          recordPath,
          `${JSON.stringify({
            definition: 'task-review',
            rule: 'task-review',
            change: 'auth',
            phase: 'task',
            scope: 'task',
            taskId: sectionRecordId('1'),
            taskIds: [ONLY_TASK],
            digest: 'a'.repeat(64),
            target: { provider: 'codex-subagent' },
            time: '2026-11-28T00:00:00.000Z',
            runId: run.id,
            ...blocking,
          })}\n`,
          'utf8',
        )
        await startWorkflows(host, {
          action: 'start',
          definitionId: 'task-review',
          change: 'auth',
          section: '1',
        })
        await waitFor(() => host.activations.length === 1)
        expect(host.activations).toHaveLength(1)
        const runs = await listAuthenticatedRuns(workspace, auth)
        expect(runs).toHaveLength(2)
        expect(runs.find((entry) => entry.id === run.id)?.status).toBe('blocked')
        const fresh = runs.find((entry) => entry.id !== run.id)
        expect(fresh?.session).toBe('session-1')
      } finally {
        for (const release of host.releases) release()
        delete process.env.DSH_WORKFLOWS_HOST_KEY
      }
    },
    120_000,
  )

  it('starts a fresh reviewer after a resumed FINDINGS settlement', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { verdict: 'FINDINGS' })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const base = interruptedReview(workspace)
      const run: WorkflowRun = {
        ...base,
        context: { ...base.context, explicitReview: true },
      }
      await writeRun(workspace, run, auth)
      const recordPath = await recordPathOf(workspace)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        if (text === undefined) return false
        return (JSON.parse(text) as { verdict?: string }).verdict === 'FINDINGS'
      })
      // The resumed executor has exited; its marker must not make the settled
      // run count as live coverage for the explicit retry. A fresh run (not the
      // old blocked handle) is the proof the retry was not suppressed.
      await new Promise((resolve) => setTimeout(resolve, 5_000))
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(async () => {
        const runs = await listAuthenticatedRuns(workspace, auth)
        return runs.some(
          (entry) =>
            entry.id !== run.id &&
            entry.definition.id === 'task-review' &&
            entry.context.name === 'auth',
        )
      })
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('bounds the complete explicit section context before creating the run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const planFor = (count: number): string =>
        `## 1. Engine\n\n${Array.from(
          { length: count },
          (_, index) => `- [x] 1.${String(index + 1)} Task ${String(index + 1)}`,
        ).join('\n')}\n`
      const identityFor = (plan: string): Record<string, unknown> => {
        const section = taskSections(plan)[0]
        if (section === undefined) throw new Error('the fixture section is missing')
        return {
          name: 'auth',
          taskId: sectionRecordId(section.key),
          section: section.key,
          sectionTitle: section.title,
          taskIds: section.covered.map((task) => task.id),
        }
      }
      // The identity and the explicit flag fit, but the consumed flag a
      // publication appends pushes the signed context over the bound: only a
      // check on the complete final shape can reject it before admission.
      let count = 1
      let identity = identityFor(planFor(count))
      while (count < 500) {
        const plain = Buffer.byteLength(JSON.stringify(identity), 'utf8')
        const explicit = Buffer.byteLength(
          JSON.stringify({ ...identity, explicitReview: true }),
          'utf8',
        )
        const consumed = Buffer.byteLength(
          JSON.stringify({ ...identity, explicitReview: true, explicitReviewConsumed: true }),
          'utf8',
        )
        if (
          plain <= MAX_CONTEXT_BYTES &&
          explicit <= MAX_CONTEXT_BYTES &&
          consumed > MAX_CONTEXT_BYTES
        )
          break
        count += 1
        identity = identityFor(planFor(count))
      }
      expect(count).toBeLessThan(500)
      const plan = planFor(count)
      await writeFile(join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'), plan, 'utf8')
      // Drop the fixture's seeded involvement: the rejected request must not add
      // a new record before its admission bound is checked.
      await rm(involvementPath(workspace, 'session-1'), { force: true })
      const receipt = await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      expect(receipt).toMatchObject({
        ok: false,
        status: 'failed',
        durable: false,
        phase: 'failed',
      })
      expect(receipt.reason ?? '').toContain('over the 4096-byte context limit')
      // The rejected start persists no run and activates no reviewer.
      expect(
        (await listAuthenticatedRuns(workspace, auth)).filter(
          (entry) => entry.definition.id === 'task-review',
        ),
      ).toHaveLength(0)
      expect(host.activations).toHaveLength(0)
      // The pre-admission bound rejects before the request records session
      // involvement; the later refresh would have persisted it first.
      expect(await readInvolvement(workspace, 'session-1')).toEqual([])
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('resumes the newest interrupted run without cancelling the other', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const older = interruptedReview(workspace, 1_000)
      const newer = interruptedReview(workspace, 2_000)
      await writeRun(workspace, older, auth)
      await writeRun(workspace, newer, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      expect(record.runId).toBe(newer.id)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.find((entry) => entry.id === older.id)?.status).toBe('interrupted')
      expect(host.activations).toHaveLength(1)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('keeps the nested live thread over a stale checkout when snapshot preparation fails', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const nested = join(workspace, 'nested')
    await mkdir(nested, { recursive: true })
    const unitKey = 'review:auth:section:1'
    const durable = join(workspace, '.dsh', 'workflows', 'review-threads.json')
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    await writeFile(
      durable,
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-leftover', sequence: 2 }],
      }),
      'utf8',
    )
    // A stale checkout from an earlier attempt: its lease is at sequence 2 and
    // holds a different thread. It must survive preparation failure and then
    // fail cleanup because the live settlement advances the sequence first.
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = interruptedReview(workspace)
    await writeRun(workspace, run, auth)
    const stale = join(workspace, '.dsh', 'workflows', 'snapshots', reviewSnapshotName(unitKey))
    await mkdir(join(stale, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(stale, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-stale', cwd: stale, sandbox: 'read-only' }],
      }),
      'utf8',
    )
    await writeFile(
      `${stale}.lease`,
      JSON.stringify({
        key: unitKey,
        owner: run.id,
        sequence: 2,
        expiresAt: Date.now() + 3_600_000,
        worktree: stale,
      }),
      'utf8',
    )
    // Fail preparation before it can discard the stale checkout: .dsh is no
    // longer ignored and its exclude file cannot be written. The nested live
    // cwd stays a git-ignored output path so its provider map is not reviewed
    // input.
    await writeFile(join(workspace, '.gitignore'), 'nested/\n', 'utf8')
    await rm(join(workspace, '.git', 'info', 'exclude'), { force: true })
    await mkdir(join(workspace, '.git', 'info', 'exclude'), { recursive: true })
    let seenCwd: string | undefined
    const host = resumeHost(workspace, {
      liveCwd: nested,
      onActivation: async (cwd) => {
        seenCwd = cwd
        if (cwd === undefined) return
        await mkdir(join(cwd, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          join(cwd, '.dsh', 'delegation', 'codex-review-threads.json'),
          JSON.stringify({
            version: 1,
            threads: [{ key: unitKey, threadId: 'thread-live', cwd, sandbox: 'read-only' }],
          }),
          'utf8',
        )
      },
    })
    try {
      const mergeSpy = vi.spyOn(reviewSnapshot, 'mergeReviewThread')
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
      expect(record).toMatchObject({
        verdict: 'PASS',
        threadId: 'thread-live',
        threadReuse: 'inferred',
      })
      // The scheduler's own owner-checked cleanup removes the stale checkout
      // after the settlement; its lease sequence (2) must be below the durable
      // sequence (3), so the live thread survives.
      await waitForPathGone(stale)
      expect(mergeSpy).toHaveBeenCalledWith(workspace, unitKey, nested, 2, expect.any(String))
      mergeSpy.mockRestore()
      const map = JSON.parse(await readFile(durable, 'utf8')) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      const entry = map.threads.find((candidate) => candidate.key === unitKey)
      expect(entry?.threadId).toBe('thread-live')
      expect(entry?.sequence).toBe(3)
      expect(seenCwd).toBe(nested)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('creates a fresh run when the only candidate moved before the close', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const moved = setRunStatus(interruptedReview(workspace), 'cancelled', 2_500, 'user cancelled')
      await writeRun(workspace, moved, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      expect(record.runId).not.toBe(moved.id)
      expect(host.activations).toHaveLength(1)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.map((entry) => entry.id)).toContain(moved.id)
      expect(runs.find((entry) => entry.id === record.runId)?.definition.id).toBe('task-review')
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('starts a fresh run when the interrupted candidate recorded another store', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const foreignStore: WorkflowRun = {
        ...interruptedReview(workspace),
        reviewRule: 'other-review',
        reviewStore: 'other-review',
      }
      await writeRun(workspace, foreignStore, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      // The candidate belongs to another store: it is not resumed, and the
      // published verdict names the fresh run.
      expect(record.runId).not.toBe(foreignStore.id)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.find((entry) => entry.id === foreignStore.id)?.status).toBe('interrupted')
      expect(host.activations).toHaveLength(1)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)
})

describe('policy refusal admission and operator recovery', () => {
  it('blocks repeated model starts and direct resume and retires a pending explicit retry', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const host = resumeHost(workspace)
    try {
      const publisher = publishingSpecRun(workspace)
      await writeRun(workspace, publisher, auth)
      const { recordPath } = await writeSpecPolicyRefusal(workspace, publisher.id)
      const before = await readFile(join(workspace, recordPath), 'utf8')
      const pending = interruptedExplicitSpec(workspace)
      await writeRun(workspace, pending, auth)
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })

      const refused = await startWorkflows(host, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      expect(refused.status).toBe('failed')
      expect(refused.reason).toContain('CYBER_POLICY')
      expect(refused.reason).toContain('/workflows retry-policy')
      expect(host.activations).toHaveLength(0)
      const retired = await readAuthenticatedRun(workspace, pending.id, auth)
      expect(retired?.status).toBe('interrupted')
      expect(retired?.context.explicitReviewConsumed).toBe(true)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)

      const resumed = await runCommand(host, ` resume ${pending.id}`)
      expect(resumed.kind).toBe('error')
      expect(resumed.text).toContain('/workflows retry-policy')
      expect(host.activations).toHaveLength(0)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)

      const toolResume = await startWorkflows(host, { action: 'resume', runId: pending.id })
      expect(toolResume.status).toBe('failed')
      expect(toolResume.reason).toContain('CYBER_POLICY')
      expect(host.activations).toHaveLength(0)
    } finally {
      host.dispose()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('confirms one operator recovery, settles a transient attempt once, and requires fresh confirmation', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const asked: unknown[] = []
    const host = resumeHost(workspace, {
      outcome: 'diagnostic-free',
      questions: {
        ask: async (request: unknown) => {
          asked.push(request)
          return await yesToQuestions()(request)
        },
      },
    })
    try {
      const publisher = publishingSpecRun(workspace)
      await writeRun(workspace, publisher, auth)
      const { digest, recordPath } = await writeSpecPolicyRefusal(workspace, publisher.id)
      const before = await readFile(join(workspace, recordPath), 'utf8')
      apply(host.ctx as never, {
        reviewers: {
          codex: { provider: 'codex-subagent', fallback: 'flash' },
          flash: { provider: 'codex-subagent' },
        },
      })

      const result = await runCommand(host, ` retry-policy ${publisher.id}`)
      expect(result.kind).toBe('success')
      expect(result.text).toContain('policy recovery')
      expect(asked).toHaveLength(1)
      expect(JSON.stringify(asked[0])).toContain('CYBER_POLICY')
      expect(JSON.stringify(asked[0])).toContain(digest)
      await waitFor(async () => host.activations.length === 1)
      await waitFor(async () => {
        const runs = await listAuthenticatedRuns(workspace, auth)
        return runs.some((run) => run.id !== publisher.id && run.status === 'failed')
      })
      const runs = await listAuthenticatedRuns(workspace, auth)
      const recovery = runs.find((run) => run.id !== publisher.id)
      expect(recovery?.status).toBe('failed')
      expect(recovery?.steps[0]?.state).toBe('failed')
      expect(recovery?.steps[0]?.failureClass).toBe('provider-not-started')
      expect(recovery?.steps[0]?.attempts).toBe(1)
      expect(recovery?.context.explicitReviewConsumed).toBe(true)
      expect(host.activations).toHaveLength(1)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)

      const repeated = await startWorkflows(host, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      expect(repeated.status).toBe('failed')
      expect(repeated.reason).toContain('CYBER_POLICY')
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(host.activations).toHaveLength(1)

      // A further activation requires a new host confirmation.
      const again = await runCommand(host, ` retry-policy ${publisher.id}`)
      expect(again.kind).toBe('success')
      await waitFor(async () => host.activations.length === 2)
      await waitFor(async () => {
        const listed = await listAuthenticatedRuns(workspace, auth)
        return listed.filter((run) => run.status === 'failed').length >= 2
      })
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(host.activations).toHaveLength(2)
      expect(asked).toHaveLength(2)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)
    } finally {
      host.dispose()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('rejects missing, negative, and stale confirmations without dispatch', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const publisher = publishingSpecRun(workspace)
    await writeRun(workspace, publisher, auth)
    const { recordPath } = await writeSpecPolicyRefusal(workspace, publisher.id)
    const before = await readFile(join(workspace, recordPath), 'utf8')

    const missing = resumeHost(workspace)
    apply(missing.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    try {
      const refused = await runCommand(missing, ` retry-policy ${publisher.id}`)
      expect(refused.kind).toBe('error')
      expect(refused.text).toContain('not confirmed')
      expect(missing.activations).toHaveLength(0)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)
    } finally {
      missing.dispose()
    }

    const negative = resumeHost(workspace, {
      questions: {
        ask: async (request: unknown) => {
          const questions =
            (request as { readonly questions?: ReadonlyArray<{ readonly id?: unknown }> })
              .questions ?? []
          return {
            answers: questions.map((question) => ({
              id: String(question.id ?? ''),
              selected: ['no'],
            })),
          }
        },
      },
    })
    apply(negative.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    try {
      const refused = await runCommand(negative, ` retry-policy ${publisher.id}`)
      expect(refused.kind).toBe('error')
      expect(refused.text).toContain('not confirmed')
      expect(negative.activations).toHaveLength(0)
    } finally {
      negative.dispose()
    }

    const stale = resumeHost(workspace, {
      questions: {
        ask: async (request: unknown) => {
          await writeFile(
            join(workspace, 'openspec', 'changes', 'auth', 'proposal.md'),
            '# Proposal changed while answering\n',
            'utf8',
          )
          return await yesToQuestions()(request)
        },
      },
    })
    apply(stale.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    try {
      const refused = await runCommand(stale, ` retry-policy ${publisher.id}`)
      expect(refused.kind).toBe('error')
      expect(refused.text).toContain('reviewed inputs changed')
      expect(stale.activations).toHaveLength(0)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)
    } finally {
      stale.dispose()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('invalidates an operator authorization on host restart and never replays it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const publisher = publishingSpecRun(workspace)
    await writeRun(workspace, publisher, auth)
    const { recordPath } = await writeSpecPolicyRefusal(workspace, publisher.id)
    const before = await readFile(join(workspace, recordPath), 'utf8')
    const questions = {
      ask: yesToQuestions(),
    }
    const first = resumeHost(workspace, { delayed: true, questions })
    apply(first.ctx as never, {
      reviewers: {
        codex: { provider: 'codex-subagent', fallback: 'flash' },
        flash: { provider: 'codex-subagent' },
      },
    })
    let confirmed: string
    try {
      const result = await runCommand(first, ` retry-policy ${publisher.id}`)
      expect(result.kind).toBe('success')
      await waitFor(async () => first.activations.length === 1)
      const listed = await listAuthenticatedRuns(workspace, auth)
      const recovery = listed.find((run) => run.id !== publisher.id)
      if (recovery === undefined) throw new Error('the confirmed recovery run was not persisted')
      confirmed = recovery.id
    } finally {
      first.dispose()
    }

    const second = resumeHost(workspace, { questions })
    apply(second.ctx as never, {
      reviewers: {
        codex: { provider: 'codex-subagent', fallback: 'flash' },
        flash: { provider: 'codex-subagent' },
      },
    })
    try {
      const refused = await startWorkflows(second, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      expect(refused.status).toBe('failed')
      expect(refused.reason).toContain('CYBER_POLICY')
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(second.activations).toHaveLength(0)
      const interrupted = await readAuthenticatedRun(workspace, confirmed, auth)
      expect(interrupted?.status).toBe('interrupted')
      expect(interrupted?.context.explicitReviewConsumed).toBe(true)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)
    } finally {
      second.dispose()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('reconciles the refusal and retires explicit retries on recovery, and keeps B’s published PASS', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const publisher = publishingSpecRun(workspace)
    await writeRun(workspace, publisher, auth)
    const { recordPath } = await writeSpecPolicyRefusal(workspace, publisher.id)
    const before = await readFile(join(workspace, recordPath), 'utf8')
    const pending = interruptedExplicitSpec(workspace)
    await writeRun(workspace, pending, auth)
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await runCommand(host, ' status')
      await waitFor(async () => {
        const run = await readAuthenticatedRun(workspace, publisher.id, auth)
        return run?.status === 'blocked'
      })
      const reconciled = await readAuthenticatedRun(workspace, publisher.id, auth)
      expect(reconciled?.steps[0]?.state).toBe('blocked')
      expect(reconciled?.steps[0]?.failureClass).toBe('permission')
      expect(reconciled?.steps[0]?.reason).toContain('CYBER_POLICY')
      expect(reconciled?.steps[0]?.reason).toContain('/workflows retry-policy')
      const retired = await readAuthenticatedRun(workspace, pending.id, auth)
      expect(retired?.context.explicitReviewConsumed).toBe(true)
      expect(await readFile(join(workspace, recordPath), 'utf8')).toBe(before)
      expect(host.activations).toHaveLength(0)
    } finally {
      host.dispose()
    }

    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the test change digest is unavailable')
    const published = publishingSpecRun(workspace)
    await writeRun(workspace, published, auth)
    const written = await writeLocalReviewRecord(workspace, {
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      runId: published.id,
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    const second = resumeHost(workspace)
    try {
      apply(second.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await runCommand(second, ' status')
      await waitFor(async () => {
        const run = await readAuthenticatedRun(workspace, published.id, auth)
        return run?.status === 'completed'
      })
      const completed = await readAuthenticatedRun(workspace, published.id, auth)
      expect(completed?.steps[0]?.state).toBe('done')
      const record = JSON.parse(await readFile(join(workspace, recordPath), 'utf8')) as ReviewRecord
      expect(record.verdict).toBe('PASS')
      expect(record.runId).toBe(published.id)
      expect(second.activations).toHaveLength(0)
    } finally {
      second.dispose()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('preserves FINDINGS and verifies recovery after an exceptional first CYBER_POLICY refusal', {
    retry: 3,
    timeout: 120_000,
  }, async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    await writeCanonicalApprovalHook(workspace)
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the test change digest is unavailable')
    const written = await writeLocalReviewRecord(workspace, {
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest,
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P0',
          class: 'state-persistence',
          title: 'Lost state',
          evidence: 'the state is lost',
          fix: 'repair the state',
        },
      ],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    const recordRelative = localReviewRecordPath({
      definition: 'spec-review',
      change: 'auth',
      scope: 'whole',
      phase: 'spec',
    })
    const recordFile = join(workspace, recordRelative)
    const before = await readFile(recordFile, 'utf8')
    const asked: unknown[] = []
    const questions = {
      ask: async (request: unknown) => {
        asked.push(request)
        return await yesToQuestions()(request)
      },
    }
    const first = resumeHost(workspace, { outcome: 'CYBER_POLICY', questions })
    let refusedRunId = ''
    try {
      apply(first.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await startWorkflows(first, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
        requestOwnerOverride: true,
      })
      await waitFor(async () => {
        const runs = await listAuthenticatedRuns(workspace, auth)
        return (
          first.activations.length === 1 &&
          runs.some((run) => run.steps.some((step) => step.policyRefusal !== undefined))
        )
      })
      const runs = await listAuthenticatedRuns(workspace, auth)
      const refusalRun = runs.find((run) =>
        run.steps.some((step) => step.policyRefusal !== undefined),
      )
      if (refusalRun === undefined) throw new Error('the refusal run was not persisted')
      refusedRunId = refusalRun.id
      expect(refusalRun.status).toBe('failed')
      const refusedStep = refusalRun.steps.find((step) => step.id === 'review')
      expect(refusedStep?.state).toBe('failed')
      expect(refusedStep?.failureClass).toBe('permission')
      expect(refusedStep?.attempts).toBe(1)
      expect(refusedStep?.policyRefusal).toMatchObject({
        code: 'CYBER_POLICY',
        reviewer: 'codex',
        attempts: 1,
        digest,
        recordPath: recordRelative,
        recordDigest: (JSON.parse(before) as ReviewRecord).digest,
      })
      expect(refusedStep?.policyRefusal?.error).toMatch(/^CYBER_POLICY: /u)
      expect(asked.length).toBeGreaterThanOrEqual(1)
      expect(await readFile(recordFile, 'utf8')).toBe(before)
      expect((JSON.parse(await readFile(recordFile, 'utf8')) as ReviewRecord).verdict).toBe(
        'FINDINGS',
      )
    } finally {
      first.dispose()
    }
    const second = resumeHost(workspace, { questions })
    try {
      apply(second.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const ordinary = await startWorkflows(second, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
      })
      expect(ordinary.status).toBe('failed')
      expect(ordinary.reason ?? '').toContain('CYBER_POLICY')
      expect(ordinary.reason ?? '').toContain('/workflows retry-policy')
      expect(second.activations).toHaveLength(0)
      const exceptional = await startWorkflows(second, {
        action: 'start',
        definitionId: 'spec-review',
        change: 'auth',
        requestOwnerOverride: true,
      })
      expect(exceptional.status).toBe('failed')
      expect(exceptional.reason ?? '').toContain('CYBER_POLICY')
      expect(second.activations).toHaveLength(0)
      expect(await readFile(recordFile, 'utf8')).toBe(before)
      const questionCount = asked.length
      const recovery = await runCommand(second, ` retry-policy ${refusedRunId}`)
      expect(recovery.kind).toBe('success')
      expect(asked.length).toBe(questionCount + 1)
      expect(JSON.stringify(asked.at(-1))).toContain('CYBER_POLICY')
      expect(JSON.stringify(asked.at(-1))).toContain(refusedRunId)
      await waitFor(async () => second.activations.length === 1)
      await waitFor(async () => {
        const text = await readFile(recordFile, 'utf8').catch(() => undefined)
        return text !== undefined && (JSON.parse(text) as ReviewRecord).verdict === 'PASS'
      })
      expect((JSON.parse(await readFile(recordFile, 'utf8')) as ReviewRecord).verdict).toBe('PASS')
      expect(second.activations).toHaveLength(1)
    } finally {
      second.dispose()
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  })
})
