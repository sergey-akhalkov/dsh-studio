/** Versioned non-secret plugin settings replicated through the cluster Raft log. */
import type {
  LogEntry,
  OwnerAuthorityConfig,
  OwnerProof,
  OwnerProofBinding,
  OwnerProofVerifier,
  OwnerTrustState,
} from '@dsh-studio/mesh-core'
import {
  consumeOwnerProof,
  isRecord,
  ownerPayloadHash,
  verifyOwnerProofAtApply,
} from '@dsh-studio/mesh-core'
import { ClusterError } from './cluster.js'

export interface PluginSettingsEntry<T = unknown> {
  readonly namespace: string
  readonly schemaVersion: number
  readonly value: T
  readonly revision: number
  readonly updatedAt: number
  readonly updatedBy: string
  readonly proofId: string
}

export interface PluginSettingsState {
  readonly schema: 1
  readonly entries: Readonly<Record<string, PluginSettingsEntry>>
}

export interface PluginSettingsUpdateSubject {
  readonly namespace: string
  readonly schemaVersion: number
  readonly value: unknown
  readonly expectedRevision: number
}

export interface PluginSettingsReplicatedCommand extends PluginSettingsUpdateSubject {
  readonly type: 'plugin.settings.update'
  readonly id: string
  readonly clusterId: string
  readonly actorNodeId: string
  readonly at: number
  readonly proof: OwnerProof
}

export interface PluginSettingsCarrier {
  readonly ownerTrust: OwnerTrustState
  readonly pluginSettings?: PluginSettingsState
}

const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_SETTINGS_BYTES = 256 * 1024
const MAX_DEPTH = 32
const SECRET_KEY_PATTERN =
  /(secret|password|passwd|token|apikey|privatekey|credential|cookie|authorization|bearer|accesskey)/
const LOCAL_KEY_PATTERN = /(path|dir|directory|port|socket|hostname|machineid|root)/
const ABSOLUTE_PATH_PATTERN = /^(?:[A-Za-z]:[\\/]|\\\\|\/|file:\/\/|~[\\/])/
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /(?:^|\s)Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:sk|pk)-[A-Za-z0-9_-]{8,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{8,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/,
  /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]*@/,
]

export function initialPluginSettingsState(): PluginSettingsState {
  return { schema: 1, entries: {} }
}

export function isPluginSettingsNamespace(value: unknown): value is string {
  return typeof value === 'string' && NAMESPACE_PATTERN.test(value)
}

function invalid(message: string): ClusterError {
  return new ClusterError('invalid-request', message)
}

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '')
}

function assertSafeString(value: string, path: string): void {
  if (ABSOLUTE_PATH_PATTERN.test(value)) {
    throw invalid(`plugin setting ${path} must not contain a machine-local path`)
  }
  if (SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value))) {
    throw invalid(`plugin setting ${path} must not contain credential material`)
  }
}

function assertSafeValue(value: unknown, path: string, depth: number, seen: WeakSet<object>): void {
  if (depth > MAX_DEPTH) throw invalid(`plugin setting ${path} is nested too deeply`)
  if (value === null || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw invalid(`plugin setting ${path} must be a finite JSON number`)
    return
  }
  if (typeof value === 'string') {
    assertSafeString(value, path)
    return
  }
  if (typeof value !== 'object') {
    throw invalid(`plugin setting ${path} is not a JSON value`)
  }
  if (seen.has(value)) throw invalid(`plugin setting ${path} contains a cycle`)
  seen.add(value)
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      assertSafeValue(value[index], `${path}[${index}]`, depth + 1, seen)
    }
    seen.delete(value)
    return
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw invalid(`plugin setting ${path} must be a plain JSON object`)
  }
  for (const [key, child] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128) {
      throw invalid(`plugin setting ${path} contains an invalid field name`)
    }
    const fieldPath = `${path}.${key}`
    const normalized = normalizedKey(key)
    if (SECRET_KEY_PATTERN.test(normalized)) {
      throw invalid(`plugin setting ${fieldPath} is a credential field and cannot be replicated`)
    }
    if (LOCAL_KEY_PATTERN.test(normalized)) {
      throw invalid(`plugin setting ${fieldPath} is machine-local and cannot be replicated`)
    }
    assertSafeValue(child, fieldPath, depth + 1, seen)
  }
  seen.delete(value)
}

export function validatePluginSettingsUpdate(
  namespace: string,
  schemaVersion: number,
  value: unknown,
  expectedRevision?: number,
): void {
  if (!isPluginSettingsNamespace(namespace)) {
    throw invalid('plugin settings namespace must use lowercase letters, digits and hyphens')
  }
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw invalid('plugin settings schemaVersion must be a positive integer')
  }
  if (
    expectedRevision !== undefined &&
    (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
  ) {
    throw invalid('plugin settings expectedRevision must be a non-negative integer')
  }
  if (!isRecord(value)) {
    throw invalid('plugin settings value must be a complete JSON object')
  }
  try {
    assertSafeValue(value, 'value', 0, new WeakSet())
    const encoded = JSON.stringify(value)
    if (encoded === undefined) throw invalid('plugin settings value must be a JSON object')
    if (Buffer.byteLength(encoded, 'utf8') > MAX_SETTINGS_BYTES) {
      throw invalid('plugin settings value exceeds the maximum size')
    }
  } catch (error) {
    if (error instanceof ClusterError) throw error
    throw invalid('plugin settings value must be serializable JSON')
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function pluginSettingsProofBinding(
  clusterId: string,
  subject: PluginSettingsUpdateSubject,
  actorNodeId: string,
): OwnerProofBinding {
  return {
    action: 'hindsight.settings.update',
    targetNode: actorNodeId,
    payloadHash: ownerPayloadHash({
      clusterId,
      kind: 'hindsight.settings.update',
      actorNodeId,
      namespace: subject.namespace,
      schemaVersion: subject.schemaVersion,
      value: subject.value,
      expectedRevision: subject.expectedRevision,
    }),
  }
}

/** Binding for the initialization proof's authorized settings transition. */
export function pluginInitializationSettingsProofBinding(
  clusterId: string,
  subject: PluginSettingsUpdateSubject,
  actorNodeId: string,
  nonce: string,
): OwnerProofBinding {
  const innerPayloadHash = ownerPayloadHash({
    kind: 'hindsight.initialize',
    clusterId,
    targetNode: actorNodeId,
    settings: subject.value,
    expectedRevision: subject.expectedRevision,
  })
  return {
    action: 'hindsight.initialize',
    targetNode: actorNodeId,
    payloadHash: ownerPayloadHash({
      clusterId,
      action: 'hindsight.initialize',
      targetNode: actorNodeId,
      revision: subject.expectedRevision,
      nonce,
      payloadHash: innerPayloadHash,
    }),
  }
}

function proofShape(value: unknown): value is OwnerProof {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.proofId === 'string' &&
    typeof value.nonce === 'string' &&
    typeof value.credentialId === 'string' &&
    typeof value.action === 'string' &&
    typeof value.targetNode === 'string' &&
    typeof value.payloadHash === 'string' &&
    typeof value.issuedAt === 'number' &&
    typeof value.expiresAt === 'number' &&
    typeof value.userVerified === 'boolean' &&
    typeof value.signature === 'string'
  )
}

export async function applyPluginSettingsCommand<T extends PluginSettingsCarrier>(
  state: T,
  _entry: Pick<LogEntry, 'index' | 'term' | 'command'>,
  commandInput: unknown,
  config: OwnerAuthorityConfig,
  verifier: OwnerProofVerifier,
): Promise<T> {
  if (!isRecord(commandInput) || commandInput.type !== 'plugin.settings.update') return state
  const command = commandInput as unknown as Record<string, unknown>
  if (
    typeof command.id !== 'string' ||
    command.id.trim() === '' ||
    command.clusterId !== config.clusterId ||
    typeof command.actorNodeId !== 'string' ||
    command.actorNodeId.trim() === '' ||
    command.actorNodeId.length > 128 ||
    typeof command.at !== 'number' ||
    !Number.isFinite(command.at) ||
    command.at < 0 ||
    !proofShape(command.proof)
  ) {
    return state
  }
  const subject: PluginSettingsUpdateSubject = {
    namespace: command.namespace as string,
    schemaVersion: command.schemaVersion as number,
    value: command.value,
    expectedRevision: command.expectedRevision as number,
  }
  try {
    validatePluginSettingsUpdate(
      subject.namespace,
      subject.schemaVersion,
      subject.value,
      subject.expectedRevision,
    )
  } catch {
    return state
  }
  const settings = state.pluginSettings ?? initialPluginSettingsState()
  const current = settings.entries[subject.namespace]
  const currentRevision = current?.revision ?? 0
  if (subject.expectedRevision !== currentRevision) return state

  const proof = command.proof
  const binding =
    proof.action === 'hindsight.initialize'
      ? pluginInitializationSettingsProofBinding(
          config.clusterId,
          subject,
          command.actorNodeId,
          proof.nonce,
        )
      : pluginSettingsProofBinding(config.clusterId, subject, command.actorNodeId)
  try {
    await verifyOwnerProofAtApply(proof, binding, state.ownerTrust, config, verifier)
  } catch {
    return state
  }
  let ownerTrust: OwnerTrustState
  try {
    ownerTrust = consumeOwnerProof(state.ownerTrust, proof.proofId)
  } catch {
    return state
  }
  const nextEntry: PluginSettingsEntry = {
    namespace: subject.namespace,
    schemaVersion: subject.schemaVersion,
    value: cloneJson(subject.value),
    revision: currentRevision + 1,
    updatedAt: command.at,
    updatedBy: command.actorNodeId,
    proofId: proof.proofId,
  }
  return {
    ...state,
    ownerTrust,
    pluginSettings: {
      schema: 1,
      entries: { ...settings.entries, [subject.namespace]: nextEntry },
    },
  }
}
