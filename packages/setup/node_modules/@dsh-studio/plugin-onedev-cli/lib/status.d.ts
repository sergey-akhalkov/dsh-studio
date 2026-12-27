import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { TodAuthService } from './auth.js';
import { type TodResolver } from './resolver.js';
import type { TodStatusOutput } from './types.js';
export interface TodStatusServiceOptions {
    resolver: TodResolver;
    auth: TodAuthService;
    platform: NodeJS.Platform;
    refreshHours: number;
    now?: () => number;
}
/** Sanitized runtime and configuration status with owner-run setup onboarding. */
export declare class TodStatusService {
    #private;
    constructor(options: TodStatusServiceOptions);
    get(exec: ToolExecution): Promise<TodStatusOutput>;
}
