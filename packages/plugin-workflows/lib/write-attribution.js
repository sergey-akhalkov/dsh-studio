import { isAbsolute, relative, resolve } from 'node:path';
/**
 * Attribute this turn's successful OpenSpec writes before the debounced filesystem
 * watcher delivers its event. Paths are resolved against the workspace and
 * normalized so an absolute or `./` form cannot bypass the change attribution.
 */
/** A workspace-relative slash path for one observed write path, or undefined. */
export function normalizedWorkspacePath(workspace, raw) {
    const root = resolve(workspace);
    const absolute = isAbsolute(raw) || /^[A-Za-z]:[\\/]/u.test(raw);
    const candidate = absolute ? resolve(raw) : resolve(root, raw);
    const rel = relative(root, candidate).replaceAll('\\', '/');
    if (rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel))
        return undefined;
    return rel;
}
/**
 * The latest successful change-artifact write this turn, as a normalized
 * workspace-relative path. A failed, review, or out-of-workspace write is not
 * an attribution.
 */
export function attributedSpecWrite(workspace, calls, turn) {
    for (const call of [...calls].reverse()) {
        if (turn !== undefined && call.turn !== undefined && call.turn !== turn)
            continue;
        if (call.name !== 'write' && call.name !== 'edit')
            continue;
        if (call.ok === false)
            continue;
        const raw = call.arguments.file_path ?? call.arguments.path;
        if (typeof raw !== 'string')
            continue;
        const rel = normalizedWorkspacePath(workspace, raw);
        if (rel === undefined)
            continue;
        if (!/^openspec\/changes\/[^/]+\//u.test(rel))
            continue;
        if (/\/reviews\//u.test(rel))
            continue;
        return rel;
    }
    return undefined;
}
const CHANGE_CREATION = /(?:^|[;&|]\s*)openspec(?:\.cmd|\.exe)?\s+new\s+change\s+([a-z0-9][a-z0-9-]*)/u;
/**
 * The destination a write command acts on, never a value argument or a printed
 * example. Quoted spans are masked first, so `-Path` text inside a quoted
 * `-Value` is invisible while a quoted destination is still resolved.
 */
/** Whether this character starts an escape in the active shell and quote. */
function isEscape(text, index, quote, powershell) {
    const char = text[index] ?? '';
    if (quote === "'")
        return false;
    if (char === '`')
        return powershell;
    if (char !== '\\')
        return false;
    // PowerShell keeps backslashes literal outside and inside double quotes.
    if (powershell)
        return false;
    if (quote === '"') {
        const next = text[index + 1];
        return next === '"' || next === '\\' || next === '`' || next === '$';
    }
    return true;
}
function maskQuoted(text, powershell) {
    const values = [];
    let masked = '';
    let index = 0;
    while (index < text.length) {
        const char = text[index] ?? '';
        if (isEscape(text, index, undefined, powershell)) {
            // An escaped operator is literal text; an escaped letter stays a letter.
            const next = text[index + 1] ?? '';
            // Keep escaped whitespace inside its token; decode it after tokenizing.
            masked += /[<>&|;`]/u.test(next) ? '\u0002' : /\s/u.test(next) ? '\u0003' : next;
            index += 2;
            continue;
        }
        if (char === "'") {
            // PowerShell single quotes are literal; only '' escapes a quote.
            let content = '';
            index += 1;
            while (index < text.length) {
                const inner = text[index] ?? '';
                if (inner === "'" && text[index + 1] === "'" && powershell) {
                    content += "'";
                    index += 2;
                    continue;
                }
                if (inner === "'") {
                    index += 1;
                    break;
                }
                content += inner;
                index += 1;
            }
            masked += `\u0000${String(values.length)}\u0000`;
            values.push(content);
            continue;
        }
        if (char === '"') {
            // A backtick escapes here; a backslash only escapes a few characters,
            // so Windows path separators survive in a double-quoted destination.
            let content = '';
            index += 1;
            while (index < text.length) {
                const inner = text[index] ?? '';
                if (inner === '`' && powershell) {
                    content += text[index + 1] ?? '';
                    index += 2;
                    continue;
                }
                if (inner === '\\' && !powershell) {
                    const next = text[index + 1] ?? '';
                    if (next === '"' || next === '\\' || next === '`' || next === '$') {
                        content += next;
                        index += 2;
                        continue;
                    }
                    content += '\\';
                    index += 1;
                    continue;
                }
                if (inner === '"') {
                    index += 1;
                    break;
                }
                content += inner;
                index += 1;
            }
            masked += `\u0000${String(values.length)}\u0000`;
            values.push(content);
            continue;
        }
        masked += char;
        index += 1;
    }
    return { masked, values };
}
const FIELD_BREAK = String.fromCharCode(3);
// Built at runtime because the sentinels are control characters, which Biome refuses in literals.
const MASKED_VALUE = new RegExp(`${String.fromCharCode(0)}(\\d+)${String.fromCharCode(0)}`, 'gu');
function resolveMasked(token, values) {
    return token
        .replaceAll(FIELD_BREAK, ' ')
        .replace(MASKED_VALUE, (_, index) => values[Number(index)] ?? '');
}
const WRITER_AT_START = /^(?:Set-Content|Add-Content|Out-File|New-Item|tee|Copy-Item|Move-Item|Rename-Item|Remove-Item|cp|mv|rm|touch)\b/iu;
// copy/move/touch target the last positional; rename targets its source path.
const LAST_DESTINATION = new Set(['copy-item', 'move-item', 'cp', 'mv', 'touch']);
function shellDestinations(command, powershell) {
    const { masked, values } = maskQuoted(command, powershell);
    const destinations = [];
    // Only a writer that starts the stage executes; a printed writer name does not.
    const atStart = masked.trimStart();
    const writer = WRITER_AT_START.exec(atStart);
    if (writer !== null) {
        const writerName = writer[0].toLowerCase();
        const rest = atStart.slice(writer[0].length);
        const tokens = rest.match(/\d*[<>]+|[^><\s]+/gu) ?? [];
        const consumed = new Set();
        const namedTokens = LAST_DESTINATION.has(writerName)
            ? ['destination']
            : ['path', 'literalpath', 'filepath', 'destination'];
        const namedValues = [];
        for (let index = 0; index < tokens.length; index += 1) {
            const token = tokens[index] ?? '';
            const inline = new RegExp(`^-(?:${namedTokens.join('|')}):(.+)$`, 'iu').exec(token);
            if (inline !== null) {
                namedValues.push(resolveMasked(inline[1] ?? '', values));
                consumed.add(index);
                continue;
            }
            const bare = new RegExp(`^-(?:${namedTokens.join('|')})$`, 'iu').exec(token);
            if (bare !== null) {
                consumed.add(index);
                const next = tokens[index + 1];
                if (next !== undefined) {
                    namedValues.push(resolveMasked(next, values));
                    consumed.add(index + 1);
                    index += 1;
                }
            }
        }
        if (namedValues.length > 0) {
            destinations.push(...namedValues);
        }
        else {
            let skipValue = false;
            let skipOperand = false;
            const positionals = [];
            for (const [index, token] of tokens.entries()) {
                if (consumed.has(index))
                    continue;
                if (/^\d*[<>]/u.test(token)) {
                    // A redirection operand belongs to the operator, not the writer.
                    skipOperand = true;
                    continue;
                }
                if (skipOperand) {
                    skipOperand = false;
                    continue;
                }
                if (skipValue) {
                    skipValue = false;
                    continue;
                }
                if (/^-(?:Value|Credential|Encoding|Force|NoNewline|Stream|AsByteStream|ItemType|InputObject|Width|Variable|ErrorAction|ErrorVariable|WarningAction|WarningVariable|OutVariable|OutBuffer|PipelineVariable|InformationAction|InformationVariable|Filter|Include|Exclude|NewName|ea|ev|wa|wv|ov|ob|pv|ia|iv)\b/iu.test(token)) {
                    skipValue =
                        !token.includes(':') &&
                            /^-(?:Value|Credential|Encoding|Stream|ItemType|InputObject|Width|Variable|ErrorAction|ErrorVariable|WarningAction|WarningVariable|OutVariable|OutBuffer|PipelineVariable|InformationAction|InformationVariable|Filter|Include|Exclude|NewName|ea|ev|wa|wv|ov|ob|pv|ia|iv)\b/iu.test(token);
                    continue;
                }
                if (token.startsWith('-'))
                    continue;
                positionals.push(resolveMasked(token, values));
            }
            if (writerName === 'tee')
                destinations.push(...positionals);
            else if (positionals.length > 0) {
                const destination = LAST_DESTINATION.has(writerName) ? positionals.at(-1) : positionals[0];
                if (destination !== undefined)
                    destinations.push(destination);
            }
        }
    }
    // Every real output target counts; duplication and null devices do not.
    for (const match of masked.matchAll(/>+\s*([^><\s]+)/gu)) {
        const target = resolveMasked(match[1] ?? '', values);
        if (/^&\d+$/u.test(target) ||
            target === 'NUL' ||
            target === '/dev/null' ||
            /^\$null$/iu.test(target)) {
            continue;
        }
        destinations.push(target);
    }
    return destinations;
}
/** Split shell text on separators that are outside quotes. */
function splitSegments(text, powershell) {
    const segments = [];
    let current = '';
    let quote;
    let skipNext = false;
    const push = () => {
        const skipped = skipNext;
        segments.push({ text: current, skipped });
        current = '';
        skipNext = false;
        return skipped;
    };
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index] ?? '';
        if (isEscape(text, index, quote, powershell)) {
            current += char + (text[index + 1] ?? '');
            index += 1;
            continue;
        }
        if (quote === "'" && char === "'" && text[index + 1] === "'" && powershell) {
            current += "''";
            index += 1;
            continue;
        }
        if (quote !== undefined) {
            current += char;
            if (char === quote)
                quote = undefined;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            current += char;
            continue;
        }
        if (char === ';' ||
            char === '\n' ||
            char === '\r' ||
            (char === '&' && text[index + 1] === '&') ||
            char === '|') {
            const leftText = current;
            const skippedBranch = push();
            if (char === '&' && text[index + 1] === '&') {
                index += 1;
            }
            else if (char === '|') {
                if (text[index + 1] === '|') {
                    // A literal false left side runs the right branch; `true` skips it.
                    skipNext = !/^\s*(?:false|0)\s*$/u.test(leftText);
                    index += 1;
                }
                else {
                    // A pipeline stage belongs to the branch it continues.
                    skipNext = skippedBranch;
                }
            }
            if (char === '\r' && text[index + 1] === '\n')
                index += 1;
            continue;
        }
        current += char;
    }
    segments.push({ text: current, skipped: skipNext });
    return segments;
}
/** Remove unquoted comments while keeping quoted text and its destinations. */
function stripComments(text, powershell) {
    let output = '';
    let quote;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index] ?? '';
        if (isEscape(text, index, quote, powershell)) {
            output += char + (text[index + 1] ?? '');
            index += 1;
            continue;
        }
        if (quote === "'" && char === "'" && text[index + 1] === "'" && powershell) {
            output += "''";
            index += 1;
            continue;
        }
        if (quote !== undefined) {
            output += char;
            if (char === quote)
                quote = undefined;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            output += char;
            continue;
        }
        if (char === '#' && (index === 0 || /[\s;&|]/u.test(text[index - 1] ?? ''))) {
            const newline = text.indexOf('\n', index);
            if (newline === -1)
                break;
            output += '\n';
            index = newline;
            continue;
        }
        output += char;
    }
    return output;
}
/** Drop quotes and unquoted comments so only executed text is inspected. */
function executedText(text, powershell) {
    let output = '';
    let quote;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index] ?? '';
        if (isEscape(text, index, quote, powershell)) {
            if (quote === undefined)
                output += char + (text[index + 1] ?? '');
            index += 1;
            continue;
        }
        if (quote === "'" && char === "'" && text[index + 1] === "'" && powershell) {
            index += 1;
            continue;
        }
        if (quote !== undefined) {
            if (char === quote)
                quote = undefined;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            continue;
        }
        if (char === '#' && (index === 0 || /[\s;&|]/u.test(text[index - 1] ?? ''))) {
            // A comment runs to the end of its line; later lines still execute.
            const newline = text.indexOf('\n', index);
            if (newline === -1)
                break;
            index = newline;
            continue;
        }
        output += char;
    }
    return output;
}
/** Whether a directory is the workspace root or one of its descendants. */
export function isWorkspaceDirectory(workspace, directory) {
    const root = resolve(workspace);
    const rel = relative(root, resolve(directory)).replaceAll('\\', '/');
    return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
}
/**
 * Deterministic write destinations of one shell tool call. A non-write
 * command returns empty paths; a destination escaping the workspace sets
 * `escaped` so a Change Lead write gate can fail closed.
 */
export function shellWritePaths(workspace, exec) {
    if (typeof exec.arguments !== 'object' || exec.arguments === null) {
        return { paths: [], escaped: false };
    }
    const args = exec.arguments;
    const command = args.command;
    if (typeof command !== 'string')
        return { paths: [], escaped: false };
    const powershell = exec.name === 'pwsh';
    const normalized = command.replace(/^(?:(?:rtk|pnpm exec)\s+)+/u, '').trim();
    const workdir = typeof args.workdir === 'string'
        ? args.workdir
        : typeof args.cwd === 'string'
            ? args.cwd
            : undefined;
    const resolvedWorkdir = workdir === undefined ? undefined : isAbsolute(workdir) ? workdir : resolve(workspace, workdir);
    const executable = stripComments(normalized, powershell);
    const executed = executedText(executable, powershell).trim();
    if (executed === '')
        return { paths: [], escaped: false };
    const paths = new Set();
    let escaped = false;
    for (const segment of splitSegments(executable, powershell)) {
        if (segment.skipped)
            continue;
        const rawSegment = stripComments(segment.text, powershell);
        const quotedCreation = /^\s*openspec(?:\.cmd|\.exe)?\s+new\s+change\s+["']?([a-z0-9][a-z0-9-]*)["']?/iu.exec(rawSegment);
        if (quotedCreation !== null) {
            if (resolvedWorkdir !== undefined && !isWorkspaceDirectory(workspace, resolvedWorkdir)) {
                escaped = true;
                continue;
            }
            paths.add(`openspec/changes/${quotedCreation[1] ?? ''}`);
            continue;
        }
        const executedSegment = executedText(segment.text, powershell).trim();
        if (executedSegment === '')
            continue;
        const creation = CHANGE_CREATION.exec(executedSegment);
        if (creation !== null) {
            if (resolvedWorkdir !== undefined && !isWorkspaceDirectory(workspace, resolvedWorkdir)) {
                escaped = true;
                continue;
            }
            paths.add(`openspec/changes/${creation[1] ?? ''}`);
            continue;
        }
        const decodedSegment = executedSegment.replace(/\\(.)/gu, '$1').replace(/`(.)/gu, '$1');
        const writerAtStart = WRITER_AT_START.test(decodedSegment);
        const hasRedirect = />/u.test(executedSegment);
        if (!writerAtStart && !hasRedirect)
            continue;
        for (const raw of shellDestinations(segment.text, powershell)) {
            const candidate = isAbsolute(raw) || /^[A-Za-z]:[\\/]/u.test(raw)
                ? raw
                : resolvedWorkdir === undefined
                    ? raw
                    : resolve(resolvedWorkdir, raw);
            const rel = normalizedWorkspacePath(workspace, candidate);
            if (rel === undefined) {
                escaped = true;
                continue;
            }
            paths.add(rel);
        }
    }
    return { paths: [...paths].sort(), escaped };
}
/**
 * Write destinations a successful foreground shell command actually changed.
 * Dry-run switches and shell comparison expressions do not confirm a write,
 * unlike the conservative potential-write view used by protection gates.
 */
function maskBashExpressions(text) {
    let output = '';
    let quote;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index] ?? '';
        if (isEscape(text, index, quote, false)) {
            const pair = char + (text[index + 1] ?? '');
            output += pair;
            index += 1;
            continue;
        }
        if (quote !== undefined) {
            output += char;
            if (char === quote)
                quote = undefined;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            output += char;
            continue;
        }
        if (char === '$' && text[index + 1] === '(' && text[index + 2] === '(') {
            let depth = 0;
            let cursor = index + 3;
            let innerQuote;
            let closed = false;
            let hasSubstitution = false;
            for (; cursor < text.length; cursor += 1) {
                const current = text[cursor] ?? '';
                if (current === '`' || (current === '$' && text[cursor + 1] === '(')) {
                    hasSubstitution = true;
                }
                if (isEscape(text, cursor, innerQuote, false)) {
                    cursor += 1;
                    continue;
                }
                if (innerQuote !== undefined) {
                    if (current === innerQuote)
                        innerQuote = undefined;
                    continue;
                }
                if (current === '"' || current === "'") {
                    innerQuote = current;
                    continue;
                }
                if (current === '(') {
                    depth += 1;
                    continue;
                }
                if (current === ')') {
                    if (depth === 0 && text[cursor + 1] === ')') {
                        cursor += 1;
                        closed = true;
                        break;
                    }
                    if (depth > 0)
                        depth -= 1;
                }
            }
            if (closed && !hasSubstitution) {
                output += ' '.repeat(Math.max(0, cursor - index + 1));
                index = cursor;
                continue;
            }
            output += char;
            continue;
        }
        const conditional = char === '[' && text[index + 1] === '[';
        const arithmetic = char === '(' && text[index + 1] === '(';
        if (!conditional && !arithmetic) {
            output += char;
            continue;
        }
        const before = text.slice(0, index);
        const commandStart = /(?:^|[;&|()\n\r]|\b(?:if|elif|while|until|then|else|do)\s+)\s*(?:!\s*)*$/u.test(before);
        if (!commandStart) {
            output += char;
            continue;
        }
        let depth = 0;
        let innerQuote;
        let cursor = index + 2;
        let closed = false;
        let hasSubstitution = false;
        for (; cursor < text.length; cursor += 1) {
            const current = text[cursor] ?? '';
            if (current === '$' && text[cursor + 1] === '(') {
                hasSubstitution = true;
            }
            if (isEscape(text, cursor, innerQuote, false)) {
                cursor += 1;
                continue;
            }
            if (innerQuote !== undefined) {
                if (current === innerQuote)
                    innerQuote = undefined;
                continue;
            }
            if (current === '"' || current === "'") {
                innerQuote = current;
                continue;
            }
            if (conditional) {
                if (current === '[')
                    depth += 1;
                else if (current === ']' && depth > 0)
                    depth -= 1;
                else if (current === ']' && text[cursor + 1] === ']' && depth === 0) {
                    cursor += 1;
                    closed = true;
                    break;
                }
            }
            else {
                if (current === '(')
                    depth += 1;
                else if (current === ')') {
                    if (depth === 0 && text[cursor + 1] === ')') {
                        cursor += 1;
                        closed = true;
                        break;
                    }
                    if (depth > 0)
                        depth -= 1;
                }
            }
        }
        if (!closed || hasSubstitution) {
            output += char;
            continue;
        }
        output += ' '.repeat(Math.max(0, cursor - index + 1));
        index = cursor;
    }
    return output;
}
export function confirmedShellWritePaths(workspace, exec) {
    if (typeof exec.arguments !== 'object' || exec.arguments === null) {
        return { paths: [], escaped: false };
    }
    const args = exec.arguments;
    const command = args.command;
    if (typeof command !== 'string')
        return { paths: [], escaped: false };
    const powershell = exec.name === 'pwsh';
    const normalized = command.replace(/^(?:(?:rtk|pnpm exec)\s+)+/u, '').trim();
    const executable = powershell
        ? stripComments(normalized, powershell)
        : maskBashExpressions(stripComments(normalized, powershell));
    const kept = [];
    for (const segment of splitSegments(executable, powershell)) {
        if (segment.skipped)
            continue;
        const raw = stripComments(segment.text, powershell);
        const executed = executedText(raw, powershell).trim();
        if (executed === '')
            continue;
        if (powershell && /(?:^|\s)-WhatIf(?::(?:\$true|true|1))?(?=\s|$)/iu.test(executed))
            continue;
        kept.push(raw);
    }
    if (kept.length === 0)
        return { paths: [], escaped: false };
    return shellWritePaths(workspace, {
        ...exec,
        arguments: { ...args, command: kept.join('; ') },
    });
}
/** Whether one command segment is a successful Git commit rather than a read or dry run. */
function segmentIsGitCommit(segment) {
    const tokens = segment
        .trim()
        .split(/\s+/u)
        .filter((token) => token !== '');
    if (tokens.length === 0)
        return false;
    let index = tokens[0] === '&' ? 1 : 0;
    const command = (tokens[index] ?? '')
        .replace(/^.*[\\/]/u, '')
        .replace(/\.(?:cmd|exe)$/iu, '')
        .toLowerCase();
    if (command !== 'git')
        return false;
    index += 1;
    while (index < tokens.length) {
        const token = tokens[index] ?? '';
        if (token === 'commit') {
            const rest = tokens.slice(index + 1).join(' ');
            return !/(?:^|\s)(?:--dry-run|--help|-h)(?=\s|$)/u.test(rest);
        }
        if (token === '-C' ||
            token === '-c' ||
            token === '--git-dir' ||
            token === '--work-tree' ||
            token === '--namespace') {
            index += 2;
            continue;
        }
        if (token.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) {
            index += 1;
            continue;
        }
        return false;
    }
    return false;
}
/** Whether a successful foreground shell result confirmed a new Git revision. */
export function confirmedGitCommit(exec) {
    if (typeof exec.arguments !== 'object' || exec.arguments === null)
        return false;
    const command = exec.arguments.command;
    if (typeof command !== 'string')
        return false;
    const powershell = exec.name === 'pwsh';
    const normalized = command.replace(/^(?:(?:rtk|pnpm exec)\s+)+/u, '').trim();
    const executable = powershell
        ? stripComments(normalized, powershell)
        : maskBashExpressions(stripComments(normalized, powershell));
    for (const segment of splitSegments(executable, powershell)) {
        if (segment.skipped)
            continue;
        const raw = stripComments(segment.text, powershell);
        const executed = executedText(raw, powershell).trim();
        if (executed === '')
            continue;
        if (segmentIsGitCommit(executed))
            return true;
    }
    return false;
}
/**
 * The change this turn made, from a successful write/edit of its artifacts or
 * the documented successful `openspec new change <name>` creation command. A
 * session that creates a change through the shell is involved too.
 */
/** The changes one successful observation touched. */
function changesOfCall(workspace, call) {
    const changes = new Set();
    const addChange = (name) => {
        if (name !== undefined)
            changes.add(name);
    };
    const powershell = call.name === 'pwsh';
    const rawPath = call.arguments.file_path ?? call.arguments.path;
    if ((call.name === 'write' || call.name === 'edit') && typeof rawPath === 'string') {
        const rel = normalizedWorkspacePath(workspace, rawPath);
        if (rel !== undefined &&
            /^openspec\/changes\/[^/]+\//u.test(rel) &&
            !/\/reviews\//u.test(rel)) {
            addChange(/^openspec\/changes\/([^/]+)\//u.exec(rel)?.[1]);
        }
    }
    const command = call.arguments.command;
    if (typeof command !== 'string')
        return [...changes];
    // Strip wrappers only at the executable start; a quoted path may contain them.
    const normalized = command.replace(/^(?:(?:rtk|pnpm exec)\s+)+/u, '').trim();
    const workdir = typeof call.arguments.workdir === 'string'
        ? call.arguments.workdir
        : typeof call.arguments.cwd === 'string'
            ? call.arguments.cwd
            : undefined;
    if (workdir !== undefined && !isWorkspaceDirectory(workspace, workdir)) {
        return [...changes];
    }
    const executable = stripComments(normalized, powershell);
    const executed = executedText(executable, powershell).trim();
    if (executed === '')
        return [...changes];
    // One shell call may execute several writes; each segment counts, and a
    // creation command can follow a read or a comment on an earlier line.
    for (const segment of splitSegments(executable, powershell)) {
        if (segment.skipped)
            continue;
        const rawSegment = stripComments(segment.text, powershell);
        // A creation command may quote its name; parse it with the quotes intact.
        const quotedCreation = /^\s*openspec(?:\.cmd|\.exe)?\s+new\s+change\s+["']?([a-z0-9][a-z0-9-]*)["']?/iu.exec(rawSegment);
        if (quotedCreation !== null) {
            addChange(quotedCreation[1]);
            continue;
        }
        const executedSegment = executedText(segment.text, powershell).trim();
        if (executedSegment === '')
            continue;
        const creation = CHANGE_CREATION.exec(executedSegment);
        if (creation !== null) {
            addChange(creation[1]);
            continue;
        }
        // A writer must start the stage or follow a redirect; a printed writer name
        // in an argument does not execute anything.
        // Decode escaped letters before deciding whether a writer starts the stage
        // (`t\ee` and Set-C`ontent resolve to supported writers).
        const decodedSegment = executedSegment.replace(/\\(.)/gu, '$1').replace(/`(.)/gu, '$1');
        const writerAtStart = WRITER_AT_START.test(decodedSegment);
        const hasRedirect = />/u.test(executedSegment);
        if (!writerAtStart && !hasRedirect)
            continue;
        // The destination is parsed from the original text so a quoted path is kept.
        for (const raw of shellDestinations(segment.text, powershell)) {
            const candidate = isAbsolute(raw) || /^[A-Za-z]:[\\/]/u.test(raw)
                ? raw
                : workdir === undefined
                    ? raw
                    : resolve(workdir, raw);
            const rel = normalizedWorkspacePath(workspace, candidate);
            if (rel !== undefined &&
                /^openspec\/changes\/[^/]+\//u.test(rel) &&
                !/\/reviews\//u.test(rel)) {
                addChange(/^openspec\/changes\/([^/]+)\//u.exec(rel)?.[1]);
            }
        }
    }
    return [...changes];
}
/**
 * Every change this turn made, from successful write/edit observations and the
 * documented creation and shell-write commands. A turn may touch more than one.
 */
export function attributedChangeNames(workspace, calls, turn) {
    const changes = new Set();
    for (const call of calls) {
        if (turn !== undefined && call.turn !== undefined && call.turn !== turn)
            continue;
        if (call.ok === false)
            continue;
        for (const change of changesOfCall(workspace, call))
            changes.add(change);
    }
    return [...changes];
}
/** The latest change this turn made, for callers that need one. */
export function attributedChangeName(workspace, calls, turn) {
    return attributedChangeNames(workspace, calls, turn).at(-1);
}
