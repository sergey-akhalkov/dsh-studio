import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertSnapshotSafe,
  FileRaftStorage,
  type LogEntry,
  legacyBackupPath,
  RAFT_STATE_FORMAT,
  RAFT_STATE_VERSION,
  RaftNode,
  type RaftPersistedStateV2,
  type RaftTransport,
  readLegacyBackup,
  restoreRaftStateBackup,
} from '@dsh-studio/mesh-core'
import { describe, expect, it } from 'vitest'
import { deriveMeshPsk } from '../src/host/mesh/auto-cluster.js'
import type { HubTelegram } from '../src/host/mesh/hub.js'
import { applyHubCommand, DRAFT_KEY, HubStateMachine } from '../src/host/mesh/model.js'
import {
  emptyHubState,
  type HubCommand,
  type HubState,
  interactionKey,
  topicKey,
} from '../src/host/mesh/protocol.js'
import { MeshRuntime } from '../src/host/mesh/runtime.js'
import type { SessionControllerLike, SessionsLike } from '../src/host/surfaces.js'
import type { TelegramMessage, TelegramUpdate } from '../src/host/telegram-client.js'

const UNUSED_TRANSPORT: RaftTransport = {
  requestVote: () => Promise.reject(new Error('unexpected RequestVote')),
  appendEntries: () => Promise.reject(new Error('unexpected AppendEntries')),
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function stateOf(storage: FileRaftStorage<HubState>): RaftPersistedStateV2<HubState> | null {
  const value = storage.load()
  if (value === null || !('format' in value)) return null
  return value
}

describe('Telegram Hub state snapshots and legacy Raft migration', () => {
  it('compacts and restores complete Hub state without transcripts, attachments or secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-mesh-hub-snapshot-'))
    const statePath = join(dir, 'raft-desk.json')
    const storage = new FileRaftStorage<HubState>({ path: statePath })
    const { machine, node } = makeNode(storage, 5)
    try {
      await node.start()
      await waitFor(() => node.isActiveLeader())
      const boundedPayload = `bounded-outbox-payload:${'x'.repeat(1000)}`
      const interactionReport = {
        nodeId: 'desk',
        sessionId: 's1',
        title: 'Task',
        callRef: 'call-1',
        copyId: 'copy-1',
        payload: { kind: 'approval' as const, toolName: 'shell', reason: 'run tests' },
        createdAt: 1400,
        expiresAt: 9_999_999_999_999,
      }
      const commands: readonly HubCommand[] = [
        { type: 'hub.bind', chatId: -1001, ownerId: 7 },
        {
          type: 'tg.receive',
          nextOffset: 11,
          updates: [
            {
              update_id: 10,
              message: {
                message_id: 10,
                chat: { id: -1001, type: 'supergroup' },
                from: { id: 7 },
                text: 'hello',
              },
            },
          ],
        },
        {
          type: 'events.ingest',
          events: [
            {
              id: 'desk:s1:seq:5:assistant',
              nodeId: 'desk',
              kind: 'assistant',
              sessionId: 's1',
              seq: 5,
              title: 'Task',
              text: 'bounded assistant summary',
              turn: 1,
              createdAt: 1200,
            },
          ],
        },
        {
          type: 'topic.bind',
          topic: {
            nodeId: 'desk',
            sessionId: 's1',
            threadId: 501,
            title: 'Task',
            createdAt: 1100,
          },
        },
        {
          type: 'actions.register',
          actions: {
            'act-1': { kind: 'select-session', nodeId: 'desk', sessionId: 's1' },
            'act-2': { kind: 'page', offset: 0, scope: 'sessions' },
          },
        },
        {
          type: 'draft.set',
          key: DRAFT_KEY,
          draft: {
            id: 'draft-1',
            stage: 'idea',
            nodeId: 'desk',
            workspaceId: 'ws-1',
            updatedAt: 1300,
          },
        },
        { type: 'interaction.report', report: interactionReport },
        {
          type: 'outbox.enqueue',
          items: [
            {
              id: 'out-bounded',
              kind: 'send',
              chatId: -1001,
              text: boundedPayload,
              format: 'html',
              replyMarkup: [[{ text: 'Open', callback_data: 'cb:1' }]],
              purpose: 'message',
              priority: 1,
              createdAt: 1500,
            },
          ],
        },
        {
          type: 'attention.add',
          item: {
            id: 'attention-extra',
            kind: 'question',
            nodeId: 'desk',
            sessionId: 's1',
            text: 'Needs review',
            createdAt: 1600,
          },
        },
        { type: 'tg.consume', updateIds: [10] },
        {
          type: 'interaction.decide',
          nodeId: 'desk',
          callRef: 'call-1',
          decision: { kind: 'approval', outcome: 'allowed-once' },
          outcomeText: 'Allowed once',
        },
        {
          type: 'draft.set',
          key: DRAFT_KEY,
          draft: {
            id: 'draft-1',
            stage: 'creating',
            nodeId: 'desk',
            workspaceId: 'ws-1',
            requestId: 'create-1',
            updatedAt: 1700,
          },
        },
      ]
      for (const command of commands) await node.propose(command)
      await waitFor(() => {
        const persisted = stateOf(storage)
        return (
          persisted?.snapshot?.index === 10 &&
          persisted.entries.length === 3 &&
          persisted.format === RAFT_STATE_FORMAT &&
          persisted.version === RAFT_STATE_VERSION
        )
      })
      const beforeRestart = JSON.parse(JSON.stringify(node.state)) as HubState
      expect(machine.state).toEqual(beforeRestart)
      const persisted = stateOf(storage)
      expect(persisted?.snapshot).not.toBeNull()
      const snapshotState = persisted?.snapshot?.state
      if (snapshotState === undefined) throw new Error('missing persisted snapshot')

      assertSnapshotSafe(snapshotState)
      expect(snapshotState.boundChatId).toBe(-1001)
      expect(snapshotState.topics[topicKey('desk', 's1')]).toMatchObject({
        threadId: 501,
        title: 'Task',
      })
      expect(snapshotState.actions['act-1']).toEqual({
        kind: 'select-session',
        nodeId: 'desk',
        sessionId: 's1',
      })
      expect(snapshotState.drafts[DRAFT_KEY]).toMatchObject({ id: 'draft-1', stage: 'idea' })
      expect(snapshotState.interactions[interactionKey('desk', 'call-1')]).toMatchObject({
        state: 'open',
        payload: { kind: 'approval', toolName: 'shell' },
      })
      expect(snapshotState.outbox.map((item) => item.id)).toEqual(
        expect.arrayContaining(['card:call-1', 'out-bounded']),
      )
      expect(snapshotState.outbox.find((item) => item.id === 'out-bounded')?.text).toBe(
        boundedPayload,
      )
      expect(snapshotState.attention.map((item) => item.id)).toEqual(
        expect.arrayContaining(['attention-extra', 'interaction:desk\u0000call-1']),
      )
      expect(snapshotState.pendingUpdates).toHaveLength(1)
      expect(snapshotState.pendingEvents).toHaveLength(1)
      const serialized = JSON.stringify(snapshotState)
      expect(serialized).not.toMatch(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/)
      expect(serialized).not.toMatch(
        /"(?:transcripts?|attachments?|privateKeys?|credentials?|sessionLog|sessionTranscript|helperTranscripts?)"/i,
      )
      expect(new HubStateMachine(snapshotState).state).toEqual(snapshotState)
      await node.stop()

      const restored = makeNode(storage, 5)
      await restored.node.start()
      try {
        await waitFor(
          () =>
            JSON.stringify(restored.node.state) === JSON.stringify(beforeRestart) &&
            JSON.stringify(restored.machine.state) === JSON.stringify(beforeRestart),
        )
        expect(restored.node.state.interactions[interactionKey('desk', 'call-1')]?.state).toBe(
          'answered',
        )
        expect(restored.node.state.drafts[DRAFT_KEY]?.stage).toBe('creating')
        expect(restored.node.state.pendingUpdates).toEqual([])
        expect(restored.node.state.outbox.some((item) => item.id === 'outcome:call-1')).toBe(true)
      } finally {
        await restored.node.stop()
      }
    } finally {
      await node.stop().catch(() => undefined)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads a legacy Telegram Raft file, backs it up before v2, and restores the rollback state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-mesh-legacy-raft-'))
    const stateDir = join(dir, 'state')
    mkdirSync(stateDir, { recursive: true })
    const statePath = join(stateDir, 'raft-desk.json')
    const backupPath = legacyBackupPath(statePath)
    const legacy = {
      currentTerm: 1,
      votedFor: 'desk',
      log: [
        {
          index: 1,
          term: 1,
          command: { type: 'hub.bind', chatId: -1001, ownerId: 7 },
        },
        {
          index: 2,
          term: 1,
          command: {
            type: 'topic.bind',
            topic: {
              nodeId: 'desk',
              sessionId: 's-legacy',
              threadId: 501,
              title: 'Legacy task',
              createdAt: 100,
            },
          },
        },
        {
          index: 3,
          term: 1,
          command: {
            type: 'actions.register',
            actions: {
              'legacy-action': { kind: 'select-session', nodeId: 'desk', sessionId: 's-legacy' },
            },
          },
        },
      ],
      commitIndex: 3,
    }
    writeFileSync(statePath, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8')
    const telegram = new RuntimeTelegram()
    const psk = deriveMeshPsk('123456:TEST-OWNER-TOKEN')
    const runtime = new MeshRuntime({
      nodeId: 'desk',
      label: 'Desk',
      ownerId: 7,
      chatId: -1001,
      mesh: {
        listenHost: '127.0.0.1',
        listenPort: 0,
        peers: [],
        heartbeatIntervalMs: 20,
        electionTimeoutMs: 40,
        leaseDurationMs: 30,
        rpcTimeoutMs: 50,
        handoffDelayMs: 0,
        pollTimeoutSec: 1,
      },
      stateDir,
      psk: { key: psk, identity: 'desk' },
      telegram,
      sessions: { get: () => undefined, flush: async () => true } satisfies SessionsLike,
      controller: {
        list: async () => ({ items: [] }),
        prompt: async () => ({ accepted: true }),
        cancel: () => ({ accepted: true }),
        resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
      } satisfies SessionControllerLike,
    })
    try {
      await runtime.start()
      await waitFor(
        () =>
          existsSync(backupPath) &&
          runtime.raft.isActiveLeader() &&
          runtime.raft.state.topics[topicKey('desk', 's-legacy')]?.threadId === 501,
      )
      await waitFor(() => {
        const saved = JSON.parse(readFileSync(statePath, 'utf8')) as { format?: unknown }
        return saved.format === RAFT_STATE_FORMAT
      })
      expect(runtime.raft.state.boundChatId).toBe(-1001)
      expect(runtime.raft.state.actions['legacy-action']).toEqual({
        kind: 'select-session',
        nodeId: 'desk',
        sessionId: 's-legacy',
      })
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>
      expect(saved.format).toBe(RAFT_STATE_FORMAT)
      expect(saved.version).toBe(RAFT_STATE_VERSION)
      expect(Array.isArray(saved.entries)).toBe(true)
      expect('log' in saved).toBe(false)
      expect(readLegacyBackup(backupPath)).toEqual(legacy)
      await runtime.stop()

      await restoreRaftStateBackup({ statePath })
      expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(legacy)
      expect(readLegacyBackup(backupPath)).toEqual(legacy)

      const rollbackStorage = new FileRaftStorage<HubState>({ path: statePath })
      const rollback = makeNode(rollbackStorage, 5).node
      await rollback.start()
      try {
        expect(rollback.state.boundChatId).toBe(-1001)
        expect(rollback.state.topics[topicKey('desk', 's-legacy')]?.title).toBe('Legacy task')
        expect(rollback.state.actions['legacy-action']).toMatchObject({
          kind: 'select-session',
        })
      } finally {
        await rollback.stop()
      }
    } finally {
      await runtime.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function makeNode(
  storage: FileRaftStorage<HubState>,
  snapshotThreshold: number,
): { readonly machine: HubStateMachine; readonly node: RaftNode<HubState> } {
  const machine = new HubStateMachine()
  const node = new RaftNode<HubState>({
    id: 'desk',
    voters: ['desk'],
    transport: UNUSED_TRANSPORT,
    storage,
    initialState: () => emptyHubState(),
    onApply: (state: HubState, entry: LogEntry) => {
      if (entry.noop === true) return state
      const next = applyHubCommand(state, entry.command as HubCommand)
      machine.reset(next)
      return next
    },
    heartbeatIntervalMs: 20,
    electionTimeoutMs: 40,
    leaseDurationMs: 30,
    handoffDelayMs: 0,
    rpcTimeoutMs: 50,
    snapshotThreshold,
  })
  return { machine, node }
}

class RuntimeTelegram implements HubTelegram {
  readonly sent: { text: string }[] = []
  private nextId = 100
  async getMe() {
    return { id: 99, username: 'dsh_mesh_bot' }
  }
  async getChatMemberCount() {
    return 2
  }
  async getChatMember(_chatId: number, userId: number) {
    return { status: userId === 99 ? 'administrator' : 'member', user: { id: userId } }
  }
  async getUpdates(
    _offset: number | undefined,
    _timeout: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10)
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true },
      )
    })
    return []
  }
  async sendMessage(chatId: number, text: string): Promise<TelegramMessage> {
    this.sent.push({ text })
    return { message_id: this.nextId++, chat: { id: chatId } }
  }
  async editMessageText(): Promise<boolean> {
    return true
  }
  async answerCallbackQuery(): Promise<boolean> {
    return true
  }
  async createForumTopic(): Promise<{ message_thread_id: number }> {
    return { message_thread_id: 500 }
  }
  async editForumTopic(): Promise<boolean> {
    return true
  }
}
