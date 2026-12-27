import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { type ExploreContextResult, ensureExploreContext } from './explore-context.js'
import type { OpenSpecRuntimeManager } from './runtime.js'

interface WorkingDirectoryService {
  get(session: unknown): string
}

export type ContextSyncState =
  | 'not-checked'
  | 'updated'
  | 'unchanged'
  | 'skipped'
  | 'error'
  | 'unavailable'

export interface ContextSyncStatus {
  readonly state: ContextSyncState
  readonly message?: string
  readonly configPath?: string
  readonly backupPath?: string
  readonly policyRevision?: number
  readonly updatedAt?: string
}

export interface ContextSyncMonitor {
  status(workspaceKey?: string): ContextSyncStatus
  latest(): ContextSyncStatus
}

interface AgentSyncState {
  readonly workspace: string
  readonly at: number
  readonly retryAfterMs: number
}

interface PendingAttempt {
  readonly promise: Promise<ExploreContextResult>
  readonly controller: AbortController
  waiters: number
}

const SUCCESS_RECHECK_MS = 5 * 60_000
const NEGATIVE_RECHECK_MS = 30_000
const SYNC_TIMEOUT_MS = 5_000

function workspaceKeyOf(workspace: string): string {
  let canonical: string
  try {
    canonical = realpathSync.native(workspace)
  } catch {
    canonical = resolve(workspace)
  }
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

function statusOf(result: ExploreContextResult, at: string): ContextSyncStatus {
  return {
    state: result.status,
    ...(result.message === undefined ? {} : { message: result.message }),
    ...(result.configPath === undefined ? {} : { configPath: result.configPath }),
    ...(result.backupPath === undefined ? {} : { backupPath: result.backupPath }),
    ...(result.policyRevision === undefined ? {} : { policyRevision: result.policyRevision }),
    updatedAt: at,
  }
}

/**
 * Keep the user's OpenSpec config context tuned for the official Explore
 * workflow before a session reaches its next model step. The manager coalesces
 * per-agent attempts, re-resolves the workspace on every step, and never lets
 * failures block model execution.
 */
export function registerExploreContextSync(
  ctx: Context,
  runtime: OpenSpecRuntimeManager,
  guidance: string,
): ContextSyncMonitor {
  const statuses = new Map<string, ContextSyncStatus>()
  let latest: ContextSyncStatus = { state: 'not-checked' }
  let globalStatus: ContextSyncStatus | undefined
  const monitor: ContextSyncMonitor = {
    status: (workspaceKey) =>
      workspaceKey === undefined
        ? latest
        : (statuses.get(workspaceKey) ?? globalStatus ?? { state: 'not-checked' }),
    latest: () => latest,
  }
  if (guidance.trim() === '') {
    latest = { state: 'unavailable', message: 'The Explore context guidance asset is unavailable.' }
    globalStatus = latest
    return monitor
  }
  const lifetime = new AbortController()
  if (typeof ctx.effect === 'function') ctx.effect(() => () => lifetime.abort())
  const attach = (serviceCtx: Context): void => {
    const workingDirectory = serviceCtx.get('workingDirectory') as
      | WorkingDirectoryService
      | undefined
    if (workingDirectory === undefined) return
    if (typeof serviceCtx.on !== 'function') {
      latest = {
        state: 'unavailable',
        message: 'The Host does not provide the optional pre-step hook.',
      }
      globalStatus = latest
      return
    }
    const settled = new WeakMap<Agent, AgentSyncState>()
    const pendingByAgent = new WeakMap<
      Agent,
      Set<{ readonly workspace: string; readonly cancel: () => void }>
    >()
    const attempts = new Map<string, PendingAttempt>()
    const cancelled: ExploreContextResult = {
      status: 'error',
      message: 'The OpenSpec Explore context synchronization was cancelled.',
    }
    const startAttempt = (workspace: string, key: string): PendingAttempt => {
      const existing = attempts.get(key)
      if (existing !== undefined) {
        existing.waiters += 1
        return existing
      }
      const controller = new AbortController()
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<ExploreContextResult>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve({
            status: 'error',
            message: 'The OpenSpec Explore context synchronization timed out after 5 seconds.',
          })
        }, SYNC_TIMEOUT_MS)
        if (typeof timer.unref === 'function') timer.unref()
      })
      const requestSignal = AbortSignal.any([lifetime.signal, controller.signal])
      const work = ensureExploreContext(workspace, {
        guidance,
        ...(runtime.config?.cacheDir === undefined ? {} : { cacheDir: runtime.config.cacheDir }),
        signal: requestSignal,
        timeoutMs: SYNC_TIMEOUT_MS,
        log: (message) => {
          serviceCtx.logger?.warn(message)
        },
      }).catch(
        (error: unknown): ExploreContextResult => ({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      const promise = Promise.race([work, timeout]).finally(() => {
        if (timer !== undefined) clearTimeout(timer)
        attempts.delete(key)
      })
      const attempt: PendingAttempt = { promise, controller, waiters: 1 }
      attempts.set(key, attempt)
      return attempt
    }
    const awaitBounded = (
      workspace: string,
      key: string,
      signal: AbortSignal | undefined,
    ): Promise<ExploreContextResult> => {
      if (signal?.aborted === true) return Promise.resolve(cancelled)
      return new Promise<ExploreContextResult>((resolve) => {
        let settled = false
        let released = false
        let attempt: PendingAttempt | undefined
        const release = (): void => {
          if (released) return
          released = true
          if (attempt === undefined) return
          attempt.waiters -= 1
          if (attempt.waiters === 0) attempt.controller.abort()
        }
        const finish = (result: ExploreContextResult): void => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          release()
          resolve(signal?.aborted === true ? cancelled : result)
        }
        const onAbort = (): void => finish(cancelled)
        signal?.addEventListener('abort', onAbort, { once: true })
        attempt = startAttempt(workspace, key)
        attempt.promise.then(finish, (error: unknown) =>
          finish({
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }),
        )
      })
    }
    const sync = async (agent: Agent, signal: AbortSignal | undefined): Promise<void> => {
      let workspace: string
      try {
        workspace = workingDirectory.get(agent.session)
      } catch (error: unknown) {
        latest = {
          state: 'unavailable',
          message: `The session workspace is unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
          updatedAt: new Date().toISOString(),
        }
        return
      }
      if (lifetime.signal.aborted) return
      const workspaceKey = workspaceKeyOf(workspace)
      let pending = pendingByAgent.get(agent)
      if (pending === undefined) {
        pending = new Set()
        pendingByAgent.set(agent, pending)
      }
      for (const record of pending) {
        if (record.workspace !== workspace) record.cancel()
      }
      const waiter = new AbortController()
      let superseded = false
      const record = {
        workspace,
        cancel: () => {
          superseded = true
          waiter.abort()
        },
      }
      pending.add(record)
      const stepSignal =
        signal === undefined ? waiter.signal : AbortSignal.any([signal, waiter.signal])
      const unchangedBinding = (): boolean => {
        if (superseded || lifetime.signal.aborted) return false
        try {
          return workingDirectory.get(agent.session) === workspace
        } catch {
          return false
        }
      }
      const previous = settled.get(agent)
      const now = Date.now()
      if (
        previous !== undefined &&
        previous.workspace === workspace &&
        now - previous.at < previous.retryAfterMs
      ) {
        pending.delete(record)
        if (pending.size === 0) pendingByAgent.delete(agent)
        return
      }
      try {
        const result = await awaitBounded(workspace, workspaceKey, stepSignal)
        if (!unchangedBinding()) return
        const at = new Date().toISOString()
        const status = statusOf(result, at)
        statuses.set(workspaceKey, status)
        latest = status
        const retryAfterMs =
          result.status === 'updated' || result.status === 'unchanged'
            ? SUCCESS_RECHECK_MS
            : NEGATIVE_RECHECK_MS
        settled.set(agent, { workspace, at: now, retryAfterMs })
        if (result.status === 'error') {
          serviceCtx.logger?.warn(
            `OpenSpec Explore context could not be updated: ${result.message ?? 'unknown error'}`,
          )
        }
      } catch (error: unknown) {
        if (!unchangedBinding()) return
        const at = new Date().toISOString()
        const status: ContextSyncStatus = {
          state: 'error',
          message: error instanceof Error ? error.message : String(error),
          updatedAt: at,
        }
        statuses.set(workspaceKey, status)
        latest = status
        settled.set(agent, { workspace, at: now, retryAfterMs: NEGATIVE_RECHECK_MS })
        serviceCtx.logger?.warn(`OpenSpec Explore context sync failed: ${status.message ?? ''}`)
      } finally {
        pending.delete(record)
        if (pending.size === 0) pendingByAgent.delete(agent)
      }
    }
    serviceCtx.on('agent/pre-step', async ({ agent, signal }, next) => {
      await sync(agent, signal)
      return await next()
    })
    serviceCtx.on('agent/disposed', ({ agent }) => {
      settled.delete(agent)
      const pending = pendingByAgent.get(agent)
      if (pending !== undefined) {
        for (const record of [...pending]) record.cancel()
        pendingByAgent.delete(agent)
      }
    })
  }
  if (ctx.get('workingDirectory') !== undefined) {
    attach(ctx)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['workingDirectory'], (serviceCtx) => {
      attach(serviceCtx)
    })
  } else {
    latest = { state: 'unavailable', message: 'The working-directory service is unavailable.' }
    globalStatus = latest
  }
  return monitor
}
