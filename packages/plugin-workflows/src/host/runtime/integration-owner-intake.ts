import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import {
  type OwnerIntakeGateDecision,
  type OwnerIntakeObservation,
  OwnerIntakeRetry,
  type OwnerIntakeSubmitResult,
  ownerIntakeWorkspaceKey,
  type StoredOwnerIntakeRecord,
} from './owner-intake.js'
import {
  OwnerIntakeFileStorage,
  OwnerIntakeOwnershipBusyError,
  ownerIntakeStateFile,
} from './owner-intake-storage.js'

const DOMAIN = 'workflows/runtime/owner-intake/v1'
const VERSION = 1
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u

/** Storage wrapper that remembers whether the queue is owned by another live host. */
export class OwnershipTrackingOwnerIntakeFileStorage extends OwnerIntakeFileStorage {
  ownershipBusy = false

  override async load(): Promise<readonly StoredOwnerIntakeRecord[]> {
    try {
      const records = await super.load()
      this.ownershipBusy = false
      return records
    } catch (error) {
      if (error instanceof OwnerIntakeOwnershipBusyError) this.ownershipBusy = true
      throw error
    }
  }
}

/** Retry queue that remembers local overflow/unavailable poison outside records(). */
export class ObservedOwnerIntakeRetry extends OwnerIntakeRetry {
  private globalLocalBlock = false

  get hasGlobalLocalBlock(): boolean {
    return this.globalLocalBlock
  }

  override async submit(observation: OwnerIntakeObservation): Promise<OwnerIntakeSubmitResult> {
    const result = await super.submit(observation)
    if (
      !result.ok &&
      (result.reason === 'retry_queue_full' || result.reason === 'owner_intake_unavailable')
    ) {
      this.globalLocalBlock = true
    }
    return result
  }
}

export type ReadOnlyOwnerIntakeState =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'ok'; readonly records: readonly StoredOwnerIntakeRecord[] }

/**
 * Read and authenticate the durable owner-intake queue without taking queue
 * ownership. A concurrent live owner keeps its lock; this only observes what
 * that owner persisted so another host can fail closed on the same obligations.
 */
export async function readOwnerIntakeStateReadOnly(
  workspace: string,
  key: Buffer,
): Promise<ReadOnlyOwnerIntakeState> {
  if (!Buffer.isBuffer(key) || key.length < 32) return { kind: 'invalid' }
  let content: string
  try {
    content = await readFile(ownerIntakeStateFile(workspace), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'invalid' }
  }
  return parseOwnerIntakeState(content, workspace, key)
}

/** Immediate authenticated probe used before allowing a protected decision. */
export function readOwnerIntakeStateReadOnlySync(
  workspace: string,
  key: Buffer,
): ReadOnlyOwnerIntakeState {
  if (!Buffer.isBuffer(key) || key.length < 32) return { kind: 'invalid' }
  let content: string
  try {
    content = readFileSync(ownerIntakeStateFile(workspace), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'invalid' }
  }
  return parseOwnerIntakeState(content, workspace, key)
}

function parseOwnerIntakeState(
  content: string,
  workspace: string,
  key: Buffer,
): ReadOnlyOwnerIntakeState {
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    return { kind: 'invalid' }
  }
  if (
    !isPlainRecord(raw) ||
    !hasExactKeys(raw, ['v', 'workspaceId', 'records', 'payloads', 'hmac']) ||
    raw.v !== VERSION ||
    typeof raw.workspaceId !== 'string' ||
    ownerIntakeWorkspaceKey(raw.workspaceId) !== ownerIntakeWorkspaceKey(workspace) ||
    !Array.isArray(raw.records) ||
    !isPlainRecord(raw.payloads) ||
    typeof raw.hmac !== 'string' ||
    !HEX_SIGNATURE.test(raw.hmac)
  ) {
    return { kind: 'invalid' }
  }
  const signed = {
    v: raw.v,
    workspaceId: raw.workspaceId,
    records: raw.records,
    payloads: raw.payloads,
  }
  const expected = createHmac('sha256', key)
    .update(`${DOMAIN}\n${canonicalJson(signed)}`)
    .digest()
  const actual = Buffer.from(raw.hmac, 'hex')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { kind: 'invalid' }
  }
  const records: StoredOwnerIntakeRecord[] = []
  for (const record of raw.records) {
    if (!isPlainRecord(record)) return { kind: 'invalid' }
    const { eventId, scopeId, status, attempts, nextAttemptAt, lastError, conflictScopes } = record
    if (
      !isBoundedText(eventId) ||
      !isBoundedText(scopeId) ||
      (status !== 'pending' && status !== 'unresolved') ||
      typeof attempts !== 'number' ||
      !Number.isSafeInteger(attempts) ||
      attempts < 0 ||
      typeof nextAttemptAt !== 'number' ||
      !Number.isFinite(nextAttemptAt) ||
      (lastError !== undefined && !isBoundedText(lastError)) ||
      (conflictScopes !== undefined &&
        (!Array.isArray(conflictScopes) || !conflictScopes.every(isBoundedText)))
    ) {
      return { kind: 'invalid' }
    }
    records.push({
      eventId,
      scopeId,
      status,
      attempts,
      nextAttemptAt,
      ...(lastError === undefined ? {} : { lastError }),
      ...(conflictScopes === undefined ? {} : { conflictScopes }),
    })
  }
  return { kind: 'ok', records }
}

/** Gate decision for one session scope from a verified read-only queue snapshot. */
export function ownerIntakeReadOnlyDecision(
  state: ReadOnlyOwnerIntakeState,
  scopeId: string,
): OwnerIntakeGateDecision {
  if (state.kind === 'invalid') {
    return Object.freeze({
      allowed: false,
      reason: 'owner_intake_unavailable' as const,
      eventIds: Object.freeze([]),
      retryable: false,
    })
  }
  if (state.kind === 'missing') return Object.freeze({ allowed: true })
  const matched = state.records.filter(
    (record) => record.scopeId === scopeId || record.conflictScopes?.includes(scopeId) === true,
  )
  if (matched.length === 0) return Object.freeze({ allowed: true })
  const unresolved = matched.some((record) => record.status === 'unresolved')
  return Object.freeze({
    allowed: false,
    reason: unresolved ? ('owner_intake_unresolved' as const) : ('owner_intake_pending' as const),
    eventIds: Object.freeze(matched.map((record) => record.eventId)),
    retryable: !unresolved,
  })
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function isBoundedText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024
}
