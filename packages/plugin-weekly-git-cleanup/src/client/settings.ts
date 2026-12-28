/** Pure draft and mutation builder for the Git cleanup settings page. */

export const DEFAULT_FORCE_WORKTREE_DAYS = 28
export const MIN_FORCE_WORKTREE_DAYS = 1
export const MAX_FORCE_WORKTREE_DAYS = 365

export interface WorktreeSettingsDraft {
  readonly forceWorktreeDays: string
}

export type WorktreeSettingsOp = {
  readonly op: 'set'
  readonly path: readonly string[]
  readonly value: number
}

export type WorktreeSettingsBuild =
  | { readonly ok: true; readonly ops: readonly WorktreeSettingsOp[] }
  | { readonly ok: false }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function draftFromValues(value: unknown): WorktreeSettingsDraft {
  const record = isRecord(value) ? value : {}
  const days = record.forceWorktreeDays
  return {
    forceWorktreeDays:
      typeof days === 'number' && Number.isInteger(days)
        ? String(days)
        : String(DEFAULT_FORCE_WORKTREE_DAYS),
  }
}

export function parseForceWorktreeDays(draft: WorktreeSettingsDraft): number | undefined {
  const text = draft.forceWorktreeDays.trim()
  if (!/^\d+$/.test(text)) return undefined
  const value = Number(text)
  return Number.isSafeInteger(value) &&
    value >= MIN_FORCE_WORKTREE_DAYS &&
    value <= MAX_FORCE_WORKTREE_DAYS
    ? value
    : undefined
}

export function buildWorktreeSettingsOps(draft: WorktreeSettingsDraft): WorktreeSettingsBuild {
  const value = parseForceWorktreeDays(draft)
  if (value === undefined) return { ok: false }
  return { ok: true, ops: [{ op: 'set', path: ['forceWorktreeDays'], value }] }
}

export function sameWorktreeSettingsDraft(
  left: WorktreeSettingsDraft,
  right: WorktreeSettingsDraft,
): boolean {
  return left.forceWorktreeDays === right.forceWorktreeDays
}
