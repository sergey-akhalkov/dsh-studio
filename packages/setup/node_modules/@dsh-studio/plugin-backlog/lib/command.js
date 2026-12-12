import { execFile } from 'node:child_process';
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
/** The real runner: no shell, bounded time and output, errors reported as exit codes. */
export const defaultCommandRunner = {
    run(command, args, options = {}) {
        return new Promise((resolve) => {
            execFile(command, [...args], {
                ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
                ...(options.env === undefined ? {} : { env: options.env }),
                ...(options.signal === undefined ? {} : { signal: options.signal }),
                windowsHide: true,
                maxBuffer: MAX_OUTPUT_BYTES,
                timeout: TIMEOUT_MS,
                encoding: 'utf8',
            }, (error, stdout, stderr) => {
                const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
                resolve({
                    exitCode: code,
                    stdout: typeof stdout === 'string' ? stdout : '',
                    stderr: typeof stderr === 'string' ? stderr : '',
                });
            });
        });
    },
};
