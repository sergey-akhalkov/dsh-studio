const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/u;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
function blank(segment) {
    return ' '.repeat(segment.length);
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
                fence = { char: marker[0] ?? '`', length: marker.length };
                lines.push('');
                continue;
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
                const open = line.indexOf('<!--', index);
                if (open === -1) {
                    visible += line.slice(index);
                    index = line.length;
                }
                else {
                    visible += line.slice(index, open);
                    visible += blank(line.slice(open, open + 4));
                    index = open + 4;
                    inComment = true;
                }
            }
        }
        lines.push(visible);
    }
    return lines;
}
