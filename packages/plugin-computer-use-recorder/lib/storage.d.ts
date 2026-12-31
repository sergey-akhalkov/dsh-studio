import type { RecordingMetadata } from './contracts.js';
export interface RecordingPaths {
    workspace: string;
    recordingsRoot: string;
    stagingDir: string;
    finalDir: string;
    video: string;
    metadata: string;
}
export declare function newRecordingId(): string;
export declare function recordingPaths(workspaceInput: string, recordingId: string): RecordingPaths;
export declare function prepareRecordingDirs(paths: RecordingPaths): Promise<void>;
export declare function writeMetadata(paths: RecordingPaths, metadata: RecordingMetadata): Promise<void>;
export declare function publishRecording(paths: RecordingPaths, signal?: AbortSignal): Promise<string>;
export declare function discardPublished(paths: RecordingPaths): Promise<string[]>;
export declare function removeLosslessMaster(paths: RecordingPaths): Promise<void>;
export declare function discardStaging(paths: RecordingPaths): Promise<string[]>;
export interface StagingRecoveryOptions {
    isProcessAlive?: (pid: number) => boolean;
    hostname?: string;
    remove?: (directory: string) => Promise<void>;
}
export interface StagingRecoveryResult {
    removed: string[];
    preserved: string[];
    errors: string[];
}
/**
 * Remove only staging directories whose ownership marker names a dead process on this host.
 * Missing, malformed, foreign or active-owner markers are preserved.
 */
export declare function recoverAbandonedStaging(workspaceInput: string, options?: StagingRecoveryOptions): Promise<StagingRecoveryResult>;
