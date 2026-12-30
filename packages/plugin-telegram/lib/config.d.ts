/** Machine-local Telegram mesh configuration, its documented defaults, and the inert startup decision. */
import z from '@deepseek-ai/schemastery';
import type { MeshConfig } from './mesh/settings.js';
/** Row configuration. Secrets arrive only from the machine-local profile patch. */
export interface Config {
    /** Master switch; the row ships disabled. */
    enabled?: boolean;
    /** Bot token from @BotFather. Never logged or committed. */
    token?: string;
    /** Numeric Telegram user id of the owner. */
    ownerId?: number;
    /** Numeric id of the private forum group, negative for supergroups. */
    chatId?: number;
    /** Machine-local node id: 1-64 letters, digits, `.`, `_`, or `-`. */
    instanceId?: string;
    /** `getUpdates` long-poll timeout in seconds (default 30). */
    pollTimeoutSec?: number;
    /** Bounded approval wait before a fail-closed outcome (default 120000 ms). */
    approvalWaitMs?: number;
    /** How long a question message stays answerable (default 900000 ms). */
    questionTtlMs?: number;
    /** Quorum-absence timeout before emergency Hub ownership (default 300000 ms). */
    failoverTimeoutMs?: number;
    /** An object selects the static certificate mesh; omitting it uses automatic LAN mesh. */
    mesh?: MeshConfig;
}
/** Resolved values with defaults applied. */
export interface ResolvedConfig {
    readonly token: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly instanceId: string;
    readonly pollTimeoutSec: number;
    readonly approvalWaitMs: number;
    readonly questionTtlMs: number;
    readonly failoverTimeoutMs: number;
}
/** Defaults match the package README. */
export declare const DEFAULT_CONFIG: {
    readonly pollTimeoutSec: 30;
    readonly approvalWaitMs: 120000;
    readonly questionTtlMs: 900000;
    readonly failoverTimeoutMs: 300000;
};
/** Node's maximum timer delay; a longer `setTimeout` fires immediately. */
export declare const MAX_TIMER_MS = 2147483647;
/** The startup result: active with resolved values, or inert with the one logged reason. */
export type ConfigState = {
    readonly kind: 'active';
    readonly config: ResolvedConfig;
} | {
    readonly kind: 'inert';
    readonly reason: string;
};
/**
 * Resolve the row configuration. The mesh is inert and makes no Telegram
 * request without a token, owner id, chat id, and instance id; a missing value
 * is reported as one informational line by the caller.
 */
export declare function resolveConfig(config: Config | undefined): ConfigState;
/**
 * Unwrap the live references produced for volatile schema fields. Direct
 * callers (tests and embedders) may still pass ordinary values.
 */
export declare function unwrapConfig(config?: Partial<Config>): Config;
/** Cordis schema hook consumed by the Plugins page configuration form. */
export declare const Config: ReturnType<typeof z.object>;
