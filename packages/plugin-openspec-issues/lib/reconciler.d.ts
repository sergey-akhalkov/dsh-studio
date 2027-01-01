import type { BindingConfig, ProviderKind, ResolvedConfig } from './config.js';
import type { OpenspecIssuesEngine } from './engine.js';
import type { ProviderAdapter } from './provider-contract.js';
import type { StateStore } from './store.js';
export interface TimerApi {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(id: unknown): void;
}
export interface ReconcilerOptions {
    readonly config: ResolvedConfig;
    readonly adapters?: ReadonlyMap<ProviderKind, ProviderAdapter>;
    readonly bindingAdapters?: ReadonlyMap<string, ProviderAdapter>;
    readonly engine: OpenspecIssuesEngine;
    readonly store: StateStore;
    readonly timers?: TimerApi;
    readonly now?: () => number;
    readonly random?: () => number;
    readonly assertOwnerCurrent?: () => void;
}
export declare class Reconciler {
    #private;
    constructor(options: ReconcilerOptions);
    start(): void;
    stop(): void;
    trigger(bindingId?: string): void;
    scanBinding(binding: BindingConfig): Promise<void>;
}
