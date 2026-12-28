/** Error type shared by mesh transports and RPC handlers. */
export class MeshRpcError extends Error {
  override readonly name = 'MeshRpcError'

  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}
