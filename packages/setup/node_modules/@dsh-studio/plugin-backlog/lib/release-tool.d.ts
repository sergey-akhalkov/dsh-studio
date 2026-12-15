import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type ReleaseReviewService } from './release-gate.js';
/**
 * The release Host tool: read-only planning available before activation, and
 * guarded preparation, publication, and status reconciliation. The Host owns
 * release decisions and repository mutations; the skill only coordinates and
 * drafts the human-readable summary.
 */
export interface ReleaseToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly git: CommandRunner;
    readonly runner?: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    readonly readConfig?: (root: string) => BacklogConfig;
    readonly reviews?: () => ReleaseReviewService | undefined;
    readonly now?: () => number;
}
export declare function buildReleaseTool(deps: ReleaseToolDeps): ToolDefinition;
