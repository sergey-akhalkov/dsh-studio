/**
 * Shared owner-device trust and proof verification primitives.
 *
 * This module stores public keys and consumes proof ids only. It never holds
 * an owner private key and exposes no signing function: registration and
 * assertions come from a platform or hardware authenticator through the
 * injected verifier.
 */
import { createHash } from 'node:crypto'
import {
  type MeshAuthorizationPolicy,
  type PolicyResult,
  policyFailure,
  policyOk,
} from './policy.js'

export class OwnerAuthorityError extends Error {
  override readonly name = 'OwnerAuthorityError'

  constructor(
    readonly code: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

export type NodeRole = 'voter' | 'worker' | 'both'

export interface OwnerEnrollmentContext {
  readonly hasOwnerUi: boolean
  readonly nodeRole: NodeRole
}

export interface OwnerAuthorityConfig {
  readonly clusterId: string
  readonly rpId: string
  readonly origin: string
}

export interface OwnerDeviceRegistration {
  readonly credentialId: string
  readonly publicKey: string
  readonly rpId: string
  readonly origin: string
  readonly userVerified: boolean
  readonly label?: string
}

export interface OwnerDeviceRecord {
  readonly credentialId: string
  readonly publicKey: string
  readonly rpId: string
  readonly origin: string
  readonly label?: string
  readonly addedAt: number
}

export interface OwnerTrustState {
  readonly clusterId: string
  readonly configured: boolean
  readonly revision: number
  readonly ownerDevices: readonly OwnerDeviceRecord[]
  readonly consumedProofIds: readonly string[]
}

export interface OwnerProofBinding {
  readonly action: string
  readonly targetNode: string
  readonly payloadHash: string
  readonly requestId?: string
  readonly taskId?: string
  readonly sessionId?: string
  readonly toolCallId?: string
  readonly leaderTerm?: number
  readonly leaderEpoch?: number
}

export interface OwnerProof extends OwnerProofBinding {
  readonly version: 1
  readonly proofId: string
  readonly nonce: string
  readonly credentialId: string
  readonly issuedAt: number
  readonly expiresAt: number
  readonly userVerified: boolean
  readonly signature: string
}

export interface OwnerProofVerifier {
  verify(
    proof: OwnerProof,
    message: string,
    device: OwnerDeviceRecord,
    config: OwnerAuthorityConfig,
  ): boolean | Promise<boolean>
}

export interface OwnerTrustCommand {
  readonly clusterId: string
  readonly kind: 'owner.add' | 'owner.remove'
  readonly targetNode: string
  readonly device?: OwnerDeviceRegistration
  readonly credentialId?: string
  readonly proof?: OwnerProof
}

export interface OwnerPolicyOptions<TCommand> {
  readonly config: OwnerAuthorityConfig
  readonly verifier: OwnerProofVerifier
  readonly proofOf: (command: TCommand) => OwnerProof | undefined
  readonly bindingOf: (command: TCommand, state: OwnerTrustState) => OwnerProofBinding
}

const OPTIONAL_BINDING_FIELDS = [
  'requestId',
  'taskId',
  'sessionId',
  'toolCallId',
  'leaderTerm',
  'leaderEpoch',
] as const

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new OwnerAuthorityError('invalid-config', `${field} is required`)
  }
  return value
}

function assertConfig(config: OwnerAuthorityConfig): void {
  requireText(config.clusterId, 'owner authority clusterId')
  requireText(config.rpId, 'owner authority rpId')
  requireText(config.origin, 'owner authority origin')
}

function assertStateCluster(state: OwnerTrustState, config: OwnerAuthorityConfig): void {
  if (state.clusterId !== config.clusterId) {
    throw new OwnerAuthorityError('cluster-mismatch', 'owner trust belongs to another cluster')
  }
}

function validateRegistration(
  registration: OwnerDeviceRegistration,
  config: OwnerAuthorityConfig,
): void {
  requireText(registration.credentialId, 'owner credentialId')
  requireText(registration.publicKey, 'owner publicKey')
  requireText(registration.rpId, 'owner rpId')
  requireText(registration.origin, 'owner origin')
  if (!registration.userVerified) {
    throw new OwnerAuthorityError(
      'user-verification-required',
      'owner-device enrollment requires human user verification',
    )
  }
  if (registration.rpId !== config.rpId || registration.origin !== config.origin) {
    throw new OwnerAuthorityError(
      'origin-mismatch',
      'owner device is bound to another relying-party origin',
    )
  }
}

function recordOf(registration: OwnerDeviceRegistration, addedAt: number): OwnerDeviceRecord {
  const label = registration.label?.trim()
  return {
    credentialId: registration.credentialId,
    publicKey: registration.publicKey,
    rpId: registration.rpId,
    origin: registration.origin,
    ...(label === undefined || label === '' ? {} : { label }),
    addedAt,
  }
}

export function emptyOwnerTrustState(clusterId: string): OwnerTrustState {
  requireText(clusterId, 'clusterId')
  return {
    clusterId,
    configured: false,
    revision: 0,
    ownerDevices: [],
    consumedProofIds: [],
  }
}

/**
 * Establish the first trusted owner device. This is the only local bootstrap
 * path and requires both an unconfigured node and explicit local confirmation.
 */
export function bootstrapOwnerTrust(
  state: OwnerTrustState,
  config: OwnerAuthorityConfig,
  registration: OwnerDeviceRegistration,
  context: OwnerEnrollmentContext,
  options: { readonly localConfirmation: boolean; readonly now: number },
): OwnerTrustState {
  assertConfig(config)
  assertStateCluster(state, config)
  if (state.configured) {
    throw new OwnerAuthorityError(
      'already-configured',
      'a configured cluster cannot bootstrap another first owner device',
    )
  }
  if (!options.localConfirmation) {
    throw new OwnerAuthorityError(
      'local-confirmation-required',
      'first owner enrollment requires explicit local confirmation',
    )
  }
  if (!context.hasOwnerUi) {
    throw new OwnerAuthorityError(
      'owner-ui-required',
      'headless, unattended and helper-only nodes hold no owner signing authority',
    )
  }
  if (!Number.isFinite(options.now)) {
    throw new OwnerAuthorityError('invalid-proof', 'bootstrap time is invalid')
  }
  validateRegistration(registration, config)
  return {
    clusterId: state.clusterId,
    configured: true,
    revision: 1,
    ownerDevices: [recordOf(registration, options.now)],
    consumedProofIds: [],
  }
}

function stableValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (Array.isArray(value)) return value.map(stableValue)
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const entries = Object.entries(record)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
    return Object.fromEntries(entries.map(([key, item]) => [key, stableValue(item)]))
  }
  throw new OwnerAuthorityError('invalid-payload', 'owner payload is not JSON-serializable')
}

export function ownerPayloadHash(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(payload)))
    .digest('hex')
}

export function ownerTrustCommandBinding(
  command: Pick<OwnerTrustCommand, 'clusterId' | 'kind' | 'targetNode' | 'device' | 'credentialId'>,
): OwnerProofBinding {
  requireText(command.clusterId, 'clusterId')
  requireText(command.targetNode, 'targetNode')
  if (command.kind === 'owner.add') {
    if (command.device === undefined) {
      throw new OwnerAuthorityError('invalid-command', 'owner.add requires a device registration')
    }
    return {
      action: command.kind,
      targetNode: command.targetNode,
      payloadHash: ownerPayloadHash({
        clusterId: command.clusterId,
        device: command.device,
        kind: command.kind,
      }),
    }
  }
  if (command.kind === 'owner.remove') {
    requireText(command.credentialId, 'credentialId')
    return {
      action: command.kind,
      targetNode: command.targetNode,
      payloadHash: ownerPayloadHash({
        clusterId: command.clusterId,
        credentialId: command.credentialId,
        kind: command.kind,
      }),
    }
  }
  throw new OwnerAuthorityError('invalid-command', 'unsupported owner-trust command')
}

export function canonicalOwnerProofMessage(proof: OwnerProof): string {
  return [
    'dsh-owner-proof-v1',
    String(proof.version),
    proof.proofId,
    proof.nonce,
    proof.credentialId,
    proof.action,
    proof.targetNode,
    proof.payloadHash,
    proof.requestId ?? '',
    proof.taskId ?? '',
    proof.sessionId ?? '',
    proof.toolCallId ?? '',
    proof.leaderTerm === undefined ? '' : String(proof.leaderTerm),
    proof.leaderEpoch === undefined ? '' : String(proof.leaderEpoch),
    String(proof.issuedAt),
    String(proof.expiresAt),
    proof.userVerified ? '1' : '0',
  ].join('\n')
}

function checkBinding(proof: OwnerProof, binding: OwnerProofBinding): void {
  if (
    proof.action !== binding.action ||
    proof.targetNode !== binding.targetNode ||
    proof.payloadHash !== binding.payloadHash
  ) {
    throw new OwnerAuthorityError('binding-mismatch', 'owner proof is for another command')
  }
  for (const field of OPTIONAL_BINDING_FIELDS) {
    if (proof[field] !== binding[field]) {
      throw new OwnerAuthorityError('binding-mismatch', `owner proof ${field} does not match`)
    }
  }
}

async function verifyOwnerProof(
  proof: OwnerProof,
  binding: OwnerProofBinding,
  state: OwnerTrustState,
  config: OwnerAuthorityConfig,
  verifier: OwnerProofVerifier,
  now: number | undefined,
): Promise<void> {
  assertConfig(config)
  assertStateCluster(state, config)
  if (!state.configured) {
    throw new OwnerAuthorityError('unconfigured', 'owner trust is not configured')
  }
  if (proof.version !== 1) {
    throw new OwnerAuthorityError('unsupported-proof', 'owner proof version is unsupported')
  }
  requireText(proof.proofId, 'proofId')
  requireText(proof.nonce, 'nonce')
  requireText(proof.credentialId, 'credentialId')
  requireText(proof.signature, 'signature')
  if (!Number.isFinite(proof.issuedAt) || !Number.isFinite(proof.expiresAt)) {
    throw new OwnerAuthorityError('invalid-proof', 'owner proof timestamps are invalid')
  }
  if (proof.expiresAt <= proof.issuedAt) {
    throw new OwnerAuthorityError('invalid-proof', 'owner proof expiry precedes issue time')
  }
  if (!proof.userVerified) {
    throw new OwnerAuthorityError(
      'user-verification-required',
      'owner proof requires human user verification',
    )
  }
  checkBinding(proof, binding)
  if (state.consumedProofIds.includes(proof.proofId)) {
    throw new OwnerAuthorityError('proof-replayed', 'owner proof was already consumed')
  }
  const device = state.ownerDevices.find((item) => item.credentialId === proof.credentialId)
  if (device === undefined) {
    throw new OwnerAuthorityError('unknown-owner-device', 'owner device is not trusted')
  }
  if (device.rpId !== config.rpId || device.origin !== config.origin) {
    throw new OwnerAuthorityError(
      'origin-mismatch',
      'owner device is bound to another relying-party origin',
    )
  }
  if (now !== undefined) {
    if (!Number.isFinite(now)) {
      throw new OwnerAuthorityError('invalid-proof', 'ingress time is invalid')
    }
    if (now < proof.issuedAt) {
      throw new OwnerAuthorityError('proof-not-yet-valid', 'owner proof is not valid yet')
    }
    if (now > proof.expiresAt) {
      throw new OwnerAuthorityError('proof-expired', 'owner proof has expired')
    }
  }
  const valid = await verifier.verify(proof, canonicalOwnerProofMessage(proof), device, config)
  if (!valid) {
    throw new OwnerAuthorityError('invalid-proof', 'owner proof signature is invalid')
  }
}

export async function verifyOwnerProofAtIngress(
  proof: OwnerProof,
  binding: OwnerProofBinding,
  state: OwnerTrustState,
  config: OwnerAuthorityConfig,
  verifier: OwnerProofVerifier,
  now: number,
): Promise<void> {
  await verifyOwnerProof(proof, binding, state, config, verifier, now)
}

/** Deterministic apply-time verification; intentionally has no wall-clock input. */
export async function verifyOwnerProofAtApply(
  proof: OwnerProof,
  binding: OwnerProofBinding,
  stateAtLog: OwnerTrustState,
  config: OwnerAuthorityConfig,
  verifier: OwnerProofVerifier,
): Promise<void> {
  await verifyOwnerProof(proof, binding, stateAtLog, config, verifier, undefined)
}

export function consumeOwnerProof(state: OwnerTrustState, proofId: string): OwnerTrustState {
  requireText(proofId, 'proofId')
  if (state.consumedProofIds.includes(proofId)) {
    throw new OwnerAuthorityError('proof-replayed', 'owner proof was already consumed')
  }
  return {
    ...state,
    consumedProofIds: [...state.consumedProofIds, proofId],
  }
}

export async function applyOwnerTrustCommand(
  state: OwnerTrustState,
  command: OwnerTrustCommand,
  config: OwnerAuthorityConfig,
  verifier: OwnerProofVerifier,
): Promise<OwnerTrustState> {
  assertConfig(config)
  assertStateCluster(state, config)
  if (command.clusterId !== config.clusterId) {
    throw new OwnerAuthorityError('cluster-mismatch', 'owner-trust command targets another cluster')
  }
  const proof = command.proof
  if (proof === undefined) {
    throw new OwnerAuthorityError('owner-proof-required', 'owner-trust change requires owner proof')
  }
  const binding = ownerTrustCommandBinding(command)
  await verifyOwnerProofAtApply(proof, binding, state, config, verifier)

  let ownerDevices: readonly OwnerDeviceRecord[]
  if (command.kind === 'owner.add') {
    const registration = command.device
    if (registration === undefined) {
      throw new OwnerAuthorityError('invalid-command', 'owner.add requires a device registration')
    }
    validateRegistration(registration, config)
    if (state.ownerDevices.some((device) => device.credentialId === registration.credentialId)) {
      throw new OwnerAuthorityError('owner-device-exists', 'owner device is already trusted')
    }
    ownerDevices = [...state.ownerDevices, recordOf(registration, proof.issuedAt)]
  } else if (command.kind === 'owner.remove') {
    const credentialId = requireText(command.credentialId, 'credentialId')
    if (!state.ownerDevices.some((device) => device.credentialId === credentialId)) {
      throw new OwnerAuthorityError('unknown-owner-device', 'owner device is not trusted')
    }
    ownerDevices = state.ownerDevices.filter((device) => device.credentialId !== credentialId)
  } else {
    throw new OwnerAuthorityError('invalid-command', 'unsupported owner-trust command')
  }

  return {
    ...state,
    revision: state.revision + 1,
    ownerDevices,
    consumedProofIds: [...state.consumedProofIds, proof.proofId],
  }
}

function failureFrom(error: unknown): PolicyResult {
  if (error instanceof OwnerAuthorityError) return policyFailure(error.code, error.message)
  return policyFailure('owner-authority-error', 'owner authority check failed')
}

export class OwnerAuthorityPolicy<TCommand>
  implements MeshAuthorizationPolicy<TCommand, OwnerTrustState>
{
  readonly name = 'remote-agents-owner'

  constructor(private readonly options: OwnerPolicyOptions<TCommand>) {}

  async authorizeIngress(
    command: TCommand,
    state: OwnerTrustState,
    now: number,
  ): Promise<PolicyResult> {
    const proof = this.options.proofOf(command)
    if (proof === undefined) {
      return policyFailure('owner-proof-required', 'owner-device proof is required')
    }
    try {
      await verifyOwnerProofAtIngress(
        proof,
        this.options.bindingOf(command, state),
        state,
        this.options.config,
        this.options.verifier,
        now,
      )
      return policyOk()
    } catch (error) {
      return failureFrom(error)
    }
  }

  async authorizeApply(command: TCommand, state: OwnerTrustState): Promise<PolicyResult> {
    const proof = this.options.proofOf(command)
    if (proof === undefined) {
      return policyFailure('owner-proof-required', 'owner-device proof is required')
    }
    try {
      await verifyOwnerProofAtApply(
        proof,
        this.options.bindingOf(command, state),
        state,
        this.options.config,
        this.options.verifier,
      )
      return policyOk()
    } catch (error) {
      return failureFrom(error)
    }
  }
}
