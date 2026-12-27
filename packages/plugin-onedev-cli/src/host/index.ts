import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { TodAuthService } from './auth.js'
import {
  credentialSettingsOf,
  resolveTodConfig,
  type TodCredentialSettings,
  type TodPluginConfig,
  unwrapTodConfig,
} from './config.js'
import {
  type SandboxPolicyServiceLike,
  type SandboxServiceLike,
  type SubprocessServiceLike,
  TodExecutor,
  type WorkingDirectoryServiceLike,
} from './executor.js'
import { HelpCatalog } from './help.js'
import { defaultProcessPathBook, type ProcessPathBook } from './path.js'
import { TodResolver } from './resolver.js'
import { TodRunPolicy } from './run-policy.js'
import { defaultCacheDir, TodRuntimeManager } from './runtime.js'
import { createSkillProvider } from './skill.js'
import { TodStatusService } from './status.js'
import { createTodTools } from './tools.js'

/**
 * OneDev CLI plugin: wires the managed tod runtime, three model-facing tools,
 * on-demand skill, DSH write policy, and process PATH ownership.
 */

export const name = '@dsh-studio/plugin-onedev-cli'
export const inject = ['tools', 'skills']
export { Config } from './config.js'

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
  manager?: TodRuntimeManager
  resolver?: TodResolver
}

function serviceOf<T>(ctx: Context, name: string): T | undefined {
  const get = (ctx as unknown as { get?: (service: string) => unknown }).get
  return typeof get === 'function' ? (get.call(ctx, name) as T | undefined) : undefined
}

export function apply(
  ctx: Context,
  configInput: TodPluginConfig = {},
  options: ApplyOptions = {},
): void {
  const rawConfig = configInput
  const config = resolveTodConfig(unwrapTodConfig(rawConfig))
  const credentials = (): TodCredentialSettings => credentialSettingsOf(unwrapTodConfig(rawConfig))
  const log = (message: string): void => {
    const logger = (ctx as unknown as { logger?: { warn?: (line: string) => void } }).logger
    if (typeof logger?.warn === 'function') logger.warn(message)
  }
  const manager =
    options.manager ??
    new TodRuntimeManager({
      cacheDir: config.cacheDir ?? defaultCacheDir(),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.arch === undefined ? {} : { arch: options.arch }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      credentials,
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
    new TodResolver({
      manager,
      ...(config.executable === undefined ? {} : { configuredExecutable: config.executable }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.probeVersion === undefined ? {} : { probeVersion: options.probeVersion }),
      credentials,
      ...(options.pathValue === undefined ? {} : { pathValue: options.pathValue }),
    })
  const lifecycle = new AbortController()
  const executor = new TodExecutor({
    config,
    lifecycleSignal: lifecycle.signal,
    subprocess: () => serviceOf<SubprocessServiceLike>(ctx, 'subprocess'),
    credentials,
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
  const auth = new TodAuthService(
    (exec, executable, args, runOptions) =>
      executor.execute(exec, executable, args, { ...runOptions, allowProcessFallbackCwd: true }),
    { settings: credentials },
  )
  const status = new TodStatusService({
    resolver,
    auth,
    platform: options.platform ?? process.platform,
    refreshHours: config.refreshHours,
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  const policy = new TodRunPolicy(resolver, help, config)
  const pathBook = options.pathBook ?? defaultProcessPathBook
  const owner = Symbol('dsh-studio-onedev-cli')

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
  for (const tool of createTodTools({ config, resolver, status, help, executor, policy }))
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
      lifecycle.abort(new Error('onedev-cli plugin disposed'))
      manager.setOnChange(undefined)
      pathBook.remove(owner)
      help.clear()
      await manager.dispose()
    }
  })
}
