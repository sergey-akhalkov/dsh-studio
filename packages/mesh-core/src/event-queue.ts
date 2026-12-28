/** Bounded durable node event queue with per-task attention and terminal headroom. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isRecord } from './guards.js'

export type NodeEventKind = 'progress' | 'attention' | 'terminal'

export interface NodeEventInput {
  readonly id: string
  readonly taskId: string
  readonly kind: NodeEventKind
  readonly payload?: unknown
  readonly createdAt?: number
  readonly coalesceKey?: string
}

export interface NodeEventRecord {
  readonly id: string
  readonly seq: number
  readonly taskId: string
  readonly kind: NodeEventKind
  readonly payload?: unknown
  readonly createdAt: number
  readonly coalesceKey?: string
}

export type NodeEventEnqueueResult =
  | { readonly accepted: true; readonly event: NodeEventRecord; readonly coalesced: boolean }
  | {
      readonly accepted: false
      readonly code:
        | 'queue-full'
        | 'attention-pending'
        | 'task-ended'
        | 'task-not-active'
        | 'duplicate-event'
        | 'event-too-large'
        | 'invalid-event'
      readonly message: string
    }

export interface NodeEventQueueOptions {
  readonly statePath: string
  readonly maxEntries: number
  readonly maxBytes: number
  /**
   * Bytes reserved for each future attention/terminal record and the maximum
   * serialized size of any event record. Default 4096.
   */
  readonly reserveBytesPerEvent?: number
  /** Maximum remembered acknowledged event ids. Default 2048. */
  readonly maxSettledIds?: number
}

export interface NodeEventQueueStats {
  readonly entries: number
  readonly bytes: number
  readonly reservedEntries: number
  readonly reservedBytes: number
  readonly hardMaxEntries: number
  readonly hardMaxBytes: number
  readonly activeTasks: number
  readonly backpressured: boolean
}

interface QueueState {
  readonly schema: 1
  readonly nextSeq: number
  readonly events: readonly NodeEventRecord[]
  readonly activeTasks: readonly string[]
  readonly endedTasks: readonly string[]
  readonly settledIds: readonly string[]
}

function emptyState(): QueueState {
  return { schema: 1, nextSeq: 1, events: [], activeTasks: [], endedTasks: [], settledIds: [] }
}

function isEventKind(value: unknown): value is NodeEventKind {
  return value === 'progress' || value === 'attention' || value === 'terminal'
}

function isEventRecord(value: unknown): value is NodeEventRecord {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id !== '' &&
    typeof value.seq === 'number' &&
    Number.isSafeInteger(value.seq) &&
    typeof value.taskId === 'string' &&
    value.taskId !== '' &&
    isEventKind(value.kind) &&
    typeof value.createdAt === 'number' &&
    Number.isFinite(value.createdAt) &&
    (value.coalesceKey === undefined || typeof value.coalesceKey === 'string')
  )
}

function loadState(path: string): QueueState {
  if (!existsSync(path)) return emptyState()
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Error('Node event queue state is corrupt')
  }
  if (
    !isRecord(value) ||
    value.schema !== 1 ||
    !Array.isArray(value.events) ||
    !value.events.every(isEventRecord) ||
    !Array.isArray(value.activeTasks) ||
    !value.activeTasks.every((item) => typeof item === 'string' && item !== '') ||
    !Array.isArray(value.endedTasks) ||
    !value.endedTasks.every((item) => typeof item === 'string' && item !== '') ||
    !Array.isArray(value.settledIds) ||
    !value.settledIds.every((item) => typeof item === 'string' && item !== '') ||
    typeof value.nextSeq !== 'number' ||
    !Number.isSafeInteger(value.nextSeq) ||
    value.nextSeq < 1
  ) {
    throw new Error('Node event queue state is corrupt')
  }
  return {
    schema: 1,
    nextSeq: value.nextSeq,
    events: value.events.map((event) => ({ ...event })),
    activeTasks: [...value.activeTasks],
    endedTasks: [...value.endedTasks],
    settledIds: [...value.settledIds],
  }
}

function saveState(path: string, state: QueueState): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

function eventBytes(event: NodeEventRecord): number {
  return Buffer.byteLength(JSON.stringify(event), 'utf8')
}

export class NodeEventQueue {
  private state: QueueState
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly reserveBytesPerEvent: number
  private readonly maxSettledIds: number

  constructor(private readonly options: NodeEventQueueOptions) {
    if (
      typeof options.statePath !== 'string' ||
      options.statePath.trim() === '' ||
      !Number.isSafeInteger(options.maxEntries) ||
      options.maxEntries < 2 ||
      !Number.isSafeInteger(options.maxBytes) ||
      options.maxBytes < 1
    ) {
      throw new Error('NodeEventQueue requires a state path and positive capacity bounds')
    }
    const reserveBytesPerEvent = options.reserveBytesPerEvent ?? 4096
    const maxSettledIds = options.maxSettledIds ?? 2048
    if (
      !Number.isSafeInteger(reserveBytesPerEvent) ||
      reserveBytesPerEvent < 1 ||
      !Number.isSafeInteger(maxSettledIds) ||
      maxSettledIds < 1
    ) {
      throw new Error('NodeEventQueue reserve and settled-id limits must be positive integers')
    }
    this.maxEntries = options.maxEntries
    this.maxBytes = options.maxBytes
    this.reserveBytesPerEvent = reserveBytesPerEvent
    this.maxSettledIds = maxSettledIds
    this.state = loadState(options.statePath)
  }

  /** Admit a task only if its two-record headroom fits the hard cap. */
  admitTask(taskId: string): boolean {
    if (typeof taskId !== 'string' || taskId.trim() === '') return false
    if (this.state.activeTasks.includes(taskId)) return true
    if (this.state.endedTasks.includes(taskId)) return false
    const candidate: QueueState = {
      ...this.state,
      activeTasks: [...this.state.activeTasks, taskId],
    }
    if (!this.fits(candidate)) return false
    this.state = candidate
    this.persist()
    return true
  }

  enqueue(input: NodeEventInput): NodeEventEnqueueResult {
    if (
      !isRecord(input) ||
      typeof input.id !== 'string' ||
      input.id.trim() === '' ||
      typeof input.taskId !== 'string' ||
      input.taskId.trim() === '' ||
      !isEventKind(input.kind)
    ) {
      return { accepted: false, code: 'invalid-event', message: 'node event is invalid' }
    }
    const createdAt = input.createdAt ?? Date.now()
    if (!Number.isFinite(createdAt)) {
      return { accepted: false, code: 'invalid-event', message: 'node event timestamp is invalid' }
    }
    const existing = this.state.events.find((event) => event.id === input.id)
    if (existing !== undefined) {
      return { accepted: true, event: { ...existing }, coalesced: false }
    }
    if (this.state.settledIds.includes(input.id)) {
      return {
        accepted: false,
        code: 'duplicate-event',
        message: 'event id was already acknowledged',
      }
    }
    if (this.state.endedTasks.includes(input.taskId)) {
      return { accepted: false, code: 'task-ended', message: 'task already has a terminal record' }
    }
    if (!this.state.activeTasks.includes(input.taskId)) {
      return { accepted: false, code: 'task-not-active', message: 'task was not admitted' }
    }
    if (
      input.kind === 'attention' &&
      this.state.events.some((event) => event.taskId === input.taskId && event.kind === 'attention')
    ) {
      return {
        accepted: false,
        code: 'attention-pending',
        message: 'an unacknowledged attention record already exists for this task',
      }
    }
    if (input.kind === 'progress' && input.coalesceKey !== undefined) {
      const coalesced = this.state.events.find(
        (event) =>
          event.taskId === input.taskId &&
          event.kind === 'progress' &&
          event.coalesceKey === input.coalesceKey,
      )
      if (coalesced !== undefined) {
        const updated: NodeEventRecord = {
          ...coalesced,
          ...(input.payload === undefined ? {} : { payload: input.payload }),
          createdAt,
        }
        if (eventBytes(updated) > this.reserveBytesPerEvent) {
          return {
            accepted: false,
            code: 'event-too-large',
            message: `node event exceeds the ${this.reserveBytesPerEvent}-byte record limit`,
          }
        }
        const nextState: QueueState = {
          ...this.state,
          events: this.state.events.map((event) =>
            event.id === coalesced.id ? updated : { ...event },
          ),
        }
        if (!this.fits(nextState)) {
          return { accepted: false, code: 'queue-full', message: 'node event queue is full' }
        }
        this.state = nextState
        this.persist()
        return { accepted: true, event: { ...updated }, coalesced: true }
      }
    }
    const event: NodeEventRecord = {
      id: input.id,
      seq: this.state.nextSeq,
      taskId: input.taskId,
      kind: input.kind,
      ...(input.payload === undefined ? {} : { payload: input.payload }),
      createdAt,
      ...(input.coalesceKey === undefined ? {} : { coalesceKey: input.coalesceKey }),
    }
    if (eventBytes(event) > this.reserveBytesPerEvent) {
      return {
        accepted: false,
        code: 'event-too-large',
        message: `node event exceeds the ${this.reserveBytesPerEvent}-byte record limit`,
      }
    }
    let activeTasks = [...this.state.activeTasks]
    let endedTasks = [...this.state.endedTasks]
    if (input.kind === 'terminal') {
      activeTasks = activeTasks.filter((taskId) => taskId !== input.taskId)
      endedTasks = [...endedTasks, input.taskId].slice(-this.maxSettledIds)
    }
    const nextState: QueueState = {
      ...this.state,
      nextSeq: this.state.nextSeq + 1,
      events: [...this.state.events.map((item) => ({ ...item })), event],
      activeTasks,
      endedTasks,
    }
    if (!this.fits(nextState)) {
      return { accepted: false, code: 'queue-full', message: 'node event queue is full' }
    }
    this.state = nextState
    this.persist()
    return { accepted: true, event: { ...event }, coalesced: false }
  }

  /** Remove an event only after the leader acknowledges it. */
  acknowledge(eventId: string): boolean {
    if (!this.state.events.some((event) => event.id === eventId)) return false
    const settledIds = [...this.state.settledIds.filter((id) => id !== eventId), eventId].slice(
      -this.maxSettledIds,
    )
    this.state = {
      ...this.state,
      events: this.state.events
        .filter((event) => event.id !== eventId)
        .map((event) => ({ ...event })),
      settledIds,
    }
    this.persist()
    return true
  }

  pending(): readonly NodeEventRecord[] {
    return this.state.events.map((event) => ({ ...event }))
  }

  pendingForTask(taskId: string): readonly NodeEventRecord[] {
    return this.state.events
      .filter((event) => event.taskId === taskId)
      .map((event) => ({ ...event }))
  }

  activeTasks(): readonly string[] {
    return [...this.state.activeTasks]
  }

  hasUnacknowledgedAttention(taskId: string): boolean {
    return this.state.events.some((event) => event.taskId === taskId && event.kind === 'attention')
  }

  stats(): NodeEventQueueStats {
    const reserved = this.reservation(this.state)
    return {
      entries: this.state.events.length,
      bytes: this.state.events.reduce((sum, event) => sum + eventBytes(event), 0),
      reservedEntries: reserved.entries,
      reservedBytes: reserved.bytes,
      hardMaxEntries: this.maxEntries,
      hardMaxBytes: this.maxBytes,
      activeTasks: this.state.activeTasks.length,
      backpressured: !this.fits({
        ...this.state,
        activeTasks: [...this.state.activeTasks, '__probe__'],
      }),
    }
  }

  private reservation(state: QueueState): { readonly entries: number; readonly bytes: number } {
    let entries = 0
    let bytes = 0
    for (const taskId of state.activeTasks) {
      const hasAttention = state.events.some(
        (event) => event.taskId === taskId && event.kind === 'attention',
      )
      const future = (hasAttention ? 0 : 1) + 1
      entries += future
      bytes += future * this.reserveBytesPerEvent
    }
    return { entries, bytes }
  }

  private fits(state: QueueState): boolean {
    const reserved = this.reservation(state)
    const stored = state.events.reduce((sum, event) => sum + eventBytes(event), 0)
    return (
      state.events.length + reserved.entries <= this.maxEntries &&
      stored + reserved.bytes <= this.maxBytes
    )
  }

  private persist(): void {
    saveState(this.options.statePath, this.state)
  }
}
