import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/host/config.js'
import type { NativeWindow, RecordingMetadata } from '../src/host/contracts.js'
import { WindowsNativeLocator } from '../src/host/locator.js'
import {
  buildCaptureArgs,
  decodeMp4,
  inspectStage,
  NativeEncoder,
  parseMp4,
} from '../src/host/media.js'
import { NodeProcessRunner } from '../src/host/process.js'
import { PackagedRuntimeProvider, qualifyRuntime } from '../src/host/runtime.js'
import {
  prepareRecordingDirs,
  publishRecording,
  recordingPaths,
  removeLosslessMaster,
  writeMetadata,
} from '../src/host/storage.js'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const acceptanceEnabled =
  process.platform === 'win32' && process.env.DSH_RECORDER_ACCEPTANCE === '1'

function fixtureScript(): string {
  return [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$form = New-Object System.Windows.Forms.Form',
    "$form.Text = 'Recorder Acceptance Fixture'",
    "$form.StartPosition = 'Manual'",
    '$form.Location = New-Object System.Drawing.Point(60, 60)',
    '$form.ClientSize = New-Object System.Drawing.Size(480, 320)',
    '$form.BackColor = [System.Drawing.Color]::FromArgb(20, 24, 32)',
    '$form.FormBorderStyle = "FixedToolWindow"',
    '$script:tick = 0',
    '$form.Add_Paint({ param($sender, $e)',
    '  $g = $e.Graphics',
    '  $g.Clear($sender.BackColor)',
    '  $light = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(245,245,245))',
    '  $dark = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(18,22,30))',
    '  $g.FillRectangle($light, 0, 0, 240, 320)',
    '  $g.FillRectangle($dark, 240, 0, 240, 320)',
    '  $smallFont = New-Object System.Drawing.Font("Segoe UI", 9)',
    '  $blue = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(15,70,210))',
    '  $red = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(200,20,35))',
    '  $green = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(10,130,55))',
    '  $yellow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230,180,10))',
    '  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)',
    '  $g.DrawString("Tiny blue text 0123456789", $smallFont, $blue, 8, 16)',
    '  $g.DrawString("Red text sample ABCDEF", $smallFont, $red, 8, 36)',
    '  $g.DrawString("Green text sample 987654", $smallFont, $green, 8, 56)',
    '  $g.DrawString("White text sample", $smallFont, $white, 248, 16)',
    '  $g.DrawString("Yellow text 0123456789", $smallFont, $yellow, 248, 36)',
    '  $x = 40 + ($script:tick % 80) * 2',
    '  $g.FillRectangle([System.Drawing.Brushes]::Cyan, $x, 140, 60, 30)',
    '  $g.FillRectangle([System.Drawing.Brushes]::Orange, 260, 90 + ($script:tick % 30), 80, 40)',
    '})',
    '$timer = New-Object System.Windows.Forms.Timer',
    '$timer.Interval = 50',
    '$timer.Add_Tick({ $script:tick++; $form.Invalidate() })',
    '$timer.Start()',
    '$form.Add_Shown({ $form.Activate() })',
    '[System.Windows.Forms.Application]::Run($form)',
    '',
  ].join('\n')
}

async function extractFrame(
  runner: NodeProcessRunner,
  ffmpeg: string,
  input: string,
  output: string,
  seconds: number,
): Promise<void> {
  const result = await runner.run(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      String(seconds),
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      'format=rgb24',
      output,
    ],
    { timeoutMs: 15_000 },
  )
  expect(result.code).toBe(0)
  expect(result.timedOut).toBe(false)
  expect((await stat(output)).size).toBeGreaterThan(0)
}

describe.runIf(acceptanceEnabled)('Windows native recorder acceptance', () => {
  it('qualifies the packaged runtime and fails an invalid capture target without fallback', async () => {
    const runner = new NodeProcessRunner()
    const runtime = new PackagedRuntimeProvider(
      packageDir,
      resolveConfig({}),
      'win32',
      process.env,
      'x64',
    )
    const paths = await runtime.resolve()
    await expect(qualifyRuntime(paths, runner)).resolves.toBeUndefined()
    const dir = await mkdtemp(join(tmpdir(), 'recorder-win-bad-'))
    try {
      const stage = join(dir, 'capture.mkv')
      const args = buildCaptureArgs(
        '999999999',
        { x: 0, y: 0, width: 320, height: 240 },
        stage,
        resolveConfig({ frameRate: 10, maxDurationSeconds: 1 }),
      )
      const result = await runner.run(paths.ffmpeg, args, { timeoutMs: 10_000 })
      expect(result.timedOut).toBe(false)
      expect(result.code).not.toBe(0)
      expect(result.stdout ?? '').not.toMatch(/^frame=[1-9]/mu)
      expect(result.stderr).toMatch(/Failed to setup graphics capture/i)
      const info = await stat(stage).catch(() => undefined)
      expect(info?.size ?? 0).toBe(0)
      expect(existsSync(join(dir, 'recording.mp4'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('captures a colored disposable window, encodes, validates, publishes MP4 and removes the master', async () => {
    const runner = new NodeProcessRunner()
    const locator = new WindowsNativeLocator()
    const dir = await mkdtemp(join(tmpdir(), 'recorder-win-fixture-'))
    const workspace = join(dir, 'workspace')
    await mkdir(workspace, { recursive: true })
    const script = join(dir, 'fixture.ps1')
    await writeFile(script, fixtureScript())
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script],
      { stdio: 'ignore', windowsHide: false },
    )
    try {
      const runtime = new PackagedRuntimeProvider(
        packageDir,
        resolveConfig({}),
        'win32',
        process.env,
        'x64',
      )
      const paths = await runtime.resolve()
      await expect(qualifyRuntime(paths, runner)).resolves.toBeUndefined()
      let window: NativeWindow | undefined
      for (let attempt = 0; attempt < 30 && !window; attempt += 1) {
        const windows = await locator.listWindows()
        window = windows.find(
          (item) =>
            item.processId === child.pid &&
            item.visible &&
            !item.minimized &&
            item.clientWidth > 100 &&
            item.clientHeight > 100,
        )
        if (!window) await new Promise((resolve) => setTimeout(resolve, 100))
      }
      expect(window).toBeDefined()
      if (!window) throw new Error('fixture window did not appear')
      const width = window.clientWidth
      const height = window.clientHeight
      const fps = 10
      const recordingId = '90909090-9090-4090-8090-909090909090'
      const recording = recordingPaths(workspace, recordingId)
      await prepareRecordingDirs(recording)
      const stagePart = join(recording.stagingDir, 'capture.mkv.part')
      const stage = join(recording.stagingDir, 'capture.mkv')
      const capture = await runner.run(
        paths.ffmpeg,
        buildCaptureArgs(
          window.hwnd,
          { x: 0, y: 0, width, height },
          stagePart,
          resolveConfig({ frameRate: fps, maxDurationSeconds: 2 }),
        ),
        { timeoutMs: 20_000 },
      )
      expect(capture.timedOut).toBe(false)
      expect(capture.code).toBe(0)
      expect(capture.stdout ?? '').toMatch(/^frame=[1-9]/mu)
      expect(capture.stdout ?? '').toContain('progress=end')
      expect((await stat(stagePart)).size).toBeGreaterThan(0)
      await rename(stagePart, stage)
      const inspection = await inspectStage(runner, paths.ffmpeg, stage, fps)
      expect(inspection.allBlack).toBe(false)
      expect(inspection.durationMs).toBeGreaterThanOrEqual(1500)
      if (inspection.durationMs === undefined) throw new Error('stage duration was not reported')
      const frameMs = 1000 / fps
      const expectedDurationMs = Math.max(
        frameMs,
        Math.round((inspection.durationMs - inspection.trimStartMs) / frameMs) * frameMs,
      )
      const encoded = await new NativeEncoder().encode({
        ffmpeg: paths.ffmpeg,
        stagePath: stage,
        outputPath: recording.video,
        sourceWidth: width,
        sourceHeight: height,
        expectedDurationMs,
        trimStartMs: inspection.trimStartMs,
        frameRate: fps,
        maxOutputBytes: 20_000_000,
        outputWidth: width,
        outputHeight: height,
        maxAttempts: 18,
        deadlineMs: 90_000,
      })
      const parsed = parseMp4(await readFile(recording.video))
      expect(parsed).toMatchObject({
        complete: true,
        width,
        height,
        hasAudio: false,
        videoTracks: 1,
        audioTracks: 0,
      })
      expect(['avc1', 'avc3']).toContain(parsed.videoCodec)
      expect(encoded).toMatchObject({ width, height })
      expect(encoded.bytes).toBeLessThanOrEqual(20_000_000)
      expect(encoded.frames).toBeGreaterThan(0)
      expect(Math.abs(encoded.durationMs - expectedDurationMs)).toBeLessThanOrEqual(frameMs)

      const corruptPath = join(dir, 'corrupt-payload.mp4')
      const corruptBytes = Buffer.from(await readFile(recording.video))
      const mdat = corruptBytes.indexOf(Buffer.from('mdat'))
      expect(mdat).toBeGreaterThan(0)
      for (let index = mdat + 4; index < Math.min(corruptBytes.length, mdat + 84); index += 1) {
        corruptBytes[index] = 0xff
      }
      await writeFile(corruptPath, corruptBytes)
      expect(parseMp4(corruptBytes)).toMatchObject({ complete: true, hasAudio: false })
      await expect(
        decodeMp4(
          paths.ffmpeg,
          corruptPath,
          { width, height, fps, durationMs: expectedDurationMs },
          30_000,
        ),
      ).rejects.toThrow(/decode|corrupt|invalid|failed|properties/i)

      const evidenceDir = process.env.DSH_RECORDER_ACCEPTANCE_EVIDENCE ?? join(dir, 'evidence')
      await mkdir(evidenceDir, { recursive: true })
      const stagePng = join(evidenceDir, 'recorder-acceptance-stage.png')
      const mp4Png = join(evidenceDir, 'recorder-acceptance-mp4.png')
      await extractFrame(runner, paths.ffmpeg, stage, stagePng, 0.5)
      await extractFrame(runner, paths.ffmpeg, recording.video, mp4Png, 0.5)
      const ssimRun = await runner.run(
        paths.ffmpeg,
        [
          '-hide_banner',
          '-nostats',
          '-i',
          stage,
          '-i',
          recording.video,
          '-filter_complex',
          '[0:v]fps=10,format=yuv420p,setpts=PTS-STARTPTS[r];[1:v]fps=10,format=yuv420p,setpts=PTS-STARTPTS[d];[d][r]ssim',
          '-f',
          'null',
          '-',
        ],
        { timeoutMs: 30_000 },
      )
      expect(ssimRun.code).toBe(0)
      const ssim = Number(/All:([0-9.]+)/u.exec(ssimRun.stderr)?.[1] ?? 0)
      expect(ssim).toBeGreaterThan(0.9)

      const metadata: RecordingMetadata = {
        schemaVersion: 2,
        recordingId,
        captureMethod: 'wgc-dsh-window',
        artifact: 'recording.mp4',
        mimeType: 'video/mp4',
        codec: 'h264',
        width: encoded.width,
        height: encoded.height,
        fps,
        logicalFrames: Math.max(1, Math.round(encoded.durationMs / frameMs)),
        frames: encoded.frames,
        durationMs: encoded.durationMs,
        bytes: encoded.bytes,
        maxOutputBytes: 20_000_000,
        sourceWidth: width,
        sourceHeight: height,
        adaptation: encoded.attempts,
        cadence: { presentedFps: 10, maxGapMs: 0 },
        completionReason: 'stopped',
        pluginVersion: 'test',
        dshVersion: 'test',
      }
      await writeMetadata(recording, metadata)
      await removeLosslessMaster(recording)
      await expect(stat(stage)).rejects.toThrow()
      const final = await publishRecording(recording)
      expect(final).toBe(join(recording.finalDir, 'recording.mp4'))
      expect((await readdir(recording.finalDir)).sort()).toEqual([
        'recording.json',
        'recording.mp4',
      ])
      expect(
        JSON.parse(await readFile(join(recording.finalDir, 'recording.json'), 'utf8')),
      ).toMatchObject({
        schemaVersion: 2,
        artifact: 'recording.mp4',
        mimeType: 'video/mp4',
        codec: 'h264',
        frames: encoded.frames,
      })
      expect(readdirSync(recording.finalDir)).not.toContain('capture.mkv')
      await writeFile(
        join(evidenceDir, 'recorder-acceptance.json'),
        `${JSON.stringify({ width, height, fps, expectedDurationMs, bytes: encoded.bytes, frames: encoded.frames, durationMs: encoded.durationMs, ssim, stagePng: 'recorder-acceptance-stage.png', mp4Png: 'recorder-acceptance-mp4.png', metadataSchemaVersion: 2 }, null, 2)}\n`,
      )
    } finally {
      if (child.pid !== undefined) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
      }
      await rm(dir, { recursive: true, force: true })
    }
  })
})
