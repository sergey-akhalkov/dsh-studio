import type { Context } from '@deepseek-ai/cordis';
import { type TodPluginConfig } from './config.js';
import { type ProcessPathBook } from './path.js';
import { TodResolver } from './resolver.js';
import { TodRuntimeManager } from './runtime.js';
/**
 * OneDev CLI plugin: wires the managed tod runtime, three model-facing tools,
 * on-demand skill, DSH write policy, and process PATH ownership.
 */
export declare const name = "@dsh-studio/plugin-onedev-cli";
export declare const inject: string[];
export { Config } from './config.js';
export interface ApplyOptions {
    fetch?: typeof fetch;
    probe?: (executable: string, version: string) => Promise<boolean>;
    probeVersion?: (executable: string) => Promise<string | undefined>;
    platform?: NodeJS.Platform;
    arch?: string;
    now?: () => number;
    random?: () => number;
    removeDirectory?: (directory: string) => Promise<void>;
    lockTimeoutMs?: number;
    lockStaleMs?: number;
    lockRetryMs?: number;
    pathBook?: ProcessPathBook;
    pathValue?: () => string | undefined;
    manager?: TodRuntimeManager;
    resolver?: TodResolver;
}
export declare function apply(ctx: Context, configInput?: TodPluginConfig, options?: ApplyOptions): void;
