import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  migrateLegacyTodToken,
  readStoredTodToken,
  storeTodToken,
  type TodConfigEditorLike,
  type TodCredentialRecord,
  type TodCredentialService,
} from '../src/host/credentials.ts'
import { ONEDEV_TOKEN_KEY, ONEDEV_TOKEN_PATH } from '../src/host/shared.ts'
import { createTodTokenRoute } from '../src/host/token-route.ts'

class MemoryStore implements TodCredentialService {
  readonly records = new Map<string, TodCredentialRecord>()
  readonly writes: string[] = []
  writable = true

  async readRecord(key: string): Promise<TodCredentialRecord | undefined> {
    return this.records.get(key)
  }

  async describeRecord(key: string): Promise<{ configured: boolean; writable: boolean }> {
    return { configured: this.records.has(key), writable: this.writable }
  }

  async modifyRecord(
    key: string,
    mutate: (current: TodCredentialRecord | undefined) => Promise<TodCredentialRecord | undefined>,
  ): Promise<TodCredentialRecord | undefined> {
    const current = this.records.get(key)
    const next = await mutate(current)
    if (next === undefined) return current
    this.writes.push(key)
    this.records.set(key, next)
    return next
  }
}

class MemoryEditor implements TodConfigEditorLike {
  config: Record<string, unknown>
  edits = 0

  constructor(config: Record<string, unknown>) {
    this.config = config
  }

  async edit(
    _entry: unknown,
    change: (
      current: Record<string, unknown>,
      inherited: Record<string, unknown>,
    ) => Record<string, unknown>,
  ): Promise<void> {
    this.edits += 1
    this.config = change(this.config, {})
  }
}

interface FakeResponseState {
  status: number
  headers: Record<string, string>
  body: string
}

function fakeResponse(): { res: ServerResponse; state: FakeResponseState } {
  const state: FakeResponseState = { status: 0, headers: {}, body: '' }
  const res = {
    writeHead(status: number, headers: Record<string, string> = {}) {
      state.status = status
      state.headers = headers
      return res
    },
    end(chunk = '') {
      state.body += String(chunk)
    },
  } as unknown as ServerResponse
  return { res, state }
}

function fakeRequest(
  method: string,
  body?: string,
  contentType = 'application/json',
): IncomingMessage {
  const req = Readable.from(
    body === undefined ? [] : [Buffer.from(body)],
  ) as unknown as IncomingMessage & {
    method: string
    headers: Record<string, string>
  }
  req.method = method
  req.headers =
    contentType === '' ? { accept: 'application/json' } : { 'content-type': contentType }
  return req
}

async function callRoute(
  route: ReturnType<typeof createTodTokenRoute>,
  method: string,
  body?: string,
  contentType = 'application/json',
) {
  const { res, state } = fakeResponse()
  await route.handler(fakeRequest(method, body, contentType), res)
  return state
}

describe('OneDev DSH credentials record', () => {
  it('distinguishes an absent record from an unusable one and stores exact tokens', async () => {
    const store = new MemoryStore()
    expect(await readStoredTodToken(store)).toBeUndefined()
    await storeTodToken(store, 'exact-token')
    expect(await readStoredTodToken(store)).toBe('exact-token')
    expect(store.records.get(ONEDEV_TOKEN_KEY)).toEqual({ kind: 'api-key', key: 'exact-token' })
    store.records.set(ONEDEV_TOKEN_KEY, { kind: 'grant', payload: { token: 'wrong-shape' } })
    await expect(readStoredTodToken(store)).rejects.toThrow('unusable')
    await expect(storeTodToken(store, 'bad token')).rejects.toThrow('whitespace')
    await expect(storeTodToken(store, '')).rejects.toThrow('non-empty')
    await expect(storeTodToken(store, 'bad\0token')).rejects.toThrow('whitespace')
  })

  it('writes a legacy token before removing the unchanged profile field', async () => {
    const store = new MemoryStore()
    let recordPresentDuringEdit = false
    const memoryEditor = new MemoryEditor({
      serverUrl: 'https://onedev.example.com',
      accessToken: 'legacy-token',
      autoInstall: false,
    })
    const originalEdit = memoryEditor.edit.bind(memoryEditor)
    memoryEditor.edit = async (entry, change) => {
      recordPresentDuringEdit = (await readStoredTodToken(store)) === 'legacy-token'
      await originalEdit(entry, change)
    }
    const migrated = await migrateLegacyTodToken({
      store,
      editor: memoryEditor,
      entry: {},
      legacyToken: 'legacy-token',
    })
    expect(migrated).toBe(true)
    expect(recordPresentDuringEdit).toBe(true)
    expect(memoryEditor.config).toEqual({
      serverUrl: 'https://onedev.example.com',
      autoInstall: false,
    })
    expect(await readStoredTodToken(store)).toBe('legacy-token')
  })

  it('keeps an existing or concurrently created record and removes the unchanged legacy field', async () => {
    const store = new MemoryStore()
    store.records.set(ONEDEV_TOKEN_KEY, { kind: 'api-key', key: 'existing-token' })
    const editor = new MemoryEditor({ accessToken: 'legacy-token', serverUrl: 'https://x.test' })
    expect(
      await migrateLegacyTodToken({
        store,
        editor,
        entry: {},
        legacyToken: 'legacy-token',
      }),
    ).toBe(true)
    expect(store.records.get(ONEDEV_TOKEN_KEY)?.key).toBe('existing-token')
    expect(editor.config).toEqual({ serverUrl: 'https://x.test' })

    const concurrent = new MemoryStore()
    const originalModify = concurrent.modifyRecord.bind(concurrent)
    concurrent.modifyRecord = async (key, mutate) => {
      if (!concurrent.records.has(key)) {
        concurrent.records.set(key, { kind: 'api-key', key: 'concurrent-token' })
      }
      return originalModify(key, mutate)
    }
    const concurrentEditor = new MemoryEditor({ accessToken: 'legacy-token' })
    expect(
      await migrateLegacyTodToken({
        store: concurrent,
        editor: concurrentEditor,
        entry: {},
        legacyToken: 'legacy-token',
      }),
    ).toBe(true)
    expect(concurrent.records.get(ONEDEV_TOKEN_KEY)?.key).toBe('concurrent-token')
    expect(concurrentEditor.config).toEqual({})
  })

  it('preserves changed legacy values and rejects unusable existing records', async () => {
    const store = new MemoryStore()
    const changed = new MemoryEditor({ accessToken: 'changed-token' })
    expect(
      await migrateLegacyTodToken({
        store,
        editor: changed,
        entry: {},
        legacyToken: 'legacy-token',
      }),
    ).toBe(false)
    expect(changed.config).toEqual({ accessToken: 'changed-token' })
    expect(store.records.get(ONEDEV_TOKEN_KEY)?.key).toBe('legacy-token')

    const unusable = new MemoryStore()
    unusable.records.set(ONEDEV_TOKEN_KEY, { kind: 'grant', payload: {} })
    const editor = new MemoryEditor({ accessToken: 'legacy-token' })
    const logs: string[] = []
    expect(
      await migrateLegacyTodToken({
        store: unusable,
        editor,
        entry: {},
        legacyToken: 'legacy-token',
        log: (message) => logs.push(message),
      }),
    ).toBe(false)
    expect(unusable.records.get(ONEDEV_TOKEN_KEY)).toEqual({ kind: 'grant', payload: {} })
    expect(editor.config).toEqual({ accessToken: 'legacy-token' })
    expect(logs.join(' ')).not.toContain('legacy-token')
  })

  it('preserves the legacy field on write failure or missing services and retries cleanup', async () => {
    const failing = new MemoryStore()
    failing.modifyRecord = async () => {
      throw new Error('provider error with legacy-token')
    }
    const editor = new MemoryEditor({ accessToken: 'legacy-token' })
    const logs: string[] = []
    expect(
      await migrateLegacyTodToken({
        store: failing,
        editor,
        entry: {},
        legacyToken: 'legacy-token',
        log: (message) => logs.push(message),
      }),
    ).toBe(false)
    expect(editor.edits).toBe(0)
    expect(editor.config).toEqual({ accessToken: 'legacy-token' })
    expect(logs.join(' ')).not.toContain('legacy-token')

    const noService = new MemoryEditor({ accessToken: 'legacy-token' })
    expect(
      await migrateLegacyTodToken({ editor: noService, entry: {}, legacyToken: 'legacy-token' }),
    ).toBe(false)
    expect(noService.edits).toBe(0)

    const store = new MemoryStore()
    const retryConfig = { accessToken: 'legacy-token', refreshHours: 6 }
    const noEditorStore = await migrateLegacyTodToken({
      store,
      entry: {},
      legacyToken: 'legacy-token',
    })
    expect(noEditorStore).toBe(false)
    expect(store.records.get(ONEDEV_TOKEN_KEY)?.key).toBe('legacy-token')
    const retryEditor = new MemoryEditor(retryConfig)
    expect(
      await migrateLegacyTodToken({
        store,
        editor: retryEditor,
        entry: {},
        legacyToken: 'legacy-token',
        cancelled: () => true,
      }),
    ).toBe(false)
    expect(retryEditor.edits).toBe(0)
    expect(
      await migrateLegacyTodToken({
        store,
        editor: retryEditor,
        entry: {},
        legacyToken: 'legacy-token',
      }),
    ).toBe(true)
    expect(retryEditor.config).toEqual({ refreshHours: 6 })
  })
})

describe('OneDev token management route', () => {
  it('registers the exact authenticated route and reports status without readback', async () => {
    const store = new MemoryStore()
    const route = createTodTokenRoute(() => store)
    expect(route).toMatchObject({
      kind: 'exact',
      path: ONEDEV_TOKEN_PATH,
      auth: 'required',
    })
    const missing = await callRoute(route, 'GET', undefined, '')
    expect(missing.status).toBe(200)
    expect(JSON.parse(missing.body)).toEqual({ configured: false, writable: true })
    expect(missing.headers['cache-control']).toBe('no-store')

    await storeTodToken(store, 'secret-token-value')
    const present = await callRoute(route, 'GET', undefined, '')
    expect(JSON.parse(present.body)).toEqual({ configured: true, writable: true })
    expect(present.body).not.toContain('secret-token-value')

    const unavailable = await callRoute(
      createTodTokenRoute(() => undefined),
      'GET',
      undefined,
      '',
    )
    expect(unavailable.status).toBe(200)
    expect(JSON.parse(unavailable.body)).toEqual({ configured: false, writable: false })

    const unreadable = new MemoryStore()
    unreadable.readRecord = async () => {
      throw new Error('provider failure with secret-token-value')
    }
    const failed = await callRoute(
      createTodTokenRoute(() => unreadable),
      'GET',
      undefined,
      '',
    )
    expect(failed.status).toBe(503)
    expect(failed.body).not.toContain('secret-token-value')

    store.records.set(ONEDEV_TOKEN_KEY, { kind: 'grant', payload: {} })
    const invalid = await callRoute(route, 'GET', undefined, '')
    expect(invalid.status).toBe(503)
    expect(invalid.headers['cache-control']).toBe('no-store')
  })

  it('stores exact valid tokens with 204 and never echoes request contents', async () => {
    const store = new MemoryStore()
    const route = createTodTokenRoute(() => store)
    const token = 'exact-token-value-123'
    const response = await callRoute(route, 'POST', JSON.stringify({ token }))
    expect(response.status).toBe(204)
    expect(response.body).toBe('')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(store.records.get(ONEDEV_TOKEN_KEY)).toEqual({ kind: 'api-key', key: token })
    expect(response.body).not.toContain(token)
  })

  it('rejects invalid, extra, malformed, oversized, and wrong-media requests without writes', async () => {
    const store = new MemoryStore()
    const route = createTodTokenRoute(() => store)
    const bodies = [
      '',
      '{',
      '[]',
      'null',
      JSON.stringify({ token: '' }),
      JSON.stringify({ token: 'bad token' }),
      JSON.stringify({ token: 'bad\0token' }),
      JSON.stringify({ token: 42 }),
      JSON.stringify({ token: 'valid-token', extra: true }),
      JSON.stringify({ token: 'x'.repeat(17 * 1024) }),
    ]
    for (const body of bodies) {
      const response = await callRoute(route, 'POST', body)
      expect([400, 413]).toContain(response.status)
      expect(response.body).not.toContain('valid-token')
      expect(response.body).not.toContain('bad token')
    }
    expect(store.writes).toEqual([])
    const wrongMedia = await callRoute(
      route,
      'POST',
      JSON.stringify({ token: 'valid-token' }),
      'text/plain',
    )
    expect(wrongMedia.status).toBe(415)
    expect(store.writes).toEqual([])
    const wrongMethod = await callRoute(route, 'PUT', JSON.stringify({ token: 'valid-token' }))
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.allow).toBe('GET, POST')
    expect(wrongMethod.headers['cache-control']).toBe('no-store')
  })

  it('returns sanitized errors when the credentials store cannot write', async () => {
    const store = new MemoryStore()
    store.modifyRecord = async () => {
      throw new Error('provider failed with secret-token-value')
    }
    const route = createTodTokenRoute(() => store)
    const response = await callRoute(route, 'POST', JSON.stringify({ token: 'secret-token-value' }))
    expect(response.status).toBe(503)
    expect(response.body).toContain('could not save')
    expect(response.body).not.toContain('secret-token-value')
    const unavailable = await callRoute(
      createTodTokenRoute(() => undefined),
      'POST',
      JSON.stringify({ token: 'secret-token-value' }),
    )
    expect(unavailable.status).toBe(503)
    expect(unavailable.body).not.toContain('secret-token-value')
  })
})
