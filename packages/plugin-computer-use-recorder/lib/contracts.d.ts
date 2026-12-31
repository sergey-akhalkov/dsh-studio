/** Shared contracts between the Host recorder, its HTTP Client observer, and media adapters. */
import type { RecordingPaths } from './storage.js';
export declare const PACKAGE_NAME = "@dsh-studio/plugin-computer-use-recorder";
export declare const ROW_ID = "dsh-studio-computer-use-recorder";
export declare const TOOL_NAME = "computer_recording";
export declare const SKILL_NAME = "computer-use-recording";
export declare const PROVIDER_NAME = "dsh-studio-computer-use-recorder";
export declare const REPORT_PATH = "/plugins/dsh-studio-computer-use-recorder/report";
export declare const REPORT_PROTOCOL = 1;
export declare const CAPTURE_METHOD = "wgc-dsh-window";
export declare const OUTPUT_FPS = 24;
export declare const MIN_OUTPUT_FPS = 10;
export declare const MAX_OUTPUT_FPS = 30;
export declare const HARD_MAX_OUTPUT_BYTES = 20000000;
export declare const MIN_OUTPUT_BYTES = 65536;
export declare const MIN_OUTPUT_EDGE = 240;
export declare const MAX_OUTPUT_EDGE = 1440;
export declare const DEFAULT_OUTPUT_WIDTH = 720;
export declare const DEFAULT_OUTPUT_HEIGHT = 576;
export type OutputSizeMode = 'native' | 'fixed';
export declare const DEFAULT_OUTPUT_SIZE_MODE: OutputSizeMode;
export declare const DEFAULT_MAX_CONCURRENT = 2;
export declare const DEFAULT_MAX_STAGING_BYTES = 1073741824;
export declare const DEFAULT_MAX_CAPTURE_PIXELS = 8294400;
export declare const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10000;
export declare const DEFAULT_FINALIZATION_TIMEOUT_MS = 120000;
export declare const DEFAULT_MAX_ENCODE_ATTEMPTS = 18;
export declare const DEFAULT_CRF = 18;
export declare const CRF_CANDIDATES: readonly [18, 20, 22];
export declare const REPORT_LEASE_MS = 1000;
export declare const MIN_PREFLIGHT_MS = 2000;
export declare const RUNTIME_MAX_BYTES: number;
export declare function frameDurationMs(frameRate: number): number;
export interface PreviewRect {
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface PreviewReport {
    selector: string;
    label: string;
    rect: PreviewRect;
    visible: boolean;
    chromeHidden: boolean;
    occluded: boolean;
    streaming: boolean;
    presentedFps: number | null;
    maxGapMs: number | null;
    sampleMs: number;
}
export interface ClientWindowGeometry {
    screenX: number;
    screenY: number;
    outerWidth: number;
    outerHeight: number;
    innerWidth: number;
    innerHeight: number;
    dpr: number;
}
export interface ClientReport {
    protocol: typeof REPORT_PROTOCOL;
    rendererId: string;
    generation: number;
    sessionId: string | null;
    documentVisible: boolean;
    window: ClientWindowGeometry;
    previews: PreviewReport[];
    observedAt: number;
}
export interface StoredReport {
    report: ClientReport;
    receivedAt: number;
}
export interface NativeWindow {
    hwnd: string;
    title: string;
    className: string;
    processId: number;
    executablePath: string;
    clientX: number;
    clientY: number;
    clientWidth: number;
    clientHeight: number;
    visible: boolean;
    minimized: boolean;
}
export interface CaptureGeometry {
    hwnd: string;
    crop: PreviewRect;
    sourceWidth: number;
    sourceHeight: number;
}
export interface RecordingConfig {
    frameRate: number;
    maxDurationSeconds?: number;
    maxOutputBytes: number;
    outputSizeMode: OutputSizeMode;
    outputWidth: number;
    outputHeight: number;
    maxConcurrentRecordings: number;
    maxStagingBytes: number;
    maxCapturePixels: number;
    preflightTimeoutMs: number;
    finalizationTimeoutMs: number;
    maxEncodeAttempts: number;
    ffmpegPath?: string;
}
export declare const DEFAULT_CONFIG: Readonly<RecordingConfig>;
export type RecordingState = 'starting' | 'recording' | 'finalizing' | 'saved' | 'failed' | 'cancelled';
export type Operation = 'start' | 'status' | 'stop' | 'cancel';
export interface RecordingToolArgs {
    operation: Operation;
    requestId?: string;
    recordingId?: string;
    target?: string;
    maxDurationSeconds?: number;
    maxOutputBytes?: number;
}
export interface AdaptationAttempt {
    width: number;
    height: number;
    crf: number;
    bytes?: number;
    accepted: boolean;
}
export interface RecordingMetadata {
    schemaVersion: 2;
    recordingId: string;
    captureMethod: typeof CAPTURE_METHOD;
    artifact: 'recording.mp4';
    mimeType: 'video/mp4';
    codec: 'h264';
    width: number;
    height: number;
    fps: number;
    logicalFrames: number;
    frames: number;
    durationMs: number;
    bytes: number;
    maxOutputBytes: number;
    sourceWidth: number;
    sourceHeight: number;
    adaptation: AdaptationAttempt[];
    cadence: {
        presentedFps: number;
        maxGapMs: number;
    };
    completionReason: 'stopped';
    pluginVersion: string;
    dshVersion: string;
}
export interface RecordingView {
    recordingId?: string;
    state?: RecordingState;
    operation?: Operation;
    availability?: {
        available: boolean;
        reason?: string;
        platform?: string;
    };
    previews?: Array<{
        selector: string;
        label: string;
        width: number;
        height: number;
        presentedFps: number | null;
    }>;
    targets?: Array<{
        selector: string;
        label: string;
        width: number;
        height: number;
        presentedFps: number | null;
    }>;
    elapsedMs?: number;
    output?: {
        video?: string;
        metadata?: string;
        bytes?: number;
        width?: number;
        height?: number;
        durationMs?: number;
        frames?: number;
        attempts?: AdaptationAttempt[];
    };
    error?: {
        code: string;
        message: string;
    };
    cleanup?: string[];
    limits?: {
        maxDurationSeconds?: number;
        maxOutputBytes: number;
    };
}
export interface RuntimePaths {
    ffmpeg: string;
}
export interface EncoderCandidate {
    width: number;
    height: number;
    crf: number;
}
export interface EncodeRequest {
    ffmpeg: string;
    stagePath: string;
    outputPath: string;
    signal?: AbortSignal;
    sourceWidth: number;
    sourceHeight: number;
    expectedDurationMs: number;
    trimStartMs: number;
    frameRate: number;
    maxOutputBytes: number;
    outputWidth: number;
    outputHeight: number;
    maxAttempts: number;
    deadlineMs: number;
}
export interface EncodeResult {
    bytes: number;
    width: number;
    height: number;
    durationMs: number;
    frames: number;
    attempts: AdaptationAttempt[];
}
export interface Encoder {
    encode(request: EncodeRequest): Promise<EncodeResult>;
}
export interface ProcessResult {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
    timedOut: boolean;
    stdout?: string;
}
export interface SpawnedProcess {
    readonly pid?: number;
    readonly stdin: NodeJS.WritableStream | null;
    readonly stdout: NodeJS.ReadableStream | null;
    readonly stderr: NodeJS.ReadableStream | null;
    readonly exited: Promise<ProcessResult>;
    kill(): void;
}
export interface ProcessRunner {
    spawn(file: string, args: string[], options?: {
        cwd?: string;
        stdio?: 'pipe' | 'ignore';
    }): SpawnedProcess;
    run(file: string, args: string[], options?: {
        cwd?: string;
        timeoutMs?: number;
        signal?: AbortSignal;
    }): Promise<ProcessResult>;
}
export interface NativeLocator {
    listWindows(): Promise<NativeWindow[]>;
}
export interface RuntimeProvider {
    resolve(): Promise<RuntimePaths>;
    platform: NodeJS.Platform;
}
export interface RecordingDeps {
    config: RecordingConfig | (() => RecordingConfig);
    locator: NativeLocator;
    runtime: RuntimeProvider;
    runner: ProcessRunner;
    encoder: Encoder;
    reports: ReportStoreLike;
    publish?: (paths: RecordingPaths, signal?: AbortSignal) => Promise<string>;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    workingDirectory?: (agent: unknown) => string | undefined;
    version?: string;
    dshVersion?: string;
}
export interface ToolRunContextLike {
    agent?: unknown;
}
export interface ReportStoreLike {
    latest(sessionId: string, maxAgeMs: number, now: number): StoredReport[];
}
