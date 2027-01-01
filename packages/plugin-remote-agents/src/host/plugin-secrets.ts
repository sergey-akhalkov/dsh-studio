/** Protected post-join secret delivery over the authenticated peer mesh. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ClusterError } from './cluster.js'
import type { ClusterPluginStatus } from './plugin-service.js'

export interface PluginSecretDescriptor {
  readonly secretId: string
  readonly revision: number
  readonly digest: string
  readonly required: boolean
  readonly exportable: boolean
  readonly updatedAt: number
  readonly updatedBy: string
}

export interface PluginSecretAcknowledgement {
  readonly secretId: string
  readonly revision: number
  readonly digest: string
  readonly from: string
}

export interface PluginSecretStore {
  read(secretId: string): Promise<string | undefined> | string | undefined
  write(secretId: string, value: string): Promise<void> | void
  remove?(secretId: string): Promise<void> | void
}

export type PluginSecretState = 'ready' | 'missing' | 'non-exportable'

export interface PluginSecretReadinessEntry {
  readonly secretId: string
  readonly required: boolean
  readonly state: PluginSecretState
  readonly revision?: number
  readonly digest?: string
}

export interface PluginSecretReadiness {
  readonly requiredReady: boolean
  readonly coreReady: boolean
  readonly allReady: boolean
  readonly degraded: boolean
  readonly entries: readonly PluginSecretReadinessEntry[]
}

export interface PublishPluginSecretInput {
  readonly secretId: string
  readonly value: string
  readonly required?: boolean
  readonly exportable?: boolean
}

export interface ClusterSecretTransport {
  status(): Pick<ClusterPluginStatus, 'configured' | 'nodeId' | 'voters' | 'workers'>
  registerPeerRpc(
    method: string,
    handler: (params: unknown, from: string) => unknown | Promise<unknown>,
  ): () => void
  callPeer<T>(
    nodeId: string,
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
}

export interface ClusterSecretProvisionerOptions {
  readonly cluster: ClusterSecretTransport
  readonly store: PluginSecretStore
  readonly now?: () => number
  readonly statePath?: string
  readonly pollIntervalMs?: number
}

export interface DshCredentialRecordLike {
  readonly kind?: unknown
  readonly key?: unknown
}

export interface DshCredentialsServiceLike {
  readRecord(key: string): Promise<DshCredentialRecordLike | undefined>
  modifyRecord(
    key: string,
    mutate: (
      current: DshCredentialRecordLike | undefined,
    ) => Promise<DshCredentialRecordLike | undefined>,
  ): Promise<DshCredentialRecordLike | undefined>
  deleteRecord?(key: string): Promise<void>
}

export const PLUGIN_SECRET_RPC_METHODS = {
  manifest: 'plugin.remote-agents.secret.manifest',
  fetch: 'plugin.remote-agents.secret.fetch',
  ack: 'plugin.remote-agents.secret.ack',
} as const

const SECRET_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,32}\/[a-z0-9][a-z0-9._-]{0,64}$/
const DIGEST_PATTERN = /^[0-9a-f]{64}$/
const DSH_RECORD_KEY_PATTERN = /^[a-z0-9-]+\/[a-z0-9-]+$/
const FETCH_TIMEOUT_MS = 5000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function digestOf(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function cloneDescriptor(descriptor: PluginSecretDescriptor): PluginSecretDescriptor {
  return {
    secretId: descriptor.secretId,
    revision: descriptor.revision,
    digest: descriptor.digest,
    required: descriptor.required,
    exportable: descriptor.exportable,
    updatedAt: descriptor.updatedAt,
    updatedBy: descriptor.updatedBy,
  }
}

function descriptorKey(secretId: string, revision: number): string {
  return `${secretId}@${revision}`
}

function validDescriptor(value: unknown): value is PluginSecretDescriptor {
  if (!isRecord(value)) return false
  const allowedKeys = [
    'secretId',
    'revision',
    'digest',
    'required',
    'exportable',
    'updatedAt',
    'updatedBy',
  ]
  const keys = Object.keys(value)
  if (keys.length !== allowedKeys.length || !allowedKeys.every((key) => key in value)) {
    return false
  }
  return (
    typeof value.secretId === 'string' &&
    SECRET_ID_PATTERN.test(value.secretId) &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) >= 1 &&
    typeof value.digest === 'string' &&
    DIGEST_PATTERN.test(value.digest) &&
    typeof value.required === 'boolean' &&
    typeof value.exportable === 'boolean' &&
    typeof value.updatedAt === 'number' &&
    Number.isFinite(value.updatedAt) &&
    typeof value.updatedBy === 'string' &&
    value.updatedBy.length > 0 &&
    value.updatedBy.length <= 128
  )
}

function compareDescriptors(
  incoming: PluginSecretDescriptor,
  existing: PluginSecretDescriptor,
): number {
  if (incoming.revision !== existing.revision) return incoming.revision - existing.revision
  if (incoming.digest !== existing.digest) return incoming.digest.localeCompare(existing.digest)
  if (incoming.exportable !== existing.exportable) return incoming.exportable ? -1 : 1
  if (incoming.required !== existing.required) return incoming.required ? 1 : -1
  if (incoming.updatedAt !== existing.updatedAt) return incoming.updatedAt - existing.updatedAt
  return incoming.updatedBy.localeCompare(existing.updatedBy)
}

/** DSH credentials-record adapter; the derived key is not a secret value. */
export function createDshSecretStore(
  credentials: () => DshCredentialsServiceLike | undefined,
): PluginSecretStore {
  const keyOf = (secretId: string) =>
    `dsh-studio-remote-agents/secret-${Buffer.from(secretId, 'utf8').toString('hex')}`
  const legacyKeyOf = (secretId: string) =>
    `dsh-studio-remote-agents/secret-${Buffer.from(secretId, 'utf8').toString('base64url')}`
  const readableLegacyKey = (secretId: string): string | undefined => {
    const legacy = legacyKeyOf(secretId)
    return legacy !== keyOf(secretId) && DSH_RECORD_KEY_PATTERN.test(legacy) ? legacy : undefined
  }
  const requireStore = () => {
    const service = credentials()
    if (service === undefined) {
      throw new ClusterError('invalid-state', 'DSH credentials store is unavailable')
    }
    return service
  }
  return {
    async read(secretId) {
      const service = requireStore()
      const legacy = readableLegacyKey(secretId)
      const record =
        (await service.readRecord(keyOf(secretId))) ??
        (legacy === undefined ? undefined : await service.readRecord(legacy))
      if (record === undefined) return undefined
      if (record.kind !== 'api-key' || typeof record.key !== 'string') {
        throw new ClusterError('invalid-state', 'stored credential record is unusable')
      }
      return record.key
    },
    async write(secretId, value) {
      const service = requireStore()
      const key = keyOf(secretId)
      const stored = await service.modifyRecord(key, async () => ({ kind: 'api-key', key: value }))
      if (stored?.kind !== 'api-key' || stored.key !== value) {
        throw new ClusterError('invalid-state', 'DSH credentials store did not retain the secret')
      }
      const legacy = readableLegacyKey(secretId)
      if (legacy !== undefined && service.deleteRecord !== undefined) {
        await service.deleteRecord(legacy)
      }
    },
    async remove(secretId) {
      const service = requireStore()
      if (service.deleteRecord === undefined) return
      await service.deleteRecord(keyOf(secretId))
      const legacy = readableLegacyKey(secretId)
      if (legacy !== undefined) await service.deleteRecord(legacy)
    },
  }
}

export class ClusterSecretProvisioner {
  private readonly cluster: ClusterSecretTransport
  private readonly store: PluginSecretStore
  private readonly now: () => number
  private readonly statePath: string | undefined
  private readonly pollIntervalMs: number
  private readonly descriptors = new Map<string, PluginSecretDescriptor>()
  private readonly acknowledgements = new Map<string, PluginSecretAcknowledgement>()
  private readonly secretLocks = new Map<string, Promise<void>>()
  private readonly disposers: Array<() => void> = []
  private timer: ReturnType<typeof setInterval> | undefined
  private syncing: Promise<void> | undefined

  constructor(options: ClusterSecretProvisionerOptions) {
    this.cluster = options.cluster
    this.store = options.store
    this.now = options.now ?? Date.now
    this.statePath = options.statePath
    this.pollIntervalMs = options.pollIntervalMs ?? 5000
    this.loadDescriptors()
    this.disposers.push(
      this.cluster.registerPeerRpc(PLUGIN_SECRET_RPC_METHODS.manifest, async () => ({
        descriptors: this.listSecrets(),
      })),
      this.cluster.registerPeerRpc(
        PLUGIN_SECRET_RPC_METHODS.fetch,
        async (params, from) => await this.handleFetch(params, from),
      ),
      this.cluster.registerPeerRpc(PLUGIN_SECRET_RPC_METHODS.ack, async (params, from) =>
        this.handleAck(params, from),
      ),
    )
  }

  listSecrets(): readonly PluginSecretDescriptor[] {
    return [...this.descriptors.values()]
      .sort((left, right) => left.secretId.localeCompare(right.secretId))
      .map(cloneDescriptor)
  }

  getSecretDescriptor(secretId: string): PluginSecretDescriptor | undefined {
    const descriptor = this.descriptors.get(secretId)
    return descriptor === undefined ? undefined : cloneDescriptor(descriptor)
  }

  receivedAcknowledgements(): readonly PluginSecretAcknowledgement[] {
    return [...this.acknowledgements.values()].map((ack) => ({ ...ack }))
  }

  async publishSecret(input: PublishPluginSecretInput): Promise<PluginSecretDescriptor> {
    if (!SECRET_ID_PATTERN.test(input.secretId)) {
      throw new ClusterError('invalid-request', 'secret id must match <namespace>/<name>')
    }
    if (typeof input.value !== 'string' || input.value.length === 0) {
      throw new ClusterError('invalid-request', 'secret value must be a non-empty string')
    }
    return await this.runExclusive(input.secretId, async () => {
      const existing = this.descriptors.get(input.secretId)
      const previous = await this.store.read(input.secretId)
      const revision = (existing?.revision ?? 0) + 1
      const descriptor: PluginSecretDescriptor = {
        secretId: input.secretId,
        revision,
        digest: digestOf(input.value),
        required: input.required === true,
        exportable: input.exportable !== false,
        updatedAt: this.now(),
        updatedBy: this.cluster.status().nodeId ?? 'local',
      }
      await this.store.write(input.secretId, input.value)
      try {
        this.descriptors.set(input.secretId, descriptor)
        this.saveDescriptors()
      } catch (error) {
        if (previous === undefined) await this.store.remove?.(input.secretId)
        else await this.store.write(input.secretId, previous)
        if (existing === undefined) this.descriptors.delete(input.secretId)
        else this.descriptors.set(input.secretId, existing)
        throw error
      }
      return cloneDescriptor(descriptor)
    })
  }

  async secretReadiness(
    requests: readonly { readonly secretId: string; readonly required: boolean }[],
  ): Promise<PluginSecretReadiness> {
    const entries: PluginSecretReadinessEntry[] = []
    for (const request of requests) {
      const descriptor = this.descriptors.get(request.secretId)
      const value = descriptor === undefined ? undefined : await this.readVerified(descriptor)
      entries.push({
        secretId: request.secretId,
        required: request.required,
        state:
          value !== undefined
            ? 'ready'
            : descriptor !== undefined && !descriptor.exportable
              ? 'non-exportable'
              : 'missing',
        ...(descriptor === undefined
          ? {}
          : { revision: descriptor.revision, digest: descriptor.digest }),
      })
    }
    const requiredReady = entries
      .filter((entry) => entry.required)
      .every((entry) => entry.state === 'ready')
    const allReady = entries.every((entry) => entry.state === 'ready')
    return {
      requiredReady,
      coreReady: requiredReady,
      allReady,
      degraded: entries.some((entry) => !entry.required && entry.state !== 'ready'),
      entries,
    }
  }

  async syncSecrets(peerIds?: readonly string[]): Promise<void> {
    if (this.syncing !== undefined) return await this.syncing
    this.syncing = this.syncOnce(peerIds).finally(() => {
      this.syncing = undefined
    })
    return await this.syncing
  }

  start(): void {
    if (this.timer !== undefined || this.pollIntervalMs <= 0) return
    void this.syncSecrets().catch(() => undefined)
    this.timer = setInterval(() => {
      void this.syncSecrets().catch(() => undefined)
    }, this.pollIntervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer === undefined) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  dispose(): void {
    this.stop()
    for (const dispose of this.disposers.splice(0)) dispose()
  }

  private async syncOnce(peerIds?: readonly string[]): Promise<void> {
    const status = this.cluster.status()
    if (!status.configured || status.nodeId === null) return
    const peers = (peerIds ?? [...new Set([...status.voters, ...status.workers])]).filter(
      (peer) => peer !== status.nodeId,
    )
    const peerDescriptors = new Map<string, PluginSecretDescriptor[]>()
    for (const peer of peers) {
      try {
        const response = await this.cluster.callPeer<unknown>(
          peer,
          PLUGIN_SECRET_RPC_METHODS.manifest,
          {},
          { timeoutMs: FETCH_TIMEOUT_MS },
        )
        if (!isRecord(response) || !Array.isArray(response.descriptors)) continue
        const valid = response.descriptors.filter(validDescriptor)
        peerDescriptors.set(peer, valid)
        this.mergeDescriptors(valid)
      } catch {
        // Offline, revoked or unreachable peers are retried on the next sync.
      }
    }
    const changed = this.descriptors.size > 0
    if (changed) this.saveDescriptors()

    for (const descriptor of [...this.descriptors.values()]) {
      if ((await this.readVerified(descriptor)) !== undefined) continue
      if (!descriptor.exportable) continue
      const candidates = peers.filter((peer) =>
        peerDescriptors
          .get(peer)
          ?.some(
            (candidate) =>
              candidate.secretId === descriptor.secretId &&
              candidate.revision === descriptor.revision &&
              candidate.digest === descriptor.digest,
          ),
      )
      const ordered = candidates.length > 0 ? candidates : peers
      for (const peer of ordered) {
        try {
          const response = await this.cluster.callPeer<unknown>(
            peer,
            PLUGIN_SECRET_RPC_METHODS.fetch,
            {
              secretId: descriptor.secretId,
              revision: descriptor.revision,
              digest: descriptor.digest,
            },
            { timeoutMs: FETCH_TIMEOUT_MS },
          )
          if (
            !isRecord(response) ||
            response.secretId !== descriptor.secretId ||
            response.revision !== descriptor.revision ||
            response.digest !== descriptor.digest ||
            typeof response.value !== 'string' ||
            digestOf(response.value) !== descriptor.digest
          ) {
            continue
          }
          const fetchedValue: string = response.value
          const installed = await this.runExclusive(descriptor.secretId, async () => {
            const current = this.descriptors.get(descriptor.secretId)
            if (current?.revision !== descriptor.revision || current.digest !== descriptor.digest) {
              return false
            }
            await this.store.write(descriptor.secretId, fetchedValue)
            return true
          })
          if (!installed) continue
          const ack: PluginSecretAcknowledgement = {
            secretId: descriptor.secretId,
            revision: descriptor.revision,
            digest: descriptor.digest,
            from: status.nodeId,
          }
          await this.cluster.callPeer(
            peer,
            PLUGIN_SECRET_RPC_METHODS.ack,
            {
              secretId: ack.secretId,
              revision: ack.revision,
              digest: ack.digest,
            },
            { timeoutMs: FETCH_TIMEOUT_MS },
          )
          break
        } catch {
          // Try the next peer; no placeholder is written on failure.
        }
      }
    }
  }

  private mergeDescriptors(incoming: readonly PluginSecretDescriptor[]): void {
    for (const descriptor of incoming) {
      const existing = this.descriptors.get(descriptor.secretId)
      if (existing !== undefined && compareDescriptors(descriptor, existing) <= 0) continue
      this.descriptors.set(descriptor.secretId, cloneDescriptor(descriptor))
    }
  }

  private async runExclusive<T>(secretId: string, task: () => Promise<T> | T): Promise<T> {
    const previous = this.secretLocks.get(secretId) ?? Promise.resolve()
    const result = previous.then(task)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    this.secretLocks.set(secretId, settled)
    void settled.then(() => {
      if (this.secretLocks.get(secretId) === settled) this.secretLocks.delete(secretId)
    })
    return await result
  }

  private async readVerified(descriptor: PluginSecretDescriptor): Promise<string | undefined> {
    try {
      const value = await this.store.read(descriptor.secretId)
      if (typeof value !== 'string' || digestOf(value) !== descriptor.digest) return undefined
      return value
    } catch {
      return undefined
    }
  }

  private async handleFetch(params: unknown, _from: string): Promise<unknown> {
    if (
      !isRecord(params) ||
      typeof params.secretId !== 'string' ||
      !Number.isSafeInteger(params.revision) ||
      typeof params.digest !== 'string'
    ) {
      throw new ClusterError('invalid-request', 'secret fetch request is invalid')
    }
    const descriptor = this.descriptors.get(params.secretId)
    if (
      descriptor === undefined ||
      descriptor.revision !== params.revision ||
      descriptor.digest !== params.digest
    ) {
      throw new ClusterError('revision-mismatch', 'secret revision is unavailable')
    }
    if (!descriptor.exportable) {
      throw new ClusterError('secret-not-exportable', 'secret is not exportable')
    }
    const value = await this.readVerified(descriptor)
    if (value === undefined) {
      throw new ClusterError('secret-unavailable', 'secret value is unavailable')
    }
    return {
      secretId: descriptor.secretId,
      revision: descriptor.revision,
      digest: descriptor.digest,
      value,
    }
  }

  private handleAck(params: unknown, from: string): unknown {
    if (
      !isRecord(params) ||
      typeof params.secretId !== 'string' ||
      !Number.isSafeInteger(params.revision) ||
      typeof params.digest !== 'string'
    ) {
      throw new ClusterError('invalid-request', 'secret acknowledgement is invalid')
    }
    const descriptor = this.descriptors.get(params.secretId)
    if (
      descriptor === undefined ||
      descriptor.revision !== params.revision ||
      descriptor.digest !== params.digest
    ) {
      throw new ClusterError('binding-mismatch', 'secret acknowledgement does not match a revision')
    }
    const ack: PluginSecretAcknowledgement = {
      secretId: descriptor.secretId,
      revision: descriptor.revision,
      digest: descriptor.digest,
      from,
    }
    this.acknowledgements.set(descriptorKey(ack.secretId, ack.revision), ack)
    return { ok: true }
  }

  private loadDescriptors(): void {
    if (this.statePath === undefined || !existsSync(this.statePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.statePath, 'utf8')) as unknown
      if (!isRecord(raw) || raw.schema !== 1 || !Array.isArray(raw.descriptors)) return
      for (const descriptor of raw.descriptors) {
        if (validDescriptor(descriptor)) {
          this.descriptors.set(descriptor.secretId, cloneDescriptor(descriptor))
        }
      }
    } catch {
      // Corrupt descriptor metadata is ignored; peers can republish metadata without values.
    }
  }

  private saveDescriptors(): void {
    if (this.statePath === undefined) return
    mkdirSync(dirname(this.statePath), { recursive: true })
    const temporary = `${this.statePath}.tmp`
    writeFileSync(
      temporary,
      JSON.stringify({ schema: 1, descriptors: this.listSecrets() }, null, 2),
      'utf8',
    )
    renameSync(temporary, this.statePath)
  }
}
