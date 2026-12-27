import { type EncodeRequest, type EncodeResult, type Encoder, type EncoderCandidate, type PreviewRect, type RecordingConfig } from './contracts.js';
export declare function candidateLadder(outputWidth: number, outputHeight: number, maxAttempts: number): EncoderCandidate[];
export declare function buildCaptureArgs(hwnd: string, cropInput: PreviewRect, stagePath: string, config: RecordingConfig, maxDurationSeconds?: number | undefined): string[];
export declare function buildY4mArgs(stagePath: string, width: number, height: number, trimStartMs?: number, fps?: number): string[];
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
    }): Promise<{
        stderr: string;
    }>;
}, ffmpeg: string, stagePath: string, fps?: number): Promise<StageInspection>;
export declare function parseFfmpegDurationMs(stderr: string): number | undefined;
export declare function probeStageDurationMs(runner: {
    run(file: string, args: string[], options?: {
        timeoutMs?: number;
    }): Promise<{
        stderr: string;
    }>;
}, ffmpeg: string, stagePath: string): Promise<number | undefined>;
export declare function buildGifskiArgs(outputPath: string, width: number, height: number, quality: number, fps?: number): string[];
export interface ParsedGif {
    width: number;
    height: number;
    imageBlocks: number;
    durationMs: number;
    loopCount: number | null;
    complete: boolean;
}
export type CandidatePipeline = (ffmpegArgs: string[], gifskiArgs: string[], timeoutMs: number) => Promise<{
    code: number | null;
    stderr: string;
}>;
/** Minimal complete GIF parser used to reject truncated or mismatched candidates without another runtime. */
export declare function parseGif(buffer: Buffer): ParsedGif;
export declare class NativeEncoder implements Encoder {
    #private;
    constructor(pipeline?: CandidatePipeline);
    encode(request: EncodeRequest): Promise<EncodeResult>;
}
