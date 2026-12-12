import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'

/**
 * Durable session involvement: the changes a session edited or created, kept
 * outside the run store so a restarted host can still evaluate an involvement
 * condition for the same session. A session may touch more than one change
 * before a turn closes, so the record is a set.
 */

export const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/u

export function involvementPath(workspace: string, session: string): string {
  return join(workspace, '.dsh', 'workflows', 'involvement', `${session}.json`)
}

export async function readInvolvement(
  workspace: string,
  session: string,
): Promise<readonly string[]> {
  return (await readInvolvementResult(workspace, session)) ?? []
}

/**
 * The session's involved changes; undefined when the record exists but could not
 * be read, so a caller can retry instead of treating it as an empty record.
 */
export async function readInvolvementResult(
  workspace: string,
  session: string,
): Promise<readonly string[] | undefined> {
  if (!SESSION_ID.test(session)) return []
  try {
    const value = JSON.parse(await readFile(involvementPath(workspace, session), 'utf8')) as {
      changes?: unknown
    }
    if (!Array.isArray(value.changes)) return []
    return [
      ...new Set(
        value.changes.filter(
          (entry): entry is string => typeof entry === 'string' && CHANGE_NAME.test(entry),
        ),
      ),
    ]
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : undefined
  }
}

/**
 * One atomic write per record path, in call order: two concurrent starts of one
 * session would otherwise race the same destination rename on Windows.
 */
const pendingWrites = new Map<string, Promise<void>>()

export async function writeInvolvement(
  workspace: string,
  session: string,
  changes: readonly string[],
): Promise<void> {
  if (!SESSION_ID.test(session)) return
  const valid = [...new Set(changes.filter((entry) => CHANGE_NAME.test(entry)))]
  if (valid.length === 0) return
  const path = involvementPath(workspace, session)
  const previous = pendingWrites.get(path) ?? Promise.resolve()
  const write = previous
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dirname(path), { recursive: true })
      // A unique name per write: a shared temp name let the first rename consume
      // it and the second fail with ENOENT.
      const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`
      try {
        await writeFile(
          temporary,
          `${JSON.stringify({ changes: valid, at: Date.now() }, null, 2)}\n`,
          'utf8',
        )
        await rename(temporary, path)
      } finally {
        await unlink(temporary).catch(() => undefined)
      }
    })
  pendingWrites.set(path, write)
  try {
    await write
  } finally {
    if (pendingWrites.get(path) === write) pendingWrites.delete(path)
  }
}

/** A session's known involved changes plus whether every source could be read. */
export interface InvolvementSnapshot {
  /** Every active change known from the in-memory set, the record, or a write. */
  readonly changes: Set<string>
  /**
   * Whether the persisted record and the active-change set were both readable.
   * The goal guard refuses an incomplete snapshot; the turn-close gates keep the
   * known changes so a failed read cannot skip them.
   */
  readonly complete: boolean
}

/** Merge the involvement sources, distinguishing a failed read from an empty set. */
export function involvementSnapshot(
  tracked: readonly string[],
  stored: readonly string[] | undefined,
  active: ReadonlySet<string> | undefined,
): InvolvementSnapshot {
  const changes = new Set(tracked)
  if (stored !== undefined) for (const change of stored) changes.add(change)
  if (active !== undefined) {
    for (const change of [...changes]) if (!active.has(change)) changes.delete(change)
  }
  return { changes, complete: stored !== undefined && active !== undefined }
}
