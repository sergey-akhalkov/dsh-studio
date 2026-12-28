import { describe, expect, it } from 'vitest'
import {
  applyHubCommand,
  DRAFT_KEY,
  HubStateMachine,
  renderInteractionCard,
} from '../src/host/mesh/model.js'
import {
  emptyHubState,
  type HubCommand,
  type HubState,
  type InteractionReport,
  interactionKey,
} from '../src/host/mesh/protocol.js'

function bound(): HubState {
  return applyHubCommand(emptyHubState(), { type: 'hub.bind', chatId: -1001, ownerId: 7 })
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`)
  return value
}

function questionReport(overrides: Partial<InteractionReport> = {}): InteractionReport {
  return {
    nodeId: 'desk',
    sessionId: 'session-1',
    title: 'Fix tests',
    callRef: '0123456789abcdef',
    copyId: 'abcdef',
    createdAt: 1000,
    expiresAt: 2000,
    payload: {
      kind: 'question',
      questions: [
        {
          id: 'q1',
          question: 'Which colour?',
          options: [{ label: 'Red' }, { label: 'Blue' }],
          multiSelect: false,
          approvalIntent: false,
        },
      ],
    },
    ...overrides,
  }
}

describe('mesh Hub state machine', () => {
  it('deduplicates received updates and retires only consumed ids', () => {
    let state = applyHubCommand(emptyHubState(), {
      type: 'tg.receive',
      updates: [{ update_id: 10 }, { update_id: 11 }],
      nextOffset: 12,
    })
    state = applyHubCommand(state, {
      type: 'tg.receive',
      updates: [{ update_id: 11 }, { update_id: 12 }],
      nextOffset: 13,
    })
    expect(state.telegramFetchOffset).toBe(13)
    expect(state.pendingUpdates.map((update) => update.update_id)).toEqual([10, 11, 12])
    state = applyHubCommand(state, { type: 'tg.consume', updateIds: [10, 11] })
    expect(state.pendingUpdates.map((update) => update.update_id)).toEqual([12])
    expect(state.consumedUpdateIds).toEqual([10, 11])
  })

  it('deduplicates connector events and keeps order until acknowledged', () => {
    const event = {
      id: 'desk:s:1:assistant',
      nodeId: 'desk',
      kind: 'assistant' as const,
      sessionId: 's',
      seq: 1,
      text: 'hello',
      createdAt: 1,
    }
    let state = applyHubCommand(emptyHubState(), { type: 'events.ingest', events: [event] })
    state = applyHubCommand(state, { type: 'events.ingest', events: [event] })
    expect(state.pendingEvents).toEqual([event])
    state = applyHubCommand(state, { type: 'events.consume', ids: [event.id] })
    expect(state.pendingEvents).toEqual([])
    expect(state.seenEventIds).toEqual([event.id])
  })

  it('creates one card and persists its message id when the send settles', () => {
    const report = questionReport()
    let state = applyHubCommand(bound(), { type: 'interaction.report', report, threadId: 44 })
    const key = interactionKey('desk', report.callRef)
    expect(state.interactions[key]?.state).toBe('open')
    expect(state.outbox).toHaveLength(1)
    expect(state.outbox[0]?.purpose).toBe('card')
    const interaction = must(state.interactions[key], 'interaction')
    const card = renderInteractionCard(interaction)
    expect(card.text).toContain('Which colour?')
    expect(card.replyMarkup[0]?.[0]?.callback_data).toMatch(/^mq:/)
    // A duplicate report is idempotent.
    state = applyHubCommand(state, { type: 'interaction.report', report, threadId: 44 })
    expect(state.outbox).toHaveLength(1)
    state = applyHubCommand(state, {
      type: 'outbox.claim',
      id: must(state.outbox[0], 'outbox item').id,
      nodeId: 'desk',
      term: 1,
      epoch: 1,
    })
    state = applyHubCommand(state, {
      type: 'outbox.settle',
      id: must(state.outbox[0], 'outbox item').id,
      status: 'sent',
      messageId: 900,
    })
    expect(state.interactions[key]?.messageId).toBe(900)
    expect(state.outbox).toHaveLength(0)
  })

  it('settles a single-select question on the first option and ignores a late answer', () => {
    const report = questionReport()
    let state = applyHubCommand(bound(), { type: 'interaction.report', report, threadId: 44 })
    const key = interactionKey('desk', report.callRef)
    const first = {
      type: 'interaction.selection' as const,
      nodeId: 'desk',
      callRef: report.callRef,
      copyId: report.copyId,
      questionIndex: 0,
      optionIndex: 1,
    }
    state = applyHubCommand(state, first)
    expect(state.interactions[key]?.state).toBe('answered')
    expect(state.interactions[key]?.decision).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: ['Blue'] }] },
    })
    expect(state.outbox.some((item) => item.purpose === 'card-outcome')).toBe(true)
    state = applyHubCommand(state, { ...first, optionIndex: 0 })
    expect(state.interactions[key]?.decision).toEqual({
      kind: 'question',
      answer: { answers: [{ id: 'q1', selected: ['Blue'] }] },
    })
  })

  it('toggles a multi-select form and resolves only a complete batch', () => {
    const report = questionReport({
      payload: {
        kind: 'question',
        questions: [
          {
            id: 'q1',
            question: 'One?',
            options: [{ label: 'A' }, { label: 'B' }],
            multiSelect: true,
            approvalIntent: false,
          },
          {
            id: 'q2',
            question: 'Two?',
            options: [{ label: 'X' }, { label: 'Y' }],
            multiSelect: false,
            approvalIntent: false,
          },
        ],
      },
    })
    let state = applyHubCommand(bound(), { type: 'interaction.report', report, threadId: 44 })
    const key = interactionKey('desk', report.callRef)
    const select = (questionIndex: number, optionIndex: number) =>
      applyHubCommand(state, {
        type: 'interaction.selection',
        nodeId: 'desk',
        callRef: report.callRef,
        copyId: report.copyId,
        questionIndex,
        optionIndex,
      })
    state = select(0, 0)
    state = select(0, 1)
    state = applyHubCommand(state, {
      type: 'interaction.done',
      nodeId: 'desk',
      callRef: report.callRef,
      copyId: report.copyId,
    })
    expect(state.interactions[key]?.state).toBe('open')
    state = select(1, 1)
    state = applyHubCommand(state, {
      type: 'interaction.done',
      nodeId: 'desk',
      callRef: report.callRef,
      copyId: report.copyId,
    })
    expect(state.interactions[key]?.state).toBe('answered')
    expect(state.interactions[key]?.decision).toEqual({
      kind: 'question',
      answer: {
        answers: [
          { id: 'q1', selected: ['A', 'B'] },
          { id: 'q2', selected: ['Y'] },
        ],
      },
    })
  })

  it('lets the first approval decision win and queued edit removes the keyboard', () => {
    const report: InteractionReport = {
      ...questionReport({ callRef: 'fedcba9876543210' }),
      payload: { kind: 'approval', toolName: 'bash', reason: 'run tests' },
    }
    let state = applyHubCommand(bound(), { type: 'interaction.report', report, threadId: 44 })
    const key = interactionKey('desk', report.callRef)
    const decide = (outcome: 'allowed-once' | 'rejected') =>
      applyHubCommand(state, {
        type: 'interaction.decide',
        nodeId: 'desk',
        callRef: report.callRef,
        decision: { kind: 'approval', outcome },
        outcomeText: outcome === 'allowed-once' ? 'Allowed once' : 'Rejected',
      })
    state = decide('allowed-once')
    state = decide('rejected')
    expect(state.interactions[key]?.decision).toEqual({ kind: 'approval', outcome: 'allowed-once' })
    expect(state.outbox.some((item) => item.purpose === 'card-outcome')).toBe(true)
  })

  it('marks a card send as unknown after same-term re-activation without retrying it', () => {
    const report = questionReport()
    let state = applyHubCommand(bound(), { type: 'interaction.report', report, threadId: 44 })
    const id = must(state.outbox[0], 'outbox item').id
    state = applyHubCommand(state, {
      type: 'outbox.claim',
      id,
      nodeId: 'desk',
      term: 2,
      epoch: 1,
    })
    state = applyHubCommand(state, {
      type: 'outbox.recover',
      nodeId: 'desk',
      term: 2,
      epoch: 2,
    })
    expect(state.outbox.find((item) => item.id === id)).toBeUndefined()
    expect(state.attention.some((item) => item.kind === 'unknown')).toBe(true)
  })

  it('stores and clears the owner new-session draft', () => {
    const machine = new HubStateMachine()
    machine.apply(1, 1, {
      type: 'draft.set',
      key: DRAFT_KEY,
      draft: { id: DRAFT_KEY, stage: 'idea', nodeId: 'desk', updatedAt: 1 },
    })
    expect(machine.state.drafts[DRAFT_KEY]?.stage).toBe('idea')
    machine.apply(2, 1, { type: 'draft.set', key: DRAFT_KEY })
    expect(machine.state.drafts[DRAFT_KEY]).toBeUndefined()
  })

  it('does not re-enqueue a terminal outbox id after failover replay', () => {
    const item = {
      id: 'message:event-1:0',
      kind: 'send' as const,
      chatId: -1001,
      text: 'hello',
      purpose: 'message' as const,
      priority: 2,
      createdAt: 1,
    }
    let state = applyHubCommand(bound(), { type: 'outbox.enqueue', items: [item] })
    const id = must(state.outbox[0], 'outbox item').id
    state = applyHubCommand(state, {
      type: 'outbox.claim',
      id,
      nodeId: 'desk',
      term: 1,
      epoch: 1,
    })
    state = applyHubCommand(state, {
      type: 'outbox.settle',
      id,
      status: 'sent',
      messageId: 10,
    })
    expect(state.outbox).toHaveLength(0)
    expect(state.completedOutboxIds).toContain(id)
    state = applyHubCommand(state, { type: 'outbox.enqueue', items: [item] })
    expect(state.outbox).toHaveLength(0)
  })

  it('merges topic patches atomically in either order without losing fields', () => {
    const initial = applyHubCommand(bound(), {
      type: 'topic.bind',
      topic: {
        nodeId: 'desk',
        sessionId: 's1',
        threadId: 55,
        title: 'Old title',
        createdAt: 1,
      },
    })
    const patches: HubCommand[] = [
      { type: 'topic.patch', nodeId: 'desk', sessionId: 's1', verbose: true },
      { type: 'topic.patch', nodeId: 'desk', sessionId: 's1', title: 'New title' },
      { type: 'topic.patch', nodeId: 'desk', sessionId: 's1', pinnedMessageId: 77 },
    ]
    for (const order of ['forward', 'reverse'] as const) {
      const ordered = order === 'forward' ? patches : [...patches].reverse()
      let state = initial
      for (const patch of ordered) state = applyHubCommand(state, patch)
      const topic = must(state.topics['desk\u0000s1'], 'patched topic')
      expect(topic.title).toBe('New title')
      expect(topic.verbose).toBe(true)
      expect(topic.pinnedMessageId).toBe(77)
      expect(topic.threadId).toBe(55)
    }
  })
})
