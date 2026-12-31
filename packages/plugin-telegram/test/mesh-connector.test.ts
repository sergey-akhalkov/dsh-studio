import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Connector, type ConnectorOptions } from '../src/host/mesh/connector.js'
import type { HubRpc } from '../src/host/mesh/connector-interactions.js'
import type {
  ConnectorEvent,
  HubFileShareChunk,
  InteractionView,
} from '../src/host/mesh/protocol.js'
import type {
  PromptContentPartLike,
  SessionControllerLike,
  SessionEventLike,
  SessionLike,
  SessionSummaryLike,
  SessionsLike,
  SessionTitleLike,
} from '../src/host/surfaces.js'

class FakeSession implements SessionLike {
  readonly header: SessionLike['header']
  readonly events: SessionEventLike[]
  constructor(
    readonly id: string,
    options: {
      readonly origin?: 'subagent'
      readonly title?: string
      readonly seeded?: boolean
    } = {},
  ) {
    this.header = {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.seeded === undefined ? {} : { isSeeded: options.seeded }),
    }
    this.events = []
  }
  snapshotEvents(): readonly SessionEventLike[] {
    return this.events
  }
}

class FakeSessions implements SessionsLike {
  readonly map = new Map<string, FakeSession>()
  flushResult = true
  flushes = 0
  get(sessionId: string): SessionLike | undefined {
    return this.map.get(sessionId)
  }
  async flush(_session: SessionLike): Promise<boolean> {
    this.flushes += 1
    return this.flushResult
  }
}

class FakeController implements SessionControllerLike {
  rows: SessionSummaryLike[] = []
  created: {
    requestId?: string
    sessionId?: string
    workspaceId?: string
    cwd?: string
    agentPreset?: string
  }[] = []
  prompts: {
    requestId: string
    sessionId: string
    content: readonly PromptContentPartLike[]
  }[] = []
  cancels: string[] = []
  createCalls = 0
  createShouldFailAfterCreate = false
  cancelShouldFail = false
  failCancelAfterSuccess = false
  failCancelBefore = false
  constructor(
    private readonly sessions: FakeSessions,
    private readonly titles: Map<string, string>,
  ) {}
  async list(): Promise<{ items: SessionSummaryLike[] }> {
    return { items: this.rows }
  }
  async prompt(request: {
    requestId: string
    sessionId: string
    mode: 'queue'
    content: readonly PromptContentPartLike[]
  }): Promise<{ accepted: true }> {
    if (!this.prompts.some((item) => item.requestId === request.requestId)) {
      this.prompts.push({
        requestId: request.requestId,
        sessionId: request.sessionId,
        content: request.content,
      })
    }
    return { accepted: true }
  }
  cancel(request: { sessionId: string }): { accepted: true } {
    if (this.failCancelBefore) {
      this.failCancelBefore = false
      throw new Error('transport unavailable before cancel')
    }
    if (this.cancelShouldFail || !this.sessions.map.has(request.sessionId)) {
      throw { code: 'session/not-found', message: 'session not found (not attached)' }
    }
    if (!this.cancels.includes(request.sessionId)) this.cancels.push(request.sessionId)
    if (this.failCancelAfterSuccess) {
      this.failCancelAfterSuccess = false
      throw new Error('lost cancel response')
    }
    return { accepted: true }
  }
  async resolveAgent() {
    return { error: { code: 'session/not-found' } }
  }
  async create(request: {
    sessionId?: string
    workspaceId?: string
    cwd?: string
    agentPreset?: string
  }) {
    this.createCalls += 1
    const sessionId = request.sessionId ?? `generated-${this.createCalls}`
    this.created.push({ ...request, sessionId })
    const session = new FakeSession(sessionId)
    this.sessions.map.set(sessionId, session)
    this.titles.set(sessionId, 'Created session')
    this.rows.push({ sessionId, running: false, updatedAt: 1 })
    if (this.createShouldFailAfterCreate) {
      this.createShouldFailAfterCreate = false
      throw new Error('connection lost after create')
    }
    return { sessionId }
  }
}

function setup(
  options: {
    now?: () => number
    media?: ConnectorOptions['media']
    fileUploads?: ConnectorOptions['fileUploads']
    speechToText?: ConnectorOptions['speechToText']
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mesh-connector-'))
  const sessions = new FakeSessions()
  const titles = new Map<string, string>()
  const controller = new FakeController(sessions, titles)
  const live = new FakeSession('live-1')
  sessions.map.set(live.id, live)
  titles.set(live.id, 'Live task')
  controller.rows.push({ sessionId: live.id, running: true, updatedAt: 2 })
  const cold = new FakeSession('cold-1')
  titles.set(cold.id, 'Old task')
  controller.rows.push({ sessionId: cold.id, running: false, updatedAt: 1 })
  const coldChild = new FakeSession('cold-child', { origin: 'subagent' })
  const query = {
    async readSession(sessionId: string) {
      if (sessionId === cold.id)
        return { session: { id: cold.id, isSeeded: false }, events: cold.events }
      if (sessionId === coldChild.id)
        return {
          session: { id: coldChild.id, origin: 'subagent' as const, isSeeded: false },
          events: [],
        }
      throw { code: 'SESSION_QUERY_SESSION_NOT_FOUND', message: 'not found' }
    },
    async readTitle(sessionId: string) {
      const title = titles.get(sessionId)
      return title === undefined ? undefined : { title }
    },
  }
  const calls: { method: string; params: unknown }[] = []
  const hub: HubRpc = {
    async call<T>(method: string, params: unknown): Promise<T> {
      calls.push({ method, params })
      if (method === 'hub.events') {
        const p = params as { events: ConnectorEvent[] }
        return { accepted: p.events.map((event) => event.id) } as T
      }
      if (method === 'hub.typing') return { shown: true } as T
      if (method === 'hub.fileShare') {
        const p = params as { index: number; totalChunks: number }
        return {
          done: p.index === p.totalChunks - 1,
          ...(p.index === p.totalChunks - 1 ? { messageId: 777 } : {}),
        } as T
      }
      if (method === 'hub.interactionReport' || method === 'hub.interactionPoll') {
        return { state: 'open', copyId: 'abcdef' } as InteractionView as T
      }
      if (method === 'hub.interactionClose')
        return { state: 'closed', copyId: 'abcdef' } as InteractionView as T
      throw new Error(`unexpected ${method}`)
    },
  }
  const statePath = join(dir, 'connector.json')
  const titlesService: SessionTitleLike = {
    get: (session) => ({ title: titles.get(session.id) ?? '' }),
  }
  const make = () =>
    new Connector({
      nodeId: 'desk',
      label: 'Desk PC',
      statePath,
      hub,
      controller,
      sessions,
      sessionTitle: titlesService,
      sessionQuery: query,
      workspaceRegistry: {
        archivedSessionIds: [],
        list: () => [{ id: 'w1', title: 'Project', path: 'project' }],
      },
      agentPresets: {
        list: async () => [{ id: 'standard' }, { id: 'broken', broken: 'bad preset' }],
      },
      ...(options.media === undefined ? {} : { media: options.media }),
      ...(options.fileUploads === undefined ? {} : { fileUploads: options.fileUploads }),
      ...(options.speechToText === undefined ? {} : { speechToText: options.speechToText }),
      now: options.now ?? (() => 1000),
    })
  return { dir, sessions, titles, controller, live, cold, coldChild, calls, statePath, make, query }
}

describe('mesh Connector', () => {
  it('lists live and cold root sessions through readSession and advertises capabilities', async () => {
    const { make, controller, coldChild } = setup()
    controller.rows.push({ sessionId: coldChild.id, running: false, updatedAt: 0 })
    const connector = make()
    await expect(connector.statusAsync()).resolves.toEqual({
      nodeId: 'desk',
      label: 'Desk PC',
      workspaces: [{ id: 'w1', title: 'Project', path: 'project' }],
      presets: ['standard'],
    })
    await expect(connector.listSessions()).resolves.toEqual([
      { sessionId: 'live-1', title: 'Live task', running: true, archived: false },
      { sessionId: 'cold-1', title: 'Old task', running: false, archived: false },
    ])
  })

  it('uses a readable fallback label when a session has no title yet', async () => {
    const { make, sessions, controller } = setup()
    const sessionId = 'session-8793d514-8bee-4c4d-ad1c-db7fb357b2cb'
    sessions.map.set(sessionId, new FakeSession(sessionId))
    controller.rows.push({ sessionId, running: false, updatedAt: 0 })
    const connector = make()
    const rows = await connector.listSessions()
    expect(rows.find((row) => row.sessionId === sessionId)?.title).toBe('Session 8793d514')
  })

  it('resolves one session title without listing every cold session', async () => {
    const { make, live, cold } = setup()
    const connector = make()
    await expect(connector.handle('connector.title', { sessionId: live.id })).resolves.toEqual({
      title: 'Live task',
    })
    await expect(connector.handle('connector.title', { sessionId: cold.id })).resolves.toEqual({
      title: 'Old task',
    })
    await expect(connector.handle('connector.title', { sessionId: 'missing' })).resolves.toEqual({})
  })

  it('does not publish a cold session as root when its stored log cannot be read', async () => {
    const { make, controller, query, live, cold } = setup()
    let failure = false
    const original = query.readSession
    query.readSession = async (sessionId: string) => {
      if (failure) throw new Error('storage unavailable')
      return await original(sessionId)
    }
    const connector = make()
    await expect(connector.listSessions()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ sessionId: cold.id })]),
    )
    failure = true
    const rows = await connector.listSessions()
    expect(rows.map((row) => row.sessionId)).toEqual([live.id])
    void controller
  })

  it('creates once per requestId even after a lost response, using the durable ledger', async () => {
    const { make, controller, statePath } = setup()
    const connector = make()
    controller.createShouldFailAfterCreate = true
    await expect(
      connector.create({ requestId: 'create-1', workspaceId: 'w1', agentPreset: 'standard' }),
    ).rejects.toThrow('connection lost')
    expect(controller.createCalls).toBe(1)
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
      commands: Record<string, { status: string }>
    }
    expect(Object.values(persisted.commands).some((item) => item.status === 'attempted')).toBe(true)
    const retry = make()
    const created = await retry.create({
      requestId: 'create-1',
      workspaceId: 'w1',
      agentPreset: 'standard',
    })
    expect(controller.createCalls).toBe(1)
    expect(created.sessionId).toBe(controller.created[0]?.sessionId)
    expect(controller.created[0]).toMatchObject({
      workspaceId: 'w1',
      agentPreset: 'standard',
      sessionId: created.sessionId,
    })
    await expect(
      retry.create({ requestId: 'create-1', workspaceId: 'w1', agentPreset: 'standard' }),
    ).resolves.toEqual(created)
    expect(controller.createCalls).toBe(1)
  })

  it('admits a prompt idempotently only after a true durable flush', async () => {
    const { make, controller, sessions } = setup()
    const connector = make()
    sessions.flushResult = false
    await expect(
      connector.prompt({ requestId: 'prompt-1', sessionId: 'live-1', text: 'continue' }),
    ).rejects.toThrow('flush did not commit')
    expect(controller.prompts).toHaveLength(1)
    sessions.flushResult = true
    await expect(
      connector.prompt({ requestId: 'prompt-1', sessionId: 'live-1', text: 'continue' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    await expect(
      connector.prompt({ requestId: 'prompt-1', sessionId: 'live-1', text: 'continue' }),
    ).resolves.toEqual({ accepted: true, outcome: 'delivered' })
    expect(controller.prompts).toHaveLength(1)
    await expect(
      connector.prompt({ requestId: 'prompt-2', sessionId: 'missing', text: 'hello' }),
    ).resolves.toMatchObject({ outcome: 'rejected' })
  })

  it('transcribes a Telegram voice note through the built-in speech service and deduplicates retries', async () => {
    const ogg = readFileSync(new URL('./fixtures/voice.ogg', import.meta.url))
    let downloads = 0
    let wav: Uint8Array | undefined
    const media: ConnectorOptions['media'] = {
      async getFile(fileId) {
        expect(fileId).toBe('voice-1')
        return { file_path: 'voice/file.ogg', file_size: ogg.length }
      },
      async downloadFile(filePath) {
        expect(filePath).toBe('voice/file.ogg')
        downloads += 1
        return ogg
      },
    }
    const { make, controller, live } = setup({
      media,
      speechToText: {
        resolve: (request) => {
          wav = request.audio
          return { audio: request.audio, language: 'auto' }
        },
        transcribe: async () => ({ text: '  hello from voice  ' }),
      },
    })
    const connector = make()
    const request = {
      requestId: 'voice-prompt',
      sessionId: live.id,
      media: {
        kind: 'voice' as const,
        fileId: 'voice-1',
        fileName: 'voice.ogg',
        mimeType: 'audio/ogg',
      },
    }
    await expect(connector.prompt(request)).resolves.toEqual({
      accepted: true,
      outcome: 'delivered',
    })
    expect(controller.prompts[0]?.content).toEqual([{ type: 'text', text: 'hello from voice' }])
    const decoded = Buffer.from(wav ?? [])
    expect(decoded.toString('ascii', 0, 4)).toBe('RIFF')
    expect(decoded.readUInt32LE(24)).toBe(16000)
    await expect(connector.prompt(request)).resolves.toEqual({
      accepted: true,
      outcome: 'delivered',
    })
    expect(controller.prompts).toHaveLength(1)
    expect(downloads).toBe(1)
  })

  it('passes a captioned Telegram image inline and a generic file through a staged receipt', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const document = Buffer.from('document body')
    const uploads: { sessionId: string; name?: string; bytes: number[] }[] = []
    const { make, controller, live } = setup({
      media: {
        async getFile(fileId) {
          return { file_path: fileId === 'photo-1' ? 'photos/one.png' : 'notes/notes.txt' }
        },
        async downloadFile(filePath) {
          return filePath === 'photos/one.png' ? png : document
        },
      },
      fileUploads: {
        async uploadStream(request) {
          const bytes: number[] = []
          for await (const chunk of request.data) bytes.push(...chunk)
          uploads.push({
            sessionId: request.sessionId,
            ...(request.name === undefined ? {} : { name: request.name }),
            bytes,
          })
          return { receiptId: 'receipt-1' }
        },
      },
    })
    const connector = make()
    await expect(
      connector.prompt({
        requestId: 'image-prompt',
        sessionId: live.id,
        media: {
          kind: 'attachment',
          fileId: 'photo-1',
          fileName: 'photo.png',
          mimeType: 'image/png',
          caption: 'Look at this',
        },
      }),
    ).resolves.toMatchObject({ outcome: 'delivered' })
    expect(controller.prompts[0]?.content).toEqual([
      { type: 'text', text: 'Look at this' },
      {
        type: 'image',
        mediaType: 'image/png',
        data: png.toString('base64'),
        name: 'photo.png',
      },
    ])
    expect(uploads).toHaveLength(0)
    await expect(
      connector.prompt({
        requestId: 'file-prompt',
        sessionId: live.id,
        media: {
          kind: 'attachment',
          fileId: 'doc-1',
          fileName: 'notes.txt',
          mimeType: 'text/plain',
          caption: 'See notes',
        },
      }),
    ).resolves.toMatchObject({ outcome: 'delivered' })
    expect(controller.prompts[1]?.content).toEqual([
      { type: 'text', text: 'See notes' },
      { type: 'file', receiptId: 'receipt-1' },
    ])
    expect(uploads).toEqual([{ sessionId: live.id, name: 'notes.txt', bytes: [...document] }])
  })

  it('rejects a voice prompt with a clear notice when speech recognition is unavailable', async () => {
    const ogg = readFileSync(new URL('./fixtures/voice.ogg', import.meta.url))
    const { make, controller, live } = setup({
      media: {
        async getFile() {
          return { file_path: 'voice/file.ogg' }
        },
        async downloadFile() {
          return ogg
        },
      },
    })
    const connector = make()
    const result = await connector.prompt({
      requestId: 'voice-missing',
      sessionId: live.id,
      media: { kind: 'voice', fileId: 'voice-1' },
    })
    expect(result).toMatchObject({ outcome: 'rejected' })
    expect(result.notice).toContain('Voice Input')
    expect(controller.prompts).toHaveLength(0)
  })

  it('streams an outgoing artifact to the Hub in bounded chunks and refuses source code', async () => {
    const { make, live, dir, calls } = setup()
    const connector = make()
    const bytes = Buffer.alloc(384 * 1024 + 17, 0x61)
    const gifPath = join(dir, 'preview.gif')
    writeFileSync(gifPath, bytes)
    await expect(
      connector.shareFile({ sessionId: live.id, path: gifPath, caption: 'Preview' }),
    ).resolves.toEqual({ messageId: 777, name: 'preview.gif', bytes: bytes.length })
    const chunks = calls
      .filter((call) => call.method === 'hub.fileShare')
      .map((call) => call.params as HubFileShareChunk)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toMatchObject({
      sessionId: live.id,
      name: 'preview.gif',
      mimeType: 'image/gif',
      caption: 'Preview',
      index: 0,
      totalChunks: 2,
      totalBytes: bytes.length,
    })
    expect(chunks[1]?.index).toBe(1)
    expect(
      Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data, 'base64'))).equals(bytes),
    ).toBe(true)
    const mp4Path = join(dir, 'demo.mp4')
    writeFileSync(mp4Path, bytes)
    await connector.shareFile({ sessionId: live.id, path: mp4Path })
    const mp4Chunks = calls
      .filter((call) => call.method === 'hub.fileShare')
      .map((call) => call.params as HubFileShareChunk)
      .filter((chunk) => chunk.name === 'demo.mp4')
    expect(mp4Chunks).toHaveLength(2)
    expect(mp4Chunks[0]).toMatchObject({ name: 'demo.mp4', mimeType: 'video/mp4' })
    const sourcePath = join(dir, 'source.ts')
    writeFileSync(sourcePath, 'export {}\n')
    await expect(connector.shareFile({ sessionId: live.id, path: sourcePath })).rejects.toThrow(
      'source-code',
    )
    await expect(
      connector.shareFile({ sessionId: live.id, path: join(dir, 'missing.gif') }),
    ).rejects.toThrow('does not exist')
  })

  it('stops the current turn once per requestId and keeps the controller inbox', async () => {
    const { make, controller, sessions } = setup()
    const connector = make()
    await expect(
      connector.stopRun({ requestId: 'stop-1', sessionId: 'live-1' }),
    ).resolves.toMatchObject({ stopped: true })
    await expect(
      connector.stopRun({ requestId: 'stop-1', sessionId: 'live-1' }),
    ).resolves.toMatchObject({ stopped: true })
    expect(controller.cancels).toEqual(['live-1'])
    sessions.map.delete('live-1')
    await expect(
      connector.stopRun({ requestId: 'stop-2', sessionId: 'live-1' }),
    ).resolves.toMatchObject({ stopped: false })
  })

  it('does not cancel a newer turn when a stop retry follows a lost response', async () => {
    const { make, controller, live } = setup()
    const connector = make()
    live.events.push({ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
    controller.failCancelAfterSuccess = true
    await expect(
      connector.stopRun({ requestId: 'stop-lost', sessionId: 'live-1' }),
    ).rejects.toThrow('lost cancel response')
    expect(controller.cancels).toEqual(['live-1'])
    live.events.push(
      { type: 'turn/end', seq: 2, time: 2, data: { turn: 1, reason: { kind: 'cancelled' } } },
      { type: 'turn/start', seq: 3, time: 3, data: { turn: 2 } },
    )
    await expect(
      connector.stopRun({ requestId: 'stop-lost', sessionId: 'live-1' }),
    ).resolves.toMatchObject({
      stopped: true,
      notice: 'Stop was already applied to the earlier turn.',
    })
    expect(controller.cancels).toEqual(['live-1'])
  })

  it('does not cancel a turn that began after a failed stop observed no live turn', async () => {
    const { make, controller, live } = setup()
    const connector = make()
    controller.failCancelBefore = true
    await expect(
      connector.stopRun({ requestId: 'stop-no-turn', sessionId: 'live-1' }),
    ).rejects.toThrow('transport unavailable before cancel')
    live.events.push({ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
    await expect(
      connector.stopRun({ requestId: 'stop-no-turn', sessionId: 'live-1' }),
    ).resolves.toMatchObject({
      stopped: false,
      notice: 'The earlier stop request observed no live turn.',
    })
    expect(controller.cancels).toEqual([])
  })

  it('rolls back the in-memory attempted create when the command ledger cannot be written', async () => {
    const { make, controller, statePath } = setup()
    const connector = make()
    rmSync(statePath, { force: true })
    mkdirSync(statePath)
    await expect(connector.create({ requestId: 'create-ledger-down' })).rejects.toThrow()
    expect(controller.createCalls).toBe(0)
    rmSync(statePath, { recursive: true, force: true })
    const created = await connector.create({ requestId: 'create-ledger-down' })
    expect(created.sessionId).toBeDefined()
    expect(controller.createCalls).toBe(1)
  })

  it('captures streamed assistant text, errors and a fallback only for an empty turn', () => {
    const { make, live, sessions } = setup()
    const connector = make()
    const assistant = {
      type: 'assistant/message',
      seq: 1,
      time: 10,
      data: {
        turn: 1,
        message: { id: 'm1', content: [{ type: 'text', text: 'Hello from desk' }] },
      },
    }
    live.events.push(assistant)
    connector.observeEvent(live, assistant)
    connector.observeEvent(live, {
      type: 'turn/end',
      seq: 2,
      time: 11,
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    connector.observeEvent(live, {
      type: 'turn/end',
      seq: 3,
      time: 12,
      data: { turn: 2, reason: { kind: 'completed' } },
    })
    connector.observeEvent(live, {
      type: 'turn/end',
      seq: 4,
      time: 13,
      data: { turn: 3, reason: { kind: 'error', error: { message: 'boom' } } },
    })
    const subagent = new FakeSession('child', { origin: 'subagent' })
    connector.observeEvent(subagent, assistant)
    connector.sessionStarted(live)
    const privateEvents = (connector as unknown as { store: { events: ConnectorEvent[] } }).store
      .events
    expect(privateEvents.map((event) => event.kind)).toEqual([
      'assistant',
      'turn-end',
      'turn-end',
      'error',
      'session-created',
    ])
    expect(privateEvents[0]?.text).toBe('Hello from desk')
    expect(privateEvents[1]?.text).toBe('Turn completed.')
    expect(privateEvents[1]?.notify).toBe(false)
    expect(privateEvents[1]?.final).toEqual({ seq: 1, text: 'Hello from desk' })
    expect(privateEvents[2]?.text).toBe('Turn completed.')
    expect(privateEvents[2]?.notify).toBeUndefined()
    expect(privateEvents[2]?.final).toBeUndefined()
    expect(privateEvents[3]?.text).toBe('boom')
    expect(privateEvents.some((event) => event.nodeId !== 'desk')).toBe(false)
    void sessions
  })

  it('rate-limits silent turn-end notices per session', () => {
    let now = 1000
    const { make, live } = setup({ now: () => now })
    const connector = make()
    for (let turn = 1; turn <= 4; turn += 1) {
      const event = {
        type: 'turn/end',
        seq: turn,
        time: now,
        data: { turn, reason: { kind: 'completed' } },
      }
      live.events.push(event)
      connector.observeEvent(live, event)
    }
    now += 30_001
    const later = {
      type: 'turn/end',
      seq: 5,
      time: now,
      data: { turn: 5, reason: { kind: 'completed' } },
    }
    live.events.push(later)
    connector.observeEvent(live, later)
    const events = (
      connector as unknown as {
        store: { events: { kind: string; turn?: number }[] }
      }
    ).store.events
    expect(events.filter((event) => event.kind === 'turn-end').map((event) => event.turn)).toEqual([
      1, 5,
    ])
  })

  it('keeps the typing indicator alive only while a turn is active', async () => {
    let now = 1000
    const { make, live, calls } = setup({ now: () => now })
    const connector = make()
    const start = { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } }
    live.events.push(start)
    connector.observeEvent(live, start)
    await connector.tick()
    expect(calls.filter((call) => call.method === 'hub.typing')).toHaveLength(1)
    now += 4000
    await connector.tick()
    expect(calls.filter((call) => call.method === 'hub.typing')).toHaveLength(2)
    const end = {
      type: 'turn/end',
      seq: 2,
      time: now,
      data: { turn: 1, reason: { kind: 'completed' } },
    }
    live.events.push(end)
    connector.observeEvent(live, end)
    now += 4000
    await connector.tick()
    expect(calls.filter((call) => call.method === 'hub.typing')).toHaveLength(2)
  })

  it('queues direct GUI owner prompts once and skips bridge-originated prompts', () => {
    const { make, live } = setup()
    const connector = make()
    const gui = {
      type: 'user/message',
      seq: 10,
      time: 20,
      data: {
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'From **GUI**' }],
        id: 'gui-1',
      },
    }
    connector.observeEvent(live, gui)
    connector.observeEvent(live, gui)
    connector.observeEvent(live, {
      ...gui,
      seq: 11,
      data: {
        ...gui.data,
        source: { kind: 'user', rpcId: 'mesh-prompt-1001-1-1' },
      },
    })
    const events = (connector as unknown as { store: { events: ConnectorEvent[] } }).store.events
    expect(events.map((event) => event.kind)).toEqual(['prompt'])
    expect(events[0]).toMatchObject({
      kind: 'prompt',
      sessionId: live.id,
      seq: 10,
      text: 'From **GUI**',
      title: 'Live task',
    })
  })

  it('flushes durable events to the Hub and removes only acknowledged ids', async () => {
    const { make, live, calls } = setup()
    const connector = make()
    connector.sessionStarted(live)
    connector.sessionArchived(live.id)
    await connector.tick()
    expect(calls.filter((call) => call.method === 'hub.events')).toHaveLength(1)
    const sent = calls.filter((call) => call.method === 'hub.events')[0]?.params as {
      events: ConnectorEvent[]
    }
    expect(sent.events.map((event) => event.kind)).toEqual(['session-created', 'session-archived'])
    expect((connector as unknown as { store: { events: ConnectorEvent[] } }).store.events).toEqual(
      [],
    )
  })

  it('starts no Telegram work and delegates relayed offers to the local interaction authority', async () => {
    const { make } = setup()
    const connector = make()
    const downstream = Promise.resolve({ answers: [{ id: 'q', selected: ['A'] }] })
    await expect(
      connector.onQuestion(
        { questions: [{ id: 'q', question: 'Pick', options: [{ label: 'A' }] }], agent: undefined },
        () => downstream,
      ),
    ).resolves.toEqual({
      answers: [{ id: 'q', selected: ['A'] }],
    })
  })
})
