import { type SessionDriver, type SessionEvent, type SessionPromptResult } from './sessions.js';
/** Native DSH session bridge; it does not introduce a second model runtime. */
export declare class HostSessionDriver implements SessionDriver {
    #private;
    constructor(get: (name: string) => unknown, assertCurrent?: () => void);
    exists(sessionId: string): Promise<boolean>;
    ensure(input: {
        readonly workspaceId: string;
        readonly sessionId: string;
        readonly agentPreset: string;
    }): Promise<{
        readonly sessionId: string;
    }>;
    events(sessionId: string, _afterSeq?: number): Promise<readonly SessionEvent[]>;
    prompt(sessionId: string, requestId: string, text: string): Promise<SessionPromptResult>;
}
