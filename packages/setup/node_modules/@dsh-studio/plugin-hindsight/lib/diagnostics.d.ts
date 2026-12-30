/** Sanitized Hindsight ownership/backup diagnostics and Observability events. */
export type HindsightOwnershipMode = 'normal' | 'emergency' | 'none';
export type HindsightHealthState = 'healthy' | 'starting' | 'unhealthy' | 'problem' | 'unavailable';
export interface HindsightWebhookStatusInput {
    readonly total?: number;
    readonly ready?: number;
    readonly disabled?: number;
    readonly missingReferences?: readonly string[];
    readonly mismatchedReferences?: readonly string[];
    readonly reattached?: readonly string[];
    readonly redactedCount?: number;
}
export interface HindsightMergeOutcomeInput {
    readonly status: 'merged' | 'nothing-to-merge' | 'failed' | 'none';
    readonly winnerGenerationId?: string;
    readonly loserArchive?: string;
    readonly error?: string;
}
export interface HindsightDiagnosticsInput {
    readonly writer: {
        readonly nodeId: string;
        readonly generation: number;
        readonly ownershipMode: HindsightOwnershipMode;
    };
    readonly runtime?: {
        readonly version?: string;
        readonly apiVersion?: string;
    };
    readonly health: HindsightHealthState;
    readonly lastCompleteRemoteGeneration?: {
        readonly commit?: string;
        readonly generationId?: string;
        readonly completedAt?: string | number;
    };
    readonly mirror?: {
        readonly commit?: string | null;
        readonly inSync: boolean;
        readonly lastSyncedAt?: string | number;
    };
    readonly unpushed?: {
        readonly count: number;
        readonly queuedGenerationIds?: readonly string[];
    };
    readonly remoteOutage?: {
        readonly since?: string | number;
        readonly durationMs?: number;
    };
    readonly mergeOutcome?: HindsightMergeOutcomeInput;
    readonly escalationThresholdMs?: number;
    readonly webhooks?: HindsightWebhookStatusInput;
    readonly sensitiveValues?: readonly string[];
    readonly now?: number;
}
export interface HindsightDiagnosticEvent {
    readonly type: 'hindsight.outage.escalation' | 'hindsight.conflict.merge';
    readonly severity: 'info' | 'warning';
    readonly at: number;
    readonly details: Readonly<Record<string, string | number | boolean | readonly string[] | undefined>>;
}
export interface HindsightWebhookStatus {
    readonly total: number;
    readonly ready: number;
    readonly disabled: number;
    readonly missingReferences: readonly string[];
    readonly mismatchedReferences: readonly string[];
    readonly reattached: readonly string[];
    readonly redactedCount: number;
}
export interface HindsightDiagnosticsReport {
    readonly writer: {
        readonly nodeId: string;
        readonly generation: number;
        readonly ownershipMode: HindsightOwnershipMode;
    };
    readonly runtime: {
        readonly version?: string;
        readonly apiVersion?: string;
    };
    readonly health: HindsightHealthState;
    readonly lastCompleteRemoteGeneration?: {
        readonly commit?: string;
        readonly generationId?: string;
        readonly completedAt?: string;
        readonly ageMs?: number;
    };
    readonly mirror: {
        readonly commit?: string | null;
        readonly inSync: boolean;
        readonly syncedAt?: string;
    };
    readonly unpushed: {
        readonly count: number;
        readonly queuedGenerationIds: readonly string[];
    };
    readonly remoteOutage: {
        readonly durationMs: number;
        readonly active: boolean;
    };
    readonly mergeOutcome: HindsightMergeOutcomeInput;
    readonly webhooks: HindsightWebhookStatus;
    readonly escalation: {
        readonly thresholdMs: number;
        readonly exceeded: boolean;
        readonly externalOnly: true;
    };
    readonly events: readonly HindsightDiagnosticEvent[];
    readonly notificationsSent: 0;
}
export interface HindsightDiagnosticsOptions {
    readonly now?: () => number;
    readonly escalationThresholdMs?: number;
    readonly sensitiveValues?: () => readonly string[];
    readonly log?: (line: string) => void;
    readonly emitEvent?: (event: HindsightDiagnosticEvent) => void;
}
/**
 * Stateful diagnostics collector. It emits Observability events only for
 * external consumption and never sends notifications or echoes secret values.
 */
export declare class HindsightDiagnostics {
    private readonly options;
    private readonly now;
    private escalationEmitted;
    private reportValue;
    constructor(options?: HindsightDiagnosticsOptions);
    report(): HindsightDiagnosticsReport | undefined;
    update(input: HindsightDiagnosticsInput): HindsightDiagnosticsReport;
}
/** Pure one-shot helper for simple Host status consumers. */
export declare function buildHindsightDiagnostics(input: HindsightDiagnosticsInput, options?: HindsightDiagnosticsOptions): HindsightDiagnosticsReport;
/** Convert a cluster settings snapshot into value-free webhook status fields. */
export declare function webhookStatusFromSnapshot(snapshot: {
    readonly webhookDiagnostics: readonly {
        readonly deliveryRef: string;
        readonly status: string;
    }[];
    readonly webhookDeliveries: readonly unknown[];
}): HindsightWebhookStatusInput;
export declare function pickStringOrUndefined(value: unknown, sensitive?: readonly string[]): string | undefined;
