/** Normalize one PATH entry for ownership comparison. */
export declare function normalizePathEntry(value: string, platform: NodeJS.Platform): string;
/**
 * Own the process-local PATH contribution for one or more runtime owners.
 * Only entries equal to a managed directory are changed; all unrelated entries
 * and their order stay intact.
 */
export declare class ProcessPathRegistry {
    private readonly env;
    private readonly platform;
    private readonly owners;
    private activeDirectory;
    constructor(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform);
    get active(): string | undefined;
    set(owner: symbol, directory: string): void;
    delete(owner: symbol): void;
    private apply;
}
/** The single Host-process PATH coordinator shared by mounted runtime instances. */
export declare const hostProcessPath: ProcessPathRegistry;
