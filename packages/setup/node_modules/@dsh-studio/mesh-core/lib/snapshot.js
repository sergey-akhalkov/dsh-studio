/** Guards for complete reducer snapshots written by the mesh core. */
export class SnapshotError extends Error {
    code;
    name = 'SnapshotError';
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
const FORBIDDEN_KEY = /^(?:transcript|transcripts|sessionTranscript|helperTranscripts?|attachments?|privateKey|privateKeys|credentials?|sessionLog)$/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
function scan(value, path, seen) {
    if (typeof value === 'string') {
        if (PRIVATE_KEY_PATTERN.test(value)) {
            throw new SnapshotError('unsafe-snapshot', `snapshot contains private key material at ${path}`);
        }
        return;
    }
    if (value === null || typeof value !== 'object')
        return;
    if (seen.has(value)) {
        throw new SnapshotError('unsafe-snapshot', `snapshot state is cyclic at ${path}`);
    }
    seen.add(value);
    if (Array.isArray(value)) {
        for (const [index, item] of value.entries())
            scan(item, `${path}[${index}]`, seen);
        seen.delete(value);
        return;
    }
    for (const [key, item] of Object.entries(value)) {
        if (FORBIDDEN_KEY.test(key)) {
            throw new SnapshotError('unsafe-snapshot', `snapshot contains forbidden field ${key}`);
        }
        scan(item, `${path}.${key}`, seen);
    }
    seen.delete(value);
}
/** Snapshots preserve complete reducer state but never full transcripts, attachments or secrets. */
export function assertSnapshotSafe(state) {
    scan(state, 'state', new WeakSet());
}
