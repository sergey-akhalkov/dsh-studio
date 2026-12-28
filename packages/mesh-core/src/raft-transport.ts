/** Typed Raft RPC adapter over the shared authenticated mesh transport. */
import type {
  AppendEntriesRequest,
  AppendEntriesResponse,
  RaftTransport,
  RequestVoteRequest,
  RequestVoteResponse,
} from './raft.js'
import type { MeshRequestOptions, MeshTransport } from './transport.js'

export const RAFT_REQUEST_VOTE_METHOD = 'raft.requestVote'
export const RAFT_APPEND_ENTRIES_METHOD = 'raft.appendEntries'

/** Structural subset of RaftNode that serves Raft RPCs. */
export interface RaftRpcTarget {
  handleRequestVote(input: RequestVoteRequest): Promise<RequestVoteResponse>
  handleAppendEntries(input: AppendEntriesRequest): Promise<AppendEntriesResponse>
}

export function createMeshRaftTransport(
  mesh: MeshTransport,
  options: { timeoutMs?: number } = {},
): RaftTransport {
  const requestOptions = (signal?: AbortSignal): MeshRequestOptions =>
    options.timeoutMs === undefined ? { signal } : { signal, timeoutMs: options.timeoutMs }
  return {
    requestVote: (peer, request, signal) =>
      mesh.request<RequestVoteResponse>(
        peer,
        RAFT_REQUEST_VOTE_METHOD,
        request,
        requestOptions(signal),
      ),
    appendEntries: (peer, request, signal) =>
      mesh.request<AppendEntriesResponse>(
        peer,
        RAFT_APPEND_ENTRIES_METHOD,
        request,
        requestOptions(signal),
      ),
  }
}

export function registerRaftHandlers(mesh: MeshTransport, raft: RaftRpcTarget): void {
  mesh.register(RAFT_REQUEST_VOTE_METHOD, (params) =>
    raft.handleRequestVote(params as RequestVoteRequest),
  )
  mesh.register(RAFT_APPEND_ENTRIES_METHOD, (params) =>
    raft.handleAppendEntries(params as AppendEntriesRequest),
  )
}
