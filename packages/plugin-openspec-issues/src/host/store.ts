import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  renameSync as nodeRenameSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { Phase } from './workflow-types.js'

export interface BindingState {
  cursor?: string
  lastScanAt?: string
  lastFullSweepAt?: string
  backoffUntil?: string
  backoffMs?: number
  lastError?: string
}

export interface OutboxRecord {
  id: string
  kind: 'comment' | 'artifact' | 'pr' | 'label' | 'question'
  state: 'pending' | 'sent' | 'done' | 'unknown' | 'parked'
  marker: string
  generation?: number
  phase?: Phase
  target?: string
  remoteId?: string
  url?: string
  payloadDigest?: string
  attempts?: number
  reason?: string
}

export interface PhasePr {
  phase: Phase
  iteration: number
  number: number
  url: string
  headBranch: string
  targetBranch: string
  state: 'open' | 'closed' | 'merged'
  mergeCommit?: string
}

export interface PendingQuestion {
  id: string
  phase: Phase
  generation: number
  target: string
  commentId?: string
  publishedAt: string
  consumedAnswers: string[]
}

export interface JobRecord {
  id: string
  requestId: string
  generation: number
  phase: Phase
  promptDigest: string
  state: 'pending' | 'dispatching' | 'queued' | 'unknown' | 'completed' | 'cancelled'
  cursor?: number
  prompt?: string
  createdAt: string
}

export interface PendingObservation {
  key: string
  phase: Phase
  generation: number
  reason: 'intent' | 'comments' | 'question-answer' | 'phase-start' | 'reconcile'
}

export interface WorkItemRecord {
  workItemId: string
  bindingId: string
  issueNumber: number
  issueUrl: string
  sessionId: string
  workspaceId: string
  agentPreset: string
  phase?: Phase
  state: 'idle' | 'working' | 'waiting-owner' | 'review' | 'done' | 'attention'
  generation: number
  planIteration: number
  changeName?: string
  intent?: Phase
  managedLabels?: string[]
  processedRevisions: Record<string, string>
  consumedAnswers: string[]
  prs: PhasePr[]
  outbox: OutboxRecord[]
  pendingQuestion?: PendingQuestion
  job?: JobRecord
  pending?: PendingObservation
  lastCompletedJob?: string
  attentionReason?: string
  sessionHistory?: string[]
}

export interface PersistedState {
  version: 1
  bindings: Record<string, BindingState>
  items: Record<string, WorkItemRecord>
}

export function emptyState(): PersistedState {
  return { version: 1, bindings: {}, items: {} }
}

export interface StoreHooks {
  renameSync?: (from: string, to: string) => void
  writeFileSync?: (file: string, text: string) => void
  now?: () => string
}

const FORBIDDEN_KEYS =
  /^(?:body|commentbody|text|content|token|accesstoken|secret|password|authorization|privatekey|apikey)$/iu

function findForbidden(value: unknown, path: string[] = []): string | undefined {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const hit = findForbidden(entry, [...path, String(index)])
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.test(key)) return [...path, key].join('.')
    const hit = findForbidden(entry, [...path, key])
    if (hit !== undefined) return hit
  }
  return undefined
}

function assertState(value: unknown): asserts value is PersistedState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('openspec-issues: state is not an object')
  }
  const record = value as Record<string, unknown>
  if (record.version !== 1) {
    throw new Error('openspec-issues: unsupported state version')
  }
  if (
    typeof record.bindings !== 'object' ||
    record.bindings === null ||
    Array.isArray(record.bindings)
  ) {
    throw new Error('openspec-issues: state bindings are invalid')
  }
  if (typeof record.items !== 'object' || record.items === null || Array.isArray(record.items)) {
    throw new Error('openspec-issues: state items are invalid')
  }
  const forbidden = findForbidden(record.items)
  if (forbidden !== undefined) {
    throw new Error('openspec-issues: state contains a forbidden raw-content or secret field')
  }
}

const LOCKS_KEY = Symbol.for('dsh-studio.openspec-issues.store-locks.v1')

function lockTable(): Map<string, Promise<void>> {
  const host = globalThis as unknown as Record<symbol, Map<string, Promise<void>> | undefined>
  let locks = host[LOCKS_KEY]
  if (locks === undefined) {
    locks = new Map()
    host[LOCKS_KEY] = locks
  }
  return locks
}

export class StateStore {
  readonly #file: string
  readonly #hooks: StoreHooks

  constructor(file: string, hooks: StoreHooks = {}) {
    this.#file = file
    this.#hooks = hooks
  }

  get file(): string {
    return this.#file
  }

  read(): PersistedState {
    let text: string
    try {
      text = readFileSync(this.#file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
      throw new Error('openspec-issues: state file cannot be read')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('openspec-issues: state file is not valid JSON')
    }
    assertState(parsed)
    return parsed as PersistedState
  }

  update<T>(mutate: (state: PersistedState) => T): T {
    const state = structuredClone(this.read())
    const result = mutate(state)
    assertState(state)
    this.#write(state)
    return result
  }

  async withItemLock<T>(itemKey: string, run: () => Promise<T> | T): Promise<T> {
    const key = `${this.#file}\0${itemKey}`
    const lock = lockTable()
    const previous = lock.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.catch(() => undefined).then(() => current)
    lock.set(key, tail)
    await previous.catch(() => undefined)
    try {
      return await run()
    } finally {
      release()
      if (lock.get(key) === tail) {
        void tail.finally(() => {
          if (lock.get(key) === tail) lock.delete(key)
        })
      }
    }
  }

  #write(state: PersistedState): void {
    mkdirSync(dirname(this.#file), { recursive: true })
    const text = `${JSON.stringify(state, null, 2)}\n`
    const temporary = `${this.#file}.${process.pid}.${randomUUID()}.tmp`
    const write = this.#hooks.writeFileSync ?? ((file, data) => writeFileSync(file, data, 'utf8'))
    const rename = this.#hooks.renameSync ?? nodeRenameSync
    try {
      write(temporary, text)
      rename(temporary, this.#file)
    } catch (error) {
      try {
        unlinkSync(temporary)
      } catch {
        // The previous durable file is still authoritative.
      }
      throw error
    }
  }
}
