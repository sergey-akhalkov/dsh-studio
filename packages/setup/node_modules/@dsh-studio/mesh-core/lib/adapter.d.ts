import type { PolicyResult } from './policy.js';
/** Protocol version advertised in status and encoded in RPC method names. */
export declare const NODE_ADAPTER_VERSION = 1;
/** Every operation the shared node adapter can expose. */
export declare const NODE_ADAPTER_OPERATIONS: readonly ['status', 'title', 'list', 'create', 'prompt', 'stop', 'events'];
export type NodeAdapterOperation = (typeof NODE_ADAPTER_OPERATIONS)[number];
/** Versioned RPC method names accepted by `NodeAdapter.handle`. */
export declare const NODE_ADAPTER_METHODS: {
    readonly status: 'node.v1.status';
    readonly title: 'node.v1.title';
    readonly list: 'node.v1.list';
    readonly create: 'node.v1.create';
    readonly prompt: 'node.v1.prompt';
    readonly stop: 'node.v1.stop';
    readonly events: 'node.v1.events';
};
/** One text block as the Host session log carries it. */
export interface AdapterTextBlock {
    readonly type: 'text';
    readonly text: string;
}
/** One inline image part accepted by the Host prompt endpoint. */
export interface AdapterImageBlock {
    readonly type: 'image';
    readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    readonly data: string;
    readonly name?: string;
}
/** One staged file receipt part accepted by the Host prompt endpoint. */
export interface AdapterFileBlock {
    readonly type: 'file';
    readonly receiptId: string;
}
/** One Host prompt content part. */
export type AdapterPromptContentPart = AdapterTextBlock | AdapterImageBlock | AdapterFileBlock;
/** One session event as the Host log carries it. */
export interface AdapterSessionEvent {
    readonly type: string;
    readonly seq: number;
    readonly time: number;
    readonly data: unknown;
    readonly ignorable?: true;
    readonly surfaceOp?: unknown;
    readonly sourceEventSeqs?: unknown;
}
/** One live session as the adapter reads it. */
export interface AdapterSession {
    readonly id: string;
    readonly header: {
        readonly origin?: 'subagent' | 'side' | 'rewind';
        readonly isSeeded?: boolean;
        readonly parentSession?: string;
        readonly cwd?: string;
    };
    snapshotEvents(): readonly AdapterSessionEvent[];
}
/** One cold stored session log as `session-query.readSession` returns it. */
export interface AdapterColdSessionSnapshot {
    readonly session: {
        readonly id?: string;
        readonly origin?: 'subagent' | 'side' | 'rewind';
        readonly isSeeded?: boolean;
        readonly parentSession?: string;
        readonly cwd?: string;
    };
    readonly events: readonly AdapterSessionEvent[];
}
/** One Session-list row from the Host controller. */
export interface AdapterSessionSummary {
    readonly sessionId: string;
    readonly origin?: 'subagent';
    readonly parentSessionId?: string;
    readonly running?: boolean;
    readonly blank?: boolean;
    readonly updatedAt?: number;
    readonly projections?: unknown;
}
/** Exact Host projection snapshot observed without activating a cold session. */
export interface AdapterSessionProjectionObservation {
    readonly projections?: {
        readonly asOfSeq: number;
        readonly values: Readonly<Record<string, unknown>>;
    };
    dispose?(): void;
    [Symbol.dispose]?(): void;
}
/** Creation request accepted by the Host session controller. */
export interface AdapterSessionCreateRequest {
    readonly workspaceId?: string;
    readonly cwd?: string;
    readonly sessionId?: string;
    readonly agentPreset?: string;
}
/** The subset of the Host session controller used by the adapter. */
export interface AdapterSessionController {
    list(request?: unknown): Promise<{
        readonly items: readonly AdapterSessionSummary[];
    }>;
    prompt(request: {
        readonly requestId: string;
        readonly sessionId: string;
        readonly mode: 'queue' | 'steer';
        readonly content: readonly AdapterPromptContentPart[];
    }, signal: AbortSignal): Promise<{
        readonly accepted: true;
    }>;
    cancel(request: {
        readonly sessionId: string;
    }): {
        readonly accepted: true;
    };
    create?(request: AdapterSessionCreateRequest): Promise<{
        readonly sessionId: string;
        readonly agentPreset?: string;
    }>;
    selectModel?(request: {
        readonly sessionId: string;
        readonly provider: string;
        readonly model: string;
        readonly reasoningEffort?: string;
    }): Promise<unknown>;
    rename?(request: {
        readonly sessionId: string;
        readonly title: string;
    }): Promise<{
        readonly title: string;
        readonly seq: number;
    }>;
    fork?(request: {
        readonly sessionId: string;
        readonly atSeq?: number;
        readonly allowMigration?: boolean;
    }): Promise<{
        readonly sessionId: string;
    }>;
    updateQueue?(request: {
        readonly sessionId: string;
        readonly itemId: string;
        readonly action: unknown;
    }): Promise<{
        readonly accepted: true;
    }>;
    resumeQueue?(request: {
        readonly sessionId: string;
    }): Promise<{
        readonly accepted: true;
    }>;
    attachment?(request: {
        readonly sessionId: string;
        readonly attachment: unknown;
    }): Promise<{
        readonly attachment: unknown;
        readonly data: string;
    }>;
    searchStream?(request: unknown, signal: AbortSignal): AsyncIterable<unknown>;
    resolveAgent?(sessionId: string): Promise<{
        readonly agent?: unknown;
        readonly error?: unknown;
    }>;
}
/** The subset of the Host session store used by the adapter. */
export interface AdapterSessions {
    get(sessionId: string): AdapterSession | undefined;
    flush(session: AdapterSession): Promise<boolean>;
}
/** The subset of the session-title service used by the adapter. */
export interface AdapterSessionTitleService {
    get(session: AdapterSession): {
        readonly title: string;
    } | undefined;
}
/** The subset of the session-query service that reads cold stored logs. */
export interface AdapterSessionQuery {
    readSession(sessionId: string): Promise<AdapterColdSessionSnapshot>;
    readTitle?(sessionId: string): Promise<{
        readonly title: string;
    } | undefined>;
    observeSession?(sessionId: string, options?: {
        readonly projectionMode?: 'all' | 'none';
    }): Promise<AdapterSessionProjectionObservation>;
}
/** Workspace/archive surface used by the adapter. */
export interface AdapterWorkspaceRegistry {
    readonly archivedSessionIds: readonly string[];
    list?(): readonly {
        readonly id: string;
        readonly title: string;
        readonly path?: string;
    }[];
}
/** Agent-preset registry surface used by the adapter. */
export interface AdapterPresetRegistry {
    list(): Promise<readonly {
        readonly id: string;
        readonly broken?: string;
        readonly name?: string;
        readonly description?: string;
        readonly isDefault?: boolean;
    }[]>;
    select?(agent: unknown, agentPreset: string): Promise<string>;
    composed?(agent: unknown): Promise<string | null>;
    label?(agent: unknown): unknown;
}
/** Logger facade accepted by the adapter. */
export interface AdapterLogger {
    info(message: string): void;
    warn(message: string): void;
    debug(message: string): void;
    error(message: string): void;
}
/** One workspace advertised by a node. */
export interface AdapterWorkspace {
    readonly id: string;
    readonly title: string;
    readonly path?: string;
}
/** One concurrency/resource slot advertised by a node. */
export interface AdapterResourceSlot {
    readonly id: string;
    readonly capacity?: number;
    readonly available?: number;
    readonly labels?: readonly string[];
}
/** Capacity configuration supplied by the node plugin. */
export interface AdapterCapacityConfig {
    readonly maxConcurrentRuns?: number;
    readonly activeRuns?: number | (() => number);
    readonly resourceSlots?: readonly AdapterResourceSlot[];
}
/** Advertised capacity snapshot. */
export interface AdapterCapacity {
    readonly maxConcurrentRuns?: number;
    readonly activeRuns: number;
    readonly availableRuns?: number;
    readonly resourceSlots: readonly AdapterResourceSlot[];
}
/** Configured request-size and durability policy. */
export interface AdapterRequestLimits {
    /** Maximum prompt text characters; unlimited when omitted. */
    readonly maxPromptCharacters?: number;
    /** Maximum prompt text UTF-8 bytes; unlimited when omitted. */
    readonly maxPromptBytes?: number;
    /** Maximum events returned by one event read; defaults to 200. */
    readonly maxEventRead?: number;
    /** Adapter-side prompt call timeout; defaults to 170000 ms. */
    readonly promptTimeoutMs?: number;
    /** Maximum persisted command records; defaults to 500. */
    readonly maxCommandRecords?: number;
}
/** Public view of the configured request-size policy. */
export interface AdapterLimitsView {
    readonly maxPromptCharacters?: number;
    readonly maxPromptBytes?: number;
    readonly maxEventRead: number;
}
/** Authenticated caller and its optional operation/session/workspace scope. */
export interface AdapterCaller {
    /** Authenticated peer identity bound by the transport. */
    readonly peerId: string;
    /** Operations this caller may invoke; omitted means every supported operation. */
    readonly operations?: readonly NodeAdapterOperation[];
    /** Workspace ids this caller may use; omitted means every configured workspace. */
    readonly workspaceIds?: readonly string[];
    /** Session ids this caller may access; omitted means no per-caller session restriction. */
    readonly sessionIds?: readonly string[];
}
/** Input passed to a plugin-supplied authorization hook. */
export interface AdapterCallScope {
    readonly caller: AdapterCaller;
    readonly operation: NodeAdapterOperation;
    readonly sessionId?: string;
    readonly workspaceId?: string;
    readonly cwd?: string;
    readonly agentPreset?: string;
}
/** Pluggable caller authorization hook run before scope checks and side effects. */
export type AdapterAuthorizer = (scope: AdapterCallScope) => PolicyResult | Promise<PolicyResult>;
/** Advertised node capabilities, capacity and request limits. */
export interface AdapterStatus {
    readonly protocolVersion: typeof NODE_ADAPTER_VERSION;
    readonly nodeId: string;
    readonly label: string;
    readonly operations: readonly NodeAdapterOperation[];
    readonly workspaces: readonly AdapterWorkspace[];
    readonly presets: readonly string[];
    readonly capacity: AdapterCapacity;
    readonly limits: AdapterLimitsView;
}
/** Create one root session idempotently by request id. */
export interface AdapterCreateRequest {
    readonly requestId: string;
    readonly workspaceId?: string;
    readonly cwd?: string;
    readonly agentPreset?: string;
}
export interface AdapterCreateResult {
    readonly sessionId: string;
}
/** Admit one prompt or follow-up idempotently by request id. */
export interface AdapterPromptRequest {
    readonly requestId: string;
    readonly sessionId: string;
    readonly text?: string;
    readonly content?: readonly AdapterPromptContentPart[];
}
export interface AdapterPromptResult {
    readonly accepted: true;
    readonly outcome: 'delivered' | 'rejected' | 'unavailable';
    readonly notice?: string;
}
/** Stop the currently observed run once per request id. */
export interface AdapterStopRequest {
    readonly requestId: string;
    readonly sessionId: string;
}
export interface AdapterStopResult {
    readonly stopped: boolean;
    readonly notice?: string;
}
/** Authorized bounded event/history read. */
export interface AdapterEventsRequest {
    readonly sessionId: string;
    readonly afterSeq?: number;
    readonly limit?: number;
}
export interface AdapterEventsResult {
    readonly sessionId: string;
    readonly events: readonly AdapterSessionEvent[];
    readonly truncated: boolean;
}
export interface AdapterTitleResult {
    readonly title?: string;
}
/** One root session row returned by session listing. */
export interface AdapterSessionRow {
    readonly sessionId: string;
    readonly title: string;
    readonly running: boolean;
    readonly archived: boolean;
    readonly cwd?: string;
}
/** Options supplied by the node plugin. */
export interface NodeAdapterOptions {
    readonly nodeId: string;
    readonly label?: string;
    readonly statePath: string;
    readonly controller?: AdapterSessionController | undefined;
    readonly sessions?: AdapterSessions | undefined;
    readonly sessionTitle?: AdapterSessionTitleService | undefined;
    readonly sessionQuery?: AdapterSessionQuery | undefined;
    readonly workspaceRegistry?: AdapterWorkspaceRegistry | undefined;
    /** Explicit configured workspace list; overrides the registry listing when present. */
    readonly workspaces?: readonly AdapterWorkspace[] | undefined;
    /** Allowed workspace roots; absolute cwd/workspace requests outside them are refused. */
    readonly allowedWorkspaceRoots?: readonly string[] | undefined;
    readonly agentPresets?: AdapterPresetRegistry | undefined;
    /** Static preset ids used when no preset registry is supplied. */
    readonly presets?: readonly string[] | undefined;
    /** Authenticated peers allowed to call this node; omitted allows any authenticated peer. */
    readonly allowedPeers?: readonly string[] | undefined;
    readonly authorize?: AdapterAuthorizer | undefined;
    /** Enabled operations; omitted exposes every operation its configured services support. */
    readonly operations?: readonly NodeAdapterOperation[] | undefined;
    readonly capacity?: AdapterCapacityConfig | undefined;
    readonly limits?: AdapterRequestLimits | undefined;
    /** Namespace for deterministic session ids derived from a create request id. */
    readonly sessionIdNamespace?: string | undefined;
    readonly logger?: AdapterLogger | undefined;
}
/**
 * Shared node adapter for one local DSH host. Every operation authorizes the
 * authenticated caller before resolving resources, and create/prompt/stop
 * persist request-id records around their side effects.
 */
export declare class NodeAdapter {
    readonly nodeId: string;
    readonly label: string;
    private readonly options;
    private store;
    private readonly promptsInFlight;
    constructor(options: NodeAdapterOptions);
    private maxCommandRecords;
    private maxEventRead;
    private promptTimeoutMs;
    private saveCommand;
    /** Stage one command record; roll the in-memory change back when its durable write fails. */
    private commitCommand;
    private allowedRoots;
    private workspaceCandidates;
    private configuredWorkspaces;
    private availablePresets;
    private serviceOperations;
    /** Operations this node actually supports under its current configuration. */
    supportedOperations(): readonly NodeAdapterOperation[];
    private capacityStatus;
    private limitsView;
    private assertCaller;
    /** Authorize the authenticated caller for one operation and its scope before resolving anything. */
    private authorizeCall;
    private cwdAllowed;
    private assertCwdAllowed;
    private hasWorkspaceScope;
    private assertColdCwdAllowed;
    private isArchived;
    private sessionIdFor;
    private sessionExists;
    /** Advertise supported operations, configured workspaces/presets, capacity and limits. */
    status(caller: AdapterCaller): Promise<AdapterStatus>;
    /** Resolve one session title without walking every cold session in the workspace. */
    sessionTitle(caller: AdapterCaller, sessionId: string): Promise<AdapterTitleResult>;
    /** List root sessions in the caller scope, including cold persisted sessions. */
    listSessions(caller: AdapterCaller): Promise<readonly AdapterSessionRow[]>;
    private validateCreateScope;
    /** Create a session idempotently by requestId; the deterministic id is recorded before the call. */
    create(caller: AdapterCaller, request: AdapterCreateRequest): Promise<AdapterCreateResult>;
    /** Share one in-flight admission per request id so retries do not repeat work. */
    prompt(caller: AdapterCaller, request: AdapterPromptRequest): Promise<AdapterPromptResult>;
    /** Admit one prompt/follow-up, requiring a true durable flush after delivery. */
    private runPrompt;
    /** Stop the observed turn once per requestId; the controller keeps the queued inbox. */
    stopRun(caller: AdapterCaller, request: AdapterStopRequest): Promise<AdapterStopResult>;
    /** Authorized, bounded read of one session's events for history views. */
    readEvents(caller: AdapterCaller, request: AdapterEventsRequest): Promise<AdapterEventsResult>;
    /** Versioned RPC entry point for node operations. */
    handle(caller: AdapterCaller, method: string, params?: unknown): Promise<unknown>;
}
