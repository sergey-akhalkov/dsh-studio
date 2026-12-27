import { HARD_CAPTURE_BYTES } from './config.js';
import { GhError } from './types.js';
/** Fallback only when a recognized root help page has no parseable command lines. */
const FALLBACK_ROOT_COMMANDS = [
    'agent-task',
    'alias',
    'api',
    'attestation',
    'auth',
    'browse',
    'cache',
    'codespace',
    'completion',
    'config',
    'copilot',
    'discussion',
    'event',
    'extension',
    'gist',
    'gpg-key',
    'help',
    'issue',
    'label',
    'licenses',
    'org',
    'pr',
    'preview',
    'project',
    'release',
    'repo',
    'ruleset',
    'run',
    'search',
    'secret',
    'skill',
    'ssh-key',
    'status',
    'variable',
    'workflow',
];
function parseCommandTokens(command) {
    if (command.length > 8)
        throw new GhError('gh_help accepts at most 8 command-path tokens', 'GH_INVALID_ARGUMENT');
    return command.map((token) => {
        if (typeof token !== 'string' ||
            token.length === 0 ||
            token.length > 64 ||
            !/^[a-z][a-z0-9-]*$/iu.test(token))
            throw new GhError('gh_help command tokens must be command names without flags or whitespace', 'GH_INVALID_ARGUMENT');
        return token;
    });
}
function parseCommandNames(helpText) {
    const commands = new Set();
    let section = false;
    for (const line of helpText.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed.length > 0 && line === trimmed && /^[A-Z][A-Z0-9 _-]*$/u.test(trimmed)) {
            section =
                trimmed.endsWith('COMMANDS') && !trimmed.includes('ALIAS') && !trimmed.includes('EXTENSION');
            continue;
        }
        if (!section)
            continue;
        const match = /^\s{2}([a-z][a-z0-9-]*):/u.exec(line);
        if (match?.[1] !== undefined)
            commands.add(match[1]);
    }
    return commands;
}
/** Parse built-in top-level gh commands, excluding aliases and extensions. */
export function parseRootCommands(helpText) {
    const commands = parseCommandNames(helpText);
    commands.add('help');
    if (commands.size <= 1)
        for (const name of FALLBACK_ROOT_COMMANDS)
            commands.add(name);
    return commands;
}
/** Parse install-documented help topics from the root help page. */
export function parseHelpTopics(helpText) {
    const topics = new Set();
    let section = false;
    for (const line of helpText.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed.length > 0 && line === trimmed && /^[A-Z][A-Z0-9 _-]*$/u.test(trimmed)) {
            section = trimmed === 'HELP TOPICS';
            continue;
        }
        if (!section)
            continue;
        const match = /^\s{2}([a-z][a-z0-9-]*):/u.exec(line);
        if (match?.[1] !== undefined)
            topics.add(match[1]);
    }
    return topics;
}
function abortError(message) {
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
}
function sliceUtf8Bytes(text, offset, limit) {
    const bytes = Buffer.from(text, 'utf8');
    let start = Math.min(Math.max(0, offset), bytes.byteLength);
    while (start > 0 && start < bytes.byteLength && (bytes[start] & 0xc0) === 0x80)
        start -= 1;
    let end = Math.min(bytes.byteLength, start + limit);
    while (end < bytes.byteLength && end > start && (bytes[end] & 0xc0) === 0x80)
        end += 1;
    return { text: bytes.subarray(start, end).toString('utf8'), start, end };
}
/**
 * Caches installed-version help by executable and command path. Pagination is
 * over the bounded captured help text and cannot bypass capture limits.
 */
export class HelpCatalog {
    #options;
    #entries = new Map();
    #roots = new Map();
    #children = new Map();
    constructor(options) {
        this.#options = options;
    }
    clear() {
        this.#entries.clear();
        this.#roots.clear();
        this.#children.clear();
    }
    #key(executable, tokens) {
        return `${executable.path}\0${executable.version}\0${tokens.join(' ')}`;
    }
    async #load(exec, executable, command) {
        const key = this.#key(executable, command);
        const cached = this.#entries.get(key);
        if (cached !== undefined)
            return cached;
        const args = command[0] === 'help'
            ? ['help', ...command.slice(1)]
            : command.length === 0
                ? ['--help']
                : [...command, '--help'];
        const result = await this.#options.runHelp(exec, executable, args, {
            timeoutMs: this.#options.timeoutMs,
            maxOutputBytes: HARD_CAPTURE_BYTES,
        });
        if (result.cancelled)
            throw abortError('gh_help cancelled');
        if (result.timedOut)
            throw new GhError('gh_help timed out before the installed help was read', 'GH_RUNTIME');
        if (result.exitCode !== 0) {
            const detail = result.stderr.trim().split(/\r?\n/u)[0];
            throw new GhError(`gh_help failed${result.exitCode === null ? '' : ` with exit code ${result.exitCode}`}${detail === undefined || detail === '' ? '' : `: ${detail}`}`, 'GH_RUNTIME');
        }
        const entry = { text: result.stdout, totalBytes: result.stdoutBytes };
        this.#entries.set(key, entry);
        while (this.#entries.size > 32) {
            const oldest = this.#entries.keys().next().value;
            if (oldest === undefined)
                break;
            this.#entries.delete(oldest);
        }
        return entry;
    }
    async #rootInfo(exec, executable) {
        const key = `${executable.path}\0${executable.version}`;
        const cached = this.#roots.get(key);
        if (cached !== undefined)
            return cached;
        const root = await this.#load(exec, executable, []);
        const info = {
            commands: parseRootCommands(root.text),
            topics: parseHelpTopics(root.text),
        };
        this.#roots.set(key, info);
        return info;
    }
    async #childrenOf(exec, executable, parent) {
        const key = `${executable.path}\0${executable.version}\0${parent.join(' ')}`;
        const cached = this.#children.get(key);
        if (cached !== undefined)
            return cached;
        const entry = await this.#load(exec, executable, parent);
        const children = parseCommandNames(entry.text);
        this.#children.set(key, children);
        return children;
    }
    /**
     * Reject aliases, extensions, and unknown nested paths before dispatch.
     * Only installed built-in command and help-topic discovery authorizes help.
     */
    async #validatePath(exec, executable, tokens) {
        const root = await this.#rootInfo(exec, executable);
        if (tokens.length === 0)
            return;
        if (tokens[0] === 'help') {
            if (tokens.length === 1)
                return;
            const target = tokens[1];
            if (tokens.length !== 2 ||
                target === undefined ||
                (!root.commands.has(target) && !root.topics.has(target)))
                throw new GhError(`gh_help does not recognize ${tokens.slice(1).join(' ')} as a built-in command or help topic`, 'GH_INVALID_ARGUMENT');
            return;
        }
        if (!root.commands.has(tokens[0]))
            throw new GhError(`gh_help only exposes verified built-in commands; "${tokens[0]}" is not a built-in command`, 'GH_INVALID_ARGUMENT');
        let parent = [tokens[0]];
        for (const token of tokens.slice(1)) {
            const children = await this.#childrenOf(exec, executable, parent);
            if (!children.has(token))
                throw new GhError(`gh_help does not expose "${[...parent, token].join(' ')}" as a built-in command`, 'GH_INVALID_ARGUMENT');
            parent = [...parent, token];
        }
    }
    /** Live top-level built-in commands for the installed executable. */
    async builtins(exec, executable) {
        return (await this.#rootInfo(exec, executable)).commands;
    }
    /** Return one bounded help page for an installed command path. */
    async get(exec, executable, command, offset = 0, limit) {
        const tokens = parseCommandTokens(command);
        if (!Number.isInteger(offset) || offset < 0)
            throw new GhError('gh_help offset must be a non-negative integer', 'GH_INVALID_ARGUMENT');
        const selectedLimit = limit ?? this.#options.defaultLimit;
        if (!Number.isInteger(selectedLimit) ||
            selectedLimit <= 0 ||
            selectedLimit > this.#options.maxLimit)
            throw new GhError(`gh_help limit must be a positive integer no greater than ${this.#options.maxLimit}`, 'GH_INVALID_ARGUMENT');
        await this.#validatePath(exec, executable, tokens);
        const entry = await this.#load(exec, executable, tokens);
        const page = sliceUtf8Bytes(entry.text, offset, selectedLimit);
        return {
            executable,
            command: tokens,
            text: page.text,
            offsetBytes: page.start,
            limitBytes: selectedLimit,
            totalBytes: entry.totalBytes,
            nextOffset: page.end,
            truncated: page.end < entry.totalBytes,
        };
    }
}
