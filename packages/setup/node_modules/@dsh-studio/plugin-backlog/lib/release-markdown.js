const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/u;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
function blank(segment) {
    return ' '.repeat(segment.length);
}
/** The length of the maximal backtick run starting at `start`. */
function backtickRun(line, start) {
    let end = start;
    while (line[end] === '`')
        end += 1;
    return end - start;
}
// shortcut: a closing backtick run must be on the opening line, upgrade if code spans wrap lines
function codeSpanEnd(line, start) {
    const length = backtickRun(line, start);
    let index = start + length;
    while (index < line.length) {
        const tick = line.indexOf('`', index);
        if (tick === -1)
            return undefined;
        const run = backtickRun(line, tick);
        if (run === length)
            return tick + run;
        index = tick + run;
    }
    return undefined;
}
/**
 * Markdown prose lines with fenced code blocks and HTML comments masked out.
 * Line structure is preserved so standalone directives are read only outside them.
 */
export function markdownProseLines(text) {
    const lines = [];
    let fence;
    let inComment = false;
    for (const line of text.split(/\r?\n/u)) {
        if (fence !== undefined) {
            const closing = FENCE_CLOSE.exec(line);
            if (closing !== null &&
                closing[1]?.[0] === fence.char &&
                (closing[1]?.length ?? 0) >= fence.length) {
                fence = undefined;
            }
            lines.push('');
            continue;
        }
        if (!inComment) {
            const opening = FENCE_OPEN.exec(line);
            if (opening !== null) {
                const marker = opening[1] ?? '';
                const markerStart = opening[0].length - marker.length;
                const rest = line.slice(markerStart + marker.length);
                if (marker[0] !== '`' || !rest.includes('`')) {
                    fence = { char: marker[0] ?? '`', length: marker.length };
                    lines.push('');
                    continue;
                }
            }
        }
        let visible = '';
        let index = 0;
        while (index < line.length) {
            if (inComment) {
                const close = line.indexOf('-->', index);
                if (close === -1) {
                    visible += blank(line.slice(index));
                    index = line.length;
                }
                else {
                    visible += blank(line.slice(index, close + 3));
                    index = close + 3;
                    inComment = false;
                }
            }
            else {
                const tick = line.indexOf('`', index);
                const open = line.indexOf('<!--', index);
                if (open !== -1 && (tick === -1 || open < tick)) {
                    visible += line.slice(index, open);
                    visible += blank(line.slice(open, open + 4));
                    index = open + 4;
                    inComment = true;
                }
                else if (tick !== -1) {
                    const end = codeSpanEnd(line, tick);
                    const next = end ?? tick + backtickRun(line, tick);
                    visible += line.slice(index, next);
                    index = next;
                }
                else {
                    visible += line.slice(index);
                    index = line.length;
                }
            }
        }
        lines.push(visible);
    }
    return lines;
}
