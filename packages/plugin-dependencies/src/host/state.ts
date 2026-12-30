import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Frequency } from './config.js'
import type { LeadershipSnapshot } from './placement.js'

export type OccurrenceState = 'started' | 'completed' | 'failed' | 'blocked' | 'skipped' | 'unknown'

export type OccurrenceScope = 'local' | 'proven'

export interface Binding {
  readonly repoId: string
  readonly taskId: string
  readonly title: string
  readonly workspaceId: string
  readonly frequency: Frequency
  readonly timeZone: string
  readonly anchorAt: string
  readonly scheduleRevision: string
  readonly promptHash: string
  readonly createdAt: string
  readonly pausedByPlugin?: boolean
}

export interface Occurrence {
  readonly occurrenceKey: string
  readonly repoId: string
  readonly repository: string
  readonly scheduledAt: string
  readonly scheduleRevision?: string
  readonly state: OccurrenceState
  readonly scope?: OccurrenceScope
  readonly localEvidence?: true
  readonly reason?: string
  readonly cause?: string
  readonly leadership?: LeadershipSnapshot
  readonly startedAt?: string
  readonly finishedAt?: string
  readonly updatedAt: string
  readonly sessionId?: string
  readonly messageId?: string
  readonly summary?: string
  readonly links?: readonly string[]
  readonly blocker?: string
  readonly provenMiss?: boolean
  readonly confirmedByOwner?: boolean
  readonly escalationKey?: string
  readonly processId?: string
  readonly trigger?: 'manual'
}

export type EscalationStatus = 'pending' | 'published' | 'blocked' | 'dismissed'

export interface EscalationRecord {
  readonly key: string
  readonly occurrenceKey: string
  readonly occurrenceAt: string
  readonly repository: string
  readonly repoId: string
  readonly cause: string
  readonly status: EscalationStatus
  readonly url: string | null
  readonly note?: string
  readonly scheduleRevision?: string
  readonly confirmedByOwner?: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export interface JournalState {
  readonly version: 1
  readonly hostStartedAt?: string
  readonly hostIntervals?: readonly HostInterval[]
  readonly occurrences: Readonly<Record<string, Occurrence>>
  readonly escalations: Readonly<Record<string, EscalationRecord>>
}

/** One Host process availability interval; `stoppedAt` is present only after a clean stop. */
export interface HostInterval {
  readonly id: string
  readonly startedAt: string
  readonly stoppedAt?: string
  readonly lastConfirmedAt?: string
}

/** Durable intent recorded before creating one owned Schedule task. */
export interface CreationIntent {
  readonly repoId: string
  readonly title: string
  readonly taskTitle: string
  readonly workspaceId: string
  readonly frequency: Frequency
  readonly timeZone: string
  readonly anchorAt: string
  readonly scheduleRevision: string
  readonly promptHash: string
  readonly createdAt: string
}

const BINDINGS_FILE = 'bindings.json'
const JOURNAL_FILE = 'journal.json'
const INTENTS_FILE = 'intents.json'

export function bindingsPath(stateDir: string): string {
  return join(stateDir, BINDINGS_FILE)
}

export function journalPath(stateDir: string): string {
  return join(stateDir, JOURNAL_FILE)
}

export function intentsPath(stateDir: string): string {
  return join(stateDir, INTENTS_FILE)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

function readJsonFile(file: string): unknown {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`dependencies: invalid JSON in ${file}`)
  }
}

const FREQUENCIES = new Set(['weekly', 'biweekly', 'monthly'])

function parseBinding(value: unknown, file: string): Binding {
  if (!isRecord(value)) throw new Error(`dependencies: invalid binding in ${file}`)
  const textFields = [
    'repoId',
    'taskId',
    'title',
    'workspaceId',
    'timeZone',
    'anchorAt',
    'scheduleRevision',
    'promptHash',
    'createdAt',
  ] as const
  for (const field of textFields) {
    if (typeof value[field] !== 'string' || (value[field] as string).trim() === '') {
      throw new Error(`dependencies: invalid binding in ${file}`)
    }
  }
  if (typeof value.frequency !== 'string' || !FREQUENCIES.has(value.frequency)) {
    throw new Error(`dependencies: invalid binding in ${file}`)
  }
  if (value.pausedByPlugin !== undefined && typeof value.pausedByPlugin !== 'boolean') {
    throw new Error(`dependencies: invalid binding in ${file}`)
  }
  return {
    repoId: value.repoId as string,
    taskId: value.taskId as string,
    title: value.title as string,
    workspaceId: value.workspaceId as string,
    frequency: value.frequency as Frequency,
    timeZone: value.timeZone as string,
    anchorAt: value.anchorAt as string,
    scheduleRevision: value.scheduleRevision as string,
    promptHash: value.promptHash as string,
    createdAt: value.createdAt as string,
    ...(value.pausedByPlugin === undefined ? {} : { pausedByPlugin: value.pausedByPlugin }),
  }
}

export function readBindings(stateDir: string): Binding[] {
  const file = bindingsPath(stateDir)
  const parsed = readJsonFile(file)
  if (parsed === undefined) return []
  const list = isRecord(parsed) ? parsed.bindings : parsed
  if (!Array.isArray(list)) throw new Error(`dependencies: invalid bindings in ${file}`)
  return list.map((entry) => parseBinding(entry, file))
}

export function writeBindings(stateDir: string, bindings: readonly Binding[]): void {
  writeJsonAtomic(bindingsPath(stateDir), { version: 1, bindings })
}

export function emptyJournal(): JournalState {
  return { version: 1, occurrences: {}, escalations: {} }
}

function parseJournal(value: unknown, file: string): JournalState {
  if (!isRecord(value) || value.version !== 1) {
    throw new Error(`dependencies: invalid journal in ${file}`)
  }
  const occurrences = value.occurrences ?? {}
  const escalations = value.escalations ?? {}
  if (!isRecord(occurrences) || !isRecord(escalations)) {
    throw new Error(`dependencies: invalid journal in ${file}`)
  }
  if (value.hostStartedAt !== undefined && typeof value.hostStartedAt !== 'string') {
    throw new Error(`dependencies: invalid journal in ${file}`)
  }
  const hostIntervals = parseHostIntervals(value.hostIntervals, file)
  return {
    version: 1,
    ...(value.hostStartedAt === undefined ? {} : { hostStartedAt: value.hostStartedAt }),
    hostIntervals,
    occurrences: occurrences as unknown as Record<string, Occurrence>,
    escalations: escalations as unknown as Record<string, EscalationRecord>,
  }
}

function parseHostIntervals(value: unknown, file: string): HostInterval[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`dependencies: invalid host intervals in ${file}`)
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      entry.id.trim() === '' ||
      typeof entry.startedAt !== 'string' ||
      Number.isNaN(Date.parse(entry.startedAt)) ||
      (entry.stoppedAt !== undefined &&
        (typeof entry.stoppedAt !== 'string' || Number.isNaN(Date.parse(entry.stoppedAt)))) ||
      (entry.lastConfirmedAt !== undefined &&
        (typeof entry.lastConfirmedAt !== 'string' ||
          Number.isNaN(Date.parse(entry.lastConfirmedAt))))
    ) {
      throw new Error(`dependencies: invalid host intervals in ${file}`)
    }
    return {
      id: entry.id,
      startedAt: entry.startedAt,
      ...(entry.stoppedAt === undefined ? {} : { stoppedAt: entry.stoppedAt }),
      ...(entry.lastConfirmedAt === undefined ? {} : { lastConfirmedAt: entry.lastConfirmedAt }),
    }
  })
}

export function readJournal(stateDir: string): JournalState {
  const file = journalPath(stateDir)
  const parsed = readJsonFile(file)
  if (parsed === undefined) return emptyJournal()
  return parseJournal(parsed, file)
}

export function writeJournal(stateDir: string, journal: JournalState): void {
  writeJsonAtomic(journalPath(stateDir), {
    version: 1,
    ...(journal.hostStartedAt === undefined ? {} : { hostStartedAt: journal.hostStartedAt }),
    hostIntervals: journal.hostIntervals ?? [],
    occurrences: journal.occurrences,
    escalations: journal.escalations,
  })
}

function parseIntent(value: unknown, file: string): CreationIntent {
  if (!isRecord(value)) throw new Error(`dependencies: invalid creation intent in ${file}`)
  const textFields = [
    'repoId',
    'title',
    'taskTitle',
    'workspaceId',
    'timeZone',
    'anchorAt',
    'scheduleRevision',
    'promptHash',
    'createdAt',
  ] as const
  for (const field of textFields) {
    if (typeof value[field] !== 'string' || (value[field] as string).trim() === '') {
      throw new Error(`dependencies: invalid creation intent in ${file}`)
    }
  }
  if (typeof value.frequency !== 'string' || !FREQUENCIES.has(value.frequency)) {
    throw new Error(`dependencies: invalid creation intent in ${file}`)
  }
  return {
    repoId: value.repoId as string,
    title: value.title as string,
    taskTitle: value.taskTitle as string,
    workspaceId: value.workspaceId as string,
    frequency: value.frequency as Frequency,
    timeZone: value.timeZone as string,
    anchorAt: value.anchorAt as string,
    scheduleRevision: value.scheduleRevision as string,
    promptHash: value.promptHash as string,
    createdAt: value.createdAt as string,
  }
}

export function readIntents(stateDir: string): CreationIntent[] {
  const file = intentsPath(stateDir)
  const parsed = readJsonFile(file)
  if (parsed === undefined) return []
  const list = isRecord(parsed) ? parsed.intents : parsed
  if (!Array.isArray(list)) throw new Error(`dependencies: invalid creation intents in ${file}`)
  return list.map((entry) => parseIntent(entry, file))
}

export function writeIntents(stateDir: string, intents: readonly CreationIntent[]): void {
  writeJsonAtomic(intentsPath(stateDir), { version: 1, intents })
}

function occurrenceInstant(scheduledAt: string | number | Date): string {
  let iso: string
  if (scheduledAt instanceof Date) {
    iso = scheduledAt.toISOString()
  } else if (typeof scheduledAt === 'number') {
    iso = new Date(scheduledAt).toISOString()
  } else {
    const parsed = Date.parse(scheduledAt)
    iso = Number.isNaN(parsed) ? scheduledAt : new Date(parsed).toISOString()
  }
  return iso
}

/** Incident and occurrence key: logical repository id plus scheduled UTC instant. */
export function occurrenceKey(repoId: string, scheduledAt: string | number | Date): string {
  return `${repoId}|${occurrenceInstant(scheduledAt)}`
}

/** Manual occurrence key, kept distinct from scheduled occurrences at the same instant. */
export function manualOccurrenceKey(repoId: string, deliveredAt: string | number | Date): string {
  return `${repoId}|manual|${occurrenceInstant(deliveredAt)}`
}

const LOCKS_KEY = Symbol.for('dsh-studio.dependencies.locks.v1')

function stateLocks(): Map<string, Promise<void>> {
  const store = globalThis as unknown as Record<symbol, Map<string, Promise<void>> | undefined>
  let locks = store[LOCKS_KEY]
  if (locks === undefined) {
    locks = new Map()
    store[LOCKS_KEY] = locks
  }
  return locks
}

/** Serialize state mutations for one state directory inside this Host process. */
export async function withStateLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const locks = stateLocks()
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(task)
  const settled = run.then(
    () => undefined,
    () => undefined,
  )
  locks.set(key, settled)
  try {
    return await run
  } finally {
    if (locks.get(key) === settled) locks.delete(key)
  }
}
