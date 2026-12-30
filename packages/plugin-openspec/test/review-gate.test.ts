import { describe, expect, it, vi } from 'vitest'
import type { CanonicalAdmission } from '../src/host/review-admission.ts'
import type { GateChunk } from '../src/host/review-gate.ts'
import { GATE_NOTICES, ReviewGate } from '../src/host/review-gate.ts'

const workspace = '/ws'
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

function makeGate(
  states: Record<string, CanonicalAdmission>,
  options: {
    evaluate?: (workspace: string, change: string) => Promise<CanonicalAdmission>
    callable?: (sessionId: string, tool: string) => boolean
  } = {},
) {
  return new ReviewGate({
    workspaceOf: () => workspace,
    changesOf: () => ['change-a', 'change-b'],
    evaluateCanonical: options.evaluate ?? (async (_ws, change) => states[change] ?? pending),
    isReviewerCallable: options.callable ?? (() => true),
  })
}

function textChunks(text: string): GateChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'completed' } },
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
    { type: 'finish', reason: { kind: 'completed' } },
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

function stream(
  gate: ReviewGate,
  sessionId: string,
  source: () => AsyncIterable<GateChunk>,
  purpose?: string,
) {
  return gate.stream({ sessionId, ...(purpose === undefined ? {} : { purpose }) }, source)
}

const allow = async () => ({ kind: 'allow' })

describe('binding and roles', () => {
  it('keeps Explore unbound and answers normally before consent', async () => {
    const gate = makeGate({})
    gate.observeText('explore', '/openspec-explore Переделать память Hindsight change-a')
    expect(gate.specFlow('explore')).toBe(true)
    expect(gate.binding('explore')).toBeUndefined()
    expect(gate.mode('explore')).toBe('explore')
    gate.observeToolIntent('explore', 'read', {
      file_path: '/ws/openspec/changes/change-a/proposal.md',
    })
    expect(gate.binding('explore')).toBeUndefined()
    const output = await collect(
      stream(gate, 'explore', async function* () {
        yield* textChunks('Уточняю задачу')
      }),
    )
    expect(emittedText(output)).toBe('Уточняю задачу')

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

  it('selects only the explicitly named change and isolates two authors', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending, 'change-b': pass }
    const gate = makeGate(states)
    gate.observeText('a', '/openspec-apply-change change-a')
    gate.observeText('b', 'Продолжай change-b')
    expect(gate.binding('a')?.change).toBe('change-a')
    expect(gate.binding('b')?.change).toBe('change-b')
    const outputA = await collect(
      stream(gate, 'a', async function* () {
        yield* textChunks('текст A')
      }),
    )
    const outputB = await collect(
      stream(gate, 'b', async function* () {
        yield* textChunks('текст B')
      }),
    )
    expect(emittedText(outputA)).not.toContain('текст A')
    expect(emittedText(outputA)).toContain('Независимое ревью')
    expect(emittedText(outputA)).toContain('subagent_codex')
    expect(emittedText(outputB)).toContain('текст B')
  })

  it('distinguishes reviewer children from generic implementer children', async () => {
    const gate = makeGate({ 'change-a': pending })
    gate.observeText('parent', '/openspec-apply-change change-a')
    expect(
      await gate.preTool({ agent: { id: 'parent' }, name: 'subagent_codex', arguments: {} }, allow),
    ).toMatchObject({ kind: 'allow' })
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
    gate.observeSubagentStart({ id: 'reviewer', parentSessionId: 'parent', provider: 'codex' })
    gate.observeSubagentStart({ id: 'worker', parentSessionId: 'parent', provider: 'spawn' })
    expect(gate.binding('reviewer')?.role).toBe('reviewer')
    expect(gate.binding('worker')?.role).toBe('implementer')
    expect(gate.binding('worker')?.change).toBe('change-a')
    const reviewOutput = await collect(
      stream(gate, 'reviewer', async function* () {
        yield* textChunks('PASS verdict')
      }),
    )
    expect(emittedText(reviewOutput)).toContain('PASS verdict')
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
      { agent: { id: 'parent' }, name: 'subagent_codex', arguments: {} },
      allow,
    )
    expect(duplicate.kind).toBe('deny')
    expect(duplicate.reason).toContain('already in progress')
  })

  it('refuses a reviewer call on an incomplete plan or pending new change', async () => {
    const gate = makeGate({})
    gate.observeText('p', '/openspec-propose')
    const pendingDenied = await gate.preTool(
      { agent: { id: 'p' }, name: 'subagent_codex', arguments: {} },
      allow,
    )
    expect(pendingDenied.kind).toBe('deny')
    expect(pendingDenied.reason).toContain('Полный план')
    gate.observeText('s', '/openspec-apply-change change-a')
    const gateIncomplete = makeGate({ 'change-a': { state: 'incomplete', reason: 'missing' } })
    gateIncomplete.observeText('s', '/openspec-apply-change change-a')
    const incompleteDenied = await gateIncomplete.preTool(
      { agent: { id: 's' }, name: 'subagent_codex', arguments: {} },
      allow,
    )
    expect(incompleteDenied.kind).toBe('deny')
    expect(incompleteDenied.reason).toContain('Полный план')
    expect((await gateIncomplete.stateFor('s')).overlay).toBeUndefined()
  })

  it('rebuilds from the session log and clears bindings on archive', () => {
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
    gate.archiveChange('change-a')
    expect(gate.binding('reloaded')).toBeUndefined()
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

  it('releases an archived buffer and passes unbound, auxiliary and disposed streams', async () => {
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
        'compaction',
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
      await gate.preTool({ agent: { id: 's' }, name: 'subagent_codex', arguments: {} }, allow),
    ).toMatchObject({ kind: 'allow' })
    expect((await gate.stateFor('s')).overlay).toBe('reviewing')
    gate.observeSubagentStart({ id: 'rev', parentSessionId: 's', provider: 'codex' })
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

  it('uses the next callable fallback after a technical reviewer failure and marks unavailable when none remain', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const callable = (_sessionId: string, tool: string) =>
      tool === 'subagent_codex' || tool === 'subagent_claude_code'
    const gate = makeGate(states, { callable })
    gate.observeText('s', '/openspec-apply-change change-a')
    await gate.preTool({ agent: { id: 's' }, name: 'subagent_codex', arguments: {} }, allow)
    gate.observeSubagentStart({ id: 'rev', parentSessionId: 's', provider: 'codex' })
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

    await gate.preTool({ agent: { id: 's' }, name: 'subagent_claude_code', arguments: {} }, allow)
    gate.observeSubagentStart({ id: 'rev2', parentSessionId: 's', provider: 'claude-code' })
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
    const steerAfter = vi.fn()
    await gate.onTurnStopping({ id: 's', steerAfter })
    expect(steerAfter).not.toHaveBeenCalled()
  })

  it('hides model text and offers draft discussion when no reviewer is callable', async () => {
    const gate = makeGate({ 'change-a': pending }, { callable: () => false })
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
      { agent: { id: 's' }, name: 'subagent_codex', arguments: {} },
      allow,
    )
    expect(denied.kind).toBe('deny')
    expect(denied.reason).toContain('explicit retry')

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
      await gate.preTool({ agent: { id: 's' }, name: 'subagent_codex', arguments: {} }, allow),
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
})

describe('implementation guard and multi-session lifecycle', () => {
  it('denies managed mutations outside planning paths before PASS and after reviewer failure', async () => {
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

  it('isolates concurrent sessions through reviewer work, edit, unload/reload and archive', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending, 'change-b': pending }
    const gate = makeGate(states)
    gate.observeText('a', '/openspec-apply-change change-a')
    gate.observeText('b', '/openspec-apply-change change-b')
    gate.observeText('u', 'обычный вопрос')
    expect(gate.binding('u')).toBeUndefined()
    expect(
      emittedText(
        await collect(
          stream(gate, 'u', async function* () {
            yield* textChunks('ответ')
          }),
        ),
      ),
    ).toBe('ответ')

    await gate.preTool({ agent: { id: 'a' }, name: 'subagent_codex', arguments: {} }, allow)
    gate.observeSubagentStart({ id: 'reviewer-a', parentSessionId: 'a', provider: 'codex' })
    expect(
      emittedText(
        await collect(
          stream(gate, 'reviewer-a', async function* () {
            yield* textChunks('verdict')
          }),
        ),
      ),
    ).toBe('verdict')
    expect(
      emittedText(
        await collect(
          stream(gate, 'a', async function* () {
            yield* textChunks('план a')
          }),
        ),
      ),
    ).not.toContain('план a')
    expect(gate.binding('b')?.change).toBe('change-b')
    await gate.observeSubagentEnd({
      id: 'reviewer-a',
      parentSessionId: 'a',
      provider: 'codex',
      stopReason: 'completed',
    })

    states['change-a'] = pass
    const buffered = await collect(
      stream(gate, 'a', async function* () {
        yield* textChunks('проходит')
        states['change-a'] = { state: 'stale', reason: 'external edit' }
      }),
    )
    expect(emittedText(buffered)).not.toContain('проходит')
    expect(emittedText(buffered)).toContain('План изменился после ревью')

    gate.dispose()
    expect(
      emittedText(
        await collect(
          stream(gate, 'b', async function* () {
            yield* textChunks('после dispose')
          }),
        ),
      ),
    ).toBe('после dispose')

    const reloaded = makeGate(states)
    reloaded.rebuildFromAgents([
      {
        id: 'b',
        session: {
          header: { createdAt: 1 },
          snapshotEvents: () => [
            {
              type: 'user/message',
              data: { content: [{ type: 'text', text: '/openspec-apply-change change-b' }] },
            },
          ],
        },
      },
    ])
    expect(reloaded.binding('b')?.change).toBe('change-b')
    reloaded.archiveChange('change-b')
    expect(reloaded.binding('b')).toBeUndefined()
  })

  it('rebuilds an in-flight reviewer child from the parent log and releases everything on unload', async () => {
    const states: Record<string, CanonicalAdmission> = { 'change-a': pending }
    const gate = makeGate(states)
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
              arguments: '{}',
            },
          },
        ],
      },
    }
    const child = {
      id: 'child',
      session: {
        header: { parentSession: 'parent', origin: 'subagent', createdAt: 2 },
        snapshotEvents: () => [],
      },
    }
    gate.rebuildFromAgents([child, parent])
    expect(gate.binding('parent')?.change).toBe('change-a')
    expect(gate.binding('child')).toMatchObject({ change: 'change-a', role: 'reviewer' })
    expect((await gate.stateFor('parent')).overlay).toBe('reviewing')
    const held = collect(
      stream(gate, 'parent', async function* () {
        yield* textChunks('удержанный ответ')
      }),
    )
    gate.dispose()
    expect(await held).toEqual([])
    expect(gate.disposed).toBe(true)
    expect(gate.binding('parent')).toBeUndefined()
    expect(gate.binding('child')).toBeUndefined()

    const fresh = makeGate(states)
    fresh.rebuildFromAgents([parent])
    expect(fresh.binding('parent')?.change).toBe('change-a')
    expect(fresh.binding('parent')?.role).toBe('author')
  })
})
