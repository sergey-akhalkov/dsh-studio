export declare class SessionToolsError extends Error {
    readonly name = "SessionToolsError";
    readonly code: string;
    constructor(code: string, message: string, options?: ErrorOptions);
}
