export type CommandKind = 'read' | 'write' | 'unknown';
export interface HardBlock {
    code: 'credential' | 'interactive' | 'indirection' | 'invalid';
    reason: string;
}
export interface CommandAssessment {
    kind: CommandKind;
    top?: string;
    block?: HardBlock;
    reason?: string;
}
export declare const READ_COMMANDS: Readonly<Record<string, readonly string[]>>;
/**
 * Synchronous exclusions that never depend on dynamic command discovery.
 * These hold under every write policy and are also used by the monotonic guard.
 */
export declare function hardBlockForArgv(argv: readonly string[]): HardBlock | undefined;
/**
 * Conservative command classification. Unknown commands, subcommands, options,
 * aliases and extensions are not reads. Builtins come from the installed help.
 */
export declare function assessCommand(argv: readonly string[], builtins: ReadonlySet<string>): CommandAssessment;
/** Short command label safe to put in approval and denial reasons. */
export declare function summarizeArgv(argv: readonly string[]): string;
