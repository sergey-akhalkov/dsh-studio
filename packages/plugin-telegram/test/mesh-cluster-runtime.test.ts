import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HubTelegram } from '../src/host/mesh/hub.js'
import { provisionCluster } from '../src/host/mesh/pki.js'
import { MeshRuntime, type MeshRuntimeOptions } from '../src/host/mesh/runtime.js'
import type {
  InlineKeyboard,
  TelegramMessage,
  TelegramUpdate,
} from '../src/host/telegram-client.js'

const CHAT = -1001
const OWNER = 7
const BOT = 99

function opensslAvailable(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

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

class ClusterTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: { text: string; threadId?: number; replyMarkup?: InlineKeyboard | null }[] = []
  getUpdatesCalls = 0
  private nextMessageId = 100
  constructor() {
    this.updates.push({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: CHAT, type: 'supergroup' },
        from: { id: OWNER },
        text: '/start',
      },
    })
  }
  async getMe() {
    return { id: BOT, username: 'dsh_mesh_bot' }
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

async function waitFor(condition: () => boolean, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`)
  return value
}

describe.skipIf(!opensslAvailable())('three-node mesh cluster', () => {
  it('elects one Hub over real mTLS, binds once, and fails over when that Hub stops', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-mesh-cluster-'))
    const runtimes: MeshRuntime[] = []
    try {
      const ports = await freePorts(3)
      const ids = ['desk', 'laptop', 'studio']
      const bundle = join(directory, 'bundle')
      const cluster = provisionCluster(
        {
          schema: 1,
          clusterId: 'verify-three',
          telegram: { token: '123456:TEST-ONLY', ownerId: OWNER, chatId: CHAT },
          defaults: { listenHost: '127.0.0.1', listenPort: ports[0] },
          nodes: ids.map((id, index) => ({
            id,
            host: '127.0.0.1',
            port: ports[index],
            computerName: id.toUpperCase(),
          })),
        },
        bundle,
      )
      const telegrams = new Map(ids.map((id) => [id, new ClusterTelegram()]))
      const local = ids.map((id, index) => {
        const node = must(cluster.nodes[index], `cluster node ${id}`)
        const options: MeshRuntimeOptions = {
          nodeId: id,
          label: node.label,
          ownerId: OWNER,
          chatId: CHAT,
          mesh: {
            listenHost: '127.0.0.1',
            listenPort: node.port,
            peers: cluster.nodes
              .filter((peer) => peer.id !== id)
              .map((peer) => ({ id: peer.id, host: peer.host, port: peer.port })),
            caFile: join(bundle, 'ca.crt'),
            certFile: join(bundle, 'nodes', id, 'node.crt'),
            keyFile: join(bundle, 'nodes', id, 'node.key'),
            heartbeatIntervalMs: 40,
            electionTimeoutMs: 160,
            leaseDurationMs: 100,
            rpcTimeoutMs: 150,
            pollTimeoutSec: 1,
          },
          stateDir: join(directory, 'state', id),
          telegram: telegrams.get(id),
          sessions: { get: () => undefined, flush: async () => true },
          controller: {
            list: async () => ({ items: [] }),
            prompt: async () => ({ accepted: true }),
            cancel: () => ({ accepted: true }),
            resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
          },
        }
        return { id, runtime: new MeshRuntime(options) }
      })
      for (const { runtime } of local) {
        runtimes.push(runtime)
        await runtime.start()
      }
      await waitFor(() => local.some(({ runtime }) => runtime.raft.isActiveLeader()), 15_000)
      const first = must(
        local.find(({ runtime }) => runtime.raft.isActiveLeader()),
        'first leader',
      )
      expect(local.filter(({ runtime }) => runtime.raft.isActiveLeader())).toHaveLength(1)
      await waitFor(() => first.runtime.raft.state.boundChatId === CHAT, 15_000)
      await waitFor(() => first.runtime.raft.state.telegramFetchOffset === 2, 15_000)
      await waitFor(() => first.runtime.raft.state.outbox.length === 0, 15_000)
      await waitFor(
        () => local.every(({ runtime }) => runtime.raft.state.boundChatId === CHAT),
        15_000,
      )
      expect(
        [...telegrams.entries()]
          .filter(([, telegram]) => telegram.getUpdatesCalls > 0)
          .map(([id]) => id),
      ).toEqual([first.id])

      await first.runtime.stop()
      await waitFor(
        () =>
          local.some(({ runtime }) => runtime !== first.runtime && runtime.raft.isActiveLeader()),
        15_000,
      )
      const survivors = local.filter(({ runtime }) => runtime !== first.runtime)
      expect(survivors.filter(({ runtime }) => runtime.raft.isActiveLeader())).toHaveLength(1)
      const second = must(
        survivors.find(({ runtime }) => runtime.raft.isActiveLeader()),
        'second leader',
      )
      await waitFor(() => second.runtime.raft.state.boundChatId === CHAT, 15_000)
      await waitFor(() => (telegrams.get(second.id)?.getUpdatesCalls ?? 0) > 1, 15_000)
      expect(first.runtime.raft.isActiveLeader()).toBe(false)
    } finally {
      await Promise.allSettled(runtimes.map((runtime) => runtime.stop()))
      rmSync(directory, { recursive: true, force: true })
    }
  }, 30_000)
})
