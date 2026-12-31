import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { hostname as osHostname } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { RecordingMetadata } from './contracts.js'
import { RecorderError } from './errors.js'
import { parseMp4 } from './media.js'

export interface RecordingPaths {
  workspace: string
  recordingsRoot: string
  stagingDir: string
  finalDir: string
  video: string
  metadata: string
}

export function newRecordingId(): string {
  return randomUUID()
}

export function recordingPaths(workspaceInput: string, recordingId: string): RecordingPaths {
  if (!/^[0-9a-f-]{36}$/u.test(recordingId)) {
    throw new RecorderError('invalid_recording_id', 'Recording identifier is invalid.')
  }
  const workspace = resolve(workspaceInput)
  const recordingsRoot = join(workspace, '.dsh', 'design', 'recordings')
  const stagingDir = join(recordingsRoot, `.${recordingId}.staging`)
  const finalDir = join(recordingsRoot, recordingId)
  return {
    workspace,
    recordingsRoot,
    stagingDir,
    finalDir,
    video: join(stagingDir, 'recording.mp4'),
    metadata: join(stagingDir, 'recording.json'),
  }
}

function inside(root: string, child: string): boolean {
  const rel = relative(resolve(root), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !rel.includes(`..${sep}`)
}

export async function prepareRecordingDirs(paths: RecordingPaths): Promise<void> {
  if (!inside(paths.workspace, paths.stagingDir) || !inside(paths.workspace, paths.finalDir)) {
    throw new RecorderError('unsafe_output', 'Recording path escaped the invoking workspace.')
  }
  await assertSafeParents(paths.workspace, paths.recordingsRoot)
  await mkdir(paths.recordingsRoot, { recursive: true })
  const rootStat = await lstat(paths.recordingsRoot)
  if (rootStat.isSymbolicLink()) {
    throw new RecorderError('unsafe_output', 'Recording root is a symbolic link.')
  }
  if (!rootStat.isDirectory()) {
    throw new RecorderError('unsafe_output', 'Recording root is not a directory.')
  }
  await mkdir(paths.stagingDir, { recursive: false })
  await writeFile(
    join(paths.stagingDir, '.owner.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      recordingId: basename(paths.stagingDir).slice(1, -'.staging'.length),
      pid: process.pid,
      hostname: osHostname(),
      createdAt: Date.now(),
    })}\n`,
    { encoding: 'utf8', flag: 'wx' },
  )
  try {
    await access(paths.finalDir, constants.F_OK)
    throw new RecorderError('output_collision', 'Recording output directory already exists.')
  } catch (error) {
    if (error instanceof RecorderError) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function writeMetadata(
  paths: RecordingPaths,
  metadata: RecordingMetadata,
): Promise<void> {
  await writeFile(paths.metadata, `${JSON.stringify(metadata, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  })
}

async function assertSafeParents(workspace: string, target: string): Promise<void> {
  if (!inside(workspace, target)) {
    throw new RecorderError('unsafe_output', 'Recording path escaped the invoking workspace.')
  }
  let current = resolve(workspace)
  for (const part of relative(resolve(workspace), resolve(target)).split(sep).filter(Boolean)) {
    current = join(current, part)
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new RecorderError('unsafe_output', `Recording path could not be inspected: ${current}`)
    }
    if (info.isSymbolicLink()) {
      throw new RecorderError('unsafe_output', `Recording path is a symbolic link: ${current}`)
    }
    if (!info.isDirectory()) {
      throw new RecorderError(
        'unsafe_output',
        `Recording path component is not a directory: ${current}`,
      )
    }
  }
}

export async function publishRecording(
  paths: RecordingPaths,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) {
    throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
  }
  const video = parseMp4(await readFile(paths.video))
  if (
    !video.complete ||
    (video.videoCodec !== 'avc1' && video.videoCodec !== 'avc3') ||
    video.videoTracks !== 1 ||
    video.audioTracks !== 0
  ) {
    throw new RecorderError('invalid_mp4', 'Staged MP4 is missing or malformed.')
  }
  await lstat(paths.metadata)
  const marker = join(paths.stagingDir, '.owner.json')
  try {
    await unlink(marker)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new RecorderError(
        'cleanup_failed',
        `Owned owner marker could not be removed: ${marker}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  try {
    await access(paths.finalDir, constants.F_OK)
    throw new RecorderError('output_collision', 'Recording output directory already exists.')
  } catch (error) {
    if (error instanceof RecorderError) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (signal?.aborted) {
    throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
  }
  await rename(paths.stagingDir, paths.finalDir)
  if (signal?.aborted) {
    const errors = await discardPublished(paths)
    if (errors.length > 0) {
      throw new RecorderError(
        'publication_cleanup_failed',
        `Cancelled publication could not be removed: ${errors.join('; ')}`,
      )
    }
    throw new RecorderError('encoding_cancelled', 'MP4 finalization was cancelled.')
  }
  return join(paths.finalDir, 'recording.mp4')
}

export async function discardPublished(paths: RecordingPaths): Promise<string[]> {
  if (!inside(paths.workspace, paths.finalDir)) return []
  const errors: string[] = []
  try {
    await access(paths.finalDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return errors
    errors.push(`${paths.finalDir}: ${error instanceof Error ? error.message : String(error)}`)
    return errors
  }
  try {
    await rm(paths.finalDir, { recursive: true, force: false })
  } catch (error) {
    errors.push(`${paths.finalDir}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return errors
}

export async function removeLosslessMaster(paths: RecordingPaths): Promise<void> {
  const master = join(paths.stagingDir, 'capture.mkv')
  if (!inside(paths.workspace, master)) {
    throw new RecorderError('unsafe_output', 'Lossless master escaped the invoking workspace.')
  }
  try {
    await unlink(master)
  } catch (error) {
    throw new RecorderError(
      'master_cleanup_failed',
      `Owned lossless master could not be removed: ${master}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export async function discardStaging(paths: RecordingPaths): Promise<string[]> {
  if (!inside(paths.workspace, paths.stagingDir)) return []
  const errors: string[] = []
  try {
    await access(paths.stagingDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return errors
    errors.push(`${paths.stagingDir}: ${error instanceof Error ? error.message : String(error)}`)
    return errors
  }
  try {
    await rm(paths.stagingDir, { recursive: true, force: true })
  } catch (error) {
    errors.push(`${paths.stagingDir}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return errors
}

export interface StagingRecoveryOptions {
  isProcessAlive?: (pid: number) => boolean
  hostname?: string
  remove?: (directory: string) => Promise<void>
}

export interface StagingRecoveryResult {
  removed: string[]
  preserved: string[]
  errors: string[]
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/**
 * Remove only staging directories whose ownership marker names a dead process on this host.
 * Missing, malformed, foreign or active-owner markers are preserved.
 */
export async function recoverAbandonedStaging(
  workspaceInput: string,
  options: StagingRecoveryOptions = {},
): Promise<StagingRecoveryResult> {
  const workspace = resolve(workspaceInput)
  const root = join(workspace, '.dsh', 'design', 'recordings')
  const result: StagingRecoveryResult = { removed: [], preserved: [], errors: [] }
  try {
    await assertSafeParents(workspace, root)
  } catch (error) {
    result.errors.push(`${root}: ${error instanceof Error ? error.message : String(error)}`)
    return result
  }
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
    result.errors.push(`${root}: ${error instanceof Error ? error.message : String(error)}`)
    return result
  }
  const alive = options.isProcessAlive ?? processAlive
  const hostLabel = options.hostname ?? osHostname()
  const remove =
    options.remove ?? ((directory: string) => rm(directory, { recursive: true, force: false }))
  for (const entry of entries) {
    if (!/^\.[0-9a-f-]{36}\.staging$/u.test(entry)) continue
    const directory = join(root, entry)
    if (!inside(workspace, directory)) continue
    const recordingId = entry.slice(1, -'.staging'.length)
    let marker: Record<string, unknown>
    try {
      marker = JSON.parse(await readFile(join(directory, '.owner.json'), 'utf8')) as Record<
        string,
        unknown
      >
    } catch {
      result.preserved.push(directory)
      continue
    }
    const valid =
      marker.schemaVersion === 1 &&
      marker.recordingId === recordingId &&
      typeof marker.pid === 'number' &&
      typeof marker.hostname === 'string'
    if (!valid || marker.hostname !== hostLabel) {
      result.preserved.push(directory)
      continue
    }
    if (alive(marker.pid as number)) {
      result.preserved.push(directory)
      continue
    }
    try {
      await remove(directory)
      result.removed.push(directory)
    } catch (error) {
      result.errors.push(`${directory}: ${error instanceof Error ? error.message : String(error)}`)
      result.preserved.push(directory)
    }
  }
  return result
}
