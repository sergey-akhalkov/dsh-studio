import type { Context } from '@deepseek-ai/cordis';
export declare const name = "@dsh-studio/plugin-remote-agents";
export declare const inject: readonly string[];
/** Wire one Harness Host: cluster, lead authority, worker supervisor and orchestration tools. */
export declare function apply(rawCtx: Context, rawConfig?: unknown): Promise<void>;
