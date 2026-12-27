import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { RecorderError } from './errors.js';
function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}
function cacheRoot(env) {
    const local = env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    return join(local, 'dsh-studio', 'computer-use-recorder');
}
export function resolveRuntimePaths(packageDir, config, platform = process.platform, env = process.env) {
    if (platform !== 'win32') {
        throw new RecorderError('unsupported_platform', 'Computer Use recording is available only on Windows Desktop.');
    }
    const runtimeDir = join(packageDir, 'runtime', 'win32-x64');
    return {
        ffmpeg: config.ffmpegPath ?? env.DSH_RECORDER_FFMPEG ?? join(runtimeDir, 'ffmpeg.exe'),
        gifski: config.gifskiPath ?? env.DSH_RECORDER_GIFSKI ?? join(runtimeDir, 'gifski.exe'),
    };
}
export class PackagedRuntimeProvider {
    platform;
    #packageDir;
    #config;
    #env;
    constructor(packageDir, config, platform = process.platform, env = process.env) {
        this.#packageDir = packageDir;
        this.#config = config;
        this.platform = platform;
        this.#env = env;
    }
    async resolve() {
        const paths = resolveRuntimePaths(this.#packageDir, this.#config, this.platform, this.#env);
        if (this.#config.ffmpegPath ||
            this.#config.gifskiPath ||
            this.#env.DSH_RECORDER_FFMPEG ||
            this.#env.DSH_RECORDER_GIFSKI) {
            for (const [name, path] of Object.entries(paths)) {
                if (!existsSync(path))
                    throw new RecorderError('runtime_unavailable', `Required ${name} runtime is missing: ${path}`);
            }
            return paths;
        }
        const lockPath = join(this.#packageDir, 'runtime.provenance.json');
        if (!existsSync(lockPath)) {
            throw new RecorderError('runtime_unavailable', 'Recorder runtime lock is missing.');
        }
        let lock;
        try {
            lock = JSON.parse(readFileSync(lockPath, 'utf8'));
        }
        catch {
            throw new RecorderError('runtime_unavailable', 'Recorder runtime lock is invalid.');
        }
        if (lock.platform !== 'win32-x64' ||
            lock.assets?.ffmpeg === undefined ||
            lock.assets?.gifski === undefined) {
            throw new RecorderError('runtime_unavailable', 'Recorder runtime lock does not describe win32-x64 assets.');
        }
        const ffmpeg = await this.#materialize(lock.assets.ffmpeg);
        const gifski = await this.#materialize(lock.assets.gifski);
        return { ffmpeg, gifski };
    }
    async #materialize(asset) {
        const runtimeDir = join(this.#packageDir, 'runtime', 'win32-x64');
        const plain = join(runtimeDir, asset.executable);
        if (existsSync(plain))
            return plain;
        const compressed = join(this.#packageDir, asset.compressed);
        if (!existsSync(compressed)) {
            throw new RecorderError('runtime_unavailable', `Packaged runtime asset is missing: ${basename(compressed)}`);
        }
        const cache = join(cacheRoot(this.#env), asset.compressedSha256, 'win32-x64');
        const target = join(cache, asset.executable);
        if (existsSync(target) && sha256(await readFile(target)) === asset.executableSha256)
            return target;
        await mkdir(cache, { recursive: true });
        let packed;
        try {
            packed = await readFile(compressed);
        }
        catch (error) {
            throw new RecorderError('runtime_unavailable', `Cannot read packaged runtime: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (sha256(packed) !== asset.compressedSha256) {
            throw new RecorderError('runtime_unavailable', `Runtime checksum mismatch for ${asset.executable}.`);
        }
        let unpacked;
        try {
            unpacked = gunzipSync(packed);
        }
        catch {
            throw new RecorderError('runtime_unavailable', `Cannot unpack ${asset.executable}.`);
        }
        if (sha256(unpacked) !== asset.executableSha256) {
            throw new RecorderError('runtime_unavailable', `Unpacked runtime checksum mismatch for ${asset.executable}.`);
        }
        const temporary = join(cache, `.${asset.executable}.${process.pid}.tmp`);
        try {
            await writeFile(temporary, unpacked, { mode: 0o755 });
            const info = await stat(temporary);
            if (!info.isFile())
                throw new Error('runtime target is not a file');
            await rename(temporary, target);
        }
        catch (error) {
            await unlink(temporary).catch(() => undefined);
            if (existsSync(target) && sha256(await readFile(target)) === asset.executableSha256)
                return target;
            throw new RecorderError('runtime_unavailable', `Cannot install runtime cache ${asset.executable}: ${error instanceof Error ? error.message : String(error)}`);
        }
        return target;
    }
}
