import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeliveryFact } from '../src/host/delivery-record.ts'
import {
  type CanonicalAdmission,
  collectPlanInputs,
  hashPlanInputs,
} from '../src/host/review-admission.ts'
import type { GateChunk, OverlayStorage, PersistedOverlay } from '../src/host/review-gate.ts'
import { createFileOverlayStorage, GATE_NOTICES, ReviewGate } from '../src/host/review-gate.ts'

const runtimeMocks = vi.hoisted(() => ({ instances: [] as Array<Record<string, unknown>> }))
const childProcessMock = vi.hoisted(() => ({
  holdGit: false,
  heldCalls: [] as Array<() => void>,
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: ((...args: unknown[]) => {
      const run = (): unknown => (actual.execFile as (...input: unknown[]) => unknown)(...args)
      if (childProcessMock.holdGit && args[0] === 'git') {
        childProcessMock.heldCalls.push(() => {
          run()
        })
        return undefined
      }
      return run()
    }) as typeof actual.execFile,
  }
})

vi.mock('../src/host/runtime.ts', () => {
  class OpenSpecRuntimeError extends Error {
    readonly phase = 'unavailable'
  }
  class OpenSpecRuntimeManager {
    readonly options: Record<string, unknown>
    readonly updateIntervalHours: number
    disposed = false
    constructor(options: Record<string, unknown>) {
      this.options = options
      this.updateIntervalHours =
        typeof options.updateIntervalHours === 'number' ? options.updateIntervalHours : 24
      runtimeMocks.instances.push(this as unknown as Record<string, unknown>)
    }
    start(): Promise<void> {
      return Promise.resolve()
    }
    refresh(): Promise<undefined> {
      return Promise.resolve(undefined)
    }
    status(): Record<string, unknown> {
      return {
        phase: 'unavailable',
        autoInstall: this.options.autoInstall ?? true,
        updateIntervalHours: this.updateIntervalHours,
        exposure: 'inactive',
      }
    }
    onChange(_listener: () => void): () => void {
      return () => {}
    }
    selectionNow(): undefined {
      return undefined
    }
    dispose(): void {
      this.disposed = true
    }
  }
  return { OpenSpecRuntimeError, OpenSpecRuntimeManager }
})

import { apply } from '../src/host/index.ts'

const pending: CanonicalAdmission = { state: 'pending', reason: 'review pending' }
const findings: CanonicalAdmission = {
  state: 'findings',
  reason: 'blocking review findings remain',
  reviewer: 'Codex',
}
const pass: CanonicalAdmission = {
  state: 'pass',
  reason: 'current independent review PASS',
  reviewer: 'Codex',
  reviewedCommit: 'abcdef1',
}
const reviewArgs = {
  description: 'Spec review',
  name: 'spec-reviewer',
  prompt:
    'Fresh read-only reviewer: run independent spec review and return verdict PASS or FINDINGS.',
}
const claudeReviewArgs = {
  description: 'Spec review',
  name: 'spec-reviewer-claude',
  prompt:
    'Fresh read-only reviewer: run independent spec review and return verdict PASS or FINDINGS.',
}
const genericArgs = {
  description: 'Research contracts',
  name: 'researcher',
  prompt: 'Research the runtime contracts and report results.',
}

const temporary: string[] = []
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-gate-'))
  temporary.push(root)
  return root
}
function makeWorkspace(changes = ['change-a', 'change-b']): string {
  const root = makeRoot()
  for (const change of changes) {
    mkdirSync(join(root, 'openspec', 'changes', change, 'specs', 'cap'), { recursive: true })
    writeFileSync(
      join(root, 'openspec', 'changes', change, '.openspec.yaml'),
      'schema: spec-driven\n',
    )
  }
  return root
}
function makeGate(
  states: Record<string, CanonicalAdmission>,
  options: {
    evaluate?: (workspace: string, change: string) => Promise<CanonicalAdmission>
    callable?: (sessionId: string, tool: string) => boolean
    workspace?: string
    overlayStorage?: OverlayStorage
    delivery?: DeliveryFact | ((workspace: string, change: string) => Promise<DeliveryFact>)
  } = {},
) {
  const workspace = options.workspace ?? makeWorkspace()
  const delivery = options.delivery
  return new ReviewGate({
    workspaceOf: () => workspace,
    changesOf: () => ['change-a', 'change-b'],
    evaluateCanonical: options.evaluate ?? (async (_ws, change) => states[change] ?? pending),
    isReviewerCallable: options.callable ?? (() => true),
    ...(delivery === undefined
      ? {}
      : {
          deliveryOf: async (workspace: string, change: string) =>
            typeof delivery === 'function' ? delivery(workspace, change) : delivery,
        }),
    ...(options.overlayStorage === undefined ? {} : { overlayStorage: options.overlayStorage }),
  })
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function textChunks(text: string, finishKind = 'stop'): GateChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: finishKind } },
  ]
}

function reasoningChunks(text: string): GateChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'reasoning' } },
  ]
}

function toolChunks(text: string, toolName = 'subagent_codex'): GateChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: 'call-1', name: toolName, argumentsDelta: '{}' },
    { type: 'block-end', index: 1, block: { type: 'tool-call' } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

async function collect(iterable: AsyncIterable<GateChunk>): Promise<GateChunk[]> {
  const out: GateChunk[] = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

function emittedText(chunks: readonly GateChunk[]): string {
  return chunks
    .filter((chunk) => chunk.type === 'text-delta' && typeof chunk.text === 'string')
    .map((chunk) => chunk.text as string)
    .join('')
}

function finishReason(chunks: readonly GateChunk[]): string | undefined {
  const finish = chunks.find((chunk) => chunk.type === 'finish')
  if (finish === undefined) return undefined
  const reason = finish.reason as { readonly kind?: unknown } | undefined
  return typeof reason?.kind === 'string' ? reason.kind : undefined
}

function stream(
  gate: ReviewGate,
  sessionId: string,
  source: () => AsyncIterable<GateChunk>,
  options: { purpose?: string; signal?: AbortSignal } = {},
) {
  return gate.stream(
    {
      sessionId,
      ...(options.purpose === undefined ? {} : { purpose: options.purpose }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    source,
  )
}

const allow = async () => ({ kind: 'allow' })

interface HostAgent {
  readonly id: string
  readonly events: unknown[]
  readonly steerMessages: unknown[]
  steer(message: unknown): void
  readonly session: {
    readonly header?: Readonly<Record<string, unknown>>
    readonly snapshotEvents: () => readonly unknown[]
  }
}

function hostAgent(
  id: string,
  header: Readonly<Record<string, unknown>> | undefined,
  initial: readonly unknown[] = [],
): HostAgent {
  const events = [...initial]
  const steerMessages: unknown[] = []
  return {
    id,
    events,
    steerMessages,
    steer(message: unknown) {
      steerMessages.push(message)
    },
    session: {
      ...(header === undefined ? {} : { header }),
      snapshotEvents: () => events,
    },
  }
}

function hostHarness(
  workspace: string,
  agents: Map<string, HostAgent>,
  workspaces?: ReadonlyMap<string, string>,
) {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const cleanups: Array<() => void> = []
  const routes: unknown[] = []
  const services: Record<string, unknown> = {
    agents: {
      get: (id: string) => agents.get(id),
      list: () => [...agents.values()],
    },
    tools: {
      get: (name: string, scope?: unknown) =>
        scope !== undefined &&
        (name === 'subagent_codex' || name === 'subagent_claude_code' || name === 'subagent')
          ? {}
          : undefined,
    },
    workingDirectory: {
      get: (session: unknown) => {
        if (workspaces !== undefined) {
          for (const [id, agent] of agents) {
            if (agent.session === session) {
              const mapped = workspaces.get(id)
              if (mapped !== undefined) return mapped
            }
          }
        }
        return workspace
      },
    },
    connection: {
      fetch: {
        register: (route: unknown) => {
          routes.push(route)
          return () => {}
        },
      },
    },
  }
  const ctx = {
    get: (name: string) => services[name],
    on: (event: string, listener: (...args: unknown[]) => unknown) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        const index = current.indexOf(listener)
        if (index >= 0) current.splice(index, 1)
      }
    },
    effect: (callback: () => unknown) => {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => void)
      return cleanup
    },
    inject: (_deps: readonly string[], callback: (scope: unknown) => void) => {
      callback(ctx)
      return () => {}
    },
    provide: () => {},
    logger: { warn: () => {} },
  }
  apply(ctx as never, { autoInstall: false, cacheDir: join(workspace, '.cache') })
  const emit = async (event: string, ...args: unknown[]): Promise<void> => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      await listener(...(args as never[]))
    }
  }
  const publish = (event: string, ...args: unknown[]): void => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      void Promise.resolve(listener(...(args as never[]))).catch(() => {})
    }
  }
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  const preStep = async (agent: HostAgent, text: string): Promise<void> => {
    agent.events.push({
      type: 'user/message',
      data: { content: [{ type: 'text', text }] },
    })
    await emit(
      'agent/pre-step',
      { agent, messages: [{ content: [{ type: 'text', text }] }] },
      async () => ({ kind: 'enter', messages: [] }),
    )
  }
  const preTool = async (
    agentId: string,
    name: string,
    args: unknown,
  ): Promise<{ readonly kind: string; readonly reason?: string }> => {
    const listener = listeners.get('tools/pre-execute')?.[0]
    if (listener === undefined) throw new Error('missing tools/pre-execute listener')
    return (await listener({ agent: { id: agentId }, name, arguments: args }, allow)) as {
      readonly kind: string
      readonly reason?: string
    }
  }
  const stream = (
    sessionId: string,
    source: () => AsyncIterable<GateChunk>,
    signal?: AbortSignal,
  ): AsyncIterable<GateChunk> => {
    const listener = listeners.get('llm/stream')?.[0]
    if (listener === undefined) throw new Error('missing llm/stream listener')
    return listener(
      { sessionId, ...(signal === undefined ? {} : { signal }) },
      source,
    ) as AsyncIterable<GateChunk>
  }
  return {
    listeners,
    routes,
    preStep,
    preTool,
    stream,
    emit,
    publish,
    flush,
    unload: () => {
      for (const cleanup of cleanups.splice(0)) cleanup()
    },
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function realWorkspace(changeName = 'change-a'): { root: string; changeDir: string; commit: string } {
  const root = makeRoot()
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'user.name', 'Test')
  const changeDir = join(root, 'openspec', 'changes', changeName)
  mkdirSync(join(changeDir, 'specs', 'cap'), { recursive: true })
  writeFileSync(join(changeDir, '.openspec.yaml'), 'schema: spec-driven\n')
  writeFileSync(join(changeDir, 'proposal.md'), '# Proposal\n\nPlan for change-a.\n')
  writeFileSync(join(changeDir, 'design.md'), '# Design\n')
  writeFileSync(join(changeDir, 'tasks.md'), '- [ ] 1.1 Do work\n- [ ] 1.2 Finish\n')
  writeFileSync(join(changeDir, 'specs', 'cap', 'spec.md'), '# Delta\n')
  writeFileSync(join(root, 'src.ts'), 'export const value = 1\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'plan')
  const commit = git(root, 'rev-parse', 'HEAD')
  return { root, changeDir, commit }
}

async function writeReviewRecord(
  root: string,
  changeDir: string,
  reviewedCommit: string,
  verdict: 'PASS' | 'FINDINGS' = 'PASS',
): Promise<string> {
  const collection = await collectPlanInputs(changeDir)
  const digest = hashPlanInputs(collection.files)
  const reviews = join(changeDir, 'reviews')
  mkdirSync(reviews, { recursive: true })
  writeFileSync(
    join(reviews, 'spec-review.md'),
    [
      '# Spec Review',
      '',
      '- **Reviewer**: Codex',
      '- **Session**: fresh-session',
      `- **Reviewed Commit**: ${reviewedCommit}`,
      `- **Verdict**: ${verdict}`,
      ...(verdict === 'FINDINGS' ? ['- **Findings**: blocking issue'] : []),
      '',
    ].join('\n'),
  )
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'review')
  return digest
}

describe('binding and roles', () => {
  it('keeps Explore unbound and answers normally before consent', async () => {
    const gate = makeGate({})
    gate.observeText(
      'explore',
      '/openspec-explore explain openspec-propose and change-a; create nothing yet',
    )
    expect(gate.specFlow('explore')).toBe(true)
    expect(gate.binding('explore')).toBeUndefined()
    expect(gate.mode('explore')).toBe('explore')
    gate.observeToolIntent('explore', 'read', {
      file_path: join(makeWorkspace(), 'openspec', 'changes', 'change-a', 'proposal.md'),
    })
    expect(gate.binding('explore')).toBeUndefined()
    const output = await collect(
      stream(gate, 'explore', async function* () {
        yield* textChunks('Уточняю задачу')
      }),
    )
    expect(emittedText(output)).toBe('Уточняю задачу')

    gate.observeToolIntent('explore', 'skill', { name: 'openspec-explore' })
    expect(gate.binding('explore')).toBeUndefined()
    gate.observeToolIntent('explore', 'skill', { name: 'openspec-propose' })
    expect(gate.binding('explore')).toMatchObject({ pendingNewChange: true, role: 'author' })
    expect(gate.mode('explore')).toBe('plan')
  })

  it('binds Propose before the first generation and withholds its plan text', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeText('propose', '/openspec-propose')
    expect(gate.binding('propose')).toMatchObject({ pendingNewChange: true, role: 'author' })
    const output = await collect(
      stream(gate, 'propose', async function* () {
        yield* toolChunks('готовый план', 'write')
      }),
    )
    expect(
      output.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'готовый план'),
    ).toBe(false)
    expect(output.some((chunk) => chunk.type === 'tool-call-delta')).toBe(true)
    await gate.observeToolResult(
      {
        agent: { id: 'propose' },
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/proposal.md' },
      },
      { isError: false },
    )
    expect(gate.binding('propose')).toMatchObject({ change: 'change-a', pendingNewChange: false })
  })

  it('clears a previous change admission when a new Propose starts', async () => {
    const gate = makeGate({ 'change-a': pass })
    gate.observeText('s', '/openspec-apply-change change-a')
    expect(
      emittedText(
        await collect(
          stream(gate, 's', async function* () {
            yield* textChunks('ответ по старому PASS')
          }),
        ),
      ),
    ).toBe('ответ по старому PASS')
    gate.observeText('s', '/openspec-propose')
    expect(gate.binding('s')).toMatchObject({ pendingNewChange: true })
    expect(gate.binding('s')?.change).toBeUndefined()
    const output = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('новый план')
      }),
    )
    expect(emittedText(output)).not.toContain('новый план')
    expect(emittedText(output)).toContain('Полный план')
    expect(
      (
        await gate.preTool(
          { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
          allow,
        )
      ).kind,
    ).toBe('deny')

    gate.observeToolIntent('s', 'skill', { name: 'openspec-apply-change' })
    gate.observeText('s', '/openspec-apply-change change-a')
    expect(gate.binding('s')?.change).toBe('change-a')
    gate.observeToolIntent('s', 'skill', { name: 'openspec-propose' })
    expect(gate.binding('s')?.change).toBeUndefined()
    expect(gate.binding('s')?.pendingNewChange).toBe(true)
  })

  it('does not restore an old PASS from the worktree when Propose is steered', async () => {
    const root = makeRoot()
    const worktree = join(root, '.agents', 'worktrees', 'change-a')
    mkdirSync(join(worktree, 'openspec', 'changes', 'change-a'), { recursive: true })
    writeFileSync(
      join(worktree, 'openspec', 'changes', 'change-a', '.openspec.yaml'),
      'schema: spec-driven\n',
    )
    const gate = makeGate({ 'change-a': pass }, { workspace: worktree })
    gate.observeText('s', '/openspec-apply-change change-a')
    expect(gate.binding('s')?.change).toBe('change-a')
    gate.observeText('s', '/openspec-propose')
    expect(gate.binding('s')).toMatchObject({ pendingNewChange: true })
    expect(gate.binding('s')?.change).toBeUndefined()
    gate.observeText('s', GATE_NOTICES.incomplete)
    expect(gate.binding('s')?.change).toBeUndefined()
    expect(gate.binding('s')?.pendingNewChange).toBe(true)
    gate.observePreStep({
      agent: { id: 's' },
      messages: [{ content: [{ type: 'text', text: 'change-a' }] }],
    })
    expect(gate.binding('s')?.change).toBeUndefined()
    const output = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('новый план')
      }),
    )
    expect(emittedText(output)).not.toContain('новый план')
    expect(emittedText(output)).toContain('Полный план')
    expect(
      (
        await gate.preTool(
          { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
          allow,
        )
      ).kind,
    ).toBe('deny')
  })

  it('binds a read of an existing change before a later source edit', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeToolIntent('reader', 'read', { file_path: 'openspec/changes/change-a/proposal.md' })
    expect(gate.binding('reader')).toMatchObject({ change: 'change-a' })
    const denied = await gate.preTool(
      { agent: { id: 'reader' }, name: 'write', arguments: { file_path: 'src/index.ts' } },
      allow,
    )
    expect(denied.kind).toBe('deny')
    expect(denied.reason).toContain('spec review has not passed')
  })

  it('keeps an explicit change binding against a single-match worktree and isolates two authors', async () => {
    const root = makeRoot()
    const worktree = join(root, '.agents', 'worktrees', 'change-a')
    for (const change of ['change-a', 'change-b']) {
      mkdirSync(join(worktree, 'openspec', 'changes', change), { recursive: true })
      writeFileSync(
        join(worktree, 'openspec', 'changes', change, '.openspec.yaml'),
        'schema: spec-driven\n',
      )
    }
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending, 'change-b': pass }
    const gate = makeGate(states, { workspace: worktree })
    gate.observeText('a', '/openspec-apply-change change-b')
    expect(gate.binding('a')?.change).toBe('change-b')
    gate.observePreStep({ agent: { id: 'a' }, messages: [] })
    expect(gate.binding('a')?.change).toBe('change-b')

    gate.observeText('b', 'Продолжай change-b')
    expect(gate.binding('b')?.change).toBe('change-b')
    gate.observeText('c', '/openspec-apply-change change-a')
    expect(gate.binding('c')?.change).toBe('change-a')
    const outputA = await collect(
      stream(gate, 'c', async function* () {
        yield* textChunks('текст A')
      }),
    )
    const outputB = await collect(
      stream(gate, 'a', async function* () {
        yield* textChunks('текст B')
      }),
    )
    expect(emittedText(outputA)).not.toContain('текст A')
    expect(emittedText(outputA)).toContain('Независимое ревью')
    expect(emittedText(outputA)).toContain('subagent_codex')
    expect(emittedText(outputB)).toContain('текст B')
  })

  it('keeps a reviewer child read-only and its pre-step messages from changing the role', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeText('parent', '/openspec-apply-change change-a')
    expect(
      await gate.preTool(
        { agent: { id: 'parent' }, name: 'subagent_codex', arguments: reviewArgs },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
    gate.observeSubagentStart({
      id: 'reviewer',
      parentSessionId: 'parent',
      provider: 'codex',
      label: 'Spec review',
      name: 'spec-reviewer',
    })
    expect(gate.binding('reviewer')).toMatchObject({ role: 'reviewer', interactive: false })
    gate.observePreStep({
      agent: { id: 'reviewer' },
      messages: [{ content: [{ type: 'text', text: '/openspec-apply-change change-a' }] }],
    })
    expect(gate.binding('reviewer')).toMatchObject({
      change: 'change-a',
      role: 'reviewer',
      interactive: false,
    })
    const reviewOutput = await collect(
      stream(gate, 'reviewer', async function* () {
        yield* textChunks('PASS verdict')
      }),
    )
    expect(emittedText(reviewOutput)).toContain('PASS verdict')
    const reviewerDenied = await gate.preTool(
      {
        agent: { id: 'reviewer' },
        name: 'edit',
        arguments: { file_path: 'openspec/changes/change-a/proposal.md' },
      },
      allow,
    )
    expect(reviewerDenied.kind).toBe('deny')
    expect(reviewerDenied.reason).toContain('read-only')
    const duplicate = await gate.preTool(
      { agent: { id: 'parent' }, name: 'subagent_codex', arguments: reviewArgs },
      allow,
    )
    expect(duplicate.kind).toBe('deny')
    expect(duplicate.reason).toContain('already in progress')
  })

  it('treats a generic delegated child as an implementer and allows it on an incomplete plan', async () => {
    const gate = makeGate({ 'change-a': { state: 'incomplete', reason: 'missing' } })
    gate.observeText('parent', '/openspec-apply-change change-a')
    expect(
      await gate.preTool(
        { agent: { id: 'parent' }, name: 'subagent', arguments: genericArgs },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    expect(
      await gate.preTool(
        { agent: { id: 'parent' }, name: 'subagent_codex', arguments: genericArgs },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    expect(
      await gate.preTool(
        {
          agent: { id: 'parent' },
          name: 'subagent',
          arguments: {
            description: 'Apply reviewer feedback',
            name: 'feedback-worker',
            prompt: 'Implement the changes requested by the spec reviewer.',
          },
        },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    for (const prompt of [
      'Implement the changes requested by the independent spec reviewer.',
      'Address the findings from the fresh lane reviewer.',
      'Fix the issues noted by the read-only integration reviewer.',
    ]) {
      expect(
        await gate.preTool(
          {
            agent: { id: 'parent' },
            name: 'subagent',
            arguments: {
              description: 'Apply feedback',
              name: 'feedback-worker',
              prompt,
            },
          },
          allow,
        ),
      ).toMatchObject({ kind: 'allow' })
    }
    expect((await gate.stateFor('parent')).overlay).toBeUndefined()
    gate.observeSubagentStart({
      id: 'worker',
      parentSessionId: 'parent',
      provider: 'spawn',
      label: 'Research contracts',
      name: 'researcher',
    })
    expect(gate.binding('worker')).toMatchObject({
      change: 'change-a',
      role: 'implementer',
      interactive: false,
    })
    const workerOutput = await collect(
      stream(gate, 'worker', async function* () {
        yield* textChunks('implementation text')
      }),
    )
    expect(emittedText(workerOutput)).toContain('implementation text')
    const workerDenied = await gate.preTool(
      { agent: { id: 'worker' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(workerDenied.kind).toBe('deny')
  })

  it('recognizes an explicit reviewer role at the start of the prompt without a review label', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeText('parent', '/openspec-apply-change change-a')
    expect(
      await gate.preTool(
        {
          agent: { id: 'parent' },
          name: 'subagent_codex',
          arguments: {
            description: 'Check plan',
            name: 'checker',
            prompt: 'Fresh read-only independent spec reviewer: inspect the plan for correctness.',
          },
        },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
  })

  it('refuses a reviewer call on an incomplete plan or pending new change', async () => {
    const gate = makeGate({})
    gate.observeText('p', '/openspec-propose')
    const pendingDenied = await gate.preTool(
      { agent: { id: 'p' }, name: 'subagent_codex', arguments: reviewArgs },
      allow,
    )
    expect(pendingDenied.kind).toBe('deny')
    expect(pendingDenied.reason).toContain('Полный план')
    const gateIncomplete = makeGate({ 'change-a': { state: 'incomplete', reason: 'missing' } })
    gateIncomplete.observeText('s', '/openspec-apply-change change-a')
    const incompleteDenied = await gateIncomplete.preTool(
      { agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs },
      allow,
    )
    expect(incompleteDenied.kind).toBe('deny')
    expect(incompleteDenied.reason).toContain('Полный план')
    expect((await gateIncomplete.stateFor('s')).overlay).toBeUndefined()
  })

  it('requires a merged current plan PR for Apply at the Host managed-write gate', async () => {
    const planOpen: DeliveryFact = {
      mode: 'record',
      record: {
        schema: 1,
        planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
      },
    }
    const gate = makeGate({ 'change-a': pass }, { delivery: planOpen })
    gate.observeText('s', '/openspec-apply-change change-a')
    const denied = await gate.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(denied.kind).toBe('deny')
    expect(denied.reason).toContain('merged plan PR')
    expect(
      await gate.preTool(
        {
          agent: { id: 's' },
          name: 'write',
          arguments: { file_path: 'openspec/changes/change-a/proposal.md' },
        },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    expect(
      await gate.preTool(
        {
          agent: { id: 's' },
          name: 'write',
          arguments: { file_path: 'openspec/changes/change-a/reviews/delivery.json' },
        },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    gate.observeSubagentStart({
      id: 'worker',
      parentSessionId: 's',
      provider: 'spawn',
      label: 'Worker',
      name: 'worker',
    })
    const workerDenied = await gate.preTool(
      { agent: { id: 'worker' }, name: 'edit', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(workerDenied.kind).toBe('deny')
    expect(workerDenied.reason).toContain('merged plan PR')

    const mismatch = makeGate(
      { 'change-a': pass },
      {
        delivery: {
          mode: 'record',
          record: {
            schema: 1,
            planPr: {
              url: 'https://github.com/o/r/pull/1',
              state: 'merged',
              mergeCommit: 'abcdef0',
            },
          },
          planMerge: 'mismatch',
        },
      },
    )
    mismatch.observeText('s', '/openspec-apply-change change-a')
    const changed = await mismatch.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(changed.kind).toBe('deny')
    expect(changed.reason).toContain('plan changed after merge')

    const unverified = makeGate(
      { 'change-a': pass },
      {
        delivery: {
          mode: 'record',
          record: {
            schema: 1,
            planPr: {
              url: 'https://github.com/o/r/pull/1',
              state: 'merged',
              mergeCommit: 'abcdef0',
            },
          },
          planMerge: 'unverified',
        },
      },
    )
    unverified.observeText('s', '/openspec-apply-change change-a')
    const unresolved = await unverified.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(unresolved.kind).toBe('deny')
    expect(unresolved.reason).toContain('verified plan PR merge commit')

    const current = makeGate(
      { 'change-a': pass },
      {
        delivery: {
          mode: 'record',
          record: {
            schema: 1,
            planPr: {
              url: 'https://github.com/o/r/pull/1',
              state: 'merged',
              mergeCommit: 'abcdef0',
            },
          },
          planMerge: 'current',
        },
      },
    )
    current.observeText('s', '/openspec-apply-change change-a')
    expect(
      await current.preTool(
        { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })

    const invalid = makeGate(
      { 'change-a': pass },
      {
        delivery: {
          mode: 'invalid',
          error: 'openspec/changes/change-a/reviews/delivery.json: schema must be 1',
        },
      },
    )
    invalid.observeText('s', '/openspec-apply-change change-a')
    const invalidDenied = await invalid.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(invalidDenied.kind).toBe('deny')
    expect(invalidDenied.reason).toContain('delivery record is invalid')
    expect(invalidDenied.reason).toContain('schema must be 1')

    const legacy = makeGate({ 'change-a': pass })
    legacy.observeText('s', '/openspec-apply-change change-a')
    expect(
      await legacy.preTool(
        { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
  })

  it('keeps stale review and overlays denied for a delegated implementer after plan merge', async () => {
    const mergedPlan: DeliveryFact = {
      mode: 'record',
      record: {
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: 'abcdef0',
        },
      },
      planMerge: 'current',
    }
    const gate = makeGate(
      { 'change-a': { state: 'stale', reason: 'plan changed' } },
      {
        delivery: mergedPlan,
      },
    )
    gate.observeText('parent', '/openspec-apply-change change-a')
    gate.observeSubagentStart({
      id: 'worker',
      parentSessionId: 'parent',
      provider: 'spawn',
      label: 'Worker',
      name: 'worker',
    })
    const denied = await gate.preTool(
      { agent: { id: 'worker' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(denied.kind).toBe('deny')
    expect(denied.reason).toContain('spec review has not passed')
    expect(
      await gate.preTool(
        {
          agent: { id: 'worker' },
          name: 'write',
          arguments: { file_path: 'openspec/changes/change-a/reviews/delivery.json' },
        },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })

    const pendingGate = makeGate({ 'change-a': pending }, { delivery: mergedPlan })
    pendingGate.observeText('s', '/openspec-apply-change change-a')
    pendingGate.transition('s', 'review-unavailable', 'change-a')
    const overlayDenied = await pendingGate.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
      allow,
    )
    expect(overlayDenied.kind).toBe('deny')
    expect(overlayDenied.reason).toContain('spec review has not passed')
    expect((await pendingGate.stateFor('s')).overlay).toBe('unavailable')
  })

  it('rebuilds from the session log and clears bindings on archive', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.rebuildFromSession({
      id: 'reloaded',
      session: {
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
          },
        ],
      },
    })
    expect(gate.binding('reloaded')?.change).toBe('change-a')
    gate.archiveChange('change-a', '2026-12-30-change-a')
    expect(gate.binding('reloaded')).toBeUndefined()
    expect(gate.archivedChange('reloaded')).toBe('2026-12-30-change-a')
  })
})

describe('persistent session overlays across reload', () => {
  const sessionEvents = (): unknown[] => [
    {
      type: 'user/message',
      data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
    },
  ]
  const memoryStorage = (): OverlayStorage => {
    let entries: PersistedOverlay[] = []
    return {
      load: () => entries,
      save: (next) => {
        entries = [...next]
      },
    }
  }
  const reload = (gate: ReviewGate): void => {
    gate.rebuildFromSession({ id: 's', session: { snapshotEvents: sessionEvents } })
  }

  it('restores draft and cancelled overlays until an explicit retry', async () => {
    const storage = memoryStorage()
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const workspace = makeWorkspace()
    const first = makeGate(states, { workspace, overlayStorage: storage })
    first.observeText('s', '/openspec-apply-change change-a')
    expect(first.transition('s', 'review-unavailable', 'change-a')).toBe('unavailable')
    expect(first.transition('s', 'discuss-draft', 'change-a')).toBe('draft')

    const second = makeGate(states, { workspace, overlayStorage: storage })
    reload(second)
    expect((await second.stateFor('s')).overlay).toBe('draft')
    const steer = vi.fn()
    await second.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()
    expect(second.transition('s', 'retry-review', 'change-a')).toBe('reviewing')

    const third = makeGate(states, { workspace, overlayStorage: storage })
    reload(third)
    expect((await third.stateFor('s')).overlay).not.toBe('draft')

    expect(third.transition('s', 'start-review', 'change-a')).toBe('reviewing')
    expect(third.transition('s', 'cancel-review', 'change-a')).toBe('cancelled')
    const fourth = makeGate(states, { workspace, overlayStorage: storage })
    reload(fourth)
    expect((await fourth.stateFor('s')).overlay).toBe('cancelled')
    const secondSteer = vi.fn()
    await fourth.onTurnStopping({ id: 's', steer: secondSteer })
    expect(secondSteer).not.toHaveBeenCalled()
    expect(fourth.transition('s', 'retry-review', 'change-a')).toBe('reviewing')
    const fifth = makeGate(states, { workspace, overlayStorage: storage })
    reload(fifth)
    expect((await fifth.stateFor('s')).overlay).not.toBe('cancelled')
  })

  it('persists overlays in a durable file and clears them on archive', async () => {
    const workspace = makeWorkspace()
    const file = join(workspace, 'cache', 'review-overlays.json')
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const first = makeGate(states, {
      workspace,
      overlayStorage: createFileOverlayStorage(file),
    })
    first.observeText('s', '/openspec-apply-change change-a')
    first.transition('s', 'review-unavailable', 'change-a')
    first.transition('s', 'discuss-draft', 'change-a')

    const second = makeGate(states, {
      workspace,
      overlayStorage: createFileOverlayStorage(file),
    })
    reload(second)
    expect((await second.stateFor('s')).overlay).toBe('draft')
    second.archiveChange('change-a', '2026-12-30-change-a')

    const third = makeGate(states, {
      workspace,
      overlayStorage: createFileOverlayStorage(file),
    })
    reload(third)
    expect((await third.stateFor('s')).overlay).not.toBe('draft')
  })

  it('restores unavailable, draft and cancelled overlays after an A to B to A replay and repeated rebuilds', async () => {
    const events = [
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
      },
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: '/openspec-apply-change change-b' }] },
      },
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
      },
    ]
    for (const overlay of ['unavailable', 'draft', 'cancelled'] as const) {
      const storage = memoryStorage()
      const states: Record<string, CanonicalAdmission> = {
        'change-a': pending,
        'change-b': pending,
      }
      const workspace = makeWorkspace()
      const first = makeGate(states, { workspace, overlayStorage: storage })
      first.observeText('s', '/openspec-apply-change change-a')
      if (overlay === 'cancelled') {
        first.transition('s', 'start-review', 'change-a')
        first.transition('s', 'cancel-review', 'change-a')
      } else {
        first.transition('s', 'review-unavailable', 'change-a')
        if (overlay === 'draft') first.transition('s', 'discuss-draft', 'change-a')
      }
      expect((await first.stateFor('s')).overlay).toBe(overlay)

      const second = makeGate(states, { workspace, overlayStorage: storage })
      const rebuild = (): void => {
        second.rebuildFromSession({ id: 's', session: { snapshotEvents: () => events } })
      }
      rebuild()
      expect((await second.stateFor('s')).binding?.change).toBe('change-a')
      expect((await second.stateFor('s')).overlay).toBe(overlay)
      const steer = vi.fn()
      await second.onTurnStopping({ id: 's', steer })
      expect(steer).not.toHaveBeenCalled()

      rebuild()
      expect((await second.stateFor('s')).overlay).toBe(overlay)
      const steerAgain = vi.fn()
      await second.onTurnStopping({ id: 's', steer: steerAgain })
      expect(steerAgain).not.toHaveBeenCalled()
      expect(
        storage
          .load()
          .some(
            (entry) =>
              entry.sessionId === 's' && entry.change === 'change-a' && entry.overlay === overlay,
          ),
      ).toBe(true)
    }
  })

  it('keeps another session persisted overlay when one session retries', async () => {
    const storage = memoryStorage()
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const workspace = makeWorkspace()
    const first = makeGate(states, { workspace, overlayStorage: storage })
    first.observeText('s1', '/openspec-apply-change change-a')
    first.observeText('s2', '/openspec-apply-change change-a')
    first.transition('s1', 'review-unavailable', 'change-a')
    first.transition('s1', 'discuss-draft', 'change-a')
    first.transition('s2', 'start-review', 'change-a')
    first.transition('s2', 'cancel-review', 'change-a')
    expect(storage.load().filter((entry) => entry.sessionId === 's1')).toHaveLength(1)
    expect(storage.load().filter((entry) => entry.sessionId === 's2')).toHaveLength(1)

    const second = makeGate(states, { workspace, overlayStorage: storage })
    const events = (): unknown[] => [
      {
        type: 'user/message',
        data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
      },
    ]
    second.rebuildFromSession({ id: 's1', session: { snapshotEvents: events } })
    expect((await second.stateFor('s1')).overlay).toBe('draft')
    expect(second.transition('s1', 'retry-review', 'change-a')).toBe('reviewing')
    expect(
      storage.load().some((entry) => entry.sessionId === 's2' && entry.overlay === 'cancelled'),
    ).toBe(true)

    second.rebuildFromSession({ id: 's2', session: { snapshotEvents: events } })
    expect((await second.stateFor('s2')).overlay).toBe('cancelled')
    const steer = vi.fn()
    await second.onTurnStopping({ id: 's2', steer })
    expect(steer).not.toHaveBeenCalled()
  })

  it('keeps an explicit cancelled overlay over a replayed open reviewer call', async () => {
    const storage = memoryStorage()
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const workspace = makeWorkspace()
    const first = makeGate(states, { workspace, overlayStorage: storage })
    first.observeText('s', '/openspec-apply-change change-a')
    first.transition('s', 'start-review', 'change-a')
    first.transition('s', 'cancel-review', 'change-a')
    expect((await first.stateFor('s')).overlay).toBe('cancelled')

    const second = makeGate(states, { workspace, overlayStorage: storage })
    second.rebuildFromSession({
      id: 's',
      session: {
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call-open',
              name: 'subagent_codex',
              arguments: JSON.stringify(reviewArgs),
            },
          },
        ],
      },
    })
    expect((await second.stateFor('s')).overlay).toBe('cancelled')
    const steer = vi.fn()
    await second.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()
  })

  it('archives one workspace change without clearing a same-named change in another workspace', async () => {
    const storage = memoryStorage()
    const workspaceA = makeWorkspace(['change-a'])
    const workspaceB = makeWorkspace(['change-a'])
    const gate = new ReviewGate({
      workspaceOf: (sessionId) => (sessionId === 's1' ? workspaceA : workspaceB),
      changesOf: () => ['change-a'],
      evaluateCanonical: async () => pending,
      isReviewerCallable: () => true,
      overlayStorage: storage,
    })
    gate.observeText('s1', '/openspec-apply-change change-a')
    gate.observeText('s2', '/openspec-apply-change change-a')
    gate.transition('s2', 'review-unavailable', 'change-a')
    gate.transition('s2', 'discuss-draft', 'change-a')
    gate.archiveChange('change-a', '2026-12-30-change-a', workspaceA)
    expect(gate.binding('s1')).toBeUndefined()
    expect(gate.binding('s2')?.change).toBe('change-a')
    expect((await gate.stateFor('s2')).overlay).toBe('draft')
    expect(
      storage
        .load()
        .some(
          (entry) =>
            entry.sessionId === 's2' && entry.change === 'change-a' && entry.overlay === 'draft',
        ),
    ).toBe(true)
    const denied = await gate.preTool(
      { agent: { id: 's2' }, name: 'edit', arguments: { file_path: join(workspaceB, 'src.ts') } },
      allow,
    )
    expect(denied.kind).toBe('deny')
  })
})

describe('controlled publication, overlays and reviewer fallback', () => {
  it('releases original chunks only for current PASS', async () => {
    const gate = makeGate({ 'change-a': pass })
    gate.observeText('pass', '/openspec-apply-change change-a')
    const output = await collect(
      stream(gate, 'pass', async function* () {
        yield* textChunks('готовый план')
      }),
    )
    expect(emittedText(output)).toBe('готовый план')
  })

  it('steers incomplete, pending, stale and findings states correctly', async () => {
    const states: Record<string, CanonicalAdmission> = {
      'change-a': { state: 'incomplete', reason: 'missing' },
    }
    const gate = makeGate(states)
    gate.observeText('s', '/openspec-apply-change change-a')
    const incomplete = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('план')
      }),
    )
    expect(emittedText(incomplete)).toContain('Полный план')
    expect(emittedText(incomplete)).not.toContain('план\n')
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(steer.mock.calls[0]?.[0])).toContain('Полный план')

    states['change-a'] = pending
    expect(
      emittedText(
        await collect(
          stream(gate, 's', async function* () {
            yield* textChunks('план')
          }),
        ),
      ),
    ).toContain('Независимое ревью')
    states['change-a'] = { state: 'stale', reason: 'stale' }
    expect(
      emittedText(
        await collect(
          stream(gate, 's', async function* () {
            yield* textChunks('план')
          }),
        ),
      ),
    ).toContain('План изменился после ревью')
    states['change-a'] = findings
    expect(
      emittedText(
        await collect(
          stream(gate, 's', async function* () {
            yield* textChunks('план')
          }),
        ),
      ),
    ).toContain('FINDINGS')
  })

  it('withholds tool preamble text and reasoning and runs only tool-call blocks', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeText('s', '/openspec-apply-change change-a')
    const output = await collect(
      stream(gate, 's', async function* () {
        yield* reasoningChunks('размышления')
        yield* toolChunks('план перед ревью')
      }),
    )
    expect(
      output.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'план перед ревью'),
    ).toBe(false)
    expect(output.some((chunk) => chunk.type === 'reasoning-delta')).toBe(false)
    expect(output.some((chunk) => chunk.type === 'tool-call-delta')).toBe(true)
    expect(output.some((chunk) => chunk.type === 'block-end' && chunk.block?.type === 'text')).toBe(
      false,
    )
  })

  it('rechecks admission at stream finish and stales a pass changed during generation', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pass }
    const gate = makeGate(states)
    gate.observeText('s', '/openspec-apply-change change-a')
    const output = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('устаревший текст')
        states['change-a'] = { state: 'stale', reason: 'external edit' }
      }),
    )
    expect(emittedText(output)).not.toContain('устаревший текст')
    expect(emittedText(output)).toContain('План изменился после ревью')
  })

  it('preserves aborted/error finish semantics, discards signal aborts and dispose races', async () => {
    const abortedGate = makeGate({ 'change-a': pending })
    abortedGate.observeText('s', '/openspec-apply-change change-a')
    const aborted = await collect(
      stream(abortedGate, 's', async function* () {
        yield* textChunks('не показывать', 'aborted')
      }),
    )
    expect(emittedText(aborted)).toBe('')
    expect(aborted.map((chunk) => chunk.type)).toEqual(['finish'])
    expect(finishReason(aborted)).toBe('aborted')

    const errored = await collect(
      stream(abortedGate, 's', async function* () {
        yield* textChunks('ошибка', 'error')
      }),
    )
    expect(emittedText(errored)).toBe('')
    expect(finishReason(errored)).toBe('error')

    const controller = new AbortController()
    const signalGate = makeGate({ 'change-a': pending })
    signalGate.observeText('s', '/openspec-apply-change change-a')
    const signalled = await collect(
      stream(
        signalGate,
        's',
        async function* () {
          controller.abort()
          yield* textChunks('отмена')
        },
        { signal: controller.signal },
      ),
    )
    expect(signalled).toEqual([])

    let release: ((value: CanonicalAdmission) => void) | undefined
    const raceGate = makeGate(
      {},
      {
        evaluate: () =>
          new Promise<CanonicalAdmission>((resolve) => {
            release = resolve
          }),
      },
    )
    raceGate.observeText('s', '/openspec-apply-change change-a')
    const held = collect(
      stream(raceGate, 's', async function* () {
        yield* textChunks('не выпускать после unload')
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    raceGate.dispose()
    release?.(pass)
    expect(await held).toEqual([])
  })

  it('releases an archived buffer and passes unbound, auxiliary streams', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeText('s', '/openspec-apply-change change-a')
    const archived = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('уже не под гейтом')
        gate.archiveChange('change-a')
      }),
    )
    expect(emittedText(archived)).toBe('уже не под гейтом')

    const unbound = await collect(
      stream(gate, 'unknown', async function* () {
        yield* textChunks('обычный ответ')
      }),
    )
    expect(emittedText(unbound)).toBe('обычный ответ')

    const gateAux = makeGate({ 'change-a': pending })
    gateAux.observeText('s', '/openspec-apply-change change-a')
    const auxiliary = await collect(
      stream(
        gateAux,
        's',
        async function* () {
          yield* textChunks('aux')
        },
        { purpose: 'compaction' },
      ),
    )
    expect(emittedText(auxiliary)).toBe('aux')

    const disposeGate = makeGate({ 'change-a': pending })
    disposeGate.observeText('d', '/openspec-apply-change change-a')
    const disposed = await collect(
      stream(disposeGate, 'd', async function* () {
        yield* textChunks('не должно уйти')
        disposeGate.dispose()
      }),
    )
    expect(disposed).toEqual([])
  })

  it('starts reviewing on a reviewer call and settles a completed reviewer into the next steer', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const gate = makeGate(states)
    gate.observeText('s', '/openspec-apply-change change-a')
    expect(
      await gate.preTool(
        { agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
    expect((await gate.stateFor('s')).overlay).toBe('reviewing')
    gate.observeSubagentStart({
      id: 'rev',
      parentSessionId: 's',
      provider: 'codex',
      label: 'Spec review',
      name: 'spec-reviewer',
    })
    expect(gate.binding('rev')?.role).toBe('reviewer')
    const reviewing = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('моя спека')
      }),
    )
    expect(emittedText(reviewing)).not.toContain('моя спека')
    expect(emittedText(reviewing)).toContain('Идёт независимое ревью')
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()

    await gate.observeSubagentEnd({
      id: 'rev',
      parentSessionId: 's',
      provider: 'codex',
      stopReason: 'completed',
    })
    expect((await gate.stateFor('s')).overlay).toBe('reviewing')
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).toHaveBeenCalledTimes(1)
    const text = JSON.stringify(steer.mock.calls[0]?.[0])
    expect(text).toContain('Независимое ревью')
    expect(text).toContain('subagent_codex')

    states['change-a'] = findings
    expect(gate.transition('s', 'start-review')).toBe('reviewing')
    expect((await gate.stateFor('s')).overlay).toBe('reviewing')
  })

  it('uses the next callable fallback after failure, then persists unavailable until explicit retry', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    let claudeCallable = true
    const callable = (_sessionId: string, tool: string) =>
      tool === 'subagent_codex' || (claudeCallable && tool === 'subagent_claude_code')
    const gate = makeGate(states, { callable })
    gate.observeText('s', '/openspec-apply-change change-a')
    await gate.preTool({ agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs }, allow)
    gate.observeSubagentStart({
      id: 'rev',
      parentSessionId: 's',
      provider: 'codex',
      label: 'Spec review',
      name: 'spec-reviewer',
    })
    await gate.observeSubagentEnd({
      id: 'rev',
      parentSessionId: 's',
      provider: 'codex',
      stopReason: 'error',
    })
    expect((await gate.stateFor('s')).overlay).toBeUndefined()
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 's', steer })
    const text = JSON.stringify(steer.mock.calls[0]?.[0])
    expect(text).toContain('Claude')
    expect(text).toContain('subagent_claude_code')
    expect(text).not.toContain('subagent_codex')

    claudeCallable = true
    await gate.preTool(
      { agent: { id: 's' }, name: 'subagent_claude_code', arguments: claudeReviewArgs },
      allow,
    )
    gate.observeSubagentStart({
      id: 'rev2',
      parentSessionId: 's',
      provider: 'claude-code',
      label: 'Spec review',
      name: 'spec-reviewer-claude',
    })
    claudeCallable = false
    await gate.observeSubagentEnd({
      id: 'rev2',
      parentSessionId: 's',
      provider: 'claude-code',
      stopReason: 'error',
    })
    expect((await gate.stateFor('s')).overlay).toBe('unavailable')
    expect(
      emittedText(
        await collect(
          stream(gate, 's', async function* () {
            yield* textChunks('моя спека')
          }),
        ),
      ),
    ).toContain('Ревью не завершено')
    const steerUnavailable = vi.fn()
    await gate.onTurnStopping({ id: 's', steer: steerUnavailable })
    expect(steerUnavailable).not.toHaveBeenCalled()

    claudeCallable = true
    expect((await gate.stateFor('s')).overlay).toBe('unavailable')
    await gate.onTurnStopping({ id: 's', steer: steerUnavailable })
    expect(steerUnavailable).not.toHaveBeenCalled()
    expect(gate.transition('s', 'retry-review')).toBe('reviewing')
  })

  it('clears a pending reviewer when the call fails before a child starts and allows fallback', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const callable = (_sessionId: string, tool: string) =>
      tool === 'subagent_codex' || tool === 'subagent_claude_code'
    const gate = makeGate(states, { callable })
    gate.observeText('s', '/openspec-apply-change change-a')
    await gate.preTool({ agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs }, allow)
    expect((await gate.stateFor('s')).overlay).toBe('reviewing')
    await gate.observeToolResult(
      { agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs },
      { isError: true },
    )
    expect((await gate.stateFor('s')).overlay).toBeUndefined()
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 's', steer })
    expect(JSON.stringify(steer.mock.calls[0]?.[0])).toContain('subagent_claude_code')
    expect(
      await gate.preTool(
        { agent: { id: 's' }, name: 'subagent_claude_code', arguments: claudeReviewArgs },
        allow,
      ),
    ).toMatchObject({ kind: 'allow' })
  })

  it('persists unavailable when no reviewer is callable until explicit retry or draft', async () => {
    const callable = vi.fn((_sessionId: string, _tool: string) => false)
    const gate = makeGate({ 'change-a': pending }, { callable })
    gate.observeText('s', '/openspec-apply-change change-a')
    const state = await gate.stateFor('s')
    expect(state.overlay).toBe('unavailable')
    expect(state.canonical?.state).toBe('pending')
    expect(
      emittedText(
        await collect(
          stream(gate, 's', async function* () {
            yield* textChunks('моя спека')
          }),
        ),
      ),
    ).toContain('Ревью не завершено')
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()
    const denied = await gate.preTool(
      { agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs },
      allow,
    )
    expect(denied.kind).toBe('deny')
    expect(denied.reason).toContain('explicit retry')

    callable.mockImplementation(() => true)
    expect((await gate.stateFor('s')).overlay).toBe('unavailable')
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()
    expect(gate.transition('s', 'discuss-draft')).toBe('draft')
    const draft = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('ответ по черновику')
      }),
    )
    expect(emittedText(draft)).toContain('Ревью не завершено')
    expect(emittedText(draft)).toContain('обсуждение черновика')
    expect(emittedText(draft)).toContain('ответ по черновику')
    expect((await gate.stateFor('s')).canonical?.state).toBe('pending')
    expect(gate.transition('s', 'start-review')).toBe('draft')
    expect(
      await gate.preTool(
        { agent: { id: 's' }, name: 'subagent_codex', arguments: reviewArgs },
        allow,
      ),
    ).toMatchObject({ kind: 'deny' })
    expect(
      await gate.preTool(
        { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/a.ts' } },
        allow,
      ),
    ).toMatchObject({ kind: 'deny' })
  })

  it('labels draft replies, ignores claims of readiness and persists until explicit retry or cancel', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const gate = makeGate(states)
    gate.observeText('s', '/openspec-apply-change change-a')
    expect(gate.transition('s', 'start-review')).toBe('reviewing')
    expect(gate.transition('s', 'review-unavailable')).toBe('unavailable')
    expect(gate.transition('s', 'discuss-draft')).toBe('draft')
    const draft = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('План готов, можно применять и писать код.')
      }),
    )
    expect(emittedText(draft).startsWith(GATE_NOTICES.draft)).toBe(true)
    expect(emittedText(draft)).toContain('обсуждение черновика')
    expect((await gate.stateFor('s')).canonical?.state).toBe('pending')
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()
    expect(gate.transition('s', 'start-review')).toBe('draft')
    expect(gate.transition('s', 'cancel-review')).toBe('draft')
    expect(gate.transition('s', 'retry-review')).toBe('reviewing')

    expect(gate.transition('s', 'cancel-review')).toBe('cancelled')
    const cancelled = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('моя спека')
      }),
    )
    expect(emittedText(cancelled)).toContain('Ревью отменено')
    expect(emittedText(cancelled)).not.toContain('моя спека')
    await gate.onTurnStopping({ id: 's', steer })
    expect(steer).not.toHaveBeenCalled()
    expect(gate.transition('s', 'start-review')).toBe('cancelled')
    expect(gate.transition('s', 'retry-review')).toBe('reviewing')
    expect((await gate.stateFor('s')).canonical?.state).toBe('pending')
  })

  it('stops yielding released chunks when unloaded or aborted mid-iteration', async () => {
    const gate = makeGate({ 'change-a': pass })
    gate.observeText('s', '/openspec-apply-change change-a')
    const iterator = stream(gate, 's', async function* () {
      yield* textChunks('release me')
    })[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.done).toBe(false)
    gate.dispose()
    const rest = await iterator.next()
    expect(rest.done).toBe(true)

    const controller = new AbortController()
    const abortGate = makeGate({ 'change-a': pass })
    abortGate.observeText('s', '/openspec-apply-change change-a')
    const abortIterator = stream(
      abortGate,
      's',
      async function* () {
        yield* textChunks('abort me')
      },
      { signal: controller.signal },
    )[Symbol.asyncIterator]()
    expect((await abortIterator.next()).done).toBe(false)
    controller.abort()
    expect((await abortIterator.next()).done).toBe(true)
  })
})

describe('implementation guard and multi-session lifecycle', () => {
  it('denies managed mutations outside planning paths, checks every patch path, and releases on PASS', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const gate = makeGate(states)
    gate.observeText('s', '/openspec-apply-change change-a')
    const denied = await gate.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/index.ts' } },
      allow,
    )
    expect(denied.kind).toBe('deny')
    expect(denied.reason).toContain('spec review has not passed')
    for (const name of ['edit', 'apply_patch']) {
      const mutation = await gate.preTool(
        { agent: { id: 's' }, name, arguments: { file_path: 'src/index.ts' } },
        allow,
      )
      expect(mutation.kind).toBe('deny')
    }
    const mixedPatch = [
      '*** Begin Patch',
      '*** Update File: openspec/changes/change-a/tasks.md',
      '@@',
      '- [ ] 1.1',
      '+ [x] 1.1',
      '*** Update File: src/a.ts',
      '@@',
      '- old',
      '+ new',
      '*** End Patch',
    ].join('\n')
    const multi = await gate.preTool(
      { agent: { id: 's' }, name: 'apply_patch', arguments: { patch: mixedPatch } },
      allow,
    )
    expect(multi.kind).toBe('deny')
    const movePatch = [
      '*** Begin Patch',
      '*** Update File: openspec/changes/change-a/tasks.md',
      '*** Move to: src/escaped.ts',
      '*** End Patch',
    ].join('\n')
    const moved = await gate.preTool(
      { agent: { id: 's' }, name: 'apply_patch', arguments: { patch: movePatch } },
      allow,
    )
    expect(moved.kind).toBe('deny')
    const safePatch = [
      '*** Begin Patch',
      '*** Update File: openspec/changes/change-a/tasks.md',
      '@@',
      '+ text',
      '*** End Patch',
    ].join('\n')
    expect(
      (
        await gate.preTool(
          { agent: { id: 's' }, name: 'apply_patch', arguments: { patch: safePatch } },
          allow,
        )
      ).kind,
    ).toBe('allow')
    const planning = await gate.preTool(
      {
        agent: { id: 's' },
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/proposal.md' },
      },
      allow,
    )
    expect(planning.kind).toBe('allow')
    const reviews = await gate.preTool(
      {
        agent: { id: 's' },
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/reviews/spec-review.md' },
      },
      allow,
    )
    expect(reviews.kind).toBe('allow')
    const read = await gate.preTool(
      { agent: { id: 's' }, name: 'read', arguments: { file_path: 'src/index.ts' } },
      allow,
    )
    expect(read.kind).toBe('allow')
    states['change-a'] = pass
    const passed = await gate.preTool(
      { agent: { id: 's' }, name: 'write', arguments: { file_path: 'src/index.ts' } },
      allow,
    )
    expect(passed.kind).toBe('allow')
  })

  it('clears a binding when the change disappears externally and releases the buffer', async () => {
    const workspace = makeWorkspace()
    const gate = makeGate({ 'change-a': pending }, { workspace })
    gate.observeText('s', '/openspec-apply-change change-a')
    expect((await gate.stateFor('s')).binding?.change).toBe('change-a')
    mkdirSync(join(workspace, 'openspec', 'changes', 'archive'), { recursive: true })
    const released = await collect(
      stream(gate, 's', async function* () {
        renameSync(
          join(workspace, 'openspec', 'changes', 'change-a'),
          join(workspace, 'openspec', 'changes', 'archive', '2026-12-30-change-a'),
        )
        yield* textChunks('изменение исчезло')
      }),
    )
    expect(emittedText(released)).toBe('изменение исчезло')
    expect(gate.binding('s')).toBeUndefined()
    expect(gate.archivedChange('s')).toBe('2026-12-30-change-a')
    const reused = await collect(
      stream(gate, 's', async function* () {
        yield* textChunks('без гейта')
      }),
    )
    expect(emittedText(reused)).toBe('без гейта')
  })

  it('rebuilds an in-flight reviewer child by durable label/name, not creation time', () => {
    const workspace = makeWorkspace()
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const parent = {
      id: 'parent',
      session: {
        header: { createdAt: 1 },
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call-1',
              name: 'subagent_codex',
              arguments: JSON.stringify(reviewArgs),
            },
          },
          {
            type: 'subagent/catalog',
            data: {
              version: 3,
              childId: 'reviewer-child',
              childCreatedAt: 2,
              mode: 'continuable',
              label: 'Spec review',
              name: 'spec-reviewer',
            },
          },
          {
            type: 'subagent/catalog',
            data: {
              version: 3,
              childId: 'later-generic',
              childCreatedAt: 9,
              mode: 'continuable',
              label: 'Research contracts',
              name: 'researcher',
            },
          },
        ],
      },
    }
    const reviewerChild = {
      id: 'reviewer-child',
      session: {
        header: { parentSession: 'parent', origin: 'subagent', createdAt: 2 },
        snapshotEvents: () => [],
      },
    }
    const laterGeneric = {
      id: 'later-generic',
      session: {
        header: { parentSession: 'parent', origin: 'subagent', createdAt: 9 },
        snapshotEvents: () => [],
      },
    }
    const gate = makeGate(states, { workspace })
    gate.rebuildFromAgents([parent, reviewerChild, laterGeneric])
    expect(gate.binding('parent')?.change).toBe('change-a')
    expect(gate.binding('reviewer-child')).toMatchObject({
      change: 'change-a',
      role: 'reviewer',
      interactive: false,
    })
    expect(gate.binding('later-generic')).toMatchObject({
      change: 'change-a',
      role: 'implementer',
      interactive: false,
    })
  })

  it('restores the current reviewer for repeated labels without using creation time', async () => {
    const workspace = makeWorkspace()
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const repeatedArgs = {
      description: 'Spec review',
      prompt:
        'Fresh read-only reviewer: run independent spec review and return verdict PASS or FINDINGS.',
    }
    const parent = {
      id: 'parent',
      session: {
        header: { createdAt: 1 },
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call-old',
              name: 'subagent_codex',
              arguments: JSON.stringify(reviewArgs),
            },
          },
          {
            type: 'subagent/catalog',
            data: {
              version: 3,
              childId: 'child-old',
              childCreatedAt: 2,
              mode: 'continuable',
              label: 'Spec review',
              name: 'spec-reviewer-old',
            },
          },
          {
            type: 'tool/result',
            data: { message: { toolCallId: 'call-old' } },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call-current',
              name: 'subagent_codex',
              arguments: JSON.stringify(repeatedArgs),
            },
          },
          {
            type: 'subagent/catalog',
            data: {
              version: 3,
              childId: 'child-current',
              childCreatedAt: 8,
              mode: 'continuable',
              label: 'Spec review',
              name: 'spec-reviewer-current',
            },
          },
        ],
      },
    }
    const oldChild = {
      id: 'child-old',
      session: {
        header: { parentSession: 'parent', origin: 'subagent', createdAt: 2 },
        snapshotEvents: () => [],
      },
    }
    const currentChild = {
      id: 'child-current',
      session: {
        header: { parentSession: 'parent', origin: 'subagent', createdAt: 8 },
        snapshotEvents: () => [],
      },
    }
    const gate = makeGate(states, { workspace })
    gate.rebuildFromAgents([parent, oldChild, currentChild])
    expect(gate.binding('child-current')).toMatchObject({
      change: 'change-a',
      role: 'reviewer',
    })
    expect(gate.binding('child-old')).toMatchObject({
      change: 'change-a',
      role: 'implementer',
    })
    expect(gate.binding('parent')?.change).toBe('change-a')
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
  })

  it('keeps a new review attempt pending across reload until its own child starts', async () => {
    const workspace = makeWorkspace()
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const repeatedArgs = {
      description: 'Spec review',
      prompt:
        'Fresh read-only reviewer: run independent spec review and return verdict PASS or FINDINGS.',
    }
    const parent = {
      id: 'parent',
      session: {
        header: { createdAt: 1 },
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: '/openspec-apply-change change-a' }] },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call-old',
              name: 'subagent_codex',
              arguments: JSON.stringify(reviewArgs),
            },
          },
          {
            type: 'subagent/catalog',
            data: {
              version: 3,
              childId: 'child-old',
              childCreatedAt: 2,
              mode: 'continuable',
              label: 'Spec review',
              name: 'spec-reviewer-old',
            },
          },
          {
            type: 'tool/result',
            data: { message: { toolCallId: 'call-old' } },
          },
          {
            type: 'tool/call',
            data: {
              callId: 'call-new',
              name: 'subagent_codex',
              arguments: JSON.stringify(repeatedArgs),
            },
          },
        ],
      },
    }
    const oldChild = {
      id: 'child-old',
      session: {
        header: { parentSession: 'parent', origin: 'subagent', createdAt: 2 },
        snapshotEvents: () => [],
      },
    }
    const gate = makeGate(states, { workspace })
    gate.rebuildFromAgents([parent, oldChild])
    expect(gate.binding('child-old')).toMatchObject({
      change: 'change-a',
      role: 'implementer',
    })
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
    gate.observeSubagentStart({
      id: 'child-new',
      parentSessionId: 'parent',
      provider: 'codex',
      label: 'Spec review',
      name: 'spec-reviewer-new',
    })
    expect(gate.binding('child-new')?.role).toBe('reviewer')
    await gate.observeSubagentEnd({
      id: 'child-new',
      parentSessionId: 'parent',
      provider: 'codex',
      stopReason: 'completed',
    })
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
    const steer = vi.fn()
    await gate.onTurnStopping({ id: 'parent', steer })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(steer.mock.calls[0]?.[0])).toContain('Независимое ревью')
  })

  it('runs the full-lifecycle multi-session scenario with real admission and archive', async () => {
    const { root, changeDir, commit } = realWorkspace()
    // Add a second change for the other authoring session.
    const changeBDir = join(root, 'openspec', 'changes', 'change-b')
    mkdirSync(join(changeBDir, 'specs', 'cap'), { recursive: true })
    writeFileSync(join(changeBDir, '.openspec.yaml'), 'schema: spec-driven\n')
    writeFileSync(join(changeBDir, 'proposal.md'), '# Proposal B\n')
    writeFileSync(join(changeBDir, 'design.md'), '# Design B\n')
    writeFileSync(join(changeBDir, 'tasks.md'), '- [ ] 1.1 B work\n')
    writeFileSync(join(changeBDir, 'specs', 'cap', 'spec.md'), '# Delta B\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'change b')
    const commitB = git(root, 'rev-parse', 'HEAD')

    // change-a gets a valid PASS, change-b starts pending/unreviewed.
    await writeReviewRecord(root, changeDir, commit)
    const gate = new ReviewGate({
      workspaceOf: () => root,
      changesOf: () => ['change-a', 'change-b'],
      isReviewerCallable: () => true,
    })
    gate.observeText('a', '/openspec-apply-change change-a')
    gate.observeText('b', '/openspec-apply-change change-b')
    gate.observeText('u', 'обычный вопрос')
    expect((await gate.stateFor('a')).canonical?.state).toBe('pass')
    expect((await gate.stateFor('b')).canonical?.state).toBe('pending')
    expect(gate.binding('u')).toBeUndefined()

    // Author A can implement; author B is denied and its text is withheld.
    expect(
      (
        await gate.preTool(
          { agent: { id: 'a' }, name: 'write', arguments: { file_path: 'src.ts' } },
          allow,
        )
      ).kind,
    ).toBe('allow')
    expect(
      (
        await gate.preTool(
          { agent: { id: 'b' }, name: 'write', arguments: { file_path: 'src.ts' } },
          allow,
        )
      ).kind,
    ).toBe('deny')
    expect(
      emittedText(
        await collect(
          stream(gate, 'u', async function* () {
            yield* textChunks('ответ без OpenSpec')
          }),
        ),
      ),
    ).toBe('ответ без OpenSpec')

    // Reviewer child runs while parent B is held.
    expect(
      (
        await gate.preTool(
          { agent: { id: 'b' }, name: 'subagent_codex', arguments: reviewArgs },
          allow,
        )
      ).kind,
    ).toBe('allow')
    gate.observeSubagentStart({
      id: 'child-b',
      parentSessionId: 'b',
      provider: 'codex',
      label: 'Spec review',
      name: 'spec-reviewer',
    })
    expect(gate.binding('child-b')?.role).toBe('reviewer')
    expect(
      emittedText(
        await collect(
          stream(gate, 'b', async function* () {
            yield* textChunks('план b нельзя показывать')
          }),
        ),
      ),
    ).not.toContain('план b нельзя показывать')

    // Physical external plan edit stales A's PASS during a buffered response.
    const edited = await collect(
      stream(gate, 'a', async function* () {
        yield* textChunks('устаревший ответ a')
        writeFileSync(
          join(changeDir, 'proposal.md'),
          '# Proposal\n\nPlan changed by another session.\n',
        )
      }),
    )
    expect(emittedText(edited)).not.toContain('устаревший ответ a')
    expect(emittedText(edited)).toContain('План изменился после ревью')
    expect((await gate.stateFor('a')).canonical?.state).toBe('stale')

    // Unload mid-review discards the held buffer and leaves durable session logs.
    const held = collect(
      stream(gate, 'b', async function* () {
        yield* textChunks('удержанный ответ b')
      }),
    )
    gate.dispose()
    expect(await held).toEqual([])
    expect(gate.binding('b')).toBeUndefined()

    const parentLog = (name: string, text: string, reviewCall: boolean) => ({
      id: name,
      session: {
        header: { createdAt: 1 },
        snapshotEvents: () => [
          {
            type: 'user/message',
            data: { content: [{ type: 'text', text: `/openspec-apply-change ${text}` }] },
          },
          ...(reviewCall
            ? [
                {
                  type: 'tool/call',
                  data: {
                    callId: 'call-review-b',
                    name: 'subagent_codex',
                    arguments: JSON.stringify(reviewArgs),
                  },
                },
                {
                  type: 'subagent/catalog',
                  data: {
                    version: 3,
                    childId: 'child-b',
                    childCreatedAt: 2,
                    mode: 'continuable',
                    label: 'Spec review',
                    name: 'spec-reviewer',
                  },
                },
              ]
            : []),
        ],
      },
    })
    const childLog = {
      id: 'child-b',
      session: {
        header: { parentSession: 'b', origin: 'subagent', createdAt: 2 },
        snapshotEvents: () => [
          {
            type: 'subagent/descriptor',
            data: { version: 3, mode: 'continuable', provider: 'codex', label: 'Spec review' },
          },
        ],
      },
    }
    const reloaded = new ReviewGate({
      workspaceOf: () => root,
      changesOf: () => ['change-a', 'change-b'],
      isReviewerCallable: () => true,
    })
    reloaded.rebuildFromAgents([
      parentLog('a', 'change-a', false),
      parentLog('b', 'change-b', true),
      { id: 'u', session: { header: { createdAt: 1 }, snapshotEvents: () => [] } },
      childLog,
    ])
    expect(reloaded.binding('a')?.change).toBe('change-a')
    expect(reloaded.binding('b')?.change).toBe('change-b')
    expect(reloaded.binding('child-b')).toMatchObject({ change: 'change-b', role: 'reviewer' })
    expect((await reloaded.stateFor('b')).overlay).toBe('reviewing')
    expect(
      emittedText(
        await collect(
          stream(reloaded, 'b', async function* () {
            yield* textChunks('после reload нельзя')
          }),
        ),
      ),
    ).toContain('Идёт независимое ревью')

    // Completing B's valid review lets its next response release; archive clears A.
    await writeReviewRecord(root, changeBDir, commitB)
    expect((await reloaded.stateFor('b')).canonical?.state).toBe('pass')
    expect(
      emittedText(
        await collect(
          stream(reloaded, 'b', async function* () {
            yield* textChunks('разрешённый ответ b')
          }),
        ),
      ),
    ).toBe('разрешённый ответ b')
    reloaded.archiveChange('change-a', '2026-12-30-change-a')
    expect(reloaded.binding('a')).toBeUndefined()
    expect(reloaded.archivedChange('a')).toBe('2026-12-30-change-a')
  })

  it('runs the lifecycle through Host-registered callbacks and listeners with real archive', async () => {
    const { root, changeDir, commit } = realWorkspace()
    const changeBDir = join(root, 'openspec', 'changes', 'change-b')
    mkdirSync(join(changeBDir, 'specs', 'cap'), { recursive: true })
    writeFileSync(join(changeBDir, '.openspec.yaml'), 'schema: spec-driven\n')
    writeFileSync(join(changeBDir, 'proposal.md'), '# Proposal B\n')
    writeFileSync(join(changeBDir, 'design.md'), '# Design B\n')
    writeFileSync(join(changeBDir, 'tasks.md'), '- [ ] 1.1 B work\n')
    writeFileSync(join(changeBDir, 'specs', 'cap', 'spec.md'), '# Delta B\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'change b')
    const commitB = git(root, 'rev-parse', 'HEAD')
    await writeReviewRecord(root, changeDir, commit)

    const agents = new Map<string, HostAgent>()
    const a = hostAgent('a', { createdAt: 1 })
    const b = hostAgent('b', { createdAt: 1 })
    const u = hostAgent('u', { createdAt: 1 })
    agents.set('a', a)
    agents.set('b', b)
    agents.set('u', u)
    const harness = hostHarness(root, agents)
    await harness.preStep(a, '/openspec-apply-change change-a')
    await harness.preStep(b, '/openspec-apply-change change-b')
    await harness.preStep(u, 'обычный вопрос')

    expect(
      emittedText(
        await collect(
          harness.stream('a', async function* () {
            yield* textChunks('pass a')
          }),
        ),
      ),
    ).toBe('pass a')
    expect(
      emittedText(
        await collect(
          harness.stream('b', async function* () {
            yield* textChunks('withheld b')
          }),
        ),
      ),
    ).not.toContain('withheld b')
    expect((await harness.preTool('a', 'write', { file_path: 'src.ts' })).kind).toBe('allow')
    expect((await harness.preTool('b', 'write', { file_path: 'src.ts' })).kind).toBe('deny')
    expect(
      emittedText(
        await collect(
          harness.stream('u', async function* () {
            yield* textChunks('unrelated answer')
          }),
        ),
      ),
    ).toBe('unrelated answer')

    b.events.push({
      type: 'tool/call',
      data: { callId: 'call-b', name: 'subagent', arguments: JSON.stringify(reviewArgs) },
    })
    expect((await harness.preTool('b', 'subagent', reviewArgs)).kind).toBe('allow')
    b.events.push({
      type: 'subagent/catalog',
      data: {
        version: 3,
        childId: 'child-b',
        childCreatedAt: 2,
        mode: 'continuable',
        label: 'Spec review',
        name: 'spec-reviewer',
      },
    })
    const child = hostAgent('child-b', { parentSession: 'b', origin: 'subagent', createdAt: 2 }, [
      {
        type: 'subagent/descriptor',
        data: { version: 3, mode: 'continuable', provider: 'spawn', label: 'Spec review' },
      },
    ])
    agents.set('child-b', child)
    harness.publish('subagent/start', {
      id: 'child-b',
      parentSessionId: 'b',
      provider: 'spawn',
    })
    await harness.flush()
    expect(
      emittedText(
        await collect(
          harness.stream('b', async function* () {
            yield* textChunks('held b')
          }),
        ),
      ),
    ).toContain('Идёт независимое ревью')
    expect(
      emittedText(
        await collect(
          harness.stream('child-b', async function* () {
            yield* textChunks('PASS verdict')
          }),
        ),
      ),
    ).toBe('PASS verdict')

    const edited = await collect(
      harness.stream('a', async function* () {
        yield* textChunks('stale a')
        writeFileSync(join(changeDir, 'proposal.md'), '# Proposal\n\nchanged externally\n')
      }),
    )
    expect(emittedText(edited)).not.toContain('stale a')
    expect(emittedText(edited)).toContain('План изменился после ревью')

    let releaseHold: (() => void) | undefined
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    const held = collect(
      harness.stream('b', async function* () {
        yield* textChunks('held buffer')
        await hold
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    harness.unload()
    for (const list of harness.listeners.values()) expect(list).toHaveLength(0)
    releaseHold?.()
    expect(await held).toEqual([])

    const reloaded = hostHarness(root, agents)
    expect(
      emittedText(
        await collect(
          reloaded.stream('b', async function* () {
            yield* textChunks('after reload')
          }),
        ),
      ),
    ).toContain('Идёт независимое ревью')
    const reviewerWrite = await reloaded.preTool('child-b', 'write', {
      file_path: 'openspec/changes/change-b/proposal.md',
    })
    expect(reviewerWrite.kind).toBe('deny')
    expect(reviewerWrite.reason).toContain('read-only')

    b.events.push({ type: 'tool/result', data: { message: { toolCallId: 'call-b' } } })
    childProcessMock.holdGit = true
    reloaded.publish(
      'tools/result',
      { agent: { id: 'b' }, name: 'subagent', arguments: reviewArgs },
      { isError: false },
    )
    reloaded.publish('subagent/end', {
      id: 'child-b',
      parentSessionId: 'b',
      provider: 'spawn',
      stopReason: 'completed',
    })
    let turnSettled = false
    const turn = reloaded.emit('agent/turn-stopping', { agent: b }).then(() => {
      turnSettled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(turnSettled).toBe(false)
    expect(b.steerMessages).toHaveLength(0)
    childProcessMock.holdGit = false
    for (const run of childProcessMock.heldCalls.splice(0)) run()
    await turn
    expect(turnSettled).toBe(true)
    expect(b.steerMessages).toHaveLength(1)
    expect(JSON.stringify(b.steerMessages[0])).toContain('Независимое ревью')
    await writeReviewRecord(root, changeBDir, commitB)
    expect(
      emittedText(
        await collect(
          reloaded.stream('b', async function* () {
            yield* textChunks('allowed b')
          }),
        ),
      ),
    ).toBe('allowed b')
    await reloaded.emit('agent/turn-stopping', { agent: b })
    expect(b.steerMessages).toHaveLength(1)

    writeFileSync(join(changeBDir, 'tasks.md'), '- [x] 1.1 B work\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'complete b')
    mkdirSync(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
    renameSync(changeBDir, join(root, 'openspec', 'changes', 'archive', '2026-12-30-change-b'))
    expect(
      emittedText(
        await collect(
          reloaded.stream('b', async function* () {
            yield* textChunks('after archive')
          }),
        ),
      ),
    ).toBe('after archive')
    expect((await reloaded.preTool('b', 'write', { file_path: 'src.ts' })).kind).toBe('allow')
    reloaded.unload()
    for (const list of reloaded.listeners.values()) expect(list).toHaveLength(0)
  })
})

it('binds /openspec-archive-change per workspace across a two-session load without widening writes', async () => {
  const wsA = makeWorkspace(['change-a'])
  const wsB = makeWorkspace(['change-b'])
  const workspaces = new Map([
    ['archive-a', wsA],
    ['apply-b', wsB],
  ])
  const options = {
    workspaceOf: (id: string) => workspaces.get(id),
    evaluateCanonical: async (ws: string, change: string): Promise<CanonicalAdmission> =>
      ws === wsA && change === 'change-a' ? pass : pending,
    deliveryOf: async (): Promise<DeliveryFact> => ({
      mode: 'record',
      record: {
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: 'abcdef1',
        },
      },
      planMerge: 'current',
    }),
    isReviewerCallable: () => true,
  }
  const gate = new ReviewGate(options)
  const agentA = { id: 'archive-a', session: { snapshotEvents: () => [] } }
  const agentB = { id: 'apply-b', session: { snapshotEvents: () => [] } }
  gate.observeText('archive-a', '/openspec-explore')
  expect(gate.mode('archive-a')).toBe('explore')
  await gate.observePreStep({
    agent: agentA,
    messages: [{ content: [{ type: 'text', text: '/openspec-archive-change change-a' }] }],
  })
  await gate.observePreStep({
    agent: agentB,
    messages: [{ content: [{ type: 'text', text: '/openspec-apply-change change-b' }] }],
  })
  expect(gate.binding('archive-a')).toMatchObject({
    workspace: wsA,
    change: 'change-a',
    role: 'author',
  })
  expect(gate.specFlow('archive-a')).toBe(true)
  expect(gate.mode('archive-a')).toBe('plan')
  expect(gate.binding('apply-b')).toMatchObject({ workspace: wsB, change: 'change-b' })

  gate.observeToolIntent('archive-a', 'skill', { name: 'openspec-archive-change' })
  expect(gate.binding('archive-a')?.role).toBe('author')
  expect(gate.activeReviewer('archive-a')).toBeUndefined()

  expect(
    (
      await gate.preTool(
        {
          agent: { id: 'archive-a' },
          name: 'write',
          arguments: {
            file_path: join(wsA, 'openspec', 'changes', 'change-a', 'reviews', 'delivery.json'),
          },
        },
        allow,
      )
    ).kind,
  ).toBe('allow')
  expect(
    (
      await gate.preTool(
        {
          agent: { id: 'archive-a' },
          name: 'edit',
          arguments: { file_path: join(wsA, 'openspec', 'specs', 'cap', 'spec.md') },
        },
        allow,
      )
    ).kind,
  ).toBe('allow')
  expect(
    (
      await gate.preTool(
        {
          agent: { id: 'apply-b' },
          name: 'write',
          arguments: { file_path: join(wsB, 'openspec', 'specs', 'cap', 'spec.md') },
        },
        allow,
      )
    ).kind,
  ).toBe('deny')
  expect(gate.binding('apply-b')).toMatchObject({ workspace: wsB, change: 'change-b' })

  await gate.observeToolResult(
    {
      agent: { id: 'archive-a' },
      name: 'edit',
      arguments: { file_path: join(wsA, 'openspec', 'specs', 'cap', 'spec.md') },
    },
    { isError: false },
  )
  const steerA = vi.fn()
  await gate.onTurnStopping({ id: 'archive-a', session: agentA.session, steer: steerA })
  expect(steerA).not.toHaveBeenCalled()
  const steerB = vi.fn()
  await gate.onTurnStopping({ id: 'apply-b', session: agentB.session, steer: steerB })
  expect(steerB).toHaveBeenCalledTimes(1)

  mkdirSync(join(wsA, 'openspec', 'changes', 'archive'), { recursive: true })
  renameSync(
    join(wsA, 'openspec', 'changes', 'change-a'),
    join(wsA, 'openspec', 'changes', 'archive', '2026-12-31-change-a'),
  )
  await gate.stateFor('archive-a')
  expect(gate.binding('archive-a')).toBeUndefined()
  expect(gate.archivedChange('archive-a')).toBe('2026-12-31-change-a')
  expect(gate.binding('apply-b')?.change).toBe('change-b')

  gate.dispose()
  expect(gate.disposed).toBe(true)
  const restored = new ReviewGate(options)
  const restoredAgent = {
    id: 'archive-a',
    session: {
      snapshotEvents: () => [
        {
          type: 'user/message',
          data: { content: [{ type: 'text', text: '/openspec-archive-change change-a' }] },
        },
      ],
    },
  }
  restored.observePreStep({
    agent: restoredAgent,
    messages: [{ content: [{ type: 'text', text: '/openspec-archive-change change-a' }] }],
  })
  expect(restored.binding('archive-a')).toBeUndefined()
  expect(restored.archivedChange('archive-a')).toBeUndefined()
  restored.dispose()
})

it('runs the archive command full lifecycle through Host callbacks across two workspaces and a reload', async () => {
  const wsA = realWorkspace('change-a')
  const wsB = realWorkspace('change-b')
  await writeReviewRecord(wsA.root, wsA.changeDir, wsA.commit)
  const deliveryPath = join(wsA.changeDir, 'reviews', 'delivery.json')
  const writeDelivery = (planPr: Record<string, unknown>) => {
    writeFileSync(deliveryPath, JSON.stringify({ schema: 1, planPr }))
  }
  writeDelivery({ url: 'https://github.com/o/r/pull/1', state: 'open' })

  // Standalone archive skill intent is recognized without any user command text.
  const intentGate = new ReviewGate({ workspaceOf: () => wsA.root })
  intentGate.observeText('skill-only', '/openspec-explore')
  expect(intentGate.mode('skill-only')).toBe('explore')
  intentGate.observeToolIntent('skill-only', 'skill', { name: 'openspec-archive-change' })
  expect(intentGate.mode('skill-only')).toBe('plan')
  expect(intentGate.specFlow('skill-only')).toBe(true)
  expect(intentGate.binding('skill-only')).toBeUndefined()
  intentGate.dispose()

  const agents = new Map<string, HostAgent>()
  const a = hostAgent('archive-a', { createdAt: 1 })
  const b = hostAgent('apply-b', { createdAt: 1 })
  agents.set('archive-a', a)
  agents.set('apply-b', b)
  const workspaces = new Map([
    ['archive-a', wsA.root],
    ['apply-b', wsB.root],
  ])
  const harness = hostHarness(wsA.root, agents, workspaces)
  await harness.preStep(a, '/openspec-archive-change change-a')
  await harness.preStep(b, '/openspec-apply-change change-b')

  expect(
    emittedText(
      await collect(
        harness.stream('archive-a', async function* () {
          yield* textChunks('archive pass')
        }),
      ),
    ),
  ).toBe('archive pass')
  expect(
    emittedText(
      await collect(
        harness.stream('apply-b', async function* () {
          yield* textChunks('pending b plan')
        }),
      ),
    ),
  ).not.toContain('pending b plan')

  const specA = join(wsA.root, 'openspec', 'specs', 'cap', 'spec.md')
  const specB = join(wsB.root, 'openspec', 'specs', 'cap', 'spec.md')
  const openDenied = await harness.preTool('archive-a', 'write', { file_path: specA })
  expect(openDenied.kind).toBe('deny')
  expect(openDenied.reason).toContain('merged plan PR')
  expect(
    (
      await harness.preTool('archive-a', 'write', {
        file_path: deliveryPath,
      })
    ).kind,
  ).toBe('allow')

  writeDelivery({
    url: 'https://github.com/o/r/pull/1',
    state: 'merged',
    mergeCommit: 'deadbeef',
  })
  const unverified = await harness.preTool('archive-a', 'edit', { file_path: specA })
  expect(unverified.kind).toBe('deny')
  expect(unverified.reason).toContain('verified plan PR merge commit')

  writeDelivery({
    url: 'https://github.com/o/r/pull/1',
    state: 'merged',
    mergeCommit: wsA.commit,
  })
  expect((await harness.preTool('archive-a', 'edit', { file_path: specA })).kind).toBe('allow')
  writeFileSync(join(wsA.changeDir, 'proposal.md'), '# Proposal\n\nChanged plan.\n')
  const stale = await harness.preTool('archive-a', 'edit', { file_path: specA })
  expect(stale.kind).toBe('deny')
  expect(stale.reason).toContain('spec review')
  git(wsA.root, 'add', '.')
  git(wsA.root, 'commit', '-q', '-m', 'change plan')
  const refreshedCommit = git(wsA.root, 'rev-parse', 'HEAD')
  await writeReviewRecord(wsA.root, wsA.changeDir, refreshedCommit)
  const mismatch = await harness.preTool('archive-a', 'edit', { file_path: specA })
  expect(mismatch.kind).toBe('deny')
  expect(mismatch.reason).toContain('plan changed after merge')
  writeDelivery({
    url: 'https://github.com/o/r/pull/1',
    state: 'merged',
    mergeCommit: refreshedCommit,
  })
  expect((await harness.preTool('archive-a', 'edit', { file_path: specA })).kind).toBe('allow')
  expect((await harness.preTool('apply-b', 'write', { file_path: specB })).kind).toBe('deny')
  expect(
    (
      await harness.preTool('apply-b', 'write', {
        file_path: join(wsB.changeDir, 'tasks.md'),
      })
    ).kind,
  ).toBe('allow')

  await harness.emit(
    'tools/result',
    { agent: { id: 'archive-a' }, name: 'edit', arguments: { file_path: specA } },
    { isError: false },
  )
  await harness.emit('agent/turn-stopping', { agent: a })
  expect(a.steerMessages).toHaveLength(0)
  await harness.emit('agent/turn-stopping', { agent: b })
  expect(b.steerMessages).toHaveLength(1)

  // Disposing one session forgets only that session; the other keeps its gate.
  await harness.emit('agent/disposed', { agent: b })
  await harness.emit('agent/turn-stopping', { agent: b })
  expect(b.steerMessages).toHaveLength(1)
  expect((await harness.preTool('archive-a', 'edit', { file_path: specA })).kind).toBe('allow')
  harness.unload()

  // A new Host generation restores both sessions from their durable logs.
  const reloaded = hostHarness(wsA.root, agents, workspaces)
  expect((await reloaded.preTool('archive-a', 'edit', { file_path: specA })).kind).toBe('allow')
  expect((await reloaded.preTool('apply-b', 'write', { file_path: specB })).kind).toBe('deny')
  expect(
    (
      await reloaded.preTool('apply-b', 'edit', {
        file_path: join(wsB.changeDir, 'tasks.md'),
      })
    ).kind,
  ).toBe('allow')
  await reloaded.emit('agent/turn-stopping', { agent: b })
  expect(b.steerMessages).toHaveLength(2)

  mkdirSync(join(wsA.root, 'openspec', 'changes', 'archive'), { recursive: true })
  renameSync(
    wsA.changeDir,
    join(wsA.root, 'openspec', 'changes', 'archive', '2026-12-31-change-a'),
  )
  expect(
    emittedText(
      await collect(
        reloaded.stream('archive-a', async function* () {
          yield* textChunks('after archive move')
        }),
      ),
    ),
  ).toBe('after archive move')
  await reloaded.emit('agent/turn-stopping', { agent: a })
  expect(a.steerMessages).toHaveLength(0)
  expect((await reloaded.preTool('apply-b', 'write', { file_path: specB })).kind).toBe('deny')
  reloaded.unload()

  // An archived folder on a branch or gone from main never binds as completion.
  const fresh = hostAgent('fresh-archive', { createdAt: 1 })
  agents.set('fresh-archive', fresh)
  const restarted = hostHarness(wsA.root, agents, workspaces)
  expect(
    emittedText(
      await collect(
        restarted.stream('archive-a', async function* () {
          yield* textChunks('after restart')
        }),
      ),
    ),
  ).toBe('after restart')
  await restarted.preStep(fresh, '/openspec-archive-change change-a')
  expect(
    emittedText(
      await collect(
        restarted.stream('fresh-archive', async function* () {
          yield* textChunks('still active only')
        }),
      ),
    ),
  ).toBe('still active only')
  expect((await restarted.preTool('apply-b', 'write', { file_path: specB })).kind).toBe('deny')
  await restarted.emit('agent/turn-stopping', { agent: fresh })
  expect(fresh.steerMessages).toHaveLength(0)
  restarted.unload()
})
