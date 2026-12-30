import { type ApprovalOutcomeLike, type ApprovalRequestLike, type AskUserQuestionAnswerLike, type AskUserQuestionRequestLike, type BridgeLogger, type FileUploadsLike, type SessionControllerLike, type SessionEventLike, type SessionLike, type SessionsLike, type SessionTitleLike, type SpeechToTextLike } from '../surfaces.js';
import { ConnectorInteractions, type HubRpc } from './connector-interactions.js';
import type { EventRecoveryStatus, EventRecoveryStore } from './event-recovery.js';
import type { ConnectorCreateRequest, ConnectorCreateResult, ConnectorMedia, ConnectorPromptResult, ConnectorStatus, ConnectorStopResult, MeshSessionRow } from './protocol.js';
interface ColdSnapshot {
    readonly session: {
        readonly id?: string;
        readonly origin?: 'subagent' | 'side' | 'rewind';
        readonly isSeeded?: boolean;
        readonly parentSession?: string;
    };
    readonly events: readonly SessionEventLike[];
}
/** Cold-session reader supplied by the installed DSH session-query service. */
export interface ConnectorSessionQuery {
    readSession(sessionId: string): Promise<ColdSnapshot>;
    readTitle?(sessionId: string): Promise<{
        readonly title: string;
    } | undefined>;
}
/** Workspace/archive surface used by a Connector. */
export interface ConnectorWorkspaceRegistry {
    readonly archivedSessionIds: readonly string[];
    list?(): readonly {
        readonly id: string;
        readonly title: string;
        readonly path?: string;
    }[];
}
/** Agent-preset registry surface used by a Connector. */
export interface ConnectorPresetRegistry {
    list(): Promise<readonly {
        readonly id: string;
        readonly broken?: string;
    }[]>;
}
/** Download surface used on the session's machine for incoming Telegram media. */
export interface TelegramMediaSource {
    getFile(fileId: string, signal?: AbortSignal): Promise<{
        readonly file_path?: string;
        readonly file_size?: number;
    }>;
    downloadFile(filePath: string, options?: {
        readonly signal?: AbortSignal;
        readonly maxBytes?: number;
    }): Promise<Uint8Array>;
}
/** Prompt payload accepted from the Hub: text, media, or both. */
export interface ConnectorPromptRequest {
    readonly requestId: string;
    readonly sessionId: string;
    readonly text?: string;
    readonly media?: ConnectorMedia;
}
export declare const CONNECTOR_EVENT_OVERFLOW_POLICY: "drop-oldest";
/** Connector options supplied by the mesh plugin entry. */
export interface ConnectorOptions {
    readonly nodeId: string;
    readonly label?: string;
    readonly statePath: string;
    readonly hub: HubRpc;
    readonly controller?: SessionControllerLike | undefined;
    readonly sessions?: SessionsLike | undefined;
    readonly sessionTitle?: SessionTitleLike | undefined;
    readonly sessionQuery?: ConnectorSessionQuery | undefined;
    readonly workspaceRegistry?: ConnectorWorkspaceRegistry | undefined;
    readonly agentPresets?: ConnectorPresetRegistry | undefined;
    readonly media?: TelegramMediaSource | undefined;
    readonly fileUploads?: FileUploadsLike | undefined;
    readonly speechToText?: SpeechToTextLike | undefined;
    readonly services?: (() => {
        readonly fileUploads?: FileUploadsLike | undefined;
        readonly speechToText?: SpeechToTextLike | undefined;
    }) | undefined;
    readonly questionTtlMs?: number;
    readonly approvalWaitMs?: number;
    readonly now?: () => number;
    readonly logger?: BridgeLogger;
    readonly interactions?: ConnectorInteractions;
    readonly recovery?: EventRecoveryStore;
}
/** Every machine runs this service; it never calls Telegram and never decides a relayed prompt itself. */
export declare class Connector {
    private readonly options;
    readonly nodeId: string;
    readonly label: string;
    readonly interactions: ConnectorInteractions;
    private readonly adapter;
    private readonly eventsPath;
    private readonly store;
    private readonly silentTurnNotices;
    private readonly activeTurns;
    private readonly typingSentAt;
    private readonly typingInFlight;
    private lastWriteError;
    private writeFailures;
    private eventQueueOverflowed;
    private ticking;
    private stopped;
    constructor(options: ConnectorOptions);
    private caller;
    private save;
    recoveryStatus(): {
        readonly eventCount: number;
        readonly eventMaximum: number;
        readonly eventOverflowPolicy: typeof CONNECTOR_EVENT_OVERFLOW_POLICY;
        readonly eventQueueOverflowed: boolean;
        readonly writeFailures: number;
        readonly lastWriteError?: string;
        readonly recovery?: EventRecoveryStatus;
    };
    /** Current local capabilities advertised to the Hub picker. */
    status(): ConnectorStatus;
    /** Async capabilities include the preset roster when the Host exposes it. */
    statusAsync(from?: string): Promise<ConnectorStatus>;
    private titleOf;
    /** Resolve one session title without walking every cold session in the workspace. */
    sessionTitle(sessionId: string, from?: string): Promise<{
        readonly title?: string;
    }>;
    /** List local root sessions, including cold persisted sessions through the real DSH query API. */
    listSessions(from?: string): Promise<readonly MeshSessionRow[]>;
    /** Create a session idempotently by requestId; the deterministic id is recorded before the call. */
    create(request: ConnectorCreateRequest, from?: string): Promise<ConnectorCreateResult>;
    /** Build the Host prompt content, downloading and staging Telegram media when present. */
    private promptContent;
    /** Admit one prompt with optional Telegram media through the shared node adapter. */
    prompt(request: ConnectorPromptRequest, from?: string): Promise<ConnectorPromptResult>;
    /** Send one local file to the owner's Telegram topic through the active Hub. */
    shareFile(request: {
        readonly sessionId: string;
        readonly path: string;
        readonly caption?: string;
        readonly signal?: AbortSignal;
    }): Promise<{
        readonly messageId: number;
        readonly name: string;
        readonly bytes: number;
    }>;
    /** Stop the current turn once per requestId; the DSH controller keeps the queued inbox. */
    stopRun(request: {
        readonly requestId: string;
        readonly sessionId: string;
    }, from?: string): Promise<ConnectorStopResult>;
    private enqueue;
    /** Capture root-session assistant output, errors, empty-turn completions and creation notices. */
    observeEvent(session: SessionLike, event: SessionEventLike): void;
    /** Announce a newly created root session once; restored sessions are not re-announced. */
    sessionStarted(session: SessionLike): void;
    /** Mark a topic archived for its mapping without touching local data. */
    sessionArchived(sessionId: string): void;
    /** Flush events and interaction updates to the active Hub. */
    tick(): Promise<void>;
    private pushTyping;
    onQuestion(request: AskUserQuestionRequestLike, next: () => Promise<AskUserQuestionAnswerLike>): Promise<AskUserQuestionAnswerLike>;
    onApproval(request: ApprovalRequestLike, next: () => Promise<ApprovalOutcomeLike>): Promise<ApprovalOutcomeLike>;
    /** RPC entry point for local connector operations. */
    handle(method: string, params: unknown, from?: string): Promise<unknown>;
    stop(): void;
}
export {};
