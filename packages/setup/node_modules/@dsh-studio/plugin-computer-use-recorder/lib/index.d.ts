import type { Context } from '@deepseek-ai/cordis';
export { Config } from './config.js';
export declare const name = "@dsh-studio/plugin-computer-use-recorder";
export declare const inject: string[];
/** Register the recorder tool, lazy skill, preview report sink, and lifecycle cleanup. */
export declare function apply(ctx: Context, rawConfig?: unknown): void;
