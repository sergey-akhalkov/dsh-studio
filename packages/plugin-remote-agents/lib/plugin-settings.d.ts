/** Versioned non-secret plugin settings replicated through the cluster Raft log. */
import type { LogEntry, OwnerAuthorityConfig, OwnerProof, OwnerProofBinding, OwnerProofVerifier, OwnerTrustState } from '@dsh-studio/mesh-core';
export interface PluginSettingsEntry<T = unknown> {
    readonly namespace: string;
    readonly schemaVersion: number;
    readonly value: T;
    readonly revision: number;
    readonly updatedAt: number;
    readonly updatedBy: string;
    readonly proofId: string;
}
export interface PluginSettingsState {
    readonly schema: 1;
    readonly entries: Readonly<Record<string, PluginSettingsEntry>>;
}
export interface PluginSettingsUpdateSubject {
    readonly namespace: string;
    readonly schemaVersion: number;
    readonly value: unknown;
    readonly expectedRevision: number;
}
export interface PluginSettingsReplicatedCommand extends PluginSettingsUpdateSubject {
    readonly type: 'plugin.settings.update';
    readonly id: string;
    readonly clusterId: string;
    readonly actorNodeId: string;
    readonly at: number;
    readonly proof: OwnerProof;
}
export interface PluginSettingsCarrier {
    readonly ownerTrust: OwnerTrustState;
    readonly pluginSettings?: PluginSettingsState;
}
export declare function initialPluginSettingsState(): PluginSettingsState;
export declare function isPluginSettingsNamespace(value: unknown): value is string;
export declare function validatePluginSettingsUpdate(namespace: string, schemaVersion: number, value: unknown, expectedRevision?: number): void;
export declare function pluginSettingsProofBinding(clusterId: string, subject: PluginSettingsUpdateSubject, actorNodeId: string): OwnerProofBinding;
/** Binding for the initialization proof's authorized settings transition. */
export declare function pluginInitializationSettingsProofBinding(clusterId: string, subject: PluginSettingsUpdateSubject, actorNodeId: string, nonce: string): OwnerProofBinding;
export declare function applyPluginSettingsCommand<T extends PluginSettingsCarrier>(state: T, _entry: Pick<LogEntry, 'index' | 'term' | 'command'>, commandInput: unknown, config: OwnerAuthorityConfig, verifier: OwnerProofVerifier): Promise<T>;
