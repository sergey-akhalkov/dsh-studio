export interface GatewayOwnership {
    readonly writerNodeId: string;
    readonly generation: number;
    readonly localIsWriter: boolean;
}
export interface GatewayHttpRequest {
    readonly method: string;
    readonly path: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: Uint8Array;
}
export interface GatewayHttpResponse {
    readonly status: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: Uint8Array;
}
export interface GatewayRpcCall {
    readonly writerNodeId: string;
    readonly generation: number;
    readonly request: GatewayHttpRequest;
}
export interface GatewayRpcResult extends GatewayHttpResponse {
    readonly error?: {
        readonly code: string;
        readonly message: string;
    };
}
export interface MemoryGatewayOptions {
    readonly resolveOwnership: () => GatewayOwnership | null;
    readonly forwardLocal: (request: GatewayHttpRequest) => Promise<GatewayHttpResponse>;
    readonly callCurrentWriter?: (writerNodeId: string, generation: number, request: GatewayHttpRequest) => Promise<GatewayHttpResponse>;
    readonly verifyPeer?: (peerNodeId: string) => void;
    readonly maxBodyBytes?: number;
    readonly fetchImpl?: typeof fetch;
}
/**
 * Memory routes exposed by the official Hindsight client and allowed through
 * the gateway. Administrative, transfer and webhook routes are not forwarded.
 */
export declare function isAllowlistedMemoryRoute(method: string, path: string): boolean;
/**
 * Ownership-checked gateway core. Every forwarded call is checked before and
 * after; a mid-call ownership change never returns the upstream success body.
 */
export declare class MemoryGateway {
    private readonly options;
    private readonly maxBodyBytes;
    constructor(options: MemoryGatewayOptions);
    private sanitizeRequest;
    private sanitizeResponse;
    /** Handle a request from a session using this PC's stable loopback gateway. */
    handleLocalRequest(request: GatewayHttpRequest): Promise<GatewayHttpResponse>;
    /** Writer-side authenticated mesh entry point. */
    handleWriterRpc(call: GatewayRpcCall, fromPeer: string): Promise<GatewayRpcResult>;
}
/**
 * Loopback-only HTTP server. It never binds a LAN address and exposes only the
 * allowlisted memory routes through the ownership-fenced gateway.
 */
export declare class LoopbackMemoryGateway {
    private readonly gateway;
    private readonly port;
    private readonly maxBodyBytes;
    private server;
    private boundPort;
    constructor(options: MemoryGatewayOptions & {
        readonly port: number;
    });
    get url(): string | undefined;
    get address(): {
        readonly host: string;
        readonly port: number;
    } | undefined;
    /** Convert a Fetch request to one gateway call, used by HTTP and tests. */
    handleRequest(request: Request): Promise<Response>;
    start(): Promise<string>;
    stop(): Promise<void>;
}
/** Process the writer-side mesh RPC payload through a gateway and return a JSON-safe result. */
export declare function registerGatewayRpcHandler(gateway: MemoryGateway): (params: unknown, from: string) => Promise<GatewayRpcResult>;
/** Default forwarding adapter from the gateway to the writer's loopback Hindsight endpoint. */
export declare function createLoopbackForwarder(hindsightUrl: string, fetchImpl?: typeof fetch): (request: GatewayHttpRequest) => Promise<GatewayHttpResponse>;
