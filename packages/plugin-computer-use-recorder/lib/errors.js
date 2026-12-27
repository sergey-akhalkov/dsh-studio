export class RecorderError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'RecorderError';
        this.code = code;
    }
}
export function errorView(error) {
    return error instanceof RecorderError
        ? { code: error.code, message: error.message }
        : { code: 'recording_failed', message: error instanceof Error ? error.message : String(error) };
}
