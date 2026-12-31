import { access, mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  discardPublished,
  discardStaging,
  prepareRecordingDirs,
  publishRecording,
  recordingPaths,
  recoverAbandonedStaging,
  removeLosslessMaster,
  writeMetadata,
} from '../src/host/storage.js'
import { makeMp4 } from './mp4-fixture.js'

describe('recording storage', () => {
  it('keeps staging under the workspace and refuses unsafe identifiers', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-'))
    expect(() => recordingPaths(workspace, '../escape')).toThrow(/identifier is invalid/)
    const id = '11111111-1111-4111-8111-111111111111'
    const paths = recordingPaths(workspace, id)
    expect(paths.stagingDir.startsWith(paths.recordingsRoot)).toBe(true)
    expect(paths.finalDir.startsWith(paths.recordingsRoot)).toBe(true)
    await prepareRecordingDirs(paths)
    await writeFile(paths.video, makeMp4({ width: 2, height: 2, durationMs: 40 }))
    await writeMetadata(paths, {
      schemaVersion: 2,
      recordingId: id,
      captureMethod: 'wgc-dsh-window',
      artifact: 'recording.mp4',
      mimeType: 'video/mp4',
      codec: 'h264',
      width: 2,
      height: 2,
      fps: 25,
      logicalFrames: 1,
      frames: 1,
      durationMs: 40,
      bytes: 13,
      maxOutputBytes: 20_000_000,
      sourceWidth: 1,
      sourceHeight: 1,
      adaptation: [],
      cadence: { presentedFps: 30, maxGapMs: 33 },
      completionReason: 'stopped',
      pluginVersion: 'test',
      dshVersion: 'test',
    })
    const final = await publishRecording(paths)
    expect(final).toBe(join(paths.finalDir, 'recording.mp4'))
    expect((await readFile(final)).subarray(4, 8).toString()).toBe('ftyp')
    expect(await discardStaging(paths)).toEqual([])
  })

  it('refuses to publish a collision over an existing recording', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-collision-'))
    const id = '22222222-2222-4222-8222-222222222222'
    const paths = recordingPaths(workspace, id)
    await prepareRecordingDirs(paths)
    await writeFile(paths.video, makeMp4({ width: 2, height: 2, durationMs: 40 }))
    await writeFile(paths.metadata, '{}')
    await publishRecording(paths)
    const next = recordingPaths(workspace, id)
    await expect(prepareRecordingDirs(next)).rejects.toThrow(/already exists/)
  })

  it('removes only the owned lossless master before publication and reports failure with its path', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-master-'))
    const paths = recordingPaths(workspace, '12121212-1212-4212-8212-121212121212')
    await prepareRecordingDirs(paths)
    await writeFile(join(paths.stagingDir, 'capture.mkv'), Buffer.from('lossless'))
    await writeFile(paths.video, makeMp4({ width: 2, height: 2, durationMs: 80 }))
    await writeFile(join(workspace, 'unrelated.txt'), 'keep me')
    await removeLosslessMaster(paths)
    await expect(access(join(paths.stagingDir, 'capture.mkv'))).rejects.toThrow()
    expect(await readFile(join(workspace, 'unrelated.txt'), 'utf8')).toBe('keep me')
    expect((await readFile(paths.video)).subarray(4, 8).toString()).toBe('ftyp')

    const locked = recordingPaths(workspace, '34343434-3434-4434-8434-343434343434')
    await prepareRecordingDirs(locked)
    await mkdir(join(locked.stagingDir, 'capture.mkv'))
    await expect(removeLosslessMaster(locked)).rejects.toMatchObject({
      code: 'master_cleanup_failed',
      message: expect.stringContaining('capture.mkv'),
    })
  })

  it('refuses to publish an MP4 without an ftyp box', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-ftyp-'))
    const paths = recordingPaths(workspace, '56565656-5656-4656-8656-565656565656')
    await prepareRecordingDirs(paths)
    await writeFile(paths.video, makeMp4({ width: 2, height: 2, durationMs: 40, omitFtyp: true }))
    await writeFile(paths.metadata, '{}')
    await expect(publishRecording(paths)).rejects.toMatchObject({ code: 'invalid_mp4' })
    await expect(access(paths.finalDir)).rejects.toThrow()
  })

  it('refuses a recordings root that is a symlink or junction', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-link-'))
    const outside = await mkdtemp(join(tmpdir(), 'recorder-storage-outside-'))
    const design = join(workspace, '.dsh', 'design')
    await mkdir(design, { recursive: true })
    await symlink(
      outside,
      join(design, 'recordings'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const paths = recordingPaths(workspace, '88888888-8888-4888-8888-888888888888')
    await expect(prepareRecordingDirs(paths)).rejects.toThrow(/symbolic link/)
  })

  it('refuses a redirected existing parent before creating any directories', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-parent-link-'))
    const outside = await mkdtemp(join(tmpdir(), 'recorder-storage-parent-outside-'))
    await symlink(
      outside,
      join(workspace, '.dsh'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const paths = recordingPaths(workspace, '89898989-8989-4898-8898-898989898989')
    await expect(prepareRecordingDirs(paths)).rejects.toMatchObject({
      code: 'unsafe_output',
      message: expect.stringContaining('.dsh'),
    })
    await expect(access(join(outside, 'design'))).rejects.toThrow()
    await expect(access(join(outside, 'recordings'))).rejects.toThrow()
  })

  it('refuses publication when the owned owner marker cannot be removed', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-marker-'))
    const paths = recordingPaths(workspace, '97979797-9797-4797-8797-979797979797')
    await prepareRecordingDirs(paths)
    await writeFile(paths.video, makeMp4({ width: 2, height: 2, durationMs: 80 }))
    await writeFile(paths.metadata, '{}')
    const marker = join(paths.stagingDir, '.owner.json')
    await unlink(marker)
    await mkdir(marker)
    await expect(publishRecording(paths)).rejects.toMatchObject({
      code: 'cleanup_failed',
      message: expect.stringContaining('.owner.json'),
    })
    await expect(access(paths.finalDir)).rejects.toThrow()
    await expect(access(paths.video)).resolves.toBeUndefined()
  })

  it('rolls back a publication that finishes after cancellation', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-cancel-publish-'))
    const paths = recordingPaths(workspace, '98989898-9898-4898-8898-989898989898')
    await prepareRecordingDirs(paths)
    await writeFile(paths.video, makeMp4({ width: 2, height: 2, durationMs: 80 }))
    await writeFile(paths.metadata, '{}')
    let reads = 0
    const signal = {} as AbortSignal
    Object.defineProperty(signal, 'aborted', {
      get: () => {
        reads += 1
        return reads > 2
      },
    })
    await expect(publishRecording(paths, signal)).rejects.toMatchObject({
      code: 'encoding_cancelled',
    })
    expect(reads).toBe(3)
    await expect(access(paths.finalDir)).rejects.toThrow()
    await expect(access(paths.stagingDir)).rejects.toThrow()
  })

  it('reports non-ENOENT inspection failures when discarding a published directory', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-inspect-'))
    const paths = recordingPaths(workspace, '91919191-9191-4191-8191-919191919191')
    const invalid = { ...paths, finalDir: `${paths.finalDir}\u0000bad` }
    const errors = await discardPublished(invalid)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(paths.finalDir)
  })

  it('reports a non-directory write target as failure without overwriting files', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-broken-'))
    await mkdir(join(workspace, '.dsh', 'design'), { recursive: true })
    await writeFile(join(workspace, '.dsh', 'design', 'recordings'), 'not a directory')
    const paths = recordingPaths(workspace, '99999999-9999-4999-8999-999999999999')
    await expect(prepareRecordingDirs(paths)).rejects.toThrow()
    expect(await readFile(join(workspace, '.dsh', 'design', 'recordings'), 'utf8')).toBe(
      'not a directory',
    )
  })

  it('recovers only provably dead owned staging and preserves uncertain directories', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-recovery-'))
    const root = join(workspace, '.dsh', 'design', 'recordings')
    const make = async (id: string, marker: unknown) => {
      const directory = join(root, `.${id}.staging`)
      await mkdir(directory, { recursive: true })
      if (marker !== undefined) {
        await writeFile(join(directory, '.owner.json'), JSON.stringify(marker))
      }
      return directory
    }
    const deadId = '33333333-3333-4333-8333-333333333333'
    const activeId = '44444444-4444-4444-8444-444444444444'
    const missingId = '55555555-5555-4555-8555-555555555555'
    const foreignId = '66666666-6666-4666-8666-666666666666'
    const dead = await make(deadId, {
      schemaVersion: 1,
      recordingId: deadId,
      pid: 999999,
      hostname: 'test-host',
    })
    const active = await make(activeId, {
      schemaVersion: 1,
      recordingId: activeId,
      pid: 4242,
      hostname: 'test-host',
    })
    const missing = await make(missingId, undefined)
    const foreign = await make(foreignId, {
      schemaVersion: 1,
      recordingId: foreignId,
      pid: 999999,
      hostname: 'other-host',
    })
    const result = await recoverAbandonedStaging(workspace, {
      hostname: 'test-host',
      isProcessAlive: (pid) => pid === 4242,
    })
    expect(result.removed).toEqual([dead])
    expect(result.errors).toEqual([])
    expect(result.preserved.sort()).toEqual([active, foreign, missing].sort())

    const locked = await make('77777777-7777-4777-8777-777777777777', {
      schemaVersion: 1,
      recordingId: '77777777-7777-4777-8777-777777777777',
      pid: 999999,
      hostname: 'test-host',
    })
    const failed = await recoverAbandonedStaging(workspace, {
      hostname: 'test-host',
      isProcessAlive: () => false,
      remove: async () => {
        throw new Error('file is locked')
      },
    })
    expect(failed.errors.some((item) => item.includes('file is locked'))).toBe(true)
    expect(failed.preserved).toContain(locked)
  })
})
