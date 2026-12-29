import type { Context } from '@deepseek-ai/cordis';
export declare const name = "@dsh-studio/plugin-remote-agents/canary";
export declare const inject: string[];
/** Test-only Host entry: mount in a throwaway profile, not in the shipped setup. */
export declare function apply(rawCtx: Context, rawConfig?: unknown): Promise<void>;
