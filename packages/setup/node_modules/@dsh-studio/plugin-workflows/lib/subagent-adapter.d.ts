import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import type { AssignmentAttempt } from './execution/contracts.js';
import type { AssignmentMetadata, AssignmentSubmission, AssignmentSubmissionAck } from './execution/dispatch.js';
import type { RuntimeOccupant, RuntimeOccupantRole } from './execution/scheduler.js';
import { type ReviewSubagentRunner } from './review.js';
/**
 * A local provider is continuable under either DSH declaration: the legacy
 * `prepareContinuable()` method or DSH 0.3's `continuable = true` flag.
 */
export declare function isContinuableProvider(provider: unknown): boolean;
type EventHub = {
    on(event: string, listener: (...args: any[]) => void): (() => boolean) | void;
};
/**
 * Resolve the root event hub for an Agent across Cordis versions. Cordis 4.1
 * exposes the root context as `ctx.root`; 4.2+ moved it to
 * `Symbol.for("cordis.root")` and rejects the legacy property read.
 */
export declare function eventRootOf(agent: Agent): EventHub | undefined;
export declare function hostSubagentRunner(runtime: SubagentRuntime, agent: Agent): ReviewSubagentRunner;
/** A managed assignment submission failure with a stable classifier code. */
export declare class SubagentAssignmentError extends Error {
    readonly name = "SubagentAssignmentError";
    readonly code: string;
    readonly retryable: boolean;
    constructor(code: string, message: string, retryable?: boolean);
}
export interface CapturedAssignmentStart extends AssignmentMetadata {
    readonly kind: AssignmentAttempt['kind'];
    readonly status: 'submitting' | 'accepted' | 'failed';
    readonly label?: string;
    readonly parentAgentId: string;
    readonly messageId?: string;
    readonly deliveryId?: string;
    readonly acceptedAt?: number;
    readonly error?: string;
}
/** The exact assignment metadata captured before the runtime was called. */
export declare function capturedAssignmentStart(runtime: SubagentRuntime, assignmentId: string): CapturedAssignmentStart | undefined;
export interface SubmitAssignmentRequest {
    readonly runtime: SubagentRuntime;
    readonly parent: Agent;
    readonly root?: Agent;
    readonly submission: AssignmentSubmission;
    readonly signal?: AbortSignal;
    readonly provider?: string;
    readonly label?: string;
    readonly delivery?: 'parent' | 'caller';
    readonly agentOptions?: Readonly<Record<string, unknown>>;
    /** The caller's verified residency observation; a mismatch is refused, not recharged. */
    readonly resident?: boolean;
    readonly now?: () => number;
}
/**
 * Submit one persisted assignment through the DSH subagent runtime. Activation,
 * resident continuation and cold resume keep distinct attempt kinds; the exact
 * tag and assignment metadata are captured before the runtime is called.
 */
export declare function submitAssignment(request: SubmitAssignmentRequest): Promise<AssignmentSubmissionAck>;
/** Whether the runtime's residency tables are readable; an unreadable runtime must withhold admission. */
export declare function subagentRuntimeObservable(runtime: SubagentRuntime): boolean;
export declare function capturedAssignmentIdForChild(runtime: SubagentRuntime, childId: string): string | undefined;
/**
 * Observe actual child occupancy from the DSH runtime's residency table. The
 * adapter reads the private manager shape defensively; an unavailable runtime
 * manager returns no occupants, so callers must check `subagentRuntimeObservable`
 * and withhold new activations rather than treating an unreadable runtime as empty.
 */
export declare function observeSubagentRuntime(runtime: SubagentRuntime, treeId?: string, roleOf?: (member: {
    readonly childId?: string;
    readonly runId?: string;
    readonly assignmentId?: string;
}) => RuntimeOccupantRole): RuntimeOccupant[];
/** Whether a continuable child is resident and available for a new assignment. */
export declare function residentSubagent(runtime: SubagentRuntime, treeId: string, childId: string): boolean;
export {};
