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
    private repositoryReady;
    private activationResult;
    private activationAdapter;
    private runtimeManager;
    private backupTimer;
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
    private clusterService;
    private clusterConfigured;
    private localNodeId;
    private clusterId;
    private ensureRuntimeDirectory;
    private gatewayOwnership;
    private gatewayCallbacks;
    private clusterDeps;
    private statusSnapshot;
    private workflowSettingsStore;
    private statusSource;
    private runBackup;
    private ownershipCheck;
    private initializeCluster;
    private activateClusterIfPossible;
    private startBackupTimer;
    /** Start the gateway, write effective config, and create workflow/routes. */
    prepare(): Promise<{
        gatewayUrl: string;
        effectiveConfigPath: string;
    }>;
    private startStandaloneRuntime;
    /** Stop owned timers, processes, gateway and RPC registration; data is preserved. */
    dispose(): Promise<void>;
}
export declare function newController(ctx: HindsightHostContextLike, config?: HindsightHostConfig): HindsightHostController;
