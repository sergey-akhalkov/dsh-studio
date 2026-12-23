import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import { workspaceFilePresence } from './evidence.js'
import type { IntegrationLaneDelivery } from './integration-readiness.js'
import { laneRootReservations } from './lane-roots.js'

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
  /** The launch reservation that confirmed this assignment; a stale confirmation cannot replace it. */
  readonly reservation?: string
  /** Present while a launch is provisional; remembers the entry it displaced. */
  readonly provisional?: {
    readonly previous?: {
      readonly head?: string
      readonly assignment?: string
    }
  }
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
  if (value.assignment !== undefined && !validOwner(value.assignment)) return false
  if (value.reservation !== undefined && !validOwner(value.reservation)) return false
  if (value.provisional !== undefined) {
    // A provisional launch is unconfirmed: it owns a reservation id and can
    // never carry a delivered head beside that marker.
    if (value.assignment === undefined || value.head !== undefined) return false
    if (!isRecord(value.provisional)) return false
    if (Object.keys(value.provisional).some((key) => key !== 'previous')) return false
    const previous = value.provisional.previous
    if (previous !== undefined) {
      if (!isRecord(previous)) return false
      if (Object.keys(previous).some((key) => key !== 'head' && key !== 'assignment')) return false
      if (
        previous.head !== undefined &&
        (typeof previous.head !== 'string' || !COMMIT_ID.test(previous.head))
      ) {
        return false
      }
      if (previous.assignment !== undefined && !validOwner(previous.assignment)) return false
    }
  }
  return true
}

function validOwner(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && LANE_NAME.test(value)
}

type LaneHandoffEntriesRead =
  | { readonly ok: true; readonly entries: readonly LaneHandoffEntry[] }
  | { readonly ok: false; readonly reason: string }

/** Read the persisted entries, including the provisional rollback metadata. */
async function readHandoffEntries(
  workspace: string,
  change: string,
): Promise<LaneHandoffEntriesRead> {
  if (!CHANGE_NAME.test(change)) {
    return { ok: false, reason: `"${change.slice(0, 60)}" is not a valid change name` }
  }
  const path = laneHandoffPath(change)
  const presence = await workspaceFilePresence(workspace, path)
  if (presence === 'absent') return { ok: true, entries: [] }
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
  return { ok: true, entries: raw.lanes }
}

/** Read one change's persisted lane handoff; a missing file is an empty handoff. */
export async function readLaneHandoff(workspace: string, change: string): Promise<LaneHandoffRead> {
  const read = await readHandoffEntries(workspace, change)
  if (!read.ok) return read
  return {
    ok: true,
    deliveries: read.entries.map((entry) => ({
      lane: entry.lane,
      ...(entry.head === undefined ? {} : { head: entry.head }),
      ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
    })),
  }
}

/**
 * Read the handoff and keep every active write reservation for this change
 * visible as an unfinished dispatched lane. A missing handoff file cannot hide
 * a retained worker reservation.
 */
export async function readLaneHandoffWithReservations(
  workspace: string,
  change: string,
): Promise<LaneHandoffRead> {
  const handoff = await readLaneHandoff(workspace, change)
  if (!handoff.ok) return handoff
  let reservations: Awaited<ReturnType<typeof laneRootReservations>>
  try {
    reservations = await laneRootReservations(workspace)
  } catch (error) {
    return {
      ok: false,
      reason: `the lane root reservation store could not be read: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }
  }
  const known = new Set(handoff.deliveries.map((entry) => entry.lane))
  const missing = new Set<string>()
  for (const reservation of reservations) {
    if (reservation.change !== change) continue
    const lane = reservation.lane ?? reservation.laneKey
    if (lane === '' || known.has(lane)) continue
    missing.add(lane)
  }
  if (missing.size === 0) return handoff
  return {
    ok: true,
    deliveries: [...handoff.deliveries, ...[...missing].map((lane) => ({ lane }))],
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
    const read = await readHandoffEntries(workspace, change)
    const current = read.ok
      ? read.entries.map((entry) => ({
          lane: entry.lane,
          ...(entry.head === undefined ? {} : { head: entry.head }),
          ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
          ...(entry.reservation === undefined ? {} : { reservation: entry.reservation }),
          ...(entry.provisional === undefined
            ? {}
            : {
                provisional: {
                  ...(entry.provisional.previous === undefined
                    ? {}
                    : {
                        previous: {
                          ...(entry.provisional.previous.head === undefined
                            ? {}
                            : { head: entry.provisional.previous.head }),
                          ...(entry.provisional.previous.assignment === undefined
                            ? {}
                            : { assignment: entry.provisional.previous.assignment }),
                        },
                      }),
                },
              }),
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
    if (next === current) return { ok: true }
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
  reservation?: string,
): Promise<LaneHandoffWrite> {
  if (!LANE_NAME.test(lane))
    return { ok: false, reason: `"${lane.slice(0, 60)}" is not a valid lane name` }
  if (reservation !== undefined && !validOwner(reservation)) {
    return {
      ok: false,
      reason: 'the lane reservation identity is not valid for the lane handoff store',
    }
  }
  const owner =
    assignment !== undefined && assignment.length <= 200 && LANE_NAME.test(assignment)
      ? assignment
      : undefined
  const fresh: LaneHandoffEntry = {
    lane,
    ...(owner === undefined ? {} : { assignment: owner }),
    ...(reservation === undefined ? {} : { reservation }),
  }
  return await writeHandoff(workspace, change, (lanes) => {
    const existing = lanes.find((entry) => entry.lane === lane)
    if (
      reservation !== undefined &&
      existing?.provisional !== undefined &&
      existing.assignment !== reservation
    ) {
      // A newer launch owns the provisional entry; this confirmation is stale.
      return lanes
    }
    if (
      reservation !== undefined &&
      existing !== undefined &&
      existing.provisional === undefined &&
      existing.reservation !== undefined &&
      existing.reservation !== reservation
    ) {
      // A newer launch already confirmed this lane; a delayed confirmation is stale.
      return lanes
    }
    if (
      reservation !== undefined &&
      existing !== undefined &&
      existing.provisional === undefined &&
      existing.reservation === reservation &&
      existing.assignment === owner
    ) {
      // Repeated confirmation of the same launch keeps a head it already delivered.
      return lanes
    }
    return existing === undefined
      ? [...lanes, fresh]
      : lanes.map((entry) => (entry.lane === lane ? fresh : entry))
  })
}

/**
 * Persist a provisional assignment for one reserved launch. The assignment is
 * the reservation's call id and the entry remembers the delivered state it
 * displaced so a confirmed launch failure can restore that state.
 */
export async function recordProvisionalLaneDispatch(
  workspace: string,
  change: string,
  lane: string,
  reservation: string,
): Promise<LaneHandoffWrite> {
  if (!LANE_NAME.test(lane)) {
    return { ok: false, reason: `"${lane.slice(0, 60)}" is not a valid lane name` }
  }
  if (!validOwner(reservation)) {
    return {
      ok: false,
      reason: 'the lane reservation identity is not valid for the lane handoff store',
    }
  }
  return await writeHandoff(workspace, change, (lanes) => {
    const existing = lanes.find((entry) => entry.lane === lane)
    if (existing?.provisional !== undefined && existing.assignment === reservation) {
      return lanes
    }
    const previous =
      existing?.provisional !== undefined
        ? existing.provisional.previous
        : existing !== undefined
          ? {
              ...(existing.head === undefined ? {} : { head: existing.head }),
              ...(existing.assignment === undefined ? {} : { assignment: existing.assignment }),
            }
          : undefined
    const fresh: LaneHandoffEntry = {
      lane,
      assignment: reservation,
      provisional: previous === undefined ? {} : { previous },
    }
    return existing === undefined
      ? [...lanes, fresh]
      : lanes.map((entry) => (entry.lane === lane ? fresh : entry))
  })
}

/**
 * Roll back only the provisional assignment owned by this reservation. A
 * confirmed or newer assignment is untouched; the displaced delivered entry is
 * restored, or the entry is removed when none existed.
 */
export async function rollbackProvisionalLaneDispatch(
  workspace: string,
  change: string,
  lane: string,
  reservation: string,
): Promise<LaneHandoffWrite> {
  if (!LANE_NAME.test(lane)) {
    return { ok: false, reason: `"${lane.slice(0, 60)}" is not a valid lane name` }
  }
  return await writeHandoff(workspace, change, (lanes) => {
    const existing = lanes.find((entry) => entry.lane === lane)
    if (
      existing === undefined ||
      existing.provisional === undefined ||
      existing.assignment !== reservation
    ) {
      return lanes
    }
    const previous = existing.provisional.previous
    if (previous === undefined) {
      return lanes.filter((entry) => entry.lane !== lane)
    }
    const restored: LaneHandoffEntry = {
      lane,
      ...(previous.head === undefined ? {} : { head: previous.head }),
      ...(previous.assignment === undefined ? {} : { assignment: previous.assignment }),
    }
    return lanes.map((entry) => (entry.lane === lane ? restored : entry))
  })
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
      if (entry.provisional !== undefined) return entry
      if (entry.assignment !== undefined && entry.assignment !== assignment) return entry
      return {
        lane: entry.lane,
        head,
        ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
        ...(entry.reservation === undefined ? {} : { reservation: entry.reservation }),
      }
    })
  })
}
