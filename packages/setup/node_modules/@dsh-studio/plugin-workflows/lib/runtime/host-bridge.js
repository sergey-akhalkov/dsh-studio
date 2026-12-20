import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { RuntimeCoordinator } from './coordinator.js';
/** Refuse to settle events when no reducer was wired; an observational bridge must not claim rules applied. */
const missingEventReducer = () => {
    throw new Error('host runtime bridge has no event reducer');
};
/**
 * Host-side lazy map from DSH workspace paths to background RuntimeCoordinators.
 * Handler-facing methods are synchronous: they only touch in-memory intake/projections.
 */
export class HostRuntimeBridge {
    coordinators = new Map();
    options;
    constructor(options) {
        if (!Buffer.isBuffer(options.hmacKey) || options.hmacKey.length < 32) {
            throw new TypeError('host runtime HMAC key must be at least 32 bytes');
        }
        this.options = options;
    }
    forWorkspace(workspace) {
        const existing = this.coordinators.get(workspace);
        if (existing !== undefined)
            return existing;
        const key = createHash('sha256').update(workspace).digest('hex').slice(0, 16);
        const coordinator = new RuntimeCoordinator({
            ...this.options.coordinator,
            areaDir: join(this.options.runtimeRoot(workspace), key),
            workspaceId: workspace,
            ownerId: this.options.ownerId,
            hmacKey: this.options.hmacKey,
            onEvent: this.options.onEvent ?? missingEventReducer,
        });
        this.coordinators.set(workspace, coordinator);
        // Startup opens/replays the journal off the caller path.
        void coordinator.start().catch(() => undefined);
        return coordinator;
    }
    submit(workspace, input) {
        return this.forWorkspace(workspace).submit({ ...input, workspaceId: workspace });
    }
    enqueue(workspace, job) {
        return this.forWorkspace(workspace).enqueue(job);
    }
    projection(workspace) {
        return this.coordinators.get(workspace)?.projections.snapshot(workspace);
    }
    pendingForPersistence(workspace) {
        return this.coordinators.get(workspace)?.intake.pendingForPersistence() ?? [];
    }
    metrics(workspace) {
        if (workspace !== undefined) {
            const coordinator = this.coordinators.get(workspace);
            if (coordinator === undefined)
                return undefined;
            return coordinator.metrics().projection;
        }
        return [...this.coordinators.entries()].map(([id, coordinator]) => ({
            workspaceId: id,
            metrics: coordinator.metrics(),
        }));
    }
    intake(workspace) {
        return this.forWorkspace(workspace).intake;
    }
    async dispose() {
        const all = [...this.coordinators.values()];
        this.coordinators.clear();
        await Promise.allSettled(all.map((coordinator) => coordinator.dispose()));
    }
}
