/**
 * Mutual-TLS JSON RPC transport for the static mesh peers.
 *
 * The server requires a client certificate signed by the configured CA
 * (`requestCert: true`, `rejectUnauthorized: true`), then binds the request to
 * the authenticated certificate CN: the CN must be a configured peer id and
 * the envelope `from` must equal that CN. The client verifies the server chain
 * against the configured CA and pins the server certificate CN to the peer id.
 * Private keys and certificate paths stay in machine-local configuration; this
 * module never logs request bodies, keys or raw TLS errors.
 */
import type { AppendEntriesRequest, AppendEntriesResponse, RaftTransport, RequestVoteRequest, RequestVoteResponse } from './raft.js';
export declare const MESH_RPC_PATH = "/mesh/rpc";
export declare const RAFT_REQUEST_VOTE_METHOD = "raft.requestVote";
export declare const RAFT_APPEND_ENTRIES_METHOD = "raft.appendEntries";
export declare const MESH_PSK_CIPHERS = "ECDHE-PSK-CHACHA20-POLY1305:ECDHE-PSK-AES128-CBC-SHA256:PSK-AES128-GCM-SHA256";
export type MeshPem = string | Buffer;
export interface MeshTlsConfig {
    readonly ca: MeshPem | readonly MeshPem[];
    readonly cert: MeshPem;
    readonly key: MeshPem;
}
/** Token-derived pre-shared key; the identity is bound to the RPC envelope sender. */
export interface MeshPskConfig {
    readonly key: Buffer;
    readonly identity: string;
}
export interface MeshPeerEndpoint {
    readonly id: string;
    /** Hostname or IP reachable on the trusted LAN; used only for the TCP connection. */
    readonly host: string;
    readonly port: number;
}
/** Handler receives parsed params and the authenticated peer certificate CN. */
export type MeshRpcHandler = (params: unknown, from: string) => unknown | Promise<unknown>;
/** Structural subset of RaftNode that serves Raft RPCs. */
export interface RaftRpcTarget {
    handleRequestVote(input: RequestVoteRequest): Promise<RequestVoteResponse>;
    handleAppendEntries(input: AppendEntriesRequest): Promise<AppendEntriesResponse>;
}
export interface MeshRequestOptions {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
}
export interface MeshTransportOptions {
    readonly nodeId: string;
    readonly host: string;
    readonly port: number;
    readonly tls?: MeshTlsConfig;
    readonly psk?: MeshPskConfig;
    readonly peers: readonly MeshPeerEndpoint[];
    /** Whole-request deadline for an outbound RPC in milliseconds. Default 5000. */
    readonly requestTimeoutMs?: number;
    /** Maximum inbound request body bytes. Default 1 MiB. */
    readonly maxBodyBytes?: number;
    /** Maximum inbound response body bytes on outbound RPCs. Default `maxBodyBytes`. */
    readonly maxResponseBytes?: number;
    /** Maximum time for the server to receive one request's headers and body. Default 30 s. */
    readonly serverTimeoutMs?: number;
}
export declare class MeshRpcError extends Error {
    readonly code: string;
    readonly status?: number | undefined;
    readonly name = "MeshRpcError";
    constructor(code: string, message: string, status?: number | undefined, options?: {
        cause?: unknown;
    });
}
export declare class MeshTransport {
    readonly nodeId: string;
    private readonly host;
    private readonly configuredPort;
    private readonly tls;
    private readonly psk;
    private readonly pskIdentities;
    private readonly peers;
    private readonly handlers;
    private readonly requestTimeoutMs;
    private readonly maxBodyBytes;
    private readonly maxResponseBytes;
    private readonly serverTimeoutMs;
    private server;
    private boundPort;
    private listening;
    private started;
    private stopped;
    private startPromise;
    private stopPromise;
    private readonly pendingOutbound;
    constructor(options: MeshTransportOptions);
    /** Actual bound port after `start()` (useful when configured with port 0). */
    get port(): number;
    get isListening(): boolean;
    /** Add or replace an authorized peer after start; used for approved cluster growth. */
    upsertPeer(peer: MeshPeerEndpoint): void;
    /** Revoke and forget a peer endpoint. */
    removePeer(id: string): void;
    /** Currently authorized peer ids. */
    peerIds(): readonly string[];
    /** Register an RPC method. Registering the same method again replaces the handler. */
    register(method: string, handler: MeshRpcHandler): void;
    start(): Promise<void>;
    stop(): Promise<void>;
    /**
     * Generic authenticated RPC to a configured peer. Rejects with `MeshRpcError`;
     * supports a whole-request deadline, an AbortSignal and stop cancellation.
     */
    request<T = unknown>(peerId: string, method: string, params?: unknown, options?: MeshRequestOptions): Promise<T>;
    private doStart;
    private closeServer;
    private sendRaw;
    private sendError;
    private sendResult;
    private handleRequest;
}
/** Typed Raft RPC adapter over MeshTransport using the registered raft.* methods. */
export declare function createMeshRaftTransport(mesh: MeshTransport, options?: {
    timeoutMs?: number;
}): RaftTransport;
/** Register the two Raft RPC methods on a transport for this Raft node. */
export declare function registerRaftHandlers(mesh: MeshTransport, raft: RaftRpcTarget): void;
