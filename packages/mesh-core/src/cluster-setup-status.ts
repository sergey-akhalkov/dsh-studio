/** Durable cluster setup status shared by consumers that must not activate Remote agents. */
import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isRecord } from './guards.js'

export type ClusterSetupStatusValue = 'configured' | 'unconfigured' | 'unknown'

export interface ClusterSetupStatus {
  readonly status: ClusterSetupStatusValue
  readonly previouslyConfigured: boolean
  readonly clusterId?: string
  readonly removalId?: string
  readonly reason?: string
}

export interface ClusterSetupStatusWrite {
  readonly status: 'configured' | 'unconfigured'
  readonly previouslyConfigured?: boolean
  readonly clusterId?: string
  readonly removalId?: string
  readonly updatedAt?: string
}

const SCHEMA = 1
const STATUS_FILE = 'placement-setup.json'
const CLUSTER_FILE = 'cluster.json'
const IDENTITY_FILE = 'identity.json'
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const CLUSTER_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

type FileRead<T> =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'valid'; readonly value: T }

interface ClusterConfigState {
  readonly setupEnabled: boolean
  readonly clusterId: string
  readonly nodeId: string
}

interface IdentityState {
  readonly nodeId: string
}

interface StatusRecord {
  readonly status: 'configured' | 'unconfigured'
  readonly previouslyConfigured: boolean
  readonly clusterId?: string
  readonly removalId?: string
  readonly updatedAt: string
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function readJsonRecord(path: string): FileRead<Record<string, unknown>> {
  if (!existsSync(path)) return { kind: 'missing' }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return { kind: 'invalid' }
  }
  return isRecord(parsed) ? { kind: 'valid', value: parsed } : { kind: 'invalid' }
}

function readClusterConfig(stateDir: string): FileRead<ClusterConfigState> {
  const file = readJsonRecord(join(stateDir, CLUSTER_FILE))
  if (file.kind !== 'valid') return file.kind === 'missing' ? file : { kind: 'invalid' }
  const value = file.value
  if (
    value['schema'] !== SCHEMA ||
    typeof value['setupEnabled'] !== 'boolean' ||
    typeof value['clusterId'] !== 'string' ||
    !CLUSTER_ID_PATTERN.test(value['clusterId']) ||
    typeof value['nodeId'] !== 'string' ||
    !ID_PATTERN.test(value['nodeId']) ||
    !nonEmptyString(value['rpId']) ||
    !nonEmptyString(value['origin']) ||
    (value['role'] !== 'voter' && value['role'] !== 'worker' && value['role'] !== 'both') ||
    (value['label'] !== undefined && typeof value['label'] !== 'string')
  ) {
    return { kind: 'invalid' }
  }
  return {
    kind: 'valid',
    value: {
      setupEnabled: value['setupEnabled'],
      clusterId: value['clusterId'],
      nodeId: value['nodeId'],
    },
  }
}

function readIdentity(stateDir: string): FileRead<IdentityState> {
  const file = readJsonRecord(join(stateDir, IDENTITY_FILE))
  if (file.kind !== 'valid') return file.kind === 'missing' ? file : { kind: 'invalid' }
  const value = file.value
  if (
    value['schema'] !== SCHEMA ||
    typeof value['nodeId'] !== 'string' ||
    !ID_PATTERN.test(value['nodeId']) ||
    typeof value['publicKey'] !== 'string' ||
    value['publicKey'].trim() === '' ||
    typeof value['privateKey'] !== 'string' ||
    value['privateKey'] === ''
  ) {
    return { kind: 'invalid' }
  }
  try {
    const privateKey = createPrivateKey(value['privateKey'])
    const derived = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
    if (Buffer.from(derived).toString('base64') !== value['publicKey']) {
      return { kind: 'invalid' }
    }
  } catch {
    return { kind: 'invalid' }
  }
  return { kind: 'valid', value: { nodeId: value['nodeId'] } }
}

function readStatusRecord(stateDir: string): FileRead<StatusRecord> {
  const file = readJsonRecord(clusterSetupStatusPath(stateDir))
  if (file.kind !== 'valid') return file.kind === 'missing' ? file : { kind: 'invalid' }
  const value = file.value
  if (
    value['schema'] !== SCHEMA ||
    (value['status'] !== 'configured' && value['status'] !== 'unconfigured') ||
    typeof value['previouslyConfigured'] !== 'boolean' ||
    !nonEmptyString(value['updatedAt']) ||
    (value.clusterId !== undefined && !nonEmptyString(value.clusterId)) ||
    (value.removalId !== undefined && !nonEmptyString(value.removalId))
  ) {
    return { kind: 'invalid' }
  }
  if (value['status'] === 'configured') {
    if (
      value['clusterId'] === undefined ||
      value['previouslyConfigured'] !== true ||
      value['removalId'] !== undefined
    ) {
      return { kind: 'invalid' }
    }
  } else if (
    value['previouslyConfigured'] === false &&
    (value['clusterId'] !== undefined || value['removalId'] !== undefined)
  ) {
    return { kind: 'invalid' }
  }
  return {
    kind: 'valid',
    value: {
      status: value['status'],
      previouslyConfigured: value['previouslyConfigured'],
      ...(value['clusterId'] === undefined ? {} : { clusterId: value['clusterId'] }),
      ...(value['removalId'] === undefined ? {} : { removalId: value['removalId'] }),
      updatedAt: value['updatedAt'],
    },
  }
}

function unknown(reason: string, previouslyConfigured: boolean): ClusterSetupStatus {
  return { status: 'unknown', previouslyConfigured, reason }
}

export function clusterSetupStatusPath(stateDir: string): string {
  return join(stateDir, STATUS_FILE)
}

export function readClusterSetupStatus(stateDir: string): ClusterSetupStatus {
  const record = readStatusRecord(stateDir)
  const cluster = readClusterConfig(stateDir)
  const identity = readIdentity(stateDir)
  const clusterPreviouslyConfigured = cluster.kind === 'valid'

  if (record.kind === 'invalid') {
    return unknown(
      'cluster setup status record is unreadable or invalid',
      clusterPreviouslyConfigured,
    )
  }
  if (record.kind === 'valid') {
    const saved = record.value
    if (saved.status === 'configured') {
      if (
        saved.clusterId === undefined ||
        cluster.kind !== 'valid' ||
        cluster.value.setupEnabled !== true ||
        cluster.value.clusterId !== saved.clusterId
      ) {
        return unknown(
          'configured cluster state is missing, corrupt, or inconsistent',
          saved.previouslyConfigured || clusterPreviouslyConfigured,
        )
      }
      if (identity.kind !== 'valid') {
        return unknown(
          'configured cluster node identity is missing or invalid',
          saved.previouslyConfigured,
        )
      }
      if (cluster.value.nodeId !== identity.value.nodeId) {
        return unknown(
          'cluster configuration and node identity disagree',
          saved.previouslyConfigured,
        )
      }
      return {
        status: 'configured',
        previouslyConfigured: saved.previouslyConfigured,
        clusterId: saved.clusterId,
      }
    }
    if (cluster.kind === 'invalid' || identity.kind === 'invalid') {
      return unknown(
        'removed cluster state is corrupt or unreadable',
        saved.previouslyConfigured || clusterPreviouslyConfigured,
      )
    }
    if (!saved.previouslyConfigured) {
      if (cluster.kind !== 'missing' || identity.kind !== 'missing') {
        return unknown('removed status contradicts present cluster state', false)
      }
      return { status: 'unconfigured', previouslyConfigured: false }
    }
    if (cluster.kind === 'valid' && cluster.value.setupEnabled === true) {
      return unknown('cluster configuration conflicts with the recorded removed setup', true)
    }
    if (
      cluster.kind === 'valid' &&
      saved.clusterId !== undefined &&
      saved.clusterId !== cluster.value.clusterId
    ) {
      return unknown('removed status and cluster configuration disagree', true)
    }
    if (
      cluster.kind === 'valid' &&
      identity.kind === 'valid' &&
      cluster.value.nodeId !== identity.value.nodeId
    ) {
      return unknown('cluster configuration and node identity disagree', true)
    }
    return {
      status: 'unconfigured',
      previouslyConfigured: true,
      ...(saved.clusterId === undefined ? {} : { clusterId: saved.clusterId }),
      ...(saved.removalId === undefined ? {} : { removalId: saved.removalId }),
    }
  }

  if (cluster.kind === 'invalid') {
    return unknown('cluster configuration is unreadable or invalid', false)
  }
  if (identity.kind === 'invalid') {
    return unknown('node identity is unreadable or invalid', clusterPreviouslyConfigured)
  }
  if (cluster.kind === 'missing') {
    return { status: 'unconfigured', previouslyConfigured: false }
  }
  if (identity.kind === 'valid' && cluster.value.nodeId !== identity.value.nodeId) {
    return unknown('cluster configuration and node identity disagree', true)
  }
  if (cluster.value.setupEnabled) {
    if (identity.kind !== 'valid') {
      return unknown('configured cluster is missing its node identity', true)
    }
    return {
      status: 'configured',
      previouslyConfigured: true,
      clusterId: cluster.value.clusterId,
    }
  }
  return {
    status: 'unconfigured',
    previouslyConfigured: true,
    clusterId: cluster.value.clusterId,
    removalId: `legacy:${cluster.value.clusterId}`,
  }
}

export function writeClusterSetupStatus(stateDir: string, value: ClusterSetupStatusWrite): void {
  if (!isRecord(value)) throw new TypeError('cluster setup status write must be an object')
  if (value.status !== 'configured' && value.status !== 'unconfigured') {
    throw new TypeError('cluster setup status must be configured or unconfigured')
  }
  if (value.previouslyConfigured !== undefined && typeof value.previouslyConfigured !== 'boolean') {
    throw new TypeError('previouslyConfigured must be a boolean')
  }
  if (value.clusterId !== undefined && !nonEmptyString(value.clusterId)) {
    throw new TypeError('clusterId must be a non-empty string')
  }
  if (value.removalId !== undefined && !nonEmptyString(value.removalId)) {
    throw new TypeError('removalId must be a non-empty string')
  }
  const updatedAt = value.updatedAt ?? new Date().toISOString()
  if (!nonEmptyString(updatedAt)) {
    throw new TypeError('updatedAt must be a non-empty string')
  }
  const previouslyConfigured = value.previouslyConfigured ?? value.status === 'configured'
  if (value.status === 'configured') {
    if (value.clusterId === undefined) {
      throw new TypeError('configured status requires clusterId')
    }
    if (previouslyConfigured !== true) {
      throw new TypeError('configured status requires previouslyConfigured true')
    }
    if (value.removalId !== undefined) {
      throw new TypeError('configured status cannot include removalId')
    }
  } else if (
    !previouslyConfigured &&
    (value.clusterId !== undefined || value.removalId !== undefined)
  ) {
    throw new TypeError('fresh unconfigured status cannot include clusterId or removalId')
  }
  const record = {
    schema: SCHEMA,
    status: value.status,
    previouslyConfigured,
    ...(value.clusterId === undefined ? {} : { clusterId: value.clusterId }),
    ...(value.removalId === undefined ? {} : { removalId: value.removalId }),
    updatedAt,
  }
  const file = clusterSetupStatusPath(stateDir)
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, file)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      // The temporary file may not exist when directory creation or rename failed.
    }
    throw error
  }
}
