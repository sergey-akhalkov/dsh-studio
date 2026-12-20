import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  boundedJsonText,
  boundedToolResultMetadata,
  boundedToolResultText,
  boundedWorkerReceiptText,
  toolResultByteLength,
} from '../../src/host/handlers/tool-result.ts'
import { apply } from '../../src/host/index.ts'
import { Journal } from '../../src/host/journal.ts'

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const directory of TEMP_DIRECTORIES.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-result-cut-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

async function waitFor(check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error('condition did not settle in time')
}

function fakeHost(workspace: string) {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const agent = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: workspace } },
    ctx: { on: () => () => {} },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const add = (name: string, listener: Listener): (() => void) => {
    const list = listeners.get(name) ?? []
    list.push(listener)
    listeners.set(name, list)
    return () => {}
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') {
        return { get: (id: string) => (id === agent.id ? agent : undefined), list: () => [agent] }
      }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      return undefined
    },
    provide: () => {},
    on: add,
    effect(callback: () => () => void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }
  return {
    ctx,
    agent,
    listeners,
    async emit(name: string, ...args: unknown[]): Promise<unknown> {
      let result: unknown
      for (const listener of listeners.get(name) ?? []) result = await listener(...args)
      return result
    },
    dispose(): void {
      for (const cleanup of disposers.splice(0).reverse()) cleanup()
      listeners.clear()
    },
  }
}

describe('tools/result bounded cutover', () => {
  it('extracts only a bounded text window and defers exact bytes for an oversized result', () => {
    const payload = 'x'.repeat(200_000)
    const result = { isError: false, content: [{ type: 'text', text: payload }] }
    const metadata = boundedToolResultMetadata(result, { maxRecordBytes: 4096 })
    expect(metadata.detail).toBe('x'.repeat(500))
    expect(metadata.totalChars).toBe(200_000)
    expect(metadata.truncated).toBe(true)
    expect(metadata.needsExactBytes).toBe(true)
    expect(metadata.bytes).toBeUndefined()
    expect(boundedToolResultText(result, 10)).toEqual({
      text: 'x'.repeat(10),
      totalChars: 200_000,
      complete: false,
    })
    expect(
      toolResultByteLength({
        content: [
          { type: 'text', text: 'é' },
          { type: 'text', text: 'ab' },
        ],
      }),
    ).toBe(5)
    expect(
      boundedToolResultMetadata({ isError: false, content: [{ type: 'text', text: 'tiny' }] }),
    ).toMatchObject({ detail: 'tiny', bytes: 4, truncated: false, needsExactBytes: false })
  })

  it('bounds worker receipt extraction without serializing a whole value', () => {
    let serialized = false
    const value = {
      name: 'child-1',
      toJSON() {
        serialized = true
        throw new Error('the whole value must not be serialized')
      },
    }
    const text = boundedWorkerReceiptText(
      { isError: false, content: [{ type: 'text', text: 'started subagent child-1' }], value },
      20_000,
    )
    expect(text).toContain('child-1')
    expect(serialized).toBe(false)
    const json = boundedJsonText({ name: 'child-1', huge: 'y'.repeat(100_000) }, 64)
    expect(json.length).toBeLessThanOrEqual(64)
    expect(json).toContain('"name":"child-1"')
  })

  it('keeps the handler off full payload byte measurement and records exact bytes in the background', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const journal = new Journal()
    const host = fakeHost(workspace)
    apply(host.ctx as never)
    const byteLength = vi.spyOn(Buffer, 'byteLength')
    try {
      const secret = 'authorization: Bearer SECRET-TOKEN-123'
      const payload = `${secret}${'x'.repeat(200_000)}`
      await host.emit(
        'tools/result',
        { agent: host.agent, callId: 'call-large', name: 'read', arguments: {} },
        { isError: false, content: [{ type: 'text', text: payload }] },
      )
      const scannedSynchronously = byteLength.mock.calls.some(
        ([value]) => typeof value === 'string' && value.length > 50_000,
      )
      expect(scannedSynchronously).toBe(false)
      await waitFor(
        async () => (await journal.read(workspace, 'session-1', 0, 50)).records.length === 1,
      )
      const { records } = await journal.read(workspace, 'session-1', 0, 50)
      expect(records[0]).toMatchObject({
        kind: 'tools/result',
        subject: 'read',
        summary: 'read ok; output omitted',
        bytes: Buffer.byteLength(payload, 'utf8'),
        truncated: true,
      })
      expect(JSON.stringify(records)).not.toContain('SECRET-TOKEN-123')
    } finally {
      host.dispose()
    }
  })
})
