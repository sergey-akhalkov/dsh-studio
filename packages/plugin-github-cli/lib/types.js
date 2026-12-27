export class GhError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.name = 'GhError';
        this.code = code;
    }
}
