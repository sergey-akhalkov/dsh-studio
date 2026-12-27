import type { RecordingMetadata } from './contracts.js';
export interface RecordingPaths {
    workspace: string;
    recordingsRoot: string;
    stagingDir: string;
    finalDir: string;
    gif: string;
    metadata: string;
}
export declare function newRecordingId(): string;
export declare function recordingPaths(workspaceInput: string, recordingId: string): RecordingPaths;
export declare function prepareRecordingDirs(paths: RecordingPaths): Promise<void>;
export declare function writeMetadata(paths: RecordingPaths, metadata: RecordingMetadata): Promise<void>;
export declare function publishRecording(paths: RecordingPaths): Promise<string>;
export declare function discardStaging(paths: RecordingPaths): Promise<string[]>;
