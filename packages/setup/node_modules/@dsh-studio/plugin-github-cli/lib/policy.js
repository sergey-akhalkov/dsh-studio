import { flagBool, hasFlagValue, lastFlagValue, parseGhArgs } from './args.js';
export const READ_COMMANDS = {
    repo: [
        'view',
        'list',
        'read-file',
        'read-dir',
        'gitignore list',
        'gitignore view',
        'license list',
        'license view',
        'deploy-key list',
        'autolink list',
        'autolink view',
    ],
    issue: ['list', 'view', 'status'],
    pr: ['list', 'view', 'status', 'checks', 'diff'],
    run: ['list', 'view', 'watch'],
    workflow: ['list', 'view'],
    cache: ['list'],
    release: ['list', 'view', 'verify', 'verify-asset'],
    project: ['list', 'view', 'item-list', 'field-list'],
    gist: ['list', 'view'],
    org: ['list'],
    label: ['list'],
    secret: ['list'],
    variable: ['list', 'get'],
    'ssh-key': ['list'],
    'gpg-key': ['list'],
    ruleset: ['list', 'view', 'check'],
    extension: ['list', 'search'],
    alias: ['list'],
    config: ['get', 'list'],
    attestation: ['verify'],
    'agent-task': ['list', 'view'],
    event: ['list', 'view', 'subscription list', 'subscription view'],
    discussion: ['list', 'view'],
    skill: ['list', 'search', 'preview'],
    codespace: ['list', 'view', 'logs'],
};
const READ_COMMAND_FAMILIES = new Set(['licenses', 'completion', 'search', 'status', 'help']);
const WRITE_VERBS = new Set([
    'create',
    'edit',
    'delete',
    'close',
    'reopen',
    'merge',
    'comment',
    'review',
    'upload',
    'set',
    'add',
    'remove',
    'rerun',
    'cancel',
    'run',
    'enable',
    'disable',
    'fork',
    'clone',
    'checkout',
    'sync',
    'archive',
    'unarchive',
    'rename',
    'transfer',
    'lock',
    'unlock',
    'pin',
    'unpin',
    'mark-template',
    'link',
    'unlink',
    'item-add',
    'item-archive',
    'item-create',
    'item-delete',
    'item-edit',
    'field-create',
    'field-delete',
    'field-edit',
    'ready',
    'revert',
    'update-branch',
    'restore',
    'publish',
    'install',
    'update',
    'logout',
    'login',
    'switch',
    'refresh',
    'set-default',
    'import',
    'exec',
    'upgrade',
    'submit',
    'rerun',
    'approve',
]);
const CREDENTIAL_BLOCK = {
    code: 'credential',
    reason: 'GitHub credential disclosure and authentication changes are blocked in gh_run; use gh_status for sanitized status and owner-run login instructions.',
};
// Commands with no subcommand path; flags may follow them directly.
const LEAF_COMMANDS = new Set([
    'api',
    'help',
    'status',
    'licenses',
    'completion',
    'browse',
    'copilot',
]);
// First-level command groups whose children are themselves subcommands.
const NESTED_COMMAND_GROUPS = {
    repo: new Set(['gitignore', 'license', 'deploy-key', 'autolink']),
    event: new Set(['subscription']),
    codespace: new Set(['ports']),
};
function hasFlagsBeforeCommandPath(top, parsed) {
    if (!parsed.sawFlag || LEAF_COMMANDS.has(top))
        return false;
    const first = parsed.leadingPositionals[0];
    const required = first !== undefined && NESTED_COMMAND_GROUPS[top]?.has(first) ? 2 : 1;
    return parsed.leadingPositionals.length < required;
}
function sensitiveHeader(value) {
    return /(?:^|[\s:])(?:authorization|proxy-authorization|private-token|x-github-token)\s*[:=]/iu.test(value);
}
function nonEmpty(value) {
    return value !== undefined && value.length > 0;
}
/**
 * Synchronous exclusions that never depend on dynamic command discovery.
 * These hold under every write policy and are also used by the monotonic guard.
 */
export function hardBlockForArgv(argv) {
    if (argv.length === 0 ||
        argv.some((arg) => arg.length === 0 && arg === argv[0]) ||
        argv.some((arg) => arg.includes('\0')))
        return { code: 'invalid', reason: 'gh_run requires a non-empty argv without NUL bytes' };
    if (argv.some((arg) => arg === '--show-token' || arg.startsWith('--show-token=')))
        return CREDENTIAL_BLOCK;
    const top = argv[0];
    const informational = argv.length === 1 && ['--help', '-h', '--version'].includes(top);
    if (top.startsWith('-') && !informational)
        return {
            code: 'invalid',
            reason: 'leading gh options before a command are not accepted by gh_run; start argv with the command so credential and write policy apply (only a single --help, -h, or --version is allowed).',
        };
    const parsed = parseGhArgs(argv.slice(1), top);
    const positionals = parsed.positionals;
    const sub = positionals[0];
    const wantsHelp = flagBool(parsed, 'help') && !parsed.ambiguous;
    if (top === 'auth')
        return CREDENTIAL_BLOCK;
    if (top === 'secret' && sub === 'set')
        return CREDENTIAL_BLOCK;
    if (top === 'alias' && sub !== undefined && ['set', 'delete', 'import'].includes(sub))
        return {
            code: 'indirection',
            reason: 'alias creation or mutation is owner-operated because aliases can change which command executes.',
        };
    if (top === 'extension' &&
        sub !== undefined &&
        ['exec', 'install', 'remove', 'upgrade', 'create'].includes(sub))
        return {
            code: 'indirection',
            reason: 'extension execution or installation is owner-operated because extensions add executable code paths.',
        };
    if (parsed.headerValues.some(sensitiveHeader))
        return CREDENTIAL_BLOCK;
    if (wantsHelp)
        return undefined;
    if (hasFlagsBeforeCommandPath(top, parsed))
        return {
            code: 'invalid',
            reason: 'options before the subcommand path is complete are not accepted by gh_run; start argv with the built-in command and subcommands so credential and write policy apply.',
        };
    if (top === 'browse' || top === 'copilot')
        return {
            code: 'interactive',
            reason: 'this command requires an interactive browser or agent UI; run it in the owner terminal.',
        };
    if (parsed.unknownShortWeb || flagBool(parsed, 'web') || flagBool(parsed, 'interactive'))
        return {
            code: 'interactive',
            reason: 'browser and interactive modes are not available through gh_run; use an explicit non-interactive form.',
        };
    if (flagBool(parsed, 'editor'))
        return {
            code: 'interactive',
            reason: 'editor mode is not available through gh_run; pass explicit title/body content instead.',
        };
    if (top === 'codespace' &&
        (['ssh', 'code', 'jupyter'].includes(sub ?? '') ||
            (sub === 'ports' && positionals[1] === 'forward')))
        return {
            code: 'interactive',
            reason: 'interactive codespace sessions and port forwarding are owner-terminal operations.',
        };
    if (top === 'pr' && sub === 'create') {
        const title = lastFlagValue(parsed, 'title');
        const bodyFile = lastFlagValue(parsed, 'body-file');
        const complete = flagBool(parsed, 'fill') ||
            flagBool(parsed, 'fill-first') ||
            flagBool(parsed, 'fill-verbose') ||
            (nonEmpty(title) && (hasFlagValue(parsed, 'body') || nonEmpty(bodyFile)));
        if (!complete)
            return {
                code: 'interactive',
                reason: 'gh pr create needs --fill or explicit --title and --body/--body-file for non-interactive use.',
            };
    }
    if (top === 'issue' && sub === 'create') {
        const title = lastFlagValue(parsed, 'title');
        const bodyFile = lastFlagValue(parsed, 'body-file');
        const complete = nonEmpty(title) && (hasFlagValue(parsed, 'body') || nonEmpty(bodyFile));
        if (!complete)
            return {
                code: 'interactive',
                reason: 'gh issue create needs explicit --title and --body/--body-file for non-interactive use.',
            };
    }
    if (top === 'repo' && sub === 'create') {
        const named = positionals.length > 1 ||
            nonEmpty(lastFlagValue(parsed, 'source')) ||
            nonEmpty(lastFlagValue(parsed, 'template'));
        const visibility = flagBool(parsed, 'public') || flagBool(parsed, 'private') || flagBool(parsed, 'internal');
        if (!named || !visibility)
            return {
                code: 'interactive',
                reason: 'gh repo create needs a name or source/template and explicit --public, --private, or --internal.',
            };
    }
    if (top === 'release' && sub === 'create') {
        const notes = nonEmpty(lastFlagValue(parsed, 'notes')) ||
            nonEmpty(lastFlagValue(parsed, 'notes-file')) ||
            flagBool(parsed, 'generate-notes') ||
            flagBool(parsed, 'notes-from-tag');
        if (positionals.length < 2 || !notes)
            return {
                code: 'interactive',
                reason: 'gh release create needs a tag and explicit notes options for non-interactive use.',
            };
    }
    if (top === 'run' &&
        ['view', 'watch', 'rerun', 'cancel', 'download'].includes(sub ?? '') &&
        positionals.length < 2)
        return {
            code: 'interactive',
            reason: 'this run command needs an explicit run id or URL to avoid an interactive selector.',
        };
    if (top === 'workflow' && ['view', 'run'].includes(sub ?? '') && positionals.length < 2)
        return {
            code: 'interactive',
            reason: 'this workflow command needs an explicit workflow name or id.',
        };
    if (top === 'project' &&
        sub === 'create' &&
        !nonEmpty(lastFlagValue(parsed, 'title')) &&
        positionals.length < 2)
        return {
            code: 'interactive',
            reason: 'gh project create needs --title or a title argument for non-interactive use.',
        };
    return undefined;
}
function classifyApi(parsed) {
    if (parsed.positionals[0] === 'graphql')
        return {
            top: 'api',
            kind: 'unknown',
            reason: 'GraphQL can read or mutate; it is not classified as a read',
        };
    if (parsed.ambiguous)
        return {
            top: 'api',
            kind: 'unknown',
            reason: 'gh api arguments use an unrecognized or ambiguous flag form',
        };
    const methodRaw = lastFlagValue(parsed, 'method');
    const method = methodRaw?.toUpperCase();
    const fields = hasFlagValue(parsed, 'field') || hasFlagValue(parsed, 'raw-field');
    const input = hasFlagValue(parsed, 'input');
    if (method === undefined) {
        if (fields || input)
            return { top: 'api', kind: 'write', reason: 'field/input options imply a write method' };
        return { top: 'api', kind: 'read' };
    }
    if (method === 'GET')
        return { top: 'api', kind: 'read' };
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
        return { top: 'api', kind: 'write', reason: `explicit ${method} method` };
    return { top: 'api', kind: 'unknown', reason: `unrecognized HTTP method ${method}` };
}
/**
 * Conservative command classification. Unknown commands, subcommands, options,
 * aliases and extensions are not reads. Builtins come from the installed help.
 */
export function assessCommand(argv, builtins) {
    const block = hardBlockForArgv(argv);
    if (block !== undefined)
        return { kind: 'unknown', block, reason: block.reason };
    const top = argv[0];
    if (top.startsWith('-')) {
        return ['--help', '-h', '--version'].includes(top)
            ? { kind: 'read', top }
            : { kind: 'unknown', top, reason: 'unrecognized top-level option' };
    }
    const parsed = parseGhArgs(argv.slice(1), top);
    if (!builtins.has(top)) {
        const indirection = {
            code: 'indirection',
            reason: `"${top}" is not a verified built-in gh command; aliases, extensions, and unknown commands are owner-operated.`,
        };
        return { kind: 'unknown', top, block: indirection, reason: indirection.reason };
    }
    const wantsHelp = flagBool(parsed, 'help') && !parsed.ambiguous;
    if (wantsHelp)
        return { kind: 'read', top };
    if (top === 'api')
        return classifyApi(parsed);
    if (parsed.ambiguous)
        return {
            kind: 'unknown',
            top,
            reason: 'arguments use an unrecognized or ambiguous flag form',
        };
    if (READ_COMMAND_FAMILIES.has(top) || top === 'help')
        return { kind: 'read', top };
    const words = parsed.positionals;
    const sub = words[0];
    const readList = READ_COMMANDS[top] ?? [];
    for (const candidate of readList) {
        const parts = candidate.split(' ');
        if (parts.every((part, index) => words[index] === part))
            return { kind: 'read', top, reason: candidate };
    }
    if (top === 'repo' && sub === 'create')
        return { kind: 'write', top };
    if (sub !== undefined && WRITE_VERBS.has(sub))
        return { kind: 'write', top };
    return { kind: 'unknown', top, reason: 'command or subcommand is not conservatively classified' };
}
/** Short command label safe to put in approval and denial reasons. */
export function summarizeArgv(argv) {
    const tokens = argv.slice(0, 2).filter((token) => !token.startsWith('-'));
    return tokens.length === 0 ? 'gh' : `gh ${tokens.join(' ')}`;
}
