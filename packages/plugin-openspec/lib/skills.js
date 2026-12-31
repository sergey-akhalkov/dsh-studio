import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadExploreContextGuidance } from './explore-guidance.js';
import { runProcess } from './process.js';
import { formatReviewerRouting } from './reviewers.js';
import { compareVersions } from './runtime.js';
const PROVIDER_NAME = 'dsh-studio-openspec';
const SECTION_NAME = 'dsh-studio:change-delegation';
const SECTION_ORDER = 130;
const BUNDLED_SKILL_RANK = 600;
const SKILL_CACHE_DIRECTORY = 'skill-cache';
const INIT_TIMEOUT_MS = 30_000;
const INIT_MAX_OUTPUT_BYTES = 128 * 1024;
/** The six official upstream workflow skills this plugin exposes. */
export const OPENSPEC_SKILL_NAMES = [
    'openspec-explore',
    'openspec-propose',
    'openspec-apply-change',
    'openspec-update-change',
    'openspec-sync-specs',
    'openspec-archive-change',
];
const UPDATE_SKILL = 'openspec-update-change';
const GUIDANCE_SKILLS = new Set([
    'openspec-apply-change',
    'openspec-propose',
    UPDATE_SKILL,
]);
const EXPLORE_SKILL = 'openspec-explore';
const ARCHIVE_SKILL = 'openspec-archive-change';
const ASSET_CANDIDATES = {
    delivery: [
        new URL('../assets/guidance/delivery-guidance.md', import.meta.url),
        new URL('../../assets/guidance/delivery-guidance.md', import.meta.url),
    ],
    archive: [
        new URL('../assets/guidance/archive-guidance.md', import.meta.url),
        new URL('../../assets/guidance/archive-guidance.md', import.meta.url),
    ],
    update: [
        new URL('../assets/guidance/update-polish.md', import.meta.url),
        new URL('../../assets/guidance/update-polish.md', import.meta.url),
    ],
    delegation: [
        new URL('../assets/guidance/change-delegation.md', import.meta.url),
        new URL('../../assets/guidance/change-delegation.md', import.meta.url),
    ],
};
function assetPath(asset) {
    const candidates = ASSET_CANDIDATES[asset.key].map((url) => fileURLToPath(url));
    const existing = candidates.find((candidate) => existsSync(candidate));
    if (existing === undefined) {
        throw new Error(`${PROVIDER_NAME}: guidance asset ${asset.label} is missing`);
    }
    return existing;
}
function readGuidance(asset) {
    const text = readFileSync(assetPath(asset), 'utf8');
    if (text.trim() === '') {
        throw new Error(`${PROVIDER_NAME}: guidance asset ${asset.label} is empty`);
    }
    return text;
}
/** Read the archive completion guidance from the packaged asset. */
export function loadArchiveGuidance() {
    return readGuidance({ key: 'archive', label: 'archive-guidance.md' });
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function stripFrontmatter(text) {
    return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '').replace(/^\n+/u, '');
}
function parseSkillFile(text, expectedName, file) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
    if (match?.[1] === undefined) {
        throw new Error(`${PROVIDER_NAME}: ${file} has no YAML frontmatter`);
    }
    let parsed;
    try {
        parsed = parse(match[1]);
    }
    catch (error) {
        throw new Error(`${PROVIDER_NAME}: ${file} frontmatter is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!isRecord(parsed) ||
        typeof parsed.name !== 'string' ||
        typeof parsed.description !== 'string') {
        throw new Error(`${PROVIDER_NAME}: ${file} frontmatter lacks name or description`);
    }
    if (parsed.name !== expectedName) {
        throw new Error(`${PROVIDER_NAME}: ${file} declares skill "${parsed.name}", expected "${expectedName}"`);
    }
    return { name: expectedName, description: parsed.description, file };
}
function loadCatalog(directory, version) {
    const root = join(directory, '.agents', 'skills');
    const skills = OPENSPEC_SKILL_NAMES.map((name) => {
        const file = join(root, name, 'SKILL.md');
        return parseSkillFile(readFileSync(file, 'utf8'), name, file);
    });
    return { version, skills };
}
function loadCachedCatalog(cacheDir) {
    const root = join(cacheDir, SKILL_CACHE_DIRECTORY);
    let entries;
    try {
        entries = readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
    }
    catch {
        return undefined;
    }
    const versions = entries
        .filter((name) => /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(name))
        .sort(compareVersions)
        .reverse();
    for (const version of versions) {
        try {
            return loadCatalog(join(root, version), version);
        }
        catch {
            // Try the next cached version.
        }
    }
    return undefined;
}
function adapterNote(version) {
    return [
        '',
        '',
        '---',
        '',
        `DeepSeek Harness adapter: this skill is provided by the OpenSpec plugin from the managed OpenSpec ${version} CLI and is available in every workspace of this profile. The plugin refreshes these skills automatically when the managed CLI is updated.`,
        "Specs live in the workspace's own `openspec/` root. When none exists, run `openspec init --tools none` at the workspace root; do not install or copy project-local OpenSpec skills, because this profile supplies them.",
    ].join('\n');
}
async function materializeSkills(runner, selection, cacheDir, signal) {
    const cacheRoot = join(cacheDir, SKILL_CACHE_DIRECTORY);
    await mkdir(cacheRoot, { recursive: true });
    const target = join(cacheRoot, selection.version);
    if (!resolve(target).startsWith(`${resolve(cacheRoot)}${sep}`)) {
        throw new Error(`${PROVIDER_NAME}: unsafe skill cache path`);
    }
    try {
        return loadCatalog(target, selection.version);
    }
    catch {
        // Materialize the version from the selected CLI below.
    }
    const staging = await mkdtemp(join(cacheRoot, `${selection.version}-`));
    try {
        const project = join(staging, 'project');
        const home = join(staging, 'home');
        await mkdir(project, { recursive: true });
        for (const directory of ['AppData/Roaming', 'AppData/Local', '.config', '.cache']) {
            await mkdir(join(home, directory), { recursive: true });
        }
        const result = await runner(selection.executable, ['init', '--tools', 'dsh', '--scope', 'project', '--no-animation', '--no-copilot-cloud'], {
            cwd: project,
            env: {
                HOME: home,
                USERPROFILE: home,
                APPDATA: join(home, 'AppData/Roaming'),
                LOCALAPPDATA: join(home, 'AppData/Local'),
                XDG_CONFIG_HOME: join(home, '.config'),
                XDG_CACHE_HOME: join(home, '.cache'),
                OPENSPEC_TELEMETRY: '0',
            },
            timeoutMs: INIT_TIMEOUT_MS,
            maxOutputBytes: INIT_MAX_OUTPUT_BYTES,
            signal,
        });
        if (result.error !== undefined ||
            result.timedOut ||
            result.overflowed ||
            result.exitCode !== 0) {
            const detail = result.error?.message ??
                (result.timedOut
                    ? 'timed out'
                    : result.overflowed
                        ? 'output limit exceeded'
                        : `exit code ${String(result.exitCode)}`);
            throw new Error(`${PROVIDER_NAME}: OpenSpec skill initialization failed (${detail})`);
        }
        loadCatalog(project, selection.version);
        let targetInfo;
        try {
            targetInfo = await lstat(target);
        }
        catch {
            targetInfo = undefined;
        }
        if (targetInfo !== undefined) {
            try {
                return loadCatalog(target, selection.version);
            }
            catch {
                await rm(target, { recursive: true, force: true });
            }
        }
        await rename(project, target);
        return loadCatalog(target, selection.version);
    }
    finally {
        await rm(staging, { recursive: true, force: true });
    }
}
/** Owns the plugin-delivered OpenSpec skills and their cache materialization. */
export class OpenSpecSkills {
    catalog;
    pending;
    latestKey;
    disposed = false;
    abort = new AbortController();
    cacheDir;
    guidance;
    archiveGuidance;
    exploreGuidance;
    updateGuidance;
    reviewers;
    log;
    runner;
    constructor(options) {
        this.cacheDir = options.cacheDir;
        this.log = options.log;
        this.reviewers = options.reviewers ?? (() => ({}));
        this.runner = options.runner ?? runProcess;
        this.guidance = readGuidance({ key: 'delivery', label: 'delivery-guidance.md' });
        this.archiveGuidance = loadArchiveGuidance();
        this.exploreGuidance = loadExploreContextGuidance();
        this.updateGuidance = readGuidance({ key: 'update', label: 'update-polish.md' });
        this.catalog = loadCachedCatalog(options.cacheDir);
    }
    sync(selection) {
        if (this.disposed)
            return Promise.resolve();
        const key = `${selection.version}\0${selection.executable}`;
        this.latestKey = key;
        if (this.catalog?.version === selection.version)
            return Promise.resolve();
        if (this.pending?.key === key)
            return this.pending.promise;
        const promise = (async () => {
            try {
                const catalog = await materializeSkills(this.runner, selection, this.cacheDir, this.abort.signal);
                if (!this.disposed && this.latestKey === key)
                    this.catalog = catalog;
            }
            catch (error) {
                if (!this.disposed && this.latestKey === key) {
                    this.log(`OpenSpec skill sync failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        })();
        this.pending = { key, promise };
        void promise.finally(() => {
            if (this.pending?.key === key)
                this.pending = undefined;
        });
        return promise;
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.abort.abort();
        this.pending = undefined;
        this.latestKey = undefined;
    }
    provider() {
        const invocation = { modelInvocable: true, userInvocable: true };
        return {
            name: PROVIDER_NAME,
            list: () => {
                const catalog = this.catalog;
                if (catalog === undefined)
                    return Promise.resolve([]);
                return Promise.resolve(catalog.skills.map((skill) => ({
                    name: skill.name,
                    description: skill.description,
                    invocation,
                    provider: PROVIDER_NAME,
                    source: 'bundled',
                    resourceBase: {
                        kind: 'directory',
                        path: dirname(skill.file).replaceAll('\\', '/'),
                    },
                    rank: BUNDLED_SKILL_RANK,
                    locator: skill.file,
                })));
            },
            get: async (loaded, options) => {
                const catalog = this.catalog;
                const skill = catalog?.skills.find((entry) => entry.name === loaded.name);
                if (catalog === undefined || skill === undefined)
                    return undefined;
                const raw = await readFile(skill.file, { encoding: 'utf8', signal: options.signal });
                return {
                    name: skill.name,
                    description: skill.description,
                    invocation,
                    provider: PROVIDER_NAME,
                    source: 'bundled',
                    resourceBase: {
                        kind: 'directory',
                        path: dirname(skill.file).replaceAll('\\', '/'),
                    },
                    content: `${stripFrontmatter(raw)}${GUIDANCE_SKILLS.has(skill.name)
                        ? `\n\n${this.guidance}\n${formatReviewerRouting(this.reviewers())}`
                        : ''}${skill.name === EXPLORE_SKILL ? `\n\n${this.exploreGuidance}` : ''}${skill.name === UPDATE_SKILL ? `\n\n${this.updateGuidance}` : ''}${skill.name === ARCHIVE_SKILL ? `\n\n${this.archiveGuidance}` : ''}${adapterNote(catalog.version)}`,
                };
            },
        };
    }
}
function resolveService(ctx, key, method) {
    try {
        const lookedUp = typeof ctx.get === 'function'
            ? ctx.get(key)
            : undefined;
        if (lookedUp !== undefined &&
            typeof lookedUp[method] === 'function') {
            return lookedUp;
        }
    }
    catch {
        // The optional Host lookup is unavailable.
    }
    try {
        const direct = ctx[key];
        if (direct !== undefined && typeof direct[method] === 'function') {
            return direct;
        }
    }
    catch {
        // Direct property access requires a declared injection and may throw.
    }
    return undefined;
}
/**
 * Register the plugin-delivered official skills and the change-delegation
 * pointer when the Host exposes the optional skill and prompt services.
 */
export function registerOpenSpecSkills(ctx, runtime, log, options = {}) {
    let skills;
    const registry = resolveService(ctx, 'skills', 'registerProvider');
    const cacheDir = runtime.status().cacheDir ?? runtime.config?.cacheDir;
    if (registry !== undefined && cacheDir !== undefined) {
        try {
            const instance = new OpenSpecSkills({
                cacheDir,
                log,
                ...(options.runner === undefined ? {} : { runner: options.runner }),
                ...(options.reviewers === undefined ? {} : { reviewers: options.reviewers }),
            });
            skills = instance;
            registry.registerProvider(() => instance.provider());
        }
        catch (error) {
            log(`OpenSpec skills were not registered: ${error instanceof Error ? error.message : String(error)}`);
            skills = undefined;
        }
    }
    else if (registry !== undefined) {
        log('OpenSpec skills were not registered: the runtime cache directory is unavailable.');
    }
    const systemPrompt = resolveService(ctx, 'systemPrompt', 'section');
    if (options.alwaysOn !== false && systemPrompt !== undefined) {
        try {
            const section = {
                name: SECTION_NAME,
                order: SECTION_ORDER,
                text: readGuidance({ key: 'delegation', label: 'change-delegation.md' }),
                interpolate: false,
            };
            systemPrompt.section(section);
        }
        catch (error) {
            log(`OpenSpec change-delegation section was not registered: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return {
        sync: (selection) => skills?.sync(selection) ?? Promise.resolve(),
        dispose: () => skills?.dispose(),
    };
}
