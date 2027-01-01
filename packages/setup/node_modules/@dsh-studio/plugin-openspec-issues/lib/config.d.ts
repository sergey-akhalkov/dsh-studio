import z from '@deepseek-ai/schemastery';
export type ProviderKind = 'github' | 'onedev';
export interface BindingConfig {
    readonly id: string;
    readonly provider: ProviderKind;
    readonly server: string;
    readonly scope: string;
    readonly nodeId: string;
    readonly workspaceId: string;
    readonly targetBranch: string;
    readonly agentPreset: string;
    readonly credentialRef: string;
    readonly maintainers: readonly string[];
}
export interface Config {
    scanIntervalSeconds?: number;
    fullSweepSeconds?: number;
    maxActiveItems?: number;
    coordinatorId?: string;
    stateDir?: string;
    bindings?: readonly BindingConfig[];
}
export interface ResolvedConfig {
    readonly scanIntervalSeconds: number;
    readonly fullSweepSeconds: number;
    readonly maxActiveItems: number;
    readonly coordinatorId?: string;
    readonly stateDir?: string;
    readonly bindings: readonly BindingConfig[];
}
export declare const DEFAULT_SCAN_INTERVAL_SECONDS = 300;
export declare const DEFAULT_FULL_SWEEP_SECONDS = 3600;
export declare const DEFAULT_MAX_ACTIVE_ITEMS = 2;
export declare const MIN_SCAN_INTERVAL_SECONDS = 60;
export declare const MAX_SCAN_INTERVAL_SECONDS = 3600;
/** Validate and normalize owner input. No service, secret or provider is read here. */
export declare function resolveConfig(raw: unknown, previous?: ResolvedConfig): ResolvedConfig;
/**
 * Runtime tuning and credential rotation do not change work identity. With
 * persisted items, an owning binding cannot be removed or moved to another
 * scope, workspace, target or preset.
 */
export declare function validateBindingChanges(previous: ResolvedConfig, next: ResolvedConfig, ownedBindingIds?: ReadonlySet<string>): string[];
export declare const Config: ReturnType<typeof z.object>;
