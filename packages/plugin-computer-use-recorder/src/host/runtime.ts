import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type {
  ProcessResult,
  ProcessRunner,
  RecordingConfig,
  RuntimePaths,
  RuntimeProvider,
} from './contracts.js'
import { RecorderError } from './errors.js'

interface RuntimeAsset {
  compressed: string
  compressedSha256: string
  executable: string
  executableSha256: string
}

interface RuntimeLock {
  schemaVersion: number
  platform: string
  assets: { ffmpeg: RuntimeAsset; gifski: RuntimeAsset }
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function cacheRoot(env: NodeJS.ProcessEnv): string {
  const local = env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
  return join(local, 'dsh-studio', 'computer-use-recorder')
}

export function resolveRuntimePaths(
  packageDir: string,
  config: RecordingConfig,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): RuntimePaths {
  if (platform !== 'win32') {
    throw new RecorderError(
      'unsupported_platform',
      'Computer Use recording is available only on Windows Desktop.',
    )
  }
  const runtimeDir = join(packageDir, 'runtime', 'win32-x64')
  return {
    ffmpeg: config.ffmpegPath ?? env.DSH_RECORDER_FFMPEG ?? join(runtimeDir, 'ffmpeg.exe'),
    gifski: config.gifskiPath ?? env.DSH_RECORDER_GIFSKI ?? join(runtimeDir, 'gifski.exe'),
  }
}

/** Verify the pinned executables actually expose the capture and encoder contract. */
export async function qualifyRuntime(paths: RuntimePaths, runner: ProcessRunner): Promise<void> {
  let ffmpeg: ProcessResult
  let gifski: ProcessResult
  try {
    ffmpeg = await runner.run(paths.ffmpeg, ['-hide_banner', '-h', 'filter=gfxcapture'], {
      timeoutMs: 5_000,
    })
    gifski = await runner.run(paths.gifski, ['--version'], { timeoutMs: 5_000 })
  } catch (error) {
    throw new RecorderError(
      'runtime_unavailable',
      `Recorder runtime could not start: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const ffmpegText = `${ffmpeg.stdout ?? ''}\n${ffmpeg.stderr}`
  if (
    ffmpeg.code !== 0 ||
    ffmpeg.timedOut ||
    !ffmpegText.includes('gfxcapture') ||
    !ffmpegText.includes('Capture graphics/screen content')
  ) {
    throw new RecorderError(
      'runtime_unavailable',
      'Packaged FFmpeg does not provide the required gfxcapture source.',
    )
  }
  const gifskiText = `${gifski.stdout ?? ''}\n${gifski.stderr}`
  if (gifski.code !== 0 || gifski.timedOut || !/gifski\s+1\.34\./iu.test(gifskiText)) {
    throw new RecorderError(
      'runtime_unavailable',
      'Packaged gifski is not the expected 1.34.x runtime.',
    )
  }
}

export class PackagedRuntimeProvider implements RuntimeProvider {
  readonly platform: NodeJS.Platform
  readonly #packageDir: string
  readonly #config: RecordingConfig
  readonly #env: NodeJS.ProcessEnv
  readonly #arch: string

  constructor(
    packageDir: string,
    config: RecordingConfig,
    platform = process.platform,
    env = process.env,
    arch = process.arch,
  ) {
    this.#packageDir = packageDir
    this.#config = config
    this.platform = platform
    this.#env = env
    this.#arch = arch
  }

  async resolve(): Promise<RuntimePaths> {
    if (this.platform === 'win32' && this.#arch !== 'x64') {
      throw new RecorderError(
        'unsupported_platform',
        'Computer Use recording is available only on Windows x64 Desktop.',
      )
    }
    const paths = resolveRuntimePaths(this.#packageDir, this.#config, this.platform, this.#env)
    if (
      this.#config.ffmpegPath ||
      this.#config.gifskiPath ||
      this.#env.DSH_RECORDER_FFMPEG ||
      this.#env.DSH_RECORDER_GIFSKI
    ) {
      for (const [name, path] of Object.entries(paths)) {
        if (!existsSync(path))
          throw new RecorderError(
            'runtime_unavailable',
            `Required ${name} runtime is missing: ${path}`,
          )
      }
      return paths
    }
    const lockPath = join(this.#packageDir, 'runtime.provenance.json')
    if (!existsSync(lockPath)) {
      throw new RecorderError('runtime_unavailable', 'Recorder runtime lock is missing.')
    }
    let lock: RuntimeLock
    try {
      lock = JSON.parse(readFileSync(lockPath, 'utf8')) as RuntimeLock
    } catch {
      throw new RecorderError('runtime_unavailable', 'Recorder runtime lock is invalid.')
    }
    if (
      lock.platform !== 'win32-x64' ||
      lock.assets?.ffmpeg === undefined ||
      lock.assets?.gifski === undefined
    ) {
      throw new RecorderError(
        'runtime_unavailable',
        'Recorder runtime lock does not describe win32-x64 assets.',
      )
    }
    const ffmpeg = await this.#materialize(lock.assets.ffmpeg)
    const gifski = await this.#materialize(lock.assets.gifski)
    return { ffmpeg, gifski }
  }

  async #materialize(asset: RuntimeAsset): Promise<string> {
    const runtimeDir = join(this.#packageDir, 'runtime', 'win32-x64')
    const plain = join(runtimeDir, asset.executable)
    if (existsSync(plain)) return plain
    const compressed = join(this.#packageDir, asset.compressed)
    if (!existsSync(compressed)) {
      throw new RecorderError(
        'runtime_unavailable',
        `Packaged runtime asset is missing: ${basename(compressed)}`,
      )
    }
    const cache = join(cacheRoot(this.#env), asset.compressedSha256, 'win32-x64')
    const target = join(cache, asset.executable)
    if (existsSync(target) && sha256(await readFile(target)) === asset.executableSha256)
      return target
    await mkdir(cache, { recursive: true })
    let packed: Buffer
    try {
      packed = await readFile(compressed)
    } catch (error) {
      throw new RecorderError(
        'runtime_unavailable',
        `Cannot read packaged runtime: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (sha256(packed) !== asset.compressedSha256) {
      throw new RecorderError(
        'runtime_unavailable',
        `Runtime checksum mismatch for ${asset.executable}.`,
      )
    }
    let unpacked: Buffer
    try {
      unpacked = gunzipSync(packed)
    } catch {
      throw new RecorderError('runtime_unavailable', `Cannot unpack ${asset.executable}.`)
    }
    if (sha256(unpacked) !== asset.executableSha256) {
      throw new RecorderError(
        'runtime_unavailable',
        `Unpacked runtime checksum mismatch for ${asset.executable}.`,
      )
    }
    const temporary = join(cache, `.${asset.executable}.${process.pid}.tmp`)
    try {
      await writeFile(temporary, unpacked, { mode: 0o755 })
      const info = await stat(temporary)
      if (!info.isFile()) throw new Error('runtime target is not a file')
      await rename(temporary, target)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      if (existsSync(target) && sha256(await readFile(target)) === asset.executableSha256)
        return target
      throw new RecorderError(
        'runtime_unavailable',
        `Cannot install runtime cache ${asset.executable}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    return target
  }
}
