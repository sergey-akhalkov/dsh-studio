import { type RecordingDeps, type RecordingToolArgs, type RecordingView, type ToolRunContextLike } from './contracts.js';
export declare class RecordingManager {
    #private;
    constructor(deps: RecordingDeps);
    execute(args: RecordingToolArgs, exec: ToolRunContextLike): Promise<RecordingView>;
    cancelSession(sessionId: string): Promise<void>;
    dispose(): Promise<void>;
}
