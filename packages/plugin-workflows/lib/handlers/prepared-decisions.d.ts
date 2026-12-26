/**
 * Pure prepared-decision cache. This module imports nothing so it stays inside
 * the host-handler import boundary.
 */
export interface DecisionRevision {
    readonly generation: number;
    readonly revision: string;
}
export type PreparedDecisionStatus = 'ready' | 'preparing' | 'stale' | 'behind';
export interface PreparedDecisionLookup<V> {
    readonly status: PreparedDecisionStatus;
    readonly value?: V;
}
/**
 * Background evaluations publish against the exact inputs they read. A lookup
 * at newer inputs never sees an older value: a moved revision is stale, an
 * older lifecycle generation is behind, and an in-flight or absent evaluation
 * is preparing/behind so handlers fail closed and retry.
 */
export declare class PreparedDecisionCache<V> {
    private readonly entries;
    private readonly preparing;
    private nextToken;
    lookup(key: string, current: DecisionRevision): PreparedDecisionLookup<V>;
    /** Start one preparation per key; a different revision cannot start while one runs. */
    begin(key: string, revision: DecisionRevision): boolean;
    /** Start one preparation per key and return the ownership token for its cleanup. */
    claim(key: string, revision: DecisionRevision): number | undefined;
    /** Replace any in-flight preparation for a genuinely invalidated revision. */
    supersede(key: string, revision: DecisionRevision): number;
    /** Rebind one live attempt to a freshly rechecked revision without changing ownership. */
    rebase(key: string, token: number, revision: DecisionRevision): boolean;
    owns(key: string, token: number): boolean;
    /** Publish only if the evaluation is for the current lifecycle of this key. */
    publish(key: string, revision: DecisionRevision, value: V, token?: number): boolean;
    finish(key: string, token?: number): void;
    delete(key: string): void;
    clear(): void;
}
