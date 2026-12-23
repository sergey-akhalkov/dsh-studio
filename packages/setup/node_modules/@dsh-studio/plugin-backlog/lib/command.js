import { execFile, spawn } from 'node:child_process';
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 120_000;
/** Publication gates such as `pnpm check` legitimately run longer than two minutes. */
export const DEPENDENCY_TIMEOUT_MS = 30 * 60_000;
/**
 * Release preparation and the complete validation gate exceed the two-minute
 * default: full validation measured a 794 s test phase (1026.5 s for the whole
 * pass) at the configured pool. Thirty minutes covers the whole gate on a
 * loaded host while a genuinely hung command still fails.
 */
export const RELEASE_TIMEOUT_MS = 30 * 60_000;
/**
 * Quote one argument for a Windows `cmd.exe /c` line. cmd re-parses the line,
 * so a name containing `&`, `|`, `<`, `>` or `^` would otherwise run as a
 * separate command; double quotes make every metacharacter literal.
 */
function windowsArgument(value) {
    return `"${value.replaceAll('"', '""')}"`;
}
/**
 * Resolve one external CLI for `execFile`. A Windows CLI installed as a
 * `.cmd`/`.ps1` shim (`openspec`) cannot be spawned directly, so it runs
 * through `cmd.exe /c`; elsewhere the command is spawned as-is.
 */
export function commandInvocation(command, args, platform = process.platform, comspec = process.env.ComSpec) {
    if (platform !== 'win32')
        return { command, args: [...args] };
    return {
        command: comspec ?? 'cmd.exe',
        args: ['/d', '/s', '/c', `${command} ${args.map(windowsArgument).join(' ')}`],
    };
}
function processExists(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code !== 'ESRCH';
    }
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function taskkill(pid) {
    return new Promise((resolve) => {
        try {
            execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
        }
        catch {
            resolve();
        }
    });
}
async function killTree(pid, child) {
    if (process.platform === 'win32') {
        // A stale Windows PID may be reused; never taskkill one after its root exited.
        if (child.exitCode !== null || child.signalCode !== null)
            return;
        // shortcut: taskkill /T reaches descendants only while the root lives; move to
        // a Job Object if a command can detach or exit before its children.
        while (processExists(pid)) {
            await taskkill(pid);
            if (!processExists(pid))
                return;
            try {
                child.kill('SIGKILL');
            }
            catch { }
            await sleep(25);
        }
        return;
    }
    const killGroup = () => {
        try {
            process.kill(-pid, 'SIGKILL');
        }
        catch (error) {
            if (error.code === 'ESRCH')
                return;
            try {
                child.kill('SIGKILL');
            }
            catch { }
        }
    };
    killGroup();
    while (processExists(-pid)) {
        killGroup();
        await sleep(25);
    }
}
/** The real runner: no shell, bounded time and output, errors reported as exit codes. */
export const defaultCommandRunner = {
    run(command, args, options = {}) {
        if (options.signal?.aborted === true) {
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: '' });
        }
        // A `cmd.exe /c` shim carries one pre-quoted command line; Node must pass
        // it verbatim or cmd receives the quotes as literal characters. Every other
        // program keeps Node's normal argument quoting.
        const windowsShim = process.platform === 'win32' && /(?:^|[\\/])cmd(?:\.exe)?$/iu.test(command);
        const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        return new Promise((resolve) => {
            const child = spawn(command, [...args], {
                ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
                ...(options.env === undefined ? {} : { env: options.env }),
                ...(windowsShim ? { windowsVerbatimArguments: true } : {}),
                ...(process.platform === 'win32' ? {} : { detached: true }),
                windowsHide: true,
            });
            let stdout = '';
            let stderr = '';
            let stdoutBytes = 0;
            let stderrBytes = 0;
            let settled = false;
            let terminating;
            let timedOut = false;
            let timer;
            const finish = (exitCode, extra = {}) => {
                if (settled)
                    return;
                settled = true;
                if (timer !== undefined)
                    clearTimeout(timer);
                options.signal?.removeEventListener('abort', onAbort);
                resolve({
                    exitCode,
                    stdout,
                    stderr,
                    ...(extra.timedOut === true ? { timedOut: true } : {}),
                    ...(extra.notDispatched === true ? { notDispatched: true } : {}),
                });
            };
            const terminate = (reason) => {
                if (settled || terminating !== undefined)
                    return;
                terminating = reason;
                if (reason === 'timeout')
                    timedOut = true;
                if (timer !== undefined) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                options.signal?.removeEventListener('abort', onAbort);
                const pid = child.pid;
                if (pid === undefined) {
                    finish(1, { timedOut });
                    return;
                }
                // The root must stay alive until the tree kill starts, or its Windows children escape it.
                void killTree(pid, child).then(() => {
                    child.stdout?.destroy();
                    child.stderr?.destroy();
                    finish(1, { timedOut });
                });
            };
            const onAbort = () => {
                terminate('abort');
            };
            const appendOutput = (stream, chunk) => {
                if (terminating !== undefined || settled)
                    return;
                const length = Buffer.byteLength(chunk, 'utf8');
                const used = stream === 'stdout' ? stdoutBytes : stderrBytes;
                if (used + length > MAX_OUTPUT_BYTES) {
                    const remaining = Math.max(0, MAX_OUTPUT_BYTES - used);
                    const truncated = Buffer.from(chunk, 'utf8').subarray(0, remaining).toString('utf8');
                    if (stream === 'stdout') {
                        stdout += truncated;
                        stdoutBytes += remaining;
                    }
                    else {
                        stderr += truncated;
                        stderrBytes += remaining;
                    }
                    terminate('overflow');
                    return;
                }
                if (stream === 'stdout') {
                    stdout += chunk;
                    stdoutBytes += length;
                }
                else {
                    stderr += chunk;
                    stderrBytes += length;
                }
            };
            child.stdout?.setEncoding('utf8');
            child.stderr?.setEncoding('utf8');
            child.stdout?.on('data', (chunk) => appendOutput('stdout', chunk));
            child.stderr?.on('data', (chunk) => appendOutput('stderr', chunk));
            child.on('error', (error) => {
                if (terminating !== undefined || settled)
                    return;
                const syscall = error.syscall;
                // A spawn-syscall failure happens before the child exists; a numeric
                // exit, timeout, abort, or lost response never proves non-dispatch.
                const notDispatched = error.killed !== true &&
                    typeof error.code === 'string' &&
                    typeof syscall === 'string' &&
                    /^spawn\b/u.test(syscall);
                finish(1, { notDispatched });
            });
            child.on('close', (code) => {
                if (terminating !== undefined)
                    return;
                finish(code ?? 1);
            });
            if (timeoutMs > 0) {
                timer = setTimeout(() => terminate('timeout'), timeoutMs);
            }
            options.signal?.addEventListener('abort', onAbort, { once: true });
        });
    },
};
/** Wrap a runner with a default wall-clock bound for long dependency work. */
export function withTimeout(runner, timeoutMs) {
    return {
        run(command, args, options = {}) {
            return runner.run(command, args, { ...options, timeoutMs: options.timeoutMs ?? timeoutMs });
        },
    };
}
/** The dependency job's runner: long gates while preserving cancellation and ownership. */
export const dependencyCommandRunner = withTimeout(defaultCommandRunner, DEPENDENCY_TIMEOUT_MS);
/** The release tool's runner: long preparation and full validation with abort and lock control. */
export const releaseCommandRunner = withTimeout(defaultCommandRunner, RELEASE_TIMEOUT_MS);
