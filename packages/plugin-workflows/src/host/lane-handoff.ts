import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import { workspaceFilePresence } from './evidence.js'
import type { IntegrationLaneDelivery } from './integration-readiness.js'

/**
 * The durable lane handoff beside the review store. A dispatched worker lane is
 * recorded when its worker starts; its delivered head is recorded from the
 * lane's own worktree when the worker ends. Readiness checks these persisted
 * identities instead of scanning arbitrary branches or inferring a merge from
 * a missing worktree.
 */

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u
const LANE_NAME = /^[A-Za-z0-9][A-Za-z0-9#._:-]*$/u

interface LaneHandoffEntry {
  readonly lane: string
  readonly head?: string
  /** The worker assignment that owns this dispatch; an older worker cannot deliver. */
  readonly assignment?: string
}

interface LaneHandoff {
  readonly version: 1
  readonly change: string
  readonly lanes: readonly LaneHandoffEntry[]
}

export type LaneHandoffRead =
  | {
      readonly ok: true
      readonly deliveries: readonly (IntegrationLaneDelivery & { readonly assignment?: string })[]
    }
  | { readonly ok: false; readonly reason: string }

export function laneHandoffPath(change: string): string {
  return `.dsh/workflows/lane-handoff/${change}.json`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validEntry(value: unknown): value is LaneHandoffEntry {
  if (!isRecord(value)) return false
  if (typeof value.lane !== 'string' || !LANE_NAME.test(value.lane)) return false
  if (value.head !== undefined && (typeof value.head !== 'string' || !COMMIT_ID.test(value.head))) {
    return false
  }
  if (
    value.assignment !== undefined &&
    (typeof value.assignment !== 'string' ||
      value.assignment.length > 200 ||
      !LANE_NAME.test(value.assignment))
  ) {
    return false
  }
  return true
}

/** Read one change's persisted lane handoff; a missing file is an empty handoff. */
export async function readLaneHandoff(workspace: string, change: string): Promise<LaneHandoffRead> {
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const path = laneHandoffPath(change)
  const presence = await workspaceFilePresence(workspace, path)
  if (presence === 'absent') return { ok: true, deliveries: [] }
  if (presence !== 'present') {
    return { ok: false, reason: `the lane handoff "${path}" is unreadable` }
  }
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(workspace, ...path.split('/')), 'utf8'))
  } catch {
    return { ok: false, reason: `the lane handoff "${path}" is not valid JSON` }
  }
  if (
    !isRecord(raw) ||
    raw.version !== 1 ||
    raw.change !== change ||
    !Array.isArray(raw.lanes) ||
    !raw.lanes.every(validEntry)
  ) {
    return {
      ok: false,
      reason: `the lane handoff "${path}" is malformed or belongs to another change`,
    }
  }
  return {
    ok: true,
    deliveries: raw.lanes.map((entry) => ({
      lane: entry.lane,
      ...(entry.head === undefined ? {} : { head: entry.head }),
      ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
    })),
  }
}

const queues = new Map<string, Promise<unknown>>()

function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.then(run, run)
  queues.set(
    key,
    next.catch(() => undefined),
  )
  return next
}

export type LaneHandoffWrite =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

async function writeHandoff(
  workspace: string,
  change: string,
  update: (lanes: readonly LaneHandoffEntry[]) => readonly LaneHandoffEntry[],
): Promise<LaneHandoffWrite> {
  if (!CHANGE_NAME.test(change))
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  const key = `${workspace}\u0000${change}`
  return await serialized(key, async (): Promise<LaneHandoffWrite> => {
    const read = await readLaneHandoff(workspace, change)
    const current = read.ok
      ? read.deliveries.map((entry) => ({
          lane: entry.lane,
          ...(entry.head === undefined ? {} : { head: entry.head }),
          ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
        }))
      : []
    // An unreadable handoff is never silently replaced by a clean dispatch.
    if (
      !read.ok &&
      (await workspaceFilePresence(workspace, laneHandoffPath(change))) !== 'absent'
    ) {
      return { ok: false, reason: read.reason }
    }
    const next = update(current)
    const file = join(workspace, ...laneHandoffPath(change).split('/'))
    const temporary = `${file}.${String(process.pid)}-${String(Date.now())}.tmp`
    try {
      await mkdir(dirname(file), { recursive: true })
      const value: LaneHandoff = { version: 1, change, lanes: next }
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      await rename(temporary, file)
      return { ok: true }
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      return {
        ok: false,
        reason: `the lane handoff could not be written: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }
    }
  })
}

/** Record one dispatched worker lane; it has no delivered head yet. */
export async function recordLaneDispatch(
  workspace: string,
  change: string,
  lane: string,
  assignment?: string,
): Promise<LaneHandoffWrite> {
  if (!LANE_NAME.test(lane))
    return { ok: false, reason: `"${lane.slice(0, 60)}" is not a valid lane name` }
  const owner =
    assignment !== undefined && assignment.length <= 200 && LANE_NAME.test(assignment)
      ? assignment
      : undefined
  const fresh: LaneHandoffEntry = { lane, ...(owner === undefined ? {} : { assignment: owner }) }
  return await writeHandoff(workspace, change, (lanes) =>
    lanes.some((entry) => entry.lane === lane)
      ? lanes.map((entry) => (entry.lane === lane ? fresh : entry))
      : [...lanes, fresh],
  )
}

/** Record the delivered head of one dispatched lane. */
export async function recordLaneDelivery(
  workspace: string,
  change: string,
  lane: string,
  head: string,
  assignment?: string,
): Promise<LaneHandoffWrite> {
  if (!LANE_NAME.test(lane) || !COMMIT_ID.test(head)) {
    return { ok: false, reason: 'the lane delivery has an invalid lane name or head' }
  }
  return await writeHandoff(workspace, change, (lanes) => {
    const found = lanes.some((entry) => entry.lane === lane)
    if (!found) {
      return [...lanes, { lane, head, ...(assignment === undefined ? {} : { assignment }) }]
    }
    return lanes.map((entry) => {
      if (entry.lane !== lane) return entry
      if (entry.assignment !== undefined && entry.assignment !== assignment) return entry
      return {
        lane: entry.lane,
        head,
        ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
      }
    })
  })
}
