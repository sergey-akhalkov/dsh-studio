export class SessionToolsError extends Error {
  override readonly name = 'SessionToolsError'
  readonly code: string

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}
