/**
 * Independent per-PC node identity, pairing and trust state.
 *
 * Trust is committed only after both people confirm a matching short code for
 * an unexpired, single-use invitation. Trust state contains public keys and
 * public pairing metadata only: private keys stay in NodeIdentity and are never
 * serialized, logged or accepted from external credentials.
 */
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  verify,
} from 'node:crypto'
import { isRecord } from './guards.js'

const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const MAX_FIELD_LENGTH = 2048
const DEFAULT_INVITATION_TTL_MS = 10 * 60_000

export type PairingErrorCode =
  | 'invalid-identity'
  | 'invalid-key'
  | 'invalid-invitation'
  | 'invitation-expired'
  | 'invitation-used'
  | 'invitation-mismatch'
  | 'invalid-request'
  | 'confirmation-mismatch'
  | 'confirmation-invalid'
  | 'confirmation-required'
  | 'unknown-pairing'
  | 'already-trusted'

export class PairingError extends Error {
  override readonly name = 'PairingError'

  constructor(
    readonly code: PairingErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface NodeIdentity {
  readonly nodeId: string
  readonly publicKey: string
  readonly privateKey: KeyObject
}

export function generateNodeIdentity(nodeId?: string): NodeIdentity {
  const id = nodeId ?? `node-${randomBytes(8).toString('hex')}`
  if (!ID_PATTERN.test(id)) throw new PairingError('invalid-identity', 'node id is invalid')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' })
  return Object.freeze({
    nodeId: id,
    publicKey: Buffer.from(publicKeyDer).toString('base64'),
    privateKey,
  })
}

export function deriveNodeFingerprint(publicKey: string): string {
  if (typeof publicKey !== 'string') {
    throw new PairingError('invalid-key', 'node public key is invalid')
  }
  const key = parsePublicKey(publicKey)
  const der = Buffer.from(key.export({ format: 'der', type: 'spki' }))
  const digest = createHash('sha256').update(der).digest('hex').toUpperCase()
  return (digest.slice(0, 32).match(/.{4}/g) ?? []).join('-')
}

export interface PairingCodeInput {
  readonly invitationId: string
  readonly inviterPublicKey: string
  readonly joinerPublicKey: string
}

export function derivePairingCode(input: PairingCodeInput): string {
  if (
    !isRecord(input) ||
    typeof input.invitationId !== 'string' ||
    input.invitationId === '' ||
    input.invitationId.length > 128 ||
    typeof input.inviterPublicKey !== 'string' ||
    typeof input.joinerPublicKey !== 'string'
  ) {
    throw new PairingError('invalid-invitation', 'pairing code input is invalid')
  }
  parsePublicKey(input.inviterPublicKey)
  parsePublicKey(input.joinerPublicKey)
  const digest = createHash('sha256')
    .update(
      [
        'dsh-mesh-pairing-code-v1',
        input.invitationId,
        input.inviterPublicKey,
        input.joinerPublicKey,
      ].join('\n'),
      'utf8',
    )
    .digest('hex')
    .toUpperCase()
  return (digest.slice(0, 16).match(/.{4}/g) ?? []).join('-')
}

export interface PairingInvitation {
  readonly id: string
  readonly inviterNodeId: string
  readonly inviterPublicKey: string
  readonly createdAt: number
  readonly expiresAt: number
}

export interface JoinRequest {
  readonly invitationId: string
  readonly inviterNodeId: string
  readonly inviterPublicKey: string
  readonly expiresAt: number
  readonly joinerNodeId: string
  readonly joinerPublicKey: string
  readonly requestedAt: number
  readonly proof: string
}

export interface JoinerConfirmation {
  readonly invitationId: string
  readonly inviterNodeId: string
  readonly inviterPublicKey: string
  readonly joinerNodeId: string
  readonly joinerPublicKey: string
  readonly code: string
  readonly confirmedAt: number
  readonly signature: string
}

export interface TrustedNode {
  readonly nodeId: string
  readonly publicKey: string
  readonly fingerprint: string
  readonly credentialId: string
  readonly invitationId: string
  readonly pairedAt: number
}

export interface RevokedNode {
  readonly nodeId: string
  readonly publicKey: string
  readonly credentialId: string
  readonly revokedAt: number
}

export interface TrustSnapshot {
  readonly trusted: readonly TrustedNode[]
  readonly revoked: readonly RevokedNode[]
}

export interface NodeCredential {
  readonly nodeId: string
  readonly publicKey: string
  readonly credentialId: string
  readonly invitationId: string
  readonly issuerNodeId: string
  readonly issuerPublicKey: string
  readonly issuedAt: number
  readonly signature: string
}

export interface PendingPairing {
  readonly invitationId: string
  readonly inviterNodeId: string
  readonly inviterPublicKey: string
  readonly inviterFingerprint: string
  readonly joinerNodeId: string
  readonly joinerPublicKey: string
  readonly joinerFingerprint: string
  readonly code: string
  readonly expiresAt: number
  readonly trustedConfirmed: boolean
  readonly joinerConfirmed: boolean
}

export interface PairingResult {
  readonly trustedNode: TrustedNode
  readonly credential: NodeCredential
}

export interface TrustRegistryOptions {
  readonly now?: () => number
  readonly invitationTtlMs?: number
}

interface InvitationRecord {
  readonly invitation: PairingInvitation
  usedAt?: number
}

interface PendingJoin {
  readonly invitation: PairingInvitation
  readonly request: JoinRequest
  readonly code: string
  readonly createdAt: number
  trustedConfirmedAt?: number
  joinerConfirmation?: JoinerConfirmation
}

function parsePublicKey(publicKey: string): KeyObject {
  if (
    typeof publicKey !== 'string' ||
    publicKey.length === 0 ||
    publicKey.length > MAX_FIELD_LENGTH
  ) {
    throw new PairingError('invalid-key', 'node public key is invalid')
  }
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, 'base64'),
      format: 'der',
      type: 'spki',
    })
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error('unsupported key type')
    }
    return key
  } catch {
    throw new PairingError('invalid-key', 'node public key is invalid')
  }
}

function assertIdentity(identity: NodeIdentity): void {
  if (
    !isRecord(identity) ||
    typeof identity.nodeId !== 'string' ||
    !ID_PATTERN.test(identity.nodeId) ||
    typeof identity.publicKey !== 'string'
  ) {
    throw new PairingError('invalid-identity', 'node identity is invalid')
  }
  parsePublicKey(identity.publicKey)
  try {
    const privateKey = identity.privateKey
    if (
      typeof privateKey !== 'object' ||
      privateKey === null ||
      privateKey.type !== 'private' ||
      privateKey.asymmetricKeyType !== 'ed25519'
    ) {
      throw new Error('not an Ed25519 private key')
    }
    const derived = Buffer.from(
      createPublicKey(privateKey).export({ format: 'der', type: 'spki' }),
    ).toString('base64')
    if (derived !== identity.publicKey) throw new Error('key pair does not match')
  } catch {
    throw new PairingError('invalid-identity', 'node identity key pair is invalid')
  }
}

function signText(privateKey: KeyObject, text: string): string {
  return sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64')
}

function verifyText(publicKey: string, text: string, signature: string): boolean {
  if (typeof signature !== 'string' || signature.length === 0) return false
  try {
    return verify(
      null,
      Buffer.from(text, 'utf8'),
      parsePublicKey(publicKey),
      Buffer.from(signature, 'base64'),
    )
  } catch {
    return false
  }
}

function joinRequestPayload(request: Omit<JoinRequest, 'proof'>): string {
  return [
    'dsh-mesh-join-request-v1',
    request.invitationId,
    request.inviterNodeId,
    request.inviterPublicKey,
    String(request.expiresAt),
    request.joinerNodeId,
    request.joinerPublicKey,
    String(request.requestedAt),
  ].join('\n')
}

function confirmationPayload(confirmation: Omit<JoinerConfirmation, 'signature'>): string {
  return [
    'dsh-mesh-joiner-confirmation-v1',
    confirmation.invitationId,
    confirmation.inviterNodeId,
    confirmation.inviterPublicKey,
    confirmation.joinerNodeId,
    confirmation.joinerPublicKey,
    confirmation.code,
    String(confirmation.confirmedAt),
  ].join('\n')
}

function credentialPayload(credential: Omit<NodeCredential, 'signature'>): string {
  return [
    'dsh-mesh-node-credential-v1',
    credential.nodeId,
    credential.publicKey,
    credential.credentialId,
    credential.invitationId,
    credential.issuerNodeId,
    credential.issuerPublicKey,
    String(credential.issuedAt),
  ].join('\n')
}

function normalizeCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
}

function isInvitationShape(value: unknown): value is PairingInvitation {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    value.id !== '' &&
    value.id.length <= 128 &&
    typeof value.inviterNodeId === 'string' &&
    ID_PATTERN.test(value.inviterNodeId) &&
    typeof value.inviterPublicKey === 'string' &&
    value.inviterPublicKey.length > 0 &&
    value.inviterPublicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.createdAt === 'number' &&
    Number.isFinite(value.createdAt) &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    value.expiresAt > value.createdAt
  )
}

function isJoinRequestShape(value: unknown): value is JoinRequest {
  if (!isRecord(value)) return false
  return (
    typeof value.invitationId === 'string' &&
    value.invitationId !== '' &&
    value.invitationId.length <= 128 &&
    typeof value.inviterNodeId === 'string' &&
    ID_PATTERN.test(value.inviterNodeId) &&
    typeof value.inviterPublicKey === 'string' &&
    value.inviterPublicKey.length > 0 &&
    value.inviterPublicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    typeof value.joinerNodeId === 'string' &&
    ID_PATTERN.test(value.joinerNodeId) &&
    typeof value.joinerPublicKey === 'string' &&
    value.joinerPublicKey.length > 0 &&
    value.joinerPublicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.requestedAt === 'number' &&
    Number.isFinite(value.requestedAt) &&
    typeof value.proof === 'string' &&
    value.proof.length > 0 &&
    value.proof.length <= MAX_FIELD_LENGTH
  )
}

function isJoinerConfirmationShape(value: unknown): value is JoinerConfirmation {
  if (!isRecord(value)) return false
  return (
    typeof value.invitationId === 'string' &&
    value.invitationId !== '' &&
    value.invitationId.length <= 128 &&
    typeof value.inviterNodeId === 'string' &&
    ID_PATTERN.test(value.inviterNodeId) &&
    typeof value.inviterPublicKey === 'string' &&
    value.inviterPublicKey.length > 0 &&
    value.inviterPublicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.joinerNodeId === 'string' &&
    ID_PATTERN.test(value.joinerNodeId) &&
    typeof value.joinerPublicKey === 'string' &&
    value.joinerPublicKey.length > 0 &&
    value.joinerPublicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.code === 'string' &&
    value.code.length > 0 &&
    value.code.length <= 64 &&
    typeof value.confirmedAt === 'number' &&
    Number.isFinite(value.confirmedAt) &&
    typeof value.signature === 'string' &&
    value.signature.length > 0 &&
    value.signature.length <= MAX_FIELD_LENGTH
  )
}

function isNodeCredentialShape(value: unknown): value is NodeCredential {
  if (!isRecord(value)) return false
  return (
    typeof value.nodeId === 'string' &&
    ID_PATTERN.test(value.nodeId) &&
    typeof value.publicKey === 'string' &&
    value.publicKey.length > 0 &&
    value.publicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.credentialId === 'string' &&
    value.credentialId !== '' &&
    value.credentialId.length <= 128 &&
    typeof value.invitationId === 'string' &&
    value.invitationId !== '' &&
    value.invitationId.length <= 128 &&
    typeof value.issuerNodeId === 'string' &&
    ID_PATTERN.test(value.issuerNodeId) &&
    typeof value.issuerPublicKey === 'string' &&
    value.issuerPublicKey.length > 0 &&
    value.issuerPublicKey.length <= MAX_FIELD_LENGTH &&
    typeof value.issuedAt === 'number' &&
    Number.isFinite(value.issuedAt) &&
    typeof value.signature === 'string' &&
    value.signature.length > 0 &&
    value.signature.length <= MAX_FIELD_LENGTH
  )
}

function verifyJoinRequest(request: JoinRequest): boolean {
  try {
    parsePublicKey(request.inviterPublicKey)
    parsePublicKey(request.joinerPublicKey)
  } catch {
    return false
  }
  return verifyText(request.joinerPublicKey, joinRequestPayload(request), request.proof)
}

export function createJoinRequest(
  identity: NodeIdentity,
  invitation: PairingInvitation,
  now: number = Date.now(),
): JoinRequest {
  assertIdentity(identity)
  if (!isInvitationShape(invitation)) {
    throw new PairingError('invalid-invitation', 'pairing invitation is invalid')
  }
  try {
    parsePublicKey(invitation.inviterPublicKey)
  } catch {
    throw new PairingError('invalid-invitation', 'pairing invitation is invalid')
  }
  if (identity.nodeId === invitation.inviterNodeId) {
    throw new PairingError('invalid-invitation', 'cannot pair a node with itself')
  }
  if (!Number.isFinite(now) || now >= invitation.expiresAt) {
    throw new PairingError('invitation-expired', 'pairing invitation has expired')
  }
  const base = {
    invitationId: invitation.id,
    inviterNodeId: invitation.inviterNodeId,
    inviterPublicKey: invitation.inviterPublicKey,
    expiresAt: invitation.expiresAt,
    joinerNodeId: identity.nodeId,
    joinerPublicKey: identity.publicKey,
    requestedAt: now,
  }
  return { ...base, proof: signText(identity.privateKey, joinRequestPayload(base)) }
}

/**
 * Explicit confirmation on the joining PC. The human must enter the same short
 * code shown on the trusted PC; a wrong code produces no signed confirmation.
 */
export function confirmJoiner(
  identity: NodeIdentity,
  request: JoinRequest,
  enteredCode: string,
  now: number = Date.now(),
): JoinerConfirmation {
  assertIdentity(identity)
  if (!isJoinRequestShape(request) || !verifyJoinRequest(request)) {
    throw new PairingError('invalid-request', 'join request is invalid')
  }
  if (request.joinerNodeId !== identity.nodeId || request.joinerPublicKey !== identity.publicKey) {
    throw new PairingError('invalid-request', 'join request belongs to another node')
  }
  if (!Number.isFinite(now) || now >= request.expiresAt) {
    throw new PairingError('invitation-expired', 'pairing invitation has expired')
  }
  if (typeof enteredCode !== 'string') {
    throw new PairingError('confirmation-mismatch', 'confirmation code does not match')
  }
  const code = derivePairingCode({
    invitationId: request.invitationId,
    inviterPublicKey: request.inviterPublicKey,
    joinerPublicKey: identity.publicKey,
  })
  if (normalizeCode(enteredCode) !== normalizeCode(code)) {
    throw new PairingError('confirmation-mismatch', 'confirmation code does not match')
  }
  const base = {
    invitationId: request.invitationId,
    inviterNodeId: request.inviterNodeId,
    inviterPublicKey: request.inviterPublicKey,
    joinerNodeId: request.joinerNodeId,
    joinerPublicKey: request.joinerPublicKey,
    code,
    confirmedAt: now,
  }
  return { ...base, signature: signText(identity.privateKey, confirmationPayload(base)) }
}

export function verifyNodeCredential(credential: NodeCredential, issuerPublicKey: string): boolean {
  if (!isNodeCredentialShape(credential)) return false
  return verifyText(issuerPublicKey, credentialPayload(credential), credential.signature)
}

export class TrustRegistry {
  readonly identity: NodeIdentity
  private readonly now: () => number
  private readonly invitationTtlMs: number
  private readonly invitations = new Map<string, InvitationRecord>()
  private readonly pending = new Map<string, PendingJoin>()
  private readonly trusted = new Map<string, TrustedNode>()
  private readonly revoked = new Map<string, RevokedNode>()

  constructor(identity: NodeIdentity, options: TrustRegistryOptions = {}) {
    assertIdentity(identity)
    const invitationTtlMs = options.invitationTtlMs ?? DEFAULT_INVITATION_TTL_MS
    if (!Number.isFinite(invitationTtlMs) || invitationTtlMs <= 0) {
      throw new PairingError('invalid-invitation', 'invitation ttl must be positive')
    }
    this.identity = Object.freeze({ ...identity })
    this.now = options.now ?? Date.now
    this.invitationTtlMs = invitationTtlMs
  }

  createInvitation(options: { readonly ttlMs?: number } = {}): PairingInvitation {
    const ttlMs = options.ttlMs ?? this.invitationTtlMs
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new PairingError('invalid-invitation', 'invitation ttl must be positive')
    }
    const createdAt = this.now()
    const invitation: PairingInvitation = Object.freeze({
      id: randomBytes(16).toString('base64url'),
      inviterNodeId: this.identity.nodeId,
      inviterPublicKey: this.identity.publicKey,
      createdAt,
      expiresAt: createdAt + ttlMs,
    })
    this.invitations.set(invitation.id, { invitation })
    return invitation
  }

  registerJoinRequest(request: JoinRequest): PendingPairing {
    const at = this.now()
    if (!isJoinRequestShape(request)) {
      throw new PairingError('invalid-request', 'join request is invalid')
    }
    if (request.joinerNodeId === this.identity.nodeId) {
      throw new PairingError('invalid-request', 'cannot pair a node with itself')
    }
    if (!verifyJoinRequest(request)) {
      throw new PairingError('invalid-request', 'join request proof is invalid')
    }
    if (
      request.inviterNodeId !== this.identity.nodeId ||
      request.inviterPublicKey !== this.identity.publicKey
    ) {
      throw new PairingError('invitation-mismatch', 'join request targets another node')
    }
    const record = this.invitations.get(request.invitationId)
    if (record === undefined) {
      throw new PairingError('invalid-invitation', 'pairing invitation is not known')
    }
    if (record.usedAt !== undefined) {
      throw new PairingError('invitation-used', 'pairing invitation was already used')
    }
    if (at >= record.invitation.expiresAt) {
      this.pending.delete(request.invitationId)
      throw new PairingError('invitation-expired', 'pairing invitation has expired')
    }
    if (
      request.expiresAt !== record.invitation.expiresAt ||
      request.inviterNodeId !== record.invitation.inviterNodeId ||
      request.inviterPublicKey !== record.invitation.inviterPublicKey
    ) {
      throw new PairingError('invitation-mismatch', 'join request does not match invitation')
    }
    if (this.trusted.has(request.joinerNodeId)) {
      throw new PairingError('already-trusted', 'node is already trusted')
    }
    const existing = this.pending.get(request.invitationId)
    if (existing !== undefined) {
      if (
        existing.request.joinerNodeId === request.joinerNodeId &&
        existing.request.joinerPublicKey === request.joinerPublicKey &&
        existing.request.requestedAt === request.requestedAt &&
        existing.request.proof === request.proof
      ) {
        return this.pendingView(existing)
      }
      throw new PairingError('invitation-used', 'pairing invitation is already in use')
    }
    const code = derivePairingCode({
      invitationId: record.invitation.id,
      inviterPublicKey: record.invitation.inviterPublicKey,
      joinerPublicKey: request.joinerPublicKey,
    })
    const pending: PendingJoin = {
      invitation: record.invitation,
      request: { ...request },
      code,
      createdAt: at,
    }
    this.pending.set(request.invitationId, pending)
    return this.pendingView(pending)
  }

  getPendingPairing(invitationId: string): PendingPairing | undefined {
    const pending = this.pending.get(invitationId)
    return pending === undefined ? undefined : this.pendingView(pending)
  }

  /** Explicit confirmation on the already-trusted PC; does not commit trust. */
  confirmTrusted(invitationId: string, enteredCode: string): void {
    const at = this.now()
    this.requireActiveInvitation(invitationId, at)
    const pending = this.pending.get(invitationId)
    if (pending === undefined) {
      throw new PairingError('unknown-pairing', 'pairing session not found')
    }
    if (
      typeof enteredCode !== 'string' ||
      normalizeCode(enteredCode) !== normalizeCode(pending.code)
    ) {
      throw new PairingError('confirmation-mismatch', 'confirmation code does not match')
    }
    pending.trustedConfirmedAt = at
  }

  /** Record the joining PC's signed human confirmation; does not commit trust. */
  acceptJoinerConfirmation(invitationId: string, confirmation: JoinerConfirmation): void {
    const at = this.now()
    const record = this.requireActiveInvitation(invitationId, at)
    const pending = this.pending.get(invitationId)
    if (pending === undefined) {
      throw new PairingError('unknown-pairing', 'pairing session not found')
    }
    if (!isJoinerConfirmationShape(confirmation)) {
      throw new PairingError('confirmation-invalid', 'joiner confirmation is invalid')
    }
    if (
      confirmation.invitationId !== pending.invitation.id ||
      confirmation.inviterNodeId !== pending.invitation.inviterNodeId ||
      confirmation.inviterPublicKey !== pending.invitation.inviterPublicKey ||
      confirmation.joinerNodeId !== pending.request.joinerNodeId ||
      confirmation.joinerPublicKey !== pending.request.joinerPublicKey
    ) {
      throw new PairingError(
        'confirmation-mismatch',
        'joiner confirmation does not match the pairing session',
      )
    }
    if (confirmation.code !== pending.code) {
      throw new PairingError('confirmation-mismatch', 'confirmation code does not match')
    }
    if (confirmation.confirmedAt >= record.invitation.expiresAt) {
      throw new PairingError('invitation-expired', 'confirmation was made after invitation expiry')
    }
    if (
      !verifyText(
        pending.request.joinerPublicKey,
        confirmationPayload(confirmation),
        confirmation.signature,
      )
    ) {
      throw new PairingError('confirmation-invalid', 'joiner confirmation proof is invalid')
    }
    pending.joinerConfirmation = { ...confirmation }
  }

  /** Commit trust and issue a credential once both human confirmations exist. */
  completePairing(invitationId: string): PairingResult {
    const at = this.now()
    const record = this.requireActiveInvitation(invitationId, at)
    const pending = this.pending.get(invitationId)
    if (pending === undefined) {
      throw new PairingError('unknown-pairing', 'pairing session not found')
    }
    if (pending.trustedConfirmedAt === undefined) {
      throw new PairingError('confirmation-required', 'trusted-side confirmation is required')
    }
    const confirmation = pending.joinerConfirmation
    if (confirmation === undefined) {
      throw new PairingError('confirmation-required', 'joiner confirmation is required')
    }
    if (
      confirmation.code !== pending.code ||
      confirmation.confirmedAt >= record.invitation.expiresAt ||
      !verifyText(
        pending.request.joinerPublicKey,
        confirmationPayload(confirmation),
        confirmation.signature,
      )
    ) {
      throw new PairingError('confirmation-invalid', 'joiner confirmation is invalid')
    }
    if (this.trusted.has(pending.request.joinerNodeId)) {
      throw new PairingError('already-trusted', 'node is already trusted')
    }
    const credentialId = randomBytes(16).toString('hex')
    const trustedNode: TrustedNode = {
      nodeId: pending.request.joinerNodeId,
      publicKey: pending.request.joinerPublicKey,
      fingerprint: deriveNodeFingerprint(pending.request.joinerPublicKey),
      credentialId,
      invitationId: pending.invitation.id,
      pairedAt: at,
    }
    const credentialBase = {
      nodeId: trustedNode.nodeId,
      publicKey: trustedNode.publicKey,
      credentialId,
      invitationId: trustedNode.invitationId,
      issuerNodeId: this.identity.nodeId,
      issuerPublicKey: this.identity.publicKey,
      issuedAt: at,
    }
    const credential: NodeCredential = {
      ...credentialBase,
      signature: signText(this.identity.privateKey, credentialPayload(credentialBase)),
    }
    this.trusted.set(trustedNode.nodeId, trustedNode)
    this.revoked.delete(trustedNode.nodeId)
    record.usedAt = at
    this.pending.delete(invitationId)
    return { trustedNode: { ...trustedNode }, credential }
  }

  revokeNode(nodeId: string): boolean {
    if (typeof nodeId !== 'string' || !ID_PATTERN.test(nodeId)) return false
    const existing = this.trusted.get(nodeId)
    if (existing === undefined) return false
    const at = this.now()
    this.trusted.delete(nodeId)
    this.revoked.set(nodeId, {
      nodeId: existing.nodeId,
      publicKey: existing.publicKey,
      credentialId: existing.credentialId,
      revokedAt: at,
    })
    for (const [invitationId, pending] of this.pending) {
      if (pending.request.joinerNodeId !== nodeId) continue
      this.pending.delete(invitationId)
      const record = this.invitations.get(invitationId)
      if (record !== undefined && record.usedAt === undefined) record.usedAt = at
    }
    return true
  }

  authorizeNode(nodeId: string, publicKey: string): boolean {
    if (typeof nodeId !== 'string' || typeof publicKey !== 'string') return false
    const entry = this.trusted.get(nodeId)
    return entry !== undefined && entry.publicKey === publicKey
  }

  authorizeCredential(credential: NodeCredential): boolean {
    if (!isNodeCredentialShape(credential)) return false
    if (
      credential.issuerNodeId !== this.identity.nodeId ||
      credential.issuerPublicKey !== this.identity.publicKey
    ) {
      return false
    }
    if (!verifyNodeCredential(credential, this.identity.publicKey)) return false
    const entry = this.trusted.get(credential.nodeId)
    if (entry === undefined) return false
    return (
      entry.publicKey === credential.publicKey &&
      entry.credentialId === credential.credentialId &&
      entry.invitationId === credential.invitationId &&
      entry.pairedAt === credential.issuedAt
    )
  }

  getTrustedNode(nodeId: string): TrustedNode | undefined {
    const entry = this.trusted.get(nodeId)
    return entry === undefined ? undefined : { ...entry }
  }

  /** Public-only copy of trust state; never includes private keys or pending secrets. */
  snapshot(): TrustSnapshot {
    return {
      trusted: [...this.trusted.values()]
        .map((entry) => ({ ...entry }))
        .sort((left, right) => left.nodeId.localeCompare(right.nodeId)),
      revoked: [...this.revoked.values()]
        .map((entry) => ({ ...entry }))
        .sort((left, right) => left.nodeId.localeCompare(right.nodeId)),
    }
  }

  private requireActiveInvitation(invitationId: string, at: number): InvitationRecord {
    if (typeof invitationId !== 'string' || invitationId === '') {
      throw new PairingError('invalid-invitation', 'pairing invitation is invalid')
    }
    const record = this.invitations.get(invitationId)
    if (record === undefined) {
      throw new PairingError('invalid-invitation', 'pairing invitation is not known')
    }
    if (record.usedAt !== undefined) {
      throw new PairingError('invitation-used', 'pairing invitation was already used')
    }
    if (at >= record.invitation.expiresAt) {
      this.pending.delete(invitationId)
      throw new PairingError('invitation-expired', 'pairing invitation has expired')
    }
    return record
  }

  private pendingView(pending: PendingJoin): PendingPairing {
    return {
      invitationId: pending.invitation.id,
      inviterNodeId: pending.invitation.inviterNodeId,
      inviterPublicKey: pending.invitation.inviterPublicKey,
      inviterFingerprint: deriveNodeFingerprint(pending.invitation.inviterPublicKey),
      joinerNodeId: pending.request.joinerNodeId,
      joinerPublicKey: pending.request.joinerPublicKey,
      joinerFingerprint: deriveNodeFingerprint(pending.request.joinerPublicKey),
      code: pending.code,
      expiresAt: pending.invitation.expiresAt,
      trustedConfirmed: pending.trustedConfirmedAt !== undefined,
      joinerConfirmed: pending.joinerConfirmation !== undefined,
    }
  }
}
