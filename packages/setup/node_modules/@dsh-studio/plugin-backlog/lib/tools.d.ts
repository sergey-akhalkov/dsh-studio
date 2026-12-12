import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type CredentialReader, type GithubApi } from './github.js';
import type { PreflightInput } from './preflight.js';
import { type ScheduleApi } from './schedule.js';
/**
 * The Host tool surface of the backlog automation: the registry read, the
 * checkout/preflight/bootstrap/sync admin action, the Create Reference claim,
 * and the one checkout lock. Every write goes through the app installation
 * token or the local state; registration starts nothing.
 */
/** The seams the Host wires; tests replace them. */
export interface HostSeams {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly openspec: CommandRunner;
    readonly git: CommandRunner;
    readonly api: GithubApi;
    readonly credentials: CredentialReader;
    readonly schedule: () => ScheduleApi | undefined;
    readonly tools: {
        get(name: string): unknown;
    } | undefined;
    readonly skills?: PreflightInput['skills'];
    readonly readConfig: (root: string) => BacklogConfig;
    readonly now: () => number;
}
/** The read-only registry tool. */
export declare function buildConfigTool(seams: HostSeams): ToolDefinition;
/** The checkout, preflight, bootstrap, and sync action. */
export declare function buildAdminTool(seams: HostSeams): ToolDefinition;
/** The implementation claim action. */
export declare function buildClaimTool(seams: HostSeams): ToolDefinition;
/** The one checkout lock for the proposal, implementation, and monitor. */
export declare function buildLockTool(seams: HostSeams): ToolDefinition;
