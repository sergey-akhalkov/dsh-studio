import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTelegramFileTool, TELEGRAM_FILE_TOOL } from '../src/host/file-share-tool.js'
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
})
