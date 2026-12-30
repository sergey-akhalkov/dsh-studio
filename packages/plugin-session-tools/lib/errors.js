export class SessionToolsError extends Error {
    name = 'SessionToolsError';
    code;
    constructor(code, message, options) {
        super(message, options);
        this.code = code;
    }
}
