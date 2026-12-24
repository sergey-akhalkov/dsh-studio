import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import { workspaceFilePresence } from './evidence.js'
import type { IntegrationLaneDelivery } from './integration-readiness.js'
import { laneRootReservations, laneRootStoreRoot, markLaneRootHandoffOwner } from './lane-roots.js'
import { retiredLaneAssignments } from './retired-roots.js'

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
      readonly reservation?: string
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
      if (
        Object.keys(previous).some(
          (key) => key !== 'head' && key !== 'assignment' && key !== 'reservation',
        )
      ) {
        return false
      }
      if (
        previous.head !== undefined &&
        (typeof previous.head !== 'string' || !COMMIT_ID.test(previous.head))
      ) {
        return false
      }
      if (previous.assignment !== undefined && !validOwner(previous.assignment)) return false
      if (previous.reservation !== undefined && !validOwner(previous.reservation)) return false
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

function deliveriesOf(
  entries: readonly LaneHandoffEntry[],
): readonly (IntegrationLaneDelivery & { readonly assignment?: string })[] {
  return entries.map((entry) => ({
    lane: entry.lane,
    ...(entry.head === undefined ? {} : { head: entry.head }),
    ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
  }))
}

/** Read one change's persisted lane handoff; a missing file is an empty handoff. */
export async function readLaneHandoff(workspace: string, change: string): Promise<LaneHandoffRead> {
  const read = await readHandoffEntries(workspace, change)
  if (!read.ok) return read
  return { ok: true, deliveries: deliveriesOf(read.entries) }
}

/**
 * Read the handoff and match each active write reservation for this change to
 * the exact assignment and reservation that owns it. A missing or mismatched
 * handoff entry stays an unfinished dispatched lane.
 */
export async function readLaneHandoffWithReservations(
  workspace: string,
  change: string,
): Promise<LaneHandoffRead> {
  const read = await readHandoffEntries(workspace, change)
  if (!read.ok) return read
  const deliveries = deliveriesOf(read.entries)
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
  const missing = new Set<string>()
  for (const reservation of reservations) {
    if (reservation.change !== change || reservation.superseded === true) continue
    const lane = reservation.lane ?? reservation.laneKey
    if (lane === '') continue
    const covered = read.entries.some(
      (entry) =>
        entry.lane === lane &&
        (entry.reservation === reservation.callId || entry.assignment === reservation.callId),
    )
    if (!covered) missing.add(lane)
  }
  const retired = await retiredLaneAssignments(await laneRootStoreRoot(workspace), change)
  if (!retired.ok) return retired
  for (const lane of retired.lanes) {
    const delivered = read.entries.some((entry) => entry.lane === lane && entry.head !== undefined)
    if (!delivered) missing.add(lane)
  }
  if (missing.size === 0) return { ok: true, deliveries }
  return {
    ok: true,
    deliveries: [...deliveries, ...[...missing].map((lane) => ({ lane }))],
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

type LaneOwnerStatus =
  | { readonly ok: true; readonly stale: boolean }
  | { readonly ok: false; readonly reason: string }

/**
 * Match a delivery or confirmation to its exact saved reservation. A superseded
 * launch, or one whose reservation is missing while peers own the lane, cannot
 * write the handoff. Stores without any peer records keep the direct-write API.
 */
async function laneOwnerStatus(
  workspace: string,
  change: string,
  lane: string,
  reservation: string,
): Promise<LaneOwnerStatus> {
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
  const peers = reservations.filter(
    (entry) => entry.change === change && (entry.lane ?? entry.laneKey) === lane,
  )
  if (peers.length === 0) return { ok: true, stale: false }
  const own = peers.find((entry) => entry.callId === reservation)
  return { ok: true, stale: own === undefined || own.superseded === true }
}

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
                          ...(entry.provisional.previous.reservation === undefined
                            ? {}
                            : { reservation: entry.provisional.previous.reservation }),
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
      // Windows can transiently refuse the replace while another reader or the
      // scanner holds the destination; retry only those sharing failures.
      for (let attempt = 0; ; attempt += 1) {
        try {
          await rename(temporary, file)
          break
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (attempt >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
            throw error
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 15 * (attempt + 1)))
        }
      }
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
  if (reservation !== undefined) {
    const ownerStatus = await laneOwnerStatus(workspace, change, lane, reservation)
    if (!ownerStatus.ok) {
      return {
        ok: false,
        reason: `the lane handoff owner could not be verified: ${ownerStatus.reason}`,
      }
    }
    if (ownerStatus.stale) return { ok: true }
  }
  let boundOwner = false
  const written = await writeHandoff(workspace, change, (lanes) => {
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
      boundOwner = true
      return lanes
    }
    boundOwner = reservation !== undefined
    return existing === undefined
      ? [...lanes, fresh]
      : lanes.map((entry) => (entry.lane === lane ? fresh : entry))
  })
  if (written.ok && boundOwner && reservation !== undefined) {
    try {
      await markLaneRootHandoffOwner(workspace, change, lane, reservation)
    } catch (error) {
      return {
        ok: false,
        reason: `the lane handoff owner could not be recorded: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }
    }
  }
  return written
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
              ...(existing.reservation === undefined ? {} : { reservation: existing.reservation }),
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
      ...(previous.reservation === undefined ? {} : { reservation: previous.reservation }),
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
  reservation?: string,
): Promise<LaneHandoffWrite> {
  if (!LANE_NAME.test(lane) || !COMMIT_ID.test(head)) {
    return { ok: false, reason: 'the lane delivery has an invalid lane name or head' }
  }
  if (reservation !== undefined && !validOwner(reservation)) {
    return { ok: false, reason: 'the lane delivery has an invalid reservation identity' }
  }
  if (reservation !== undefined) {
    const ownerStatus = await laneOwnerStatus(workspace, change, lane, reservation)
    if (!ownerStatus.ok) {
      return {
        ok: false,
        reason: `the lane delivery owner could not be verified: ${ownerStatus.reason}`,
      }
    }
    if (ownerStatus.stale) return { ok: true }
  }
  return await writeHandoff(workspace, change, (lanes) => {
    const existing = lanes.find((entry) => entry.lane === lane)
    if (existing === undefined) {
      return [
        ...lanes,
        {
          lane,
          head,
          ...(assignment === undefined ? {} : { assignment }),
          ...(reservation === undefined ? {} : { reservation }),
        },
      ]
    }
    return lanes.map((entry) => {
      if (entry.lane !== lane) return entry
      if (entry.provisional !== undefined) return entry
      if (entry.assignment !== undefined && entry.assignment !== assignment) return entry
      if (
        reservation !== undefined &&
        entry.reservation !== undefined &&
        entry.reservation !== reservation
      ) {
        return entry
      }
      const ownerReservation = reservation ?? entry.reservation
      return {
        lane: entry.lane,
        head,
        ...(entry.assignment === undefined ? {} : { assignment: entry.assignment }),
        ...(ownerReservation === undefined ? {} : { reservation: ownerReservation }),
      }
    })
  })
}
