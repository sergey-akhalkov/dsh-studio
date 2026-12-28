export type NodeEventKind = 'progress' | 'attention' | 'terminal';
export interface NodeEventInput {
    readonly id: string;
    readonly taskId: string;
    readonly kind: NodeEventKind;
    readonly payload?: unknown;
    readonly createdAt?: number;
    readonly coalesceKey?: string;
}
export interface NodeEventRecord {
    readonly id: string;
    readonly seq: number;
    readonly taskId: string;
    readonly kind: NodeEventKind;
    readonly payload?: unknown;
    readonly createdAt: number;
    readonly coalesceKey?: string;
}
export type NodeEventEnqueueResult = {
    readonly accepted: true;
    readonly event: NodeEventRecord;
    readonly coalesced: boolean;
} | {
    readonly accepted: false;
    readonly code: 'queue-full' | 'attention-pending' | 'task-ended' | 'task-not-active' | 'duplicate-event' | 'event-too-large' | 'invalid-event';
    readonly message: string;
};
export interface NodeEventQueueOptions {
    readonly statePath: string;
    readonly maxEntries: number;
    readonly maxBytes: number;
    /**
     * Bytes reserved for each future attention/terminal record and the maximum
     * serialized size of any event record. Default 4096.
     */
    readonly reserveBytesPerEvent?: number;
    /** Maximum remembered acknowledged event ids. Default 2048. */
    readonly maxSettledIds?: number;
}
export interface NodeEventQueueStats {
    readonly entries: number;
    readonly bytes: number;
    readonly reservedEntries: number;
    readonly reservedBytes: number;
    readonly hardMaxEntries: number;
    readonly hardMaxBytes: number;
    readonly activeTasks: number;
    readonly backpressured: boolean;
}
export declare class NodeEventQueue {
    private readonly options;
    private state;
    private readonly maxEntries;
    private readonly maxBytes;
    private readonly reserveBytesPerEvent;
    private readonly maxSettledIds;
    constructor(options: NodeEventQueueOptions);
    /** Admit a task only if its two-record headroom fits the hard cap. */
    admitTask(taskId: string): boolean;
    enqueue(input: NodeEventInput): NodeEventEnqueueResult;
    /** Remove an event only after the leader acknowledges it. */
    acknowledge(eventId: string): boolean;
    pending(): readonly NodeEventRecord[];
    pendingForTask(taskId: string): readonly NodeEventRecord[];
    activeTasks(): readonly string[];
    hasUnacknowledgedAttention(taskId: string): boolean;
    stats(): NodeEventQueueStats;
    private reservation;
    private fits;
    private persist;
}
