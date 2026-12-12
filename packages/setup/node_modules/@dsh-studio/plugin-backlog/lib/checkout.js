import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
async function isGitCheckout(git, path, signal) {
    const result = await git.run('git', ['rev-parse', '--git-dir'], {
        cwd: path,
        ...(signal === undefined ? {} : { signal }),
    });
    return result.exitCode === 0;
}
/**
 * Reuse a Git checkout at the configured path, or clone the main checkout into
 * it. Only the clone reads the main checkout; its working tree and index are
 * never written.
 */
export async function provisionAutomationCheckout(input) {
    if (existsSync(input.checkoutPath)) {
        if (await isGitCheckout(input.git, input.checkoutPath, input.signal)) {
            return { path: input.checkoutPath, created: false };
        }
        throw new Error(`backlog: the automation checkout path is occupied but is not a Git checkout; move that directory or set another "checkout" value in .dsh/backlog.json`);
    }
    await mkdir(dirname(input.checkoutPath), { recursive: true });
    const clone = await input.git.run('git', ['clone', '--no-hardlinks', '--quiet', input.mainRoot, input.checkoutPath], { ...(input.signal === undefined ? {} : { signal: input.signal }) });
    if (clone.exitCode !== 0) {
        throw new Error(`backlog: the automation checkout could not be created (git exit ${String(clone.exitCode)}): ${clone.stderr.trim().slice(0, 300)}`);
    }
    if (!(await isGitCheckout(input.git, input.checkoutPath, input.signal))) {
        throw new Error('backlog: the automation checkout was created but is not a Git checkout');
    }
    return { path: input.checkoutPath, created: true };
}
