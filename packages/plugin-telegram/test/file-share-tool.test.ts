import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTelegramFileTool, TELEGRAM_FILE_TOOL } from '../src/host/file-share-tool.js'
import { Connector } from '../src/host/mesh/connector.js'
import type { HubRpc } from '../src/host/mesh/connector-interactions.js'
import type { AgentLike, SessionLike } from '../src/host/surfaces.js'

function session(id: string, options: { origin?: 'subagent'; cwd?: string } = {}): SessionLike {
  return {
    id,
    header: {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    },
    snapshotEvents: () => [],
  }
}

function agent(id: string, value: SessionLike): AgentLike {
  return { id, session: value }
}

function setup() {
  const requests: {
    sessionId: string
    path: string
    caption?: string
    signal?: AbortSignal
  }[] = []
  let runtime:
    | {
        connector: {
          shareFile(request: {
            sessionId: string
            path: string
            caption?: string
            signal?: AbortSignal
          }): Promise<{ messageId: number; name: string; bytes: number }>
        }
      }
    | undefined
  const tool = createTelegramFileTool(() => runtime)
  runtime = {
    connector: {
      async shareFile(request) {
        requests.push(request)
        return { messageId: 77, name: 'demo.gif', bytes: 1234 }
      },
    },
  }
  return { tool, requests, setRuntime: (value: typeof runtime) => (runtime = value) }
}

const signal = new AbortController().signal
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe('telegram_send_file tool', () => {
  it('resolves a relative artifact path and returns the Telegram receipt', async () => {
    const { tool, requests } = setup()
    expect(tool.name).toBe(TELEGRAM_FILE_TOOL)
    const output = await tool.execute(
      { file_path: 'out/demo.gif', caption: 'Preview' },
      { agent: agent('a1', session('session-1', { cwd: '/workspace/project' })), signal },
    )
    expect(output.text).toContain('demo.gif')
    expect(output.text).toContain('message 77')
    expect(requests).toEqual([
      {
        sessionId: 'session-1',
        path: resolve('/workspace/project', 'out/demo.gif'),
        caption: 'Preview',
        signal,
      },
    ])
    expect(tool.output.render({}, output)).toEqual([{ type: 'text', text: output.text }])
  })

  it('requires a root calling agent and a connected runtime', async () => {
    const { tool, setRuntime } = setup()
    await expect(
      tool.execute(
        { file_path: 'x.gif' },
        { agent: agent('a1', session('child', { origin: 'subagent' })), signal },
      ),
    ).rejects.toThrow('root session')
    await expect(tool.execute({ file_path: 'x.gif' }, { signal })).rejects.toThrow('calling agent')
    setRuntime(undefined)
    await expect(
      tool.execute(
        { file_path: 'x.gif' },
        { agent: agent('a1', session('root', { cwd: '/workspace' })), signal },
      ),
    ).rejects.toThrow('not connected')
  })

  it('validates arguments before calling the connector', async () => {
    const { tool, requests } = setup()
    const exec = { agent: agent('a1', session('root', { cwd: '/workspace' })), signal }
    await expect(tool.execute({}, exec)).rejects.toThrow('file_path')
    await expect(tool.execute({ file_path: 'a.gif', extra: true }, exec)).rejects.toThrow(
      'does not accept',
    )
    await expect(tool.execute({ file_path: 'a.gif', caption: 4 }, exec)).rejects.toThrow('caption')
    await expect(
      tool.execute({ file_path: 'a.gif', caption: 'x'.repeat(1025) }, exec),
    ).rejects.toThrow('at most 1024')
    expect(requests).toHaveLength(0)
  })

  it('tells the agent to share finished Telegram artifacts including presented pages', () => {
    const { tool } = setup()
    const description = tool.description.toLowerCase()
    for (const token of ['html', 'gif', 'screenshot', 'image', 'pdf', 'present']) {
      expect(description).toContain(token)
    }
    expect(description).toContain('does not send')
    expect(description).not.toContain('when a file is useful in telegram')
  })

  it('shares a file under emergency Hub ownership and fails cleanly without a partial upload on ownership loss', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-file-share-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const small = join(dir, 'report.html')
    writeFileSync(small, '<html><body>report</body></html>', 'utf8')
    const large = join(dir, 'large.html')
    writeFileSync(large, 'x'.repeat(500 * 1024), 'utf8')
    const root: SessionLike = {
      id: 'root-1',
      header: { cwd: dir },
      snapshotEvents: () => [],
    }
    const calls: Record<string, unknown>[] = []
    let ownership: 'emergency' | 'lost' = 'emergency'
    const hub: HubRpc = {
      async call<T>(method: string, params: unknown): Promise<T> {
        expect(method).toBe('hub.fileShare')
        const chunk = params as Record<string, unknown>
        calls.push(chunk)
        if (ownership === 'lost') {
          throw Object.assign(new Error('Hub ownership changed during file transfer'), {
            code: 'not-leader',
          })
        }
        if (chunk.totalChunks === 2 && chunk.index === 0) {
          ownership = 'lost'
          return { done: false } as T
        }
        return {
          done: chunk.index === (chunk.totalChunks as number) - 1,
          messageId: 321,
        } as T
      },
    }
    const connector = new Connector({
      nodeId: 'desk',
      statePath: join(dir, 'connector.json'),
      hub,
      sessions: { get: (id) => (id === root.id ? root : undefined), flush: async () => true },
      workspaceRegistry: { archivedSessionIds: [] },
      now: () => 100,
    })
    const tool = createTelegramFileTool(() => ({ connector }))
    const exec = { agent: agent('a1', root), signal }
    const accepted = await tool.execute({ file_path: 'report.html', caption: 'Report' }, exec)
    expect(accepted.text).toContain('report.html')
    expect(accepted.text).toContain('message 321')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ sessionId: 'root-1', caption: 'Report', totalChunks: 1 })

    await expect(tool.execute({ file_path: 'large.html' }, exec)).rejects.toThrow(
      /Telegram file transfer failed/,
    )
    // The second chunk was refused after ownership loss; no final upload was attempted.
    expect(calls).toHaveLength(3)
    expect(calls[2]).toMatchObject({ index: 1, totalChunks: 2 })
  })
})
