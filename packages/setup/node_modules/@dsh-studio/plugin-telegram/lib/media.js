/** Telegram media descriptors, file-policy checks, and OGG Opus decoding for speech input. */
import { OggOpusDecoder } from 'ogg-opus-decoder';
/** Built-in speech recognizers accept recordings up to two minutes. */
export const MAX_VOICE_SECONDS = 120;
/** Telegram Bot API cannot download a file larger than 20 MiB. */
export const MAX_INBOUND_MEDIA_BYTES = 20 * 1024 * 1024;
/** Telegram Bot API cannot upload a document larger than 50 MiB. */
export const MAX_OUTBOUND_FILE_BYTES = 50 * 1024 * 1024;
// shortcut: extension-only filter; renamed or archived source files still pass, upgrade when content inspection is needed.
const SOURCE_CODE_EXTENSIONS = new Set([
    'ts',
    'tsx',
    'mts',
    'cts',
    'js',
    'jsx',
    'mjs',
    'cjs',
    'py',
    'pyw',
    'rb',
    'php',
    'java',
    'kt',
    'kts',
    'scala',
    'go',
    'rs',
    'c',
    'h',
    'cc',
    'cpp',
    'cxx',
    'hpp',
    'hh',
    'cs',
    'fs',
    'vb',
    'swift',
    'm',
    'mm',
    'lua',
    'pl',
    'pm',
    'r',
    'dart',
    'sh',
    'bash',
    'zsh',
    'fish',
    'cmd',
    'bat',
    'ps1',
    'psm1',
    'psd1',
    'sql',
    'css',
    'scss',
    'sass',
    'less',
    'vue',
    'svelte',
    'graphql',
    'gql',
    'proto',
    'sol',
    'asm',
    'ipynb',
]);
const CREDENTIAL_BASENAMES = new Set(['.env', 'id_rsa', 'id_ed25519', 'id_ecdsa']);
const CREDENTIAL_EXTENSIONS = new Set(['pem', 'key', 'pfx', 'p12', 'jks', 'keystore']);
/** Bound a caption by Telegram's 1024 UTF-16-unit limit without splitting a code point. */
export function truncateCaption(text, maxUnits = 1024) {
    let result = '';
    let units = 0;
    for (const character of text) {
        if (units + character.length > maxUnits)
            break;
        result += character;
        units += character.length;
    }
    return result;
}
function extensionOf(name) {
    const leaf = name.replace(/^.*[\\/]/, '');
    const dot = leaf.lastIndexOf('.');
    return dot <= 0 ? '' : leaf.slice(dot + 1).toLowerCase();
}
/** Strip path syntax and control characters before using a Telegram name as a local leaf. */
export function sanitizeFileName(name, fallback) {
    const leafPart = (name ?? '').replace(/^.*[\\/]/, '');
    const leaf = [...leafPart]
        .filter((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code >= 0x20 && code !== 0x7f;
    })
        .join('')
        .trim();
    if (leaf === '' || leaf === '.' || leaf === '..')
        return fallback;
    return [...leaf].slice(0, 200).join('');
}
/** Why an outgoing file is refused, or undefined when it may be shared. */
export function blockedShareReason(name) {
    const lower = name.replace(/^.*[\\/]/, '').toLowerCase();
    if (SOURCE_CODE_EXTENSIONS.has(extensionOf(lower)))
        return 'source-code files are not shared to Telegram';
    if (CREDENTIAL_BASENAMES.has(lower) ||
        lower.startsWith('.env.') ||
        CREDENTIAL_EXTENSIONS.has(extensionOf(lower))) {
        return 'credential files are not shared to Telegram';
    }
    return undefined;
}
/** Detect the supported image formats from their bytes. */
export function inlineImageMediaTypeOf(bytes) {
    if (bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a) {
        return 'image/png';
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg';
    }
    if (bytes.length >= 6 &&
        (Buffer.from(bytes.subarray(0, 6)).toString('ascii') === 'GIF87a' ||
            Buffer.from(bytes.subarray(0, 6)).toString('ascii') === 'GIF89a')) {
        return 'image/gif';
    }
    if (bytes.length >= 12 &&
        Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' &&
        Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP') {
        return 'image/webp';
    }
    return undefined;
}
/**
 * Accept only a complete single-video-track H.264 MP4 without audio for Telegram animations.
 * The walker never allocates from declared sizes and refuses malformed or deeply nested boxes.
 */
export function isSilentH264Mp4(bytes) {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buffer.length < 24)
        return false;
    let boxes = 0;
    const readBox = (offset, end) => {
        if (++boxes > 4096 || end - offset < 8)
            return undefined;
        let size = buffer.readUInt32BE(offset);
        const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
        let header = 8;
        if (size === 1) {
            if (end - offset < 16)
                return undefined;
            const big = buffer.readBigUInt64BE(offset + 8);
            if (big > BigInt(Number.MAX_SAFE_INTEGER))
                return undefined;
            size = Number(big);
            header = 16;
        }
        else if (size === 0) {
            size = end - offset;
        }
        if (size < header || offset + size > end)
            return undefined;
        return { type, payload: offset + header, end: offset + size };
    };
    let offset = 0;
    let first = true;
    let hasMoov = false;
    let hasMdat = false;
    let moov;
    while (offset < buffer.length) {
        const current = readBox(offset, buffer.length);
        if (!current)
            return false;
        if (first) {
            if (current.type !== 'ftyp' || current.end - current.payload < 8)
                return false;
            first = false;
        }
        else if (current.type === 'moov') {
            if (hasMoov)
                return false;
            hasMoov = true;
            moov = { payload: current.payload, end: current.end };
        }
        else if (current.type === 'mdat') {
            if (current.end <= current.payload)
                return false;
            hasMdat = true;
        }
        else if (!['free', 'skip', 'wide'].includes(current.type)) {
            return false;
        }
        offset = current.end;
    }
    if (first || !hasMoov || !hasMdat || moov === undefined)
        return false;
    const handlers = [];
    const codecs = [];
    const nested = [];
    const wrongContextContainers = new Set(['moov', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
    const walk = (start, end, track, context, depth = 0) => {
        if (depth > 8)
            return false;
        let cursor = start;
        while (cursor < end) {
            const current = readBox(cursor, end);
            if (!current)
                return false;
            const { type, payload, end: boxEnd } = current;
            if (type === 'trak') {
                if (context !== 'moov' || track !== undefined)
                    return false;
                const index = handlers.length;
                handlers.push(undefined);
                codecs.push(undefined);
                nested.push({ mdia: 0, minf: 0, stbl: 0, edts: 0, dinf: 0 });
                if (!walk(payload, boxEnd, index, 'trak', depth + 1))
                    return false;
            }
            else if (type === 'hdlr') {
                if (context !== 'mdia' || track === undefined || handlers[track] !== undefined)
                    return false;
                if (boxEnd - payload < 12)
                    return false;
                handlers[track] = buffer.subarray(payload + 8, payload + 12).toString('latin1');
            }
            else if (type === 'stsd') {
                if (context !== 'stbl' || track === undefined || codecs[track] !== undefined)
                    return false;
                if (boxEnd - payload < 8)
                    return false;
                const entries = buffer.readUInt32BE(payload + 4);
                if (entries < 1 || entries > 64)
                    return false;
                let entryOffset = payload + 8;
                const list = [];
                for (let index = 0; index < entries; index += 1) {
                    if (entryOffset + 8 > boxEnd)
                        return false;
                    const entrySize = buffer.readUInt32BE(entryOffset);
                    if (entrySize < 8 || entryOffset + entrySize > boxEnd)
                        return false;
                    list.push(buffer.subarray(entryOffset + 4, entryOffset + 8).toString('latin1'));
                    entryOffset += entrySize;
                }
                if (entryOffset !== boxEnd)
                    return false;
                codecs[track] = list;
            }
            else if (track !== undefined &&
                ((type === 'mdia' && context === 'trak') ||
                    (type === 'minf' && context === 'mdia') ||
                    (type === 'stbl' && context === 'minf') ||
                    (type === 'edts' && context === 'trak') ||
                    (type === 'dinf' && context === 'minf'))) {
                const key = type;
                if (nested[track][key] !== 0)
                    return false;
                nested[track][key] = 1;
                if (!walk(payload, boxEnd, track, type, depth + 1))
                    return false;
            }
            else if (wrongContextContainers.has(type)) {
                return false;
            }
            cursor = boxEnd;
        }
        return cursor === end;
    };
    if (!walk(moov.payload, moov.end, undefined, 'moov'))
        return false;
    if (handlers.length !== 1 || handlers[0] !== 'vide')
        return false;
    if (nested[0].mdia !== 1 || nested[0].minf !== 1 || nested[0].stbl !== 1)
        return false;
    const videoCodecs = codecs[0];
    return (videoCodecs !== undefined &&
        videoCodecs.length >= 1 &&
        videoCodecs.every((codec) => codec === 'avc1' || codec === 'avc3'));
}
/** GIF and silent H.264 MP4 are uploaded as Telegram animations; everything else is a document. */
export function isAnimationUpload(file) {
    if (file.mimeType === 'image/gif' || /\.gif$/iu.test(file.name))
        return true;
    const mp4 = file.mimeType === 'video/mp4' || /\.mp4$/iu.test(file.name);
    return mp4 && isSilentH264Mp4(file.bytes);
}
function mediaOfFile(kind, file, fallbackName, fallbackMime) {
    return {
        kind,
        fileId: file.file_id,
        fileName: sanitizeFileName(file.file_name, fallbackName),
        mimeType: file.mime_type ?? fallbackMime,
        ...(file.file_size === undefined ? {} : { fileSize: file.file_size }),
        ...(file.duration === undefined ? {} : { duration: file.duration }),
    };
}
/** Extract the single media payload from a Telegram message, if it carries one. */
export function telegramMediaOf(message) {
    let media;
    if (message.voice !== undefined) {
        media = mediaOfFile('voice', message.voice, 'voice.ogg', 'audio/ogg');
    }
    else if (message.animation !== undefined) {
        const mime = message.animation.mime_type ?? 'image/gif';
        media = mediaOfFile('attachment', message.animation, mime === 'video/mp4' ? 'animation.mp4' : 'animation.gif', mime);
    }
    else if (message.video !== undefined) {
        media = mediaOfFile('attachment', message.video, 'video.mp4', 'video/mp4');
    }
    else if (message.video_note !== undefined) {
        media = mediaOfFile('attachment', message.video_note, 'video-note.mp4', 'video/mp4');
    }
    else if (message.document !== undefined) {
        media = mediaOfFile('attachment', message.document, 'document', 'application/octet-stream');
    }
    else if (message.audio !== undefined) {
        media = mediaOfFile('attachment', message.audio, 'audio', 'audio/mpeg');
    }
    else if (message.photo !== undefined && message.photo.length > 0) {
        // Telegram lists photo sizes from smallest to largest.
        const largest = message.photo[message.photo.length - 1];
        if (largest === undefined)
            return undefined;
        media = {
            kind: 'attachment',
            fileId: largest.file_id,
            fileName: 'photo.jpg',
            mimeType: 'image/jpeg',
            ...(largest.file_size === undefined ? {} : { fileSize: largest.file_size }),
        };
    }
    if (media === undefined)
        return undefined;
    const caption = message.caption?.trim();
    return caption === undefined || caption === '' ? media : { ...media, caption };
}
function writeAscii(buffer, offset, text) {
    buffer.write(text, offset, 'ascii');
}
/**
 * Decode one Telegram OGG Opus voice message into canonical 16 kHz mono PCM16 WAV
 * for the built-in DSH speech service.
 */
export async function decodeVoiceToWav(ogg) {
    const decoder = new OggOpusDecoder({ sampleRate: 16000 });
    try {
        await decoder.ready;
        let decoded;
        try {
            decoded = await decoder.decodeFile(ogg);
        }
        catch {
            throw new Error('could not decode the voice message as OGG Opus audio');
        }
        const channels = decoded.channelData.length;
        const frames = Math.min(decoded.samplesDecoded, decoded.channelData[0]?.length ?? 0);
        if (channels === 0 || frames === 0) {
            throw new Error('the voice message contains no decodable audio');
        }
        if (frames / decoded.sampleRate > MAX_VOICE_SECONDS) {
            throw new Error(`the voice message is longer than ${MAX_VOICE_SECONDS} seconds`);
        }
        const pcmBytes = frames * 2;
        const wav = Buffer.alloc(44 + pcmBytes);
        writeAscii(wav, 0, 'RIFF');
        wav.writeUInt32LE(36 + pcmBytes, 4);
        writeAscii(wav, 8, 'WAVE');
        writeAscii(wav, 12, 'fmt ');
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(decoded.sampleRate, 24);
        wav.writeUInt32LE(decoded.sampleRate * 2, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        writeAscii(wav, 36, 'data');
        wav.writeUInt32LE(pcmBytes, 40);
        for (let index = 0; index < frames; index += 1) {
            let sample = 0;
            for (const channel of decoded.channelData)
                sample += channel[index] ?? 0;
            const mixed = Math.max(-1, Math.min(1, sample / channels));
            wav.writeInt16LE(Math.round(mixed * 32767), 44 + index * 2);
        }
        return wav;
    }
    finally {
        decoder.free();
    }
}
