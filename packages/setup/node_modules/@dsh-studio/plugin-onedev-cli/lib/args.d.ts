export interface ParsedTodArgs {
    readonly positionals: readonly string[];
    readonly leadingPositionals: readonly string[];
    readonly bools: ReadonlyMap<string, boolean>;
    readonly values: ReadonlyMap<string, readonly string[]>;
    readonly ambiguous: boolean;
    readonly sawFlag: boolean;
}
/**
 * Parse tod-like argv conservatively. Known flags follow pflag semantics
 * (repeated boolean/value flags: last wins; repeated values are retained for
 * inspection), short groups are traversed until a value-taking shorthand, and
 * unknown flag shapes mark the result ambiguous instead of guessing.
 */
export declare function parseTodArgs(args: readonly string[]): ParsedTodArgs;
export declare function flagBool(parsed: ParsedTodArgs, name: string): boolean;
export declare function flagValues(parsed: ParsedTodArgs, name: string): readonly string[];
export declare function lastFlagValue(parsed: ParsedTodArgs, name: string): string | undefined;
