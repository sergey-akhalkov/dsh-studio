import z from '@deepseek-ai/schemastery';
import type { ReviewerId } from './reviewers.js';
/** Row configuration; `reviewers` defaults to Codex for every review kind. */
export interface OpenSpecPluginConfig {
    autoInstall?: boolean;
    cacheDir?: string;
    executable?: string;
    updateIntervalHours?: number;
    alwaysOn?: boolean;
    reviewers?: {
        spec?: ReviewerId;
        lane?: ReviewerId;
        integration?: ReviewerId;
    };
}
/** Cordis schema hook consumed by the Plugins page configuration form. */
export declare const Config: ReturnType<typeof z.object>;
