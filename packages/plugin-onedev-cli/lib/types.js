export class TodError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.name = 'TodError';
        this.code = code;
    }
}
