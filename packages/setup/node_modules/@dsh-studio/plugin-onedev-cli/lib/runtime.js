import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile, } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { probeTod } from './process.js';
import { redactSecrets } from './redact.js';
import { TodError } from './types.js';
import { binaryName, compareVersions, siteFor, stableVersion } from './version.js';
const TAGS_URL = 'https://code.onedev.io/~api/repositories/1076/tags';
const PUBLIC_SITE_ROOT = 'https://code.onedev.io/onedev/tod/~sites/public';
const FETCH_TIMEOUT_MS = 60_000;
const MAX_TAGS_BYTES = 512 * 1024;
const MAX_CHECKSUM_BYTES = 1024;
export const MAX_BINARY_BYTES = 128 * 1024 * 1024;
const LOCK_STALE_MS = 10 * 60 * 1000;
const LOCK_RETRY_MS = 100;
const LOCK_TIMEOUT_MS = 30_000;
const HOUR_MS = 60 * 60 * 1000;
/** Per-user cache for the verified tod runtime. */
export function defaultCacheDir(env = process.env, platform = process.platform, home = homedir()) {
    if (platform === 'win32')
        return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'dsh-studio', 'onedev-cli');
    if (platform === 'darwin')
        return join(home, 'Library', 'Caches', 'dsh-studio', 'onedev-cli');
    return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'dsh-studio', 'onedev-cli');
}
/** Extract the SHA-256 digest from an official tod `<binary>.sha256` body. */
export function checksumFrom(text) {
    for (const line of text.split(/\r?\n/u)) {
        const match = /^\s*([0-9a-f]{64})(?:\s+\*?(\S+))?\s*$/iu.exec(line);
        if (match?.[1] !== undefined)
            return match[1].toLowerCase();
    }
    return undefined;
}
/** Delay for the next scheduled check, with jitter and bounded backoff. */
export function scheduledDelayMs(refreshMs, failures, random = Math.random()) {
    const sample = Math.min(1, Math.max(0, random));
    if (failures <= 0)
        return Math.round(refreshMs * (0.9 + 0.2 * sample));
    const exponential = Math.min(refreshMs * 2 ** Math.min(failures - 1, 10), 24 * HOUR_MS);
    return Math.round(Math.min(exponential, 24 * HOUR_MS) * (0.9 + 0.1 * sample));
}
async function writeJsonAtomic(file, value) {
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    try {
        await rename(temporary, file);
    }
    catch (error) {
        await rm(temporary, { force: true }).catch(() => { });
        throw error;
    }
}
async function readJson(file) {
    try {
        return JSON.parse(await readFile(file, 'utf8'));
    }
    catch {
        return undefined;
    }
}
function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}
function withFetchTimeout(signal) {
    return AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
}
async function fetchBytes(fetchImpl, url, limitBytes, signal) {
    const response = await fetchImpl(url, {
        redirect: 'follow',
        signal: withFetchTimeout(signal),
        headers: { 'user-agent': 'dsh-studio-onedev-cli' },
    });
    if (!response.ok)
        throw new Error(`OneDev tod request returned HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > limitBytes)
        throw new Error('OneDev tod response exceeds its size limit');
    if (response.body === null) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > limitBytes)
            throw new Error('OneDev tod response exceeds its size limit');
        return bytes;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done)
            break;
        total += value.byteLength;
        if (total > limitBytes) {
            await reader.cancel();
            throw new Error('OneDev tod response exceeds its size limit');
        }
        chunks.push(value);
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return result;
}
async function latestStableVersion(fetchImpl, signal) {
    const bytes = await fetchBytes(fetchImpl, TAGS_URL, MAX_TAGS_BYTES, signal);
    let document;
    try {
        document = JSON.parse(Buffer.from(bytes).toString('utf8'));
    }
    catch {
        throw new Error('OneDev tod tag response is not valid JSON');
    }
    if (!Array.isArray(document))
        throw new Error('OneDev tod tag response is not an array');
    let newest;
    for (const tag of document) {
        if (typeof tag !== 'string')
            continue;
        const version = stableVersion(tag);
        if (version === undefined)
            continue;
        if (newest === undefined || compareVersions(version, newest) > 0)
            newest = version;
    }
    if (newest === undefined)
        throw new Error('OneDev tod has no stable release tags');
    return newest;
}
function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === 'EPERM';
    }
}
function abortableWait(ms, signal) {
    return new Promise((resolveWait, rejectWait) => {
        const abort = () => {
            clearTimeout(timer);
            rejectWait(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', abort);
            resolveWait();
        }, ms);
        timer.unref();
        if (signal.aborted)
            abort();
        else
            signal.addEventListener('abort', abort, { once: true });
    });
}
/**
 * Owns immutable, checksum-verified tod versions under the user's cache.
 * Verification, atomic activation, retention, and cross-process locking keep the
 * last working version available while a newer stable release is downloaded.
 */
export class TodRuntimeManager {
    root;
    #platform;
    #arch;
    #fetch;
    #probe;
    #credentials;
    #log;
    #now;
    #random;
    #lockTimeoutMs;
    #lockStaleMs;
    #lockRetryMs;
    #removeDirectory;
    #lifecycle = new AbortController();
    #validated = false;
    #validatePromise;
    #refreshPromise;
    #autoPromise;
    #timer;
    #onChange;
    #disposed = false;
    #failures = 0;
    #leaseToken = randomUUID();
    #leasedVersion;
    current;
    currentVersion;
    constructor(options = {}) {
        this.root = options.cacheDir ?? defaultCacheDir();
        this.#platform = options.platform ?? process.platform;
        this.#arch = options.arch ?? process.arch;
        this.#fetch = options.fetch ?? fetch;
        this.#credentials = options.credentials;
        this.#probe =
            options.probe ??
                (async (executable, version) => probeTod(executable, version, { credentials: await this.#credentials?.() }));
        this.#log = options.log ?? (() => { });
        this.#now = options.now ?? Date.now;
        this.#random = options.random ?? Math.random;
        this.#lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
        this.#lockStaleMs = options.lockStaleMs ?? LOCK_STALE_MS;
        this.#lockRetryMs = options.lockRetryMs ?? LOCK_RETRY_MS;
        this.#removeDirectory =
            options.removeDirectory ?? ((directory) => rm(directory, { recursive: true, force: true }));
        const initialVersion = this.#readActiveVersion() ?? this.#versions()[0];
        if (initialVersion !== undefined)
            this.#setCurrent(this.#pathFor(initialVersion), initialVersion);
    }
    get disposed() {
        return this.#disposed;
    }
    /** Receive the selected managed executable whenever it changes. */
    setOnChange(listener) {
        this.#onChange = listener;
    }
    #binaryName() {
        return binaryName(this.#platform);
    }
    #versionsDir() {
        return join(this.root, 'versions');
    }
    #pathFor(version) {
        return join(this.#versionsDir(), version, this.#binaryName());
    }
    #activeFile() {
        return join(this.root, 'active.json');
    }
    #stateFile() {
        return join(this.root, 'state.json');
    }
    #lockFile() {
        return join(this.root, 'runtime.lock');
    }
    #leasesDir() {
        return join(this.root, 'leases');
    }
    #leaseFile() {
        return join(this.#leasesDir(), `${this.#leaseToken}.json`);
    }
    async #syncLease(version) {
        if (this.#disposed || version === undefined) {
            await this.#removeLease();
            return;
        }
        if (this.#leasedVersion === version && existsSync(this.#leaseFile()))
            return;
        try {
            await writeJsonAtomic(this.#leaseFile(), {
                token: this.#leaseToken,
                version,
                pid: process.pid,
                createdAt: this.#now(),
            });
            this.#leasedVersion = version;
        }
        catch (error) {
            this.#log(`OneDev CLI version lease update failed: ${redactSecrets(String(error))}`);
        }
    }
    async #removeLease() {
        this.#leasedVersion = undefined;
        await rm(this.#leaseFile(), { force: true }).catch(() => { });
    }
    #readActiveVersion() {
        try {
            const document = JSON.parse(readFileSync(this.#activeFile(), 'utf8'));
            return typeof document.version === 'string' &&
                stableVersion(`v${document.version}`) !== undefined
                ? document.version
                : undefined;
        }
        catch {
            return undefined;
        }
    }
    #versions() {
        try {
            return readdirSync(this.#versionsDir(), { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && stableVersion(`v${entry.name}`) !== undefined)
                .map((entry) => entry.name)
                .sort((left, right) => compareVersions(right, left));
        }
        catch {
            return [];
        }
    }
    #candidates() {
        const versions = this.#versions();
        const active = this.#readActiveVersion();
        const ordered = active !== undefined && versions.includes(active)
            ? [active, ...versions.filter((version) => version !== active)]
            : versions;
        return ordered.map((version) => this.#pathFor(version)).filter((path) => existsSync(path));
    }
    #setCurrent(executable, version) {
        if (this.current === executable) {
            this.currentVersion = version;
            return;
        }
        this.current = executable;
        this.currentVersion = version;
        try {
            this.#onChange?.(executable);
        }
        catch (error) {
            this.#log(`OneDev CLI runtime selection callback failed: ${redactSecrets(String(error))}`);
        }
    }
    #versionOf(executable) {
        return stableVersion(`v${basename(dirname(executable))}`);
    }
    async #isUsable(executable, version) {
        try {
            return await this.#probe(executable, version);
        }
        catch {
            return false;
        }
    }
    async #verifyInstalled() {
        for (const candidate of this.#candidates()) {
            const version = this.#versionOf(candidate);
            if (version !== undefined && (await this.#isUsable(candidate, version))) {
                const previousActive = this.#readActiveVersion();
                this.#setCurrent(candidate, version);
                if (previousActive !== version)
                    await this.#writeActive(version).catch(() => { });
                return candidate;
            }
        }
        this.#setCurrent(undefined, undefined);
        return undefined;
    }
    /** Verify cached copies without touching the network. */
    validate() {
        if (this.#disposed)
            return Promise.resolve(this.current);
        if (this.#validated && this.current !== undefined && existsSync(this.current)) {
            return this.#syncLease(this.currentVersion).then(() => this.current);
        }
        this.#validatePromise ??= this.#verifyInstalled()
            .then(async (ready) => {
            this.#validated = true;
            await this.#syncLease(this.currentVersion);
            return ready;
        })
            .finally(() => {
            this.#validatePromise = undefined;
        });
        return this.#validatePromise;
    }
    /** Read persisted freshness and the last sanitized update error. */
    async readState() {
        return (await readJson(this.#stateFile())) ?? {};
    }
    async #updateState(patch) {
        const next = { ...(await this.readState()) };
        for (const [key, value] of Object.entries(patch)) {
            if (value === undefined)
                delete next[key];
            else
                next[key] = value;
        }
        await writeJsonAtomic(this.#stateFile(), next);
    }
    async #writeActive(version) {
        await writeJsonAtomic(this.#activeFile(), { version });
    }
    /** Freshness at the given instant; a missing success timestamp is stale. */
    async freshness(refreshHours, nowMs = this.#now()) {
        const state = await this.readState();
        const interval = refreshHours * HOUR_MS;
        const lastSuccess = state.lastSuccessfulCheckAt === undefined
            ? undefined
            : Date.parse(state.lastSuccessfulCheckAt);
        const stale = lastSuccess === undefined || !Number.isFinite(lastSuccess) || nowMs - lastSuccess >= interval;
        return {
            ...(state.lastCheckedAt === undefined ? {} : { lastCheckedAt: state.lastCheckedAt }),
            ...(state.lastSuccessfulCheckAt === undefined
                ? {}
                : { lastSuccessfulCheckAt: state.lastSuccessfulCheckAt }),
            stale,
            refreshHours,
            ...(state.lastError === undefined ? {} : { error: state.lastError }),
        };
    }
    async #needsRefresh(refreshHours) {
        if (this.current === undefined)
            return true;
        return (await this.freshness(refreshHours)).stale;
    }
    async #acquireLock(signal) {
        await mkdir(this.root, { recursive: true });
        const lockFile = this.#lockFile();
        const deadline = this.#now() + this.#lockTimeoutMs;
        const token = randomUUID();
        while (true) {
            signal.throwIfAborted();
            try {
                const handle = await open(lockFile, 'wx');
                const owner = { pid: process.pid, token, createdAt: this.#now() };
                try {
                    await handle.writeFile(`${JSON.stringify(owner)}\n`, 'utf8');
                }
                finally {
                    await handle.close();
                }
                return async () => {
                    try {
                        const current = JSON.parse(await readFile(lockFile, 'utf8'));
                        if (current.token === token)
                            await rm(lockFile, { force: true });
                    }
                    catch {
                        // The lock was removed or replaced by another owner.
                    }
                };
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
                let stale = false;
                try {
                    const info = await stat(lockFile);
                    const owner = JSON.parse(await readFile(lockFile, 'utf8'));
                    const age = this.#now() - (typeof owner.createdAt === 'number' ? owner.createdAt : info.mtimeMs);
                    stale =
                        age > this.#lockStaleMs && (typeof owner.pid !== 'number' || !processAlive(owner.pid));
                }
                catch {
                    try {
                        const info = await stat(lockFile);
                        stale = this.#now() - info.mtimeMs > this.#lockStaleMs;
                    }
                    catch {
                        continue;
                    }
                }
                if (stale) {
                    await rm(lockFile, { force: true }).catch(() => { });
                    continue;
                }
                if (this.#now() >= deadline)
                    throw new TodError('timed out waiting for the OneDev CLI runtime cache lock', 'TOD_LOCK_TIMEOUT');
                await abortableWait(this.#lockRetryMs, signal);
            }
        }
    }
    #liveLeaseVersions() {
        const live = new Set();
        const deadFiles = [];
        let entries;
        try {
            entries = readdirSync(this.#leasesDir());
        }
        catch {
            return { live, deadFiles };
        }
        for (const file of entries) {
            if (!file.endsWith('.json'))
                continue;
            try {
                const lease = JSON.parse(readFileSync(join(this.#leasesDir(), file), 'utf8'));
                if (typeof lease.pid === 'number' &&
                    Number.isInteger(lease.pid) &&
                    lease.pid > 0 &&
                    typeof lease.version === 'string' &&
                    stableVersion(`v${lease.version}`) !== undefined &&
                    typeof lease.token === 'string' &&
                    processAlive(lease.pid)) {
                    live.add(lease.version);
                }
                else {
                    deadFiles.push(file);
                }
            }
            catch {
                deadFiles.push(file);
            }
        }
        return { live, deadFiles };
    }
    async #cleanupVersions(activeVersion, previousVersion) {
        const versions = this.#versions();
        const keep = new Set();
        if (versions.includes(activeVersion))
            keep.add(activeVersion);
        if (previousVersion !== undefined && versions.includes(previousVersion))
            keep.add(previousVersion);
        const leases = this.#liveLeaseVersions();
        for (const version of leases.live)
            if (versions.includes(version))
                keep.add(version);
        for (const file of leases.deadFiles) {
            await rm(join(this.#leasesDir(), file), { force: true }).catch(() => { });
        }
        for (const version of versions) {
            if (keep.size >= 2)
                break;
            keep.add(version);
        }
        for (const version of versions) {
            if (keep.has(version))
                continue;
            try {
                await this.#removeDirectory(join(this.#versionsDir(), version));
            }
            catch (error) {
                this.#log(`deferred removal of OneDev CLI ${version}: ${redactSecrets(String(error))}`);
            }
        }
    }
    /**
     * Check once for a newer stable release. Concurrent callers share one run;
     * failures preserve the working runtime and update sanitized state.
     */
    refresh() {
        if (this.#disposed)
            return Promise.resolve(this.current);
        this.#refreshPromise ??= this.#doRefresh(this.#lifecycle.signal).finally(() => {
            this.#refreshPromise = undefined;
        });
        return this.#refreshPromise;
    }
    async #doRefresh(signal) {
        let ready = this.current;
        let staging;
        let release;
        try {
            ready = await this.validate();
            const version = await latestStableVersion(this.#fetch, signal);
            if (this.currentVersion !== undefined && compareVersions(version, this.currentVersion) <= 0) {
                await this.#updateState({
                    lastCheckedAt: new Date(this.#now()).toISOString(),
                    lastSuccessfulCheckAt: new Date(this.#now()).toISOString(),
                    activeVersion: this.currentVersion,
                    lastError: undefined,
                });
                this.#failures = 0;
                return ready;
            }
            const site = siteFor(this.#platform, this.#arch);
            if (site === undefined)
                throw new Error(`OneDev tod has no supported binary for ${this.#platform}/${this.#arch}`);
            release = await this.#acquireLock(signal);
            const state = await this.readState();
            if (state.activeVersion !== undefined &&
                state.activeVersion === version &&
                this.currentVersion === version) {
                return ready;
            }
            const base = `${PUBLIC_SITE_ROOT}/${site.directory}`;
            const binaryUrl = `${base}/${site.binary}`;
            const checksumText = Buffer.from(await fetchBytes(this.#fetch, `${binaryUrl}.sha256`, MAX_CHECKSUM_BYTES, signal)).toString('utf8');
            const expected = checksumFrom(checksumText);
            if (expected === undefined)
                throw new Error('OneDev tod checksum response does not contain a SHA-256 digest');
            const binary = await fetchBytes(this.#fetch, binaryUrl, MAX_BINARY_BYTES, signal);
            if (sha256(binary) !== expected)
                throw new Error('OneDev tod binary checksum mismatch');
            const stagingRoot = join(this.root, 'staging');
            await rm(stagingRoot, { recursive: true, force: true }).catch(() => { });
            await mkdir(stagingRoot, { recursive: true });
            await mkdir(this.#versionsDir(), { recursive: true });
            staging = await mkdtemp(join(stagingRoot, `${version}-`));
            const stagedBinary = join(staging, this.#binaryName());
            await writeFile(stagedBinary, binary, { mode: 0o755 });
            if (this.#platform !== 'win32')
                await chmod(stagedBinary, 0o755);
            if (!(await this.#isUsable(stagedBinary, version)))
                throw new Error('OneDev tod candidate failed its version probe');
            const finalDir = join(this.#versionsDir(), version);
            const destination = join(finalDir, this.#binaryName());
            if (existsSync(destination)) {
                if (!(await this.#isUsable(destination, version))) {
                    await rm(finalDir, { recursive: true, force: true });
                    await rename(staging, finalDir);
                }
                else {
                    await rm(staging, { recursive: true, force: true });
                }
            }
            else {
                try {
                    await rename(staging, finalDir);
                }
                catch (error) {
                    if (!existsSync(destination) || !(await this.#isUsable(destination, version)))
                        throw error;
                    await rm(staging, { recursive: true, force: true });
                }
            }
            staging = undefined;
            if (!(await this.#isUsable(destination, version)))
                throw new Error('OneDev tod candidate failed its post-publish probe');
            this.#validated = true;
            this.#setCurrent(destination, version);
            await this.#writeActive(version);
            await this.#syncLease(version);
            await this.#updateState({
                lastCheckedAt: new Date(this.#now()).toISOString(),
                lastSuccessfulCheckAt: new Date(this.#now()).toISOString(),
                activeVersion: version,
                previousVersion: ready === undefined ? undefined : this.#versionOf(ready),
                lastError: undefined,
            });
            await this.#cleanupVersions(version, ready === undefined ? undefined : this.#versionOf(ready));
            this.#failures = 0;
            return destination;
        }
        catch (error) {
            if (staging !== undefined)
                await rm(staging, { recursive: true, force: true }).catch(() => { });
            if (!this.#disposed && !signal.aborted) {
                const message = redactSecrets(error instanceof Error ? error.message : String(error));
                this.#log(`OneDev CLI runtime update failed: ${message}`);
                this.#failures += 1;
                await this.#updateState({
                    lastCheckedAt: new Date(this.#now()).toISOString(),
                    lastError: message,
                }).catch(() => { });
            }
            return this.current;
        }
        finally {
            await release?.();
        }
    }
    /**
     * Start background refresh when permitted. Installation happens only when no
     * managed copy exists; updates happen only when one exists. Timers are unref'd.
     */
    startAuto(options) {
        if (this.#timer !== undefined)
            clearTimeout(this.#timer);
        this.#timer = undefined;
        const run = async () => {
            if (this.#disposed)
                return;
            await this.validate();
            const managed = this.current !== undefined;
            const allowed = managed ? options.autoUpdate : options.autoInstall;
            if (!allowed)
                return;
            if (await this.#needsRefresh(options.refreshHours)) {
                await this.refresh();
                if (this.#disposed)
                    return;
            }
            else {
                this.#failures = 0;
            }
            if (this.#disposed)
                return;
            const delay = scheduledDelayMs(options.refreshHours * HOUR_MS, this.#failures, this.#random());
            this.#timer = setTimeout(() => {
                void run();
            }, delay);
            this.#timer.unref();
        };
        this.#autoPromise = run().catch((error) => {
            if (!this.#disposed)
                this.#log(`OneDev CLI refresh scheduler failed: ${redactSecrets(String(error))}`);
        });
    }
    /** Stop timers and abort any in-flight download, keeping installed files. */
    async dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        if (this.#timer !== undefined)
            clearTimeout(this.#timer);
        this.#timer = undefined;
        this.#lifecycle.abort(new Error('OneDev CLI runtime manager disposed'));
        const running = this.#refreshPromise;
        if (running !== undefined)
            await running.catch(() => { });
        const auto = this.#autoPromise;
        if (auto !== undefined)
            await auto;
        const validating = this.#validatePromise;
        if (validating !== undefined)
            await validating.catch(() => { });
        await this.#removeLease();
    }
    /** Whether an executable path belongs to this manager's cache. */
    ownsPath(executable) {
        const root = resolve(this.root);
        const path = resolve(executable);
        return path === root || path.startsWith(`${root}${sep}`);
    }
}
