import { describe, expect, it } from 'vitest'
import { ConnectorInteractions, type HubRpc } from '../src/host/mesh/connector-interactions.js'
import type { InteractionView } from '../src/host/mesh/protocol.js'
import type {
  ApprovalRequestLike,
  AskUserQuestionAnswerLike,
  AskUserQuestionRequestLike,
  SessionLike,
} from '../src/host/surfaces.js'

function session(): SessionLike {
  return { id: 'session-1', header: {}, snapshotEvents: () => [] }
}

function questionRequest(): AskUserQuestionRequestLike {
  return {
    agent: { id: 'agent', session: session() },
    questions: [{ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
  }
}

function approvalRequest(): ApprovalRequestLike {
  return { agent: { id: 'agent', session: session() }, toolName: 'bash', reason: 'run tests' }
}

class FakeHub implements HubRpc {
  view: InteractionView = { state: 'open', copyId: 'abcdef' }
  readonly calls: { method: string; params: unknown }[] = []
  async call<T>(method: string, params: unknown): Promise<T> {
    this.calls.push({ method, params })
    return this.view as T
  }
}

function make(
  hub: FakeHub,
  overrides: Partial<ConstructorParameters<typeof ConnectorInteractions>[0]> = {},
) {
  return new ConnectorInteractions({
    hub,
    nodeId: 'desk',
    questionTtlMs: 10_000,
    approvalWaitMs: 10_000,
    randomHex: (length) => (length === 16 ? '0123456789abcdef' : 'abcdef'),
    ...overrides,
  })
}

describe('mesh connector interactions', () => {
  it('reports one question, waits for the Hub decision and returns the answer locally', async () => {
    const hub = new FakeHub()
    const interactions = make(hub)
    const pending = interactions.onQuestion(questionRequest(), () => new Promise(() => undefined))
    await interactions.sync()
    expect(hub.calls[0]?.method).toBe('hub.interactionReport')
    const reportCall = hub.calls[0]
    if (reportCall === undefined) throw new Error('missing report call')
    const report = (reportCall.params as { report: { nodeId: string; payload: { kind: string } } })
      .report
    expect(report.nodeId).toBe('desk')
    expect(report.payload.kind).toBe('question')
    await interactions.sync()

    hub.view = {
      state: 'answered',
      copyId: 'abcdef',
      decision: { kind: 'question', answer: { answers: [{ id: 'q1', selected: ['Yes'] }] } },
    }
    await interactions.sync()
    await expect(pending).resolves.toEqual({ answers: [{ id: 'q1', selected: ['Yes'] }] })
    expect(hub.calls.map((call) => call.method)).toContain('hub.interactionReport')
  })

  it('keeps GUI authority: a local answer wins and asks the Hub to close the card', async () => {
    const hub = new FakeHub()
    const interactions = make(hub)
    let resolveGui!: (answer: AskUserQuestionAnswerLike) => void
    const gui = new Promise<AskUserQuestionAnswerLike>((resolve) => {
      resolveGui = resolve
    })
    const pending = interactions.onQuestion(questionRequest(), () => gui)
    await interactions.sync()
    resolveGui({ answers: [{ id: 'q1', selected: ['No'] }] })
    await expect(pending).resolves.toEqual({ answers: [{ id: 'q1', selected: ['No'] }] })
    await interactions.sync()
    const close = hub.calls.find((call) => call.method === 'hub.interactionClose')
    expect(close?.params).toMatchObject({
      nodeId: 'desk',
      state: 'closed',
      outcomeText: 'Answered in the GUI.',
    })
  })

  it('returns the first substantive approval from Telegram', async () => {
    const hub = new FakeHub()
    const interactions = make(hub)
    const pending = interactions.onApproval(
      approvalRequest(),
      () => new Promise(() => 'unavailable'),
    )
    await interactions.sync()
    const report = hub.calls.find((call) => call.method === 'hub.interactionReport')?.params as {
      report: { payload: { kind: string; toolName: string; reason?: string } }
    }
    expect(report.report.payload).toMatchObject({
      kind: 'approval',
      toolName: 'bash',
      reason: 'run tests',
    })
    hub.view = {
      state: 'answered',
      copyId: 'abcdef',
      decision: { kind: 'approval', outcome: 'allowed-once' },
    }
    await interactions.sync()
    await expect(pending).resolves.toBe('allowed-once')
  })

  it('fails approval closed when the Hub expires or closes the request', async () => {
    const hub = new FakeHub()
    const interactions = make(hub)
    const pending = interactions.onApproval(approvalRequest(), () => new Promise(() => undefined))
    await interactions.sync()
    hub.view = { state: 'expired', copyId: 'abcdef' }
    await interactions.sync()
    await expect(pending).resolves.toBe('unavailable')
  })

  it('returns NO_PROVIDER and closes the card when a question TTL expires', async () => {
    const hub = new FakeHub()
    const interactions = make(hub, { questionTtlMs: 30 })
    const pending = interactions.onQuestion(questionRequest(), () => new Promise(() => undefined))
    await interactions.sync()
    await expect(pending).rejects.toMatchObject({ code: 'NO_PROVIDER' })
    await interactions.sync()
    const close = hub.calls.find((call) => call.method === 'hub.interactionClose')
    expect(close?.params).toMatchObject({ state: 'expired' })
    interactions.stop()
  })

  it('returns NO_PROVIDER when the Hub expires a question first', async () => {
    const hub = new FakeHub()
    const interactions = make(hub)
    const pending = interactions.onQuestion(questionRequest(), () => new Promise(() => undefined))
    await interactions.sync()
    hub.view = { state: 'expired', copyId: 'abcdef' }
    await interactions.sync()
    await expect(pending).rejects.toMatchObject({ code: 'NO_PROVIDER' })
    expect(
      (interactions as unknown as { closing: Map<string, unknown>; pending: Map<string, unknown> })
        .closing.size,
    ).toBe(0)
    expect((interactions as unknown as { pending: Map<string, unknown> }).pending.size).toBe(0)
  })

  it('does not keep a closing RPC for a GUI answer that beat the first report', async () => {
    const hub = new FakeHub()
    const interactions = make(hub)
    const pending = interactions.onQuestion(questionRequest(), () =>
      Promise.resolve({ answers: [{ id: 'q1', selected: ['Yes'] }] }),
    )
    await expect(pending).resolves.toEqual({ answers: [{ id: 'q1', selected: ['Yes'] }] })
    await interactions.sync()
    expect(hub.calls.some((call) => call.method === 'hub.interactionClose')).toBe(false)
    expect((interactions as unknown as { closing: Map<string, unknown> }).closing.size).toBe(0)
  })
})
