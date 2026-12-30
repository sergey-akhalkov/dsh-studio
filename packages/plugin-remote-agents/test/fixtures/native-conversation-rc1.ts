import type { HistoryEvent } from '../../src/client/types.js'

/** Valid DSH 0.4.0-rc.2 conversation transcript: user, reasoning, assistant text, tool call/result, turn end. */
export const NATIVE_CONVERSATION_FIXTURE: readonly HistoryEvent[] = [
  { seq: 0, type: 'turn/start', time: 1_000, data: { turn: 1 } },
  { seq: 1, type: 'step/start', time: 1_001, data: { turn: 1, step: 1 } },
  {
    seq: 2,
    type: 'user/message',
    time: 1_002,
    surfaceOp: 'append',
    data: {
      id: 'msg-user-1',
      role: 'user',
      content: [{ type: 'text', text: 'Run the tests' }],
      source: { kind: 'user', rpcId: 'req-1' },
    },
  },
  {
    seq: 3,
    type: 'assistant/message',
    time: 1_003,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'msg-assistant-1',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'Checking the repository first.' },
          { type: 'text', text: 'I will run the tests.' },
          {
            type: 'tool-call',
            id: 'call-1',
            name: 'shell',
            arguments: '{"command":"npm test"}',
          },
        ],
      },
      stream: [],
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 30,
      },
    },
  },
  {
    seq: 4,
    type: 'tool/call',
    time: 1_004,
    data: {
      turn: 1,
      step: 1,
      callId: 'call-1',
      name: 'shell',
      arguments: '{"command":"npm test"}',
    },
  },
  {
    seq: 5,
    type: 'tool/result',
    time: 1_005,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'msg-tool-1',
        role: 'tool',
        content: [{ type: 'text', text: 'all tests passed' }],
        source: { kind: 'tool', callId: 'call-1', toolName: 'shell' },
      },
    },
  },
  { seq: 6, type: 'step/end', time: 1_006, data: { turn: 1, step: 1 } },
  {
    seq: 7,
    type: 'assistant/message',
    time: 1_007,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'msg-assistant-2',
        role: 'assistant',
        content: [{ type: 'text', text: 'Tests passed.' }],
      },
      stream: [],
    },
  },
  {
    seq: 8,
    type: 'turn/end',
    time: 1_008,
    data: { turn: 1, reason: { kind: 'completed' } },
  },
]

/** Valid replacement/compaction surface operation with every shadowed surface node cited. */
export const NATIVE_COMPACTION_FIXTURE: readonly HistoryEvent[] = [
  ...NATIVE_CONVERSATION_FIXTURE,
  {
    seq: 9,
    type: 'user/message',
    time: 1_009,
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 7 },
    sourceEventSeqs: [2, 3, 5, 7],
    data: {
      id: 'msg-compact-1',
      role: 'user',
      content: [{ type: 'text', text: 'Conversation summary' }],
      source: { kind: 'compact-checkpoint' },
    },
  },
]

/** Valid pending-interaction transcript with an in-flight tool call awaiting approval. */
export const NATIVE_PENDING_INTERACTION_FIXTURE: readonly HistoryEvent[] = [
  ...NATIVE_CONVERSATION_FIXTURE.slice(0, 4),
  {
    seq: 4,
    type: 'approval/request',
    time: 1_004,
    ignorable: true,
    data: { toolName: 'shell', callId: 'call-1', reason: 'Run tests' },
  },
]

/** Valid unknown ignorable event keeping opaque extension metadata verbatim. */
export const NATIVE_IGNORABLE_EVENT: HistoryEvent = {
  seq: 10,
  type: 'plugin:example/note',
  time: 1_010,
  ignorable: true,
  surfaceOp: { custom: true },
  sourceEventSeqs: { custom: [1, 2] },
  data: { note: 'metadata' },
}
