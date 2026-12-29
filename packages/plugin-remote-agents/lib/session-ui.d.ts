/**
 * Addressed owning-Host Forge/worktree status for bridged remote sessions.
 * The Host resolves its own DSH services and session resource; the Client
 * never sends a composite remote id to local Filesystem-backed services.
 */
export type RemoteSessionUiKind = 'forge' | 'worktree';
export interface RemoteSessionUiSnapshot {
    readonly available: boolean;
    readonly state: unknown | null;
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface SessionUiStreamService {
    follow?(session: unknown, signal: AbortSignal): AsyncIterable<unknown>;
    revisit?(session: unknown, signal?: AbortSignal): Promise<unknown>;
}
export interface SessionUiHostSurfaces {
    readonly sessions?: {
        get(sessionId: string): unknown;
    };
    readonly agents?: {
        get(sessionId: string): {
            readonly session?: unknown;
        } | undefined;
    };
    readonly sessionController?: {
        resolveAgent?(sessionId: string): Promise<unknown>;
    };
    readonly forgePanel?: SessionUiStreamService;
    readonly worktreeUi?: SessionUiStreamService;
}
export declare class RemoteSessionUiReader {
    private readonly surfaces;
    private readonly watches;
    private disposed;
    constructor(surfaces: SessionUiHostSurfaces);
    read(kind: RemoteSessionUiKind, sessionId: string): Promise<RemoteSessionUiSnapshot>;
    revisit(kind: RemoteSessionUiKind, sessionId: string): Promise<RemoteSessionUiSnapshot>;
    dispose(): void;
    private resolveSession;
    private startWatch;
    private touch;
}
