import { type HindsightHostContextLike } from './settings-routes.js';
import { HindsightSettingsWorkflow } from './settings-workflow.js';
export interface HindsightHostConfig {
    /** Machine-local plugin data root; never replicated. */
    readonly dataDir?: string;
    readonly gatewayPort?: number;
    readonly hindsightPort?: number;
    /** Background runtime staging/startup; tests may disable it. */
    readonly autoStartRuntime?: boolean;
    readonly runtimeVersion?: string;
    readonly processCommand?: string;
    readonly processArgs?: readonly string[];
    /** Optional override used by tests or advanced setups. */
    readonly backupIntervalMs?: number;
    readonly maintenanceIntervalMs?: number;
    readonly onDiagnosticEvent?: (event: import('./diagnostics.js').HindsightDiagnosticEvent) => void;
}
/**
 * Owns one Host-side Hindsight composition. Kept separate from the static
 * module entry so the official plugin can be dynamically imported only after
 * the effective loopback-gateway config is generated.
 */
export declare class HindsightHostController {
    private readonly ctx;
    private readonly config;
    readonly dataRoot: string;
    readonly gatewayPort: number;
    readonly hindsightPort: number;
    private readonly credentialsService;
    private readonly sidecar;
    private readonly credentialStore;
    private readonly historyStore;
    private readonly runtimeRoot;
    private gateway;
    private gatewayCore;
    private gatewayUrlValue;
    private effectiveConfigPathValue;
    private workflowValue;
    private supervisor;
    private runtimeReady;
    private gatewayAdmitted;
    private standaloneStarting;
    private activationResult;
    private activationAdapter;
    private activationServiceLast;
    private activating;
    private lastActivatedOwnerKey;
    private lastAppliedSettingsKey;
    private activationSettings;
    private activationSettingsKey;
    private fallbackSettings;
    private deferredSettingsKey;
    private mutationsPaused;
    private pendingMutations;
    private mutationDrainResolvers;
    private mutationGateOwner;
    private transitionQueue;
    private disposed;
    private localGitAccessCache;
    private readonly gitCliTokenCache;
    private lastPublished;
    private mirrorLastSyncedAt;
    private outageSince;
    private diagnosticsReport;
    private readonly webhookRefsValue;
    private clusterSettingsCoordinator;
    private readonly secretValueReader;
    private lifecycleTimer;
    private maintenanceTimer;
    private clusterMarker;
    private clusterWasObserved;
    private runtimeManager;
    private backupTimer;
    private backupTimerKey;
    private durableReadyValue;
    private disposers;
    private readonly diagnostics;
    private readonly log;
    constructor(ctx: HindsightHostContextLike & {
        get(name: string): unknown;
        effect?(callback: () => () => void, label?: string): unknown;
    }, config?: HindsightHostConfig);
    get gatewayUrl(): string;
    get effectiveConfigPath(): string;
    get workflow(): HindsightSettingsWorkflow;
    get diagnosticsStatus(): import('./diagnostics.js').HindsightDiagnosticsReport | undefined;
    private clusterService;
    private clusterConfigured;
    private syncCapabilityDurableReady;
    private localNodeId;
    private clusterId;
    private ensureRuntimeDirectory;
    private lastRuntimeBackupId;
    private gatewayOwnership;
    private gatewayCallbacks;
    private forwardLocalRequest;
    private pauseGatewayMutations;
    private resumeGatewayMutations;
    private withTransition;
    private effectiveLlmProvider;
    private readDeliveredLlmKey;
    private resolveLocalLlmCredential;
    /** Shared LLM precedence: delivered cluster secret, dedicated key, then eligible DSH DeepSeek key. */
    private resolveLlmCredential;
    private resolveGitCredential;
    private profileDirectory;
    private discoverGitCliToken;
    private runtimeEnvironment;
    private probeLocalGitAccess;
    private activationReadiness;
    private refreshDeliveredSidecars;
    private clusterDeps;
    private statusSnapshot;
    private workflowSettingsStore;
    private statusSource;
    private runBackup;
    private currentMirror;
    private confirmedWriterReadiness;
    private currentOwner;
    private clusterMemoryServing;
    private requireReadyWriter;
    private writerReadinessResponse;
    private refreshWriterReadiness;
    private publishManifestWebhookSidecars;
    private setWebhookRefs;
    private ownershipCheck;
    private initializeCluster;
    private sameWriterGenerationChanged;
    private initializeClusterAttempt;
    private initializeMemoryLocked;
    private activateClusterIfPossible;
    private resolveCommonAncestor;
    private noteActivatedManifest;
    private stopBackupTimer;
    private startBackupTimer;
    private runScheduledBackup;
    /** Start the gateway, write effective config, and create workflow/routes. */
    prepare(): Promise<{
        gatewayUrl: string;
        effectiveConfigPath: string;
    }>;
    private startStandaloneRuntime;
    private startLifecycleTimers;
    private resetClusterRuntime;
    private isOwnerNode;
    private deferSettingsTransition;
    private applyEffectiveSettings;
    private handleSettingsChanged;
    private syncLifecycle;
    private syncLifecycleLocked;
    private runMaintenance;
    private runMaintenanceLocked;
    /** Stop owned timers, processes, gateway and RPC registration; data is preserved. */
    dispose(): Promise<void>;
}
export declare function newController(ctx: HindsightHostContextLike, config?: HindsightHostConfig): HindsightHostController;
