/**
 * Pure key/fingerprint helpers used by the tool handlers. No filesystem, Git,
 * admission, storage, verification or review-preparation imports: every input
 * is already in memory on the handler path.
 */
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

export interface LaneGuardTargetIdentity {
  readonly laneKey: string
  readonly fingerprint: string
  readonly mode: string
  readonly change: string
  readonly planTag?: string
  readonly root?: string
  readonly store?: string
}

/** Case-folded, slash-normalized canonical form of a lane root path. */
export function canonicalLaneRoot(value: string): string {
  const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

/** Exact retry identity of one tagged worker-start guard decision. */
export function workerLaneGuardIdentityKey(
  effectiveCwd: string,
  cwd: string,
  target: LaneGuardTargetIdentity,
): string {
  return [
    effectiveCwd,
    cwd,
    target.laneKey,
    target.fingerprint,
    target.mode,
    target.change,
    target.planTag ?? '',
    target.root ?? '',
    target.store ?? '',
  ].join('\u0000')
}

/** Stable operation key under which a pre-execute decision is prepared. */
export function preExecuteOperationKeyOf(
  workspaceKey: string,
  sessionId: string,
  execName: string,
  exec: { readonly callId?: unknown; readonly arguments?: unknown },
  command: string | undefined,
  shellWorkdir: string | undefined,
): string {
  const operation =
    command !== undefined
      ? `${shellWorkdir ?? ''}\u0000${command}`
      : (() => {
          try {
            return JSON.stringify(exec.arguments ?? null)
          } catch {
            return String(exec.callId ?? execName)
          }
        })()
  return `${workspaceKey}\u0000${sessionId}\u0000${execName}\u0000${operation}`
}

/** Fingerprint of one protected tool call's exact operation inputs. */
export function protectedExecFingerprintOf(
  workspaceKey: string,
  exec: { readonly name: string; readonly arguments?: unknown; readonly callId?: unknown },
  command: string | undefined,
): string {
  let args = ''
  try {
    args = JSON.stringify(exec.arguments ?? null) ?? ''
  } catch {
    args = String(exec.callId ?? exec.name)
  }
  return createHash('sha256')
    .update(`${workspaceKey}\u0000${exec.name}\u0000${command ?? ''}\u0000${args}`)
    .digest('hex')
}
