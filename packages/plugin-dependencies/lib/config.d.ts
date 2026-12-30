import z from '@deepseek-ai/schemastery';
/** Supported maintenance frequencies; every choice runs Monday 09:00 local PC time. */
export type Frequency = 'weekly' | 'biweekly' | 'monthly';
export declare const FREQUENCIES: readonly Frequency[];
export declare const DEFAULT_FREQUENCY: Frequency;
/** Row configuration accepted by the Dependencies plugin. */
export interface Config {
    /** Maintenance frequency; defaults to weekly. */
    frequency?: Frequency;
    /** Explicit selected repository ids; omitted means every local Git repository. */
    repositories?: string[];
    /** Removal id of a removed cluster setup the owner confirmed for standalone mode. */
    standaloneConfirmedFor?: string;
    /** Optional absolute override of the Remote agents state directory. */
    remoteAgentsStateDir?: string;
}
export interface ResolvedConfig {
    readonly frequency: Frequency;
    readonly repositories?: readonly string[];
    readonly standaloneConfirmedFor?: string;
    readonly remoteAgentsStateDir: string;
    readonly remoteAgentsStateDirExplicit: boolean;
    readonly dshHome: string;
}
/** Read a live volatile field reference or a plain value. */
export declare function readVolatileField<T>(value: unknown): T | undefined;
/** Unwrap the live references produced for volatile schema fields. */
export declare function unwrapVolatile(value: unknown): unknown;
/**
 * Resolve and validate row configuration with explicit defaults. Machine-local
 * paths come from config or environment, never from tracked defaults.
 */
export declare function resolveConfig(rawInput?: unknown, env?: NodeJS.ProcessEnv, home?: string): ResolvedConfig;
/** Cordis schema hook consumed by the Plugins page configuration form. */
export declare const Config: ReturnType<typeof z.object>;
