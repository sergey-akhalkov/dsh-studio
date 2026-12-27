/** Shared contracts between the Host recorder, its HTTP Client observer, and media adapters. */
export const PACKAGE_NAME = '@dsh-studio/plugin-computer-use-recorder';
export const ROW_ID = 'dsh-studio-computer-use-recorder';
export const TOOL_NAME = 'computer_recording';
export const SKILL_NAME = 'computer-use-recording';
export const PROVIDER_NAME = 'dsh-studio-computer-use-recorder';
export const REPORT_PATH = '/plugins/dsh-studio-computer-use-recorder/report';
export const REPORT_PROTOCOL = 1;
export const CAPTURE_METHOD = 'wgc-dsh-preview';
export const OUTPUT_FPS = 25;
export const FRAME_MS = 40;
export const HARD_MAX_OUTPUT_BYTES = 20_000_000;
export const MAX_DURATION_SECONDS = 60;
export const DEFAULT_MAX_DURATION_SECONDS = 30;
export const DEFAULT_MAX_OUTPUT_LONG_EDGE = 1440;
export const DEFAULT_MAX_CONCURRENT = 2;
export const DEFAULT_MAX_STAGING_BYTES = 1_073_741_824;
export const DEFAULT_MAX_CAPTURE_PIXELS = 8_294_400;
export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10_000;
export const DEFAULT_FINALIZATION_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_ENCODE_ATTEMPTS = 18;
export const REPORT_LEASE_MS = 1_000;
export const MIN_PREFLIGHT_MS = 2_000;
export const MIN_PRESENTED_FPS = 24.5;
export const MAX_PRESENTATION_GAP_MS = 80;
/** Admission stays strict; an active take tolerates brief DSH UI stalls without aborting. */
export const RECORDING_MIN_PRESENTED_FPS = 18;
export const RECORDING_MAX_PRESENTATION_GAP_MS = 500;
export const RUNTIME_MAX_BYTES = 16 * 1024 * 1024;
export const DEFAULT_CONFIG = Object.freeze({
    maxDurationSeconds: DEFAULT_MAX_DURATION_SECONDS,
    maxOutputBytes: HARD_MAX_OUTPUT_BYTES,
    maxOutputLongEdge: DEFAULT_MAX_OUTPUT_LONG_EDGE,
    maxConcurrentRecordings: DEFAULT_MAX_CONCURRENT,
    maxStagingBytes: DEFAULT_MAX_STAGING_BYTES,
    maxCapturePixels: DEFAULT_MAX_CAPTURE_PIXELS,
    preflightTimeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS,
    finalizationTimeoutMs: DEFAULT_FINALIZATION_TIMEOUT_MS,
    maxEncodeAttempts: DEFAULT_MAX_ENCODE_ATTEMPTS,
});
