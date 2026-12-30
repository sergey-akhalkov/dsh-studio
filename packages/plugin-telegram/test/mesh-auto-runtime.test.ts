import { createSocket } from 'node:dgram'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type AutoClusterState,
  deriveMeshPsk,
  loadAutoClusterState,
} from '../src/host/mesh/auto-cluster.js'
import {
  AutoJoinAgent,
  type AutoMeshDeps,
  AutoMeshMember,
  type AutoMeshTiming,
} from '../src/host/mesh/auto-runtime.js'
import type { HubTelegram } from '../src/host/mesh/hub.js'
import type {
  InlineKeyboard,
  TelegramMessage,
  TelegramUpdate,
} from '../src/host/telegram-client.js'

const CHAT = -1001
const OWNER = 7
const BOT = 99
const TOKEN = '123456:TEST-OWNER-TOKEN'

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<{ server: ReturnType<typeof createServer>; port: number }>(
          (resolve, reject) => {
            const server = createServer()
            server.once('error', reject)
            server.listen(0, '127.0.0.1', () => {
              const address = server.address()
              if (address === null || typeof address === 'string') {
                reject(new Error('no TCP port'))
                return
              }
              resolve({ server, port: address.port })
            })
          },
        ),
    ),
  )
  try {
    return servers.map((entry) => entry.port)
  } finally {
    await Promise.all(
      servers.map((entry) => new Promise<void>((resolve) => entry.server.close(() => resolve()))),
    )
  }
}

async function freeUdpPorts(count: number): Promise<number[]> {
  const sockets = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<{ socket: ReturnType<typeof createSocket>; port: number }>(
          (resolve, reject) => {
            const socket = createSocket('udp4')
            socket.once('error', reject)
            socket.bind(0, '0.0.0.0', () => {
              const address = socket.address()
              resolve({ socket, port: address.port })
            })
          },
        ),
    ),
  )
  const ports = sockets.map((entry) => entry.port)
  await Promise.all(
    sockets.map(
      (entry) =>
        new Promise<void>((resolve) => {
          entry.socket.close(() => resolve())
        }),
    ),
  )
  return ports
}

class AutoTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: { text: string; threadId?: number; replyMarkup?: InlineKeyboard | null }[] = []
  getUpdatesCalls = 0
  private nextMessageId = 100
  private nextUpdateId = 1

  constructor(bind = false) {
    if (bind) {
      this.updates.push({
        update_id: this.nextUpdateId++,
        message: {
          message_id: 1,
          chat: { id: CHAT, type: 'supergroup' },
          from: { id: OWNER },
          text: '/start',
        },
      })
    }
  }

  pushCallback(data: string): void {
    this.updates.push({
      update_id: this.nextUpdateId++,
      callback_query: {
        id: `callback-${this.nextUpdateId}`,
        from: { id: OWNER },
        message: { message_id: 100, chat: { id: CHAT, type: 'supergroup' } },
        data,
      },
    })
  }

  async getMe() {
    return { id: BOT, username: 'dsh_mesh_auto_bot' }
  }
  async getChatMemberCount() {
    return 2
  }
  async getChatMember(_chatId: number, userId: number) {
    return { status: userId === BOT ? 'administrator' : 'member', user: { id: userId } }
  }
  async getUpdates(_offset: number | undefined, _timeout: number, signal?: AbortSignal) {
    this.getUpdatesCalls += 1
    if (this.updates.length > 0) return this.updates.splice(0)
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
  async sendMessage(
    chatId: number,
    text: string,
    options: {
      threadId?: number
      replyMarkup?: InlineKeyboard | null
      parseMode?: 'HTML'
    } = {},
  ): Promise<TelegramMessage> {
    this.sent.push({
      text,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
    })
    return { message_id: this.nextMessageId++, chat: { id: chatId } }
  }
  async editMessageText() {
    return true
  }
  async answerCallbackQuery() {
    return true
  }
  async createForumTopic() {
    return { message_thread_id: 500 }
  }
  async editForumTopic() {
    return true
  }
}

const timing: AutoMeshTiming = {
  heartbeatIntervalMs: 50,
  electionTimeoutMs: 300,
  leaseDurationMs: 200,
  rpcTimeoutMs: 300,
  pollTimeoutSec: 1,
}

function deps(telegram: HubTelegram, warnings?: string[]): AutoMeshDeps {
  return {
    telegram,
    ...(warnings === undefined
      ? {}
      : {
          logger: {
            info: () => undefined,
            warn: (message: string) => {
              warnings.push(message)
            },
            debug: () => undefined,
            error: (message: string) => {
              warnings.push(message)
            },
          },
        }),
    sessions: { get: () => undefined, flush: async () => true },
    controller: {
      list: async () => ({ items: [] }),
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
      resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
    },
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function findButton(telegram: AutoTelegram, label: string): string | undefined {
  for (const message of telegram.sent) {
    for (const row of message.replyMarkup ?? []) {
      for (const button of row) if (button.text.includes(label)) return button.callback_data
    }
  }
  return undefined
}

describe('automatic Telegram mesh join and failover', () => {
  it('offers discovered PCs, transfers credentials and fails over to a joined node', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-mesh-auto-runtime-'))
    const members: AutoMeshMember[] = []
    const agents: AutoJoinAgent[] = []
    const ports = await freePorts(5)
    const udpPorts = await freeUdpPorts(3)
    const meshPorts = {
      desk: ports[0] as number,
      laptop: ports[1] as number,
      studio: ports[2] as number,
    }
    const joinPorts = { laptop: ports[3] as number, studio: ports[4] as number }
    const discovery = {
      desk: udpPorts[0] as number,
      laptop: udpPorts[1] as number,
      studio: udpPorts[2] as number,
    }
    const psk = deriveMeshPsk(TOKEN)
    const primaryTelegram = new AutoTelegram(true)
    const warnings: string[] = []
    try {
      const primary = new AutoMeshMember({
        nodeId: 'desk',
        label: 'Desk',
        token: TOKEN,
        ownerId: OWNER,
        chatId: CHAT,
        meshPort: meshPorts.desk,
        discoveryPort: discovery.desk,
        psk,
        stateDir: join(directory, 'desk-state'),
        advertiseHost: '127.0.0.1',
        targets: ['127.0.0.1'],
        targetPorts: [discovery.laptop, discovery.studio],
        discoveryIntervalMs: 40,
        offerIntervalMs: 60,
        timing,
        deps: deps(primaryTelegram, warnings),
      })
      members.push(primary)
      await primary.start()
      await waitFor(() => primary.runtime.raft.isActiveLeader())
      await waitFor(() => primary.runtime.raft.state.boundChatId === CHAT)

      const candidateTelegrams = new Map<string, AutoTelegram>()
      const candidateMembers = new Map<string, AutoMeshMember>()
      const states = new Map<string, AutoClusterState>()
      for (const [nodeId, label] of [
        ['laptop', 'Laptop'],
        ['studio', 'Studio'],
      ] as const) {
        const telegram = new AutoTelegram(false)
        candidateTelegrams.set(nodeId, telegram)
        const agent = new AutoJoinAgent({
          nodeId,
          label,
          statePath: join(directory, 'auto', `${nodeId}.json`),
          meshPort: meshPorts[nodeId],
          discoveryPort: discovery[nodeId],
          joinPort: joinPorts[nodeId],
          host: '127.0.0.1',
          targets: ['127.0.0.1'],
          targetPorts: [discovery.desk],
          discoveryIntervalMs: 40,
          onEnroll: async (state) => {
            states.set(nodeId, state)
            const member = new AutoMeshMember({
              nodeId: state.nodeId,
              label: state.label,
              token: state.token,
              ownerId: state.ownerId,
              chatId: state.chatId,
              meshPort: state.meshPort,
              discoveryPort: discovery[nodeId],
              psk: deriveMeshPsk(state.token),
              stateDir: join(directory, `${nodeId}-state`),
              seed: state.seed,
              advertiseHost: '127.0.0.1',
              targets: ['127.0.0.1'],
              targetPorts: [discovery.desk],
              discoveryIntervalMs: 40,
              offerIntervalMs: 60,
              timing,
              deps: deps(telegram),
            })
            members.push(member)
            candidateMembers.set(nodeId, member)
            await member.start()
          },
        })
        agents.push(agent)
        await agent.start()
      }

      await waitFor(
        () =>
          findButton(primaryTelegram, 'Laptop') !== undefined &&
          findButton(primaryTelegram, 'Studio') !== undefined,
        5000,
      )
      const laptopButton = findButton(primaryTelegram, 'Laptop')
      const studioButton = findButton(primaryTelegram, 'Studio')
      if (laptopButton === undefined || studioButton === undefined) {
        throw new Error('candidate buttons were not offered')
      }
      primaryTelegram.pushCallback(laptopButton)
      primaryTelegram.pushCallback(studioButton)
      await waitFor(
        () =>
          primary.runtime.voters.length === 3 &&
          primary.runtime.raft.status().jointWith === undefined,
        20_000,
      )
      expect([...primary.runtime.voters].sort()).toEqual(['desk', 'laptop', 'studio'])
      await waitFor(
        () =>
          candidateMembers.size === 2 &&
          [...candidateMembers.values()].every(
            (member) =>
              member.runtime.voters.length === 3 &&
              member.runtime.raft.status().jointWith === undefined,
          ),
        10_000,
      )

      for (const nodeId of ['laptop', 'studio'] as const) {
        const member = candidateMembers.get(nodeId)
        if (member === undefined) throw new Error(`missing joined member ${nodeId}`)
        expect(member.runtime.voters).toHaveLength(3)
        expect(member.runtime.raft.state.boundChatId).toBe(CHAT)
        expect(member.runtime.raft.isActiveLeader()).toBe(false)
        expect(candidateTelegrams.get(nodeId)?.getUpdatesCalls).toBe(0)
      }
      const persisted = loadAutoClusterState(join(directory, 'auto', 'laptop.json'))
      expect(persisted).toMatchObject({
        nodeId: 'laptop',
        token: TOKEN,
        ownerId: OWNER,
        chatId: CHAT,
      })
      expect(states.get('laptop')?.seed.voters).toEqual(['desk'])
      expect(states.get('studio')?.seed.voters).toEqual(['desk', 'laptop'])

      await primary.stop()
      await waitFor(
        () =>
          [...candidateMembers.values()].filter((member) => member.runtime.raft.isActiveLeader())
            .length === 1,
        20_000,
      )
      const leader = [...candidateMembers.entries()].find(([, member]) =>
        member.runtime.raft.isActiveLeader(),
      )
      if (leader === undefined) throw new Error('no joined node became leader')
      const [leaderId] = leader
      await waitFor(() => (candidateTelegrams.get(leaderId)?.getUpdatesCalls ?? 0) > 0, 5000)
      expect(primary.runtime.raft.isActiveLeader()).toBe(false)
      expect(leader[1].runtime.raft.state.boundChatId).toBe(CHAT)
    } finally {
      await Promise.allSettled(members.map((member) => member.stop()))
      await Promise.allSettled(agents.map((agent) => agent.stop()))
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('reoffers and adopts an orphan learner after a Hub restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-mesh-auto-orphan-'))
    const members: AutoMeshMember[] = []
    const ports = await freePorts(2)
    const udpPorts = await freeUdpPorts(2)
    const psk = deriveMeshPsk(TOKEN)
    const primaryTelegram = new AutoTelegram(true)
    const orphanTelegram = new AutoTelegram(false)
    try {
      const primary = new AutoMeshMember({
        nodeId: 'desk',
        label: 'Desk',
        token: TOKEN,
        ownerId: OWNER,
        chatId: CHAT,
        meshPort: ports[0] as number,
        discoveryPort: udpPorts[0] as number,
        psk,
        stateDir: join(directory, 'desk-state'),
        advertiseHost: '127.0.0.1',
        targets: ['127.0.0.1'],
        targetPorts: [udpPorts[1] as number],
        discoveryIntervalMs: 40,
        offerIntervalMs: 60,
        timing,
        deps: deps(primaryTelegram),
      })
      members.push(primary)
      await primary.start()
      await waitFor(() => primary.runtime.raft.isActiveLeader())
      await waitFor(() => primary.runtime.raft.state.boundChatId === CHAT)

      const orphan = new AutoMeshMember({
        nodeId: 'neuro',
        label: 'Neuro',
        token: TOKEN,
        ownerId: OWNER,
        chatId: CHAT,
        meshPort: ports[1] as number,
        discoveryPort: udpPorts[1] as number,
        psk,
        stateDir: join(directory, 'neuro-state'),
        seed: {
          voters: ['desk'],
          endpoints: { desk: { host: '127.0.0.1', port: ports[0] as number } },
        },
        advertiseHost: '127.0.0.1',
        targets: ['127.0.0.1'],
        targetPorts: [udpPorts[0] as number],
        discoveryIntervalMs: 40,
        offerIntervalMs: 60,
        timing,
        deps: deps(orphanTelegram),
      })
      members.push(orphan)
      await orphan.start()

      await waitFor(
        () =>
          findButton(primaryTelegram, 'Neuro') !== undefined &&
          primary.runtime.raft.state.outbox.length === 0,
        5000,
      )
      await primary.stop()

      const restartedTelegram = new AutoTelegram(true)
      const restarted = new AutoMeshMember({
        nodeId: 'desk',
        label: 'Desk',
        token: TOKEN,
        ownerId: OWNER,
        chatId: CHAT,
        meshPort: ports[0] as number,
        discoveryPort: udpPorts[0] as number,
        psk,
        stateDir: join(directory, 'desk-state'),
        advertiseHost: '127.0.0.1',
        targets: ['127.0.0.1'],
        targetPorts: [udpPorts[1] as number],
        discoveryIntervalMs: 40,
        offerIntervalMs: 60,
        timing,
        deps: deps(restartedTelegram),
      })
      members.push(restarted)
      await restarted.start()
      await waitFor(() => restarted.runtime.raft.isActiveLeader())

      await waitFor(() => findButton(restartedTelegram, 'Neuro') !== undefined, 5000)
      const button = findButton(restartedTelegram, 'Neuro')
      if (button === undefined) throw new Error('orphan candidate was not offered')
      restartedTelegram.pushCallback(button)
      await waitFor(
        () =>
          restarted.runtime.voters.length === 2 &&
          restarted.runtime.raft.status().jointWith === undefined,
        20_000,
      )
      expect([...restarted.runtime.voters].sort()).toEqual(['desk', 'neuro'])
      await waitFor(() => orphan.runtime.voters.length === 2 && !orphan.runtime.raft.isLearner)
      expect(orphan.runtime.raft.isActiveLeader()).toBe(false)
      expect(orphanTelegram.getUpdatesCalls).toBe(0)
      await expect(restarted.addCandidate('neuro')).resolves.toContain(
        'already part of the cluster',
      )
    } finally {
      await Promise.allSettled(members.map((member) => member.stop()))
      rmSync(directory, { recursive: true, force: true })
    }
  }, 30_000)

  it('restarts its runtime after a fatal storage failure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-mesh-auto-heal-'))
    const ports = await freePorts(1)
    const udpPorts = await freeUdpPorts(1)
    const psk = deriveMeshPsk(TOKEN)
    const warnings: string[] = []
    let member: AutoMeshMember | undefined
    try {
      member = new AutoMeshMember({
        nodeId: 'desk',
        label: 'Desk',
        token: TOKEN,
        ownerId: OWNER,
        chatId: CHAT,
        meshPort: ports[0] as number,
        discoveryPort: udpPorts[0] as number,
        psk,
        stateDir: join(directory, 'desk-state'),
        advertiseHost: '127.0.0.1',
        targets: ['127.0.0.1'],
        targetPorts: [udpPorts[0] as number],
        discoveryIntervalMs: 1000,
        offerIntervalMs: 1000,
        timing,
        deps: deps(new AutoTelegram(false), warnings),
      })
      await member.start()
      await waitFor(() => member?.runtime.raft.isActiveLeader() === true)
      const previous = member.runtime
      ;(
        previous.raft as unknown as {
          failFatal(code: 'storage', error: unknown): void
        }
      ).failFatal('storage', new Error('simulated file lock'))
      await waitFor(
        () =>
          member?.runtime !== previous &&
          member?.runtime.raft.isActiveLeader() === true &&
          warnings.some((warning) => warning.includes('restarted after a Raft failure')),
        10_000,
      )
      expect(previous.raft.isStopped).toBe(true)
      expect(member.runtime.voters).toEqual(['desk'])
      expect(warnings.some((warning) => warning.includes('restarted after a Raft failure'))).toBe(
        true,
      )
    } finally {
      await member?.stop()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 15_000)
})
