import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HubTelegram } from '../src/host/mesh/hub.js'
import { MeshRuntime } from '../src/host/mesh/runtime.js'
import type {
  InlineKeyboard,
  TelegramMessage,
  TelegramUpdate,
} from '../src/host/telegram-client.js'

function opensslAvailable(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mesh-runtime-'))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      'node.key',
      '-out',
      'node.crt',
      '-days',
      '2',
      '-sha256',
      '-subj',
      '/CN=desk',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { cwd: dir, stdio: 'pipe', windowsHide: true },
  )
  return {
    dir,
    tls: {
      ca: readFileSync(join(dir, 'node.crt')),
      cert: readFileSync(join(dir, 'node.crt')),
      key: readFileSync(join(dir, 'node.key')),
    },
  }
}

class RuntimeTelegram implements HubTelegram {
  readonly updates: TelegramUpdate[] = []
  readonly sent: { text: string; threadId?: number; replyMarkup?: InlineKeyboard | null }[] = []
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

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe.skipIf(!opensslAvailable())('mesh Runtime single-node lifecycle', () => {
  it('starts as listener, elects itself, binds on /start and delivers through the replicated Hub', async () => {
    const fixture = makeFixture()
    const telegram = new RuntimeTelegram()
    telegram.updates.push({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: -1001, type: 'supergroup' },
        from: { id: 7 },
        text: '/start',
      },
    })
    const runtime = new MeshRuntime({
      nodeId: 'desk',
      label: 'Desk',
      ownerId: 7,
      chatId: -1001,
      mesh: {
        listenHost: '127.0.0.1',
        listenPort: 0,
        peers: [],
        caFile: join(fixture.dir, 'node.crt'),
        certFile: join(fixture.dir, 'node.crt'),
        keyFile: join(fixture.dir, 'node.key'),
        heartbeatIntervalMs: 40,
        electionTimeoutMs: 100,
        leaseDurationMs: 80,
        rpcTimeoutMs: 100,
        handoffDelayMs: 0,
        pollTimeoutSec: 1,
      },
      stateDir: join(fixture.dir, 'state'),
      tls: fixture.tls,
      telegram,
      sessions: { get: () => undefined, flush: async () => true },
      controller: {
        list: async () => ({ items: [] }),
        prompt: async () => ({ accepted: true }),
        cancel: () => ({ accepted: true }),
        resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
      },
    })
    try {
      await runtime.start()
      await waitFor(() => runtime.raft.isActiveLeader())
      await waitFor(() => telegram.sent.some((entry) => entry.text.includes('Hub connected')))
      expect(runtime.transport.isListening).toBe(true)
      expect(runtime.raft.quorum).toBe(1)
      expect(runtime.raft.state.boundChatId).toBe(-1001)
      expect(runtime.connector.nodeId).toBe('desk')
      await waitFor(() => runtime.raft.state.outbox.length === 0)
      expect(runtime.raft.state.telegramFetchOffset).toBe(2)
    } finally {
      await runtime.stop()
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })
})
