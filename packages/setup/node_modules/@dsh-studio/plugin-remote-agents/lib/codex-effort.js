/** Cluster policy: force max Codex reasoning effort on this member's native Codex config. */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
export const CODEX_EFFORT_KEYS = ['model_reasoning_effort', 'plan_mode_reasoning_effort'];
export const CODEX_EFFORT_MAX = 'max';
const WHITESPACE = new Set([' ', '\t', '\r', '\n']);
function isWhitespace(value) {
    return value !== undefined && WHITESPACE.has(value);
}
function skipLine(text, index) {
    let cursor = index;
    while (cursor < text.length && text[cursor] !== '\n')
        cursor += 1;
    return cursor;
}
function skipBasicString(text, start) {
    let cursor = start + 1;
    while (cursor < text.length) {
        const char = text[cursor];
        if (char === '\\') {
            cursor += 2;
            continue;
        }
        if (char === '"' || char === '\n' || char === '\r')
            return cursor + 1;
        cursor += 1;
    }
    return cursor;
}
function skipLiteralString(text, start) {
    let cursor = start + 1;
    while (cursor < text.length) {
        const char = text[cursor];
        if (char === "'" || char === '\n' || char === '\r')
            return cursor + 1;
        cursor += 1;
    }
    return cursor;
}
function skipMultilineBasic(text, start) {
    let cursor = start + 3;
    while (cursor < text.length) {
        const char = text[cursor];
        if (char === '\\') {
            cursor += 2;
            continue;
        }
        if (char === '"' && text[cursor + 1] === '"' && text[cursor + 2] === '"') {
            cursor += 3;
            while (text[cursor] === '"')
                cursor += 1;
            return cursor;
        }
        cursor += 1;
    }
    return cursor;
}
function skipMultilineLiteral(text, start) {
    let cursor = start + 3;
    while (cursor < text.length) {
        if (text[cursor] === "'" && text[cursor + 1] === "'" && text[cursor + 2] === "'") {
            cursor += 3;
            while (text[cursor] === "'")
                cursor += 1;
            return cursor;
        }
        cursor += 1;
    }
    return cursor;
}
function skipValueEnd(text, start) {
    if (text.startsWith('"""', start))
        return skipMultilineBasic(text, start);
    if (text.startsWith("'''", start))
        return skipMultilineLiteral(text, start);
    const first = text[start];
    if (first === '"')
        return skipBasicString(text, start);
    if (first === "'")
        return skipLiteralString(text, start);
    if (first === '[' || first === '{') {
        let depth = 0;
        let cursor = start;
        while (cursor < text.length) {
            const char = text[cursor];
            if (char === '#') {
                cursor = skipLine(text, cursor);
                continue;
            }
            if (text.startsWith('"""', cursor)) {
                cursor = skipMultilineBasic(text, cursor);
                continue;
            }
            if (text.startsWith("'''", cursor)) {
                cursor = skipMultilineLiteral(text, cursor);
                continue;
            }
            if (char === '"') {
                cursor = skipBasicString(text, cursor);
                continue;
            }
            if (char === "'") {
                cursor = skipLiteralString(text, cursor);
                continue;
            }
            if (char === '[' || char === '{') {
                depth += 1;
                cursor += 1;
                continue;
            }
            if (char === ']' || char === '}') {
                depth -= 1;
                cursor += 1;
                if (depth === 0)
                    return cursor;
                continue;
            }
            cursor += 1;
        }
        return cursor;
    }
    let cursor = start;
    while (cursor < text.length && text[cursor] !== '\n' && text[cursor] !== '#')
        cursor += 1;
    while (cursor > start && isWhitespace(text[cursor - 1]))
        cursor -= 1;
    return cursor;
}
function parseKey(text, start) {
    const quote = text[start];
    if (quote === '"' || quote === "'") {
        let cursor = start + 1;
        let key = '';
        while (cursor < text.length) {
            const char = text[cursor];
            if (char === undefined || char === '\n' || char === '\r')
                return undefined;
            if (quote === '"' && char === '\\') {
                const next = text[cursor + 1];
                if (next === undefined)
                    return undefined;
                key += next === 'n' ? '\n' : next === 't' ? '\t' : next;
                cursor += 2;
                continue;
            }
            if (char === quote)
                return { key, end: cursor + 1 };
            key += char;
            cursor += 1;
        }
        return undefined;
    }
    let cursor = start;
    while (cursor < text.length) {
        const char = text[cursor];
        if (char === undefined ||
            isWhitespace(char) ||
            char === '=' ||
            char === '.' ||
            char === ']' ||
            char === '}' ||
            char === '[' ||
            char === '{' ||
            char === ',' ||
            char === '#') {
            break;
        }
        cursor += 1;
    }
    if (cursor === start)
        return undefined;
    return { key: text.slice(start, cursor), end: cursor };
}
/** Force both top-level target values to `"max"`, preserving all unrelated bytes. */
export function updateCodexEffortText(text) {
    const found = new Set();
    const edits = [];
    let firstTable = -1;
    let cursor = 0;
    while (cursor < text.length) {
        const char = text[cursor];
        if (isWhitespace(char)) {
            cursor += 1;
            continue;
        }
        if (char === '#') {
            cursor = skipLine(text, cursor);
            continue;
        }
        if (char === '[') {
            firstTable = cursor;
            break;
        }
        const parsed = parseKey(text, cursor);
        if (parsed === undefined) {
            cursor = skipLine(text, cursor);
            continue;
        }
        cursor = parsed.end;
        while (cursor < text.length &&
            (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\r')) {
            cursor += 1;
        }
        if (text[cursor] !== '=') {
            cursor = skipLine(text, cursor);
            continue;
        }
        cursor += 1;
        while (cursor < text.length && isWhitespace(text[cursor]))
            cursor += 1;
        const valueStart = cursor;
        const valueEnd = skipValueEnd(text, valueStart);
        if (CODEX_EFFORT_KEYS.includes(parsed.key)) {
            found.add(parsed.key);
            const desired = `"${CODEX_EFFORT_MAX}"`;
            if (text.slice(valueStart, valueEnd) !== desired) {
                edits.push({ start: valueStart, end: valueEnd, text: desired });
            }
        }
        cursor = Math.max(valueEnd, cursor + 1);
    }
    const missing = CODEX_EFFORT_KEYS.filter((key) => !found.has(key));
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    if (missing.length > 0) {
        const block = `${missing.map((key) => `${key} = "${CODEX_EFFORT_MAX}"`).join(newline)}${newline}`;
        if (firstTable >= 0) {
            edits.push({ start: firstTable, end: firstTable, text: block });
        }
        else {
            const separator = text.length > 0 && !text.endsWith('\n') ? newline : '';
            edits.push({ start: text.length, end: text.length, text: separator + block });
        }
    }
    let result = text;
    for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
        result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    }
    return result;
}
export function codexConfigPath(env = process.env, home = homedir()) {
    const codexHome = env.CODEX_HOME?.trim();
    return join(codexHome !== undefined && codexHome !== '' ? codexHome : join(home, '.codex'), 'config.toml');
}
const EXCLUSIVE_WRITER_SCRIPT = [
    "$ErrorActionPreference = 'Stop'",
    '$path = $env:DSH_CODEX_EFFORT_PATH',
    '$expected = [Convert]::FromBase64String($env:DSH_CODEX_EFFORT_EXPECTED)',
    '$replacement = [Convert]::FromBase64String($env:DSH_CODEX_EFFORT_REPLACEMENT)',
    '$backupPath = "$path.dsh-studio-backup"',
    'function Write-Result($status, $message) {',
    '  [Console]::Out.WriteLine((@{ status = $status; message = $message } | ConvertTo-Json -Compress))',
    '}',
    '$stream = $null',
    'try {',
    '  $directory = [System.IO.Path]::GetDirectoryName($path)',
    '  if ($directory -and -not [System.IO.Directory]::Exists($directory)) { [void][System.IO.Directory]::CreateDirectory($directory) }',
    '  $exists = [System.IO.File]::Exists($path)',
    '  if ($exists) {',
    '    try {',
    '      $stream = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)',
    '    } catch {',
    '      Write-Result "error" $_.Exception.Message',
    '      exit 1',
    '    }',
    '    $length = [int]$stream.Length',
    '    $current = New-Object byte[] $length',
    '    $read = 0',
    '    while ($read -lt $length) {',
    '      $count = $stream.Read($current, $read, $length - $read)',
    '      if ($count -le 0) { break }',
    '      $read += $count',
    '    }',
    '    if ($read -ne $length) { throw "short read" }',
    '    if ($current.Length -ne $expected.Length) { Write-Result "conflict" "snapshot length differs"; exit 0 }',
    '    for ($index = 0; $index -lt $current.Length; $index++) {',
    '      if ($current[$index] -ne $expected[$index]) { Write-Result "conflict" "snapshot bytes differ"; exit 0 }',
    '    }',
    '    [System.IO.File]::WriteAllBytes($backupPath, $current)',
    '    try {',
    '      $stream.SetLength(0)',
    '      $stream.Position = 0',
    '      $stream.Write($replacement, 0, $replacement.Length)',
    '      $stream.Flush($true)',
    '    } catch {',
    '      try {',
    '        $stream.SetLength(0)',
    '        $stream.Position = 0',
    '        $stream.Write($current, 0, $current.Length)',
    '        $stream.Flush($true)',
    '      } catch { }',
    '      throw',
    '    }',
    '  } else {',
    '    if ($expected.Length -ne 0) { Write-Result "conflict" "file disappeared"; exit 0 }',
    '    try {',
    '      $stream = [System.IO.File]::Open($path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)',
    '    } catch {',
    '      if ([System.IO.File]::Exists($path)) { Write-Result "conflict" "file appeared"; exit 0 }',
    '      throw',
    '    }',
    '    $stream.Write($replacement, 0, $replacement.Length)',
    '    $stream.Flush($true)',
    '  }',
    '  Write-Result "written" ""',
    '  exit 0',
    '} catch {',
    '  Write-Result "error" $_.Exception.Message',
    '  exit 1',
    '} finally {',
    '  if ($null -ne $stream) { $stream.Dispose() }',
    '}',
].join('\n');
function powershellExecutable() {
    const override = process.env.PWSH?.trim();
    if (override !== undefined && override !== '')
        return override;
    if (process.platform === 'win32') {
        const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
        if (systemRoot !== undefined && systemRoot !== '') {
            const windowsPowerShell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
            if (existsSync(windowsPowerShell))
                return windowsPowerShell;
        }
        return 'powershell.exe';
    }
    return 'pwsh';
}
/** Commit a config update while holding an OS-exclusive file handle. */
export function commitCodexConfigExclusive(path, expected, replacement) {
    const result = spawnSync(powershellExecutable(), [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        EXCLUSIVE_WRITER_SCRIPT,
    ], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
        env: {
            ...process.env,
            DSH_CODEX_EFFORT_PATH: path,
            DSH_CODEX_EFFORT_EXPECTED: expected.toString('base64'),
            DSH_CODEX_EFFORT_REPLACEMENT: replacement.toString('base64'),
        },
    });
    if (result.error !== undefined)
        throw result.error;
    const output = result.stdout.trim().split(/\r?\n/u).at(-1) ?? '';
    let parsed;
    try {
        parsed = JSON.parse(output);
    }
    catch {
        throw new Error(`Codex config writer returned no result (exit ${String(result.status)}): ${result.stderr.trim() || output}`);
    }
    if (parsed.status === 'written')
        return { status: 'written' };
    if (parsed.status === 'conflict')
        return { status: 'conflict' };
    throw new Error(`Codex config writer failed: ${typeof parsed.message === 'string' ? parsed.message : output}`);
}
export function ensureCodexMaxEffortInFile(path, options = {}) {
    const commit = options.commit ?? commitCodexConfigExclusive;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        let current;
        try {
            current = readFileSync(path);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                current = Buffer.alloc(0);
            else
                throw error;
        }
        const raw = current.toString('utf8');
        const hasBom = raw.startsWith('\uFEFF');
        const body = hasBom ? raw.slice(1) : raw;
        const nextBody = updateCodexEffortText(body);
        const replacement = Buffer.from(hasBom ? `\uFEFF${nextBody}` : nextBody, 'utf8');
        if (replacement.equals(current))
            return 'unchanged';
        if (commit(path, current, replacement).status === 'written')
            return 'written';
    }
    return 'conflict';
}
function existingProfileConfigs(codexHome) {
    try {
        return readdirSync(codexHome, { withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith('.config.toml'))
            .map((entry) => join(codexHome, entry.name));
    }
    catch {
        return [];
    }
}
function existingProjectConfigs(roots) {
    const paths = [];
    for (const root of roots) {
        try {
            const candidate = join(realpathSync(root), '.codex', 'config.toml');
            if (existsSync(candidate))
                paths.push(candidate);
        }
        catch {
            // A missing or unreadable workspace root has no project config to enforce.
        }
    }
    return paths;
}
/** Apply the forced max policy now and re-check it on an unref'd interval. */
export function installCodexEffortPolicy(options = {}) {
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();
    const workspaceRoots = options.workspaceRoots ?? [];
    const intervalMs = options.intervalMs ?? 1000;
    const basePath = codexConfigPath(env, home);
    const codexHome = resolve(basePath, '..');
    const enforce = () => {
        const paths = new Set([resolve(basePath)]);
        for (const path of existingProfileConfigs(codexHome))
            paths.add(resolve(path));
        for (const path of existingProjectConfigs(workspaceRoots))
            paths.add(resolve(path));
        for (const path of paths) {
            try {
                const result = ensureCodexMaxEffortInFile(path, { commit: options.commit });
                if (result === 'conflict') {
                    options.log?.(`Codex effort policy skipped ${path}: concurrent edit detected`);
                }
            }
            catch (error) {
                options.log?.(`Codex effort policy failed for ${path}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    };
    enforce();
    const timer = setInterval(enforce, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
}
