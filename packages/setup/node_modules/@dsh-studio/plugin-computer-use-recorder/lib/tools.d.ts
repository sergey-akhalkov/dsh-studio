import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { RecordingToolArgs } from './contracts.js';
import type { RecordingManager } from './recording.js';
export declare function parseRecorderArgs(raw: unknown): RecordingToolArgs;
/** One direct lifecycle tool; the preview observer and media helper stay private. */
export declare function createRecorderTool(manager: RecordingManager): ToolDefinition;
