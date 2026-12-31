/** DSH credentials adapter for Hindsight LLM/Git credentials and protected webhook records. */
import type { HindsightCredentialStorePort, HindsightCredentialView } from './settings-workflow.js'
import type {
  WebhookCredentialRecord,
  WebhookCredentialStoreLike,
} from './webhook-delivery-sidecar.js'

export const HINDSIGHT_LLM_CREDENTIAL_REF = 'HINDSIGHT_API_LLM_API_KEY'
export const HINDSIGHT_GIT_CREDENTIAL_RECORD = 'dsh-studio-hindsight/git-access-token'

export interface DshCredentialDescriptorLike {
  readonly configured?: boolean
  readonly writable?: boolean
  readonly source?: string
  readonly cause?: string
  readonly reason?: string
}

export interface DshHindsightCredentialsLike {
  describe?(reference: string): Promise<DshCredentialDescriptorLike> | DshCredentialDescriptorLike
  get?(reference: string): Promise<string | undefined> | string | undefined
  resolve?(
    reference: string,
  ):
    | Promise<{ readonly value?: string; readonly source?: string } | undefined>
    | { readonly value?: string; readonly source?: string }
    | undefined
  set?(reference: string, value: string): Promise<unknown> | unknown
  describeRecord?(key: string): Promise<DshCredentialDescriptorLike> | DshCredentialDescriptorLike
  readRecord?(key: string): Promise<WebhookCredentialRecord | undefined>
  modifyRecord?(
    key: string,
    mutate: (
      current: WebhookCredentialRecord | undefined,
    ) => Promise<WebhookCredentialRecord | undefined> | WebhookCredentialRecord | undefined,
  ): Promise<WebhookCredentialRecord | undefined>
}

function normalizeDescriptor(
  value: DshCredentialDescriptorLike | undefined,
  unavailableCause: string,
): HindsightCredentialView {
  if (value === undefined) {
    return { configured: false, writable: false, cause: unavailableCause }
  }
  const configured = value.configured === true
  return {
    configured,
    writable: value.writable !== false,
    ...(value.source === undefined ? {} : { source: value.source }),
    ...(configured ? {} : { cause: value.cause ?? value.reason ?? 'Not configured' }),
  }
}

export function createDshHindsightCredentialStore(
  credentials: () => DshHindsightCredentialsLike | undefined,
): HindsightCredentialStorePort {
  return {
    async status(kind) {
      const service = credentials()
      if (service === undefined) {
        return {
          configured: false,
          writable: false,
          cause: 'The DSH credentials service is unavailable.',
        }
      }
      try {
        if (kind === 'llm') {
          if (typeof service.describe !== 'function') {
            return {
              configured: false,
              writable: false,
              cause: 'LLM credential status is unavailable.',
            }
          }
          const own = normalizeDescriptor(
            await service.describe(HINDSIGHT_LLM_CREDENTIAL_REF),
            'LLM credential is not configured.',
          )
          if (own.configured) return own
          try {
            if (typeof service.resolve === 'function') {
              const resolved = await service.resolve('DEEPSEEK_API_KEY')
              const value = typeof resolved === 'string' ? resolved : resolved?.value
              if (typeof value === 'string' && value !== '') {
                return { configured: true, writable: own.writable, source: 'dsh-deepseek' }
              }
            }
            if (typeof service.get === 'function') {
              const value = await service.get('DEEPSEEK_API_KEY')
              if (typeof value === 'string' && value !== '') {
                return { configured: true, writable: own.writable, source: 'dsh-deepseek' }
              }
            }
          } catch {
            // Fall back to the Hindsight-specific credential status.
          }
          return own
        }
        if (typeof service.describeRecord === 'function') {
          return normalizeDescriptor(
            await service.describeRecord(HINDSIGHT_GIT_CREDENTIAL_RECORD),
            'Git credential is not configured.',
          )
        }
        if (typeof service.readRecord === 'function') {
          const record = await service.readRecord(HINDSIGHT_GIT_CREDENTIAL_RECORD)
          const configured =
            record !== undefined &&
            (record.kind === 'api-key' || record.kind === 'grant') &&
            (typeof record.key === 'string' ||
              (typeof record.payload === 'object' && record.payload !== null))
          return {
            configured,
            writable: true,
            source: configured ? 'local-record' : 'none',
            ...(configured ? {} : { cause: 'Git credential is not configured.' }),
          }
        }
        return {
          configured: false,
          writable: false,
          cause: 'Git credential status is unavailable.',
        }
      } catch {
        return {
          configured: false,
          writable: false,
          cause: 'The credential status could not be read.',
        }
      }
    },
    async write(kind, value) {
      const service = credentials()
      if (service === undefined) throw new Error('DSH credentials service is unavailable')
      if (kind === 'llm') {
        if (typeof service.set !== 'function') {
          throw new Error('DSH credentials service cannot set an LLM credential')
        }
        await service.set(HINDSIGHT_LLM_CREDENTIAL_REF, value)
      } else {
        if (typeof service.modifyRecord !== 'function') {
          throw new Error('DSH credentials service cannot store the Git credential record')
        }
        const stored = await service.modifyRecord(HINDSIGHT_GIT_CREDENTIAL_RECORD, async () => ({
          kind: 'api-key',
          key: value,
        }))
        if (stored === undefined) throw new Error('Git credential record was not stored')
      }
    },
  }
}

/** DSH grant-record adapter for the protected webhook delivery sidecar. */
export function createDshWebhookRecordStore(
  credentials: () => DshHindsightCredentialsLike | undefined,
): WebhookCredentialStoreLike {
  const service = () => {
    const value = credentials()
    if (value === undefined || typeof value.modifyRecord !== 'function') {
      throw new Error('DSH credentials service is unavailable')
    }
    return value
  }
  return {
    async readRecord(key) {
      const value = credentials()
      if (value === undefined || typeof value.readRecord !== 'function') return undefined
      return await value.readRecord(key)
    },
    async modifyRecord(key, mutate) {
      const value = service()
      if (typeof value.readRecord !== 'function') {
        throw new Error('DSH credentials service cannot read records')
      }
      const current = await value.readRecord(key)
      const record = await mutate(current)
      if (record === undefined) return undefined
      const stored = await value.modifyRecord?.(key, async () => record)
      return stored ?? record
    },
  }
}
