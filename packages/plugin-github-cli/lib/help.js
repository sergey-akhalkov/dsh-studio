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
/** Parse built-in top-level gh commands, excluding aliases and extensions. */
export function parseRootCommands(helpText) {
    const commands = new Set(['help']);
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
    if (commands.size <= 1)
        for (const name of FALLBACK_ROOT_COMMANDS)
            commands.add(name);
    return commands;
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
    #builtins = new Map();
    constructor(options) {
        this.#options = options;
    }
    clear() {
        this.#entries.clear();
        this.#builtins.clear();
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
    /** Live top-level built-in commands for the installed executable. */
    async builtins(exec, executable) {
        const key = `${executable.path}\0${executable.version}`;
        const cached = this.#builtins.get(key);
        if (cached !== undefined)
            return cached;
        const root = await this.#load(exec, executable, []);
        const commands = parseRootCommands(root.text);
        this.#builtins.set(key, commands);
        return commands;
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
