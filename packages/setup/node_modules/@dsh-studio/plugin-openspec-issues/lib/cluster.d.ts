import type { BindingConfig } from './config.js';
import { type SessionDriver, type SessionEvent, type SessionPromptResult } from './sessions.js';
import type { WorkItemRecord } from './store.js';
export interface ClusterStatusLike {
    readonly configured: boolean;
    readonly running?: boolean;
    readonly nodeId?: string | null;
    readonly activeLeader?: boolean;
    readonly voters?: readonly string[];
    readonly workers?: readonly string[];
}
export interface IssueClusterService {
    status(): ClusterStatusLike;
    subscribe?(listener: (status: ClusterStatusLike) => void): () => void;
    callPeer<T>(nodeId: string, method: string, params: unknown, timeoutMs?: number): Promise<T>;
    registerPeerRpc(method: string, handler: (params: unknown, from: string) => unknown | Promise<unknown>): () => void;
}
export interface ClusterWorkspace {
    readonly id: string;
    readonly title?: string;
    readonly path?: string;
    readonly remotes: readonly string[];
}
export interface ClusterNodeCatalog {
    readonly nodeId: string;
    readonly maxTasksPerPc: number;
    readonly workspaces: readonly ClusterWorkspace[];
}
export interface PlacementChoice {
    readonly nodeId: string;
    readonly workspaceId: string;
}
export interface PlacementInput {
    readonly binding: BindingConfig;
    readonly item: WorkItemRecord;
    readonly items: readonly WorkItemRecord[];
    readonly reservations: ReadonlyMap<string, number>;
    readonly maxLocal: number;
}
export interface Placement {
    choose(input: PlacementInput): Promise<PlacementChoice | undefined>;
}
export interface RepoIdentity {
    readonly host: string;
    readonly path: string;
}
/** Parse https, ssh, git and scp-style remotes into host + repository path. */
export declare function parseRepoRemote(value: string): RepoIdentity | undefined;
export declare function remoteMatchesBinding(remote: string, binding: BindingConfig): boolean;
export declare function workspaceMatchesBinding(workspace: ClusterWorkspace, binding: BindingConfig): boolean;
export declare function readGitRemotes(path: string): string[];
export declare function localWorkspaceCatalog(get: (name: string) => unknown, maxTasksPerPc: number, nodeId: string, readRemotes?: (path: string) => readonly string[]): ClusterNodeCatalog;
/** Local-only placement preserves the existing single-Host behavior. */
export declare class LocalPlacement implements Placement {
    choose(input: PlacementInput): Promise<PlacementChoice | undefined>;
}
/** Chooses the least-loaded eligible PC that has a workspace for the issue repository. */
export declare class AdaptivePlacement implements Placement {
    #private;
    constructor(options: {
        readonly getCluster: () => IssueClusterService | undefined;
        readonly localCatalog: (nodeId: string) => ClusterNodeCatalog;
        readonly requireCluster?: boolean;
    });
    choose(input: PlacementInput): Promise<PlacementChoice | undefined>;
}
/** Routes lead-session operations to the PC that owns the item's workspace. */
export declare class RoutingSessionDriver implements SessionDriver {
    #private;
    constructor(options: {
        readonly local: SessionDriver;
        readonly getCluster: () => IssueClusterService | undefined;
        readonly localNodeId: () => string;
    });
    ensure(input: {
        readonly workspaceId: string;
        readonly sessionId: string;
        readonly agentPreset: string;
        readonly nodeId?: string;
    }): Promise<{
        readonly sessionId: string;
    }>;
    exists(sessionId: string, nodeId?: string): Promise<boolean>;
    prompt(sessionId: string, requestId: string, text: string, nodeId?: string): Promise<SessionPromptResult>;
    events(sessionId: string, afterSeq: number, nodeId?: string): Promise<readonly SessionEvent[]>;
}
export interface ClusterEngineLike {
    publish(sessionId: string, args: unknown): Promise<Record<string, unknown>>;
    syncSession(sessionId: string): Promise<void>;
}
/** Registers the worker-side RPC surface and optional coordinator APIs on a cluster member. */
export declare function installClusterWorker(options: {
    readonly cluster: IssueClusterService;
    readonly get: (name: string) => unknown;
    readonly maxTasksPerPc: number;
    readonly getEngine: () => ClusterEngineLike | undefined;
    readonly readRemotes?: (path: string) => readonly string[];
    readonly onManagedSession?: (sessionId: string) => void;
}): () => void;
/** Forward a worker session's publish call to whichever trusted peer runs the coordinator. */
export declare function forwardPublish(cluster: IssueClusterService, sessionId: string, args: unknown): Promise<Record<string, unknown>>;
/** Tell coordinator peers that a remote session produced events. */
export declare function notifySessionPeers(cluster: IssueClusterService, sessionId: string): Promise<void>;
