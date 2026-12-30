/** Versioned Hindsight settings schema, strict remote/branch validation and local/cluster store. */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const HINDSIGHT_SETTINGS_NAMESPACE = 'hindsight-memory'
export const HINDSIGHT_SETTINGS_SCHEMA_VERSION = 1

export const HINDSIGHT_SCHEDULE_MINUTES = [5, 15, 60] as const
export type HindsightScheduleMinutes = (typeof HINDSIGHT_SCHEDULE_MINUTES)[number]

export interface HindsightSettingsV1 {
  readonly schemaVersion: 1
  readonly enabled: boolean
  readonly remote: {
    readonly url: string | null
    readonly branch: string | null
  }
  readonly backup: {
    readonly scheduleMinutes: HindsightScheduleMinutes
  }
  readonly llm: {
    readonly provider: string
    readonly model: string
  }
  readonly failover: {
    readonly absenceTimeoutMs: number
  }
  readonly outage: {
    readonly escalationThresholdMs: number
  }
}

export const DEFAULT_HINDSIGHT_SETTINGS: HindsightSettingsV1 = Object.freeze({
  schemaVersion: 1,
  enabled: true,
  remote: { url: null, branch: null },
  backup: { scheduleMinutes: 5 as HindsightScheduleMinutes },
  llm: { provider: 'deepseek', model: 'deepseek-chat' },
  failover: { absenceTimeoutMs: 300_000 },
  outage: { escalationThresholdMs: 10_800_000 },
})

export type RemoteUrlParseResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: string }

function hasForbiddenControlOrWhitespace(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)
    if (code !== undefined && (code <= 0x1f || code === 0x7f || /\s/u.test(character))) return true
  }
  return false
}

function validHostname(hostname: string): boolean {
  if (hostname === '' || hostname.includes('..')) return false
  if (hostname.startsWith('.') || hostname.endsWith('.')) return false
  // Hostname, IPv4 or bracketed IPv6 accepted by URL already; reject path-like/control input.
  return !/[\\/?#@\s]/u.test(hostname)
}

/**
 * Strict remote parser shared by Client and Host. Only credential-free HTTPS,
 * literal ssh://git@host/path and scp-like git@host:path forms are accepted.
 */
export function parseHindsightRemoteUrl(value: unknown): RemoteUrlParseResult {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, reason: 'remote URL is required' }
  }
  if (value !== value.trim()) {
    return { ok: false, reason: 'remote URL must not contain surrounding whitespace' }
  }
  if (hasForbiddenControlOrWhitespace(value)) {
    return { ok: false, reason: 'remote URL must not contain whitespace or control characters' }
  }
  if (value.includes('\\')) {
    return { ok: false, reason: 'remote URL must not contain backslashes or local paths' }
  }
  if (
    /^[A-Za-z]:[\\/]/u.test(value) ||
    value.startsWith('/') ||
    value.startsWith('./') ||
    value.startsWith('../')
  ) {
    return { ok: false, reason: 'local paths are not remote URLs' }
  }
  if (value.includes('?') || value.includes('#')) {
    return { ok: false, reason: 'remote URL must not contain a query or fragment' }
  }
  const scp = /^git@([^:/@]+):([^@]+)$/u.exec(value)
  if (scp !== null && !value.includes('://')) {
    const host = scp[1] ?? ''
    const path = scp[2] ?? ''
    if (!validHostname(host)) return { ok: false, reason: 'remote host is invalid' }
    if (path === '' || path.startsWith('/') || path.includes(':')) {
      return { ok: false, reason: 'scp-style remote path is invalid' }
    }
    if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return { ok: false, reason: 'scp-style remote path is invalid' }
    }
    return { ok: true, value: `git@${host}:${path}` }
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { ok: false, reason: 'remote URL is not valid' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'ssh:') {
    return { ok: false, reason: 'only https:// and ssh://git@ remotes are supported' }
  }
  if (url.search !== '' || url.hash !== '') {
    return { ok: false, reason: 'remote URL must not contain a query or fragment' }
  }
  if (url.password !== '') return { ok: false, reason: 'remote URL must not embed a password' }
  if (url.protocol === 'https:') {
    if (url.username !== '') return { ok: false, reason: 'remote URL must not embed userinfo' }
  } else if (url.username !== 'git') {
    return { ok: false, reason: 'ssh remote URL must use literal git@ username' }
  }
  if (!validHostname(url.hostname)) return { ok: false, reason: 'remote host is invalid' }
  if (url.pathname === '' || url.pathname === '/') {
    return { ok: false, reason: 'remote URL requires a repository path' }
  }
  const segments = url.pathname.split('/').slice(1)
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, reason: 'remote repository path is invalid' }
  }
  return { ok: true, value: url.toString().replace(/\/$/u, '') }
}

export function isValidHindsightRemoteUrl(value: unknown): value is string {
  return parseHindsightRemoteUrl(value).ok
}

/** Git ref rules for a branch name (no command execution, no control/ref syntax). */
export function isValidHindsightBranch(value: unknown): value is string {
  if (typeof value !== 'string' || value === '') return false
  if (value === '@' || value.startsWith('-') || value.startsWith('.') || value.startsWith('/'))
    return false
  if (value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false
  if (hasForbiddenControlOrWhitespace(value)) return false
  if (/[~^:?*[\\]/u.test(value)) return false
  if (value.includes('..') || value.includes('@{') || value.includes('//')) return false
  if (
    value
      .split('/')
      .some(
        (component) => component === '' || component.startsWith('.') || component.endsWith('.lock'),
      )
  ) {
    return false
  }
  return /^[A-Za-z0-9._/-]+$/u.test(value)
}

export function isHindsightScheduleMinutes(value: unknown): value is HindsightScheduleMinutes {
  return value === 5 || value === 15 || value === 60
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  const actual = Object.keys(record)
  if (actual.length !== keys.length) {
    const extra = actual.find((key) => !keys.includes(key))
    const missing = keys.find((key) => !(key in record))
    return extra === undefined ? `missing field ${missing ?? 'unknown'}` : `unknown field ${extra}`
  }
  for (const key of keys) if (!(key in record)) return `missing field ${key}`
  return undefined
}

const SECRET_KEY_PATTERN =
  /(secret|token|password|passwd|api[_-]?key|credential|private[_-]?key|authorization)/iu

function secretFieldPath(value: unknown, path = ''): string | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = secretFieldPath(value[index], `${path}[${index}]`)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  for (const [key, entry] of Object.entries(value)) {
    const child = path === '' ? key : `${path}.${key}`
    if (SECRET_KEY_PATTERN.test(key)) return child
    const hit = secretFieldPath(entry, child)
    if (hit !== undefined) return hit
  }
  return undefined
}

export type SettingsValidationResult =
  | { readonly ok: true; readonly settings: HindsightSettingsV1 }
  | { readonly ok: false; readonly field: string; readonly reason: string }

export function validateHindsightSettings(input: unknown): SettingsValidationResult {
  if (!isRecord(input))
    return { ok: false, field: 'settings', reason: 'settings must be a complete object' }
  const secretHit = secretFieldPath(input)
  if (secretHit !== undefined) {
    return {
      ok: false,
      field: secretHit,
      reason: 'secret-bearing fields are not allowed in Hindsight settings',
    }
  }
  const topKeys = ['schemaVersion', 'enabled', 'remote', 'backup', 'llm', 'failover', 'outage']
  const topError = exactKeys(input, topKeys)
  if (topError !== undefined) return { ok: false, field: 'settings', reason: topError }
  if (input.schemaVersion !== HINDSIGHT_SETTINGS_SCHEMA_VERSION) {
    return { ok: false, field: 'schemaVersion', reason: 'schemaVersion must be exactly 1' }
  }
  if (typeof input.enabled !== 'boolean') {
    return { ok: false, field: 'enabled', reason: 'enabled must be a boolean' }
  }
  if (!isRecord(input.remote))
    return { ok: false, field: 'remote', reason: 'remote must be an object' }
  const remoteError = exactKeys(input.remote, ['url', 'branch'])
  if (remoteError !== undefined) return { ok: false, field: 'remote', reason: remoteError }
  const url = input.remote.url
  const branch = input.remote.branch
  if (url !== null && typeof url !== 'string') {
    return { ok: false, field: 'remote.url', reason: 'remote.url must be a string or null' }
  }
  if (branch !== null && typeof branch !== 'string') {
    return { ok: false, field: 'remote.branch', reason: 'remote.branch must be a string or null' }
  }
  if ((url === null) !== (branch === null)) {
    return {
      ok: false,
      field: 'remote',
      reason: 'remote.url and remote.branch must both be set or both be null',
    }
  }
  if (url !== null) {
    const parsed = parseHindsightRemoteUrl(url)
    if (!parsed.ok) return { ok: false, field: 'remote.url', reason: parsed.reason }
  }
  if (branch !== null && !isValidHindsightBranch(branch)) {
    return {
      ok: false,
      field: 'remote.branch',
      reason: 'remote.branch is not a valid Git branch name',
    }
  }
  if (!isRecord(input.backup))
    return { ok: false, field: 'backup', reason: 'backup must be an object' }
  const backupError = exactKeys(input.backup, ['scheduleMinutes'])
  if (backupError !== undefined) return { ok: false, field: 'backup', reason: backupError }
  if (!isHindsightScheduleMinutes(input.backup.scheduleMinutes)) {
    return {
      ok: false,
      field: 'backup.scheduleMinutes',
      reason: 'scheduleMinutes must be 5, 15 or 60',
    }
  }
  if (!isRecord(input.llm)) return { ok: false, field: 'llm', reason: 'llm must be an object' }
  const llmError = exactKeys(input.llm, ['provider', 'model'])
  if (llmError !== undefined) return { ok: false, field: 'llm', reason: llmError }
  if (typeof input.llm.provider !== 'string' || input.llm.provider.trim() === '') {
    return { ok: false, field: 'llm.provider', reason: 'llm.provider must be a nonempty string' }
  }
  if (typeof input.llm.model !== 'string' || input.llm.model.trim() === '') {
    return { ok: false, field: 'llm.model', reason: 'llm.model must be a nonempty string' }
  }
  if (!isRecord(input.failover))
    return { ok: false, field: 'failover', reason: 'failover must be an object' }
  const failoverError = exactKeys(input.failover, ['absenceTimeoutMs'])
  if (failoverError !== undefined) return { ok: false, field: 'failover', reason: failoverError }
  if (
    typeof input.failover.absenceTimeoutMs !== 'number' ||
    !Number.isInteger(input.failover.absenceTimeoutMs) ||
    input.failover.absenceTimeoutMs <= 0
  ) {
    return {
      ok: false,
      field: 'failover.absenceTimeoutMs',
      reason: 'absenceTimeoutMs must be a positive integer',
    }
  }
  if (!isRecord(input.outage))
    return { ok: false, field: 'outage', reason: 'outage must be an object' }
  const outageError = exactKeys(input.outage, ['escalationThresholdMs'])
  if (outageError !== undefined) return { ok: false, field: 'outage', reason: outageError }
  if (
    typeof input.outage.escalationThresholdMs !== 'number' ||
    !Number.isInteger(input.outage.escalationThresholdMs) ||
    input.outage.escalationThresholdMs <= 0
  ) {
    return {
      ok: false,
      field: 'outage.escalationThresholdMs',
      reason: 'escalationThresholdMs must be a positive integer',
    }
  }
  const urlValue = url === null ? null : (parseHindsightRemoteUrl(url) as { value: string }).value
  return {
    ok: true,
    settings: {
      schemaVersion: 1,
      enabled: input.enabled,
      remote: { url: urlValue, branch: branch as string | null },
      backup: { scheduleMinutes: input.backup.scheduleMinutes as HindsightScheduleMinutes },
      llm: { provider: input.llm.provider, model: input.llm.model },
      failover: { absenceTimeoutMs: input.failover.absenceTimeoutMs },
      outage: { escalationThresholdMs: input.outage.escalationThresholdMs },
    },
  }
}

export interface HindsightClusterSettingsPort {
  status(): {
    readonly configured?: boolean
    readonly clusterId?: string | null
    readonly nodeId?: string | null
  }
  getPluginSettings<T = unknown>(
    namespace: string,
  ):
    | {
        readonly namespace: string
        readonly schemaVersion: number
        readonly value: T
        readonly revision: number
        readonly updatedAt: number
        readonly updatedBy: string
        readonly proofId: string
      }
    | undefined
  setPluginSettings?(input: {
    readonly namespace: string
    readonly schemaVersion: number
    readonly value: unknown
    readonly expectedRevision: number
    readonly proof: unknown
  }): Promise<{
    readonly namespace: string
    readonly schemaVersion: number
    readonly value: unknown
    readonly revision: number
    readonly updatedAt: number
    readonly updatedBy: string
    readonly proofId: string
  }>
}

export interface HindsightSettingsView {
  readonly policy: 'cluster' | 'standalone'
  readonly settings: HindsightSettingsV1
  readonly revision: number
  readonly initialized: boolean
  readonly source: 'cluster' | 'standalone' | 'default'
}

export interface LocalStandaloneSettingsRecord {
  readonly schemaVersion: 1
  readonly revision: number
  readonly settings: HindsightSettingsV1
}

export interface HindsightSettingsStoreOptions {
  readonly statePath?: string
  readonly cluster?: HindsightClusterSettingsPort
  readonly ownerCheck?: (input: {
    readonly proof: unknown
    readonly proposed: HindsightSettingsV1
    readonly expectedRevision: number
    readonly clusterId: string
    readonly nodeId: string
  }) => boolean | Promise<boolean>
}

export class SettingsConflictError extends Error {
  readonly code = 'conflict'
  readonly latest: HindsightSettingsView

  constructor(latest: HindsightSettingsView) {
    super('Hindsight settings revision is stale')
    this.name = 'SettingsConflictError'
    this.latest = latest
  }
}

export class HindsightSettingsError extends Error {
  readonly code: string
  readonly field?: string

  constructor(code: string, message: string, field?: string) {
    super(message)
    this.name = 'HindsightSettingsError'
    this.code = code
    this.field = field
  }
}

/** Local file plus replicated cluster adapter; cluster policy never falls back to standalone. */
export class HindsightSettingsStore {
  private readonly statePath: string | undefined
  private readonly cluster: HindsightClusterSettingsPort | undefined
  private readonly ownerCheck: HindsightSettingsStoreOptions['ownerCheck']

  constructor(options: HindsightSettingsStoreOptions = {}) {
    this.statePath = options.statePath
    this.cluster = options.cluster
    this.ownerCheck = options.ownerCheck
  }

  private clusterConfigured(): boolean {
    return this.cluster?.status().configured === true
  }

  private readLocal(): LocalStandaloneSettingsRecord | undefined {
    if (this.statePath === undefined || !existsSync(this.statePath)) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as unknown
    } catch {
      throw new HindsightSettingsError(
        'invalid-settings',
        'local standalone settings file is unreadable',
      )
    }
    if (
      !isRecord(parsed) ||
      parsed.schemaVersion !== 1 ||
      !Number.isInteger(parsed.revision) ||
      (parsed.revision as number) < 0 ||
      !isRecord(parsed.settings)
    ) {
      throw new HindsightSettingsError(
        'invalid-settings',
        'local standalone settings file is invalid',
      )
    }
    const validated = validateHindsightSettings(parsed.settings)
    if (!validated.ok) {
      throw new HindsightSettingsError('invalid-settings', validated.reason, validated.field)
    }
    return {
      schemaVersion: 1,
      revision: parsed.revision as number,
      settings: validated.settings,
    }
  }

  private writeLocal(record: LocalStandaloneSettingsRecord): void {
    if (this.statePath === undefined) {
      throw new HindsightSettingsError(
        'invalid-state',
        'standalone settings path is not configured',
      )
    }
    mkdirSync(dirname(this.statePath), { recursive: true })
    const temporary = `${this.statePath}.${randomUUID()}.tmp`
    writeFileSync(temporary, JSON.stringify(record, null, 2), 'utf8')
    renameSync(temporary, this.statePath)
  }

  private readClusterEntry(): HindsightSettingsView {
    const entry = this.cluster?.getPluginSettings<unknown>(HINDSIGHT_SETTINGS_NAMESPACE)
    if (entry === undefined) {
      return {
        policy: 'cluster',
        settings: DEFAULT_HINDSIGHT_SETTINGS,
        revision: 0,
        initialized: false,
        source: 'cluster',
      }
    }
    if (entry.namespace !== HINDSIGHT_SETTINGS_NAMESPACE || entry.schemaVersion !== 1) {
      throw new HindsightSettingsError(
        'invalid-settings',
        'replicated Hindsight settings entry is invalid',
      )
    }
    const validated = validateHindsightSettings(entry.value)
    if (!validated.ok) {
      throw new HindsightSettingsError('invalid-settings', validated.reason, validated.field)
    }
    return {
      policy: 'cluster',
      settings: validated.settings,
      revision: entry.revision,
      initialized: true,
      source: 'cluster',
    }
  }

  /** Effective settings for the current policy; cluster mode ignores the local standalone copy. */
  get(): HindsightSettingsView {
    if (this.clusterConfigured()) return this.readClusterEntry()
    const local = this.readLocal()
    if (local === undefined) {
      return {
        policy: 'standalone',
        settings: DEFAULT_HINDSIGHT_SETTINGS,
        revision: 0,
        initialized: false,
        source: 'default',
      }
    }
    return {
      policy: 'standalone',
      settings: local.settings,
      revision: local.revision,
      initialized: true,
      source: 'standalone',
    }
  }

  /** Standalone local write without cluster owner ceremony; refused once a cluster is configured. */
  saveStandalone(input: unknown): HindsightSettingsView {
    if (this.clusterConfigured()) {
      throw new HindsightSettingsError(
        'cluster-policy-active',
        'cluster policy is active; standalone settings are never used as fallback',
      )
    }
    const validated = validateHindsightSettings(input)
    if (!validated.ok) {
      throw new HindsightSettingsError('invalid-request', validated.reason, validated.field)
    }
    const current = this.readLocal()
    const record: LocalStandaloneSettingsRecord = {
      schemaVersion: 1,
      revision: (current?.revision ?? 0) + 1,
      settings: validated.settings,
    }
    this.writeLocal(record)
    return {
      policy: 'standalone',
      settings: record.settings,
      revision: record.revision,
      initialized: true,
      source: 'standalone',
    }
  }

  /** Owner-authorized cluster write with expected-revision conflict handling. */
  async saveCluster(input: {
    readonly settings: unknown
    readonly expectedRevision: number
    readonly proof: unknown
  }): Promise<HindsightSettingsView> {
    if (!this.clusterConfigured() || this.cluster === undefined) {
      throw new HindsightSettingsError('not-configured', 'cluster settings are not configured')
    }
    const validated = validateHindsightSettings(input.settings)
    if (!validated.ok) {
      throw new HindsightSettingsError('invalid-request', validated.reason, validated.field)
    }
    const latest = this.get()
    if (input.expectedRevision !== latest.revision) {
      throw new SettingsConflictError(latest)
    }
    const status = this.cluster.status()
    if (
      this.ownerCheck === undefined ||
      !(await this.ownerCheck({
        proof: input.proof,
        proposed: validated.settings,
        expectedRevision: input.expectedRevision,
        clusterId: status.clusterId ?? '',
        nodeId: status.nodeId ?? '',
      }))
    ) {
      throw new HindsightSettingsError('owner-proof-required', 'owner authorization is required')
    }
    if (this.cluster.setPluginSettings === undefined) {
      throw new HindsightSettingsError('invalid-state', 'replicated settings API is unavailable')
    }
    const entry = await this.cluster.setPluginSettings({
      namespace: HINDSIGHT_SETTINGS_NAMESPACE,
      schemaVersion: 1,
      value: validated.settings,
      expectedRevision: input.expectedRevision,
      proof: input.proof,
    })
    if (entry.revision !== input.expectedRevision + 1) {
      throw new HindsightSettingsError(
        'invalid-state',
        'replicated settings revision did not advance',
      )
    }
    return this.readClusterEntry()
  }
}
