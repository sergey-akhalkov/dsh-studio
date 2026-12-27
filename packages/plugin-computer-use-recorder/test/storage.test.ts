import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  discardStaging,
  prepareRecordingDirs,
  publishRecording,
  recordingPaths,
  recoverAbandonedStaging,
  writeMetadata,
} from '../src/host/storage.js'

describe('recording storage', () => {
  it('keeps staging under the workspace and refuses unsafe identifiers', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-'))
    expect(() => recordingPaths(workspace, '../escape')).toThrow(/identifier is invalid/)
    const id = '11111111-1111-4111-8111-111111111111'
    const paths = recordingPaths(workspace, id)
    expect(paths.stagingDir.startsWith(paths.recordingsRoot)).toBe(true)
    expect(paths.finalDir.startsWith(paths.recordingsRoot)).toBe(true)
    await prepareRecordingDirs(paths)
    await writeFile(paths.gif, Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00'))
    await writeMetadata(paths, {
      schemaVersion: 1,
      recordingId: id,
      captureMethod: 'wgc-dsh-preview',
      artifact: 'recording.gif',
      mimeType: 'image/gif',
      width: 1,
      height: 1,
      fps: 25,
      logicalFrames: 1,
      imageBlocks: 1,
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
    expect(final).toBe(join(paths.finalDir, 'recording.gif'))
    expect((await readFile(final)).subarray(0, 3).toString()).toBe('GIF')
    expect(await discardStaging(paths)).toEqual([])
  })

  it('refuses to publish a collision over an existing recording', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-storage-collision-'))
    const id = '22222222-2222-4222-8222-222222222222'
    const paths = recordingPaths(workspace, id)
    await prepareRecordingDirs(paths)
    await writeFile(paths.gif, Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00'))
    await writeFile(paths.metadata, '{}')
    await publishRecording(paths)
    const next = recordingPaths(workspace, id)
    await expect(prepareRecordingDirs(next)).rejects.toThrow(/already exists/)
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
