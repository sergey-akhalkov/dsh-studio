import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isAlias, isMap, isScalar, isSeq, parseDocument } from 'yaml';
/** Marker around the plugin-owned Explore context inside openspec/config.yaml. */
export const EXPLORE_CONTEXT_START = '<!-- dsh-studio:openspec-explore:begin -->';
export const EXPLORE_CONTEXT_END = '<!-- dsh-studio:openspec-explore:end -->';
export const EXPLORE_CONTEXT_POLICY_REVISION = 1;
/** The exact plugin-owned block written into a project's decoded context. */
export function managedExploreBlock(guidance) {
    const normalized = guidance.replace(/\r\n?/gu, '\n').trim();
    return `${EXPLORE_CONTEXT_START}\npolicy-revision: ${String(EXPLORE_CONTEXT_POLICY_REVISION)}\n\n${normalized}\n${EXPLORE_CONTEXT_END}`;
}
const CONFIG_FILES = ['config.yaml', 'config.yml'];
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_CONTEXT_BYTES = 50_000;
const DEFAULT_SYNC_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_STALE_MS = 10 * 60_000;
function sha256Hex(value) {
    return createHash('sha256').update(value).digest('hex');
}
function inside(base, target) {
    const normalized = relative(base, target);
    return normalized !== '' && !normalized.startsWith('..') && !isAbsolute(normalized);
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
function codeOf(error) {
    return error?.code;
}
function abortError() {
    const error = new Error('The OpenSpec context synchronization was cancelled or timed out.');
    error.name = 'AbortError';
    return error;
}
function remainingMs(deadline) {
    return Math.max(0, deadline - Date.now());
}
function checkAlive(signal, deadline) {
    if (signal?.aborted === true || Date.now() > deadline)
        throw abortError();
}
async function acquireLock(lock, waitMs, staleMs, signal) {
    await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + waitMs;
    for (;;) {
        checkAlive(signal, deadline);
        try {
            await mkdir(lock, { mode: 0o700 });
            await writeFile(join(lock, 'owner'), `${String(process.pid)}\n`, { mode: 0o600 });
            let released = false;
            return async () => {
                if (released)
                    return;
                released = true;
                await rm(lock, { recursive: true, force: true }).catch(() => { });
            };
        }
        catch (error) {
            if (codeOf(error) !== 'EEXIST')
                throw error;
            let stale = false;
            try {
                stale = Date.now() - (await stat(lock)).mtimeMs > staleMs;
            }
            catch {
                stale = false;
            }
            if (stale) {
                await rm(lock, { recursive: true, force: true }).catch(() => { });
                continue;
            }
            if (Date.now() > deadline)
                throw new Error('Another OpenSpec config writer holds the lock.');
            await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
        }
    }
}
async function findConfig(workspace) {
    let workspaceReal;
    try {
        workspaceReal = await realpath(workspace);
    }
    catch {
        return { status: 'skipped', message: 'The session workspace is not readable.' };
    }
    const openSpecRoot = join(workspaceReal, 'openspec');
    let root;
    try {
        if (!(await stat(openSpecRoot)).isDirectory())
            return { status: 'skipped', message: 'No workspace-local OpenSpec root was found.' };
        root = await realpath(openSpecRoot);
    }
    catch (error) {
        if (codeOf(error) === 'ENOENT')
            return { status: 'skipped', message: 'No workspace-local OpenSpec root was found.' };
        return { status: 'error', message: 'The workspace OpenSpec root could not be inspected.' };
    }
    if (!inside(workspaceReal, root))
        return {
            status: 'error',
            message: 'The OpenSpec root resolves outside the authorized workspace.',
        };
    for (const name of CONFIG_FILES) {
        const candidate = join(root, name);
        let info;
        try {
            info = await lstat(candidate);
        }
        catch (error) {
            if (codeOf(error) === 'ENOENT')
                continue;
            return { status: 'error', message: `The OpenSpec config ${name} could not be inspected.` };
        }
        if (info.isSymbolicLink())
            return {
                status: 'error',
                message: `The OpenSpec config ${name} is a symlink or reparse point.`,
            };
        if (!info.isFile())
            return { status: 'error', message: `The OpenSpec config ${name} is not a regular file.` };
        if (info.nlink > 1)
            return {
                status: 'error',
                message: `The OpenSpec config ${name} has ambiguous hard-link ownership.`,
            };
        let actual;
        try {
            actual = await realpath(candidate);
        }
        catch {
            return { status: 'error', message: `The OpenSpec config ${name} could not be resolved.` };
        }
        if (!inside(root, actual) || !inside(workspaceReal, actual))
            return {
                status: 'error',
                message: `The OpenSpec config ${name} resolves outside its workspace root.`,
            };
        return {
            path: candidate,
            actual,
            workspaceReal,
            root,
            workspaceKey: sha256Hex(workspaceReal).slice(0, 16),
            configKey: sha256Hex(actual).slice(0, 16),
        };
    }
    return { status: 'skipped', message: 'No openspec/config.yaml or config.yml was found.' };
}
function findBlock(context) {
    const starts = [...context.matchAll(/^<!-- dsh-studio:openspec-explore:begin -->$/gmu)];
    const ends = [...context.matchAll(/^<!-- dsh-studio:openspec-explore:end -->$/gmu)];
    if (starts.length === 0 && ends.length === 0)
        return undefined;
    if (starts.length !== 1 || ends.length !== 1)
        return { error: 'The managed Explore context markers are incomplete or duplicated.' };
    const startMatch = starts[0];
    const endMatch = ends[0];
    if (startMatch === undefined ||
        endMatch === undefined ||
        startMatch.index === undefined ||
        endMatch.index === undefined)
        return { error: 'The managed Explore context markers are malformed.' };
    if (startMatch.index >= endMatch.index)
        return { error: 'The managed Explore context markers are in the wrong order.' };
    return {
        start: startMatch.index,
        end: endMatch.index + EXPLORE_CONTEXT_END.length,
        text: context.slice(startMatch.index, endMatch.index + EXPLORE_CONTEXT_END.length),
    };
}
function mergeContext(existing, block) {
    const found = findBlock(existing);
    if (found !== undefined && 'error' in found)
        return found;
    if (found !== undefined) {
        return {
            value: `${existing.slice(0, found.start)}${block}${existing.slice(found.end)}`,
            previousBlock: found.text,
        };
    }
    if (existing.trim() === '')
        return { value: `${block}\n` };
    const separator = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
    return { value: `${existing}${separator}${block}\n`, ...(separator === '' ? {} : { separator }) };
}
function renderScalarSource(value, indent, eol, comment) {
    const trailing = value.match(/\n*$/u)?.[0]?.length ?? 0;
    const core = value.slice(0, value.length - trailing);
    const indicator = trailing === 0 ? '|-' : trailing === 1 ? '|' : '|+';
    const header = `${indicator}${comment === null ? '' : ` ${comment}`}`;
    const lines = core === '' ? [] : core.split('\n');
    const rendered = lines.map((line) => (line === '' ? '' : `${indent}${line}`));
    for (let index = 1; index < trailing; index += 1)
        rendered.push('');
    return [header, ...rendered].join(eol);
}
function headerComment(original) {
    if (!/^[|>]/u.test(original))
        return null;
    const firstLine = original.split(/\r?\n/u)[0] ?? '';
    const match = /^[|>](?:[+-][0-9]?|[0-9][+-]?)?\s*(#.*)$/u.exec(firstLine);
    return match?.[1] ?? null;
}
function yamlProblem(document) {
    if (document.errors.length > 0)
        return 'The OpenSpec config is not valid YAML or contains duplicate keys; it was not modified.';
    let problem;
    const visit = (node) => {
        if (problem !== undefined || node === null || typeof node !== 'object')
            return;
        if (isAlias(node)) {
            problem = 'The OpenSpec config contains a YAML alias; it was not modified.';
            return;
        }
        const tag = node.tag;
        if (typeof tag === 'string' && tag !== '' && !tag.startsWith('tag:yaml.org,2002:')) {
            problem = 'The OpenSpec config contains a custom YAML tag; it was not modified.';
            return;
        }
        if (isMap(node)) {
            for (const pair of node.items) {
                if (isScalar(pair.key) && pair.key.value === '<<') {
                    problem = 'The OpenSpec config contains a YAML merge key; it was not modified.';
                    return;
                }
                visit(pair.key);
                visit(pair.value);
            }
            return;
        }
        if (isSeq(node)) {
            for (const item of node.items)
                visit(item);
        }
    };
    visit(document.contents);
    return problem;
}
function replaceContextSource(source, contextValue, blockValue, eol) {
    const doc = parseDocument(source, { uniqueKeys: true });
    const problem = yamlProblem(doc);
    if (problem !== undefined)
        return { error: problem };
    if (!isMap(doc.contents))
        return { error: 'The OpenSpec config root is not a mapping; it was not modified.' };
    const pairs = doc.contents.items.filter((pair) => isScalar(pair.key) && pair.key.value === 'context');
    if (pairs.length > 1)
        return { error: 'The OpenSpec config has duplicate context keys; it was not modified.' };
    const pair = pairs[0];
    const merged = mergeContext(contextValue, blockValue);
    if ('error' in merged)
        return merged;
    let nextSource;
    let insertedSeparator;
    if (pair === undefined) {
        if (doc.get('context', true) !== undefined)
            return {
                error: 'The OpenSpec config context is inherited or ambiguous; it was not modified.',
            };
        const separator = source.length === 0 || /(?:\r?\n)$/u.test(source) ? '' : eol;
        insertedSeparator = separator === '' ? undefined : eol;
        const scalar = renderScalarSource(merged.value, '  ', eol, null);
        nextSource = `${source}${separator}context: ${scalar}${eol}`;
    }
    else {
        const node = pair.value;
        if (!isScalar(node) || typeof node.value !== 'string')
            return { error: 'The OpenSpec config context is not a string; it was not modified.' };
        if (node.range === undefined)
            return { error: 'The OpenSpec config context has no safe source range.' };
        const [start, end] = node.range;
        const original = source.slice(start, end);
        const hadTrailingEol = /(?:\r?\n)$/u.test(original);
        const comment = headerComment(original);
        const replacement = `${renderScalarSource(merged.value, '  ', eol, comment)}${hadTrailingEol ? eol : ''}`;
        nextSource = `${source.slice(0, start)}${replacement}${source.slice(end)}`;
    }
    const reparsed = parseDocument(nextSource, { uniqueKeys: true });
    if (reparsed.errors.length > 0)
        return { error: 'The updated OpenSpec config did not validate; it was not modified.' };
    const afterContext = reparsed.get('context', true);
    if (!isScalar(afterContext) || afterContext.value !== merged.value)
        return { error: 'The OpenSpec context could not be preserved safely; it was not modified.' };
    const beforeValues = doc.toJS();
    const afterValues = reparsed.toJS();
    delete beforeValues.context;
    delete afterValues.context;
    if (!isDeepStrictEqual(beforeValues, afterValues))
        return { error: 'The OpenSpec config edit would change unrelated values; it was not modified.' };
    return {
        source: nextSource,
        ...(insertedSeparator === undefined && merged.separator === undefined
            ? {}
            : { separator: insertedSeparator ?? merged.separator }),
        ...(merged.previousBlock === undefined ? {} : { previousBlock: merged.previousBlock }),
    };
}
async function readMetadata(path) {
    try {
        const parsed = JSON.parse(await readFile(path, 'utf8'));
        if (typeof parsed !== 'object' ||
            parsed === null ||
            Array.isArray(parsed) ||
            parsed.version !== 1 ||
            typeof parsed.policyRevision !== 'number' ||
            typeof parsed.blockDigest !== 'string' ||
            !/^[0-9a-f]{64}$/u.test(parsed.blockDigest))
            return undefined;
        const separator = parsed.separator;
        return {
            version: 1,
            policyRevision: parsed.policyRevision,
            blockDigest: parsed.blockDigest,
            ...(typeof separator === 'string' ? { separator } : {}),
        };
    }
    catch {
        return undefined;
    }
}
async function writeAtomic(path, data) {
    const temporary = `${path}.${String(process.pid)}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
        await writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
    }
    catch (error) {
        await rm(temporary, { force: true }).catch(() => { });
        throw error;
    }
}
async function writeMetadata(path, metadata) {
    await writeAtomic(path, `${JSON.stringify(metadata, null, 2)}\n`);
}
async function resolveOwnedDirectory(cacheDir, segments) {
    let canonicalRoot;
    try {
        canonicalRoot = await realpath(cacheDir);
    }
    catch (error) {
        if (codeOf(error) !== 'ENOENT')
            throw error;
        await mkdir(cacheDir, { recursive: true, mode: 0o700 });
        canonicalRoot = await realpath(cacheDir);
    }
    if (!(await stat(canonicalRoot)).isDirectory())
        throw new Error('The context cache root is not a directory.');
    let current = canonicalRoot;
    for (const segment of segments) {
        const next = join(current, segment);
        let info;
        try {
            info = await lstat(next);
        }
        catch (error) {
            if (codeOf(error) !== 'ENOENT')
                throw error;
        }
        if (info !== undefined) {
            if (info.isSymbolicLink() || !info.isDirectory())
                throw new Error('The context storage contains an unsafe link or non-directory.');
        }
        else {
            try {
                await mkdir(next, { mode: 0o700 });
            }
            catch (error) {
                if (codeOf(error) !== 'EEXIST')
                    throw error;
            }
            const created = await lstat(next);
            if (created.isSymbolicLink() || !created.isDirectory())
                throw new Error('The context storage contains an unsafe link or non-directory.');
        }
        const resolved = await realpath(next);
        if (!inside(canonicalRoot, resolved))
            throw new Error('The context storage escapes the cache.');
        current = resolved;
    }
    return { directory: current };
}
async function backupConfig(directory, bytes) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const digest = sha256Hex(bytes);
    const target = join(directory, `${digest}.yaml`);
    try {
        const info = await lstat(target);
        if (info.isSymbolicLink() || !info.isFile() || info.nlink > 1)
            throw new Error('Existing OpenSpec config backup is not a regular owned file.');
        const existing = await readFile(target);
        if (sha256Hex(existing) !== digest)
            throw new Error('Existing OpenSpec config backup is corrupt.');
        return target;
    }
    catch (error) {
        if (codeOf(error) !== 'ENOENT')
            throw error;
    }
    const temporary = join(directory, `.${digest}.${String(process.pid)}.${Math.random().toString(16).slice(2)}.tmp`);
    try {
        await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
        await rename(temporary, target);
    }
    catch (error) {
        await rm(temporary, { force: true }).catch(() => { });
        throw error;
    }
    const verified = await readFile(target);
    if (sha256Hex(verified) !== sha256Hex(bytes))
        throw new Error('The OpenSpec configuration backup could not be verified.');
    return target;
}
/**
 * Ensure the plugin-owned Explore guidance exists inside the workspace's
 * effective OpenSpec config context. Only the context scalar (or an inserted
 * context entry) is edited in source; backups remain outside the project.
 */
export async function ensureExploreContext(workspace, options) {
    const guidance = options.guidance.replace(/\r\n?/gu, '\n').trim();
    if (guidance === '')
        return { status: 'error', message: 'The Explore guidance asset is empty.' };
    const block = managedExploreBlock(guidance);
    const found = await findConfig(workspace);
    if ('status' in found)
        return found;
    if (options.cacheDir === undefined || !isAbsolute(options.cacheDir))
        return {
            status: 'error',
            message: 'No absolute runtime cache directory is available for backups.',
        };
    const timeoutMs = options.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    const lock = join(tmpdir(), 'dsh-studio-openspec-locks', `${found.configKey}.lock`);
    let release;
    try {
        checkAlive(options.signal, deadline);
        release = await acquireLock(lock, remainingMs(deadline), options.lockStaleMs ?? DEFAULT_LOCK_STALE_MS, options.signal);
        checkAlive(options.signal, deadline);
        const locked = await findConfig(workspace);
        if ('status' in locked ||
            locked.actual !== found.actual ||
            locked.configKey !== found.configKey ||
            locked.root !== found.root)
            return {
                status: 'error',
                configPath: found.path,
                message: 'The OpenSpec config identity changed while waiting for the lock; it was not modified.',
            };
        const bytes = await readFile(found.actual);
        if (bytes.byteLength > MAX_CONFIG_BYTES)
            return {
                status: 'error',
                configPath: found.path,
                message: 'The OpenSpec config exceeds the 1 MiB safety limit; it was not modified.',
            };
        let raw;
        try {
            raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        }
        catch {
            return {
                status: 'error',
                configPath: found.path,
                message: 'The OpenSpec config is not valid UTF-8; it was not modified.',
            };
        }
        const bom = raw.startsWith('\uFEFF');
        const source = bom ? raw.slice(1) : raw;
        const eol = source.includes('\r\n') ? '\r\n' : '\n';
        const parsed = parseDocument(source, { uniqueKeys: true });
        const problem = yamlProblem(parsed);
        if (problem !== undefined)
            return { status: 'error', configPath: found.path, message: problem };
        const contextNode = parsed.get('context', true);
        let existing = '';
        if (contextNode !== undefined) {
            if (isScalar(contextNode) && typeof contextNode.value === 'string')
                existing = contextNode.value;
            else
                return {
                    status: 'error',
                    configPath: found.path,
                    message: 'The OpenSpec config context is not a string; it was not modified.',
                };
        }
        if (Buffer.byteLength(existing, 'utf8') > MAX_CONTEXT_BYTES)
            return {
                status: 'error',
                configPath: found.path,
                message: 'The existing OpenSpec context exceeds 50,000 bytes; it was not modified.',
            };
        const edited = replaceContextSource(source, existing, block, eol);
        if ('error' in edited)
            return { status: 'error', configPath: found.path, message: edited.error };
        if (Buffer.byteLength(edited.source, 'utf8') > MAX_CONFIG_BYTES)
            return {
                status: 'error',
                configPath: found.path,
                message: 'The resulting OpenSpec config exceeds the 1 MiB safety limit; it was not modified.',
            };
        let metadataDirectory;
        try {
            metadataDirectory = (await resolveOwnedDirectory(options.cacheDir, [
                'project-context',
                found.workspaceKey,
                found.configKey,
            ])).directory;
        }
        catch {
            return {
                status: 'error',
                configPath: found.path,
                message: 'The OpenSpec context storage could not be prepared safely; the config was not modified.',
            };
        }
        const metadataPath = join(metadataDirectory, 'meta.json');
        const metadata = await readMetadata(metadataPath);
        const currentBlock = managedExploreBlock(guidance);
        if (edited.previousBlock !== undefined) {
            const previousDigest = sha256Hex(edited.previousBlock);
            if (metadata?.blockDigest !== previousDigest) {
                const modified = edited.previousBlock !== currentBlock;
                return {
                    status: 'error',
                    configPath: found.path,
                    message: modified
                        ? 'The managed Explore context block was modified outside the plugin; it was left unchanged.'
                        : 'The managed Explore context block has no matching ownership metadata; it was left unchanged.',
                };
            }
        }
        if (edited.source === source)
            return {
                status: 'unchanged',
                configPath: found.path,
                policyRevision: EXPLORE_CONTEXT_POLICY_REVISION,
            };
        const resultingContext = parseDocument(edited.source, { uniqueKeys: true }).get('context', true);
        if (!isScalar(resultingContext) ||
            typeof resultingContext.value !== 'string' ||
            Buffer.byteLength(resultingContext.value, 'utf8') > MAX_CONTEXT_BYTES)
            return {
                status: 'error',
                configPath: found.path,
                message: 'The resulting OpenSpec context exceeds 50,000 bytes; it was not modified.',
            };
        checkAlive(options.signal, deadline);
        let backupPath;
        try {
            const backupDirectory = (await resolveOwnedDirectory(options.cacheDir, [
                'project-context',
                found.workspaceKey,
                found.configKey,
                'backups',
            ])).directory;
            backupPath = await backupConfig(backupDirectory, bytes);
        }
        catch {
            return {
                status: 'error',
                configPath: found.path,
                message: 'The OpenSpec config backup could not be written; the config was not modified.',
            };
        }
        checkAlive(options.signal, deadline);
        const finalBytes = Buffer.from(`${bom ? '\uFEFF' : ''}${edited.source}`, 'utf8');
        let previousMetadata;
        try {
            const info = await lstat(metadataPath);
            if (info.isSymbolicLink() || !info.isFile() || info.nlink > 1)
                return {
                    status: 'error',
                    configPath: found.path,
                    message: 'The existing OpenSpec context ownership metadata could not be read; the config was not modified.',
                };
            previousMetadata = await readFile(metadataPath);
        }
        catch (error) {
            if (codeOf(error) !== 'ENOENT')
                return {
                    status: 'error',
                    configPath: found.path,
                    message: 'The existing OpenSpec context ownership metadata could not be read; the config was not modified.',
                };
        }
        try {
            await writeMetadata(metadataPath, {
                version: 1,
                policyRevision: EXPLORE_CONTEXT_POLICY_REVISION,
                blockDigest: sha256Hex(block),
                ...(edited.separator === undefined ? {} : { separator: edited.separator }),
            });
        }
        catch {
            return {
                status: 'error',
                configPath: found.path,
                message: 'The OpenSpec context ownership metadata could not be stored; the config was not modified.',
            };
        }
        const temporary = join(found.root, `.${found.path.split(/[\\/]/u).at(-1) ?? 'config.yaml'}.dsh-${String(process.pid)}-${Math.random().toString(16).slice(2)}.tmp`);
        let replaced = false;
        try {
            const target = await findConfig(workspace);
            if ('status' in target ||
                target.actual !== found.actual ||
                target.configKey !== found.configKey ||
                target.root !== found.root)
                throw new Error('The OpenSpec config identity changed while preparing the edit.');
            const info = await stat(found.actual);
            await writeFile(temporary, finalBytes, { mode: info.mode & 0o777, flag: 'wx' });
            const afterWrite = await readFile(found.actual);
            if (!afterWrite.equals(bytes))
                throw new Error('The OpenSpec config changed while preparing the edit.');
            checkAlive(options.signal, deadline);
            const finalTarget = await findConfig(workspace);
            if ('status' in finalTarget ||
                finalTarget.actual !== found.actual ||
                finalTarget.configKey !== found.configKey ||
                finalTarget.root !== found.root)
                throw new Error('The OpenSpec config identity changed before publication.');
            await rename(temporary, found.actual);
            replaced = true;
        }
        catch (error) {
            await rm(temporary, { force: true }).catch(() => { });
            if (!replaced) {
                try {
                    if (previousMetadata === undefined)
                        await rm(metadataPath, { force: true });
                    else
                        await writeAtomic(metadataPath, previousMetadata);
                }
                catch {
                    // The config was not replaced; a stale ownership sidecar is harmless.
                }
            }
            return {
                status: 'error',
                configPath: found.path,
                message: `The OpenSpec config could not be replaced safely: ${errorText(error)}`,
            };
        }
        return {
            status: 'updated',
            configPath: found.path,
            ...(backupPath === undefined ? {} : { backupPath }),
            policyRevision: EXPLORE_CONTEXT_POLICY_REVISION,
            ...(edited.separator === undefined ? {} : { separatorRetained: true }),
        };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        options.log?.(`OpenSpec Explore context update failed: ${message}`);
        return { status: 'error', configPath: found.path, message };
    }
    finally {
        await release?.().catch(() => { });
    }
}
