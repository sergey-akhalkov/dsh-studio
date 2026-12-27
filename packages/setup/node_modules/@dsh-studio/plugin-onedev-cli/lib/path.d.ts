interface PathEnvironment {
    get(): string | undefined;
    set(value: string): void;
    readonly platform: NodeJS.Platform;
    readonly delimiter: string;
}
/**
 * Tracks the PATH entries inserted by plugin instances. Only previously
 * inserted entries are removed; unrelated edits made meanwhile stay in place.
 */
export declare class ProcessPathBook {
    #private;
    constructor(environment?: PathEnvironment);
    /** Set or replace one plugin instance's managed executable directory. */
    update(owner: symbol, directory: string | null): void;
    /** Remove one plugin instance's contribution, retaining other owners' entries. */
    remove(owner: symbol): void;
    /** Current directory owned by an instance, for diagnostics and tests. */
    directoryOf(owner: symbol): string | undefined;
}
export declare const defaultProcessPathBook: ProcessPathBook;
export {};
