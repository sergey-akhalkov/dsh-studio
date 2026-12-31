import { spawn } from 'node:child_process'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/host/config.js'
import type {
  ClientReport,
  NativeWindow,
  RecordingConfig,
  RecordingDeps,
} from '../src/host/contracts.js'
import { RecorderError } from '../src/host/errors.js'
import {
  buildCaptureArgs,
  buildMp4Args,
  candidateLadder,
  inspectStage,
  parseFfmpegDurationMs,
  parseMp4,
} from '../src/host/media.js'
import { choosePreview, previewHealthy } from '../src/host/preview.js'
import { RecordingManager } from '../src/host/recording.js'
import { ReportStore } from '../src/host/report-store.js'
import { createRecorderSkillProvider } from '../src/host/skill.js'
import type {
  EncodeRequest,
  Encoder,
  NativeLocator,
  ProcessRunner,
  RuntimeProvider,
  SpawnedProcess,
} from './helpers.js'
import { makeMp4 } from './mp4-fixture.js'

function report(now: number, overrides: Record<string, unknown> = {}) {
  return {
    protocol: 1 as const,
    rendererId: 'renderer-1',
    generation: 1,
    sessionId: 'session-1',
    documentVisible: true,
    window: {
      screenX: 0,
      screenY: 0,
      outerWidth: 1200,
      outerHeight: 800,
      innerWidth: 1200,
      innerHeight: 800,
      dpr: 1,
    },
    previews: [
      {
        selector: 'preview-1',
        label: 'Demo · Window',
        rect: { x: 100, y: 100, width: 640, height: 360 },
        visible: true,
        chromeHidden: true,
        occluded: false,
        streaming: true,
        presentedFps: 30,
        maxGapMs: 33,
        sampleMs: 2500,
      },
    ],
    observedAt: now,
    ...overrides,
  }
}

class FakeProcess implements SpawnedProcess {
  readonly pid = 1234
  readonly stdin = {
    write: () => true,
    end: () => {
      this.finish(0)
    },
  } as unknown as NodeJS.WritableStream
  readonly stdout = null
  readonly stderr = null
  readonly exited: Promise<{
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
    timedOut: boolean
  }>
  #resolve: (value: {
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
    timedOut: boolean
  }) => void = () => undefined

  constructor(stagePath: string) {
    this.exited = new Promise((resolve) => {
      this.#resolve = resolve
    })
    void writeFile(stagePath, Buffer.from('stage')).catch(() => undefined)
  }

  finish(code: number | null): void {
    this.#resolve({ code, signal: null, stderr: '', timedOut: false })
  }

  kill(): void {
    this.finish(null)
  }
}

async function makeHarness(
  options: {
    report?: ClientReport
    windows?: NativeWindow[]
    maxConcurrentRecordings?: number
    config?: RecordingConfig | (() => RecordingConfig)
    encoder?: Encoder
    publish?: NonNullable<RecordingDeps['publish']>
    spawn?: (args: string[]) => SpawnedProcess
    run?: ProcessRunner['run']
    runtime?: RuntimeProvider
  } = {},
) {
  const workspace = await mkdtemp(join(tmpdir(), 'recorder-test-'))
  let now = 10_000
  const storedReport = (options.report ?? report(now)) as unknown as ClientReport
  const reports = {
    latest(sessionId: string, _maxAgeMs: number, currentNow: number) {
      return sessionId === storedReport.sessionId
        ? [{ report: storedReport, receivedAt: currentNow }]
        : []
    },
  }
  const fakeProcess = { current: undefined as SpawnedProcess | undefined }
  const spawnCalls: string[][] = []
  let encoderRequest: EncodeRequest | undefined
  const runner: ProcessRunner = {
    spawn(_file, args) {
      spawnCalls.push(args)
      fakeProcess.current = options.spawn?.(args) ?? new FakeProcess(args[args.length - 1]!)
      return fakeProcess.current
    },
    run:
      options.run ??
      (async (_file, args) => {
        if (args.includes('filter=gfxcapture')) {
          return {
            code: 0,
            signal: null,
            stderr: '',
            stdout: 'Filter gfxcapture\n  Capture graphics/screen content',
            timedOut: false,
          }
        }
        if (args.includes('encoder=libx264')) {
          return {
            code: 0,
            signal: null,
            stderr: '',
            stdout: 'libx264 H.264 / AVC',
            timedOut: false,
          }
        }
        if (args.includes('muxer=mp4')) {
          return { code: 0, signal: null, stderr: '', stdout: 'Muxer mp4 MP4', timedOut: false }
        }
        return { code: 0, signal: null, stderr: '', stdout: '', timedOut: false }
      }),
  }
  const runtime: RuntimeProvider = options.runtime ?? {
    platform: 'win32',
    async resolve() {
      return { ffmpeg: 'ffmpeg.exe' }
    },
  }
  const locator: NativeLocator = {
    async listWindows() {
      return (
        options.windows ?? [
          {
            hwnd: '4242',
            title: 'DeepSeek Harness',
            className: 'Chrome_WidgetWin_1',
            processId: 1,
            executablePath: process.execPath,
            clientX: 0,
            clientY: 0,
            clientWidth: 1400,
            clientHeight: 900,
            visible: true,
            minimized: false,
          },
        ]
      )
    },
  }
  const encoder: Encoder = options.encoder ?? {
    async encode(request) {
      encoderRequest = request
      const gif = makeMp4({
        width: request.outputWidth,
        height: request.outputHeight,
        durationMs: request.expectedDurationMs,
      })
      await writeFile(request.outputPath, gif)
      return {
        bytes: gif.length,
        width: request.outputWidth,
        height: request.outputHeight,
        durationMs: request.expectedDurationMs,
        frames: 2,
        attempts: [
          {
            width: request.outputWidth,
            height: request.outputHeight,
            crf: 18,
            bytes: gif.length,
            accepted: true,
          },
        ],
      }
    },
  }
  const config =
    options.config ??
    resolveConfig({
      ...(options.maxConcurrentRecordings === undefined
        ? {}
        : { maxConcurrentRecordings: options.maxConcurrentRecordings }),
    })
  const makeManager = (overrides: { encoder?: Encoder; report?: ClientReport } = {}) => {
    const chosenReport = overrides.report ?? storedReport
    const chosenReports = overrides.report
      ? {
          latest(sessionId: string, _maxAgeMs: number, currentNow: number) {
            return sessionId === chosenReport.sessionId
              ? [{ report: chosenReport, receivedAt: currentNow }]
              : []
          },
        }
      : reports
    return new RecordingManager({
      config,
      reports: chosenReports,
      locator,
      runtime,
      runner,
      encoder: overrides.encoder ?? encoder,
      ...(options.publish === undefined ? {} : { publish: options.publish }),
      now: () => now,
      sleep: async (ms) => {
        now += ms
      },
      workingDirectory: () => workspace,
      version: 'test',
      dshVersion: 'test',
    })
  }
  const manager = makeManager()
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { cwd: workspace } },
  } as never
  return {
    manager,
    makeManager,
    reports,
    report: storedReport,
    workspace,
    fakeProcess,
    spawnCalls,
    agent,
    getEncoderRequest: () => encoderRequest,
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe('recorder config and preview selection', () => {
  it('validates defaults and rejects limit increases', () => {
    const config = resolveConfig({})
    expect(config.maxOutputBytes).toBe(20_000_000)
    expect(config.outputSizeMode).toBe('native')
    expect(config.outputWidth).toBe(720)
    expect(config.outputHeight).toBe(576)
    expect(config.frameRate).toBe(24)
    expect(config.maxDurationSeconds).toBeUndefined()
    expect(() => resolveConfig({ maxOutputBytes: 20_000_001 })).toThrow()
    expect(resolveConfig({ maxDurationSeconds: 61 }).maxDurationSeconds).toBe(61)
    expect(() => resolveConfig({ maxDurationSeconds: 0 })).toThrow(/positive integer/)
    expect(() => resolveConfig({ maxDurationSeconds: 1.5 })).toThrow(/positive integer/)
    expect(() => resolveConfig({ frameRate: 31 })).toThrow(/frameRate must be an integer/)
    expect(() => resolveConfig({ outputWidth: 721 })).toThrow(/even integer/)
    expect(() => resolveConfig({ outputSizeMode: 'custom' })).toThrow(/outputSizeMode/)
    expect(resolveConfig({ outputSizeMode: 'fixed' }).outputSizeMode).toBe('fixed')
    expect(resolveConfig({ frameRate: 10 }).frameRate).toBe(10)
    expect(
      resolveConfig({
        frameRate: { get: () => 20 },
        outputWidth: { get: () => 1024 },
        outputHeight: { get: () => 768 },
        outputSizeMode: { get: () => 'fixed' },
        maxDurationSeconds: { get: () => 45 },
      }).frameRate,
    ).toBe(20)
    expect(resolveConfig({ outputSizeMode: { get: () => 'fixed' } }).outputSizeMode).toBe('fixed')
    expect(resolveConfig({ maxDurationSeconds: { get: () => 45 } }).maxDurationSeconds).toBe(45)
    const schemaDefaults = Config({})
    expect(schemaDefaults.frameRate.get()).toBe(24)
    expect(schemaDefaults.outputSizeMode.get()).toBe('native')
    expect(schemaDefaults.outputWidth.get()).toBe(720)
    expect(schemaDefaults.outputHeight.get()).toBe(576)
    expect(schemaDefaults.maxDurationSeconds.get()).toBeUndefined()
    expect(Config({ maxDurationSeconds: 61 }).maxDurationSeconds.get()).toBe(61)
    expect(Config({ outputSizeMode: 'fixed' }).outputSizeMode.get()).toBe('fixed')
    expect(() => Config({ frameRate: 31 })).toThrow()
    expect(() => Config({ outputSizeMode: 'custom' })).toThrow()
    expect(() => Config({ maxDurationSeconds: 0 })).toThrow()
  })

  it('requires an explicit target when several previews are eligible', () => {
    const store = new ReportStore()
    const first = report(1000) as never as Parameters<ReportStore['ingest']>[0]
    const second = structuredClone(first.previews[0]!)
    second.selector = 'preview-2'
    second.label = 'Other · Window'
    first.previews.push(second)
    store.ingest(first, 1000)
    expect(previewHealthy(first.previews[0]!)).toBe(true)
    expect(choosePreview(store.latest('session-1', 1000, 1100), 'other-session', 1100)).toEqual({
      kind: 'none',
    })
    expect(choosePreview(store.latest('session-1', 1000, 2001), 'session-1', 2001)).toEqual({
      kind: 'none',
    })
    expect(choosePreview(store.latest('session-1', 1000, 1100), 'session-1', 1100)).toMatchObject({
      kind: 'target_required',
    })
    expect(
      choosePreview(store.latest('session-1', 1000, 1100), 'session-1', 1100, 'preview-2'),
    ).toMatchObject({ kind: 'selected' })
  })

  it('does not reject a preview for low cadence or presentation gaps', () => {
    const value = report(1000)
    value.previews[0]!.presentedFps = 15
    value.previews[0]!.maxGapMs = 900
    value.previews[0]!.sampleMs = 0
    expect(previewHealthy(value.previews[0] as never)).toBe(true)
    value.previews[0]!.visible = false
    expect(previewHealthy(value.previews[0] as never)).toBe(false)
  })
})

describe('media command construction and MP4 validation', () => {
  it('builds a cropped, cursor-free gfxcapture command and deterministic candidates', () => {
    const args = buildCaptureArgs(
      '4242',
      { x: 10, y: 20, width: 640, height: 360 },
      'stage.part',
      resolveConfig({ maxDurationSeconds: 30 }),
    )
    const graph = args[args.indexOf('-filter_complex') + 1]!
    expect(graph).toContain('gfxcapture=hwnd=4242')
    expect(graph).toContain('capture_cursor=0')
    expect(graph).toContain('capture_border=0')
    expect(graph).toContain('display_border=1')
    expect(graph).toContain('fps=24')
    expect(graph).toContain('crop=640:360:10:20')
    expect(args[args.indexOf('-t') + 1]).toBe('30')
    const unlimited = buildCaptureArgs(
      '4242',
      { x: 10, y: 20, width: 640, height: 360 },
      'stage.part',
      resolveConfig({}),
    )
    expect(unlimited).not.toContain('-t')
    const twenty = buildCaptureArgs(
      '4242',
      { x: 10, y: 20, width: 640, height: 360 },
      'stage.part',
      resolveConfig({ frameRate: 20 }),
    )
    expect(twenty.join(' ')).toContain('max_framerate=20')
    expect(twenty.join(' ')).toContain('fps=20')
    const encoder20 = buildMp4Args('stage.mkv', 'out.mp4', 640, 360, 18, 20)
    expect(encoder20[encoder20.indexOf('-r') + 1]).toBe('20')
    const ladder = candidateLadder(720, 576, 18)
    expect(ladder[0]).toEqual({ width: 720, height: 576, crf: 18 })
    expect(ladder[1]).toEqual({ width: 720, height: 576, crf: 20 })
    expect(ladder[2]).toEqual({ width: 720, height: 576, crf: 22 })
    expect(ladder[3]).toEqual({ width: 612, height: 490, crf: 18 })
    expect(ladder.length).toBeLessThanOrEqual(18)
    expect(ladder.some((item) => item.width > 720 || item.height > 576)).toBe(false)
    expect(encoder20[encoder20.indexOf('-vf') + 1]).toContain('scale=640:360:flags=lanczos')
    expect(parseFfmpegDurationMs('Duration: 00:00:02.04, start: 0.000000, bitrate: 1 kb/s')).toBe(
      2040,
    )
  })

  it('parses complete H.264 MP4s and rejects truncation', () => {
    const mp4 = parseMp4(makeMp4({ width: 640, height: 360, durationMs: 80 }))
    expect(mp4).toMatchObject({
      width: 640,
      height: 360,
      videoCodec: 'avc1',
      durationMs: 80,
      hasAudio: false,
      complete: true,
    })
    expect(() => parseMp4(makeMp4({ truncateMoov: true }))).toThrow(/truncated/)
  })

  it('detects leading black frames and all-black staged video', async () => {
    const runner = (stderr: string): { run: ProcessRunner['run'] } => ({
      run: async () => ({ code: 0, signal: null, stderr, timedOut: false }),
    })
    const partial = await inspectStage(
      runner(
        'Duration: 00:00:02.00, start: 0.000000\n[blackdetect] black_start:0 black_end:0.16 black_duration:0.16\n',
      ),
      'ffmpeg.exe',
      'stage.mkv',
      25,
    )
    expect(partial).toEqual({ durationMs: 2000, trimStartMs: 160, allBlack: false })
    const all = await inspectStage(
      runner(
        'Duration: 00:00:02.00, start: 0.000000\n[blackdetect] black_start:0 black_end:2.00 black_duration:2.00\n',
      ),
      'ffmpeg.exe',
      'stage.mkv',
    )
    expect(all).toEqual({ durationMs: 2000, trimStartMs: 0, allBlack: true })
    expect(buildMp4Args('stage.mkv', 'out.mp4', 640, 360, 18, 24, 160)).toEqual(
      expect.arrayContaining(['-ss', '0.160']),
    )
  })
})

describe('RecordingManager lifecycle', () => {
  it('starts, stops and publishes a workspace-local MP4 and metadata while removing the master', async () => {
    const harness = await makeHarness()
    const legacy = join(harness.workspace, '.dsh', 'design', 'recordings', 'legacy')
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, 'recording.gif'), Buffer.from('GIF89a-old'))
    await writeFile(join(legacy, 'recording.json'), '{"schemaVersion":1}')
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'req-1' },
      { agent: harness.agent },
    )
    expect(started.state).toBe('recording')
    expect(started.recordingId).toBeTruthy()
    expect(harness.spawnCalls[0]).not.toContain('-t')
    expect(started.limits).toEqual({ maxOutputBytes: 20_000_000 })
    const repeated = await harness.manager.execute(
      { operation: 'start', requestId: 'req-1' },
      { agent: harness.agent },
    )
    expect(repeated.recordingId).toBe(started.recordingId)
    await expect(
      harness.manager.execute(
        { operation: 'start', requestId: 'req-1', target: 'other-preview' },
        { agent: harness.agent },
      ),
    ).rejects.toThrow(/different arguments/)
    await expect(
      harness.manager.execute({ operation: 'start', requestId: 'req-2' }, { agent: harness.agent }),
    ).rejects.toThrow(/already has an active recording/)
    const [stopped, concurrentStop] = await Promise.all([
      harness.manager.execute(
        { operation: 'stop', recordingId: started.recordingId },
        { agent: harness.agent },
      ),
      harness.manager.execute(
        { operation: 'stop', recordingId: started.recordingId },
        { agent: harness.agent },
      ),
    ])
    expect(concurrentStop).toEqual(stopped)
    expect(stopped.state).toBe('saved')
    expect(stopped.output?.video).toContain(join('.dsh', 'design', 'recordings'))
    const metadata = JSON.parse(await readFile(stopped.output!.metadata!, 'utf8'))
    expect(metadata.captureMethod).toBe('wgc-dsh-window')
    expect(metadata.fps).toBe(24)
    expect(metadata.width).toBe(1400)
    expect(metadata.height).toBe(900)
    expect(metadata.sourceWidth).toBe(1400)
    expect(metadata.sourceHeight).toBe(900)
    expect(metadata.bytes).toBe(stopped.output?.bytes)
    const serialized = JSON.stringify(metadata)
    expect(serialized).not.toContain('Demo · Window')
    expect(serialized).not.toContain('session-1')
    expect(serialized).not.toContain(harness.workspace)
    expect(serialized).not.toContain('4242')
    expect((await readFile(stopped.output!.video!)).subarray(4, 8).toString()).toBe('ftyp')
    expect(await readFile(stopped.output!.metadata!, 'utf8')).toContain('"schemaVersion": 2')
    expect(await readFile(stopped.output!.metadata!, 'utf8')).toContain(
      '"artifact": "recording.mp4"',
    )
    expect(await readFile(stopped.output!.metadata!, 'utf8')).toContain('"mimeType": "video/mp4"')
    expect(await readFile(stopped.output!.metadata!, 'utf8')).toContain('"codec": "h264"')
    await expect(access(join(stopped.output!.video!, '..', 'capture.mkv'))).rejects.toThrow()
    expect(harness.spawnCalls[0]!.join(' ')).toContain('crop=1400:900:0:0')
    expect(harness.getEncoderRequest()).toMatchObject({
      sourceWidth: 1400,
      sourceHeight: 900,
      outputWidth: 1400,
      outputHeight: 900,
    })
    const again = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(again).toEqual(stopped)
    const afterSave = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(afterSave.state).toBe('saved')
    expect((await readFile(stopped.output!.video!)).subarray(4, 8).toString()).toBe('ftyp')
    expect(await readFile(join(legacy, 'recording.gif'), 'utf8')).toBe('GIF89a-old')
    expect(await readFile(join(legacy, 'recording.json'), 'utf8')).toBe('{"schemaVersion":1}')
  })

  it('fails finalization when the owned lossless master cannot be removed and publishes nothing', async () => {
    const lockedMasterEncoder: Encoder = {
      async encode(request) {
        const mp4 = makeMp4({
          width: request.outputWidth,
          height: request.outputHeight,
          durationMs: request.expectedDurationMs,
        })
        await writeFile(request.outputPath, mp4)
        await unlink(request.stagePath)
        await mkdir(request.stagePath)
        return {
          bytes: mp4.length,
          width: request.outputWidth,
          height: request.outputHeight,
          durationMs: request.expectedDurationMs,
          frames: 2,
          attempts: [],
        }
      },
    }
    const harness = await makeHarness({ encoder: lockedMasterEncoder })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'locked-master' },
      { agent: harness.agent },
    )
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('failed')
    expect(stopped.error).toMatchObject({ code: 'master_cleanup_failed' })
    expect(stopped.error?.message).toContain('capture.mkv')
    expect(stopped.error?.message).toContain(harness.workspace)
    expect(stopped.output).toBeUndefined()
    await expect(
      access(join(harness.workspace, '.dsh', 'design', 'recordings', started.recordingId!)),
    ).rejects.toThrow()
  })

  it('applies live settings changes to subsequent recordings', async () => {
    let current = resolveConfig({
      maxOutputBytes: 20_000_000,
      frameRate: 24,
    })
    const harness = await makeHarness({ config: () => current })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'live-settings-1' },
      { agent: harness.agent },
    )
    expect(started.state).toBe('recording')
    const first = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(first.state).toBe('saved')
    expect(harness.getEncoderRequest()).toMatchObject({
      sourceWidth: 1400,
      sourceHeight: 900,
      outputWidth: 1400,
      outputHeight: 900,
      maxOutputBytes: 20_000_000,
      frameRate: 24,
    })
    expect(harness.spawnCalls[0]).not.toContain('-t')
    current = resolveConfig({
      outputSizeMode: 'fixed',
      outputWidth: 1024,
      outputHeight: 768,
      maxOutputBytes: 5_000_000,
      frameRate: 20,
      maxDurationSeconds: 45,
    })
    const status = await harness.manager.execute({ operation: 'status' }, { agent: harness.agent })
    expect(status.limits?.maxOutputBytes).toBe(5_000_000)
    expect(status.limits?.maxDurationSeconds).toBe(45)
    const second = await harness.manager.execute(
      { operation: 'start', requestId: 'live-settings-2' },
      { agent: harness.agent },
    )
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: second.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('saved')
    expect(harness.spawnCalls[1]).toEqual(expect.arrayContaining(['-t', '45']))
    expect(harness.getEncoderRequest()).toMatchObject({
      outputWidth: 1024,
      outputHeight: 768,
      maxOutputBytes: 5_000_000,
      frameRate: 20,
    })
    const metadata = JSON.parse(await readFile(stopped.output!.metadata!, 'utf8'))
    expect(metadata.fps).toBe(20)
    expect(metadata.width).toBe(1024)
    expect(metadata.height).toBe(768)
    expect(metadata.sourceWidth).toBe(1400)
    expect(metadata.sourceHeight).toBe(900)
  })

  it('captures full native window pixels and rounds odd native edges down to even', async () => {
    const window: NativeWindow = {
      hwnd: '4242',
      title: 'DeepSeek Harness',
      className: 'Chrome_WidgetWin_1',
      processId: 1,
      executablePath: process.execPath,
      clientX: 0,
      clientY: 0,
      clientWidth: 1399,
      clientHeight: 901,
      visible: true,
      minimized: false,
    }
    const harness = await makeHarness({ windows: [window] })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'native-odd' },
      { agent: harness.agent },
    )
    expect(started.state).toBe('recording')
    expect(harness.spawnCalls[0]!.join(' ')).toContain('crop=1399:901:0:0')
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('saved')
    expect(harness.getEncoderRequest()).toMatchObject({
      sourceWidth: 1399,
      sourceHeight: 901,
      outputWidth: 1398,
      outputHeight: 900,
    })
    expect(stopped.output).toMatchObject({ width: 1398, height: 900 })
  })

  it('keeps recording without a default duration cutoff', async () => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'no-duration-cutoff' },
      { agent: harness.agent },
    )
    expect(harness.spawnCalls[0]).not.toContain('-t')
    expect(started.limits).toEqual({ maxOutputBytes: 20_000_000 })
    harness.advance(2 * 60 * 60 * 1000)
    await new Promise((resolve) => setTimeout(resolve, 350))
    const status = await harness.manager.execute(
      { operation: 'status', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(status.state).toBe('recording')
    expect(status.error).toBeUndefined()
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('saved')
  })

  it('honors explicit per-call duration when no configured ceiling exists', async () => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'explicit-duration', maxDurationSeconds: 61 },
      { agent: harness.agent },
    )
    expect(started.state).toBe('recording')
    expect(started.limits).toEqual({ maxDurationSeconds: 61, maxOutputBytes: 20_000_000 })
    expect(harness.spawnCalls[0]).toEqual(expect.arrayContaining(['-t', '61']))
    const cancelled = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(cancelled.state).toBe('cancelled')
  })

  it('enforces a configured duration limit and allows only lower per-call limits', async () => {
    const harness = await makeHarness({ config: resolveConfig({ maxDurationSeconds: 45 }) })
    const status = await harness.manager.execute({ operation: 'status' }, { agent: harness.agent })
    expect(status.limits).toEqual({ maxDurationSeconds: 45, maxOutputBytes: 20_000_000 })
    const configured = await harness.manager.execute(
      { operation: 'start', requestId: 'configured-duration' },
      { agent: harness.agent },
    )
    expect(harness.spawnCalls[0]).toEqual(expect.arrayContaining(['-t', '45']))
    await harness.manager.execute(
      { operation: 'cancel', recordingId: configured.recordingId },
      { agent: harness.agent },
    )
    await expect(
      harness.manager.execute(
        { operation: 'start', requestId: 'too-long', maxDurationSeconds: 60 },
        { agent: harness.agent },
      ),
    ).rejects.toThrow(/cannot exceed the configured 45 seconds/)
    expect(harness.spawnCalls).toHaveLength(1)
    const lowered = await harness.manager.execute(
      { operation: 'start', requestId: 'lower-duration', maxDurationSeconds: 5 },
      { agent: harness.agent },
    )
    expect(harness.spawnCalls[1]).toEqual(expect.arrayContaining(['-t', '5']))
    harness.advance(5_001)
    await new Promise((resolve) => setTimeout(resolve, 350))
    const failed = await harness.manager.execute(
      { operation: 'status', recordingId: lowered.recordingId },
      { agent: harness.agent },
    )
    expect(failed.state).toBe('failed')
    expect(failed.error?.code).toBe('duration_limit')
  })

  it('rejects a foreign owner and cancels unfinished work', async () => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'req-1' },
      { agent: harness.agent },
    )
    const foreign = {
      id: 'session-2',
      session: { id: 'session-2', header: { cwd: harness.workspace } },
    } as never
    const denied = await harness.manager.execute(
      { operation: 'status', recordingId: started.recordingId },
      { agent: foreign },
    )
    expect(denied.error?.code).toBe('access_denied')
    await expect(
      harness.manager.execute(
        { operation: 'stop', recordingId: started.recordingId },
        { agent: foreign },
      ),
    ).rejects.toThrow(/unknown or owned/)
    const cancelled = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(cancelled.state).toBe('cancelled')
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('fails start when capture exits before producing the first frame', async () => {
    const exited: SpawnedProcess = {
      pid: 1,
      stdin: null,
      stdout: null,
      stderr: null,
      exited: Promise.resolve({
        code: 1,
        signal: null,
        stderr: 'gfxcapture failed',
        timedOut: false,
      }),
      kill() {},
    }
    const harness = await makeHarness({ spawn: () => exited })
    await expect(
      harness.manager.execute(
        { operation: 'start', requestId: 'early-exit' },
        { agent: harness.agent },
      ),
    ).rejects.toThrow(/gfxcapture failed/)
  })

  it('becomes active only after FFmpeg reports its first encoded frame', async () => {
    const stdout = new PassThrough()
    let resolveExit: (value: {
      code: number | null
      signal: NodeJS.Signals | null
      stderr: string
      timedOut: boolean
    }) => void = () => undefined
    const exited = new Promise<{
      code: number | null
      signal: NodeJS.Signals | null
      stderr: string
      timedOut: boolean
    }>((resolve) => {
      resolveExit = resolve
    })
    const processHandle: SpawnedProcess = {
      pid: 2,
      stdin: null,
      stdout,
      stderr: null,
      exited,
      kill() {
        resolveExit({ code: 0, signal: null, stderr: '', timedOut: false })
      },
    }
    const harness = await makeHarness({ spawn: () => processHandle })
    let settled = false
    const starting = harness.manager
      .execute({ operation: 'start', requestId: 'progress' }, { agent: harness.agent })
      .then((view) => {
        settled = true
        return view
      })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(settled).toBe(false)
    stdout.write('frame=0\n')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    stdout.write('frame=1\n')
    const started = await starting
    expect(started.state).toBe('recording')
    const cancelled = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(cancelled.state).toBe('cancelled')
  })

  it('trims synthetic leading black frames from the staged recording', async () => {
    const run: ProcessRunner['run'] = async (_file, args) => {
      if (args.includes('filter=gfxcapture')) {
        return {
          code: 0,
          signal: null,
          stderr: '',
          stdout: 'Filter gfxcapture\n  Capture graphics/screen content',
          timedOut: false,
        }
      }
      if (args.includes('encoder=libx264')) {
        return { code: 0, signal: null, stderr: '', stdout: 'libx264 H.264 / AVC', timedOut: false }
      }
      if (args.includes('muxer=mp4')) {
        return { code: 0, signal: null, stderr: '', stdout: 'Muxer mp4 MP4', timedOut: false }
      }
      if (args.includes('blackdetect=d=0.04:pix_th=0.10')) {
        return {
          code: 0,
          signal: null,
          stderr:
            'Duration: 00:00:02.00, start: 0.000000\n[blackdetect] black_start:0 black_end:0.16 black_duration:0.16\n',
          stdout: '',
          timedOut: false,
        }
      }
      return { code: 0, signal: null, stderr: '', stdout: '', timedOut: false }
    }
    const harness = await makeHarness({ run })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'trim-black' },
      { agent: harness.agent },
    )
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('saved')
    expect(harness.getEncoderRequest()?.trimStartMs).toBeCloseTo(166.6667, 3)
    expect(harness.getEncoderRequest()?.expectedDurationMs).toBeCloseTo(1833.3333, 3)
  })

  it('rejects an all-black capture before invoking the encoder', async () => {
    const run: ProcessRunner['run'] = async (_file, args) => {
      if (args.includes('filter=gfxcapture')) {
        return {
          code: 0,
          signal: null,
          stderr: '',
          stdout: 'Filter gfxcapture\n  Capture graphics/screen content',
          timedOut: false,
        }
      }
      if (args.includes('encoder=libx264')) {
        return { code: 0, signal: null, stderr: '', stdout: 'libx264 H.264 / AVC', timedOut: false }
      }
      if (args.includes('muxer=mp4')) {
        return { code: 0, signal: null, stderr: '', stdout: 'Muxer mp4 MP4', timedOut: false }
      }
      if (args.includes('blackdetect=d=0.04:pix_th=0.10')) {
        return {
          code: 0,
          signal: null,
          stderr:
            'Duration: 00:00:02.00, start: 0.000000\n[blackdetect] black_start:0 black_end:2.00 black_duration:2.00\n',
          stdout: '',
          timedOut: false,
        }
      }
      return { code: 0, signal: null, stderr: '', stdout: '', timedOut: false }
    }
    const harness = await makeHarness({ run })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'all-black' },
      { agent: harness.agent },
    )
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('failed')
    expect(stopped.error?.code).toBe('capture_invalid')
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('fails an active recording when preview health is lost during capture', async () => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'rolling-loss' },
      { agent: harness.agent },
    )
    harness.report.previews[0]!.visible = false
    await new Promise((resolve) => setTimeout(resolve, 350))
    const status = await harness.manager.execute(
      { operation: 'status', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(status.state).toBe('failed')
    expect(status.error?.code).toBe('preview_changed')
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('fails an active recording when the renderer switches away from the owning session', async () => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'session-switch' },
      { agent: harness.agent },
    )
    harness.report.sessionId = 'session-other'
    await new Promise((resolve) => setTimeout(resolve, 350))
    const status = await harness.manager.execute(
      { operation: 'status', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(status.state).toBe('failed')
    expect(status.error?.code).toBe('preview_unavailable')
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('waits for a cancelled encoder to stop before discarding and publishing', async () => {
    let encoderStarted = false
    let encoderSettled = false
    const deferred: Encoder = {
      async encode(request) {
        encoderStarted = true
        await new Promise<void>((resolve) => {
          if (request.signal?.aborted) return resolve()
          request.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        await new Promise((resolve) => setTimeout(resolve, 20))
        encoderSettled = true
        throw new Error('MP4 finalization was cancelled.')
      },
    }
    const harness = await makeHarness({ encoder: deferred })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'deferred' },
      { agent: harness.agent },
    )
    const stopping = harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    for (let attempt = 0; attempt < 100 && !encoderStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(encoderStarted).toBe(true)
    const cancelled = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(cancelled.state).toBe('cancelled')
    expect(encoderSettled).toBe(true)
    const stopped = await stopping
    expect(stopped.state).toBe('cancelled')
    expect(stopped.error).toBeUndefined()
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('discards a publication that completes after cancel and never becomes saved', async () => {
    let publishStarted = false
    let releasePublish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      releasePublish = resolve
    })
    const publish: NonNullable<RecordingDeps['publish']> = async (paths, signal) => {
      publishStarted = true
      await gate
      await rename(paths.stagingDir, paths.finalDir)
      expect(signal?.aborted).toBe(true)
      return join(paths.finalDir, 'recording.mp4')
    }
    const harness = await makeHarness({ publish })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'late-publish' },
      { agent: harness.agent },
    )
    const stopping = harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    for (let attempt = 0; attempt < 100 && !publishStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(publishStarted).toBe(true)
    const cancelling = harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    releasePublish?.()
    const cancelled = await cancelling
    expect(cancelled.state).toBe('cancelled')
    expect((await stopping).state).toBe('cancelled')
    const finalDir = join(harness.workspace, '.dsh', 'design', 'recordings', started.recordingId!)
    await expect(access(finalDir)).rejects.toThrow()
    await expect(access(join(finalDir, 'recording.mp4'))).rejects.toThrow()
  })

  it.skipIf(process.platform !== 'win32')(
    'reports a failed rollback after late publication instead of saving',
    async () => {
      let publishStarted = false
      let releasePublish: (() => void) | undefined
      const gate = new Promise<void>((resolve) => {
        releasePublish = resolve
      })
      let locker: ReturnType<typeof spawn> | undefined
      let lockerExited: Promise<void> = Promise.resolve()
      let locked = ''
      let ready = ''
      let script = ''
      const publish: NonNullable<RecordingDeps['publish']> = async (paths) => {
        publishStarted = true
        await gate
        await rename(paths.stagingDir, paths.finalDir)
        await writeFile(locked, 'locked')
        locker = spawn('powershell.exe', ['-NoProfile', '-Command', script], {
          windowsHide: true,
          stdio: 'ignore',
        })
        lockerExited = new Promise<void>((resolve) => locker?.once('exit', () => resolve()))
        for (let attempt = 0; attempt < 200; attempt += 1) {
          try {
            await readFile(ready)
            break
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
        }
        return join(paths.finalDir, 'recording.mp4')
      }
      const harness = await makeHarness({ publish })
      const started = await harness.manager.execute(
        { operation: 'start', requestId: 'failed-rollback' },
        { agent: harness.agent },
      )
      const recordingsRoot = join(harness.workspace, '.dsh', 'design', 'recordings')
      const finalDir = join(recordingsRoot, started.recordingId!)
      locked = join(finalDir, 'locked.txt')
      ready = join(harness.workspace, 'lock-ready')
      script = `$f=[System.IO.File]::Open('${locked.replaceAll("'", "''")}',[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::None); [System.IO.File]::WriteAllText('${ready.replaceAll("'", "''")}','1'); Start-Sleep -Seconds 30; $f.Close()`
      try {
        const stopping = harness.manager.execute(
          { operation: 'stop', recordingId: started.recordingId },
          { agent: harness.agent },
        )
        for (let attempt = 0; attempt < 100 && !publishStarted; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
        expect(publishStarted).toBe(true)
        const cancelling = harness.manager.execute(
          { operation: 'cancel', recordingId: started.recordingId },
          { agent: harness.agent },
        )
        releasePublish?.()
        const cancelled = await cancelling
        const stopped = await stopping
        expect(cancelled.state).toBe('cancelled')
        expect(stopped.state).toBe('cancelled')
        expect(cancelled.error).toMatchObject({
          code: 'publication_cleanup_failed',
          message: expect.stringContaining(finalDir),
        })
        expect(cancelled.cleanup?.some((entry) => entry.includes(finalDir))).toBe(true)
        await expect(access(finalDir)).resolves.toBeUndefined()
      } finally {
        locker?.kill()
        await lockerExited
        await rm(finalDir, { recursive: true, force: true })
      }
    },
  )

  it('reports cleanup failure when a cancelled publication cannot be removed', async () => {
    let publishStarted = false
    let releasePublish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      releasePublish = resolve
    })
    let finalDir = ''
    const publish: NonNullable<RecordingDeps['publish']> = async (paths) => {
      finalDir = paths.finalDir
      publishStarted = true
      await gate
      await rename(paths.stagingDir, paths.finalDir)
      throw new RecorderError(
        'publication_cleanup_failed',
        `Cancelled publication could not be removed: ${paths.finalDir}: locked`,
      )
    }
    const harness = await makeHarness({ publish })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'cleanup-failure' },
      { agent: harness.agent },
    )
    const stopping = harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    for (let attempt = 0; attempt < 100 && !publishStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const cancelling = harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    releasePublish?.()
    const cancelled = await cancelling
    const stopped = await stopping
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.error).toMatchObject({
      code: 'publication_cleanup_failed',
      message: expect.stringContaining(finalDir),
    })
    expect(cancelled.cleanup).toContain(finalDir)
    expect(stopped.error?.code).toBe('publication_cleanup_failed')
    await rm(finalDir, { recursive: true, force: true })
  })

  it('recovers after plugin replacement while stale finalization cannot publish', async () => {
    let oldStarted = false
    const oldEncoder: Encoder = {
      async encode(request) {
        oldStarted = true
        await new Promise<void>((resolve) => {
          if (request.signal?.aborted) return resolve()
          request.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        throw new Error('MP4 finalization was cancelled.')
      },
    }
    const freshEncoder: Encoder = {
      async encode(request) {
        const gif = makeMp4({
          width: request.sourceWidth,
          height: request.sourceHeight,
          durationMs: request.expectedDurationMs,
        })
        await writeFile(request.outputPath, gif)
        return {
          bytes: gif.length,
          width: request.sourceWidth,
          height: request.sourceHeight,
          durationMs: request.expectedDurationMs,
          frames: 2,
          attempts: [],
        }
      },
    }
    const harness = await makeHarness({ encoder: oldEncoder })
    const old = await harness.manager.execute(
      { operation: 'start', requestId: 'old-instance' },
      { agent: harness.agent },
    )
    const oldStop = harness.manager.execute(
      { operation: 'stop', recordingId: old.recordingId },
      { agent: harness.agent },
    )
    for (let attempt = 0; attempt < 100 && !oldStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(oldStarted).toBe(true)
    await harness.manager.dispose()
    const replacement = harness.makeManager({ encoder: freshEncoder })
    const fresh = await replacement.execute(
      { operation: 'start', requestId: 'new-instance' },
      { agent: harness.agent },
    )
    expect((await oldStop).state).toBe('cancelled')
    await expect(
      readFile(
        join(harness.workspace, '.dsh', 'design', 'recordings', old.recordingId!, 'recording.mp4'),
      ),
    ).rejects.toThrow()
    const saved = await replacement.execute(
      { operation: 'stop', recordingId: fresh.recordingId },
      { agent: harness.agent },
    )
    expect(saved.state).toBe('saved')
  })

  it('cancels an unfinished recording when the plugin is disposed', async () => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'dispose' },
      { agent: harness.agent },
    )
    await harness.manager.dispose()
    const status = await harness.manager.execute(
      { operation: 'status', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(status.state).toBe('cancelled')
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('cancels finalization while stage inspection is running', async () => {
    let inspectionStarted = false
    let inspectionSettled = false
    let inspectionSignal: AbortSignal | undefined
    const run: ProcessRunner['run'] = async (_file, args, options) => {
      if (args.includes('filter=gfxcapture')) {
        return {
          code: 0,
          signal: null,
          stderr: '',
          stdout: 'Filter gfxcapture\n  Capture graphics/screen content',
          timedOut: false,
        }
      }
      if (args.includes('encoder=libx264')) {
        return {
          code: 0,
          signal: null,
          stderr: '',
          stdout: 'libx264 H.264 / AVC',
          timedOut: false,
        }
      }
      if (args.includes('muxer=mp4')) {
        return { code: 0, signal: null, stderr: '', stdout: 'Muxer mp4 MP4', timedOut: false }
      }
      if (args.some((arg) => arg.startsWith('blackdetect='))) {
        inspectionStarted = true
        inspectionSignal = options?.signal
        await new Promise<void>((resolve) => {
          if (options?.signal?.aborted) resolve()
          else options?.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        inspectionSettled = true
        return { code: null, signal: null, stderr: '', timedOut: false }
      }
      return { code: 0, signal: null, stderr: '', stdout: '', timedOut: false }
    }
    const harness = await makeHarness({ run })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'inspect-cancel' },
      { agent: harness.agent },
    )
    const stopping = harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    for (let attempt = 0; attempt < 100 && !inspectionStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(inspectionStarted).toBe(true)
    expect(inspectionSignal).toBeDefined()
    const cancelled = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(cancelled.state).toBe('cancelled')
    expect(inspectionSettled).toBe(true)
    expect(inspectionSignal?.aborted).toBe(true)
    expect((await stopping).state).toBe('cancelled')
    await expect(
      access(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('cancels every finalizing record before awaiting any of them on dispose', async () => {
    let calls = 0
    let firstStarted = false
    let secondStarted = false
    let firstSettled = false
    let releaseSecond: (() => void) | undefined
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve
    })
    const encoder: Encoder = {
      async encode(request) {
        const index = calls
        calls += 1
        if (index === 0) {
          firstStarted = true
          await new Promise<void>((resolve) => {
            if (request.signal?.aborted) return resolve()
            request.signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          await new Promise((resolve) => setTimeout(resolve, 30))
          firstSettled = true
          throw new Error('cancelled')
        }
        secondStarted = true
        await secondGate
        const mp4 = makeMp4({
          width: request.outputWidth,
          height: request.outputHeight,
          durationMs: request.expectedDurationMs,
        })
        await writeFile(request.outputPath, mp4)
        return {
          bytes: mp4.length,
          width: request.outputWidth,
          height: request.outputHeight,
          durationMs: request.expectedDurationMs,
          frames: 2,
          attempts: [],
        }
      },
    }
    const harness = await makeHarness({ maxConcurrentRecordings: 2, encoder })
    const secondReport: ClientReport = {
      ...harness.report,
      sessionId: 'session-2',
      rendererId: 'renderer-2',
      previews: harness.report.previews.map((preview) => ({
        ...preview,
        selector: 'preview-2',
        label: 'Second · Window',
      })),
    }
    const reports = harness.reports
    reports.latest = (sessionId, _maxAgeMs, currentNow) => {
      if (sessionId === 'session-1') return [{ report: harness.report, receivedAt: currentNow }]
      if (sessionId === 'session-2') return [{ report: secondReport, receivedAt: currentNow }]
      return []
    }
    const secondAgent = {
      id: 'session-2',
      session: { id: 'session-2', header: { cwd: harness.workspace } },
    } as never
    const first = await harness.manager.execute(
      { operation: 'start', requestId: 'dispose-one' },
      { agent: harness.agent },
    )
    const second = await harness.manager.execute(
      { operation: 'start', requestId: 'dispose-two' },
      { agent: secondAgent },
    )
    const firstStop = harness.manager.execute(
      { operation: 'stop', recordingId: first.recordingId },
      { agent: harness.agent },
    )
    for (let attempt = 0; attempt < 100 && !firstStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const secondStop = harness.manager.execute(
      { operation: 'stop', recordingId: second.recordingId },
      { agent: secondAgent },
    )
    for (let attempt = 0; attempt < 100 && !secondStarted; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(firstStarted && secondStarted).toBe(true)
    const disposing = harness.manager.dispose()
    releaseSecond?.()
    await disposing
    expect(firstSettled).toBe(true)
    expect((await firstStop).state).toBe('cancelled')
    expect((await secondStop).state).toBe('cancelled')
    for (const recording of [first, second]) {
      await expect(
        access(
          join(
            harness.workspace,
            '.dsh',
            'design',
            'recordings',
            recording.recordingId!,
            'recording.mp4',
          ),
        ),
      ).rejects.toThrow()
    }
  })

  it('refuses a redirected workspace before abandoned-staging recovery can delete outside data', async () => {
    const harness = await makeHarness()
    const outside = await mkdtemp(join(tmpdir(), 'recorder-recovery-outside-'))
    const deadId = 'abababab-abab-4bab-8bab-abababababab'
    const staging = join(outside, 'design', 'recordings', `.${deadId}.staging`)
    await mkdir(staging, { recursive: true })
    const marker = join(staging, '.owner.json')
    await writeFile(
      marker,
      JSON.stringify({
        schemaVersion: 1,
        recordingId: deadId,
        pid: 999999,
        hostname: hostname(),
      }),
    )
    await symlink(
      outside,
      join(harness.workspace, '.dsh'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(
      harness.manager.execute(
        { operation: 'start', requestId: 'redirected' },
        {
          agent: harness.agent,
        },
      ),
    ).rejects.toMatchObject({ code: 'unsafe_output' })
    expect(await readFile(marker, 'utf8')).toContain(deadId)
    await expect(access(staging)).resolves.toBeUndefined()
  })

  it('evicts terminal results after the retention window while preserving active records', async () => {
    const harness = await makeHarness()
    const first = await harness.manager.execute(
      { operation: 'start', requestId: 'old' },
      { agent: harness.agent },
    )
    const saved = await harness.manager.execute(
      { operation: 'stop', recordingId: first.recordingId },
      { agent: harness.agent },
    )
    expect(saved.state).toBe('saved')
    harness.advance(16 * 60_000)
    const second = await harness.manager.execute(
      { operation: 'start', requestId: 'new' },
      { agent: harness.agent },
    )
    const oldStatus = await harness.manager.execute(
      { operation: 'status', recordingId: first.recordingId },
      { agent: harness.agent },
    )
    expect(oldStatus.error?.code).toBe('access_denied')
    expect(second.state).toBe('recording')
    await harness.manager.execute(
      { operation: 'cancel', recordingId: second.recordingId },
      { agent: harness.agent },
    )
  })

  it('rejects capacity overflow without disturbing the active recording', async () => {
    const harness = await makeHarness({ maxConcurrentRecordings: 1 })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'first' },
      { agent: harness.agent },
    )
    const secondAgent = {
      id: 'session-2',
      session: { id: 'session-2', header: { cwd: harness.workspace } },
    } as never
    await expect(
      harness.manager.execute({ operation: 'start', requestId: 'second' }, { agent: secondAgent }),
    ).rejects.toThrow(/Host recording limit/)
    const status = await harness.manager.execute(
      { operation: 'status', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(status.state).toBe('recording')
    const saved = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(saved.state).toBe('saved')
  })

  it.each([
    [
      'visibility',
      (value: ClientReport) => {
        value.previews[0]!.visible = false
      },
    ],
    [
      'geometry',
      (value: ClientReport) => {
        const preview = value.previews[0]!
        value.previews[0] = { ...preview, rect: { ...preview.rect, x: preview.rect.x + 10 } }
      },
    ],
    [
      'window geometry',
      (value: ClientReport) => {
        value.window.outerWidth += 20
      },
    ],
    [
      'display scale',
      (value: ClientReport) => {
        value.window.dpr += 0.25
      },
    ],
  ])('fails finalization when preview %s is lost before save', async (_name, mutate) => {
    const harness = await makeHarness()
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'health' },
      { agent: harness.agent },
    )
    mutate(harness.report)
    const stopped = await harness.manager.execute(
      { operation: 'stop', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(stopped.state).toBe('failed')
    expect(stopped.error?.code).toBe('preview_changed')
    await expect(
      readFile(
        join(
          harness.workspace,
          '.dsh',
          'design',
          'recordings',
          started.recordingId!,
          'recording.mp4',
        ),
      ),
    ).rejects.toThrow()
  })

  it('converts the preview crop to physical pixels using devicePixelRatio', async () => {
    const scaled = report(10_000) as never as ClientReport
    scaled.window.dpr = 2
    scaled.window.screenX = 0
    scaled.previews[0]!.rect = { x: 100, y: 100, width: 600, height: 300 }
    const window: NativeWindow = {
      hwnd: '4242',
      title: 'DeepSeek Harness',
      className: 'Chrome_WidgetWin_1',
      processId: 1,
      executablePath: process.execPath,
      clientX: 0,
      clientY: 0,
      clientWidth: 2400,
      clientHeight: 1600,
      visible: true,
      minimized: false,
    }
    const harness = await makeHarness({ report: scaled, windows: [window] })
    const started = await harness.manager.execute(
      { operation: 'start', requestId: 'scaled' },
      { agent: harness.agent },
    )
    expect(started.state).toBe('recording')
    expect(harness.spawnCalls[0]!.join(' ')).toContain('crop=2400:1600:0:0')
    const cancelled = await harness.manager.execute(
      { operation: 'cancel', recordingId: started.recordingId },
      { agent: harness.agent },
    )
    expect(cancelled.state).toBe('cancelled')
  })

  it('refuses to guess when two native windows match the renderer', async () => {
    const window: NativeWindow = {
      hwnd: '4242',
      title: 'DeepSeek Harness',
      className: 'Chrome_WidgetWin_1',
      processId: 1,
      executablePath: process.execPath,
      clientX: 0,
      clientY: 0,
      clientWidth: 1400,
      clientHeight: 900,
      visible: true,
      minimized: false,
    }
    const harness = await makeHarness({
      windows: [window, { ...window, hwnd: '4243', title: 'DeepSeek Harness 2' }],
    })
    await expect(
      harness.manager.execute(
        { operation: 'start', requestId: 'ambiguous' },
        { agent: harness.agent },
      ),
    ).rejects.toThrow(/ambiguous/)
  })

  it('rejects a window that does not belong to the DSH executable', async () => {
    const harness = await makeHarness({
      windows: [
        {
          hwnd: '4242',
          title: 'DeepSeek Harness',
          className: 'Chrome_WidgetWin_1',
          processId: 1,
          executablePath: 'notepad.exe',
          clientX: 0,
          clientY: 0,
          clientWidth: 1400,
          clientHeight: 900,
          visible: true,
          minimized: false,
        },
      ],
    })
    await expect(
      harness.manager.execute(
        { operation: 'start', requestId: 'wrong-exe' },
        { agent: harness.agent },
      ),
    ).rejects.toThrow(/window_mapping_unavailable|No capturable/)
  })

  it('refuses a minimized DSH window and reports unsupported platforms without spawning', async () => {
    const minimized = await makeHarness({
      windows: [
        {
          hwnd: '4242',
          title: 'DeepSeek Harness',
          className: 'Chrome_WidgetWin_1',
          processId: 1,
          executablePath: process.execPath,
          clientX: 0,
          clientY: 0,
          clientWidth: 1400,
          clientHeight: 900,
          visible: true,
          minimized: true,
        },
      ],
    })
    await expect(
      minimized.manager.execute(
        { operation: 'start', requestId: 'minimized' },
        { agent: minimized.agent },
      ),
    ).rejects.toThrow(/window_mapping_unavailable|No capturable/)
    expect(minimized.spawnCalls).toHaveLength(0)

    for (const platform of ['darwin', 'linux'] as const) {
      const unsupported = await makeHarness({
        runtime: {
          platform,
          async resolve() {
            throw new Error('Computer Use recording is available only on Windows Desktop.')
          },
        },
      })
      await expect(
        unsupported.manager.execute(
          { operation: 'start', requestId: `unsupported-${platform}` },
          { agent: unsupported.agent },
        ),
      ).rejects.toThrow(/only on Windows Desktop/)
      expect(unsupported.spawnCalls).toHaveLength(0)
      const status = await unsupported.manager.execute(
        { operation: 'status' },
        { agent: unsupported.agent },
      )
      expect(status.availability?.available).toBe(false)
      expect(status.availability?.platform).toBe(platform)
    }
  })

  it('maps two DSH windows by screen position and isolates concurrent session recordings', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'recorder-multi-'))
    const base = report(10_000) as never as ClientReport
    const first = structuredClone(base)
    first.sessionId = 'session-1'
    first.rendererId = 'renderer-1'
    first.window.screenX = 0
    const second = structuredClone(base)
    second.sessionId = 'session-2'
    second.rendererId = 'renderer-2'
    second.window.screenX = 1400
    second.previews[0]!.selector = 'preview-2'
    second.previews[0]!.label = 'Second · Window'
    const reports = {
      latest(sessionId: string, _maxAgeMs: number, now: number) {
        const found = [first, second].filter((item) => item.sessionId === sessionId)
        return found.map((item) => ({ report: item, receivedAt: now }))
      },
    }
    let now = 10_000
    const spawnCalls: string[][] = []
    const runner: ProcessRunner = {
      spawn(_file, args) {
        spawnCalls.push(args)
        return new FakeProcess(args[args.length - 1]!)
      },
      async run(_file, args) {
        if (args.includes('filter=gfxcapture')) {
          return {
            code: 0,
            signal: null,
            stderr: '',
            stdout: 'Filter gfxcapture\n  Capture graphics/screen content',
            timedOut: false,
          }
        }
        if (args.includes('encoder=libx264')) {
          return {
            code: 0,
            signal: null,
            stderr: '',
            stdout: 'libx264 H.264 / AVC',
            timedOut: false,
          }
        }
        if (args.includes('muxer=mp4')) {
          return { code: 0, signal: null, stderr: '', stdout: 'Muxer mp4 MP4', timedOut: false }
        }
        return { code: 0, signal: null, stderr: '', stdout: '', timedOut: false }
      },
    }
    const windows: NativeWindow[] = [
      {
        hwnd: '1111',
        title: 'DSH One',
        className: 'Chrome_WidgetWin_1',
        processId: 1,
        executablePath: process.execPath,
        clientX: 0,
        clientY: 0,
        clientWidth: 1200,
        clientHeight: 800,
        visible: true,
        minimized: false,
      },
      {
        hwnd: '2222',
        title: 'DSH Two',
        className: 'Chrome_WidgetWin_1',
        processId: 1,
        executablePath: process.execPath,
        clientX: 1400,
        clientY: 0,
        clientWidth: 1200,
        clientHeight: 800,
        visible: true,
        minimized: false,
      },
    ]
    const encoder: Encoder = {
      async encode(request) {
        const gif = makeMp4({
          width: request.sourceWidth,
          height: request.sourceHeight,
          durationMs: request.expectedDurationMs,
        })
        await writeFile(request.outputPath, gif)
        return {
          bytes: gif.length,
          width: request.sourceWidth,
          height: request.sourceHeight,
          durationMs: request.expectedDurationMs,
          frames: 2,
          attempts: [],
        }
      },
    }
    const manager = new RecordingManager({
      config: resolveConfig({ maxConcurrentRecordings: 2 }),
      reports,
      locator: {
        async listWindows() {
          return windows
        },
      },
      runtime: {
        platform: 'win32',
        async resolve() {
          return { ffmpeg: 'ffmpeg.exe' }
        },
      },
      runner,
      encoder,
      now: () => now,
      sleep: async (ms) => {
        now += ms
      },
      workingDirectory: () => workspace,
      version: 'test',
      dshVersion: 'test',
    })
    const firstAgent = {
      id: 'session-1',
      session: { id: 'session-1', header: { cwd: workspace } },
    } as never
    const secondAgent = {
      id: 'session-2',
      session: { id: 'session-2', header: { cwd: workspace } },
    } as never
    const one = await manager.execute(
      { operation: 'start', requestId: 'one' },
      { agent: firstAgent },
    )
    const two = await manager.execute(
      { operation: 'start', requestId: 'two' },
      { agent: secondAgent },
    )
    expect(one.recordingId).not.toBe(two.recordingId)
    expect(spawnCalls[0]!.join(' ')).toContain('hwnd=1111')
    expect(spawnCalls[1]!.join(' ')).toContain('hwnd=2222')
    const foreignStatus = await manager.execute(
      { operation: 'status', recordingId: one.recordingId },
      { agent: secondAgent },
    )
    expect(foreignStatus.error?.code).toBe('access_denied')
    const stoppedOne = await manager.execute(
      { operation: 'stop', recordingId: one.recordingId },
      { agent: firstAgent },
    )
    const stoppedTwo = await manager.execute(
      { operation: 'stop', recordingId: two.recordingId },
      { agent: secondAgent },
    )
    expect(stoppedOne.state).toBe('saved')
    expect(stoppedTwo.state).toBe('saved')
    expect(stoppedOne.output?.video).not.toBe(stoppedTwo.output?.video)
  })
})

describe('lazy skill provider', () => {
  it('lists the skill and reads its body only on get', async () => {
    const provider = createRecorderSkillProvider()
    const listed = (await provider.list({} as never)) as unknown as Array<{ name: string }>
    const [candidate] = listed
    expect(candidate?.name).toBe('computer-use-recording')
    const loaded = await provider.get({ ...candidate!, name: 'computer-use-recording' } as never, {
      signal: new AbortController().signal,
    })
    expect(loaded?.content).toContain('Windows Graphics Capture')
    expect(loaded?.content).not.toContain('always-on')
  })
})
