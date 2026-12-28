export type TaskStatus = 'blocked' | 'accepted' | 'assigned' | 'running' | 'waiting-human' | 'done' | 'stopped' | 'unknown';
export interface LeadBinding {
    readonly nodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
    readonly boundAt: number;
}
export interface TaskAssignment {
    readonly workerId: string;
    readonly attemptId: string;
    readonly assignedAt: number;
}
/** Pinned repository checkout requested for an assignment. */
export interface TaskRepo {
    readonly commit: string;
    readonly branch?: string;
}
/** Replicated dispatch parameters needed to start an assigned attempt after failover. */
export interface TaskDispatch {
    readonly workspaceId?: string;
    readonly workspacePath?: string;
    readonly repo?: TaskRepo;
    readonly agentPreset?: string;
    readonly resources?: readonly string[];
    readonly timeBudgetMs?: number;
    readonly costBudget?: number;
}
/** Replicated reservation held by an active assignment until its outcome settles. */
export interface TaskReservation {
    readonly taskId: string;
    readonly workerId: string;
    readonly attemptId: string;
    readonly resources: readonly string[];
    readonly reservedAt: number;
}
export interface TaskAttempt {
    readonly attemptId: string;
    readonly workerId: string;
    readonly term: number;
    readonly epoch: number;
    readonly startedAt: number;
}
export interface TaskResult {
    readonly attemptId: string;
    readonly term: number;
    readonly epoch: number;
    readonly outcome: 'done' | 'stopped';
    readonly reference?: unknown;
}
export interface TaskAttention {
    readonly id: string;
    readonly openedAt: number;
}
export interface TaskRecord {
    readonly id: string;
    readonly title: string;
    readonly description?: string;
    readonly status: TaskStatus;
    readonly dependencies: readonly string[];
    readonly assignment?: TaskAssignment;
    readonly dispatch?: TaskDispatch;
    readonly reservation?: TaskReservation;
    readonly attempts: readonly TaskAttempt[];
    readonly attention?: TaskAttention;
    readonly result?: TaskResult;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface BoardCommandResult {
    readonly ok: boolean;
    readonly code: string;
    readonly message?: string;
    readonly revision: number;
}
export interface BoardState {
    readonly schema: 1;
    readonly revision: number;
    readonly leadBinding?: LeadBinding;
    readonly tasks: Readonly<Record<string, TaskRecord>>;
    readonly commandResults: Readonly<Record<string, BoardCommandResult>>;
}
type CommandBase = {
    readonly id: string;
    readonly at?: number;
};
export type BoardCommand = (CommandBase & {
    readonly kind: 'lead.bind';
    readonly nodeId: string;
    readonly sessionId: string;
    readonly term: number;
    readonly epoch: number;
}) | (CommandBase & {
    readonly kind: 'task.create';
    readonly taskId: string;
    readonly title: string;
    readonly description?: string;
}) | (CommandBase & {
    readonly kind: 'task.edge.add';
    readonly prerequisite: string;
    readonly dependent: string;
}) | (CommandBase & {
    readonly kind: 'task.edge.remove';
    readonly prerequisite: string;
    readonly dependent: string;
}) | (CommandBase & {
    readonly kind: 'task.assign';
    readonly taskId: string;
    readonly workerId: string;
    readonly attemptId: string;
    readonly dispatch?: TaskDispatch;
}) | (CommandBase & {
    readonly kind: 'task.start';
    readonly taskId: string;
    readonly workerId: string;
    readonly attemptId: string;
    readonly term: number;
    readonly epoch: number;
}) | (CommandBase & {
    readonly kind: 'task.attention';
    readonly taskId: string;
    readonly attentionId: string;
}) | (CommandBase & {
    readonly kind: 'task.resume';
    readonly taskId: string;
    readonly attentionId?: string;
}) | (CommandBase & {
    readonly kind: 'task.complete';
    readonly taskId: string;
    readonly attemptId: string;
    readonly term: number;
    readonly epoch: number;
    readonly resultRef: unknown;
}) | (CommandBase & {
    readonly kind: 'task.stop';
    readonly taskId: string;
    readonly attemptId?: string;
}) | (CommandBase & {
    readonly kind: 'task.unknown';
    readonly taskId: string;
    readonly attemptId?: string;
}) | (CommandBase & {
    readonly kind: 'task.reconcile';
    readonly taskId: string;
    readonly attemptId: string;
    readonly term: number;
    readonly epoch: number;
    readonly outcome: 'done' | 'stopped' | 'running';
    readonly resultRef?: unknown;
});
export interface BoardApplyResult {
    readonly state: BoardState;
    readonly result: BoardCommandResult;
}
export declare function emptyBoardState(): BoardState;
export declare function applyBoardCommand(state: BoardState, command: BoardCommand): BoardApplyResult;
export declare function unsatisfiedTaskDependencies(state: BoardState, taskId: string): readonly string[];
export {};
