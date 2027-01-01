export interface SessionEvent {
    readonly seq: number;
    readonly type: string;
    readonly data?: unknown;
}
export interface SessionPromptResult {
    readonly outcome: 'accepted' | 'refused' | 'unknown';
    readonly cursor?: number;
    readonly code?: string;
}
export interface SessionDriver {
    ensure(input: {
        readonly workspaceId: string;
        readonly sessionId: string;
        readonly agentPreset: string;
        readonly nodeId?: string;
    }): Promise<{
        readonly sessionId: string;
    }>;
    exists(sessionId: string, nodeId?: string): Promise<boolean>;
    prompt(sessionId: string, requestId: string, text: string, nodeId?: string): Promise<SessionPromptResult>;
    /** Throws when history availability cannot be established; [] proves there are no events. */
    events(sessionId: string, afterSeq: number, nodeId?: string): Promise<readonly SessionEvent[]>;
}
export declare class SessionHistoryUnavailableError extends Error {
    constructor(message?: string);
}
export declare function promptCompletion(events: readonly SessionEvent[], requestId: string, afterSeq: number): {
    readonly found: boolean;
    readonly completed: boolean;
    readonly turn?: number;
};
