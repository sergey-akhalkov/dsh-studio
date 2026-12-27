import { basename } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
export const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRIES = 4096;
function executableName(assetName) {
    return /(?:^|_)windows(?:_|\.)/iu.test(assetName) ? 'gh.exe' : 'gh';
}
function normalizeEntryPath(name) {
    const normalized = name.replaceAll('\\', '/');
    if (normalized.length === 0 ||
        normalized.includes('\0') ||
        normalized.startsWith('/') ||
        /^[a-z]:\//iu.test(normalized) ||
        normalized.split('/').some((segment) => segment === '..' || segment === ''))
        return undefined;
    return normalized;
}
function collectTarEntry(tar, name, type, size, dataStart, binaryName, matches) {
    const normalized = normalizeEntryPath(name);
    if (normalized === undefined)
        throw new Error('GitHub CLI archive contains an unsafe entry path');
    if (type === '5')
        return;
    if (type !== '0' && type !== '\0')
        throw new Error('GitHub CLI archive contains a link or unsupported entry type');
    if (basename(normalized) !== binaryName)
        return;
    matches.push(tar.slice(dataStart, dataStart + size));
}
/**
 * Extract only the verified platform executable from an official GitHub CLI
 * archive. Links, unsafe paths, ambiguous matches, and size violations reject.
 */
export function extractGhArchive(assetName, archive) {
    if (archive.byteLength > MAX_ARCHIVE_BYTES)
        throw new Error('GitHub CLI archive exceeds its size limit');
    const binaryName = executableName(assetName);
    if (assetName.endsWith('.zip')) {
        const matches = [];
        let entries = 0;
        let declaredBytes = 0;
        const unpacked = unzipSync(archive, {
            filter: (file) => {
                entries += 1;
                if (entries > MAX_ARCHIVE_ENTRIES)
                    throw new Error('GitHub CLI archive has too many entries');
                const normalized = normalizeEntryPath(file.name);
                if (normalized === undefined)
                    throw new Error('GitHub CLI archive contains an unsafe entry path');
                declaredBytes += file.originalSize;
                if (file.originalSize > MAX_UNPACKED_BYTES || declaredBytes > MAX_UNPACKED_BYTES)
                    throw new Error('GitHub CLI archive exceeds its unpacked size limit');
                if (basename(normalized) !== binaryName)
                    return false;
                matches.push(file.name);
                if (matches.length > 1)
                    throw new Error('GitHub CLI archive contains ambiguous executables');
                return true;
            },
        });
        const entry = matches.length === 1 ? unpacked[matches[0]] : undefined;
        if (matches.length !== 1 || entry === undefined)
            throw new Error(`GitHub CLI archive does not contain exactly one ${binaryName}`);
        if (entry.byteLength > MAX_UNPACKED_BYTES)
            throw new Error('GitHub CLI executable exceeds its size limit');
        return entry;
    }
    if (!assetName.endsWith('.tar.gz'))
        throw new Error('GitHub CLI archive has an unsupported format');
    const tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
    const decoder = new TextDecoder();
    let offset = 0;
    let entries = 0;
    const matches = [];
    while (offset + 512 <= tar.length) {
        const header = tar.subarray(offset, offset + 512);
        if (header.every((byte) => byte === 0))
            break;
        entries += 1;
        if (entries > MAX_ARCHIVE_ENTRIES)
            throw new Error('GitHub CLI archive has too many entries');
        const entryName = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/u, '');
        const prefix = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/u, '');
        const name = prefix === '' ? entryName : `${prefix}/${entryName}`;
        const sizeText = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/u, '').trim();
        const size = Number.parseInt(sizeText === '' ? '0' : sizeText, 8);
        const type = String.fromCharCode(header[156] ?? 0);
        const dataStart = offset + 512;
        if (!Number.isFinite(size) || size < 0 || dataStart + size > tar.length)
            throw new Error('GitHub CLI archive contains a malformed entry');
        collectTarEntry(tar, name, type, size, dataStart, binaryName, matches);
        offset = dataStart + Math.ceil(size / 512) * 512;
    }
    if (matches.length !== 1)
        throw new Error(`GitHub CLI archive does not contain exactly one ${binaryName}`);
    const entry = matches[0];
    if (entry.byteLength > MAX_UNPACKED_BYTES)
        throw new Error('GitHub CLI executable exceeds its size limit');
    return entry;
}
