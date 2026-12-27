import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { RecordingManager } from './recording.js';
/** One direct lifecycle tool; the preview observer and media helper stay private. */
export declare function createRecorderTool(manager: RecordingManager): ToolDefinition;
