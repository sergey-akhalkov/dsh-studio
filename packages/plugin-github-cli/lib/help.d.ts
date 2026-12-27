import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { ExecutableInfo, GhHelpOutput, GhRunOutput } from './types.js';
export interface HelpCatalogOptions {
    runHelp(exec: ToolExecution, executable: ExecutableInfo, args: string[], options: {
        timeoutMs: number;
        maxOutputBytes: number;
    }): Promise<GhRunOutput>;
    defaultLimit: number;
    maxLimit: number;
    timeoutMs: number;
}
/** Parse built-in top-level gh commands, excluding aliases and extensions. */
export declare function parseRootCommands(helpText: string): ReadonlySet<string>;
/** Parse install-documented help topics from the root help page. */
export declare function parseHelpTopics(helpText: string): ReadonlySet<string>;
/**
 * Caches installed-version help by executable and command path. Pagination is
 * over the bounded captured help text and cannot bypass capture limits.
 */
export declare class HelpCatalog {
    #private;
    constructor(options: HelpCatalogOptions);
    clear(): void;
    /** Live top-level built-in commands for the installed executable. */
    builtins(exec: ToolExecution, executable: ExecutableInfo): Promise<ReadonlySet<string>>;
    /** Return one bounded help page for an installed command path. */
    get(exec: ToolExecution, executable: ExecutableInfo, command: readonly string[], offset?: number, limit?: number): Promise<GhHelpOutput>;
}
