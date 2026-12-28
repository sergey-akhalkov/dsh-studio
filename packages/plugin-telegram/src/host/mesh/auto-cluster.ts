/**
 * Zero-configuration cluster bootstrap for the Telegram mesh.
 *
 * Members announce themselves on the LAN with a proof derived from the shared
 * bot token. A PC that has the plugin enabled but no Telegram configuration
 * announces itself as joinable; the active Hub sends it an encrypted enrollment
 * bundle after the owner selects it. The bundle carries the bot credentials and
 * the seed peer list, never profile paths.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  type createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { hostname, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import {
  type DiscoveredCandidate,
  type DiscoveredMember,
  type DiscoveryMemberAuthenticator,
  type RaftClusterConfig,
  MeshDiscovery as SharedMeshDiscovery,
  validateRaftClusterConfig,
} from '@dsh-studio/mesh-core'

export type { DiscoveredCandidate, DiscoveredMember } from '@dsh-studio/mesh-core'

export const DISCOVERY_PACKET_TYPE = 'dsh-telegram-mesh'
export const DISCOVERY_PROTOCOL_VERSION = 1
export const DEFAULT_MESH_PORT = 43170
export const DEFAULT_DISCOVERY_PORT = 43171
export const DEFAULT_JOIN_PORT = 43172
export const DEFAULT_DISCOVERY_INTERVAL_MS = 1500

const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const MAX_ENROLLMENT_BODY_BYTES = 64 * 1024

export interface AutoClusterState {
  readonly schema: 1
  readonly nodeId: string
  readonly label: string
  readonly token: string
  readonly ownerId: number
  readonly chatId: number
  readonly meshPort: number
  /** Cluster configuration seen at enrollment; used only until the first config entry is stored. */
  readonly seed: RaftClusterConfig
}

export interface EnrollmentPayload {
  readonly schema: 1
  readonly token: string
  readonly ownerId: number
  readonly chatId: number
  readonly nodeId: string
  readonly label: string
  readonly meshPort: number
  readonly seed: RaftClusterConfig
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65535
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

export function autoClusterStatePath(dshHome: string): string {
  return join(dshHome, 'telegram-mesh', 'auto', 'state.json')
}

/** TLS-PSK key for the mesh RPC; every holder of the bot token can derive it. */
export function deriveMeshPsk(token: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(token, 'utf8'),
      Buffer.from('dsh-telegram-mesh-psk-salt-v1', 'utf8'),
      Buffer.from('dsh-telegram-mesh-rpc-v1', 'utf8'),
      32,
    ),
  )
}

export function clusterIdOf(psk: Buffer): string {
  return createHmac('sha256', psk).update('dsh-telegram-mesh-cluster-id').digest('hex').slice(0, 24)
}

/** Stable default node id derived from the computer name when the profile sets none. */
export function defaultNodeId(computerName: string = hostname()): string {
  const cleaned = computerName
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned === '' ? 'node' : cleaned
}

/** Keep the historical Telegram config shape (no empty worker list). */
function telegramClusterConfig(value: unknown): RaftClusterConfig {
  const config = validateRaftClusterConfig(value)
  return {
    voters: config.voters,
    ...(config.workers === undefined || config.workers.length === 0
      ? {}
      : { workers: config.workers }),
    ...(config.jointWith === undefined ? {} : { jointWith: config.jointWith }),
    endpoints: config.endpoints,
  }
}

export function saveAutoClusterState(path: string, state: AutoClusterState): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(temporary, 0o600)
  } catch {
    // Windows ACLs follow the Harness home.
  }
  renameSync(temporary, path)
}

export function loadAutoClusterState(path: string): AutoClusterState | null {
  if (!existsSync(path)) return null
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!isRecord(raw) || raw.schema !== 1) {
    throw new Error('auto cluster state has an unsupported schema')
  }
  if (typeof raw.nodeId !== 'string' || !ID_PATTERN.test(raw.nodeId)) {
    throw new Error('auto cluster state nodeId is invalid')
  }
  if (typeof raw.label !== 'string' || raw.label.trim() === '') {
    throw new Error('auto cluster state label is invalid')
  }
  if (typeof raw.token !== 'string' || raw.token.trim() === '') {
    throw new Error('auto cluster state token is invalid')
  }
  if (!isInteger(raw.ownerId) || raw.ownerId <= 0) {
    throw new Error('auto cluster state ownerId is invalid')
  }
  if (!isInteger(raw.chatId) || raw.chatId === 0) {
    throw new Error('auto cluster state chatId is invalid')
  }
  if (!isPort(raw.meshPort)) throw new Error('auto cluster state meshPort is invalid')
  const seed = telegramClusterConfig(raw.seed)
  return {
    schema: 1,
    nodeId: raw.nodeId,
    label: raw.label.trim(),
    token: raw.token.trim(),
    ownerId: raw.ownerId,
    chatId: raw.chatId,
    meshPort: raw.meshPort,
    seed,
  }
}

/** Latest configuration entry in the durable Raft log, or undefined before the first one. */
export function readPersistedClusterConfig(
  stateDir: string,
  nodeId: string,
): RaftClusterConfig | undefined {
  const path = join(stateDir, `raft-${nodeId}.json`)
  if (!existsSync(path)) return undefined
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(raw)) return undefined
    const entries = Array.isArray(raw.log) ? raw.log : Array.isArray(raw.entries) ? raw.entries : []
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry: unknown = entries[index]
      if (isRecord(entry) && entry.config !== undefined) {
        return telegramClusterConfig(entry.config)
      }
    }
    if (isRecord(raw.snapshot) && raw.snapshot.config !== undefined) {
      return telegramClusterConfig(raw.snapshot.config)
    }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Prefer a real private LAN interface over VPN, WSL/Hyper-V and point-to-point
 * adapters; an explicit override handles unusual multi-homed machines.
 */
export function pickAdvertiseHost(): string {
  const override = process.env.DSH_TELEGRAM_MESH_ADVERTISE_HOST?.trim()
  if (override !== undefined && override !== '') return override
  const candidates: { address: string; score: number }[] = []
  let fallback: string | undefined
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      fallback ??= entry.address
      if (entry.address.startsWith('169.254.')) continue
      const lower = name.toLowerCase()
      const virtual =
        /(vethernet|hyper-v|wsl|virtualbox|vmware|docker|tailscale|zerotier|radmin|vpn|wireguard|openvpn|tap|tun|loopback|redlink|hamachi)/.test(
          lower,
        )
      const pointToPoint = entry.netmask === '255.255.255.255'
      const privateAddress = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address)
      const preferredName = /^(wi-?fi|wlan|ethernet|eth\d|en\d)/i.test(name)
      let score = 0
      if (privateAddress) score += 8
      if (!pointToPoint) score += 6
      if (!virtual) score += 4
      if (preferredName) score += 2
      candidates.push({ address: entry.address, score })
    }
  }
  candidates.sort(
    (left, right) => right.score - left.score || left.address.localeCompare(right.address),
  )
  return candidates[0]?.address ?? fallback ?? '127.0.0.1'
}

export interface MeshDiscoveryOptions {
  readonly role: 'member' | 'available'
  readonly nodeId: string
  readonly label: string
  readonly port: number
  readonly discoveryPort: number
  readonly joinPort?: number
  readonly publicKey?: string
  readonly psk?: Buffer
  readonly targets?: readonly string[]
  readonly targetPorts?: readonly number[]
  readonly announceIntervalMs?: number
  readonly onCandidate?: (candidate: DiscoveredCandidate) => void
  readonly onMember?: (member: DiscoveredMember) => void
}

/** UDP LAN discovery with token-authenticated member announcements and joinable candidates. */
const DISCOVERY_PROOF_PREFIX = `member\n${DISCOVERY_PACKET_TYPE}\n${DISCOVERY_PROTOCOL_VERSION}\n`

/** HMAC policy over the core's canonical proof input, wire-compatible with older Telegram peers. */
function telegramMemberAuthenticator(psk: Buffer | undefined): DiscoveryMemberAuthenticator {
  const digest = (input: string): string => {
    const legacy = input.startsWith(DISCOVERY_PROOF_PREFIX)
      ? `member\n${input.slice(DISCOVERY_PROOF_PREFIX.length)}`
      : input
    return createHmac('sha256', psk as Buffer)
      .update(legacy, 'utf8')
      .digest('hex')
  }
  return {
    clusterId: psk === undefined ? 'unconfigured' : clusterIdOf(psk),
    sign: (input) => (psk === undefined ? '' : digest(input)),
    verify: (input, proof) => psk !== undefined && proof === digest(input),
  }
}

/** Telegram-named wrapper over the shared generic UDP discovery implementation. */
export class MeshDiscovery {
  readonly boundPort: number
  private readonly discovery: SharedMeshDiscovery
  private stopped = false

  constructor(options: MeshDiscoveryOptions) {
    if (!ID_PATTERN.test(options.nodeId)) throw new Error('discovery nodeId is invalid')
    if (!isPort(options.port)) throw new Error('discovery port is invalid')
    this.boundPort = options.discoveryPort
    const targets =
      options.targets !== undefined && options.targets.length > 0 ? options.targets : undefined
    const targetPorts =
      options.targetPorts !== undefined && options.targetPorts.length > 0
        ? options.targetPorts
        : undefined
    this.discovery = new SharedMeshDiscovery({
      role: options.role,
      protocol: DISCOVERY_PACKET_TYPE,
      nodeId: options.nodeId,
      label: options.label,
      port: options.port,
      discoveryPort: options.discoveryPort,
      ...(options.joinPort === undefined ? {} : { joinPort: options.joinPort }),
      ...(options.publicKey === undefined ? {} : { publicKey: options.publicKey }),
      ...(options.role === 'member'
        ? {
            authenticator: telegramMemberAuthenticator(options.psk),
            ...(options.onCandidate === undefined ? {} : { onCandidate: options.onCandidate }),
            ...(options.onMember === undefined ? {} : { onMember: options.onMember }),
          }
        : {}),
      ...(targets === undefined ? {} : { targets }),
      ...(targetPorts === undefined ? {} : { targetPorts }),
      ...(options.announceIntervalMs === undefined
        ? {}
        : { announceIntervalMs: options.announceIntervalMs }),
    })
  }

  async start(): Promise<void> {
    if (this.stopped) throw new Error('discovery is stopped')
    await this.discovery.start()
  }

  get isListening(): boolean {
    return !this.stopped && this.discovery.isListening
  }

  stop(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    this.stopped = true
    return this.discovery.stop()
  }

  /** Send an immediate announcement; safe before start and after stop. */
  announce(): void {
    if (this.stopped) return
    this.discovery.announce()
  }

  /** Inject a packet in tests without a network, using the same validation path. */
  handlePacket(raw: Buffer, rinfo: { address: string }): void {
    this.discovery.handlePacket(raw, rinfo)
  }
}

function enrollmentKey(shared: Buffer): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      shared,
      Buffer.from('dsh-telegram-mesh-enroll-salt-v1', 'utf8'),
      Buffer.from('dsh-telegram-mesh-enroll-v1', 'utf8'),
      32,
    ),
  )
}

interface EncryptedEnvelope {
  readonly epk: string
  readonly nonce: string
  readonly ciphertext: string
  readonly tag: string
}

function validEnvelope(value: unknown): EncryptedEnvelope | null {
  if (!isRecord(value)) return null
  if (
    typeof value.epk !== 'string' ||
    typeof value.nonce !== 'string' ||
    typeof value.ciphertext !== 'string' ||
    typeof value.tag !== 'string'
  ) {
    return null
  }
  return {
    epk: value.epk,
    nonce: value.nonce,
    ciphertext: value.ciphertext,
    tag: value.tag,
  }
}

function encryptEnvelope(publicKeyDer: Buffer, payload: unknown): EncryptedEnvelope {
  const peerKey = createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' })
  if (peerKey.asymmetricKeyType !== 'x25519') throw new Error('candidate key is not X25519')
  const { privateKey: ephemeral, publicKey: ephemeralKey } = generateKeyPairSync('x25519')
  const ephemeralPublic = ephemeralKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const shared = diffieHellman({ privateKey: ephemeral, publicKey: peerKey })
  const key = enrollmentKey(shared)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()
  return {
    epk: ephemeralPublic,
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: tag.toString('base64'),
  }
}

function decryptEnvelope(
  privateKey: ReturnType<typeof createPrivateKey>,
  envelope: EncryptedEnvelope,
): unknown {
  const header = createPublicKey({
    key: Buffer.from(envelope.epk, 'base64'),
    format: 'der',
    type: 'spki',
  })
  if (header.asymmetricKeyType !== 'x25519') throw new Error('enrollment key is not X25519')
  const shared = diffieHellman({ privateKey, publicKey: header })
  const key = enrollmentKey(shared)
  const nonce = Buffer.from(envelope.nonce, 'base64')
  if (nonce.length !== 12) throw new Error('enrollment nonce is invalid')
  const decipher = createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final(),
  ])
  return JSON.parse(plaintext.toString('utf8')) as unknown
}

function validateEnrollmentPayload(value: unknown): EnrollmentPayload {
  if (!isRecord(value) || value.schema !== 1)
    throw new Error('enrollment payload schema is unsupported')
  if (typeof value.token !== 'string' || value.token.trim() === '') {
    throw new Error('enrollment token is invalid')
  }
  if (!isInteger(value.ownerId) || value.ownerId <= 0)
    throw new Error('enrollment ownerId is invalid')
  if (!isInteger(value.chatId) || value.chatId === 0)
    throw new Error('enrollment chatId is invalid')
  if (typeof value.nodeId !== 'string' || !ID_PATTERN.test(value.nodeId)) {
    throw new Error('enrollment nodeId is invalid')
  }
  if (typeof value.label !== 'string' || value.label.trim() === '') {
    throw new Error('enrollment label is invalid')
  }
  if (!isPort(value.meshPort)) throw new Error('enrollment meshPort is invalid')
  const seed = telegramClusterConfig(value.seed)
  return {
    schema: 1,
    token: value.token.trim(),
    ownerId: value.ownerId,
    chatId: value.chatId,
    nodeId: value.nodeId,
    label: value.label.trim().slice(0, 80),
    meshPort: value.meshPort,
    seed,
  }
}

export interface EnrollmentServerOptions {
  readonly nodeId: string
  readonly joinPort: number
  readonly host?: string
  readonly label: string
  readonly onEnroll: (payload: EnrollmentPayload) => Promise<void> | void
}

export interface EnrollmentServer {
  readonly port: number
  readonly publicKey: string
  stop(): Promise<void>
}

/** Receive one encrypted enrollment bundle from the Hub selected by the owner. */
export async function startEnrollmentServer(
  options: EnrollmentServerOptions,
): Promise<EnrollmentServer> {
  const { privateKey, publicKey: keyObject } = generateKeyPairSync('x25519')
  const publicKey = keyObject.export({ format: 'der', type: 'spki' }).toString('base64')
  let stopped = false
  const server = createHttpServer((request: IncomingMessage, response: ServerResponse) => {
    const fail = (status: number): void => {
      if (response.writableEnded || response.destroyed) return
      response.writeHead(status, { 'content-type': 'application/json', connection: 'close' })
      response.end(JSON.stringify({ ok: false }))
    }
    if (stopped || request.method !== 'POST' || request.url !== '/mesh/enroll') {
      fail(404)
      request.resume()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false
    request.on('data', (chunk: Buffer | string) => {
      if (tooLarge) return
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length
      if (size > MAX_ENROLLMENT_BODY_BYTES) {
        tooLarge = true
        chunks.length = 0
        fail(413)
        request.resume()
        return
      }
      chunks.push(buffer)
    })
    request.on('error', () => fail(400))
    request.on('end', () => {
      if (tooLarge || response.writableEnded) return
      void (async () => {
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          const envelope = validEnvelope(parsed)
          if (envelope === null) throw new Error('envelope is invalid')
          const payload = validateEnrollmentPayload(decryptEnvelope(privateKey, envelope))
          if (payload.nodeId !== options.nodeId) throw new Error('enrollment nodeId mismatch')
          await options.onEnroll(payload)
          if (stopped || response.writableEnded) return
          response.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
          response.end(JSON.stringify({ ok: true }))
        } catch {
          fail(400)
        }
      })()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.joinPort, options.host ?? '0.0.0.0', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : options.joinPort
  return {
    port,
    publicKey,
    stop: () => {
      stopped = true
      return new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

export interface EnrollmentClientOptions {
  readonly host: string
  readonly joinPort: number
  readonly candidatePublicKey: string
  readonly payload: EnrollmentPayload
  readonly timeoutMs?: number
}

/** Encrypt and deliver the enrollment bundle to the selected candidate's join endpoint. */
export function sendEnrollment(options: EnrollmentClientOptions): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000
  return new Promise<void>((resolve, reject) => {
    let envelope: EncryptedEnvelope
    try {
      envelope = encryptEnvelope(Buffer.from(options.candidatePublicKey, 'base64'), options.payload)
    } catch {
      reject(new Error('cannot encrypt the enrollment bundle'))
      return
    }
    const body = JSON.stringify(envelope)
    const request = httpRequest(
      {
        host: options.host,
        port: options.joinPort,
        path: '/mesh/enroll',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          connection: 'close',
        },
        timeout: timeoutMs,
      },
      (response) => {
        response.resume()
        response.on('end', () => {
          if (response.statusCode === 200) resolve()
          else reject(new Error('candidate rejected the enrollment bundle'))
        })
      },
    )
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      if (error === undefined) resolve()
      else reject(error)
    }
    request.on('timeout', () => {
      request.destroy()
      finish(new Error('candidate enrollment timed out'))
    })
    request.on('error', () => finish(new Error('candidate enrollment failed')))
    request.end(body)
  })
}
