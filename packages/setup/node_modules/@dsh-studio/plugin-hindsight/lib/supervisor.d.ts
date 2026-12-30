export type HindsightMode = 'standalone' | 'cluster';
export type SupervisorState = 'stopped' | 'starting' | 'ready' | 'restarting' | 'unavailable' | 'conflict' | 'problem';
export interface StoreLayout {
    readonly mode: HindsightMode;
    readonly activationId: string | null;
    readonly homeDir: string;
    readonly dataDir: string;
    readonly storeMarker: string;
}
export interface StoreProbeResult {
    readonly ok: boolean;
    readonly reason?: 'corrupt' | 'locked' | 'unreadable' | 'detached';
    readonly message?: string;
}
export interface ManagedChildProcess {
    readonly pid?: number;
    kill(signal?: NodeJS.Signals | number): void;
    onceExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
    unref?(): void;
}
export interface ProcessLaunchSpec {
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
}
export interface ProcessLauncher {
    launch(spec: ProcessLaunchSpec): ManagedChildProcess;
}
export interface HealthProblem {
    readonly code: 'provider-credential' | 'provider-quota';
    readonly message: string;
}
export interface HealthResult {
    readonly healthy: boolean;
    readonly version?: string;
    readonly databaseConnected?: boolean;
    readonly problem?: HealthProblem;
    readonly reason?: string;
}
export interface HindsightSupervisorOptions {
    readonly rootDir: string;
    readonly mode: HindsightMode;
    readonly port: number;
    readonly runtimeVersion?: string;
    /** Staged runtime generation directory containing the venv. */
    readonly runtimeDirectory?: string;
    readonly processCommand?: string;
    readonly processArgs?: readonly string[];
    readonly launcher?: ProcessLauncher;
    readonly healthCheck?: (baseUrl: string, context: {
        layout: StoreLayout;
    }) => Promise<HealthResult>;
    readonly storeProbe?: (layout: StoreLayout) => Promise<StoreProbeResult>;
    readonly portOccupied?: (host: string, port: number) => Promise<boolean>;
    readonly healthIntervalMs?: number;
    readonly healthFailureThreshold?: number;
    /** Bounded readiness wait for a newly launched process before the first restart. */
    readonly startupTimeoutMs?: number;
    readonly startupPollIntervalMs?: number;
    readonly restartBaseDelayMs?: number;
    readonly restartMaxDelayMs?: number;
    readonly now?: () => Date;
    readonly env?: NodeJS.ProcessEnv;
}
export interface HindsightSupervisorStatus {
    readonly mode: HindsightMode;
    readonly state: SupervisorState;
    readonly layout?: StoreLayout;
    readonly pid?: number;
    readonly version?: string;
    readonly restartAttempts: number;
    readonly nextRestartAt?: number;
    readonly reason?: string;
    readonly problem?: HealthProblem;
    readonly recovery?: string;
}
export declare const STANDALONE_STORE_MARKER = ".dsh-hindsight-store.json";
export declare const STANDALONE_LOCK_FILE = ".lock";
export declare const STANDALONE_DETACHED_MARKER = ".dsh-hindsight-cluster-configured";
export declare const CLUSTER_ACTIVATION_MARKER = "activation.json";
export declare const MEMORY_PROVIDER_CREDENTIAL = "provider-credential";
export declare const MEMORY_PROVIDER_QUOTA = "provider-quota";
/** Resolve the mode-specific store without ever mixing standalone and cluster data. */
export declare function resolveStoreLayout(rootDir: string, mode: HindsightMode, activationId?: string | null): StoreLayout;
/** Preserve the standalone store untouched while explicitly detaching it for cluster mode. */
export declare function detachStandaloneStore(rootDir: string, now?: () => Date): void;
export declare function isStandaloneStoreDetached(rootDir: string): boolean;
/** Explicit operator reconfiguration back to standalone; never called automatically. */
export declare function clearStandaloneStoreDetachment(rootDir: string): boolean;
/**
 * One plugin-owned Hindsight process. Cluster activations use fresh isolated
 * directories; standalone reopens its one durable store and never initializes
 * an empty replacement when that store is damaged.
 */
export declare class HindsightSupervisor {
    private readonly options;
    private readonly launcher;
    private readonly cleansDetachedProcesses;
    private readonly portOccupied;
    private readonly healthFailureThreshold;
    private readonly healthIntervalMs;
    private readonly startupTimeoutMs;
    private readonly startupPollIntervalMs;
    private readonly restartBaseDelayMs;
    private readonly restartMaxDelayMs;
    private mode;
    private state;
    private layoutValue;
    private child;
    private healthTimer;
    private restartTimer;
    private restartAttempts;
    private consecutiveFailures;
    private nextRestartAt;
    private reason;
    private problem;
    private version;
    private stopping;
    private startingPromise;
    private restartCleanup;
    constructor(options: HindsightSupervisorOptions);
    get modeValue(): HindsightMode;
    get storeLayout(): StoreLayout | undefined;
    status(): HindsightSupervisorStatus;
    private baseUrl;
    private prepareClusterLayout;
    private prepareStandaloneLayout;
    private processEnvironment;
    private launchProcess;
    private clearHealthTimer;
    private clearRestartTimer;
    private stopOwnedProcess;
    private scheduleRestart;
    private restartAfterBackoff;
    private verifyStartupHealthOrFail;
    private handleUnhealthy;
    /** Run one health check against this supervisor's private loopback endpoint. */
    checkHealth(): Promise<HindsightSupervisorStatus>;
    /** Start one activation; never creates a fresh standalone store over an existing damaged one. */
    start(): Promise<HindsightSupervisorStatus>;
    private startInternal;
    /** Stop only the plugin-owned process and timers; stores are left on disk. */
    stop(): Promise<void>;
    /** Lose writer ownership: stop and drop the activation layout so re-promotion is fresh. */
    loseOwnership(): Promise<void>;
    /** Switch mode without opening or merging the standalone store from cluster mode. */
    switchMode(mode: HindsightMode): Promise<void>;
}
/** Classify provider credential/quota messages for diagnostics without echoing secrets. */
export declare function classifyProviderFailure(status: number, text: string): HealthProblem | undefined;
