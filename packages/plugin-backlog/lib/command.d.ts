/**
 * The bounded command seam for `git`, `gh`, and `openspec`. Arguments are
 * fixed and no shell is used, so a request-derived value can never become shell
 * syntax. Tests replace this seam instead of spawning.
 */
/** One completed command. A spawn failure is a non-zero exit, never a throw. */
export interface CommandResult {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    /** The runner killed the process at its time bound, so its outcome is unknown. */
    readonly timedOut?: boolean;
    /**
     * The runner proved that no process was started, so the request never left
     * this host. Uncertain failures (timeouts, lost responses, non-zero exits)
     * must not set this.
     */
    readonly notDispatched?: boolean;
}
/** Run one program with fixed arguments and no shell. */
export interface CommandRunner {
    run(command: string, args: readonly string[], options?: {
        readonly cwd?: string;
        readonly env?: NodeJS.ProcessEnv;
        readonly signal?: AbortSignal;
    }): Promise<CommandResult>;
}
/**
 * Resolve one external CLI for `execFile`. A Windows CLI installed as a
 * `.cmd`/`.ps1` shim (`openspec`) cannot be spawned directly, so it runs
 * through `cmd.exe /c`; elsewhere the command is spawned as-is.
 */
export declare function commandInvocation(command: string, args: readonly string[], platform?: NodeJS.Platform, comspec?: string | undefined): {
    readonly command: string;
    readonly args: string[];
};
/** The real runner: no shell, bounded time and output, errors reported as exit codes. */
export declare const defaultCommandRunner: CommandRunner;
