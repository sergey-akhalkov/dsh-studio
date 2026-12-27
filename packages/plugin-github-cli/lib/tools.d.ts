import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ResolvedGhConfig } from './config.js';
import type { GhExecutor } from './executor.js';
import type { HelpCatalog } from './help.js';
import type { GhRunPolicy } from './run-policy.js';
import type { GhResolver } from './resolver.js';
import type { GhStatusService } from './status.js';
export declare const GH_GUIDANCE_TEXT: string;
export declare const GH_GUIDANCE: NonNullable<ToolDefinition['guidance']>;
export interface GhToolsDeps {
    config: ResolvedGhConfig;
    resolver: GhResolver;
    status: GhStatusService;
    help: HelpCatalog;
    executor: GhExecutor;
    policy: GhRunPolicy;
}
/** Build the three model-facing GitHub CLI tools. */
export declare function createGhTools(deps: GhToolsDeps): ToolDefinition[];
