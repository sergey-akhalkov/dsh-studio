import type { HostAuth } from './host-auth.js';
/** A still-applicable obligation frozen by an actually expired close preparation. */
export interface TimeoutObligation {
    readonly workspace: string;
    readonly session: string;
    readonly turn: number;
    readonly definition: {
        readonly id: string;
        readonly name: string;
        readonly version: number;
    };
    readonly steps: readonly string[];
    readonly dedupeKey: string;
    readonly context: Readonly<Record<string, unknown>>;
    readonly capturedAt: number;
}
/** Persist one finalized timeout outcome in a host-authenticated file independent of run files. */
export declare function persistTimeoutOutcome(workspace: string, obligation: TimeoutObligation, auth: HostAuth): Promise<boolean>;
/** Load and verify all durable timeout outcomes for one workspace. */
export declare function listTimeoutOutcomes(workspace: string, auth: HostAuth): Promise<TimeoutObligation[]>;
/** Remove a durable queued outcome after its authenticated historical write is confirmed. */
export declare function removeTimeoutOutcome(workspace: string, obligation: TimeoutObligation): Promise<void>;
