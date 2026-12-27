import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  discardStaging,
  prepareRecordingDirs,
  publishRecording,
  recordingPaths,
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
})
