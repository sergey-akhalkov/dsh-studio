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
function hasOption(args, names) {
    for (const arg of args) {
        for (const name of names) {
            if (arg === name)
                return true;
            if (name.startsWith('--') && arg.startsWith(`${name}=`))
                return true;
            if (name.length === 2 &&
                name.startsWith('-') &&
                !name.startsWith('--') &&
                arg.startsWith(name) &&
                arg.length > 2 &&
                !arg.startsWith('--'))
                return true;
        }
    }
    return false;
}
function optionValue(args, names) {
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        for (const name of names) {
            if (arg === name)
                return args[index + 1];
            if (name.startsWith('--') && arg.startsWith(`${name}=`))
                return arg.slice(name.length + 1);
            if (name.length === 2 && !name.startsWith('--') && arg.startsWith(name) && arg.length > 2)
                return arg.slice(2);
        }
    }
    return undefined;
}
function hasOptionValue(args, names) {
    return optionValue(args, names) !== undefined;
}
function sensitiveHeader(value) {
    return /(?:^|[\s:])(?:authorization|proxy-authorization|private-token|x-github-token)\s*[:=]/iu.test(value);
}
function headerValues(args) {
    const values = [];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '-H' || arg === '--header') {
            const next = args[index + 1];
            if (next !== undefined)
                values.push(next);
        }
        else if (arg.startsWith('--header=')) {
            values.push(arg.slice('--header='.length));
        }
        else if (arg.startsWith('-H') && arg.length > 2 && !arg.startsWith('--')) {
            values.push(arg.slice(2));
        }
    }
    return values;
}
function leadingWords(argv, start, maximum = 2) {
    const words = [];
    for (const token of argv.slice(start)) {
        if (token.startsWith('-'))
            break;
        words.push(token);
        if (words.length >= maximum)
            break;
    }
    return words;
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
    const words = leadingWords(argv, 1, 2);
    const sub = words[0];
    const wantsHelp = argv
        .slice(1)
        .some((arg) => arg === '--help' || arg === '-h' || arg === '--help=true');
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
    if (headerValues(argv).some(sensitiveHeader))
        return CREDENTIAL_BLOCK;
    if (wantsHelp)
        return undefined;
    if (top === 'browse' || top === 'copilot')
        return {
            code: 'interactive',
            reason: 'this command requires an interactive browser or agent UI; run it in the owner terminal.',
        };
    if (argv.some((arg) => arg === '--web' || arg === '-w' || arg === '--interactive'))
        return {
            code: 'interactive',
            reason: 'browser and interactive modes are not available through gh_run; use an explicit non-interactive form.',
        };
    if (hasOption(argv, ['--editor']) ||
        ((top === 'pr' || top === 'issue') && sub === 'create' && hasOption(argv, ['-e'])))
        return {
            code: 'interactive',
            reason: 'editor mode is not available through gh_run; pass explicit title/body content instead.',
        };
    if (top === 'codespace' &&
        (['ssh', 'code', 'jupyter'].includes(sub ?? '') ||
            (sub === 'ports' && argv.includes('forward'))))
        return {
            code: 'interactive',
            reason: 'interactive codespace sessions and port forwarding are owner-terminal operations.',
        };
    if (top === 'pr' && sub === 'create') {
        const complete = hasOption(argv, ['--fill', '--fill-first', '--fill-verbose']) ||
            (hasOptionValue(argv, ['--title', '-t']) &&
                (hasOptionValue(argv, ['--body']) || hasOptionValue(argv, ['--body-file', '-F'])));
        if (!complete)
            return {
                code: 'interactive',
                reason: 'gh pr create needs --fill or explicit --title and --body/--body-file for non-interactive use.',
            };
    }
    if (top === 'issue' && sub === 'create') {
        const complete = hasOptionValue(argv, ['--title', '-t']) &&
            (hasOptionValue(argv, ['--body']) || hasOptionValue(argv, ['--body-file', '-F']));
        if (!complete)
            return {
                code: 'interactive',
                reason: 'gh issue create needs explicit --title and --body/--body-file for non-interactive use.',
            };
    }
    if (top === 'repo' && sub === 'create') {
        const named = words.length > 1 ||
            hasOptionValue(argv, ['--source', '-s']) ||
            hasOptionValue(argv, ['--template', '-p']);
        if (!named || !hasOption(argv, ['--public', '--private', '--internal']))
            return {
                code: 'interactive',
                reason: 'gh repo create needs a name or source/template and explicit --public, --private, or --internal.',
            };
    }
    if (top === 'release' && sub === 'create') {
        const notes = hasOptionValue(argv, ['--notes', '-n', '--notes-file', '-F']) ||
            hasOption(argv, ['--generate-notes', '--notes-from-tag']);
        if (words.length < 2 || !notes)
            return {
                code: 'interactive',
                reason: 'gh release create needs a tag and explicit notes options for non-interactive use.',
            };
    }
    if (top === 'run' &&
        ['view', 'watch', 'rerun', 'cancel', 'download'].includes(sub ?? '') &&
        words.length < 2)
        return {
            code: 'interactive',
            reason: 'this run command needs an explicit run id or URL to avoid an interactive selector.',
        };
    if (top === 'workflow' && ['view', 'run'].includes(sub ?? '') && words.length < 2)
        return {
            code: 'interactive',
            reason: 'this workflow command needs an explicit workflow name or id.',
        };
    if (top === 'project' &&
        sub === 'create' &&
        !hasOptionValue(argv, ['--title']) &&
        words.length < 2)
        return {
            code: 'interactive',
            reason: 'gh project create needs --title or a title argument for non-interactive use.',
        };
    return undefined;
}
function classifyApi(args) {
    const graphql = args.some((arg) => arg === 'graphql');
    if (graphql)
        return {
            top: 'api',
            kind: 'unknown',
            reason: 'GraphQL can read or mutate; it is not classified as a read',
        };
    const method = optionValue(args, ['--method', '-X'])?.toUpperCase();
    const fields = hasOption(args, ['--field', '-F', '--raw-field', '-f']);
    const input = hasOption(args, ['--input']);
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
    if (!builtins.has(top)) {
        const indirection = {
            code: 'indirection',
            reason: `"${top}" is not a verified built-in gh command; aliases, extensions, and unknown commands are owner-operated.`,
        };
        return { kind: 'unknown', top, block: indirection, reason: indirection.reason };
    }
    const wantsHelp = argv
        .slice(1)
        .some((arg) => arg === '--help' || arg === '-h' || arg === '--help=true');
    if (wantsHelp)
        return { kind: 'read', top };
    if (top === 'api')
        return classifyApi(argv.slice(1));
    if (READ_COMMAND_FAMILIES.has(top) || top === 'help')
        return { kind: 'read', top };
    const words = leadingWords(argv, 1, 3);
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
