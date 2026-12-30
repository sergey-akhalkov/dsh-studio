import type { Context } from '@deepseek-ai/cordis';
export declare const name = "@dsh-studio/plugin-session-tools";
export declare const inject: readonly string[];
export interface SessionToolsPluginConfig {
    readonly stateDir?: string;
    readonly receiptTimeoutMs?: number;
    readonly profileId?: string;
    readonly instanceId?: string;
}
/** Wire the Host authority, local session tools, and owner-approved Schedule policy binding. */
export declare function apply(rawCtx: Context, rawConfig?: unknown): void;
