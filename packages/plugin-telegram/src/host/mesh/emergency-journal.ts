/** Durable emergency Hub journal: staged Hub commands over locally applied Raft state. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { applyHubCommand } from './model.js'
import { emptyHubState, type HubCommand, type HubState } from './protocol.js'

export type EmergencyJournalErrorCode =
  | 'durable-state-unavailable'
  | 'durable-write-failed'
  | 'invalid-journal'

export class EmergencyJournalError extends Error {
  readonly code: EmergencyJournalErrorCode
  constructor(code: EmergencyJournalErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'EmergencyJournalError'
    this.code = code
  }
}

export interface EmergencyJournalFs {
  exists(path: string): boolean
  readFile(path: string): string
  writeFile(path: string, data: string): void
  rename(source: string, target: string): void
}

const defaultFs: EmergencyJournalFs = {
  exists: existsSync,
  readFile: (path) => readFileSync(path, 'utf8'),
  writeFile: (path, data) => writeFileSync(path, data, 'utf8'),
  rename: renameSync,
}

export interface EmergencyJournalCommand {
  readonly id: string
  readonly seq: number
  readonly recordedAt: number
  /** `forwarded` is a durable copy on another owner; only `confirmed` is Raft-applied. */
  readonly status: 'staged' | 'forwarded' | 'confirmed'
  readonly forwardedTo?: string
  /** Origin reconciliation batch for a command copied from another journal. */
  readonly reconciliationId?: string
  readonly command: HubCommand
}

export interface EmergencyJournalDocument {
  readonly schema: 1
  readonly nodeId: string
  readonly nextSeq: number
  /** Stable Raft reconciliation batch identity kept across retries and restarts. */
  readonly reconciliationId?: string
  readonly confirmedOffset: number
  readonly state: HubState
  readonly updates: HubState['pendingUpdates']
  readonly events: HubState['pendingEvents']
  readonly outbox: HubState['outbox']
  readonly completedOutboxIds: HubState['completedOutboxIds']
  readonly topics: HubState['topics']
  readonly supersededTopics: HubState['supersededTopics']
  readonly interactions: HubState['interactions']
  readonly actions: HubState['actions']
  readonly drafts: HubState['drafts']
  readonly attention: HubState['attention']
  readonly commands: readonly EmergencyJournalCommand[]
}

export interface EmergencyJournalOptions {
  readonly stateDir: string
  readonly nodeId: string
  readonly filename?: string
  readonly now?: () => number
  readonly fs?: EmergencyJournalFs
  readonly topicPriority?: (nodeId: string) => number
}

export interface EmergencyJournalStatus {
  readonly nodeId: string
  readonly path: string
  readonly healthy: boolean
  readonly loadError?: string
  readonly lastWriteError?: string
  readonly writeFailures: number
  readonly pendingCommands: number
  readonly totalCommands: number
  readonly confirmedOffset: number
}

export interface EmergencyJournalSnapshot extends EmergencyJournalStatus {
  readonly state: HubState
  readonly commands: readonly EmergencyJournalCommand[]
}

export function compareJournalCommands(
  left: EmergencyJournalCommand,
  right: EmergencyJournalCommand,
): number {
  return left.id.localeCompare(right.id) || left.seq - right.seq
}

function documentFrom(
  nodeId: string,
  nextSeq: number,
  commands: readonly EmergencyJournalCommand[],
  state: HubState,
  reconciliationId?: string,
): EmergencyJournalDocument {
  return {
    schema: 1,
    nodeId,
    nextSeq,
    ...(reconciliationId === undefined ? {} : { reconciliationId }),
    confirmedOffset: state.telegramFetchOffset ?? 0,
    state,
    updates: state.pendingUpdates,
    events: state.pendingEvents,
    outbox: state.outbox,
    completedOutboxIds: state.completedOutboxIds,
    topics: state.topics,
    supersededTopics: state.supersededTopics,
    interactions: state.interactions,
    actions: state.actions,
    drafts: state.drafts,
    attention: state.attention,
    commands,
  }
}

function validCommandRecord(value: unknown): value is EmergencyJournalCommand {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id === '') return false
  if (typeof record.seq !== 'number' || !Number.isSafeInteger(record.seq) || record.seq < 1)
    return false
  if (typeof record.recordedAt !== 'number') return false
  if (record.status !== 'staged' && record.status !== 'forwarded' && record.status !== 'confirmed')
    return false
  if (
    record.reconciliationId !== undefined &&
    (typeof record.reconciliationId !== 'string' || record.reconciliationId === '')
  )
    return false
  const command = record.command
  if (typeof command !== 'object' || command === null) return false
  return typeof (command as { type?: unknown }).type === 'string'
}

export function emergencyJournalPath(stateDir: string, nodeId: string): string {
  return join(stateDir, `hub-emergency-${nodeId}.json`)
}

/** Atomic local command journal with a deterministic reducer overlay over Raft state. */
export class EmergencyJournal {
  readonly nodeId: string
  readonly path: string
  private readonly now: () => number
  private readonly fs: EmergencyJournalFs
  private topicPriority: ((nodeId: string) => number) | undefined
  private records: EmergencyJournalCommand[] = []
  private nextSeq = 1
  private revision = 0
  private cachedBase: HubState | undefined
  private cachedRevision = -1
  private cachedState: HubState | undefined
  private healthy = true
  private loadError: string | undefined
  private lastWriteError: string | undefined
  private writeFailures = 0
  private tempCounter = 0
  private materialized: HubState | undefined
  private activeReconciliationId: string | undefined

  constructor(options: EmergencyJournalOptions) {
    this.nodeId = options.nodeId
    this.now = options.now ?? Date.now
    this.fs = options.fs ?? defaultFs
    this.topicPriority = options.topicPriority
    this.path = options.filename ?? emergencyJournalPath(options.stateDir, options.nodeId)
    this.load()
  }

  private load(): void {
    try {
      if (!this.fs.exists(this.path)) return
      const parsed: unknown = JSON.parse(this.fs.readFile(this.path))
      if (typeof parsed !== 'object' || parsed === null)
        throw new Error('emergency journal must be an object')
      const doc = parsed as Record<string, unknown>
      if (doc.schema !== 1) throw new Error('emergency journal schema is unsupported')
      if (doc.nodeId !== this.nodeId) throw new Error('emergency journal node id does not match')
      if (typeof doc.nextSeq !== 'number' || !Number.isSafeInteger(doc.nextSeq) || doc.nextSeq < 1)
        throw new Error('emergency journal nextSeq is invalid')
      if (!Array.isArray(doc.commands)) throw new Error('emergency journal commands are missing')
      if (!doc.commands.every(validCommandRecord))
        throw new Error('emergency journal contains an invalid command record')
      if (
        doc.reconciliationId !== undefined &&
        (typeof doc.reconciliationId !== 'string' || doc.reconciliationId === '')
      )
        throw new Error('emergency journal reconciliation id is invalid')
      this.records = [...(doc.commands as EmergencyJournalCommand[])]
      const highestSeq = this.records.reduce((max, record) => Math.max(max, record.seq), 0)
      this.nextSeq = Math.max(doc.nextSeq, highestSeq + 1)
      if (typeof doc.state === 'object' && doc.state !== null)
        this.materialized = doc.state as HubState
      // Completion clears the persisted id atomically, so its presence means unfinished even at zero pending.
      if (typeof doc.reconciliationId === 'string')
        this.activeReconciliationId = doc.reconciliationId
      this.revision += 1
    } catch (error) {
      this.healthy = false
      this.loadError = error instanceof Error ? error.message : 'invalid emergency journal'
    }
  }

  setTopicPriority(priority: (nodeId: string) => number): void {
    this.topicPriority = priority
  }

  get isHealthy(): boolean {
    return this.healthy
  }

  get pendingCount(): number {
    return this.records.reduce(
      (count, record) => count + (record.status === 'confirmed' ? 0 : 1),
      0,
    )
  }

  get totalCount(): number {
    return this.records.length
  }

  get reconciliationId(): string | undefined {
    return this.activeReconciliationId
  }

  /** Persists one recovery identity before any candidate is committed to Raft. */
  ensureReconciliationId(baseState: HubState): string {
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    if (this.activeReconciliationId !== undefined) return this.activeReconciliationId
    const id = `${this.nodeId}:${randomUUID()}`
    const state = this.materialize(this.records, baseState)
    const document = documentFrom(this.nodeId, this.nextSeq, this.records, state, id)
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.activeReconciliationId = id
    this.materialized = state
    return id
  }

  /** Adopts an unfinished recovery identity received with a transferred journal. */
  adoptReconciliationId(reconciliationId: string | undefined, baseState: HubState): boolean {
    if (reconciliationId === undefined || reconciliationId === '') return false
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    if (this.activeReconciliationId === reconciliationId) return false
    // Keep the local batch as the fallback; merged commands retain their own origin batch.
    if (this.activeReconciliationId !== undefined) return false
    const state = this.materialize(this.records, baseState)
    const document = documentFrom(this.nodeId, this.nextSeq, this.records, state, reconciliationId)
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.activeReconciliationId = reconciliationId
    this.materialized = state
    return true
  }

  /** Clears the recovery identity only after the whole accumulated reconciliation is done. */
  completeReconciliation(baseState: HubState): boolean {
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    if (this.activeReconciliationId === undefined) return false
    const state = this.materialize(this.records, baseState)
    const document = documentFrom(this.nodeId, this.nextSeq, this.records, state)
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.activeReconciliationId = undefined
    this.materialized = state
    return true
  }

  pendingCommands(): readonly EmergencyJournalCommand[] {
    return this.records
      .filter((record) => record.status !== 'confirmed')
      .sort(compareJournalCommands)
  }

  allCommands(): readonly EmergencyJournalCommand[] {
    return [...this.records].sort(compareJournalCommands)
  }

  private enrich(command: HubCommand, id: string, seq: number): HubCommand {
    if (command.type !== 'topic.bind') return command
    if (command.topic.originNodeId !== undefined) return command
    const priority = this.topicPriority?.(this.nodeId)
    return {
      ...command,
      topic: {
        ...command.topic,
        originNodeId: this.nodeId,
        ...(priority === undefined ? {} : { originPriority: priority }),
        originSeq: command.topic.originSeq ?? seq,
        originCommandId: command.topic.originCommandId ?? id,
      },
    }
  }

  stateFor(baseState: HubState): HubState {
    if (this.cachedBase === baseState && this.cachedRevision === this.revision && this.cachedState)
      return this.cachedState
    let state: HubState =
      baseState.supersededTopics === undefined ? { ...baseState, supersededTopics: [] } : baseState
    for (const record of this.pendingCommands()) {
      state = applyHubCommand(state, record.command, { provisional: true })
    }
    this.cachedBase = baseState
    this.cachedRevision = this.revision
    this.cachedState = state
    return state
  }

  private atomicPersist(document: EmergencyJournalDocument): void {
    const directory = dirname(this.path)
    mkdirSync(directory, { recursive: true })
    this.tempCounter += 1
    const temporary = `${this.path}.${process.pid}.${this.tempCounter}.tmp`
    const data = `${JSON.stringify(document, null, 2)}\n`
    this.fs.writeFile(temporary, data)
    this.fs.rename(temporary, this.path)
  }

  /** Stages one command only after its overlay state is durable. */
  stage(
    command: HubCommand,
    baseState: HubState,
    options: {
      readonly id?: string
      readonly seq?: number
      readonly recordedAt?: number
      readonly reconciliationId?: string
    } = {},
  ): EmergencyJournalCommand {
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    const existingIds = new Set(this.records.map((record) => record.id))
    if (options.id !== undefined && existingIds.has(options.id)) {
      const existing = this.records.find((record) => record.id === options.id)
      if (existing !== undefined) {
        if (
          existing.status !== 'confirmed' &&
          existing.reconciliationId === undefined &&
          options.reconciliationId !== undefined &&
          options.reconciliationId !== ''
        ) {
          const updated: EmergencyJournalCommand = {
            ...existing,
            reconciliationId: options.reconciliationId,
          }
          const candidateRecords = this.records.map((record) =>
            record.id === existing.id ? updated : record,
          )
          const candidateState = this.materialize(candidateRecords, baseState)
          const document = documentFrom(
            this.nodeId,
            this.nextSeq,
            candidateRecords,
            candidateState,
            this.activeReconciliationId,
          )
          try {
            this.atomicPersist(document)
          } catch (error) {
            this.writeFailures += 1
            this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
            throw new EmergencyJournalError(
              'durable-write-failed',
              `emergency journal write failed: ${this.lastWriteError}`,
              { cause: error },
            )
          }
          this.records = candidateRecords
          this.revision += 1
          this.materialized = candidateState
          return updated
        }
        return existing
      }
    }
    const seq = options.seq ?? this.nextSeq
    const id = options.id ?? `${this.nodeId}:${String(seq).padStart(12, '0')}`
    const record: EmergencyJournalCommand = {
      id,
      seq,
      recordedAt: options.recordedAt ?? this.now(),
      status: 'staged',
      ...(options.reconciliationId === undefined
        ? {}
        : { reconciliationId: options.reconciliationId }),
      command: this.enrich(command, id, seq),
    }
    const candidateRecords = [...this.records, record]
    const candidateNextSeq = Math.max(this.nextSeq, seq + 1)
    const candidateState = this.materialize(candidateRecords, baseState)
    const document = documentFrom(
      this.nodeId,
      candidateNextSeq,
      candidateRecords,
      candidateState,
      this.activeReconciliationId,
    )
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.records = candidateRecords
    this.nextSeq = candidateNextSeq
    this.revision += 1
    this.materialized = candidateState
    return record
  }

  /** Adds remote journal records without overwriting local staged commands. */
  merge(
    incoming: readonly EmergencyJournalCommand[],
    baseState: HubState,
    reconciliationId?: string,
  ): number {
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    const incomingId =
      reconciliationId === undefined || reconciliationId === '' ? undefined : reconciliationId
    const known = new Set(this.records.map((record) => record.id))
    const incomingById = new Map(incoming.map((record) => [record.id, record]))
    const additions: EmergencyJournalCommand[] = []
    for (const raw of incoming) {
      if (!validCommandRecord(raw) || known.has(raw.id)) continue
      known.add(raw.id)
      const originId = raw.reconciliationId ?? (raw.status === 'confirmed' ? undefined : incomingId)
      additions.push({
        ...raw,
        command: raw.command,
        ...(originId === undefined ? {} : { reconciliationId: originId }),
      })
    }
    let changed = additions.length > 0
    const existingRecords = this.records.map((record) => {
      const remote = incomingById.get(record.id)
      if (remote === undefined) return record
      let next = record
      const originId =
        remote.reconciliationId ?? (remote.status === 'confirmed' ? undefined : incomingId)
      if (
        next.reconciliationId === undefined &&
        originId !== undefined &&
        next.status !== 'confirmed' &&
        remote.status !== 'confirmed'
      ) {
        next = { ...next, reconciliationId: originId }
      }
      if (remote.status === 'confirmed' && next.status !== 'confirmed') {
        next = { ...next, status: 'confirmed' as const, forwardedTo: undefined }
      } else if (
        next.status === 'staged' &&
        remote.status === 'forwarded' &&
        remote.forwardedTo !== undefined
      ) {
        next = { ...next, status: 'forwarded' as const, forwardedTo: remote.forwardedTo }
      }
      if (next !== record) changed = true
      return next
    })
    if (incomingId !== undefined && this.activeReconciliationId === undefined) {
      changed = true
    }
    if (!changed) return 0
    const nextReconciliationId = this.activeReconciliationId ?? incomingId
    const candidateRecords = [...existingRecords, ...additions]
    const candidateNextSeq = Math.max(this.nextSeq, ...additions.map((record) => record.seq + 1))
    const candidateState = this.materialize(candidateRecords, baseState)
    const document = documentFrom(
      this.nodeId,
      candidateNextSeq,
      candidateRecords,
      candidateState,
      nextReconciliationId,
    )
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.records = candidateRecords
    this.nextSeq = candidateNextSeq
    this.activeReconciliationId = nextReconciliationId
    this.revision += 1
    this.materialized = candidateState
    return additions.length
  }

  markConfirmed(ids: readonly string[], baseState: HubState): number {
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    const targets = new Set(ids)
    let changed = false
    const candidateRecords = this.records.map((record) => {
      if (record.status === 'confirmed' || !targets.has(record.id)) return record
      changed = true
      return { ...record, status: 'confirmed' as const, forwardedTo: undefined }
    })
    if (!changed) return 0
    const candidateState = this.materialize(candidateRecords, baseState)
    const document = documentFrom(
      this.nodeId,
      this.nextSeq,
      candidateRecords,
      candidateState,
      this.activeReconciliationId,
    )
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.records = candidateRecords
    this.revision += 1
    this.materialized = candidateState
    return 1
  }

  /** Records that another owner durably accepted this branch without re-confirming it in Raft. */
  markForwarded(ids: readonly string[], ownerNodeId: string, baseState: HubState): number {
    if (!this.healthy)
      throw new EmergencyJournalError(
        'durable-state-unavailable',
        `emergency journal is unavailable: ${this.loadError ?? 'load failed'}`,
      )
    const targets = new Set(ids)
    let changed = false
    const candidateRecords = this.records.map((record) => {
      if (record.status === 'confirmed' || !targets.has(record.id)) return record
      if (record.forwardedTo === ownerNodeId) return record
      changed = true
      return { ...record, status: 'forwarded' as const, forwardedTo: ownerNodeId }
    })
    if (!changed) return 0
    const candidateState = this.materialize(candidateRecords, baseState)
    const document = documentFrom(
      this.nodeId,
      this.nextSeq,
      candidateRecords,
      candidateState,
      this.activeReconciliationId,
    )
    try {
      this.atomicPersist(document)
    } catch (error) {
      this.writeFailures += 1
      this.lastWriteError = error instanceof Error ? error.message : 'unknown write error'
      throw new EmergencyJournalError(
        'durable-write-failed',
        `emergency journal write failed: ${this.lastWriteError}`,
        { cause: error },
      )
    }
    this.records = candidateRecords
    this.revision += 1
    this.materialized = candidateState
    return 1
  }

  private materialize(records: readonly EmergencyJournalCommand[], baseState: HubState): HubState {
    let state: HubState =
      baseState.supersededTopics === undefined ? { ...baseState, supersededTopics: [] } : baseState
    for (const record of [...records]
      .filter((entry) => entry.status !== 'confirmed')
      .sort(compareJournalCommands)) {
      state = applyHubCommand(state, record.command, { provisional: true })
    }
    return state
  }

  snapshot(baseState?: HubState): EmergencyJournalSnapshot {
    const state =
      baseState === undefined
        ? (this.materialized ?? this.stateFor(emptyHubState()))
        : this.stateFor(baseState)
    return {
      ...this.status(state),
      state,
      commands: this.allCommands(),
    }
  }

  status(state?: HubState): EmergencyJournalStatus {
    const effective = state === undefined ? this.materialized : this.stateFor(state)
    return {
      nodeId: this.nodeId,
      path: this.path,
      healthy: this.healthy,
      ...(this.loadError === undefined ? {} : { loadError: this.loadError }),
      ...(this.lastWriteError === undefined ? {} : { lastWriteError: this.lastWriteError }),
      writeFailures: this.writeFailures,
      pendingCommands: this.pendingCount,
      totalCommands: this.records.length,
      confirmedOffset: effective?.telegramFetchOffset ?? 0,
    }
  }
}

/** Hub state view combining locally applied Raft state with staged journal commands. */
export class OverlayHubStateMachine {
  constructor(
    private readonly journal: EmergencyJournal,
    private readonly baseState: () => HubState,
  ) {}

  get state(): HubState {
    return this.journal.stateFor(this.baseState())
  }
}
