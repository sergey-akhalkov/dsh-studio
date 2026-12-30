/** Concrete Hindsight REST + supervisor adapter used by Host activation/bootstrap. */
import type { ActivationRuntime, CompositionVerification, ExpectedComposition } from './activation.js';
import type { BootstrapRuntime } from './bootstrap.js';
import { HindsightSupervisor, type HindsightSupervisorOptions } from './supervisor.js';
export interface HostActivationRuntimeOptions {
    readonly rootDir: string;
    readonly stateDir: string;
    readonly port: number;
    readonly apiUrl?: string;
    readonly runtimeDirectory?: string;
    readonly processCommand?: string;
    readonly processArgs?: readonly string[];
    readonly supervisorOptions?: Partial<HindsightSupervisorOptions>;
    readonly now?: () => Date;
    readonly env?: NodeJS.ProcessEnv;
    readonly onGatewayOpened?: () => void;
    readonly onGatewayClosed?: () => void;
}
/** Runs the plugin-owned loopback Hindsight and its restore/verification calls. */
export declare class HostHindsightActivationRuntime implements ActivationRuntime, BootstrapRuntime {
    private readonly options;
    private supervisor;
    private gatewayOpened;
    private exportPushEnabled;
    private runtimeVersion;
    private readonly importMetadataByBank;
    constructor(options: HostActivationRuntimeOptions);
    get apiUrl(): string;
    get supervisorInstance(): HindsightSupervisor | undefined;
    get isGatewayOpen(): boolean;
    get isExportPushEnabled(): boolean;
    get version(): string | undefined;
    startClosed(input: {
        readonly instanceId: string;
    }): Promise<void>;
    createInitialBankExport(): Promise<{
        readonly bankId: string;
        readonly entries: ReadonlyMap<string, Uint8Array>;
    }>;
    private waitForImport;
    importBank(input: {
        readonly bankId: string;
        readonly archive: Uint8Array;
    }): Promise<void>;
    verifyComposition(expected: ExpectedComposition): Promise<CompositionVerification>;
    openGateway(): Promise<void>;
    finishRestore(): Promise<void>;
    enableExportPush(): Promise<void>;
    close(): Promise<void>;
}
