import type { WorkspaceChangeRow } from './change-list.js';
/**
 * Shared reads per canonical workspace.
 *
 * Two sessions that confirm the same workspace share one successful CLI read;
 * a read already in flight for the current data version is joined instead of
 * started again. Every successful value carries the version it describes, and a
 * write advances that version so an older completion can never populate the
 * store. Retention is bounded per workspace and across workspaces, because the
 * store lives for the Host process lifetime.
 */
/** The CLI-reported active and archived rows of one workspace. */
export interface WorkspaceChangeRows {
    readonly changes: readonly WorkspaceChangeRow[];
    readonly archived: readonly WorkspaceChangeRow[];
}
/** One successful read and the workspace version it describes. */
export interface VersionedRead<T> {
    readonly version: number;
    readonly value: T;
}
/**
 * Run a derived read at one stable workspace version. A version advance while
 * the read runs makes the value unpaintable, so rerun against the new version
 * instead of labelling stale data with a newer version.
 */
export declare function readStable<T>(reads: WorkspaceReads, workspace: string, run: (fresh: boolean) => Promise<T>, fresh: boolean, maxAttempts?: number): Promise<VersionedRead<T>>;
/** Most workspaces whose reads stay retained; the least recently used is dropped. */
export declare const WORKSPACE_READ_MAX = 32;
/** Most named reads retained per workspace; every name keeps one current value. */
export declare const WORKSPACE_READ_ENTRIES_MAX = 16;
/** Shares named workspace reads by canonical workspace and data version. */
export declare class WorkspaceReads {
    private readonly states;
    /** The current version of one workspace; zero until the first write. */
    versionOf(workspace: string): number;
    /** The retained version of one named read; absent when nothing is retained. */
    retainedVersion(workspace: string, name: string): number | undefined;
    /** Whether a retained read was carried across an invalidation instead of re-read. */
    isKept(workspace: string, name: string): boolean;
    /** One retained current value, for a route that only needs a known total. */
    retained<T>(workspace: string, name: string): VersionedRead<T> | undefined;
    /**
     * The last successful value of one named read, even after a version advance.
     * Used only to authorize an already-confirmed item's known files; it is never
     * served as current data.
     */
    lastConfirmed<T>(workspace: string, name: string): T | undefined;
    /** How many workspace states stay retained; diagnostics and tests only. */
    get size(): number;
    /**
     * Read one named value for the workspace's current version.
     *
     * A retained current value answers immediately; a read already in flight for
     * that version is joined. Only a success publishes, and only while it still
     * describes the current version. A forced read skips the retained value but
     * still joins work already running for this version.
     */
    read<T>(workspace: string, name: string, run: () => Promise<T>, options?: {
        readonly fresh?: boolean;
        readonly retry?: () => Promise<T>;
    }): Promise<VersionedRead<T>>;
    /**
     * Join or start a provisional read without retaining its value. Two sessions
     * reporting the same save share the running read by name and version; its
     * result is never published into the confirmed cache, and a state or version
     * change re-runs it against the current state.
     */
    preview<T>(workspace: string, name: string, run: () => Promise<T>, retry?: () => Promise<T>): Promise<VersionedRead<T>>;
    /**
     * A write: advance the workspace version so retained and in-flight values
     * stop being current. A named value the write cannot have changed is carried
     * into the new version, so an unrelated save never repeats its read.
     */
    invalidate(workspace: string, keep?: readonly string[]): number;
    /** A runtime selection change: invalidate every workspace's retained and in-flight reads. */
    invalidateAll(): void;
    /** Touch one workspace state, creating it and evicting the least recently used. */
    /**
     * Record one observation token. Returns true for a token not applied before,
     * so a new save advances the version once while a duplicate notification of
     * the same save from another session can join the current post-write read.
     */
    applyObservation(workspace: string, token: string): boolean;
    /** Touch one workspace state, creating it and evicting the least recently used. */
    private state;
}
