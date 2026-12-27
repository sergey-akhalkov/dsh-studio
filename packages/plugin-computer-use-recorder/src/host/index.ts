import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { resolveConfig } from './config.js'
import { type ClientReport, PACKAGE_NAME, REPORT_PATH, type RecordingConfig } from './contracts.js'
import { errorView } from './errors.js'
import { WindowsNativeLocator } from './locator.js'
import { NativeEncoder } from './media.js'
import { packageRootFrom } from './paths.js'
import { NodeProcessRunner } from './process.js'
import { RecordingManager } from './recording.js'
import { parseReport, ReportStore } from './report-store.js'
import { PackagedRuntimeProvider } from './runtime.js'
import { createRecorderSkillProvider } from './skill.js'
import { createRecorderTool } from './tools.js'

export { Config } from './config.js'

export const name = PACKAGE_NAME
export const inject = ['tools', 'skills']

interface WebServerLike {
  register(route: WebRoute): () => void
  getOrigin(): string
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('report body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function packageVersion(packageDir: string): string {
  try {
    return String(
      (JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version?: string })
        .version ?? '0.0.0',
    )
  } catch {
    return '0.0.0'
  }
}

function dshVersion(): string {
  const install = process.env.DSH_INSTALL_DIR
  if (!install) return 'unknown'
  try {
    return String(
      (JSON.parse(readFileSync(join(install, 'package.json'), 'utf8')) as { version?: string })
        .version ?? 'unknown',
    )
  } catch {
    return 'unknown'
  }
}

function registerReportRoute(ctx: Context, webServer: WebServerLike, reports: ReportStore): void {
  const route: WebRoute = {
    kind: 'exact',
    path: REPORT_PATH,
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      try {
        const body = await readBody(req, 256 * 1024)
        const report = parseReport(JSON.parse(body) as unknown)
        if (!report) {
          json(res, 400, { error: 'Invalid preview report' })
          return
        }
        reports.ingest(report as ClientReport, Date.now())
        res.writeHead(204)
        res.end()
      } catch (error) {
        json(res, 400, errorView(error))
      }
    },
  }
  ctx.effect(() => webServer.register(route))
}

/** Register the recorder tool, lazy skill, preview report sink, and lifecycle cleanup. */
export function apply(ctx: Context, rawConfig?: unknown): void {
  let warned = false
  const currentConfig = (): RecordingConfig => {
    try {
      return resolveConfig(rawConfig)
    } catch (error) {
      if (!warned) {
        warned = true
        ctx.logger?.warn?.(
          `computer-use-recorder config ignored: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      return resolveConfig({})
    }
  }
  const config = currentConfig()
  const packageDir = packageRootFrom(import.meta.url)
  const reports = new ReportStore()
  const manager = new RecordingManager({
    config: currentConfig,
    reports,
    locator: new WindowsNativeLocator(),
    runtime: new PackagedRuntimeProvider(packageDir, config),
    runner: new NodeProcessRunner(),
    encoder: new NativeEncoder(),
    version: packageVersion(packageDir),
    dshVersion: dshVersion(),
  })
  ctx.effect(() => ctx.tools.register(createRecorderTool(manager)))
  ctx.effect(() => ctx.skills.registerProvider(() => createRecorderSkillProvider()))
  const context = ctx as Context & {
    get?: (name: string) => unknown
    on?: (event: string, listener: (...args: any[]) => void) => () => void
  }
  const webServer = context.get?.('webServer') as WebServerLike | undefined
  if (webServer) {
    registerReportRoute(ctx, webServer, reports)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (serviceCtx) => {
      const late = (serviceCtx as Context & { get?: (name: string) => unknown }).get?.(
        'webServer',
      ) as WebServerLike | undefined
      if (late) registerReportRoute(serviceCtx, late, reports)
    })
  }
  if (typeof context.on === 'function') {
    const turnEnd = context.on(
      'session/event',
      (session: { id?: string }, event: { type?: string }) => {
        if (event?.type === 'turn/end' && session?.id)
          void manager.cancelSession(String(session.id))
      },
    )
    const disposed = context.on(
      'agent/disposed',
      (payload: { agent?: { id?: string; session?: { id?: string } } }) => {
        const id = payload?.agent?.id ?? payload?.agent?.session?.id
        if (id) void manager.cancelSession(String(id))
      },
    )
    ctx.effect(() => () => {
      turnEnd()
      disposed()
    })
  }
  ctx.effect(() => () => {
    void manager.dispose()
  })
}
