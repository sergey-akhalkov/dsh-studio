import { execFile, spawn } from 'node:child_process';
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const TREE_KILL_TIMEOUT_MS = 2000;
function killTree(child) {
    const pid = child.pid;
    if (pid === undefined)
        return Promise.resolve();
    if (process.platform === 'win32') {
        return new Promise((resolve) => {
            try {
                execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: TREE_KILL_TIMEOUT_MS }, () => resolve());
            }
            catch {
                resolve();
            }
        });
    }
    try {
        process.kill(-pid, 'SIGKILL');
    }
    catch {
        try {
            child.kill('SIGKILL');
        }
        catch {
            // The process already settled.
        }
    }
    return Promise.resolve();
}
/**
 * Run a native executable directly with fixed argv, no shell, bounded output,
 * and bounded lifetime. A timeout, abort, or output overflow terminates the
 * child's process tree before settling.
 */
export function runProcess(executable, args, options) {
    return new Promise((resolve) => {
        if (options.signal?.aborted === true) {
            resolve({
                exitCode: null,
                stdout: Buffer.alloc(0),
                stderr: Buffer.alloc(0),
                timedOut: false,
                overflowed: false,
                error: new Error('process run aborted'),
            });
            return;
        }
        const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        const stdout = [];
        const stderr = [];
        let outputBytes = 0;
        let timedOut = false;
        let overflowed = false;
        let aborted = false;
        let terminating = false;
        let settled = false;
        let timer;
        let child;
        const failure = () => {
            if (timedOut)
                return new Error('process timed out');
            if (overflowed)
                return new Error('process output limit exceeded');
            if (aborted)
                return new Error('process run aborted');
            return undefined;
        };
        const finish = (exitCode, error) => {
            if (settled)
                return;
            settled = true;
            if (timer !== undefined)
                clearTimeout(timer);
            options.signal?.removeEventListener('abort', onAbort);
            resolve({
                exitCode,
                stdout: Buffer.concat(stdout),
                stderr: Buffer.concat(stderr),
                timedOut,
                overflowed,
                ...(error === undefined ? {} : { error }),
            });
        };
        const terminate = () => {
            if (terminating || settled || child === undefined)
                return;
            terminating = true;
            void killTree(child).finally(() => {
                finish(null, failure());
            });
        };
        const onAbort = () => {
            aborted = true;
            terminate();
        };
        try {
            child = spawn(executable, [...args], {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                detached: process.platform !== 'win32',
                ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
                env: options.env === undefined ? process.env : { ...process.env, ...options.env },
            });
        }
        catch (error) {
            resolve({
                exitCode: null,
                stdout: Buffer.alloc(0),
                stderr: Buffer.alloc(0),
                timedOut: false,
                overflowed: false,
                error: error instanceof Error ? error : new Error(String(error)),
            });
            return;
        }
        const collect = (chunks, chunk) => {
            if (settled || terminating)
                return;
            outputBytes += chunk.length;
            if (outputBytes > maxOutputBytes) {
                overflowed = true;
                terminate();
                return;
            }
            chunks.push(chunk);
        };
        child.stdout?.on('data', (chunk) => collect(stdout, chunk));
        child.stderr?.on('data', (chunk) => collect(stderr, chunk));
        child.on('error', (error) => {
            if (!terminating)
                finish(null, error);
        });
        child.on('close', (exitCode) => {
            if (terminating)
                return;
            const error = failure();
            finish(exitCode, error);
        });
        options.signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => {
            timedOut = true;
            terminate();
        }, options.timeoutMs);
        timer.unref();
    });
}
