import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The verified checkout root each settled worker held. One file per child, so two
 * simultaneous exits never overwrite each other, and the record survives a
 * plugin reload.
 */
const DIR = join('.dsh', 'workflows', 'retired-lane-roots')

function entryPath(workspace: string, child: string, session: string): string {
  // The store is shared by every session that uses the repository, so the key pairs
  // the session with the child handle: two sessions may carry one handle (tests do).
  const digest = createHash('sha256').update(`${session}\u0000${child}`).digest('hex').slice(0, 32)
  return join(workspace, DIR, `${digest}.json`)
}

/** What the durable store knows about one settled child. */
/** The pre-session key: one record per child handle, without an owner. */
function legacyEntryPath(workspace: string, child: string): string {
  const digest = createHash('sha256').update(child).digest('hex').slice(0, 32)
  return join(workspace, DIR, `${digest}.json`)
}

/** A settled record located by child handle across every session in the store. */
export type RetiredRootOwner =
  | {
      readonly status: 'record'
      readonly session: string
      readonly root: string
      readonly change?: string
      readonly lane?: string
    }
  | { readonly status: 'missing'; readonly root?: undefined }
  | { readonly status: 'unreadable' }
  | { readonly status: 'ambiguous' }

/** The owner and root a settled child's record names, whatever session asks. */
export async function retiredRootOfChild(
  workspace: string,
  child: string,
): Promise<RetiredRootOwner> {
  let names: string[]
  try {
    names = await readdir(join(workspace, DIR))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { status: 'missing' }
      : { status: 'unreadable' }
  }
  let owner: string | undefined
  let root: string | undefined
  let change: string | undefined
  let lane: string | undefined
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(join(workspace, DIR, name), 'utf8'))
    } catch {
      // A record that cannot be parsed may belong to this child; refuse to guess.
      return { status: 'unreadable' }
    }
    if (typeof parsed !== 'object' || parsed === null) return { status: 'unreadable' }
    const record = parsed as {
      child?: unknown
      root?: unknown
      session?: unknown
      change?: unknown
      lane?: unknown
    }
    if (record.child !== child) continue
    if (typeof record.root !== 'string' || record.root === '') return { status: 'unreadable' }
    if (typeof record.session !== 'string' || record.session === '') {
      return { status: 'unreadable' }
    }
    if (owner !== undefined && (owner !== record.session || root !== record.root)) {
      return { status: 'ambiguous' }
    }
    const recordedChange = typeof record.change === 'string' ? record.change : undefined
    const recordedLane = typeof record.lane === 'string' ? record.lane : undefined
    if (
      (change !== undefined && change !== recordedChange) ||
      (lane !== undefined && lane !== recordedLane)
    ) {
      return { status: 'ambiguous' }
    }
    owner = record.session
    root = record.root
    change = recordedChange
    lane = recordedLane
  }
  return owner === undefined || root === undefined
    ? { status: 'missing' }
    : {
        status: 'record',
        session: owner,
        root,
        ...(change === undefined ? {} : { change }),
        ...(lane === undefined ? {} : { lane }),
      }
}
export type RetiredRootLookup =
  | {
      readonly status: 'root'
      readonly root: string
      readonly change?: string
      readonly lane?: string
    }
  | { readonly status: 'missing' }
  | { readonly status: 'unreadable' }

/** The root a settled child held, from the durable store. */
export async function retiredRootOf(
  workspace: string,
  child: string,
  session: string,
): Promise<RetiredRootLookup> {
  let text: string
  try {
    text = await readFile(entryPath(workspace, child, session), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { status: 'unreadable' }
    // A record from the pre-session format names no owner, so a scoped lookup cannot
    // prove it: treat it as unreadable and let the caller refuse the resume.
    try {
      await readFile(legacyEntryPath(workspace, child), 'utf8')
      return { status: 'unreadable' }
    } catch (legacyError) {
      return (legacyError as NodeJS.ErrnoException).code === 'ENOENT'
        ? { status: 'missing' }
        : { status: 'unreadable' }
    }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return { status: 'unreadable' }
    const {
      root,
      child: stored,
      session: owner,
      change,
      lane,
    } = parsed as {
      root?: unknown
      child?: unknown
      session?: unknown
      change?: unknown
      lane?: unknown
    }
    if (stored !== child || owner !== session || typeof root !== 'string' || root === '') {
      return { status: 'unreadable' }
    }
    return {
      status: 'root',
      root,
      ...(typeof change === 'string' ? { change } : {}),
      ...(typeof lane === 'string' ? { lane } : {}),
    }
  } catch {
    return { status: 'unreadable' }
  }
}

/**
 * Lanes whose settled workers were recorded for a change. A lost handoff file
 * still cannot hide these completed assignments from readiness.
 */
export async function retiredLaneAssignments(
  workspace: string,
  change: string,
): Promise<
  | { readonly ok: true; readonly lanes: readonly string[] }
  | { readonly ok: false; readonly reason: string }
> {
  let names: string[]
  try {
    names = await readdir(join(workspace, DIR))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { ok: true, lanes: [] }
      : { ok: false, reason: `the retired lane roots could not be read: ${String(error)}` }
  }
  const lanes = new Set<string>()
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(join(workspace, DIR, name), 'utf8'))
    } catch {
      return { ok: false, reason: `the retired lane root "${name}" is unreadable` }
    }
    if (typeof parsed !== 'object' || parsed === null) {
      return { ok: false, reason: `the retired lane root "${name}" is malformed` }
    }
    const record = parsed as { readonly change?: unknown; readonly lane?: unknown }
    if (record.change !== change) continue
    if (typeof record.lane !== 'string' || record.lane === '') {
      return { ok: false, reason: `the retired lane root "${name}" has no lane identity` }
    }
    lanes.add(record.lane)
  }
  return { ok: true, lanes: [...lanes] }
}

/** Record that a child settled in a checkout; false means the record is missing. */
export async function rememberRetiredRoot(
  workspace: string,
  child: string,
  root: string,
  session: string,
  link: { readonly change?: string; readonly lane?: string } = {},
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const path = entryPath(workspace, child, session)
      await mkdir(join(workspace, DIR), { recursive: true })
      await writeFile(
        path,
        `${JSON.stringify({
          child,
          root,
          session,
          ...(link.change === undefined ? {} : { change: link.change }),
          ...(link.lane === undefined ? {} : { lane: link.lane }),
        })}\n`,
        'utf8',
      )
      return true
    } catch {
      // Retry a transient write failure; the reservation stays until it lands.
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  return false
}
/** A resumed child holds its root again: its settled entry is stale. */
export async function forgetRetiredRoot(
  workspace: string,
  child: string,
  session: string,
): Promise<void> {
  await rm(entryPath(workspace, child, session), { force: true }).catch(() => undefined)
}
