/** Explicit owner-authorized first-cluster bootstrap; ordinary activation never bootstraps. */
import { randomUUID } from 'node:crypto'
import {
  type ActivationRequiredReadiness,
  type ActivationResult,
  type ActivationRuntime,
  type HindsightActivationOptions,
  HindsightActivationService,
  type HindsightWebhookApi,
  type OperationHistoryStore,
} from './activation.js'
import { sanitizeTransferBackup } from './backup-sanitizer.js'
import {
  buildGeneration,
  type FollowerMirror,
  GenerationError,
  type GenerationManifest,
  type GenerationPublisher,
  validateGenerationForPublication,
} from './export-generations.js'
import type { ArchiveEntries } from './export-zip.js'
import type { WebhookDeliverySidecar } from './webhook-delivery-sidecar.js'

export type BootstrapTrigger =
  | 'owner-explicit'
  | 'activation'
  | 'failover'
  | 'emergency'
  | 'restart'
  | 'automatic'

export type BootstrapBlockCode =
  | 'unauthorized'
  | 'bootstrap-forbidden'
  | 'ownership-lost'
  | 'remote-unavailable'
  | 'snapshot-invalid'
  | 'bootstrap-failed'
  | 'publish-failed'
  | 'sidecar-unavailable'
  | 'history-artifact-failed'
  | 'runtime-unavailable'
  | 'restore-failed'
  | 'verification-failed'
  | 'required-unmet'
  | 'gateway-failed'
  | 'publish-enable-failed'
  | 'snapshot-missing'

export interface BootstrapRuntime extends ActivationRuntime {
  /** Produce the complete raw transfer archive of the fresh first bank in closed mode. */
  createInitialBankExport(): Promise<{
    readonly bankId: string
    readonly entries: ReadonlyMap<string, Uint8Array>
  }>
}

export interface BootstrapResult {
  readonly status: 'ready' | 'blocked'
  readonly code?: BootstrapBlockCode
  readonly reason?: string
  readonly created: boolean
  readonly restored: boolean
  readonly generationId?: string
  readonly activation?: ActivationResult
  readonly manifest?: GenerationManifest
}

export interface HindsightBootstrapOptions {
  readonly clusterId: string
  readonly nodeId: string
  readonly writerGeneration: number
  readonly stateDir: string
  readonly mirror: FollowerMirror
  readonly runtime: BootstrapRuntime
  readonly sidecar: WebhookDeliverySidecar
  readonly publisher: GenerationPublisher
  readonly webhookApi?: HindsightWebhookApi
  readonly ownership?: () => void
  readonly authorized: () => boolean
  readonly trigger: BootstrapTrigger
  readonly requiredReadiness?: () =>
    | Promise<ActivationRequiredReadiness>
    | ActivationRequiredReadiness
  readonly historyStore?: OperationHistoryStore
  readonly quarantineDir?: string
  readonly now?: () => Date
  readonly log?: (line: string) => void
  readonly mergeApi?: HindsightActivationOptions['mergeApi']
  readonly resolveCommonAncestor?: HindsightActivationOptions['resolveCommonAncestor']
}

function blocked(
  code: BootstrapBlockCode,
  reason: string,
  partial: Partial<BootstrapResult> = {},
): BootstrapResult {
  return { status: 'blocked', code, reason, created: false, restored: false, ...partial }
}

export class HindsightBootstrapService {
  private readonly options: HindsightBootstrapOptions
  private latestService: HindsightActivationService | undefined

  constructor(options: HindsightBootstrapOptions) {
    this.options = options
  }

  /** Service used by the most recent activation inside this bootstrap instance. */
  get latestActivationService(): HindsightActivationService | undefined {
    return this.latestService
  }

  private activationService(): HindsightActivationService {
    const service = new HindsightActivationService({
      clusterId: this.options.clusterId,
      nodeId: this.options.nodeId,
      writerGeneration: this.options.writerGeneration,
      stateDir: this.options.stateDir,
      mirror: this.options.mirror,
      runtime: this.options.runtime,
      sidecar: this.options.sidecar,
      publisher: this.options.publisher,
      ...(this.options.webhookApi === undefined ? {} : { webhookApi: this.options.webhookApi }),
      ...(this.options.ownership === undefined ? {} : { ownership: this.options.ownership }),
      ...(this.options.requiredReadiness === undefined
        ? {}
        : { requiredReadiness: this.options.requiredReadiness }),
      ...(this.options.historyStore === undefined
        ? {}
        : { historyStore: this.options.historyStore }),
      ...(this.options.quarantineDir === undefined
        ? {}
        : { quarantineDir: this.options.quarantineDir }),
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      ...(this.options.log === undefined ? {} : { log: this.options.log }),
      ...(this.options.mergeApi === undefined ? {} : { mergeApi: this.options.mergeApi }),
      ...(this.options.resolveCommonAncestor === undefined
        ? {}
        : { resolveCommonAncestor: this.options.resolveCommonAncestor }),
    })
    this.latestService = service
    return service
  }

  private mapActivationBlock(
    result: ActivationResult,
    partial: Partial<BootstrapResult> = {},
  ): BootstrapResult {
    const code = (result.code ?? 'snapshot-missing') as BootstrapBlockCode
    return blocked(code, result.reason ?? 'memory activation is blocked', {
      ...partial,
      activation: result,
    })
  }

  /**
   * Explicit owner bootstrap. Existing remote generations are restored; only an
   * empty remote creates a fresh first generation, published before memory opens.
   */
  async bootstrap(): Promise<BootstrapResult> {
    if (this.options.trigger !== 'owner-explicit') {
      return blocked(
        'bootstrap-forbidden',
        'automatic activation, failover and emergency ownership never bootstrap empty memory',
      )
    }
    if (!this.options.authorized()) {
      return blocked(
        'unauthorized',
        'explicit owner authorization is required to initialize memory',
      )
    }
    try {
      this.options.ownership?.()
    } catch {
      return blocked('ownership-lost', 'this node is not the active memory writer')
    }

    let fetched: Awaited<ReturnType<FollowerMirror['sync']>>
    try {
      fetched = await this.options.mirror.sync()
    } catch (error) {
      if (error instanceof GenerationError) {
        if (
          error.code === 'missing-history-artifact' ||
          error.code === 'history-checksum-mismatch' ||
          error.code === 'invalid-history-artifact'
        ) {
          return blocked('history-artifact-failed', error.message)
        }
        return blocked('snapshot-invalid', error.message)
      }
      return blocked(
        'remote-unavailable',
        error instanceof Error ? error.message : 'configured memory remote is unavailable',
      )
    }
    if (fetched.commit !== null) {
      const activation = await this.activationService().activate()
      if (activation.status === 'ready') {
        return {
          status: 'ready',
          created: false,
          restored: true,
          ...(activation.generationId === undefined
            ? {}
            : { generationId: activation.generationId }),
          ...(activation.manifest === undefined ? {} : { manifest: activation.manifest }),
          activation,
        }
      }
      return this.mapActivationBlock(activation)
    }

    const instanceId = randomUUID()
    let initial: { readonly bankId: string; readonly entries: ReadonlyMap<string, Uint8Array> }
    try {
      await this.options.runtime.startClosed({ instanceId })
      initial = await this.options.runtime.createInitialBankExport()
    } catch (error) {
      try {
        await this.options.runtime.close?.()
      } catch {
        // Failed bootstrap never opens memory.
      }
      return blocked(
        'bootstrap-failed',
        error instanceof Error ? error.message : 'fresh first memory generation failed',
      )
    }
    try {
      await this.options.runtime.close?.()
    } catch {
      // The first closed instance is discarded before publication/opening.
    }

    let manifest: GenerationManifest
    let published: Awaited<ReturnType<GenerationPublisher['publish']>>
    try {
      if (typeof initial.bankId !== 'string' || initial.bankId.trim() === '') {
        throw new Error('initial bank export returned no bank id')
      }
      const sanitized = await sanitizeTransferBackup({
        entries: initial.entries as ArchiveEntries,
        bankId: initial.bankId,
        clusterId: this.options.clusterId,
        sidecar: this.options.sidecar,
      })
      const generation = buildGeneration({
        banks: [{ bankId: initial.bankId, sanitized }],
        writerNodeId: this.options.nodeId,
        writerGeneration: this.options.writerGeneration,
        mutationCount: 0,
        createdAt: (this.options.now ?? (() => new Date()))().toISOString(),
      })
      const registry = (await this.options.sidecar.readPayload()).redactionRegistry
      validateGenerationForPublication(generation.files, { sentinels: registry })
      manifest = generation.manifest
      published = await this.options.publisher.publish(generation)
    } catch (error) {
      return blocked(
        'bootstrap-failed',
        error instanceof Error ? error.message : 'first complete generation could not be created',
      )
    }

    if (published.status === 'deferred') {
      return blocked(
        'publish-failed',
        published.reason ?? 'first complete generation could not be published',
        { manifest },
      )
    }
    if (published.status === 'remote-winner' || published.status === 'unchanged') {
      // Another writer published while bootstrap was starting: restore instead of opening empty.
      const activation = await this.activationService().activate()
      if (activation.status === 'ready') {
        return {
          status: 'ready',
          created: false,
          restored: true,
          ...(activation.generationId === undefined
            ? {}
            : { generationId: activation.generationId }),
          ...(activation.manifest === undefined ? {} : { manifest: activation.manifest }),
          activation,
        }
      }
      return this.mapActivationBlock(activation)
    }

    const activation = await this.activationService().activate()
    if (activation.status !== 'ready') {
      return this.mapActivationBlock(activation, { created: true, manifest })
    }
    return {
      status: 'ready',
      created: true,
      restored: false,
      generationId: activation.generationId ?? manifest.snapshot.generationId,
      manifest: activation.manifest ?? manifest,
      activation,
    }
  }
}
