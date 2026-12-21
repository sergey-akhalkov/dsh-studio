export interface LaneGuardTargetIdentity {
    readonly laneKey: string;
    readonly fingerprint: string;
    readonly mode: string;
    readonly change: string;
    readonly planTag?: string;
    readonly root?: string;
    readonly store?: string;
}
/** Case-folded, slash-normalized canonical form of a lane root path. */
export declare function canonicalLaneRoot(value: string): string;
/** Exact retry identity of one tagged worker-start guard decision. */
export declare function workerLaneGuardIdentityKey(effectiveCwd: string, cwd: string, target: LaneGuardTargetIdentity): string;
/** Stable operation key under which a pre-execute decision is prepared. */
export declare function preExecuteOperationKeyOf(workspaceKey: string, sessionId: string, execName: string, exec: {
    readonly callId?: unknown;
    readonly arguments?: unknown;
}, command: string | undefined, shellWorkdir: string | undefined): string;
/** Fingerprint of one protected tool call's exact operation inputs. */
export declare function protectedExecFingerprintOf(workspaceKey: string, exec: {
    readonly name: string;
    readonly arguments?: unknown;
    readonly callId?: unknown;
}, command: string | undefined): string;
