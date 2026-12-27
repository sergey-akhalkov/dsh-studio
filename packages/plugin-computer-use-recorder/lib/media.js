import { spawn } from 'node:child_process';
import { readFile, stat, unlink } from 'node:fs/promises';
import { frameDurationMs, OUTPUT_FPS, } from './contracts.js';
import { RecorderError } from './errors.js';
function even(value) {
    return Math.max(2, Math.round(value / 2) * 2);
}
export function candidateLadder(outputWidth, outputHeight, maxAttempts) {
    const baseWidth = even(outputWidth);
    const baseHeight = even(outputHeight);
    if (baseWidth < 2 || baseHeight < 2)
        return [];
    const multipliers = [1, 0.85, 0.7, 0.55, 0.4];
    const sizes = multipliers.map((value) => ({
        width: even(baseWidth * value),
        height: even(baseHeight * value),
    }));
    const floorScale = 240 / Math.max(baseWidth, baseHeight);
    sizes.push({
        width: even(baseWidth * floorScale),
        height: even(baseHeight * floorScale),
    });
    const seen = new Set();
    const candidates = [];
    for (const { width, height } of sizes) {
        if (width < 2 || height < 2 || width > baseWidth || height > baseHeight)
            continue;
        const key = `${width}x${height}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        for (const quality of [100, 90, 80]) {
            candidates.push({ width, height, quality });
            if (candidates.length >= maxAttempts)
                return candidates;
        }
    }
    return candidates;
}
function cropNumbers(crop) {
    return {
        x: Math.max(0, Math.round(crop.x)),
        y: Math.max(0, Math.round(crop.y)),
        width: Math.max(2, Math.floor(crop.width)),
        height: Math.max(2, Math.floor(crop.height)),
    };
}
export function buildCaptureArgs(hwnd, cropInput, stagePath, config, maxDurationSeconds = config.maxDurationSeconds) {
    const crop = cropNumbers(cropInput);
    const graph = [
        // The preview rectangle is in client-area coordinates, so decorations stay excluded (capture_border=0).
        // The visible capture frame is retained explicitly; no borderless-capture request is made.
        `gfxcapture=hwnd=${hwnd}:max_framerate=${config.frameRate}:capture_cursor=0:capture_border=0:display_border=1:dup_frames=1`,
        'hwdownload',
        'format=bgra',
        `fps=${config.frameRate}`,
        `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
        'format=yuv444p',
    ].join(',');
    return [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-progress',
        'pipe:1',
        '-nostats',
        '-filter_complex',
        graph,
        '-an',
        ...(maxDurationSeconds === undefined ? [] : ['-t', String(maxDurationSeconds)]),
        '-c:v',
        'ffv1',
        '-level',
        '3',
        '-g',
        '1',
        '-pix_fmt',
        'yuv444p',
        '-f',
        'matroska',
        stagePath,
    ];
}
export function buildY4mArgs(stagePath, width, height, trimStartMs = 0, fps = OUTPUT_FPS) {
    return [
        '-hide_banner',
        '-loglevel',
        'error',
        ...(trimStartMs > 0 ? ['-ss', (trimStartMs / 1000).toFixed(3)] : []),
        '-i',
        stagePath,
        '-vf',
        `scale=${width}:${height}:flags=lanczos`,
        '-r',
        String(fps),
        '-pix_fmt',
        'yuv444p',
        '-f',
        'yuv4mpegpipe',
        '-',
    ];
}
export function parseBlackIntervals(stderr) {
    const intervals = [];
    const pattern = /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/gu;
    for (const match of stderr.matchAll(pattern)) {
        intervals.push({ startMs: Number(match[1]) * 1000, endMs: Number(match[2]) * 1000 });
    }
    return intervals;
}
export async function inspectStage(runner, ffmpeg, stagePath, fps = OUTPUT_FPS) {
    const frameMs = frameDurationMs(fps);
    let stderr;
    try {
        const result = await runner.run(ffmpeg, [
            '-hide_banner',
            '-i',
            stagePath,
            '-vf',
            'blackdetect=d=0.04:pix_th=0.10',
            '-an',
            '-f',
            'null',
            '-',
        ], { timeoutMs: 30_000 });
        stderr = result.stderr;
    }
    catch {
        return { trimStartMs: 0, allBlack: false };
    }
    const durationMs = parseFfmpegDurationMs(stderr);
    const leading = parseBlackIntervals(stderr).find((item) => item.startMs <= 20);
    if (!leading || leading.endMs <= 0)
        return { durationMs, trimStartMs: 0, allBlack: false };
    if (durationMs !== undefined && leading.endMs >= durationMs - frameMs) {
        return { durationMs, trimStartMs: 0, allBlack: true };
    }
    const trimStartMs = Math.max(frameMs, Math.round(leading.endMs / frameMs) * frameMs);
    if (durationMs !== undefined && trimStartMs >= durationMs) {
        return { durationMs, trimStartMs: 0, allBlack: true };
    }
    return { durationMs, trimStartMs, allBlack: false };
}
export function parseFfmpegDurationMs(stderr) {
    const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/u.exec(stderr);
    if (!match)
        return undefined;
    const ms = Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000);
    return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}
export async function probeStageDurationMs(runner, ffmpeg, stagePath) {
    try {
        const result = await runner.run(ffmpeg, ['-hide_banner', '-i', stagePath, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-'], { timeoutMs: 10_000 });
        return parseFfmpegDurationMs(result.stderr);
    }
    catch {
        return undefined;
    }
}
export function buildGifskiArgs(outputPath, width, height, quality, fps = OUTPUT_FPS) {
    return [
        '--fps',
        String(fps),
        '--quality',
        String(quality),
        '--motion-quality',
        '100',
        '--lossy-quality',
        '100',
        '--repeat',
        '-1',
        '--width',
        String(width),
        '--height',
        String(height),
        '--quiet',
        '-o',
        outputPath,
        '-',
    ];
}
/** Minimal complete GIF parser used to reject truncated or mismatched candidates without another runtime. */
export function parseGif(buffer) {
    if (buffer.length < 13)
        throw new RecorderError('invalid_gif', 'GIF is shorter than its header.');
    const signature = buffer.subarray(0, 6).toString('ascii');
    if (signature !== 'GIF87a' && signature !== 'GIF89a') {
        throw new RecorderError('invalid_gif', 'File is not a GIF.');
    }
    const width = buffer.readUInt16LE(6);
    const height = buffer.readUInt16LE(8);
    const packed = buffer[10];
    let offset = 13;
    if (packed & 0x80)
        offset += 3 * (1 << ((packed & 0x07) + 1));
    let images = 0;
    let durationCs = 0;
    let pendingDelay = 0;
    let loopCount = null;
    let complete = false;
    const skipSubBlocks = () => {
        while (offset < buffer.length) {
            const size = buffer[offset];
            offset += 1;
            if (size === 0)
                return;
            if (offset + size > buffer.length) {
                throw new RecorderError('invalid_gif', 'GIF sub-block is truncated.');
            }
            offset += size;
        }
        throw new RecorderError('invalid_gif', 'GIF sub-block is truncated.');
    };
    while (offset < buffer.length) {
        const marker = buffer[offset];
        offset += 1;
        if (marker === 0x3b) {
            complete = offset === buffer.length;
            break;
        }
        if (marker === 0x21) {
            if (offset >= buffer.length)
                break;
            const label = buffer[offset];
            offset += 1;
            if (label === 0xf9) {
                if (offset + 5 > buffer.length || buffer[offset] !== 4) {
                    throw new RecorderError('invalid_gif', 'Malformed GIF control extension.');
                }
                pendingDelay = buffer.readUInt16LE(offset + 2);
                offset += 5;
                if (buffer[offset] !== 0)
                    throw new RecorderError('invalid_gif', 'Malformed GIF control terminator.');
                offset += 1;
            }
            else if (label === 0xff) {
                if (offset >= buffer.length)
                    throw new RecorderError('invalid_gif', 'Malformed GIF application block.');
                const blockSize = buffer[offset];
                if (blockSize === 11 && offset + 1 + blockSize <= buffer.length) {
                    const id = buffer.subarray(offset + 1, offset + 1 + blockSize).toString('ascii');
                    if (id === 'NETSCAPE2.0') {
                        const subStart = offset + 1 + blockSize;
                        if (subStart + 4 <= buffer.length &&
                            buffer[subStart] === 3 &&
                            buffer[subStart + 1] === 1) {
                            loopCount = buffer.readUInt16LE(subStart + 2);
                        }
                    }
                }
                skipSubBlocks();
            }
            else {
                skipSubBlocks();
            }
            continue;
        }
        if (marker === 0x2c) {
            if (offset + 9 > buffer.length)
                throw new RecorderError('invalid_gif', 'GIF image descriptor is truncated.');
            const imagePacked = buffer[offset + 8];
            offset += 9;
            if (imagePacked & 0x80)
                offset += 3 * (1 << ((imagePacked & 0x07) + 1));
            if (offset >= buffer.length)
                throw new RecorderError('invalid_gif', 'GIF image data is truncated.');
            offset += 1;
            skipSubBlocks();
            images += 1;
            durationCs += pendingDelay;
            pendingDelay = 0;
            continue;
        }
        throw new RecorderError('invalid_gif', `Unknown GIF block 0x${marker.toString(16)}.`);
    }
    return { width, height, imageBlocks: images, durationMs: durationCs * 10, loopCount, complete };
}
function runPipeline(ffmpeg, ffmpegArgs, gifski, gifskiArgs, timeoutMs) {
    return new Promise((resolve) => {
        const left = spawn(ffmpeg, ffmpegArgs, {
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const right = spawn(gifski, gifskiArgs, {
            shell: false,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stderr = '';
        let settled = false;
        const finish = (code) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, stderr: stderr.slice(-64 * 1024) });
        };
        const terminate = () => {
            left.kill();
            right.kill();
        };
        const timer = setTimeout(() => {
            terminate();
            finish(null);
        }, Math.max(1, timeoutMs));
        left.stderr?.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
        });
        right.stderr?.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
        });
        left.stdout?.on('error', () => undefined);
        right.stdin?.on('error', () => undefined);
        left.stdout?.pipe(right.stdin);
        left.once('error', (error) => {
            stderr += `\n${error.message}`;
            right.kill();
        });
        right.once('error', (error) => {
            stderr += `\n${error.message}`;
            left.kill();
        });
        let leftCode = null;
        let rightCode = null;
        left.once('close', (code) => {
            leftCode = code;
            if (rightCode !== null)
                finish(leftCode === 0 ? rightCode : leftCode);
        });
        right.once('close', (code) => {
            rightCode = code;
            if (leftCode !== null)
                finish(leftCode === 0 ? rightCode : leftCode);
            else if (code !== 0)
                left.kill();
        });
    });
}
export class NativeEncoder {
    #pipeline;
    constructor(pipeline) {
        this.#pipeline = pipeline;
    }
    async encode(request) {
        const frameMs = frameDurationMs(request.frameRate);
        const candidates = candidateLadder(request.outputWidth, request.outputHeight, request.maxAttempts);
        if (candidates.length === 0)
            throw new RecorderError('encoding_failed', 'No valid output dimension is available.');
        const attempts = [];
        const deadline = Date.now() + request.deadlineMs;
        for (const candidate of candidates) {
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                throw new RecorderError('encoding_timeout', 'GIF finalization exceeded its deadline.');
            const ffmpegArgs = buildY4mArgs(request.stagePath, candidate.width, candidate.height, 0, request.frameRate);
            const gifskiArgs = buildGifskiArgs(request.outputPath, candidate.width, candidate.height, candidate.quality, request.frameRate);
            const result = await (this.#pipeline
                ? this.#pipeline(ffmpegArgs, gifskiArgs, Math.min(remaining, 60_000))
                : runPipeline(request.ffmpeg, ffmpegArgs, request.gifski, gifskiArgs, Math.min(remaining, 60_000)));
            const attempt = { ...candidate, accepted: false };
            attempts.push(attempt);
            if (result.code !== 0) {
                await unlink(request.outputPath).catch(() => undefined);
                continue;
            }
            const info = await stat(request.outputPath).catch(() => undefined);
            if (!info || info.size > request.maxOutputBytes) {
                attempt.bytes = info?.size;
                await unlink(request.outputPath).catch(() => undefined);
                continue;
            }
            attempt.bytes = info.size;
            try {
                const gif = parseGif(await readFile(request.outputPath));
                if (!gif.complete ||
                    gif.width !== candidate.width ||
                    gif.height !== candidate.height ||
                    gif.imageBlocks < 1 ||
                    gif.durationMs < frameMs ||
                    gif.loopCount === 0 ||
                    Math.abs(gif.durationMs - request.expectedDurationMs) > frameMs) {
                    await unlink(request.outputPath).catch(() => undefined);
                    continue;
                }
                attempt.accepted = true;
                return {
                    bytes: info.size,
                    width: gif.width,
                    height: gif.height,
                    durationMs: gif.durationMs,
                    imageBlocks: gif.imageBlocks,
                    attempts,
                };
            }
            catch {
                await unlink(request.outputPath).catch(() => undefined);
            }
        }
        throw new RecorderError('size_budget_unreachable', 'No GIF candidate fit the byte budget and timing checks.');
    }
}
