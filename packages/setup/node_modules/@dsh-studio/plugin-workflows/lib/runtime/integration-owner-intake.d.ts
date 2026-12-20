import type { OwnerIntakeGateDecision } from './owner-intake.js';
import { type StoredOwnerIntakeRecord } from './owner-intake.js';
import { OwnerIntakeFileStorage } from './owner-intake-storage.js';
/** Storage wrapper that remembers whether the queue is owned by another live host. */
export declare class OwnershipTrackingOwnerIntakeFileStorage extends OwnerIntakeFileStorage {
    ownershipBusy: boolean;
    load(): Promise<readonly StoredOwnerIntakeRecord[]>;
}
export type ReadOnlyOwnerIntakeState = {
    readonly kind: 'missing';
} | {
    readonly kind: 'invalid';
} | {
    readonly kind: 'ok';
    readonly records: readonly StoredOwnerIntakeRecord[];
};
/**
 * Read and authenticate the durable owner-intake queue without taking queue
 * ownership. A concurrent live owner keeps its lock; this only observes what
 * that owner persisted so another host can fail closed on the same obligations.
 */
export declare function readOwnerIntakeStateReadOnly(workspace: string, key: Buffer): Promise<ReadOnlyOwnerIntakeState>;
/** Gate decision for one session scope from a verified read-only queue snapshot. */
export declare function ownerIntakeReadOnlyDecision(state: ReadOnlyOwnerIntakeState, scopeId: string): OwnerIntakeGateDecision;
