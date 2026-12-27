import { type RecordingConfig } from './contracts.js';
/** Validate configuration; invalid values disable recording instead of being silently relaxed. */
export declare function resolveConfig(rawInput?: unknown): RecordingConfig;
