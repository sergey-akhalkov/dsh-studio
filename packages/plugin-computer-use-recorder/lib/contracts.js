/** Shared contracts between the Host recorder, its HTTP Client observer, and media adapters. */
export const PACKAGE_NAME = '@dsh-studio/plugin-computer-use-recorder';
export const ROW_ID = 'dsh-studio-computer-use-recorder';
export const TOOL_NAME = 'computer_recording';
export const SKILL_NAME = 'computer-use-recording';
export const PROVIDER_NAME = 'dsh-studio-computer-use-recorder';
export const REPORT_PATH = '/plugins/dsh-studio-computer-use-recorder/report';
export const REPORT_PROTOCOL = 1;
export const CAPTURE_METHOD = 'wgc-dsh-window';
export const OUTPUT_FPS = 24;
export const MIN_OUTPUT_FPS = 10;
export const MAX_OUTPUT_FPS = 30;
export const HARD_MAX_OUTPUT_BYTES = 20_000_000;
export const MIN_OUTPUT_BYTES = 65536;
export const MIN_OUTPUT_EDGE = 240;
export const MAX_OUTPUT_EDGE = 1440;
export const DEFAULT_OUTPUT_WIDTH = 720;
export const DEFAULT_OUTPUT_HEIGHT = 576;
export const DEFAULT_OUTPUT_SIZE_MODE = 'native';
export const DEFAULT_MAX_CONCURRENT = 2;
export const DEFAULT_MAX_STAGING_BYTES = 1_073_741_824;
export const DEFAULT_MAX_CAPTURE_PIXELS = 8_294_400;
export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10_000;
export const DEFAULT_FINALIZATION_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_ENCODE_ATTEMPTS = 18;
export const DEFAULT_CRF = 18;
export const CRF_CANDIDATES = [18, 20, 22];
export const REPORT_LEASE_MS = 1_000;
export const MIN_PREFLIGHT_MS = 2_000;
export const RUNTIME_MAX_BYTES = 16 * 1024 * 1024;
export function frameDurationMs(frameRate) {
    return 1000 / frameRate;
}
export const DEFAULT_CONFIG = Object.freeze({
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
});
