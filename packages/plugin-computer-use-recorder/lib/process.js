import { spawn, spawnSync } from 'node:child_process';
const STDERR_LIMIT = 64 * 1024;
function terminateTree(child) {
    if (child.pid !== undefined && process.platform === 'win32') {
        try {
            const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
            });
            if (result.status === 0)
                return;
        }
        catch {
            // Fall through to the direct child signal.
        }
    }
    if (!child.killed)
        child.kill();
}
export class NodeProcessRunner {
    spawn(file, args, options = {}) {
        const child = spawn(file, args, {
            cwd: options.cwd,
            shell: false,
            windowsHide: true,
            stdio: [options.stdio === 'ignore' ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
        const timedOut = false;
        let stderr = '';
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk) => {
            stderr = (stderr + chunk).slice(-STDERR_LIMIT);
        });
        const exited = new Promise((resolve) => {
            child.once('error', (error) => {
                stderr = `${stderr}\n${error.message}`.slice(-STDERR_LIMIT);
                resolve({ code: null, signal: null, stderr, timedOut });
            });
            child.once('close', (code, signal) => {
                resolve({ code, signal, stderr: stderr.slice(-STDERR_LIMIT), timedOut });
            });
        });
        return {
            pid: child.pid,
            stdin: child.stdin,
            stdout: child.stdout,
            stderr: child.stderr,
            exited,
            kill: () => {
                terminateTree(child);
            },
        };
    }
    async run(file, args, options = {}) {
        const child = spawn(file, args, {
            cwd: options.cwd,
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        let stdout = '';
        let timedOut = false;
        child.stderr?.setEncoding('utf8');
        child.stdout?.setEncoding('utf8');
        child.stderr?.on('data', (chunk) => {
            stderr = (stderr + chunk).slice(-STDERR_LIMIT);
        });
        child.stdout?.on('data', (chunk) => {
            stdout = (stdout + chunk).slice(-4 * 1024 * 1024);
        });
        const timer = options.timeoutMs === undefined
            ? undefined
            : setTimeout(() => {
                timedOut = true;
                terminateTree(child);
            }, options.timeoutMs);
        const result = await new Promise((resolve) => {
            child.once('error', (error) => {
                stderr = `${stderr}\n${error.message}`.slice(-STDERR_LIMIT);
                resolve({ code: null, signal: null, stderr, timedOut });
            });
            child.once('close', (code, signal) => {
                resolve({ code, signal, stderr: stderr.slice(-STDERR_LIMIT), timedOut });
            });
        });
        if (timer)
            clearTimeout(timer);
        return { ...result, stderr: `${result.stderr}${stdout ? '' : ''}`.slice(-STDERR_LIMIT) };
    }
}
