import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { probeGhVersion } from './process.js';
import { GhError } from './types.js';
function pathDelimiter(platform) {
    return platform === 'win32' ? ';' : ':';
}
function quoteForOwnerTerminal(executable, platform) {
    if (platform === 'win32') {
        return /\s/u.test(executable) ? `"${executable.replaceAll('"', '""')}"` : executable;
    }
    return `'${executable.replaceAll("'", "'\\''")}'`;
}
/** Validate a GitHub hostname used in status and login instructions. */
export function validateHostname(hostname) {
    const host = hostname ?? 'github.com';
    if (host.length === 0 ||
        host.length > 253 ||
        !/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$/u.test(host))
        throw new GhError('hostname must be a GitHub hostname without URL syntax or whitespace', 'GH_INVALID_ARGUMENT');
    return host;
}
/** Validate an optional `[HOST/]OWNER/REPO` context value. */
export function validateRepoContext(repo) {
    if (repo.length === 0 ||
        repo.length > 256 ||
        !/^(?:[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repo))
        throw new GhError('repo must use [HOST/]OWNER/REPO syntax', 'GH_INVALID_ARGUMENT');
    return repo;
}
/** Owner-run browser-login command for the selected executable. */
export function loginCommand(executable, hostname = 'github.com', platform = process.platform) {
    const host = validateHostname(hostname);
    return `${quoteForOwnerTerminal(executable, platform)} auth login --hostname ${host} --web --git-protocol https`;
}
/** Resolve the selected gh executable from override, managed cache, then PATH. */
export class GhResolver {
    manager;
    #configured;
    #platform;
    #probeVersion;
    #pathValue;
    #configuredInfo;
    #configuredChecked = false;
    constructor(options) {
        this.manager = options.manager;
        this.#configured = options.configuredExecutable === undefined
            ? undefined
            : resolve(options.configuredExecutable);
        this.#platform = options.platform ?? process.platform;
        this.#probeVersion = options.probeVersion ?? ((executable) => probeGhVersion(executable));
        this.#pathValue = options.pathValue ?? (() => process.env.PATH);
    }
    async #configuredCopy() {
        if (this.#configured === undefined)
            return null;
        if (this.#configuredChecked)
            return this.#configuredInfo ?? null;
        this.#configuredChecked = true;
        const version = await this.#probeVersion(this.#configured);
        if (version === undefined) {
            this.#configuredInfo = undefined;
            return null;
        }
        this.#configuredInfo = { path: this.#configured, version };
        return this.#configuredInfo;
    }
    async #pathCandidate() {
        const pathValue = this.#pathValue() ?? '';
        const entries = pathValue.split(pathDelimiter(this.#platform)).filter((entry) => entry !== '');
        const name = this.#platform === 'win32' ? 'gh.exe' : 'gh';
        for (const entry of entries) {
            const directory = resolve(entry);
            const candidate = join(directory, name);
            if (this.manager.ownsPath(candidate))
                continue;
            try {
                if (!existsSync(candidate) || !statSync(candidate).isFile())
                    continue;
            }
            catch {
                continue;
            }
            const version = await this.#probeVersion(candidate);
            if (version !== undefined)
                return { path: candidate, version };
        }
        return null;
    }
    /** Probe the PATH-discovered copy excluding the plugin's managed cache. */
    async systemCopy() {
        return this.#pathCandidate();
    }
    /** Select and probe the executable used by model-facing tools. */
    async select() {
        if (this.#configured !== undefined) {
            const info = await this.#configuredCopy();
            if (info === null)
                throw new GhError(`configured GitHub CLI executable "${this.#configured}" could not be resolved or probed`, 'GH_UNAVAILABLE');
            return { ...info, source: 'configured' };
        }
        await this.manager.validate();
        if (this.manager.current !== undefined && this.manager.currentVersion !== undefined)
            return { path: this.manager.current, version: this.manager.currentVersion, source: 'managed' };
        const system = await this.#pathCandidate();
        if (system !== null)
            return { ...system, source: 'system' };
        throw new GhError('no usable GitHub CLI executable is available; call gh_status for runtime diagnostics and installation guidance', 'GH_UNAVAILABLE');
    }
    /** Report every discovered copy, the selected copy, and selection failures. */
    async describe(refreshHours, nowMs) {
        await this.manager.validate();
        const configured = await this.#configuredCopy();
        const managed = this.manager.current !== undefined && this.manager.currentVersion !== undefined
            ? { path: this.manager.current, version: this.manager.currentVersion }
            : null;
        const system = await this.#pathCandidate();
        const freshness = await this.manager.freshness(refreshHours, nowMs);
        let selected = null;
        let selectionError;
        if (this.#configured !== undefined) {
            if (configured !== null)
                selected = { ...configured, source: 'configured' };
            else
                selectionError = `configured GitHub CLI executable "${this.#configured}" could not be resolved or probed`;
        }
        else if (managed !== null)
            selected = { ...managed, source: 'managed' };
        else if (system !== null)
            selected = { ...system, source: 'system' };
        else
            selectionError = 'no usable GitHub CLI executable is available';
        return {
            comparison: {
                configured,
                managed,
                system,
                selected,
                ...(selectionError === undefined ? {} : { selectionError }),
                freshness,
            },
            freshness,
        };
    }
    /** Directory of an executable, for process PATH ownership. */
    static directoryOf(executable) {
        return dirname(executable);
    }
    /** Compare path membership without resolving remote execution worlds. */
    static isInside(root, executable) {
        const base = resolve(root);
        const path = resolve(executable);
        return path === base || path.startsWith(`${base}${sep}`);
    }
}
