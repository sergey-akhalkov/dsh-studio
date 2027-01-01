import type { AdapterPresetRegistry, AdapterPromptContentPart, AdapterSessionController, AdapterSessionQuery, AdapterSessions, AdapterSessionTitleService } from '@dsh-studio/mesh-core';
import { type OwnerProofBinding } from '@dsh-studio/mesh-core';
import { type BridgeEvent, type BridgeInteraction, PendingInteractionBridge } from './interaction-bridge.js';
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
    readonly pinnedSessionIds?: readonly string[];
    resolveBySession?(sessionId: string): ReadModelWorkspaceLike | undefined;
    readonly environments?: {
        mainDirectory(id: string): string;
        get?(id: string): {
            readonly id: string;
            readonly resources: readonly {
                readonly kind: 'dir';
                readonly path: string;
            }[];
        };
    };
    archiveSession?(sessionId: string, options?: {
        readonly stopActivity?: boolean;
    }): Promise<void>;
    unarchiveSession?(sessionId: string): Promise<void>;
    pinSession?(sessionId: string): Promise<void>;
    unpinSession?(sessionId: string): Promise<void>;
    insertSessionBefore?(workspaceId: string, sessionId: string, beforeSessionId?: string): Promise<unknown>;
}
export interface RemoteEnvironmentView {
    readonly id: string;
    readonly resources: readonly {
        readonly kind: 'dir';
        readonly path: string;
    }[];
}
export interface RemotePresetDescriptor {
    readonly id: string;
    readonly name?: string;
    readonly description?: string;
    readonly broken?: string;
    readonly isDefault?: boolean;
}
export interface RemoteModelDescriptor {
    readonly provider: string;
    readonly id: string;
    readonly name?: string;
    readonly description?: string;
    readonly inputModalities?: readonly string[];
    readonly badge?: unknown;
}
export interface RemoteCatalogCapabilities {
    readonly create: boolean;
    readonly prompt: boolean;
    readonly steer: boolean;
    readonly stop: boolean;
    readonly rename: boolean;
    readonly fork: boolean;
    readonly archive: boolean;
    readonly unarchive: boolean;
    readonly pin: boolean;
    readonly unpin: boolean;
    readonly reorder: boolean;
    readonly search: boolean;
    readonly queue: boolean;
    readonly steerQueue: boolean;
    readonly selectModel: boolean;
    readonly command: boolean;
    readonly attachment: boolean;
    readonly upload: boolean;
    readonly uploadImage: boolean;
    readonly workspaceMutation: false;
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
        readonly leadProfileId?: string;
        readonly leadInstanceId?: string;
        readonly taskId?: string;
        readonly title?: string;
        readonly status?: string;
    }[];
}
export interface RemoteReadModelOptions {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly profileId?: string;
    readonly instanceId?: string;
    /** Workspace roots this Host permits remote views to read and control. */
    readonly allowedWorkspaceRoots?: readonly string[];
    /** Workspace ids explicitly permitted regardless of path. */
    readonly allowedWorkspaceIds?: readonly string[];
    readonly controller?: AdapterSessionController;
    readonly sessions?: AdapterSessions;
    readonly sessionTitle?: AdapterSessionTitleService;
    readonly sessionQuery?: AdapterSessionQuery;
    readonly sessionProjections?: {
        getProjections(session: unknown, keys?: unknown): {
            readonly asOfSeq: number;
            readonly values: Readonly<Record<string, unknown>>;
        };
    };
    readonly statePath?: string;
    readonly agentPresets?: AdapterPresetRegistry;
    readonly llm?: {
        listProviders(): readonly {
            readonly id: string;
            readonly name: string;
        }[];
        listModels(provider: string): Promise<readonly RemoteModelDescriptor[]>;
    };
    readonly sessionCommands?: {
        execute(sessionId: string, line: string, args?: readonly unknown[]): Promise<unknown>;
    };
    readonly fileUploads?: {
        uploadStream(request: {
            readonly sessionId: string;
            readonly data: AsyncIterable<Uint8Array>;
            readonly name?: string;
        }): Promise<unknown>;
        uploadImageStream?(request: {
            readonly sessionId: string;
            readonly data: AsyncIterable<Uint8Array>;
            readonly mediaType: string;
            readonly name?: string;
        }): Promise<unknown>;
    };
    readonly workspaceRegistry?: ReadModelWorkspaceRegistry;
    readonly interactions?: PendingInteractionBridge;
    readonly relations?: () => RemoteRelationLinks;
    readonly now?: () => number;
    readonly pageEvents?: number;
}
export interface RemoteProjectionBaseline {
    readonly asOfSeq: number;
    readonly values: Readonly<Record<string, unknown>>;
}
export interface RemoteProjectionHints extends RemoteProjectionBaseline {
    readonly kind: 'cached' | 'sequenced';
}
export interface RemoteWorkspaceRow {
    readonly id: string;
    readonly title: string;
    readonly path?: string;
    readonly defaultEnvironmentId?: string;
    readonly environment?: RemoteEnvironmentView;
    readonly sessionIds: readonly string[];
}
export interface RemoteSessionRow {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly profileId: string;
    readonly instanceId: string;
    readonly sessionId: string;
    readonly title: string;
    readonly workspaceId?: string;
    readonly parentSessionId?: string;
    readonly origin?: 'subagent' | 'side' | 'rewind';
    readonly running: boolean;
    readonly blank?: boolean;
    readonly archived: boolean;
    readonly pinned?: boolean;
    readonly status: 'active' | 'completed' | 'archived';
    readonly updatedAt?: number;
    readonly cwd?: string;
    readonly role?: 'lead' | 'helper';
    readonly leadSessionId?: string;
    readonly taskId?: string;
    readonly leadNodeId?: string;
    readonly leadProfileId?: string;
    readonly leadInstanceId?: string;
    readonly environment: {
        readonly nodeId: string;
        readonly profileId: string;
        readonly instanceId: string;
        readonly workspaceId?: string;
        readonly workspaceTitle?: string;
        readonly workspacePath?: string;
        readonly cwd?: string;
    };
    readonly attention: boolean;
    readonly attentionCount: number;
    readonly projections?: RemoteProjectionHints;
}
export interface RemoteCatalog {
    readonly nodeId: string;
    readonly hostName?: string;
    readonly services?: {
        readonly controller: boolean;
        readonly workspaceRegistry: boolean;
    };
    readonly clusterId?: string;
    readonly profileId: string;
    readonly instanceId: string;
    readonly workspaces: readonly RemoteWorkspaceRow[];
    readonly environments?: readonly RemoteEnvironmentView[];
    readonly presets?: readonly RemotePresetDescriptor[];
    readonly models?: readonly RemoteModelDescriptor[];
    readonly capabilities?: RemoteCatalogCapabilities;
    readonly sessions: readonly RemoteSessionRow[];
    readonly subagents: readonly RemoteSessionRow[];
    readonly generatedAt: number;
}
export interface RemoteHistoryEvent {
    readonly seq: number;
    readonly type: string;
    readonly time?: number;
    readonly data?: unknown;
    readonly ignorable?: true;
    readonly surfaceOp?: unknown;
    readonly sourceEventSeqs?: unknown;
}
export interface RemoteSessionOpen {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly profileId: string;
    readonly instanceId: string;
    readonly sessionId: string;
    readonly address: {
        readonly clusterId?: string;
        readonly nodeId: string;
        readonly profileId: string;
        readonly instanceId: string;
        readonly workspaceId?: string;
        readonly sessionId: string;
    };
    readonly title: string;
    readonly hasOlder?: boolean;
    readonly session: RemoteSessionRow | null;
    readonly history: readonly RemoteHistoryEvent[];
    readonly cursor: number;
    readonly projections?: RemoteProjectionBaseline;
    readonly truncated: boolean;
    readonly reset: boolean;
    readonly capabilities: RemoteSessionCapabilities;
    readonly pendingInteractions: readonly BridgeInteraction[];
    readonly interactionCursor: number;
    readonly interactionIncarnation: string;
    readonly interactionEvents: readonly BridgeEvent[];
    readonly subagents: readonly RemoteSessionRow[];
    readonly workspace?: RemoteWorkspaceRow;
    readonly environment: RemoteSessionRow['environment'];
}
export interface RemoteSessionStream {
    readonly nodeId: string;
    readonly sessionId: string;
    readonly events: readonly RemoteHistoryEvent[];
    readonly cursor: number;
    readonly projections?: RemoteProjectionBaseline;
    readonly truncated: boolean;
    readonly reset: boolean;
    readonly interactionEvents: readonly BridgeEvent[];
    readonly interactionCursor: number;
    readonly interactionIncarnation: string;
    readonly interactionReset: boolean;
    readonly pendingInteractions?: readonly BridgeInteraction[];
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
    readonly result?: unknown;
}
export declare const REMOTE_SESSION_ACTIONS: readonly ['create', 'prompt', 'stop', 'rename', 'fork', 'updateQueue', 'resumeQueue', 'selectModel', 'command', 'attachment', 'search', 'archive', 'unarchive', 'pin', 'unpin', 'reorder', 'selectPreset', 'presetComposed', 'presetLabel', 'upload', 'uploadImage'];
export type RemoteSessionActionKind = (typeof REMOTE_SESSION_ACTIONS)[number];
export interface RemoteSessionActionRequest {
    readonly action: RemoteSessionActionKind;
    readonly requestId: string;
    readonly sessionId?: string;
    readonly workspaceId?: string;
    readonly agentPreset?: string;
    readonly cwd?: string;
    readonly text?: string;
    readonly content?: readonly AdapterPromptContentPart[];
    readonly mode?: 'queue' | 'steer';
    readonly title?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly atSeq?: number;
    readonly allowMigration?: boolean;
    readonly itemId?: string;
    readonly queueAction?: unknown;
    readonly line?: string;
    readonly args?: readonly unknown[];
    readonly attachment?: unknown;
    readonly query?: string;
    readonly archived?: string;
    readonly expanded?: boolean;
    readonly seen?: readonly string[];
    readonly continuation?: boolean;
    readonly beforeSessionId?: string;
    readonly stopActivity?: boolean;
    readonly data?: string;
    readonly name?: string;
    readonly mediaType?: string;
    readonly nodeId?: string;
    readonly clusterId?: string;
    readonly profileId?: string;
    readonly instanceId?: string;
}
export declare class ReadModelError extends Error {
    readonly code: string;
    readonly name = "ReadModelError";
    constructor(code: string, message: string);
}
export interface HostAddressExpectation {
    readonly nodeId?: string;
    readonly clusterId?: string;
    readonly profileId?: string;
    readonly instanceId?: string;
}
export declare function assertHostAddress(target: {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly profileId: string;
    readonly instanceId: string;
}, expected: HostAddressExpectation): void;
/** Validate the DSH 0.4.0-rc.2 wire envelope before it crosses the mesh. */
export declare function assertRemoteHistoryEvent(value: unknown): asserts value is RemoteHistoryEvent;
/** Local Host read model and addressed command surface. */
export declare class RemoteSessionReadModel {
    readonly nodeId: string;
    readonly clusterId?: string;
    readonly profileId: string;
    readonly instanceId: string;
    readonly interactions: PendingInteractionBridge;
    private readonly options;
    private readonly commandResults;
    private readonly storedCommands;
    private readonly loadedUnknown;
    private readonly stopTurns;
    private readonly allowedRoots;
    private readonly allowedWorkspaceIds;
    private readonly unrestricted;
    private readonly now;
    private readonly pageEvents;
    private discoveryCache;
    private discoveryInFlight;
    private readonly coldTitles;
    private readonly coldTitleReads;
    constructor(options: RemoteReadModelOptions);
    private loadState;
    private persistState;
    private trimStoredCommands;
    /** Watch a session so the bridge claims its real DSH question/approval requests. */
    watch(sessionId: string): Promise<() => void>;
    private pathAllowed;
    private workspaceAllowed;
    private registryWorkspaces;
    private workspaceForSession;
    /** Refuse sessions outside the configured permitted workspaces. */
    assertSessionAllowed(sessionId: string, depth?: number): Promise<void>;
    private coldTitle;
    /** Pending and recently closed interactions, optionally for one session. */
    pendingInteractions(sessionId?: string): readonly BridgeInteraction[];
    /**
     * Presets and model descriptors change slowly and model discovery may hit
     * provider networks; cache them and never block session history on them.
     */
    private discoverDescriptors;
    /** Build the real DSH workspace/session catalog for this PC. */
    catalog(options?: {
        readonly discovery?: boolean;
    }): Promise<RemoteCatalog>;
    /** Open one remote session with its latest history and pending interactions. */
    openSession(sessionId: string, options?: {
        readonly afterSeq?: number;
        readonly beforeSeq?: number;
        readonly limit?: number;
    }): Promise<RemoteSessionOpen>;
    /** Read events after a cursor; an unrecoverable cursor asks the view to reset. */
    stream(sessionId: string, cursor?: number, options?: {
        readonly limit?: number;
        readonly interactionCursor?: number;
        readonly interactionIncarnation?: string;
    }): Promise<RemoteSessionStream>;
    /** Deliver a prompt to the real DSH session with request-id idempotence. */
    prompt(sessionId: string, text: string, requestId: string): Promise<RemoteCommandOutcome>;
    /** Stop the current run of a real DSH session. */
    stop(sessionId: string, requestId: string): Promise<RemoteCommandOutcome>;
    /** Execute one addressed ordinary-session action with durable request-id idempotence. */
    action(raw: unknown): Promise<RemoteCommandOutcome>;
    private fingerprintOf;
    private createAction;
    private safeSessionAllowed;
    private performAction;
    private actionFailure;
    /** Answer a bridged interaction once; later answers are refused by the bridge. */
    decide(interactionId: string, value: unknown, source: 'local-owner-ui' | 'remote-owner', requestId?: string): BridgeInteraction;
    /** Enforce the current workspace policy before a remotely relayed decision. */
    assertRemoteDecisionAllowed(interactionId: string): Promise<void>;
    private assertSessionId;
    private runCommand;
    private trimCommandResults;
    private readEvents;
    private readProjections;
}
/** Generate a request id when the caller does not supply one. */
export declare function newCommandRequestId(): string;
/** Canonical proof binding shared by the signer page and the deciding worker. */
export declare function remoteInteractionProofBinding(interaction: BridgeInteraction, value: unknown, targetNode: string): OwnerProofBinding;
