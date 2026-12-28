export const RAFT_REQUEST_VOTE_METHOD = 'raft.requestVote';
export const RAFT_APPEND_ENTRIES_METHOD = 'raft.appendEntries';
export function createMeshRaftTransport(mesh, options = {}) {
    const requestOptions = (signal) => options.timeoutMs === undefined ? { signal } : { signal, timeoutMs: options.timeoutMs };
    return {
        requestVote: (peer, request, signal) => mesh.request(peer, RAFT_REQUEST_VOTE_METHOD, request, requestOptions(signal)),
        appendEntries: (peer, request, signal) => mesh.request(peer, RAFT_APPEND_ENTRIES_METHOD, request, requestOptions(signal)),
    };
}
export function registerRaftHandlers(mesh, raft) {
    mesh.register(RAFT_REQUEST_VOTE_METHOD, (params) => raft.handleRequestVote(params));
    mesh.register(RAFT_APPEND_ENTRIES_METHOD, (params) => raft.handleAppendEntries(params));
}
