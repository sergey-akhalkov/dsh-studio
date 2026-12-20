import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const DOMAIN = 'workflows/runtime/owner-intake/v1';
const VERSION = 1;
const HEX_SIGNATURE = /^[a-f0-9]{64}$/u;
const OWNER_FILE = 'owner.json';
const SLEEP = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
/** Signed retry metadata plus the owner input needed to replay a pending attempt. */
export function ownerIntakeStateFile(workspace) {
    return join(workspace, '.dsh', 'workflows', 'runtime', 'owner-intake', 'state.json');
}
export class OwnerIntakeFileStorage {
    workspaceId;
    file;
    ownerDir;
    key;
    payloads = new Map();
    ownerToken;
    ownershipLost = false;
    tail = Promise.resolve();
    constructor(options) {
        if (!boundedText(options.workspaceId) ||
            typeof options.file !== 'string' ||
            options.file === '') {
            throw new TypeError('owner-intake storage needs a bounded workspaceId and file');
        }
        this.workspaceId = options.workspaceId;
        this.file = options.file;
        this.ownerDir = `${options.file}.owner`;
        this.key = options.key;
    }
    remember(eventId, payload) {
        if (!boundedText(eventId))
            throw new TypeError('owner-intake eventId must be a bounded string');
        this.payloads.set(eventId, payload);
    }
    payloadOf(eventId) {
        return this.payloads.get(eventId);
    }
    forget(eventId) {
        this.payloads.delete(eventId);
    }
    load() {
        return this.serialize(() => this.loadLocked());
    }
    async loadLocked() {
        await this.ensureOwnership();
        const key = await this.resolveKey();
        let content;
        try {
            content = await readFile(this.file, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return [];
            throw error;
        }
        let raw;
        try {
            raw = JSON.parse(content);
        }
        catch (error) {
            throw new Error('owner-intake state is not valid JSON', { cause: error });
        }
        if (!isPlainRecord(raw) ||
            !hasExactKeys(raw, ['v', 'workspaceId', 'records', 'payloads', 'hmac']) ||
            raw.v !== VERSION ||
            raw.workspaceId !== this.workspaceId ||
            !Array.isArray(raw.records) ||
            !isPlainRecord(raw.payloads) ||
            !this.verify(key, raw)) {
            throw new Error('owner-intake state failed integrity validation');
        }
        const next = new Map();
        for (const [eventId, payload] of Object.entries(raw.payloads)) {
            if (!boundedText(eventId) || !isPlainRecord(payload)) {
                throw new Error('owner-intake state carries an invalid payload');
            }
            next.set(eventId, payload);
        }
        // A remember() may arrive while the file load is in flight; keep it over loaded data.
        for (const [eventId, payload] of this.payloads)
            next.set(eventId, payload);
        this.payloads = next;
        return raw.records;
    }
    save(records) {
        return this.serialize(() => this.saveLocked(records));
    }
    async saveLocked(records) {
        if (this.ownerToken === undefined) {
            if (this.ownershipLost) {
                throw new Error('owner-intake storage no longer owns the workspace queue');
            }
            await this.ensureOwnership();
        }
        if ((await this.readOwner())?.token !== this.ownerToken) {
            this.ownerToken = undefined;
            this.ownershipLost = true;
            throw new Error('owner-intake storage no longer owns the workspace queue');
        }
        const key = await this.resolveKey();
        const ids = new Set(records.map((record) => record.eventId));
        const payloads = {};
        for (const [eventId, payload] of this.payloads) {
            if (ids.has(eventId))
                payloads[eventId] = payload;
        }
        const signed = {
            v: VERSION,
            workspaceId: this.workspaceId,
            records,
            payloads,
        };
        const document = {
            ...signed,
            hmac: createHmac('sha256', key)
                .update(`${DOMAIN}\n${canonicalJson(signed)}`)
                .digest('hex'),
        };
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        const temporary = `${this.file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        const handle = await open(temporary, 'wx', 0o600);
        try {
            await handle.writeFile(`${JSON.stringify(document)}\n`, 'utf8');
            await handle.sync();
        }
        catch (error) {
            await handle.close().catch(() => undefined);
            await unlink(temporary).catch(() => undefined);
            throw error;
        }
        try {
            await handle.close();
            await this.renameWithRetry(temporary, this.file);
        }
        catch (error) {
            await unlink(temporary).catch(() => undefined);
            throw error;
        }
    }
    /** Releases the workspace queue ownership; safe to call more than once. */
    release() {
        return this.serialize(async () => {
            const token = this.ownerToken;
            this.ownerToken = undefined;
            if (token === undefined)
                return;
            if ((await this.readOwner())?.token !== token)
                return;
            const stale = `${this.ownerDir}.released.${randomUUID()}`;
            try {
                await rename(this.ownerDir, stale);
            }
            catch {
                return;
            }
            await rm(stale, { recursive: true, force: true }).catch(() => undefined);
        });
    }
    serialize(work) {
        const run = this.tail.then(work, work);
        this.tail = run.then(() => undefined, () => undefined);
        return run;
    }
    async ensureOwnership() {
        if (this.ownerToken !== undefined && (await this.readOwner())?.token === this.ownerToken) {
            return;
        }
        this.ownerToken = undefined;
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        const token = `${String(process.pid)}-${randomUUID()}`;
        const staged = `${this.ownerDir}.staged.${token}`;
        await mkdir(staged, { recursive: true, mode: 0o700 });
        try {
            await writeFile(join(staged, OWNER_FILE), `${JSON.stringify({ token, pid: process.pid, at: Date.now() })}\n`, { encoding: 'utf8', mode: 0o600 });
            for (let attempt = 0; attempt < 20; attempt += 1) {
                try {
                    await rename(staged, this.ownerDir);
                    this.ownerToken = token;
                    return;
                }
                catch (error) {
                    const code = error.code;
                    if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM' && code !== 'EACCES') {
                        throw error;
                    }
                    const owner = await this.readOwner();
                    if (owner === undefined) {
                        throw new Error('owner-intake queue ownership record is unreadable');
                    }
                    if (owner.pid === process.pid) {
                        // One host instance owns a workspace queue; a same-process replacement takes over.
                    }
                    else if (processAlive(owner.pid)) {
                        throw new Error('owner-intake queue is owned by another live host process');
                    }
                    const stale = `${this.ownerDir}.stale.${randomUUID()}`;
                    try {
                        await rename(this.ownerDir, stale);
                        await rm(stale, { recursive: true, force: true }).catch(() => undefined);
                    }
                    catch (reclaimError) {
                        if (reclaimError.code !== 'ENOENT') {
                            await SLEEP(5);
                        }
                    }
                }
            }
            throw new Error('owner-intake queue ownership could not be acquired');
        }
        finally {
            await rm(staged, { recursive: true, force: true }).catch(() => undefined);
        }
    }
    async readOwner() {
        let raw;
        try {
            raw = JSON.parse(await readFile(join(this.ownerDir, OWNER_FILE), 'utf8'));
        }
        catch {
            return undefined;
        }
        if (!isPlainRecord(raw) || typeof raw.token !== 'string' || raw.token.length === 0) {
            return undefined;
        }
        if (typeof raw.pid !== 'number' || !Number.isSafeInteger(raw.pid) || raw.pid <= 0) {
            return undefined;
        }
        return { token: raw.token, pid: raw.pid };
    }
    async renameWithRetry(from, to) {
        for (let attempt = 0;; attempt += 1) {
            try {
                await rename(from, to);
                return;
            }
            catch (error) {
                const code = error.code;
                if (attempt >= 9 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
                    throw error;
                }
                await SLEEP(5);
            }
        }
    }
    async resolveKey() {
        const key = await this.key();
        if (!Buffer.isBuffer(key) || key.length < 32) {
            throw new Error('owner-intake storage key is unavailable');
        }
        return key;
    }
    verify(key, document) {
        if (typeof document.hmac !== 'string' || !HEX_SIGNATURE.test(document.hmac))
            return false;
        const signed = {
            v: document.v,
            workspaceId: document.workspaceId,
            records: document.records,
            payloads: document.payloads,
        };
        const expected = createHmac('sha256', key)
            .update(`${DOMAIN}\n${canonicalJson(signed)}`)
            .digest();
        const actual = Buffer.from(document.hmac, 'hex');
        return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
}
function canonicalJson(value) {
    if (value === null || typeof value !== 'object')
        return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value))
        return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
    const entries = Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
        .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
        .join(',')}}`;
}
function isPlainRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function hasExactKeys(value, keys) {
    return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
function boundedText(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}
function processAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === 'EPERM';
    }
}
