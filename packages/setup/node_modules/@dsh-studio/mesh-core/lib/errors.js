/** Error type shared by mesh transports and RPC handlers. */
export class MeshRpcError extends Error {
    code;
    status;
    name = 'MeshRpcError';
    constructor(code, message, status, options) {
        super(message, options);
        this.code = code;
        this.status = status;
    }
}
