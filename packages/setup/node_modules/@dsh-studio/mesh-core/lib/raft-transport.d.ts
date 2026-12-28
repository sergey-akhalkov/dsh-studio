/** Typed Raft RPC adapter over the shared authenticated mesh transport. */
import type { AppendEntriesRequest, AppendEntriesResponse, RaftTransport, RequestVoteRequest, RequestVoteResponse } from './raft.js';
import type { MeshTransport } from './transport.js';
export declare const RAFT_REQUEST_VOTE_METHOD = "raft.requestVote";
export declare const RAFT_APPEND_ENTRIES_METHOD = "raft.appendEntries";
/** Structural subset of RaftNode that serves Raft RPCs. */
export interface RaftRpcTarget {
    handleRequestVote(input: RequestVoteRequest): Promise<RequestVoteResponse>;
    handleAppendEntries(input: AppendEntriesRequest): Promise<AppendEntriesResponse>;
}
export declare function createMeshRaftTransport(mesh: MeshTransport, options?: {
    timeoutMs?: number;
}): RaftTransport;
export declare function registerRaftHandlers(mesh: MeshTransport, raft: RaftRpcTarget): void;
