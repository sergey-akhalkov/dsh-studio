import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  renameSync as nodeRenameSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { BindingIdentity } from './config.js'
import type { Phase } from './workflow-types.js'

export interface BindingState {
  cursor?: string
  lastScanAt?: string
  lastFullSweepAt?: string
  backoffUntil?: string
  backoffMs?: number
  lastError?: string
  identity?: BindingIdentity
  actor?: string
}

export interface OutboxRecord {
  id: string
  kind: 'comment' | 'artifact' | 'pr' | 'label' | 'question'
  state: 'pending' | 'sent' | 'done' | 'unknown' | 'parked'
  marker: string
  generation?: number
  phase?: Phase
  target?: string
  name?: string
  mediaType?: string
  remoteId?: string
  url?: string
  payloadDigest?: string
  publishedAt?: string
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
  mergeConfirmed?: boolean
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

export interface PublicationEvidence {
  jobId: string
  generation: number
  phase: Phase
  summaryDigest?: string
  prNumber?: number
}

export interface WorkItemRecord {
  workItemId: string
  bindingId: string
  issueNumber: number
  issueUrl: string
  sessionId: string
  sessionConfirmed?: boolean
  workspaceId: string
  assignedNodeId?: string
  assignedWorkspaceId?: string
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
  answeredQuestionIds?: string[]
  reviewed?: boolean
  publicationEvidence?: PublicationEvidence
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

function invalid(reason: string): never {
  throw new Error(`openspec-issues: invalid state (${reason})`)
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    invalid(`${label} is not an object`)
  return value as Record<string, unknown>
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const known = new Set(allowed)
  if (Object.keys(value).some((key) => !known.has(key))) invalid(`${label} has an unknown field`)
}

function requiredString(value: Record<string, unknown>, key: string, label: string): string {
  const field = value[key]
  if (typeof field !== 'string' || field === '')
    invalid(`${label}.${key} is not a non-empty string`)
  return field
}

function optionalString(value: Record<string, unknown>, key: string, label: string): void {
  if (value[key] !== undefined && typeof value[key] !== 'string')
    invalid(`${label}.${key} is not a string`)
}

function nonNegativeInteger(value: Record<string, unknown>, key: string, label: string): number {
  const field = value[key]
  if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) {
    invalid(`${label}.${key} is not a non-negative integer`)
  }
  return field
}

function optionalInteger(value: Record<string, unknown>, key: string, label: string): void {
  if (value[key] !== undefined) nonNegativeInteger(value, key, label)
}

const PHASES = new Set(['explore', 'propose', 'apply', 'archive'])
const ITEM_STATES = new Set(['idle', 'working', 'waiting-owner', 'review', 'done', 'attention'])
const PR_STATES = new Set(['open', 'closed', 'merged'])
const OUTBOX_KINDS = new Set(['comment', 'artifact', 'pr', 'label', 'question'])
const OUTBOX_STATES = new Set(['pending', 'sent', 'done', 'unknown', 'parked'])
const JOB_STATES = new Set([
  'pending',
  'dispatching',
  'queued',
  'unknown',
  'completed',
  'cancelled',
])
const OBSERVATION_REASONS = new Set([
  'intent',
  'comments',
  'question-answer',
  'phase-start',
  'reconcile',
])

function phaseOf(value: unknown, label: string): void {
  if (typeof value !== 'string' || !PHASES.has(value)) invalid(`${label} is not a phase`)
}

function oneOf(value: unknown, allowed: ReadonlySet<string>, label: string): void {
  if (typeof value !== 'string' || !allowed.has(value)) invalid(label)
}

function validateOutbox(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(
    record,
    [
      'id',
      'kind',
      'state',
      'marker',
      'generation',
      'phase',
      'target',
      'name',
      'mediaType',
      'remoteId',
      'url',
      'payloadDigest',
      'publishedAt',
      'attempts',
      'reason',
    ],
    label,
  )
  requiredString(record, 'id', label)
  requiredString(record, 'marker', label)
  oneOf(record.kind, OUTBOX_KINDS, `${label}.kind`)
  oneOf(record.state, OUTBOX_STATES, `${label}.state`)
  optionalInteger(record, 'generation', label)
  optionalInteger(record, 'attempts', label)
  if (record.phase !== undefined) phaseOf(record.phase, `${label}.phase`)
  for (const key of [
    'target',
    'name',
    'mediaType',
    'remoteId',
    'url',
    'payloadDigest',
    'publishedAt',
    'reason',
  ])
    optionalString(record, key, label)
}

function validatePr(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(
    record,
    [
      'phase',
      'iteration',
      'number',
      'url',
      'headBranch',
      'targetBranch',
      'state',
      'mergeCommit',
      'mergeConfirmed',
    ],
    label,
  )
  phaseOf(record.phase, `${label}.phase`)
  nonNegativeInteger(record, 'iteration', label)
  nonNegativeInteger(record, 'number', label)
  requiredString(record, 'url', label)
  requiredString(record, 'headBranch', label)
  requiredString(record, 'targetBranch', label)
  oneOf(record.state, PR_STATES, `${label}.state`)
  optionalString(record, 'mergeCommit', label)
  if (record.mergeConfirmed !== undefined && typeof record.mergeConfirmed !== 'boolean') {
    invalid(`${label}.mergeConfirmed`)
  }
}

function validateQuestion(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(
    record,
    ['id', 'phase', 'generation', 'target', 'commentId', 'publishedAt', 'consumedAnswers'],
    label,
  )
  requiredString(record, 'id', label)
  phaseOf(record.phase, `${label}.phase`)
  nonNegativeInteger(record, 'generation', label)
  requiredString(record, 'target', label)
  requiredString(record, 'publishedAt', label)
  optionalString(record, 'commentId', label)
  if (
    !Array.isArray(record.consumedAnswers) ||
    record.consumedAnswers.some((entry) => typeof entry !== 'string')
  ) {
    invalid(`${label}.consumedAnswers`)
  }
}

function validatePublicationEvidence(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(record, ['jobId', 'generation', 'phase', 'summaryDigest', 'prNumber'], label)
  requiredString(record, 'jobId', label)
  nonNegativeInteger(record, 'generation', label)
  phaseOf(record.phase, `${label}.phase`)
  optionalString(record, 'summaryDigest', label)
  if (record.prNumber !== undefined) {
    nonNegativeInteger(record, 'prNumber', label)
    if ((record.prNumber as number) < 1) invalid(`${label}.prNumber must be positive`)
  }
}

function validateJob(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(
    record,
    [
      'id',
      'requestId',
      'generation',
      'phase',
      'promptDigest',
      'state',
      'cursor',
      'prompt',
      'createdAt',
    ],
    label,
  )
  requiredString(record, 'id', label)
  requiredString(record, 'requestId', label)
  nonNegativeInteger(record, 'generation', label)
  phaseOf(record.phase, `${label}.phase`)
  requiredString(record, 'promptDigest', label)
  requiredString(record, 'createdAt', label)
  oneOf(record.state, JOB_STATES, `${label}.state`)
  optionalInteger(record, 'cursor', label)
  optionalString(record, 'prompt', label)
}

function validatePending(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(record, ['key', 'phase', 'generation', 'reason'], label)
  requiredString(record, 'key', label)
  phaseOf(record.phase, `${label}.phase`)
  nonNegativeInteger(record, 'generation', label)
  oneOf(record.reason, OBSERVATION_REASONS, `${label}.reason`)
}

function validateBindingState(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(
    record,
    [
      'cursor',
      'lastScanAt',
      'lastFullSweepAt',
      'backoffUntil',
      'backoffMs',
      'lastError',
      'identity',
      'actor',
    ],
    label,
  )
  for (const key of ['cursor', 'lastScanAt', 'lastFullSweepAt', 'backoffUntil', 'lastError']) {
    optionalString(record, key, label)
  }
  optionalInteger(record, 'backoffMs', label)
  if (
    record.actor !== undefined &&
    (typeof record.actor !== 'string' || record.actor.trim() === '')
  ) {
    invalid(`${label}.actor`)
  }
  if (record.identity !== undefined) {
    const identity = object(record.identity, `${label}.identity`)
    onlyKeys(
      identity,
      ['id', 'provider', 'server', 'scope', 'nodeId', 'workspaceId', 'targetBranch', 'agentPreset'],
      `${label}.identity`,
    )
    requiredString(identity, 'id', `${label}.identity`)
    const provider = requiredString(identity, 'provider', `${label}.identity`)
    if (provider !== 'github' && provider !== 'onedev') {
      invalid(`${label}.identity.provider`)
    }
    for (const key of ['server', 'scope', 'nodeId', 'workspaceId', 'targetBranch', 'agentPreset']) {
      requiredString(identity, key, `${label}.identity`)
    }
  }
}

function validateItem(value: unknown, label: string): void {
  const record = object(value, label)
  onlyKeys(
    record,
    [
      'workItemId',
      'bindingId',
      'issueNumber',
      'issueUrl',
      'sessionId',
      'sessionConfirmed',
      'workspaceId',
      'assignedNodeId',
      'assignedWorkspaceId',
      'agentPreset',
      'phase',
      'state',
      'generation',
      'planIteration',
      'changeName',
      'intent',
      'managedLabels',
      'processedRevisions',
      'consumedAnswers',
      'prs',
      'outbox',
      'pendingQuestion',
      'answeredQuestionIds',
      'reviewed',
      'publicationEvidence',
      'job',
      'pending',
      'lastCompletedJob',
      'attentionReason',
      'sessionHistory',
    ],
    label,
  )
  requiredString(record, 'workItemId', label)
  requiredString(record, 'bindingId', label)
  requiredString(record, 'issueUrl', label)
  requiredString(record, 'sessionId', label)
  if (record.sessionConfirmed !== undefined && typeof record.sessionConfirmed !== 'boolean') {
    invalid(`${label}.sessionConfirmed`)
  }
  requiredString(record, 'workspaceId', label)
  requiredString(record, 'agentPreset', label)
  nonNegativeInteger(record, 'issueNumber', label)
  if ((record.issueNumber as number) < 1) invalid(`${label}.issueNumber must be positive`)
  nonNegativeInteger(record, 'generation', label)
  nonNegativeInteger(record, 'planIteration', label)
  if (record.phase !== undefined) phaseOf(record.phase, `${label}.phase`)
  if (record.intent !== undefined) phaseOf(record.intent, `${label}.intent`)
  oneOf(record.state, ITEM_STATES, `${label}.state`)
  for (const key of [
    'changeName',
    'lastCompletedJob',
    'attentionReason',
    'assignedNodeId',
    'assignedWorkspaceId',
  ])
    optionalString(record, key, label)
  if (record.answeredQuestionIds !== undefined) {
    if (
      !Array.isArray(record.answeredQuestionIds) ||
      record.answeredQuestionIds.some((entry) => typeof entry !== 'string')
    ) {
      invalid(`${label}.answeredQuestionIds`)
    }
  }
  if (record.managedLabels !== undefined) {
    if (
      !Array.isArray(record.managedLabels) ||
      record.managedLabels.some((entry) => typeof entry !== 'string')
    ) {
      invalid(`${label}.managedLabels`)
    }
  }
  if (record.sessionHistory !== undefined) {
    if (
      !Array.isArray(record.sessionHistory) ||
      record.sessionHistory.some((entry) => typeof entry !== 'string')
    ) {
      invalid(`${label}.sessionHistory`)
    }
  }
  const processed = object(record.processedRevisions, `${label}.processedRevisions`)
  if (Object.values(processed).some((entry) => typeof entry !== 'string')) {
    invalid(`${label}.processedRevisions`)
  }
  if (
    !Array.isArray(record.consumedAnswers) ||
    record.consumedAnswers.some((entry) => typeof entry !== 'string')
  ) {
    invalid(`${label}.consumedAnswers`)
  }
  if (!Array.isArray(record.prs)) invalid(`${label}.prs`)
  for (const [index, entry] of record.prs.entries()) {
    validatePr(entry, `${label}.prs[${String(index)}]`)
  }
  if (!Array.isArray(record.outbox)) invalid(`${label}.outbox`)
  for (const [index, entry] of record.outbox.entries()) {
    validateOutbox(entry, `${label}.outbox[${String(index)}]`)
  }
  if (record.pendingQuestion !== undefined)
    validateQuestion(record.pendingQuestion, `${label}.pendingQuestion`)
  if (record.reviewed !== undefined && typeof record.reviewed !== 'boolean') {
    invalid(`${label}.reviewed`)
  }
  if (record.publicationEvidence !== undefined) {
    validatePublicationEvidence(record.publicationEvidence, `${label}.publicationEvidence`)
  }
  if (record.job !== undefined) validateJob(record.job, `${label}.job`)
  if (record.pending !== undefined) validatePending(record.pending, `${label}.pending`)
}

function assertState(value: unknown): asserts value is PersistedState {
  const record = object(value, 'root')
  onlyKeys(record, ['version', 'bindings', 'items'], 'root')
  if (record.version !== 1) {
    throw new Error('openspec-issues: unsupported state version')
  }
  const bindings = object(record.bindings, 'bindings')
  const items = object(record.items, 'items')
  if (findForbidden(record) !== undefined) {
    throw new Error('openspec-issues: state contains a forbidden raw-content or secret field')
  }
  for (const [key, entry] of Object.entries(bindings)) {
    if (key === '') invalid('binding key is empty')
    validateBindingState(entry, 'bindings entry')
    const identity = (entry as BindingState).identity
    if (identity !== undefined && identity.id !== key) {
      invalid('binding identity id does not match its key')
    }
  }
  for (const [key, entry] of Object.entries(items)) {
    if (key === '') invalid('item key is empty')
    validateItem(entry, 'items entry')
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
