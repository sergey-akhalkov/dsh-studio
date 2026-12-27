import type { Context } from '@deepseek-ai/cordis';
/**
 * GitHub CLI plugin: registers the on-demand capability guide here; the managed
 * runtime, tools, guard, and process PATH ownership are wired in this module.
 */
export declare const name = "@dsh-studio/plugin-github-cli";
export declare const inject: string[];
export declare function apply(ctx: Context): void;
