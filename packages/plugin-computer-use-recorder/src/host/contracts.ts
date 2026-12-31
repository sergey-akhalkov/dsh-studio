/** Shared contracts between the Host recorder, its HTTP Client observer, and media adapters. */
import type { RecordingPaths } from './storage.js'

export const PACKAGE_NAME = '@dsh-studio/plugin-computer-use-recorder'
export const ROW_ID = 'dsh-studio-computer-use-recorder'
export const TOOL_NAME = 'computer_recording'
export const SKILL_NAME = 'computer-use-recording'
export const PROVIDER_NAME = 'dsh-studio-computer-use-recorder'
export const REPORT_PATH = '/plugins/dsh-studio-computer-use-recorder/report'
export const REPORT_PROTOCOL = 1
export const CAPTURE_METHOD = 'wgc-dsh-window'
export const OUTPUT_FPS = 24
export const MIN_OUTPUT_FPS = 10
export const MAX_OUTPUT_FPS = 30
export const HARD_MAX_OUTPUT_BYTES = 20_000_000
export const MIN_OUTPUT_BYTES = 65536
export const MIN_OUTPUT_EDGE = 240
export const MAX_OUTPUT_EDGE = 1440
export const DEFAULT_OUTPUT_WIDTH = 720
export const DEFAULT_OUTPUT_HEIGHT = 576
export type OutputSizeMode = 'native' | 'fixed'
export const DEFAULT_OUTPUT_SIZE_MODE: OutputSizeMode = 'native'
export const DEFAULT_MAX_CONCURRENT = 2
export const DEFAULT_MAX_STAGING_BYTES = 1_073_741_824
export const DEFAULT_MAX_CAPTURE_PIXELS = 8_294_400
export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10_000
export const DEFAULT_FINALIZATION_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_ENCODE_ATTEMPTS = 18
export const DEFAULT_CRF = 18
export const CRF_CANDIDATES = [18, 20, 22] as const
export const REPORT_LEASE_MS = 1_000
export const MIN_PREFLIGHT_MS = 2_000
export const RUNTIME_MAX_BYTES = 16 * 1024 * 1024

export function frameDurationMs(frameRate: number): number {
  return 1000 / frameRate
}

export interface PreviewRect {
  x: number
  y: number
  width: number
  height: number
}

export interface PreviewReport {
  selector: string
  label: string
  rect: PreviewRect
  visible: boolean
  chromeHidden: boolean
  occluded: boolean
  streaming: boolean
  presentedFps: number | null
  maxGapMs: number | null
  sampleMs: number
}

export interface ClientWindowGeometry {
  screenX: number
  screenY: number
  outerWidth: number
  outerHeight: number
  innerWidth: number
  innerHeight: number
  dpr: number
}

export interface ClientReport {
  protocol: typeof REPORT_PROTOCOL
  rendererId: string
  generation: number
  sessionId: string | null
  documentVisible: boolean
  window: ClientWindowGeometry
  previews: PreviewReport[]
  observedAt: number
}

export interface StoredReport {
  report: ClientReport
  receivedAt: number
}

export interface NativeWindow {
  hwnd: string
  title: string
  className: string
  processId: number
  executablePath: string
  clientX: number
  clientY: number
  clientWidth: number
  clientHeight: number
  visible: boolean
  minimized: boolean
}

export interface CaptureGeometry {
  hwnd: string
  crop: PreviewRect
  sourceWidth: number
  sourceHeight: number
}

export interface RecordingConfig {
  frameRate: number
  maxDurationSeconds?: number
  maxOutputBytes: number
  outputSizeMode: OutputSizeMode
  outputWidth: number
  outputHeight: number
  maxConcurrentRecordings: number
  maxStagingBytes: number
  maxCapturePixels: number
  preflightTimeoutMs: number
  finalizationTimeoutMs: number
  maxEncodeAttempts: number
  ffmpegPath?: string
}

export const DEFAULT_CONFIG: Readonly<RecordingConfig> = Object.freeze({
  frameRate: OUTPUT_FPS,
  maxOutputBytes: HARD_MAX_OUTPUT_BYTES,
  outputSizeMode: DEFAULT_OUTPUT_SIZE_MODE,
  outputWidth: DEFAULT_OUTPUT_WIDTH,
  outputHeight: DEFAULT_OUTPUT_HEIGHT,
  maxConcurrentRecordings: DEFAULT_MAX_CONCURRENT,
  maxStagingBytes: DEFAULT_MAX_STAGING_BYTES,
  maxCapturePixels: DEFAULT_MAX_CAPTURE_PIXELS,
  preflightTimeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS,
  finalizationTimeoutMs: DEFAULT_FINALIZATION_TIMEOUT_MS,
  maxEncodeAttempts: DEFAULT_MAX_ENCODE_ATTEMPTS,
})

export type RecordingState =
  'starting' | 'recording' | 'finalizing' | 'saved' | 'failed' | 'cancelled'

export type Operation = 'start' | 'status' | 'stop' | 'cancel'

export interface RecordingToolArgs {
  operation: Operation
  requestId?: string
  recordingId?: string
  target?: string
  maxDurationSeconds?: number
  maxOutputBytes?: number
}

export interface AdaptationAttempt {
  width: number
  height: number
  crf: number
  bytes?: number
  accepted: boolean
}

export interface RecordingMetadata {
  schemaVersion: 2
  recordingId: string
  captureMethod: typeof CAPTURE_METHOD
  artifact: 'recording.mp4'
  mimeType: 'video/mp4'
  codec: 'h264'
  width: number
  height: number
  fps: number
  logicalFrames: number
  frames: number
  durationMs: number
  bytes: number
  maxOutputBytes: number
  sourceWidth: number
  sourceHeight: number
  adaptation: AdaptationAttempt[]
  cadence: { presentedFps: number; maxGapMs: number }
  completionReason: 'stopped'
  pluginVersion: string
  dshVersion: string
}

export interface RecordingView {
  recordingId?: string
  state?: RecordingState
  operation?: Operation
  availability?: { available: boolean; reason?: string; platform?: string }
  previews?: Array<{
    selector: string
    label: string
    width: number
    height: number
    presentedFps: number | null
  }>
  targets?: Array<{
    selector: string
    label: string
    width: number
    height: number
    presentedFps: number | null
  }>
  elapsedMs?: number
  output?: {
    video?: string
    metadata?: string
    bytes?: number
    width?: number
    height?: number
    durationMs?: number
    frames?: number
    attempts?: AdaptationAttempt[]
  }
  error?: { code: string; message: string }
  cleanup?: string[]
  limits?: { maxDurationSeconds?: number; maxOutputBytes: number }
}

export interface RuntimePaths {
  ffmpeg: string
}

export interface EncoderCandidate {
  width: number
  height: number
  crf: number
}

export interface EncodeRequest {
  ffmpeg: string
  stagePath: string
  outputPath: string
  signal?: AbortSignal
  sourceWidth: number
  sourceHeight: number
  expectedDurationMs: number
  trimStartMs: number
  frameRate: number
  maxOutputBytes: number
  outputWidth: number
  outputHeight: number
  maxAttempts: number
  deadlineMs: number
}

export interface EncodeResult {
  bytes: number
  width: number
  height: number
  durationMs: number
  frames: number
  attempts: AdaptationAttempt[]
}

export interface Encoder {
  encode(request: EncodeRequest): Promise<EncodeResult>
}

export interface ProcessResult {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
  timedOut: boolean
  stdout?: string
}

export interface SpawnedProcess {
  readonly pid?: number
  readonly stdin: NodeJS.WritableStream | null
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  readonly exited: Promise<ProcessResult>
  kill(): void
}

export interface ProcessRunner {
  spawn(
    file: string,
    args: string[],
    options?: { cwd?: string; stdio?: 'pipe' | 'ignore' },
  ): SpawnedProcess
  run(
    file: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<ProcessResult>
}

export interface NativeLocator {
  listWindows(): Promise<NativeWindow[]>
}

export interface RuntimeProvider {
  resolve(): Promise<RuntimePaths>
  platform: NodeJS.Platform
}

export interface RecordingDeps {
  config: RecordingConfig | (() => RecordingConfig)
  locator: NativeLocator
  runtime: RuntimeProvider
  runner: ProcessRunner
  encoder: Encoder
  reports: ReportStoreLike
  publish?: (paths: RecordingPaths, signal?: AbortSignal) => Promise<string>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  workingDirectory?: (agent: unknown) => string | undefined
  version?: string
  dshVersion?: string
}

export interface ToolRunContextLike {
  agent?: unknown
}

export interface ReportStoreLike {
  latest(sessionId: string, maxAgeMs: number, now: number): StoredReport[]
}
