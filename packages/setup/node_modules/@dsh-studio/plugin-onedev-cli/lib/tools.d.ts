import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ResolvedTodConfig } from './config.js';
import type { TodExecutor } from './executor.js';
import type { HelpCatalog } from './help.js';
import type { TodResolver } from './resolver.js';
import type { TodRunPolicy } from './run-policy.js';
import type { TodStatusService } from './status.js';
export declare const TOD_GUIDANCE_TEXT: string;
export declare const TOD_GUIDANCE: NonNullable<ToolDefinition['guidance']>;
export interface TodToolsDeps {
    config: ResolvedTodConfig;
    resolver: TodResolver;
    status: TodStatusService;
    help: HelpCatalog;
    executor: TodExecutor;
    policy: TodRunPolicy;
}
/** Build the three model-facing OneDev CLI tools. */
export declare function createTodTools(deps: TodToolsDeps): ToolDefinition[];
