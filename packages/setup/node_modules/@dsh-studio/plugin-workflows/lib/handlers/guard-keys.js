/**
 * Pure key/fingerprint helpers used by the tool handlers. No filesystem, Git,
 * admission, storage, verification or review-preparation imports: every input
 * is already in memory on the handler path.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
/** Case-folded, slash-normalized canonical form of a lane root path. */
export function canonicalLaneRoot(value) {
    const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '');
    return process.platform === 'win32' ? unified.toLowerCase() : unified;
}
/** Exact retry identity of one tagged worker-start guard decision. */
export function workerLaneGuardIdentityKey(effectiveCwd, cwd, target) {
    return [
        effectiveCwd,
        cwd,
        target.laneKey,
        target.fingerprint,
        target.mode,
        target.change,
        target.planTag ?? '',
        target.root ?? '',
        target.store ?? '',
    ].join('\u0000');
}
/** Stable operation key under which a pre-execute decision is prepared. */
export function preExecuteOperationKeyOf(workspaceKey, sessionId, execName, exec, command, shellWorkdir) {
    const operation = command !== undefined
        ? `${shellWorkdir ?? ''}\u0000${command}`
        : (() => {
            try {
                return JSON.stringify(exec.arguments ?? null);
            }
            catch {
                return String(exec.callId ?? execName);
            }
        })();
    return `${workspaceKey}\u0000${sessionId}\u0000${execName}\u0000${operation}`;
}
/** Fingerprint of one protected tool call's exact operation inputs. */
export function protectedExecFingerprintOf(workspaceKey, exec, command) {
    let args = '';
    try {
        args = JSON.stringify(exec.arguments ?? null) ?? '';
    }
    catch {
        args = String(exec.callId ?? exec.name);
    }
    return createHash('sha256')
        .update(`${workspaceKey}\u0000${exec.name}\u0000${command ?? ''}\u0000${args}`)
        .digest('hex');
}
