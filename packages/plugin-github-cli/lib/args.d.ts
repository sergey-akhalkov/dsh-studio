export interface ParsedGhArgs {
    readonly positionals: readonly string[];
    readonly leadingPositionals: readonly string[];
    readonly bools: ReadonlyMap<string, boolean>;
    readonly values: ReadonlyMap<string, readonly string[]>;
    readonly ambiguous: boolean;
    readonly sawFlag: boolean;
    readonly headerValues: readonly string[];
    readonly unknownShortWeb: boolean;
}
/**
 * Parse gh-like argv conservatively. Known flags follow pflag semantics
 * (repeated boolean/value flags: last wins; repeated values are retained for
 * inspection), short groups are traversed until a value-taking shorthand, and
 * unknown flag shapes mark the result ambiguous instead of guessing.
 */
export declare function parseGhArgs(args: readonly string[], top: string): ParsedGhArgs;
export declare function flagBool(parsed: ParsedGhArgs, name: string): boolean;
export declare function flagValues(parsed: ParsedGhArgs, name: string): readonly string[];
export declare function lastFlagValue(parsed: ParsedGhArgs, name: string): string | undefined;
export declare function hasFlagValue(parsed: ParsedGhArgs, name: string): boolean;
