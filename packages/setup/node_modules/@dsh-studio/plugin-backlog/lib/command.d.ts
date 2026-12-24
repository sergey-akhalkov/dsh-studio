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
        /** Override the runner's wall-clock bound for one call. */
        readonly timeoutMs?: number;
    }): Promise<CommandResult>;
}
export declare const DEFAULT_TIMEOUT_MS = 120000;
/** Publication gates such as `pnpm check` legitimately run longer than two minutes. */
export declare const DEPENDENCY_TIMEOUT_MS: number;
/**
 * Release preparation and the complete validation gate exceed the two-minute
 * default: full validation measured a 794 s test phase (1026.5 s for the whole
 * pass) at the configured pool. Thirty minutes covers the whole gate on a
 * loaded host while a genuinely hung command still fails.
 */
export declare const RELEASE_TIMEOUT_MS: number;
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
/** Wrap a runner with a default wall-clock bound for long dependency work. */
export declare function withTimeout(runner: CommandRunner, timeoutMs: number): CommandRunner;
/** The dependency job's runner: long gates while preserving cancellation and ownership. */
export declare const dependencyCommandRunner: CommandRunner;
/** The release tool's runner: long preparation and full validation with abort and lock control. */
export declare const releaseCommandRunner: CommandRunner;
