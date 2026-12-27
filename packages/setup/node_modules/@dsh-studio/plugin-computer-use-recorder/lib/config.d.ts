import z from '@deepseek-ai/schemastery';
import { type RecordingConfig } from './contracts.js';
/** Unwrap live references produced for volatile schema fields. */
export declare function unwrapRecordingConfig(rawInput?: unknown): Record<string, unknown>;
/** Validate configuration; invalid values disable recording instead of being silently relaxed. */
export declare function resolveConfig(rawInput?: unknown): RecordingConfig;
/** Cordis schema hook consumed by the Plugins page configuration form. */
export declare const Config: ReturnType<typeof z.object>;
