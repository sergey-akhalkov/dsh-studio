import { spawn } from 'node:child_process';
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_OUTPUT_BYTES = 64 * 1024;
/** Environment for short runtime probes: no ambient GitHub credentials or paging. */
export function probeEnv(platform = process.platform) {
    const env = { ...process.env };
    for (const key of [
        'GH_TOKEN',
        'GITHUB_TOKEN',
        'GH_ENTERPRISE_TOKEN',
        'GITHUB_ENTERPRISE_TOKEN',
        'GH_DEBUG',
        'GH_HOST',
        'GH_REPO',
    ])
        delete env[key];
    env.GH_PROMPT_DISABLED = '1';
    env.GH_PAGER = 'cat';
    env.PAGER = 'cat';
    env.NO_COLOR = '1';
    env.CLICOLOR = '0';
    env.GH_FORCE_TTY = '0';
    env.GH_NO_UPDATE_NOTIFIER = '1';
    void platform;
    return env;
}
/** Run a bounded probe without a shell or interactive input. */
export function runProbeProcess(executable, args, options = {}) {
    return new Promise((resolve) => {
        let settled = false;
        let stdout = Buffer.alloc(0);
        let stderr = Buffer.alloc(0);
        let timedOut = false;
        let aborted = false;
        let timer;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            if (timer !== undefined)
                clearTimeout(timer);
            options.signal?.removeEventListener('abort', onAbort);
            resolve(result);
        };
        const child = spawn(executable, [...args], {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            env: probeEnv(options.platform),
        });
        const onAbort = () => {
            aborted = true;
            child.kill();
        };
        const collect = (current, chunk) => {
            if (current.length >= PROBE_MAX_OUTPUT_BYTES)
                return current;
            return Buffer.concat([current, chunk.subarray(0, PROBE_MAX_OUTPUT_BYTES - current.length)]);
        };
        child.stdout?.on('data', (chunk) => {
            stdout = collect(stdout, chunk);
        });
        child.stderr?.on('data', (chunk) => {
            stderr = collect(stderr, chunk);
        });
        child.on('error', () => finish({
            exitCode: null,
            stdout: stdout.toString('utf8'),
            stderr: stderr.toString('utf8'),
            timedOut,
            aborted,
        }));
        child.on('close', (exitCode) => finish({
            exitCode,
            stdout: stdout.toString('utf8'),
            stderr: stderr.toString('utf8'),
            timedOut,
            aborted,
        }));
        if (options.signal?.aborted) {
            onAbort();
        }
        else {
            options.signal?.addEventListener('abort', onAbort, { once: true });
        }
        timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, options.timeoutMs ?? PROBE_TIMEOUT_MS);
        timer.unref();
    });
}
/** Parse the stable version from `gh --version` output. */
export function parseGhVersion(stdout) {
    return /^gh version (\d+\.\d+\.\d+)(?:\s|$)/mu.exec(stdout.trim())?.[1];
}
/** Probe an executable and return its verified stable version. */
export async function probeGhVersion(executable, options = {}) {
    const result = await runProbeProcess(executable, ['--version'], options);
    if (result.timedOut || result.aborted || result.exitCode !== 0)
        return undefined;
    return parseGhVersion(result.stdout);
}
/** Whether the executable reports exactly the expected stable version. */
export async function probeGh(executable, expectedVersion, options = {}) {
    return (await probeGhVersion(executable, options)) === expectedVersion;
}
