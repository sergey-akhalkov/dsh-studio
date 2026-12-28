/** Error type shared by mesh transports and RPC handlers. */
export declare class MeshRpcError extends Error {
    readonly code: string;
    readonly status?: number | undefined;
    readonly name = "MeshRpcError";
    constructor(code: string, message: string, status?: number | undefined, options?: {
        cause?: unknown;
    });
}
