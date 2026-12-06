import type { RowAggregate } from './aggregate.js'
import { testableRow } from './builtins.js'
import { type ClassifiedFailure, failureGroupKey } from './groups.js'
import type { TraceRecord } from './records.js'
import type { PluginListStatus, PluginRow, PluginStatus } from './report.js'
import type { Row } from './rows.js'
import {
  GUIDANCE_NOTE,
  guidanceReadiness,
  type ReadinessSources,
  rowState,
  SILENT_NOTE,
} from './status.js'

/** The note an installed plugin without a configured row carries. */
export const NOT_INSTRUMENTED_NOTE =
  'No configured signal row maps this plugin, so its work cannot be observed here.'

/** The package prefix every shipped plugin bundle uses. */
const PACKAGE_PREFIX = '@dsh-studio/plugin-'

/** One installed plugin bundle the Host could enumerate. */
export interface InstalledPlugin {
  readonly packageName: string
  readonly id: string
  readonly label: string
}

/** The installed list, or the honest fact that the Host could not read it. */
export type InstalledPluginRead =
  | { readonly status: 'available'; readonly plugins: readonly InstalledPlugin[] }
  | { readonly status: 'unavailable' }

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** Whether an `id` field can be a package name; a profile row id is not one. */
function looksLikePackageName(value: string): boolean {
  if (value.startsWith('@')) return /^@[^/]+\/[^/]+$/u.test(value)
  return value.includes('/') || value.includes('.')
}

/** The package names one live profile entry may expose, read defensively. */
function entryNames(entry: unknown): string[] {
  const record = asRecord(entry)
  if (record === undefined) return []
  const options = asRecord(record.options)
  const inner = asRecord(record.entry)
  const innerOptions = asRecord(inner?.options)
  const ids: unknown[] = [options?.id, innerOptions?.id]
  const candidates: unknown[] = [
    record.name,
    record.packageName,
    record.package,
    options?.name,
    options?.packageName,
    inner?.name,
    inner?.packageName,
    innerOptions?.name,
    innerOptions?.packageName,
    // A row id such as `dsh-studio-workflows` names no package; only a
    // package-shaped id (`@scope/name`, `name.ext`) is read as one.
    ...ids.filter(
      (value): value is string => typeof value === 'string' && looksLikePackageName(value),
    ),
  ]
  return candidates.filter((value): value is string => typeof value === 'string')
}

/** A human label for an installed bundle the entry does not name itself. */
function pluginLabel(entry: unknown, id: string): string {
  const record = asRecord(entry)
  const options = asRecord(record?.options)
  const inner = asRecord(record?.entry)
  const innerOptions = asRecord(inner?.options)
  for (const candidate of [options?.label, record?.label, innerOptions?.label, inner?.label]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate
  }
  return id
    .split('-')
    .map((word) => (word === '' ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
}

function parseInstalled(entries: readonly unknown[]): {
  plugins: InstalledPlugin[]
  recognized: number
  unknown: number
} {
  const found = new Map<string, InstalledPlugin>()
  let recognized = 0
  let unknown = 0
  for (const entry of entries) {
    const names = entryNames(entry)
    // A recognized entry is one whose shape names a package, whether or not it
    // is a shipped plugin; an entry that names nothing is an unknown shape.
    if (names.length > 0) recognized += 1
    else unknown += 1
    for (const name of names) {
      if (!name.startsWith(PACKAGE_PREFIX)) continue
      const id = name.slice(PACKAGE_PREFIX.length)
      if (id === '' || id.includes('/') || id.includes('@') || id.includes('\\')) continue
      if (found.has(name)) continue
      found.set(name, { packageName: name, id, label: pluginLabel(entry, id) })
    }
  }
  return {
    plugins: [...found.values()].sort((left, right) => left.id.localeCompare(right.id)),
    recognized,
    unknown,
  }
}

/**
 * Read the installed plugin set through whatever shape the optional service
 * offers. A missing, throwing, or partly unreadable service is unavailable,
 * never an empty set: one entry whose package cannot be determined would mark
 * a possibly installed plugin as absent. Entries whose shape is recognized but
 * which name a foreign package are non-matching, so an intentionally empty
 * shipped list stays available.
 */
export function installedPlugins(service: unknown): InstalledPluginRead {
  const record = asRecord(service)
  if (record === undefined) return { status: 'unavailable' }
  for (const method of ['entries', 'list', 'configuration'] as const) {
    const call = record[method]
    if (typeof call !== 'function') continue
    try {
      const returned: unknown = call.call(service)
      if (!Array.isArray(returned)) continue
      const parsed = parseInstalled(returned)
      if (returned.length > 0 && (parsed.recognized === 0 || parsed.unknown > 0)) {
        return { status: 'unavailable' }
      }
      return { status: 'available', plugins: parsed.plugins }
    } catch {
      return { status: 'unavailable' }
    }
  }
  return { status: 'unavailable' }
}

/** The handles a signal row observes: tools, commands, event types, sources. */
export function observedHandles(row: Row): string[] {
  const handles: string[] = []
  for (const predicate of row.match ?? []) {
    for (const value of [
      predicate.tool,
      predicate.command,
      predicate.eventType,
      predicate.sourceKind,
    ]) {
      if (value !== undefined && !handles.includes(value)) handles.push(value)
    }
  }
  return handles
}

/** The plugin status word for a signal row: unrecovered errors make it an error. */
function signalStatus(
  row: Row,
  aggregate: RowAggregate | undefined,
  options: {
    readonly registry: ReadonlySet<string>
    readonly unrecoveredErrors: number
    readonly traces: number
  },
): PluginStatus {
  const state = rowState(row, aggregate, options.registry)
  if (state?.status === 'not loaded') return 'not loaded'
  if (options.unrecoveredErrors > 0) return 'error'
  return options.traces > 0 ? 'active' : 'silent'
}

function signalNote(status: PluginStatus, unrecoveredErrors: number, traces: number): string {
  if (status === 'error') {
    return `${String(unrecoveredErrors)} unrecovered error${unrecoveredErrors === 1 ? '' : 's'} in this period.`
  }
  if (status === 'active')
    return `${String(traces)} trace${traces === 1 ? '' : 's'} in this period.`
  return status === 'silent' ? SILENT_NOTE : ''
}

function totalTraces(aggregate: RowAggregate | undefined): number {
  return aggregate === undefined ? 0 : aggregate.counts.reduce((sum, count) => sum + count, 0)
}

/** One call's identity across a session, so a result joins its own call. */
function callKey(record: TraceRecord): string | undefined {
  if (record.callId === undefined) return undefined
  return `${record.sessionId}\u0000${record.callId}`
}

/**
 * Join the configured rows to the installed plugin set and to the classified
 * failures. Each failure belongs to at most one row, so overlapping rows never
 * double-count; a configured row without an entry stays, and an entry without a
 * row is `not instrumented`.
 */
export function buildPluginRows(options: {
  readonly configured: readonly Row[]
  readonly installed: InstalledPluginRead
  readonly records: readonly TraceRecord[]
  readonly inWindow: (record: TraceRecord) => boolean
  readonly aggregates: ReadonlyMap<string, RowAggregate>
  readonly registry: ReadonlySet<string>
  readonly readiness: ReadinessSources
  readonly failures: readonly ClassifiedFailure[]
}): PluginRow[] {
  const installedIds =
    options.installed.status === 'available'
      ? new Set(options.installed.plugins.map((plugin) => plugin.id))
      : undefined
  const installedOf = (id: string): boolean | undefined =>
    installedIds === undefined ? undefined : installedIds.has(id)
  const configuredIds = new Set(options.configured.map((row) => row.id))
  const failuresByOwner = new Map<string, ClassifiedFailure[]>()
  for (const failure of options.failures) {
    if (failure.ownerId === undefined) continue
    const list = failuresByOwner.get(failure.ownerId) ?? []
    list.push(failure)
    failuresByOwner.set(failure.ownerId, list)
  }
  const rows: PluginRow[] = options.configured.map((row) => {
    const installed = installedOf(row.id)
    if (row.kind === 'guidance') {
      const readiness = guidanceReadiness(row, options.readiness)
      return {
        id: row.id,
        label: row.label,
        kind: row.kind,
        group: 'guidance',
        status: 'guidance',
        ...(readiness === undefined ? {} : { readiness }),
        ...(installed === undefined ? {} : { installed }),
        note: GUIDANCE_NOTE,
        ...(row.goal === undefined ? {} : { goal: row.goal }),
        ...(row.trigger === undefined ? {} : { trigger: row.trigger }),
        tools: observedHandles(row),
        observedCalls: 0,
        errors: 0,
        unrecoveredErrors: 0,
        sessions: 0,
        groups: 0,
      }
    }
    const test = testableRow(row).test
    const calls = options.records.filter(
      (record) => options.inWindow(record) && record.eventType === 'tool/call' && test(record),
    )
    const callKeys = new Set(
      calls.flatMap((record) => {
        const key = callKey(record)
        return key === undefined ? [] : [key]
      }),
    )
    const owned = failuresByOwner.get(row.id) ?? []
    const aggregate = options.aggregates.get(row.id)
    const traces = totalTraces(aggregate)
    const unrecoveredErrors = owned.filter((failure) => !failure.recovered).length
    const ownedSessions = new Set(owned.map((failure) => failure.record.sessionId))
    const ownedGroups = new Set(owned.map((failure) => failureGroupKey(failure)))
    const failedCalls = owned.filter((failure) => {
      const key = callKey(failure.record)
      return key !== undefined && callKeys.has(key)
    }).length
    const status = signalStatus(row, aggregate, {
      registry: options.registry,
      unrecoveredErrors,
      traces,
    })
    const lastActivity = options.records.reduce(
      (latest, record) =>
        options.inWindow(record) && test(record) && record.time > latest ? record.time : latest,
      Number.NEGATIVE_INFINITY,
    )
    const lastError = owned.reduce(
      (latest, failure) => Math.max(latest, failure.record.time),
      Number.NEGATIVE_INFINITY,
    )
    const note =
      status === 'not loaded'
        ? (rowState(row, aggregate, options.registry)?.note ?? '')
        : signalNote(status, unrecoveredErrors, traces)
    return {
      id: row.id,
      label: row.label,
      kind: row.kind,
      group: 'plugin',
      status,
      ...(installed === undefined ? {} : { installed }),
      note,
      ...(row.goal === undefined ? {} : { goal: row.goal }),
      ...(row.trigger === undefined ? {} : { trigger: row.trigger }),
      tools: observedHandles(row),
      observedCalls: calls.length,
      errors: owned.length,
      unrecoveredErrors,
      sessions: ownedSessions.size,
      groups: ownedGroups.size,
      ...(calls.length === 0 ? {} : { errorRate: failedCalls / calls.length }),
      ...(lastError === Number.NEGATIVE_INFINITY ? {} : { lastError }),
      ...(lastActivity === Number.NEGATIVE_INFINITY ? {} : { lastActivity }),
    }
  })
  if (options.installed.status === 'available') {
    for (const plugin of options.installed.plugins) {
      if (configuredIds.has(plugin.id)) continue
      rows.push({
        id: plugin.id,
        label: plugin.label,
        kind: 'signal',
        group: 'not instrumented',
        status: 'not instrumented',
        installed: true,
        note: NOT_INSTRUMENTED_NOTE,
        tools: [],
        observedCalls: 0,
        errors: 0,
        unrecoveredErrors: 0,
        sessions: 0,
        groups: 0,
      })
    }
  }
  return rows
}

/** The list status a read reports, for the report contract. */
export function pluginListStatus(read: InstalledPluginRead): PluginListStatus {
  return read.status === 'available' ? 'available' : 'unavailable'
}
