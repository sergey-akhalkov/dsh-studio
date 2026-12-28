import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { WebServer } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, describe, expect, it } from 'vitest'
import { REPORT_PATH } from '../src/host/contracts.js'
import { apply } from '../src/host/index.js'

function report(sessionId: string, rendererId: string, selector: string) {
  return {
    protocol: 1,
    rendererId,
    generation: 1,
    sessionId,
    documentVisible: true,
    window: {
      screenX: 0,
      screenY: 0,
      outerWidth: 1200,
      outerHeight: 800,
      innerWidth: 1200,
      innerHeight: 800,
      dpr: 1,
    },
    previews: [
      {
        selector,
        label: `${sessionId} · Demo`,
        rect: { x: 80, y: 80, width: 480, height: 320 },
        visible: true,
        chromeHidden: true,
        occluded: false,
        streaming: true,
        presentedFps: 30,
        maxGapMs: 40,
        sampleMs: 2500,
      },
    ],
    observedAt: Date.now(),
  }
}

const savedEnvironment = {
  ffmpeg: process.env.DSH_RECORDER_FFMPEG,
  gifski: process.env.DSH_RECORDER_GIFSKI,
}

function authorizationOf(request: {
  headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
}): string | undefined {
  const headers = request.headers
  if (headers instanceof Headers) return headers.get('authorization') ?? undefined
  const value = headers.authorization
  return typeof value === 'string' ? value : value?.[0]
}

interface RecorderToolResult {
  previews?: Array<{ selector: string }>
  availability?: { available: boolean }
}

interface RecorderTool {
  name?: string
  execute: (args: unknown, exec: unknown) => Promise<RecorderToolResult>
}

afterEach(() => {
  for (const [key, value] of [
    ['DSH_RECORDER_FFMPEG', savedEnvironment.ffmpeg],
    ['DSH_RECORDER_GIFSKI', savedEnvironment.gifski],
  ] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('recorder Host transport integration', () => {
  it('serves the authenticated report route on the real DSH WebServer and isolates session reports', async () => {
    process.env.DSH_RECORDER_FFMPEG = join(tmpdir(), 'recorder-missing-ffmpeg.exe')
    process.env.DSH_RECORDER_GIFSKI = join(tmpdir(), 'recorder-missing-gifski.exe')
    const root = new Context()
    await root.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    const webServer = root.webServer
    const peer = { signal: new AbortController().signal } as never
    root.on('webserver/authorize', (request) => {
      if (authorizationOf(request) !== 'Bearer recorder-test-token') {
        return { kind: 'deny', status: 401 }
      }
      return { kind: 'allow', peer }
    })
    const tools: RecorderTool[] = []
    const disposers: Array<() => void> = []
    const ctx = {
      logger: { warn: () => undefined },
      effect(callback: () => (() => void) | undefined) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => undefined
      },
      tools: {
        register(tool: RecorderTool) {
          tools.push(tool)
          return () => undefined
        },
      },
      skills: { registerProvider: () => () => undefined },
      get: (service: string) => (service === 'webServer' ? webServer : undefined),
    }
    try {
      apply(ctx as never, {})
      const origin = webServer.getOrigin()
      const url = `${origin}${REPORT_PATH}`
      const headers = {
        'content-type': 'application/json',
        authorization: 'Bearer recorder-test-token',
      }

      const unauthorized = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(report('session-1', 'renderer-1', 'preview-1')),
      })
      expect(unauthorized.status).toBe(401)

      const invalid = await fetch(url, { method: 'POST', headers, body: '{' })
      expect(invalid.status).toBe(400)

      for (const [sessionId, rendererId, selector] of [
        ['session-1', 'renderer-1', 'preview-1'],
        ['session-2', 'renderer-2', 'preview-2'],
      ] as const) {
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(report(sessionId, rendererId, selector)),
        })
        expect(response.status).toBe(204)
      }

      const wrongMethod = await fetch(url, { headers })
      expect(wrongMethod.status).toBe(405)

      const tool = tools.find((candidate) => candidate.name === 'computer_recording')
      expect(tool).toBeDefined()
      if (!tool) throw new Error('recorder tool was not registered')
      const status = await tool.execute(
        { operation: 'status' },
        {
          agent: {
            id: 'session-1',
            session: { id: 'session-1', header: { cwd: tmpdir() } },
          },
        },
      )
      expect(status.previews?.map((item) => item.selector)).toEqual(['preview-1'])
      expect(status.availability?.available).toBe(false)
    } finally {
      for (const dispose of [...disposers].reverse()) dispose()
      await root.fiber.dispose()
    }
  })
})
