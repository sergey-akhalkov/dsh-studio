export declare class RecorderError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export declare function errorView(error: unknown): {
    code: string;
    message: string;
};
