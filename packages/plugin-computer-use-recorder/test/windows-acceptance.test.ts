import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/host/config.js'
import type { NativeWindow } from '../src/host/contracts.js'
import { WindowsNativeLocator } from '../src/host/locator.js'
import { buildCaptureArgs, inspectStage, NativeEncoder, parseGif } from '../src/host/media.js'
import { NodeProcessRunner } from '../src/host/process.js'
import { PackagedRuntimeProvider, qualifyRuntime } from '../src/host/runtime.js'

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
    '$form.BackColor = [System.Drawing.Color]::FromArgb(22, 32, 54)',
    '$form.FormBorderStyle = "FixedToolWindow"',
    '$script:tick = 0',
    '$form.Add_Paint({ param($sender, $e)',
    '  $e.Graphics.Clear($sender.BackColor)',
    '  $x = 40 + ($script:tick % 100) * 3',
    '  $e.Graphics.FillRectangle([System.Drawing.Brushes]::Cyan, $x, 140, 70, 36)',
    '  $e.Graphics.FillRectangle([System.Drawing.Brushes]::Orange, 260, 90 + ($script:tick % 40), 90, 46)',
    '  $e.Graphics.DrawString("Recorder fixture tick $script:tick", (New-Object System.Drawing.Font("Segoe UI", 16)), [System.Drawing.Brushes]::White, 24, 28)',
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

describe.runIf(acceptanceEnabled)('Windows native recorder acceptance', () => {
  it('qualifies the packaged runtimes and fails an invalid capture target without fallback', async () => {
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
      const stage = join(dir, 'stage.mkv')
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
      expect(existsSync(join(dir, 'recording.gif'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('captures and encodes a disposable sanitized window with packaged WGC/FFmpeg/gifski', async () => {
    const runner = new NodeProcessRunner()
    const locator = new WindowsNativeLocator()
    const dir = await mkdtemp(join(tmpdir(), 'recorder-win-fixture-'))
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
      const stage = join(dir, 'capture.mkv')
      const fps = 10
      const capture = await runner.run(
        paths.ffmpeg,
        buildCaptureArgs(
          window.hwnd,
          { x: 0, y: 0, width, height },
          stage,
          resolveConfig({ frameRate: fps, maxDurationSeconds: 2 }),
        ),
        { timeoutMs: 20_000 },
      )
      expect(capture.timedOut).toBe(false)
      expect(capture.code).toBe(0)
      expect(capture.stdout ?? '').toMatch(/^frame=[1-9]/mu)
      expect(capture.stdout ?? '').toContain('progress=end')
      expect((await stat(stage)).size).toBeGreaterThan(0)
      const inspection = await inspectStage(runner, paths.ffmpeg, stage, fps)
      expect(inspection.allBlack).toBe(false)
      expect(inspection.durationMs).toBeGreaterThanOrEqual(1500)
      if (inspection.durationMs === undefined) throw new Error('stage duration was not reported')
      const gifPath = join(dir, 'recording.gif')
      const encoded = await new NativeEncoder().encode({
        ffmpeg: paths.ffmpeg,
        gifski: paths.gifski,
        stagePath: stage,
        outputPath: gifPath,
        sourceWidth: width,
        sourceHeight: height,
        expectedDurationMs: inspection.durationMs,
        trimStartMs: inspection.trimStartMs,
        frameRate: fps,
        maxOutputBytes: 20_000_000,
        outputWidth: width,
        outputHeight: height,
        maxAttempts: 18,
        deadlineMs: 60_000,
      })
      const gif = parseGif(await readFile(gifPath))
      expect(gif.complete).toBe(true)
      expect(gif.width).toBe(width)
      expect(gif.height).toBe(height)
      expect(encoded.bytes).toBeLessThanOrEqual(20_000_000)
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
