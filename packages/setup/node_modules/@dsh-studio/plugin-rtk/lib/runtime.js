import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { runProcess } from './process.js';
const REPOSITORY = 'rtk-ai/rtk';
const LATEST_RELEASE_URL = `https://github.com/${REPOSITORY}/releases/latest`;
const LATEST_API_URL = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOAD_ROOT = `https://github.com/${REPOSITORY}/releases/download`;
const MAX_CHECKSUMS_BYTES = 512 * 1024;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 10_000;
const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const CHECKSUM_LINE = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i;
/** Cache root for the user-owned RTK runtime and output spills. */
export function defaultCacheDir(env = process.env, platform = process.platform, home = homedir()) {
    if (platform === 'win32') {
        return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'dsh-studio', 'rtk');
    }
    if (platform === 'darwin')
        return join(home, 'Library', 'Caches', 'dsh-studio', 'rtk');
    return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'dsh-studio', 'rtk');
}
/** Archive shipped for this OS/architecture, or undefined when RTK has no asset. */
export function releaseAsset(platform, arch) {
    if (platform === 'win32' && arch === 'x64')
        return 'rtk-x86_64-pc-windows-msvc.zip';
    if (platform === 'darwin' && arch === 'x64')
        return 'rtk-x86_64-apple-darwin.tar.gz';
    if (platform === 'darwin' && arch === 'arm64')
        return 'rtk-aarch64-apple-darwin.tar.gz';
    if (platform === 'linux' && arch === 'x64')
        return 'rtk-x86_64-unknown-linux-musl.tar.gz';
    if (platform === 'linux' && arch === 'arm64')
        return 'rtk-aarch64-unknown-linux-musl.tar.gz';
    return undefined;
}
/** Parse a stable release tag (`v1.4.0`) into its bare version. */
export function stableVersion(tag) {
    const match = STABLE_TAG.exec(tag);
    return match === null ? undefined : `${match[1]}.${match[2]}.${match[3]}`;
}
/** Compare two stable versions without a semver runtime dependency. */
export function compareVersions(left, right) {
    const a = left.split('.').map(Number);
    const b = right.split('.').map(Number);
    for (let index = 0; index < 3; index++) {
        const delta = (a[index] ?? 0) - (b[index] ?? 0);
        if (delta !== 0)
            return delta;
    }
    return 0;
}
/** Read the expected sha256 of an exact archive from RTK's checksums.txt. */
export function checksumFor(checksums, assetName) {
    for (const line of checksums.split(/\r?\n/u)) {
        const match = CHECKSUM_LINE.exec(line.trim());
        if (match?.[2] === assetName)
            return match[1]?.toLowerCase();
    }
    return undefined;
}
function safeEntryPath(name) {
    const normalized = name.replaceAll('\\', '/');
    return (!normalized.startsWith('/') &&
        !/^[a-z]:\//iu.test(normalized) &&
        !normalized.split('/').includes('..'));
}
function extractTarGz(archive, binaryName) {
    const tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
    const decode = new TextDecoder();
    let offset = 0;
    while (offset + 512 <= tar.length) {
        const header = tar.subarray(offset, offset + 512);
        const entryName = decode.decode(header.subarray(0, 100)).replace(/\0.*$/u, '');
        const prefix = decode.decode(header.subarray(345, 500)).replace(/\0.*$/u, '');
        const name = prefix === '' ? entryName : `${prefix}/${entryName}`;
        const sizeText = decode.decode(header.subarray(124, 136)).replace(/\0.*$/u, '').trim();
        const size = Number.parseInt(sizeText === '' ? '0' : sizeText, 8);
        const type = String.fromCharCode(header[156] ?? 0);
        const dataStart = offset + 512;
        if (!Number.isFinite(size) || size < 0 || dataStart + size > tar.length)
            return undefined;
        if ((type === '0' || type === '\0') && safeEntryPath(name) && basename(name) === binaryName) {
            return tar.slice(dataStart, dataStart + size);
        }
        offset = dataStart + Math.ceil(size / 512) * 512;
    }
    return undefined;
}
/** Extract only the RTK executable from the verified official archive. */
export function extractRuntimeArchive(assetName, archive) {
    const binaryName = assetName.endsWith('.zip') ? 'rtk.exe' : 'rtk';
    if (assetName.endsWith('.zip')) {
        const entries = unzipSync(archive, {
            filter: (file) => {
                if (!safeEntryPath(file.name) || basename(file.name) !== binaryName)
                    return false;
                if (file.originalSize > MAX_UNPACKED_BYTES)
                    throw new Error('RTK executable exceeds its size limit');
                return true;
            },
        });
        for (const [name, bytes] of Object.entries(entries)) {
            if (safeEntryPath(name) && basename(name) === binaryName)
                return bytes;
        }
    }
    else if (assetName.endsWith('.tar.gz')) {
        const bytes = extractTarGz(archive, binaryName);
        if (bytes !== undefined)
            return bytes;
    }
    throw new Error(`RTK archive does not contain ${binaryName}`);
}
function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}
async function fetchBytes(fetchImpl, url, limitBytes) {
    const response = await fetchImpl(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { 'user-agent': 'dsh-studio-rtk' },
    });
    if (!response.ok)
        throw new Error(`RTK release request returned HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > limitBytes)
        throw new Error('RTK release response exceeds its size limit');
    if (response.body === null)
        return new Uint8Array(await response.arrayBuffer());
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
            throw new Error('RTK release response exceeds its size limit');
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
function tagFrom(value) {
    if (value === null || value === undefined)
        return undefined;
    const match = /\/releases\/tag\/([^/?#]+)/u.exec(value);
    return match?.[1];
}
async function latestReleaseTag(fetchImpl) {
    const headers = { 'user-agent': 'dsh-studio-rtk' };
    try {
        const response = await fetchImpl(LATEST_RELEASE_URL, {
            redirect: 'manual',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers,
        });
        const fromRedirect = tagFrom(response.headers.get('location')) ?? tagFrom(response.url);
        if (fromRedirect !== undefined)
            return fromRedirect;
    }
    catch {
        // Fall through to the REST lookup; both requests are best-effort and bounded by fetch callers.
    }
    const response = await fetchImpl(LATEST_API_URL, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { ...headers, accept: 'application/vnd.github+json' },
    });
    if (!response.ok)
        throw new Error(`RTK latest-release lookup returned HTTP ${response.status}`);
    const document = (await response.json());
    if (typeof document.tag_name !== 'string')
        throw new Error('RTK latest-release lookup returned no tag');
    return document.tag_name;
}
async function probeRuntime(executable, version) {
    const result = await runProcess(executable, ['--version'], {
        timeoutMs: PROBE_TIMEOUT_MS,
        env: { RTK_TELEMETRY_DISABLED: '1' },
    });
    if (result.error !== undefined || result.exitCode !== 0)
        return false;
    const [name, reported] = result.stdout.toString('utf8').trim().split(/\s+/u);
    return name === 'rtk' && reported === version;
}
/**
 * Owns an immutable, checksum-verified RTK copy under the user's cache. The
 * current path is scanned synchronously so compression can use last-good while
 * one background refresh checks for a newer stable release.
 */
export class RtkRuntimeManager {
    root;
    platform;
    arch;
    fetchImpl;
    probe;
    log;
    refreshPromise;
    current;
    constructor(options = {}) {
        this.root = options.cacheDir ?? defaultCacheDir();
        this.platform = options.platform ?? process.platform;
        this.arch = options.arch ?? process.arch;
        this.fetchImpl = options.fetch ?? fetch;
        this.probe = options.probe ?? probeRuntime;
        this.log = options.log ?? (() => { });
        this.current = this.installedCandidates()[0];
    }
    installedCandidates() {
        const versionsDir = join(this.root, 'versions');
        if (!existsSync(versionsDir))
            return [];
        let entries;
        try {
            entries = readdirSync(versionsDir, { withFileTypes: true })
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name)
                .filter((name) => stableVersion(`v${name}`) !== undefined)
                .sort((left, right) => compareVersions(right, left));
        }
        catch {
            return [];
        }
        const candidates = [];
        for (const version of entries) {
            const candidate = join(versionsDir, version, this.binaryName());
            if (existsSync(candidate))
                candidates.push(candidate);
        }
        return candidates;
    }
    binaryName() {
        return this.platform === 'win32' ? 'rtk.exe' : 'rtk';
    }
    versionOf(executable) {
        return stableVersion(`v${basename(dirname(executable))}`);
    }
    async isUsable(executable) {
        const version = this.versionOf(executable);
        if (version === undefined)
            return false;
        try {
            return await this.probe(executable, version);
        }
        catch {
            return false;
        }
    }
    async verifyInstalled() {
        for (const candidate of this.installedCandidates()) {
            if (await this.isUsable(candidate)) {
                this.current = candidate;
                return candidate;
            }
        }
        this.current = undefined;
        return undefined;
    }
    /** Verify cached copies without checking the network; returns the best usable path. */
    async validate() {
        return this.verifyInstalled();
    }
    /** Check once for a newer stable release; concurrent callers share one run. */
    refresh() {
        this.refreshPromise ??= this.doRefresh().finally(() => {
            this.refreshPromise = undefined;
        });
        return this.refreshPromise;
    }
    async doRefresh() {
        try {
            const ready = await this.verifyInstalled();
            const assetName = releaseAsset(this.platform, this.arch);
            if (assetName === undefined)
                return ready;
            const tag = await latestReleaseTag(this.fetchImpl);
            const version = stableVersion(tag);
            if (version === undefined)
                return ready;
            const currentVersion = ready === undefined ? undefined : this.versionOf(ready);
            if (currentVersion !== undefined && compareVersions(version, currentVersion) <= 0)
                return ready;
            const checksums = Buffer.from(await fetchBytes(this.fetchImpl, `${DOWNLOAD_ROOT}/${tag}/checksums.txt`, MAX_CHECKSUMS_BYTES)).toString('utf8');
            const expected = checksumFor(checksums, assetName);
            if (expected === undefined)
                throw new Error(`RTK checksums do not list ${assetName}`);
            const archive = await fetchBytes(this.fetchImpl, `${DOWNLOAD_ROOT}/${tag}/${assetName}`, MAX_ARCHIVE_BYTES);
            if (sha256(archive) !== expected)
                throw new Error('RTK archive checksum mismatch');
            const binary = extractRuntimeArchive(assetName, archive);
            const stagingRoot = join(this.root, 'staging');
            const versionsDir = join(this.root, 'versions');
            await mkdir(stagingRoot, { recursive: true });
            await mkdir(versionsDir, { recursive: true });
            const staging = await mkdtemp(join(stagingRoot, `${version}-`));
            try {
                const stagedBinary = join(staging, this.binaryName());
                await writeFile(stagedBinary, binary, { mode: 0o755 });
                if (this.platform !== 'win32')
                    await chmod(stagedBinary, 0o755);
                if (!(await this.probe(stagedBinary, version)))
                    throw new Error('RTK candidate failed its version probe');
                const finalDir = join(versionsDir, version);
                const destination = join(finalDir, this.binaryName());
                try {
                    await rename(staging, finalDir);
                }
                catch (error) {
                    if (!existsSync(finalDir))
                        throw error;
                    if (await this.isUsable(destination)) {
                        // Another DSH host installed the same immutable version first.
                        await rm(staging, { recursive: true, force: true });
                    }
                    else {
                        // A damaged version directory must not suppress repair.
                        await rm(finalDir, { recursive: true, force: true });
                        await rename(staging, finalDir);
                    }
                }
                if (await this.isUsable(destination)) {
                    this.current = destination;
                    return destination;
                }
                throw new Error('RTK candidate failed its post-publish probe');
            }
            catch (error) {
                await rm(staging, { recursive: true, force: true }).catch(() => { });
                throw error;
            }
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.log(`RTK runtime update failed: ${message}`);
            return this.current;
        }
    }
}
