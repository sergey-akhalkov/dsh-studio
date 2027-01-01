import { type Placement } from './cluster.js';
import { type BindingConfig, type ProviderKind } from './config.js';
import { type IssueObservation, type ProviderAdapter, type PullObservation } from './provider-contract.js';
import { type SessionDriver, type SessionEvent } from './sessions.js';
import type { StateStore } from './store.js';
export declare class OrchestratorError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export interface EngineOptions {
    readonly store: StateStore;
    readonly adapters?: ReadonlyMap<ProviderKind, ProviderAdapter>;
    readonly bindingAdapters?: ReadonlyMap<string, ProviderAdapter>;
    readonly bindings: readonly BindingConfig[];
    readonly sessions: SessionDriver;
    readonly coordinatorId?: string;
    readonly now?: () => string;
    readonly maxActiveItems?: number;
    readonly placement?: Placement;
    readonly assertCurrent?: () => void;
    readonly assertOwnerCurrent?: () => void;
}
export declare function itemKey(binding: BindingConfig, issueNumber: number): string;
export declare function sessionIdFor(coordinatorId: string, workItemId: string): string;
export declare class OpenspecIssuesEngine {
    #private;
    constructor(options: EngineOptions);
    processIssue(binding: BindingConfig, observation: IssueObservation): Promise<void>;
    processPull(binding: BindingConfig, observation: PullObservation): Promise<void>;
    syncSession(sessionId: string, events?: readonly SessionEvent[]): Promise<void>;
    syncActiveSessions(): Promise<void>;
    dispatchPending(binding: BindingConfig): Promise<void>;
    publish(sessionId: string, args: unknown): Promise<Record<string, unknown>>;
    rebind(itemKeyValue: string, sessionId: string): Promise<void>;
    retry(itemKeyValue: string): Promise<void>;
    status(): Record<string, unknown>;
}
