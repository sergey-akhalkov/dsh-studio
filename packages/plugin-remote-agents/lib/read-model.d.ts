import type { AdapterSessionController, AdapterSessionQuery, AdapterSessions, AdapterSessionTitleService } from '@dsh-studio/mesh-core';
import { type OwnerProofBinding } from '@dsh-studio/mesh-core';
import { type BridgeInteraction, PendingInteractionBridge } from './interaction-bridge.js';
export interface ReadModelWorkspaceLike {
    readonly id: string;
    readonly title: string;
    readonly path?: string;
    readonly defaultEnvironmentId?: string;
    readonly sessionIds?: readonly string[];
}
export interface ReadModelWorkspaceRegistry {
    list?(): readonly ReadModelWorkspaceLike[];
    readonly archivedSessionIds?: readonly string[];
    resolveBySession?(sessionId: string): ReadModelWorkspaceLike | undefined;
    readonly environments?: {
        mainDirectory(id: string): string;
    };
}
export interface RemoteRelationLinks {
    readonly lead?: {
        readonly nodeId: string;
        readonly sessionId: string;
        readonly term: number;
        readonly epoch: number;
        readonly active: boolean;
    };
    readonly helpers?: readonly {
        readonly sessionId: string;
        readonly leadSessionId?: string;
        readonly leadNodeId?: string;
        readonly taskId?: string;
        readonly title?: string;
        readonly status?: string;
    }[];
}
export interface RemoteReadModelOptions {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly controller?: AdapterSessionController;
    readonly sessions?: AdapterSessions;
    readonly sessionTitle?: AdapterSessionTitleService;
    readonly sessionQuery?: AdapterSessionQuery;
    readonly workspaceRegistry?: ReadModelWorkspaceRegistry;
    readonly interactions?: PendingInteractionBridge;
    readonly relations?: () => RemoteRelationLinks;
    readonly now?: () => number;
    readonly pageEvents?: number;
}
export interface RemoteWorkspaceRow {
    readonly id: string;
    readonly title: string;
    readonly path?: string;
    readonly sessionIds: readonly string[];
}
export interface RemoteSessionRow {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly sessionId: string;
    readonly title: string;
    readonly workspaceId?: string;
    readonly parentSessionId?: string;
    readonly origin?: 'subagent' | 'side' | 'rewind';
    readonly running: boolean;
    readonly archived: boolean;
    readonly status: 'active' | 'completed' | 'archived';
    readonly updatedAt?: number;
    readonly cwd?: string;
    readonly role?: 'lead' | 'helper';
    readonly leadSessionId?: string;
    readonly taskId?: string;
    readonly attention: boolean;
    readonly attentionCount: number;
}
export interface RemoteCatalog {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly workspaces: readonly RemoteWorkspaceRow[];
    readonly sessions: readonly RemoteSessionRow[];
    readonly subagents: readonly RemoteSessionRow[];
    readonly generatedAt: number;
}
export interface RemoteHistoryEvent {
    readonly seq: number;
    readonly type: string;
    readonly time?: number;
    readonly data?: unknown;
}
export interface RemoteSessionOpen {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly sessionId: string;
    readonly title: string;
    readonly session: RemoteSessionRow | null;
    readonly history: readonly RemoteHistoryEvent[];
    readonly cursor: number;
    readonly truncated: boolean;
    readonly reset: boolean;
    readonly capabilities: RemoteSessionCapabilities;
    readonly pendingInteractions: readonly BridgeInteraction[];
    readonly subagents: readonly RemoteSessionRow[];
    readonly workspace?: RemoteWorkspaceRow;
}
export interface RemoteSessionStream {
    readonly nodeId: string;
    readonly sessionId: string;
    readonly events: readonly RemoteHistoryEvent[];
    readonly cursor: number;
    readonly truncated: boolean;
    readonly reset: boolean;
}
export interface RemoteSessionCapabilities {
    readonly prompt: boolean;
    readonly stop: boolean;
    readonly history: boolean;
    readonly fork: false;
    readonly archive: false;
    readonly attachments: false;
}
export interface RemoteCommandOutcome {
    readonly requestId: string;
    readonly sessionId: string;
    readonly outcome: 'accepted' | 'refused' | 'unknown';
    readonly code?: string;
    readonly message?: string;
}
export declare class ReadModelError extends Error {
    readonly code: string;
    readonly name = "ReadModelError";
    constructor(code: string, message: string);
}
/** Local Host read model and addressed command surface. */
export declare class RemoteSessionReadModel {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly interactions: PendingInteractionBridge;
    private readonly options;
    private readonly commandResults;
    private readonly now;
    private readonly pageEvents;
    constructor(options: RemoteReadModelOptions);
    /** Watch a session so the bridge claims its real DSH question/approval requests. */
    watch(sessionId: string): () => void;
    /** Pending and recently closed interactions, optionally for one session. */
    pendingInteractions(sessionId?: string): readonly BridgeInteraction[];
    /** Build the real DSH workspace/session catalog for this PC. */
    catalog(): Promise<RemoteCatalog>;
    /** Open one remote session with its latest history and pending interactions. */
    openSession(sessionId: string, options?: {
        readonly afterSeq?: number;
        readonly limit?: number;
    }): Promise<RemoteSessionOpen>;
    /** Read events after a cursor; an unrecoverable cursor asks the view to reset. */
    stream(sessionId: string, cursor?: number, options?: {
        readonly limit?: number;
    }): Promise<RemoteSessionStream>;
    /** Deliver a prompt to the real DSH session with request-id idempotence. */
    prompt(sessionId: string, text: string, requestId: string): Promise<RemoteCommandOutcome>;
    /** Stop the current run of a real DSH session. */
    stop(sessionId: string, requestId: string): Promise<RemoteCommandOutcome>;
    /** Answer a bridged interaction once; later answers are refused by the bridge. */
    decide(interactionId: string, value: unknown, source: 'local-owner-ui' | 'remote-owner'): BridgeInteraction;
    private assertSessionId;
    private record;
    private readEvents;
}
/** Generate a request id when the caller does not supply one. */
export declare function newCommandRequestId(): string;
/** Canonical proof binding shared by the signer page and the deciding worker. */
export declare function remoteInteractionProofBinding(interaction: BridgeInteraction, value: unknown, targetNode: string): OwnerProofBinding;
