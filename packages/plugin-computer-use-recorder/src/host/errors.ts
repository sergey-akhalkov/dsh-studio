export class RecorderError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RecorderError'
    this.code = code
  }
}

export function errorView(error: unknown): { code: string; message: string } {
  return error instanceof RecorderError
    ? { code: error.code, message: error.message }
    : { code: 'recording_failed', message: error instanceof Error ? error.message : String(error) }
}
