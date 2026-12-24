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
  | { readonly status: 'record'; readonly session: string; readonly root: string }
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
    const record = parsed as { child?: unknown; root?: unknown; session?: unknown }
    if (record.child !== child) continue
    if (typeof record.root !== 'string' || record.root === '') return { status: 'unreadable' }
    if (typeof record.session !== 'string' || record.session === '') {
      return { status: 'unreadable' }
    }
    if (owner !== undefined && (owner !== record.session || root !== record.root)) {
      return { status: 'ambiguous' }
    }
    owner = record.session
    root = record.root
  }
  return owner === undefined || root === undefined
    ? { status: 'missing' }
    : { status: 'record', session: owner, root }
}
export type RetiredRootLookup =
  | { readonly status: 'root'; readonly root: string }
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
    } = parsed as {
      root?: unknown
      child?: unknown
      session?: unknown
    }
    if (stored !== child || owner !== session || typeof root !== 'string' || root === '') {
      return { status: 'unreadable' }
    }
    return { status: 'root', root }
  } catch {
    return { status: 'unreadable' }
  }
}

/** Record that a child settled in a checkout; false means the record is missing. */
export async function rememberRetiredRoot(
  workspace: string,
  child: string,
  root: string,
  session: string,
  link: { readonly change?: string; readonly lane?: string } = {},
): Promise<boolean> {
  let change = link.change
  let lane = link.lane
  if (change === undefined || lane === undefined) {
    try {
      const existing = JSON.parse(await readFile(entryPath(workspace, child, session), 'utf8')) as {
        readonly change?: unknown
        readonly lane?: unknown
      }
      if (change === undefined && typeof existing.change === 'string') change = existing.change
      if (lane === undefined && typeof existing.lane === 'string') lane = existing.lane
    } catch {
      // A missing or unreadable record contributes no link.
    }
  }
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
          ...(change === undefined ? {} : { change }),
          ...(lane === undefined ? {} : { lane }),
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
