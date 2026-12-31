import { type EncodeRequest, type EncodeResult, type Encoder, type EncoderCandidate, type PreviewRect, type RecordingConfig } from './contracts.js';
export declare function candidateLadder(outputWidth: number, outputHeight: number, maxAttempts: number): EncoderCandidate[];
export declare function buildCaptureArgs(hwnd: string, cropInput: PreviewRect, stagePath: string, config: RecordingConfig, maxDurationSeconds?: number | undefined): string[];
export declare function buildMp4Args(stagePath: string, outputPath: string, width: number, height: number, crf: number, fps?: number, trimStartMs?: number): string[];
export interface StageInspection {
    durationMs?: number;
    trimStartMs: number;
    allBlack: boolean;
}
export declare function parseBlackIntervals(stderr: string): Array<{
    startMs: number;
    endMs: number;
}>;
export declare function inspectStage(runner: {
    run(file: string, args: string[], options?: {
        timeoutMs?: number;
        signal?: AbortSignal;
    }): Promise<{
        stderr: string;
    }>;
}, ffmpeg: string, stagePath: string, fps?: number, signal?: AbortSignal): Promise<StageInspection>;
export declare function parseFfmpegDurationMs(stderr: string): number | undefined;
export declare function probeStageDurationMs(runner: {
    run(file: string, args: string[], options?: {
        timeoutMs?: number;
    }): Promise<{
        stderr: string;
    }>;
}, ffmpeg: string, stagePath: string): Promise<number | undefined>;
export interface ParsedMp4 {
    complete: boolean;
    majorBrand: string;
    videoCodec: string | null;
    width: number;
    height: number;
    durationMs: number;
    hasAudio: boolean;
    videoTracks: number;
    audioTracks: number;
}
/** Minimal complete ISO BMFF walker used to reject truncated or wrong-shape MP4 files without ffprobe. */
export declare function parseMp4(buffer: Buffer): ParsedMp4;
export interface DecodeExpectation {
    width: number;
    height: number;
    fps: number;
    durationMs: number;
}
export interface DecodeValidation {
    codec: string;
    pixFmt: string;
    width: number;
    height: number;
    fps: number;
    durationMs: number;
    frames: number;
    hasAudio: boolean;
}
export type CandidatePipeline = (ffmpegArgs: string[], timeoutMs: number, signal?: AbortSignal) => Promise<{
    code: number | null;
    stderr: string;
    stdout?: string;
}>;
export type DecodeValidator = (ffmpeg: string, outputPath: string, expected: DecodeExpectation, timeoutMs: number, signal?: AbortSignal) => Promise<DecodeValidation>;
interface ProcessOutput {
    code: number | null;
    stderr: string;
    stdout: string;
    diagnostic: boolean;
}
/** Scans decoder stderr incrementally, checking every byte of each chunk before trimming the window. */
export declare class DecoderDiagnosticScanner {
    #private;
    push(text: string): void;
    get found(): boolean;
}
export declare function runProcess(file: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<ProcessOutput>;
export declare function evaluateDecodeResult(result: {
    code: number | null;
    stderr: string;
    stdout?: string;
    diagnostic?: boolean;
}, expected: DecodeExpectation): DecodeValidation;
export declare function decodeMp4(ffmpeg: string, outputPath: string, expected: DecodeExpectation, timeoutMs: number, signal?: AbortSignal): Promise<DecodeValidation>;
export declare class NativeEncoder implements Encoder {
    #private;
    constructor(pipeline?: CandidatePipeline, validator?: DecodeValidator);
    encode(request: EncodeRequest): Promise<EncodeResult>;
}
export {};
