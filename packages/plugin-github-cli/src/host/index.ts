import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { GhAuthService } from './auth.js'
import { type GhPluginConfig, resolveGhConfig } from './config.js'
import {
  GhExecutor,
  type SandboxPolicyServiceLike,
  type SandboxServiceLike,
  type SubprocessServiceLike,
  type WorkingDirectoryServiceLike,
} from './executor.js'
import { HelpCatalog } from './help.js'
import { defaultProcessPathBook, type ProcessPathBook } from './path.js'
import { GhResolver } from './resolver.js'
import { GhRunPolicy } from './run-policy.js'
import { defaultCacheDir, GhRuntimeManager } from './runtime.js'
import { createSkillProvider } from './skill.js'
import { GhStatusService } from './status.js'
import { createGhTools } from './tools.js'

/**
 * GitHub CLI plugin: wires the managed runtime, three model-facing tools,
 * on-demand skill, DSH write policy, and process PATH ownership.
 */

export const name = '@dsh-studio/plugin-github-cli'
export const inject = ['tools', 'skills']

export interface ApplyOptions {
  fetch?: typeof fetch
  probe?: (executable: string, version: string) => Promise<boolean>
  probeVersion?: (executable: string) => Promise<string | undefined>
  platform?: NodeJS.Platform
  arch?: string
  now?: () => number
  random?: () => number
  removeDirectory?: (directory: string) => Promise<void>
  lockTimeoutMs?: number
  lockStaleMs?: number
  lockRetryMs?: number
  pathBook?: ProcessPathBook
  pathValue?: () => string | undefined
  manager?: GhRuntimeManager
  resolver?: GhResolver
}

function serviceOf<T>(ctx: Context, name: string): T | undefined {
  const get = (ctx as unknown as { get?: (service: string) => unknown }).get
  return typeof get === 'function' ? (get.call(ctx, name) as T | undefined) : undefined
}

export function apply(
  ctx: Context,
  configInput: GhPluginConfig = {},
  options: ApplyOptions = {},
): void {
  const config = resolveGhConfig(configInput)
  const log = (message: string): void => {
    const logger = (ctx as unknown as { logger?: { warn?: (line: string) => void } }).logger
    if (typeof logger?.warn === 'function') logger.warn(message)
  }
  const manager =
    options.manager ??
    new GhRuntimeManager({
      cacheDir: config.cacheDir ?? defaultCacheDir(),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.arch === undefined ? {} : { arch: options.arch }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.random === undefined ? {} : { random: options.random }),
      ...(options.removeDirectory === undefined
        ? {}
        : { removeDirectory: options.removeDirectory }),
      ...(options.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: options.lockTimeoutMs }),
      ...(options.lockStaleMs === undefined ? {} : { lockStaleMs: options.lockStaleMs }),
      ...(options.lockRetryMs === undefined ? {} : { lockRetryMs: options.lockRetryMs }),
      log,
    })
  const resolver =
    options.resolver ??
    new GhResolver({
      manager,
      ...(config.executable === undefined ? {} : { configuredExecutable: config.executable }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.probeVersion === undefined ? {} : { probeVersion: options.probeVersion }),
      ...(options.pathValue === undefined ? {} : { pathValue: options.pathValue }),
    })
  const lifecycle = new AbortController()
  const executor = new GhExecutor({
    config,
    lifecycleSignal: lifecycle.signal,
    subprocess: () => serviceOf<SubprocessServiceLike>(ctx, 'subprocess'),
    sandboxPolicy: () => serviceOf<SandboxPolicyServiceLike>(ctx, 'sandboxPolicy'),
    sandbox: () => serviceOf<SandboxServiceLike>(ctx, 'sandbox'),
    workingDirectory: () => serviceOf<WorkingDirectoryServiceLike>(ctx, 'workingDirectory'),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  const help = new HelpCatalog({
    runHelp: (exec, executable, args, runOptions) =>
      executor.execute(exec, executable, args, {
        ...runOptions,
        allowProcessFallbackCwd: true,
      }),
    defaultLimit: config.maxOutputBytes,
    maxLimit: config.maxOutputBytes,
    timeoutMs: Math.min(config.timeoutMs, 60_000),
  })
  const auth = new GhAuthService((exec, executable, args, runOptions) =>
    executor.execute(exec, executable, args, { ...runOptions, allowProcessFallbackCwd: true }),
  )
  const status = new GhStatusService({
    resolver,
    auth,
    platform: options.platform ?? process.platform,
    refreshHours: config.refreshHours,
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  const policy = new GhRunPolicy(resolver, help, config)
  const pathBook = options.pathBook ?? defaultProcessPathBook
  const owner = Symbol('dsh-studio-github-cli')

  const applyPath = (executable: string | undefined): void => {
    help.clear()
    if (
      config.pathMode === 'process' &&
      config.executable === undefined &&
      executable !== undefined
    )
      pathBook.update(owner, dirname(executable))
    else pathBook.remove(owner)
  }
  manager.setOnChange(applyPath)
  applyPath(manager.current)

  const disposers: Array<() => void> = []
  const track = (disposer: unknown): void => {
    if (typeof disposer === 'function') disposers.push(disposer as () => void)
  }
  track(ctx.skills.registerProvider(() => createSkillProvider()))
  for (const tool of createGhTools({ config, resolver, status, help, executor, policy }))
    track(ctx.tools.register(tool))
  track(ctx.on('tools/pre-execute', (exec, next) => policy.preExecute(exec, next)))
  track(ctx.tools.guard((exec) => policy.guard(exec)))

  let disposed = false
  ctx.effect(() => {
    if (config.executable === undefined) {
      manager.startAuto({
        autoInstall: config.autoInstall,
        autoUpdate: config.autoUpdate,
        refreshHours: config.refreshHours,
      })
    } else {
      void manager.validate()
    }
    return async () => {
      if (disposed) return
      disposed = true
      for (let index = disposers.length - 1; index >= 0; index--) {
        try {
          disposers[index]?.()
        } catch {
          // A scope-owned disposer may already have run during plugin unload.
        }
      }
      lifecycle.abort(new Error('github-cli plugin disposed'))
      manager.setOnChange(undefined)
      pathBook.remove(owner)
      help.clear()
      await manager.dispose()
    }
  })
}
