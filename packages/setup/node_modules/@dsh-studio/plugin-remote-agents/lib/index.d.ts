import type { Context } from '@deepseek-ai/cordis';
import { type NodeAdapterOptions } from '@dsh-studio/mesh-core';
export declare const name = "@dsh-studio/plugin-remote-agents";
export declare const inject: readonly string[];
/** Real DSH session usage meter: sums recorded assistant usage into budget units. */
export declare function createSessionUsageCostMeter(services: Pick<NodeAdapterOptions, 'sessions' | 'sessionQuery'>, costPerToken?: number): (info: {
    readonly taskId: string;
    readonly attemptId: string;
    readonly sessionId: string;
}) => Promise<number>;
/** Wire one Harness Host: cluster, lead authority, worker supervisor and orchestration tools. */
export declare function apply(rawCtx: Context, rawConfig?: unknown): Promise<void>;
