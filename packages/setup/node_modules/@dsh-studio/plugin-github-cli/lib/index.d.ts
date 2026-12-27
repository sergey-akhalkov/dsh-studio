import type { Context } from '@deepseek-ai/cordis';
import { type GhPluginConfig } from './config.js';
import { type ProcessPathBook } from './path.js';
import { GhResolver } from './resolver.js';
import { GhRuntimeManager } from './runtime.js';
/**
 * GitHub CLI plugin: wires the managed runtime, three model-facing tools,
 * on-demand skill, DSH write policy, and process PATH ownership.
 */
export declare const name = "@dsh-studio/plugin-github-cli";
export declare const inject: string[];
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
    manager?: GhRuntimeManager;
    resolver?: GhResolver;
}
export declare function apply(ctx: Context, configInput?: GhPluginConfig, options?: ApplyOptions): void;
