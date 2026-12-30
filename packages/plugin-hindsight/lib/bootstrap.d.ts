import { type ActivationRequiredReadiness, type ActivationResult, type ActivationRuntime, type HindsightActivationOptions, HindsightActivationService, type HindsightWebhookApi, type OperationHistoryStore } from './activation.js';
import { type FollowerMirror, type GenerationManifest, type GenerationPublisher } from './export-generations.js';
import type { WebhookDeliverySidecar } from './webhook-delivery-sidecar.js';
export type BootstrapTrigger = 'owner-explicit' | 'activation' | 'failover' | 'emergency' | 'restart' | 'automatic';
export type BootstrapBlockCode = 'unauthorized' | 'bootstrap-forbidden' | 'ownership-lost' | 'remote-unavailable' | 'snapshot-invalid' | 'bootstrap-failed' | 'publish-failed' | 'sidecar-unavailable' | 'history-artifact-failed' | 'runtime-unavailable' | 'restore-failed' | 'verification-failed' | 'required-unmet' | 'gateway-failed' | 'publish-enable-failed' | 'snapshot-missing';
export interface BootstrapRuntime extends ActivationRuntime {
    /** Produce the complete raw transfer archive of the fresh first bank in closed mode. */
    createInitialBankExport(): Promise<{
        readonly bankId: string;
        readonly entries: ReadonlyMap<string, Uint8Array>;
    }>;
}
export interface BootstrapResult {
    readonly status: 'ready' | 'blocked';
    readonly code?: BootstrapBlockCode;
    readonly reason?: string;
    readonly created: boolean;
    readonly restored: boolean;
    readonly generationId?: string;
    readonly activation?: ActivationResult;
    readonly manifest?: GenerationManifest;
}
export interface HindsightBootstrapOptions {
    readonly clusterId: string;
    readonly nodeId: string;
    readonly writerGeneration: number;
    readonly stateDir: string;
    readonly mirror: FollowerMirror;
    readonly runtime: BootstrapRuntime;
    readonly sidecar: WebhookDeliverySidecar;
    readonly publisher: GenerationPublisher;
    readonly webhookApi?: HindsightWebhookApi;
    readonly ownership?: () => void;
    readonly authorized: () => boolean;
    readonly trigger: BootstrapTrigger;
    readonly requiredReadiness?: () => Promise<ActivationRequiredReadiness> | ActivationRequiredReadiness;
    readonly historyStore?: OperationHistoryStore;
    readonly quarantineDir?: string;
    readonly now?: () => Date;
    readonly log?: (line: string) => void;
    readonly mergeApi?: HindsightActivationOptions['mergeApi'];
    readonly resolveCommonAncestor?: HindsightActivationOptions['resolveCommonAncestor'];
}
export declare class HindsightBootstrapService {
    private readonly options;
    private latestService;
    constructor(options: HindsightBootstrapOptions);
    /** Service used by the most recent activation inside this bootstrap instance. */
    get latestActivationService(): HindsightActivationService | undefined;
    private activationService;
    private mapActivationBlock;
    /**
     * Explicit owner bootstrap. Existing remote generations are restored; only an
     * empty remote creates a fresh first generation, published before memory opens.
     */
    bootstrap(): Promise<BootstrapResult>;
}
