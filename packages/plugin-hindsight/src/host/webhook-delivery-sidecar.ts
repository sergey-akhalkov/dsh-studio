/** Protected webhook delivery sidecar stored as a plugin-owned DSH grant record. */
import { randomBytes } from 'node:crypto'

export const WEBHOOK_DELIVERY_RECORD_KEY = 'dsh-studio-hindsight/webhook-delivery'
export const WEBHOOK_DELIVERY_PAYLOAD_VERSION = 1

export interface WebhookHttpConfig {
  readonly method: string
  readonly timeout_seconds: number
  readonly headers: Readonly<Record<string, string>>
  readonly params: Readonly<Record<string, string>>
}

export interface ProtectedWebhookDelivery {
  readonly deliveryRef: string
  readonly clusterId: string
  readonly bankId: string
  readonly webhookId: string
  readonly url: string
  readonly secret: string | null
  readonly httpConfig: WebhookHttpConfig
}

export interface WebhookDeliveryPayload {
  readonly version: 1
  /** Opaque random delivery ref -> protected delivery configuration. */
  readonly deliveries: Readonly<Record<string, ProtectedWebhookDelivery>>
  /** Local-only current and retired sentinel values; never shared or restored. */
  readonly redactionRegistry: readonly string[]
}

export interface WebhookCredentialRecord {
  readonly kind?: unknown
  readonly payload?: unknown
  readonly [key: string]: unknown
}

export interface WebhookCredentialStoreLike {
  readRecord(key: string): Promise<WebhookCredentialRecord | undefined>
  modifyRecord(
    key: string,
    mutate: (
      current: WebhookCredentialRecord | undefined,
    ) => Promise<WebhookCredentialRecord | undefined>,
  ): Promise<WebhookCredentialRecord | undefined>
}

export class WebhookSidecarError extends Error {
  readonly code: 'invalid-state' | 'unavailable' | 'invalid-config'

  constructor(code: WebhookSidecarError['code'], message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'WebhookSidecarError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string')
}

function validHttpConfig(value: unknown): value is WebhookHttpConfig {
  return (
    isRecord(value) &&
    typeof value.method === 'string' &&
    typeof value.timeout_seconds === 'number' &&
    Number.isFinite(value.timeout_seconds) &&
    value.timeout_seconds > 0 &&
    isStringRecord(value.headers) &&
    isStringRecord(value.params)
  )
}

function validDelivery(value: unknown): value is ProtectedWebhookDelivery {
  return (
    isRecord(value) &&
    typeof value.deliveryRef === 'string' &&
    value.deliveryRef !== '' &&
    typeof value.clusterId === 'string' &&
    typeof value.bankId === 'string' &&
    typeof value.webhookId === 'string' &&
    typeof value.url === 'string' &&
    (value.secret === null || typeof value.secret === 'string') &&
    validHttpConfig(value.httpConfig)
  )
}

function emptyPayload(): WebhookDeliveryPayload {
  return { version: WEBHOOK_DELIVERY_PAYLOAD_VERSION, deliveries: {}, redactionRegistry: [] }
}

export function parseWebhookDeliveryPayload(record: unknown): WebhookDeliveryPayload {
  if (record === undefined) return emptyPayload()
  if (!isRecord(record) || record.kind !== 'grant') {
    throw new WebhookSidecarError(
      'invalid-state',
      'webhook delivery credential record is missing its grant kind',
    )
  }
  const payload = record.payload
  if (
    !isRecord(payload) ||
    payload.version !== WEBHOOK_DELIVERY_PAYLOAD_VERSION ||
    !isRecord(payload.deliveries) ||
    !Array.isArray(payload.redactionRegistry) ||
    !payload.redactionRegistry.every((entry) => typeof entry === 'string')
  ) {
    throw new WebhookSidecarError(
      'invalid-state',
      'webhook delivery credential record payload version 1 is invalid',
    )
  }
  const deliveries: Record<string, ProtectedWebhookDelivery> = {}
  for (const [key, value] of Object.entries(payload.deliveries)) {
    if (!validDelivery(value) || value.deliveryRef !== key) {
      throw new WebhookSidecarError(
        'invalid-state',
        'webhook delivery credential record contains an invalid delivery entry',
      )
    }
    deliveries[key] = value
  }
  return {
    version: WEBHOOK_DELIVERY_PAYLOAD_VERSION,
    deliveries,
    redactionRegistry: [...new Set(payload.redactionRegistry as string[])],
  }
}

function clonePayload(payload: WebhookDeliveryPayload): WebhookDeliveryPayload {
  return JSON.parse(JSON.stringify(payload)) as WebhookDeliveryPayload
}

export interface WebhookDeliverySidecarOptions {
  readonly newRef?: () => string
}

/** Serialized read/modify access over the DSH credential record. */
export class WebhookDeliverySidecar {
  private readonly store: WebhookCredentialStoreLike
  private readonly newRef: () => string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(store: WebhookCredentialStoreLike, options: WebhookDeliverySidecarOptions = {}) {
    this.store = store
    this.newRef = options.newRef ?? (() => `wd_${randomBytes(16).toString('base64url')}`)
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task)
    this.queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async readPayload(): Promise<WebhookDeliveryPayload> {
    try {
      const record = await this.store.readRecord(WEBHOOK_DELIVERY_RECORD_KEY)
      return parseWebhookDeliveryPayload(record)
    } catch (error) {
      if (error instanceof WebhookSidecarError) throw error
      throw new WebhookSidecarError(
        'unavailable',
        `webhook delivery credential record is unreadable: ${error instanceof Error ? error.message : 'store error'}`,
        { cause: error },
      )
    }
  }

  /** Atomically update the record; errors leave the previous record in place. */
  update(
    mutate: (
      current: WebhookDeliveryPayload,
    ) => WebhookDeliveryPayload | Promise<WebhookDeliveryPayload>,
  ): Promise<WebhookDeliveryPayload> {
    return this.serialize(async () => {
      try {
        let nextPayload: WebhookDeliveryPayload | undefined
        const record = await this.store.modifyRecord(
          WEBHOOK_DELIVERY_RECORD_KEY,
          async (current) => {
            const parsed = parseWebhookDeliveryPayload(current)
            const next = await mutate(clonePayload(parsed))
            const validated: WebhookDeliveryPayload = {
              version: WEBHOOK_DELIVERY_PAYLOAD_VERSION,
              deliveries: { ...next.deliveries },
              redactionRegistry: [...new Set(next.redactionRegistry)],
            }
            // Validate the candidate before handing it to the credential store.
            parseWebhookDeliveryPayload({ kind: 'grant', payload: validated })
            nextPayload = validated
            return { ...(current ?? {}), kind: 'grant', payload: validated }
          },
        )
        return nextPayload ?? parseWebhookDeliveryPayload(record)
      } catch (error) {
        if (error instanceof WebhookSidecarError) throw error
        throw new WebhookSidecarError(
          'unavailable',
          `webhook delivery credential record could not be updated: ${error instanceof Error ? error.message : 'store error'}`,
          { cause: error },
        )
      }
    })
  }

  /**
   * Reuse an existing opaque ref only when the full delivery config is
   * unchanged; changed config receives a new ref while old entries stay.
   */
  async storeCurrentDeliveries(input: {
    readonly clusterId: string
    readonly bankId: string
    readonly webhookId: string
    readonly url: string
    readonly secret: string | null
    readonly httpConfig: WebhookHttpConfig
    readonly retiredValues: readonly string[]
  }): Promise<{ deliveryRef: string; record: ProtectedWebhookDelivery }> {
    let stored: ProtectedWebhookDelivery | undefined
    const payload = await this.update((current) => {
      const registry = new Set(current.redactionRegistry)
      for (const value of input.retiredValues) registry.add(value)
      const deliveries = { ...current.deliveries }
      const desiredHttp = canonicalJson(input.httpConfig)
      let deliveryRef: string | undefined
      for (const existing of Object.values(deliveries)) {
        if (
          existing.clusterId === input.clusterId &&
          existing.bankId === input.bankId &&
          existing.webhookId === input.webhookId &&
          existing.url === input.url &&
          (existing.secret ?? null) === (input.secret ?? null) &&
          canonicalJson(existing.httpConfig) === desiredHttp
        ) {
          deliveryRef = existing.deliveryRef
          stored = existing
          break
        }
      }
      if (deliveryRef === undefined) {
        let candidate = this.newRef()
        while (candidate in deliveries || candidate === '') candidate = this.newRef()
        deliveryRef = candidate
        stored = {
          deliveryRef,
          clusterId: input.clusterId,
          bankId: input.bankId,
          webhookId: input.webhookId,
          url: input.url,
          secret: input.secret,
          httpConfig: input.httpConfig,
        }
        deliveries[deliveryRef] = stored
      }
      return {
        version: WEBHOOK_DELIVERY_PAYLOAD_VERSION,
        deliveries,
        redactionRegistry: [...registry].sort(),
      }
    })
    const record = payload.deliveries[stored?.deliveryRef ?? '']
    if (record === undefined || stored === undefined) {
      throw new WebhookSidecarError('invalid-state', 'webhook delivery entry was not stored')
    }
    return { deliveryRef: stored.deliveryRef, record }
  }

  /** Find a matching protected delivery for restore, including saved HTTP config. */
  async findMatchingDelivery(match: {
    readonly clusterId: string
    readonly bankId: string
    readonly webhookId: string
    readonly deliveryRef: string
  }): Promise<ProtectedWebhookDelivery | undefined> {
    const payload = await this.readPayload()
    const entry = payload.deliveries[match.deliveryRef]
    if (
      entry === undefined ||
      entry.clusterId !== match.clusterId ||
      entry.bankId !== match.bankId ||
      entry.webhookId !== match.webhookId
    ) {
      return undefined
    }
    return entry
  }

  /** Remove registry values only when local history can no longer contain them. */
  async pruneRedactionRegistry(keep: (value: string) => boolean): Promise<WebhookDeliveryPayload> {
    return await this.update((current) => ({
      version: WEBHOOK_DELIVERY_PAYLOAD_VERSION,
      deliveries: { ...current.deliveries },
      redactionRegistry: current.redactionRegistry.filter(keep),
    }))
  }
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function normalizeHttpConfig(value: unknown): WebhookHttpConfig {
  const parsed =
    typeof value === 'string'
      ? (() => {
          try {
            return JSON.parse(value) as unknown
          } catch {
            throw new WebhookSidecarError('invalid-config', 'webhook HTTP config is not valid JSON')
          }
        })()
      : (value ?? {})
  if (!isRecord(parsed)) {
    throw new WebhookSidecarError('invalid-config', 'webhook HTTP config must be an object')
  }
  const allowed = new Set(['method', 'timeout_seconds', 'headers', 'params'])
  for (const key of Object.keys(parsed)) {
    if (!allowed.has(key)) {
      throw new WebhookSidecarError(
        'invalid-config',
        `webhook HTTP config field ${key} is not classified`,
      )
    }
  }
  const method = parsed.method ?? 'POST'
  const timeout = parsed.timeout_seconds ?? 30
  if (typeof method !== 'string' || method.trim() === '') {
    throw new WebhookSidecarError('invalid-config', 'webhook HTTP method is invalid')
  }
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
    throw new WebhookSidecarError('invalid-config', 'webhook HTTP timeout is invalid')
  }
  const stringMap = (entry: unknown, what: string): Record<string, string> => {
    if (entry === undefined || entry === null) return {}
    if (!isRecord(entry)) {
      throw new WebhookSidecarError('invalid-config', `webhook HTTP ${what} must be an object`)
    }
    const result: Record<string, string> = {}
    for (const [key, raw] of Object.entries(entry)) {
      if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
        throw new WebhookSidecarError('invalid-config', `webhook HTTP ${what} value is invalid`)
      }
      result[key] = String(raw)
    }
    return result
  }
  return {
    method,
    timeout_seconds: timeout,
    headers: stringMap(parsed.headers, 'headers'),
    params: stringMap(parsed.params, 'params'),
  }
}

/** Sensitive values from a delivery config plus complete target URL variants. */
export function deliverySensitiveValues(
  url: string,
  secret: string | null,
  httpConfig: WebhookHttpConfig,
): string[] {
  const values = new Set<string>()
  const add = (value: string | null | undefined): void => {
    if (typeof value === 'string' && value.trim().length >= 4) values.add(value)
  }
  add(url)
  add(secret)
  for (const value of Object.values(httpConfig.headers)) add(value)
  for (const value of Object.values(httpConfig.params)) add(value)
  try {
    const parsed = new URL(url)
    add(parsed.username)
    add(parsed.password)
    for (const value of parsed.searchParams.values()) add(value)
    if (parsed.hash.length > 1) add(parsed.hash.slice(1))
  } catch {
    // A non-standard target URL is still covered by its complete string.
  }
  return [...values]
}
