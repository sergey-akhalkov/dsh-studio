import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { GhAuthService } from './auth.js';
import { type GhResolver } from './resolver.js';
import type { GhStatusOutput } from './types.js';
export interface GhStatusServiceOptions {
    resolver: GhResolver;
    auth: GhAuthService;
    platform: NodeJS.Platform;
    refreshHours: number;
    now?: () => number;
}
/** Sanitized runtime and auth status with owner-run login onboarding. */
export declare class GhStatusService {
    #private;
    constructor(options: GhStatusServiceOptions);
    get(exec: ToolExecution, hostname?: string): Promise<GhStatusOutput>;
}
