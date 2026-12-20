import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { type CoordinatorOptions, RuntimeCoordinator } from './coordinator.js'
import type { EventInput, EventIntake, EventSubmitResult, QueuedEvent } from './event-intake.js'
import type { RuntimeJob, SchedulerSubmitResult } from './scheduler.js'

export interface HostRuntimeBridgeOptions {
  readonly ownerId: string
  readonly hmacKey: Buffer
  /** Root under which each workspace gets a rebuildable runtime area. */
  readonly runtimeRoot: (workspace: string) => string
  readonly coordinator?: Omit<
    CoordinatorOptions,
    'areaDir' | 'workspaceId' | 'ownerId' | 'hmacKey' | 'onEvent'
  >
  readonly onEvent?: CoordinatorOptions['onEvent']
}

/** Refuse to settle events when no reducer was wired; an observational bridge must not claim rules applied. */
const missingEventReducer: NonNullable<HostRuntimeBridgeOptions['onEvent']> = () => {
  throw new Error('host runtime bridge has no event reducer')
}

/**
 * Host-side lazy map from DSH workspace paths to background RuntimeCoordinators.
 * Handler-facing methods are synchronous: they only touch in-memory intake/projections.
 */
export class HostRuntimeBridge {
  private readonly coordinators = new Map<string, RuntimeCoordinator>()
  private readonly options: HostRuntimeBridgeOptions

  constructor(options: HostRuntimeBridgeOptions) {
    if (!Buffer.isBuffer(options.hmacKey) || options.hmacKey.length < 32) {
      throw new TypeError('host runtime HMAC key must be at least 32 bytes')
    }
    this.options = options
  }

  forWorkspace(workspace: string): RuntimeCoordinator {
    const existing = this.coordinators.get(workspace)
    if (existing !== undefined) return existing
    const key = createHash('sha256').update(workspace).digest('hex').slice(0, 16)
    const coordinator = new RuntimeCoordinator({
      ...this.options.coordinator,
      areaDir: join(this.options.runtimeRoot(workspace), key),
      workspaceId: workspace,
      ownerId: this.options.ownerId,
      hmacKey: this.options.hmacKey,
      onEvent: this.options.onEvent ?? missingEventReducer,
    })
    this.coordinators.set(workspace, coordinator)
    // Startup opens/replays the journal off the caller path.
    void coordinator.start().catch(() => undefined)
    return coordinator
  }

  submit(workspace: string, input: Omit<EventInput, 'workspaceId'>): EventSubmitResult {
    return this.forWorkspace(workspace).submit({ ...input, workspaceId: workspace })
  }

  enqueue<T>(workspace: string, job: RuntimeJob<T>): SchedulerSubmitResult<T> {
    return this.forWorkspace(workspace).enqueue(job)
  }

  projection(workspace: string) {
    return this.coordinators.get(workspace)?.projections.snapshot(workspace)
  }

  pendingForPersistence(workspace: string): readonly QueuedEvent[] {
    return this.coordinators.get(workspace)?.intake.pendingForPersistence() ?? []
  }

  metrics(workspace?: string) {
    if (workspace !== undefined) {
      const coordinator = this.coordinators.get(workspace)
      if (coordinator === undefined) return undefined
      return coordinator.metrics().projection
    }
    return [...this.coordinators.entries()].map(([id, coordinator]) => ({
      workspaceId: id,
      metrics: coordinator.metrics(),
    }))
  }

  intake(workspace: string): EventIntake {
    return this.forWorkspace(workspace).intake
  }

  async dispose(): Promise<void> {
    const all = [...this.coordinators.values()]
    this.coordinators.clear()
    await Promise.allSettled(all.map((coordinator) => coordinator.dispose()))
  }
}
