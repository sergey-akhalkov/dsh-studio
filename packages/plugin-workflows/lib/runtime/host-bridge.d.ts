import { type CoordinatorOptions, RuntimeCoordinator } from './coordinator.js';
import type { EventInput, EventIntake, EventSubmitResult, QueuedEvent } from './event-intake.js';
import type { RuntimeJob, SchedulerSubmitResult } from './scheduler.js';
export interface HostRuntimeBridgeOptions {
    readonly ownerId: string;
    readonly hmacKey: Buffer;
    /** Root under which each workspace gets a rebuildable runtime area. */
    readonly runtimeRoot: (workspace: string) => string;
    readonly coordinator?: Omit<CoordinatorOptions, 'areaDir' | 'workspaceId' | 'ownerId' | 'hmacKey' | 'onEvent'>;
    readonly onEvent?: CoordinatorOptions['onEvent'];
}
/**
 * Host-side lazy map from DSH workspace paths to background RuntimeCoordinators.
 * Handler-facing methods are synchronous: they only touch in-memory intake/projections.
 */
export declare class HostRuntimeBridge {
    private readonly coordinators;
    private readonly options;
    constructor(options: HostRuntimeBridgeOptions);
    forWorkspace(workspace: string): RuntimeCoordinator;
    submit(workspace: string, input: Omit<EventInput, 'workspaceId'>): EventSubmitResult;
    enqueue<T>(workspace: string, job: RuntimeJob<T>): SchedulerSubmitResult<T>;
    projection(workspace: string): import("./projections.js").WorkspaceProjectionSnapshot | undefined;
    pendingForPersistence(workspace: string): readonly QueuedEvent[];
    metrics(workspace?: string): import("./projections.js").ProjectionSnapshot | {
        workspaceId: string;
        metrics: import("./coordinator.js").CoordinatorMetrics;
    }[] | undefined;
    intake(workspace: string): EventIntake;
    dispose(): Promise<void>;
}
