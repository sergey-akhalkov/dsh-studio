/** Offline cluster PKI generation for automatic Telegram mesh installation. */
import { execFileSync } from 'node:child_process'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const MAX_PORT = 65535

export interface ClusterNodeTemplate {
  readonly id: string
  readonly host: string
  readonly port?: number
  readonly label?: string
  readonly computerName?: string
  /** Optional IP SAN when `host` is a DNS name. */
  readonly ip?: string
}

export interface ClusterTemplate {
  readonly schema?: 1
  readonly clusterId?: string
  readonly telegram: {
    readonly token: string
    readonly ownerId: number
    readonly chatId: number
  }
  readonly defaults?: {
    readonly listenHost?: string
    readonly listenPort?: number
    readonly pollTimeoutSec?: number
    readonly questionTtlMs?: number
    readonly approvalWaitMs?: number
    readonly heartbeatIntervalMs?: number
    readonly electionTimeoutMs?: number
    readonly leaseDurationMs?: number
    readonly handoffDelayMs?: number
    readonly rpcTimeoutMs?: number
  }
  readonly nodes: readonly ClusterNodeTemplate[]
}

export interface ProvisionedClusterNode {
  readonly id: string
  readonly host: string
  readonly port: number
  readonly label: string
  readonly computerName?: string
  readonly ip?: string
}

export interface ProvisionedCluster {
  readonly schema: 1
  readonly clusterId: string
  readonly telegram: {
    readonly token: string
    readonly ownerId: number
    readonly chatId: number
  }
  readonly defaults: {
    readonly listenHost: string
    readonly listenPort: number
    readonly pollTimeoutSec?: number
    readonly questionTtlMs?: number
    readonly approvalWaitMs?: number
    readonly heartbeatIntervalMs?: number
    readonly electionTimeoutMs?: number
    readonly leaseDurationMs?: number
    readonly handoffDelayMs?: number
    readonly rpcTimeoutMs?: number
  }
  readonly nodes: readonly ProvisionedClusterNode[]
  readonly tls: { readonly ca: 'ca.crt' }
}

export interface NormalizedClusterTemplate {
  readonly schema: 1
  readonly clusterId: string
  readonly telegram: {
    readonly token: string
    readonly ownerId: number
    readonly chatId: number
  }
  readonly defaults: ProvisionedCluster['defaults']
  readonly nodes: readonly ProvisionedClusterNode[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function optionalPositive(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  if (!positiveInteger(value)) throw new Error(`${name} must be a positive integer`)
  return value
}

function hostWithoutPort(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} must be a non-empty host name or IP`)
  }
  const host = value.trim()
  if (host.includes('://') || host.includes('/') || host.includes(':')) {
    throw new Error(`${name} must not contain a scheme, path or port`)
  }
  if (host === '0.0.0.0' || host === '::') {
    throw new Error(`${name} must be a reachable peer address, not a wildcard`)
  }
  if (isIP(host) === 0 && !/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host)) {
    throw new Error(`${name} is not a valid host name or IP`)
  }
  return host
}

/** Validate the one-time cluster template before generating any files. */
export function normalizeClusterTemplate(value: unknown): NormalizedClusterTemplate {
  if (!isRecord(value)) throw new Error('cluster template must be a JSON object')
  if (value.schema !== undefined && value.schema !== 1)
    throw new Error('unsupported cluster template schema')
  const clusterId = value.clusterId === undefined ? 'dsh-mesh' : value.clusterId
  if (typeof clusterId !== 'string' || !ID_PATTERN.test(clusterId)) {
    throw new Error('clusterId must be 1-64 letters, digits, ".", "_" or "-"')
  }
  const telegram = value.telegram
  if (!isRecord(telegram)) throw new Error('telegram credentials are required')
  if (typeof telegram.token !== 'string' || telegram.token.trim() === '')
    throw new Error('telegram.token is required')
  if (typeof telegram.ownerId !== 'number' || !Number.isSafeInteger(telegram.ownerId)) {
    throw new Error('telegram.ownerId must be an integer')
  }
  if (typeof telegram.chatId !== 'number' || !Number.isSafeInteger(telegram.chatId)) {
    throw new Error('telegram.chatId must be an integer')
  }
  const defaultsRaw = value.defaults ?? {}
  if (!isRecord(defaultsRaw)) throw new Error('defaults must be an object')
  const listenHost = defaultsRaw.listenHost === undefined ? '0.0.0.0' : defaultsRaw.listenHost
  if (typeof listenHost !== 'string' || listenHost.trim() === '')
    throw new Error('defaults.listenHost must be a string')
  const listenPort = defaultsRaw.listenPort === undefined ? 43170 : defaultsRaw.listenPort
  if (!positiveInteger(listenPort) || listenPort > MAX_PORT)
    throw new Error('defaults.listenPort is invalid')
  const defaults = {
    listenHost: listenHost.trim(),
    listenPort,
    ...(optionalPositive(defaultsRaw.pollTimeoutSec, 'defaults.pollTimeoutSec') === undefined
      ? {}
      : { pollTimeoutSec: defaultsRaw.pollTimeoutSec as number }),
    ...(optionalPositive(defaultsRaw.questionTtlMs, 'defaults.questionTtlMs') === undefined
      ? {}
      : { questionTtlMs: defaultsRaw.questionTtlMs as number }),
    ...(optionalPositive(defaultsRaw.approvalWaitMs, 'defaults.approvalWaitMs') === undefined
      ? {}
      : { approvalWaitMs: defaultsRaw.approvalWaitMs as number }),
    ...(optionalPositive(defaultsRaw.heartbeatIntervalMs, 'defaults.heartbeatIntervalMs') ===
    undefined
      ? {}
      : { heartbeatIntervalMs: defaultsRaw.heartbeatIntervalMs as number }),
    ...(optionalPositive(defaultsRaw.electionTimeoutMs, 'defaults.electionTimeoutMs') === undefined
      ? {}
      : { electionTimeoutMs: defaultsRaw.electionTimeoutMs as number }),
    ...(optionalPositive(defaultsRaw.leaseDurationMs, 'defaults.leaseDurationMs') === undefined
      ? {}
      : { leaseDurationMs: defaultsRaw.leaseDurationMs as number }),
    ...(optionalPositive(defaultsRaw.handoffDelayMs, 'defaults.handoffDelayMs') === undefined
      ? {}
      : { handoffDelayMs: defaultsRaw.handoffDelayMs as number }),
    ...(optionalPositive(defaultsRaw.rpcTimeoutMs, 'defaults.rpcTimeoutMs') === undefined
      ? {}
      : { rpcTimeoutMs: defaultsRaw.rpcTimeoutMs as number }),
  }
  if (!Array.isArray(value.nodes) || value.nodes.length === 0)
    throw new Error('nodes must contain at least one machine')
  const ids = new Set<string>()
  const nodes: ProvisionedClusterNode[] = []
  for (const [index, raw] of value.nodes.entries()) {
    if (!isRecord(raw)) throw new Error(`nodes[${index}] must be an object`)
    const id = raw.id
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      throw new Error(`nodes[${index}].id must be 1-64 letters, digits, ".", "_" or "-"`)
    }
    if (ids.has(id)) throw new Error(`duplicate node id: ${id}`)
    ids.add(id)
    const host = hostWithoutPort(raw.host, `nodes[${index}].host`)
    const port = raw.port === undefined ? listenPort : raw.port
    if (!positiveInteger(port) || port > MAX_PORT)
      throw new Error(`nodes[${index}].port is invalid`)
    const label = raw.label === undefined ? id : raw.label
    if (typeof label !== 'string' || label.trim() === '')
      throw new Error(`nodes[${index}].label is invalid`)
    let ip: string | undefined
    if (raw.ip !== undefined) {
      if (typeof raw.ip !== 'string' || isIP(raw.ip) === 0)
        throw new Error(`nodes[${index}].ip must be an IP address`)
      ip = raw.ip
    } else if (isIP(host) !== 0) {
      ip = host
    }
    if (
      raw.computerName !== undefined &&
      (typeof raw.computerName !== 'string' || raw.computerName.trim() === '')
    ) {
      throw new Error(`nodes[${index}].computerName must be a non-empty string`)
    }
    nodes.push({
      id,
      host,
      port,
      label: label.trim(),
      ...(raw.computerName === undefined ? {} : { computerName: raw.computerName.trim() }),
      ...(ip === undefined ? {} : { ip }),
    })
  }
  return {
    schema: 1,
    clusterId,
    telegram: { token: telegram.token.trim(), ownerId: telegram.ownerId, chatId: telegram.chatId },
    defaults,
    nodes,
  }
}

function resolveOpenssl(): string {
  if (process.env.OPENSSL_BIN) return process.env.OPENSSL_BIN
  if (process.platform === 'win32') {
    const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(
      (value): value is string => value !== undefined && value !== '',
    )
    const candidates = programFiles.flatMap((root) => [
      join(root, 'Git', 'usr', 'bin', 'openssl.exe'),
      join(root, 'Git', 'mingw64', 'bin', 'openssl.exe'),
      join(root, 'OpenSSL-Win64', 'bin', 'openssl.exe'),
    ])
    for (const candidate of candidates) if (existsSync(candidate)) return candidate
  }
  return 'openssl'
}

function openssl(args: readonly string[], cwd: string): void {
  try {
    execFileSync(resolveOpenssl(), args, { cwd, stdio: 'pipe', windowsHide: true })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      throw new Error('openssl was not found; install it or set OPENSSL_BIN to its executable')
    }
    const detail =
      typeof error === 'object' && error !== null && 'stderr' in error
        ? String((error as { stderr?: Buffer }).stderr?.toString('utf8') ?? '')
        : ''
    throw new Error(
      `openssl ${args[0] ?? ''} failed${detail ? `: ${detail.trim().slice(0, 300)}` : ''}`,
    )
  }
}

function subjectAltName(node: ProvisionedClusterNode): string {
  const entries: string[] = []
  if (isIP(node.host) !== 0) entries.push(`IP:${node.host}`)
  else entries.push(`DNS:${node.host}`)
  if (node.ip !== undefined && node.ip !== node.host) entries.push(`IP:${node.ip}`)
  return entries.join(',')
}

/** Generate a fresh offline CA and one mTLS identity per node. CA private key is never written to `outDir`. */
export function provisionCluster(rawTemplate: unknown, outDir: string): ProvisionedCluster {
  const template = normalizeClusterTemplate(rawTemplate)
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    throw new Error(`output directory must be new or empty: ${outDir}`)
  }
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-telegram-mesh-pki-'))
  try {
    const caSubject = `/CN=dsh-mesh-${template.clusterId}`
    openssl(
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-nodes',
        '-keyout',
        'ca.key',
        '-out',
        'ca.crt',
        '-days',
        '3650',
        '-sha256',
        '-subj',
        caSubject,
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,keyCertSign,cRLSign',
      ],
      workspace,
    )
    mkdirSync(join(outDir, 'nodes'), { recursive: true })
    copyFileSync(join(workspace, 'ca.crt'), join(outDir, 'ca.crt'))
    for (const node of template.nodes) {
      const base = `node-${node.id}`
      openssl(
        [
          'req',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:P-256',
          '-nodes',
          '-keyout',
          `${base}.key`,
          '-out',
          `${base}.csr`,
          '-subj',
          `/CN=${node.id}`,
        ],
        workspace,
      )
      writeFileSync(
        join(workspace, `${base}.ext`),
        [
          'basicConstraints=critical,CA:FALSE',
          'keyUsage=critical,digitalSignature,keyEncipherment',
          'extendedKeyUsage=serverAuth,clientAuth',
          `subjectAltName=${subjectAltName(node)}`,
          '',
        ].join('\n'),
        'utf8',
      )
      openssl(
        [
          'x509',
          '-req',
          '-in',
          `${base}.csr`,
          '-CA',
          'ca.crt',
          '-CAkey',
          'ca.key',
          '-CAcreateserial',
          '-out',
          `${base}.crt`,
          '-days',
          '825',
          '-sha256',
          '-extfile',
          `${base}.ext`,
        ],
        workspace,
      )
      const nodeDir = join(outDir, 'nodes', node.id)
      mkdirSync(nodeDir, { recursive: true })
      copyFileSync(join(workspace, `${base}.crt`), join(nodeDir, 'node.crt'))
      copyFileSync(join(workspace, `${base}.key`), join(nodeDir, 'node.key'))
      try {
        chmodSync(join(nodeDir, 'node.key'), 0o600)
      } catch {
        // Windows ACLs are managed by the installer/OS account.
      }
    }
    const cluster: ProvisionedCluster = {
      schema: 1,
      clusterId: template.clusterId,
      telegram: template.telegram,
      defaults: template.defaults,
      nodes: template.nodes,
      tls: { ca: 'ca.crt' },
    }
    writeFileSync(join(outDir, 'cluster.json'), `${JSON.stringify(cluster, null, 2)}\n`, 'utf8')
    return cluster
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
}

export interface ClusterVerification {
  readonly clusterId: string
  readonly nodes: readonly string[]
}

/** Verify the generated tree without using the CA private key (which is intentionally absent). */
export function verifyClusterBundle(outDir: string): ClusterVerification {
  const cluster = JSON.parse(
    readFileSync(join(outDir, 'cluster.json'), 'utf8'),
  ) as ProvisionedCluster
  if (cluster.schema !== 1 || !Array.isArray(cluster.nodes) || cluster.nodes.length === 0) {
    throw new Error('cluster.json is not a provisioned cluster bundle')
  }
  const caCert = new X509Certificate(readFileSync(join(outDir, cluster.tls?.ca ?? 'ca.crt')))
  if (!caCert.ca) throw new Error('the cluster CA certificate is not a CA')
  const verified: string[] = []
  for (const node of cluster.nodes) {
    const nodeDir = join(outDir, 'nodes', node.id)
    const cert = new X509Certificate(readFileSync(join(nodeDir, 'node.crt')))
    const key = createPrivateKey(readFileSync(join(nodeDir, 'node.key')))
    if (cert.subject !== `CN=${node.id}`) {
      throw new Error(
        `certificate CN for ${node.id} is '${cert.subject}', expected 'CN=${node.id}'`,
      )
    }
    if (!cert.checkIssued(caCert) || !cert.verify(caCert.publicKey)) {
      throw new Error(`certificate for ${node.id} is not signed by the cluster CA`)
    }
    if (!cert.checkPrivateKey(key))
      throw new Error(`private key does not match certificate for ${node.id}`)
    const san = cert.subjectAltName ?? ''
    const expected = subjectAltName(node)
      .split(',')
      .map((item) => item.replace(/^(DNS|IP):/, ''))
    for (const identity of expected) {
      if (!san.includes(identity))
        throw new Error(`certificate for ${node.id} lacks SAN ${identity}`)
    }
    verified.push(node.id)
  }
  return { clusterId: cluster.clusterId, nodes: verified }
}

/** Select the node belonging to this computer from a cluster bundle. */
export function selectLocalNode(
  cluster: ProvisionedCluster,
  computerName: string,
  requestedId?: string,
): ProvisionedClusterNode {
  if (requestedId !== undefined) {
    const requested = cluster.nodes.find((node) => node.id === requestedId)
    if (requested === undefined)
      throw new Error(`node '${requestedId}' is not in the cluster bundle`)
    return requested
  }
  const local = computerName.trim().toLowerCase()
  const matches = cluster.nodes.filter(
    (node) => node.id.toLowerCase() === local || node.computerName?.toLowerCase() === local,
  )
  if (matches.length === 1) return matches[0] as ProvisionedClusterNode
  if (matches.length > 1)
    throw new Error(`computer '${computerName}' matches several mesh nodes; pass -TelegramMeshNode`)
  if (cluster.nodes.length === 1) return cluster.nodes[0] as ProvisionedClusterNode
  throw new Error(
    `computer '${computerName}' matches no mesh node (${cluster.nodes.map((node) => node.id).join(', ')}); set computerName in the template or pass -TelegramMeshNode`,
  )
}
