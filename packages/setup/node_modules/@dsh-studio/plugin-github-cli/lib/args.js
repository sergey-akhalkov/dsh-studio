const LONG_BOOL = new Set([
    'help',
    'web',
    'interactive',
    'editor',
    'draft',
    'fill',
    'fill-first',
    'fill-verbose',
    'public',
    'private',
    'internal',
    'clone',
    'push',
    'add-readme',
    'disable-issues',
    'disable-wiki',
    'include-all-branches',
    'fail-on-no-commits',
    'generate-notes',
    'notes-from-tag',
    'latest',
    'prerelease',
    'verify-tag',
    'paginate',
    'silent',
    'slurp',
    'include',
    'verbose',
    'comments',
    'all',
    'closed',
    'merged',
    'open',
    'orphaned',
    'active',
    'log',
    'log-failed',
    'exit-status',
    'watch',
    'show-token',
    'no-expiring',
    'insecure-storage',
    'clipboard',
    'dry-run',
    'no-maintainer-edit',
    'confirm',
    'yes',
    'force',
    'recursive',
    'wait',
    'fail-fast',
    'strict',
    'quiet',
    'no-color',
]);
const LONG_VALUE = new Set([
    'json',
    'jq',
    'template',
    'repo',
    'hostname',
    'limit',
    'state',
    'search',
    'author',
    'assignee',
    'label',
    'milestone',
    'base',
    'head',
    'reviewer',
    'project',
    'recover',
    'source',
    'title',
    'body',
    'body-file',
    'notes',
    'notes-file',
    'notes-start-tag',
    'discussion-category',
    'target',
    'remote',
    'team',
    'gitignore',
    'description',
    'homepage',
    'license',
    'ref',
    'job',
    'attempt',
    'interval',
    'method',
    'header',
    'field',
    'raw-field',
    'input',
    'preview',
    'org',
    'user',
    'branch',
    'fields',
    'query',
    'visibility',
    'app',
    'env',
    'env-file',
    'repos',
    'url',
    'format',
    'order',
    'sort',
    'language',
    'topic',
    'owner',
    'name',
    'file',
    'path',
    'message',
    'since',
    'until',
    'before',
    'after',
    'per-page',
    'page',
    'cursor',
    'status',
    'host',
    'login',
    'scopes',
    'number',
    'id',
    'workflow',
    'event',
    'workflow-id',
    'run-id',
    'release',
    'tag',
    'column',
    'list',
    'repo-file',
    'branch-name',
    'cache',
    'color',
]);
const LONG_OVERRIDES = {
    // `gh workflow run --json` is a boolean switch that reads workflow inputs from stdin.
    workflow: { json: 'bool' },
};
const BASE_SHORT = {
    R: { long: 'repo', kind: 'value' },
    L: { long: 'limit', kind: 'value' },
    w: { long: 'web', kind: 'bool' },
    q: { long: 'jq', kind: 'value' },
    t: { long: 'template', kind: 'value' },
    H: { long: 'head', kind: 'value' },
};
const SHORT_OVERRIDES = {
    api: {
        i: { long: 'include', kind: 'bool' },
        F: { long: 'field', kind: 'value' },
        H: { long: 'header', kind: 'value' },
        q: { long: 'jq', kind: 'value' },
        X: { long: 'method', kind: 'value' },
        p: { long: 'preview', kind: 'value' },
        f: { long: 'raw-field', kind: 'value' },
        t: { long: 'template', kind: 'value' },
    },
    pr: {
        a: { long: 'assignee', kind: 'value' },
        B: { long: 'base', kind: 'value' },
        b: { long: 'body', kind: 'value' },
        F: { long: 'body-file', kind: 'value' },
        d: { long: 'draft', kind: 'bool' },
        e: { long: 'editor', kind: 'bool' },
        f: { long: 'fill', kind: 'bool' },
        H: { long: 'head', kind: 'value' },
        l: { long: 'label', kind: 'value' },
        m: { long: 'milestone', kind: 'value' },
        p: { long: 'project', kind: 'value' },
        r: { long: 'reviewer', kind: 'value' },
        s: { long: 'state', kind: 'value' },
        T: { long: 'template', kind: 'value' },
        t: { long: 'title', kind: 'value' },
        w: { long: 'web', kind: 'bool' },
    },
    issue: {
        a: { long: 'assignee', kind: 'value' },
        b: { long: 'body', kind: 'value' },
        F: { long: 'body-file', kind: 'value' },
        e: { long: 'editor', kind: 'bool' },
        l: { long: 'label', kind: 'value' },
        m: { long: 'milestone', kind: 'value' },
        p: { long: 'project', kind: 'value' },
        s: { long: 'state', kind: 'value' },
        T: { long: 'template', kind: 'value' },
        t: { long: 'title', kind: 'value' },
        w: { long: 'web', kind: 'bool' },
    },
    repo: {
        c: { long: 'clone', kind: 'bool' },
        d: { long: 'description', kind: 'value' },
        g: { long: 'gitignore', kind: 'value' },
        h: { long: 'homepage', kind: 'value' },
        l: { long: 'license', kind: 'value' },
        p: { long: 'template', kind: 'value' },
        r: { long: 'remote', kind: 'value' },
        s: { long: 'source', kind: 'value' },
        t: { long: 'team', kind: 'value' },
    },
    release: {
        d: { long: 'draft', kind: 'bool' },
        n: { long: 'notes', kind: 'value' },
        F: { long: 'notes-file', kind: 'value' },
        p: { long: 'prerelease', kind: 'bool' },
        t: { long: 'title', kind: 'value' },
    },
    run: {
        a: { long: 'attempt', kind: 'value' },
        j: { long: 'job', kind: 'value' },
        v: { long: 'verbose', kind: 'bool' },
    },
    workflow: {
        F: { long: 'field', kind: 'value' },
        f: { long: 'raw-field', kind: 'value' },
        r: { long: 'ref', kind: 'value' },
    },
    project: {
        q: { long: 'jq', kind: 'value' },
        t: { long: 'template', kind: 'value' },
    },
};
function longFlagKind(top, name) {
    const override = LONG_OVERRIDES[top]?.[name];
    if (override !== undefined)
        return override;
    if (LONG_BOOL.has(name))
        return 'bool';
    if (LONG_VALUE.has(name))
        return 'value';
    return undefined;
}
function boolValue(raw) {
    const value = raw.toLowerCase();
    if (value === 'true' || value === '1' || value === 't')
        return true;
    if (value === 'false' || value === '0' || value === 'f')
        return false;
    return undefined;
}
/**
 * Parse gh-like argv conservatively. Known flags follow pflag semantics
 * (repeated boolean/value flags: last wins; repeated values are retained for
 * inspection), short groups are traversed until a value-taking shorthand, and
 * unknown flag shapes mark the result ambiguous instead of guessing.
 */
export function parseGhArgs(args, top) {
    const positionals = [];
    const leadingPositionals = [];
    const bools = new Map();
    const values = new Map();
    const headerValues = [];
    let ambiguous = false;
    let sawFlag = false;
    let unknownShortWeb = false;
    const shorts = {
        ...BASE_SHORT,
        ...(SHORT_OVERRIDES[top] ?? {}),
    };
    const recordValue = (name, value, isHeaderShorthand = false) => {
        const list = values.get(name);
        if (list === undefined)
            values.set(name, [value]);
        else
            list.push(value);
        if (name === 'header' || isHeaderShorthand)
            headerValues.push(value);
    };
    let index = 0;
    while (index < args.length) {
        const arg = args[index];
        if (arg === '--') {
            sawFlag = true;
            positionals.push(...args.slice(index + 1));
            break;
        }
        if (arg === '-' || !arg.startsWith('-')) {
            positionals.push(arg);
            if (!sawFlag)
                leadingPositionals.push(arg);
            index += 1;
            continue;
        }
        sawFlag = true;
        if (arg.startsWith('--')) {
            const body = arg.slice(2);
            const equals = body.indexOf('=');
            const name = equals === -1 ? body : body.slice(0, equals);
            const inline = equals === -1 ? undefined : body.slice(equals + 1);
            const kind = longFlagKind(top, name);
            if (kind === undefined) {
                ambiguous = true;
                index += 1;
                continue;
            }
            if (kind === 'bool') {
                if (inline === undefined)
                    bools.set(name, true);
                else {
                    const parsed = boolValue(inline);
                    if (parsed === undefined)
                        ambiguous = true;
                    else
                        bools.set(name, parsed);
                }
                index += 1;
                continue;
            }
            if (inline !== undefined) {
                recordValue(name, inline);
                index += 1;
                continue;
            }
            const next = args[index + 1];
            if (next === undefined) {
                ambiguous = true;
                index += 1;
                continue;
            }
            recordValue(name, next);
            index += 2;
            continue;
        }
        const chars = arg.slice(1);
        let consumedNext = false;
        let offset = 0;
        while (offset < chars.length) {
            const letter = chars[offset];
            const spec = shorts[letter];
            if (spec === undefined) {
                ambiguous = true;
                const rest = chars.slice(offset);
                if (rest.includes('w'))
                    unknownShortWeb = true;
                const headerIndex = rest.indexOf('H');
                if (headerIndex !== -1) {
                    let candidate = rest.slice(headerIndex + 1);
                    if (candidate.startsWith('='))
                        candidate = candidate.slice(1);
                    if (candidate === '') {
                        const next = args[index + 1];
                        if (next !== undefined) {
                            candidate = next;
                            consumedNext = true;
                        }
                    }
                    if (candidate !== '')
                        headerValues.push(candidate);
                }
                break;
            }
            if (spec.kind === 'bool') {
                bools.set(spec.long, true);
                offset += 1;
                continue;
            }
            let value = chars.slice(offset + 1);
            if (value.startsWith('=')) {
                ambiguous = true;
                value = value.slice(1);
            }
            if (value === '') {
                const next = args[index + 1];
                if (next === undefined) {
                    ambiguous = true;
                    break;
                }
                value = next;
                consumedNext = true;
            }
            recordValue(spec.long, value, letter === 'H');
            break;
        }
        index += consumedNext ? 2 : 1;
    }
    return {
        positionals,
        leadingPositionals,
        bools,
        values,
        ambiguous,
        sawFlag,
        headerValues,
        unknownShortWeb,
    };
}
export function flagBool(parsed, name) {
    return parsed.bools.get(name) === true;
}
export function flagValues(parsed, name) {
    return parsed.values.get(name) ?? [];
}
export function lastFlagValue(parsed, name) {
    const list = flagValues(parsed, name);
    return list.length === 0 ? undefined : list[list.length - 1];
}
export function hasFlagValue(parsed, name) {
    return flagValues(parsed, name).length > 0;
}
