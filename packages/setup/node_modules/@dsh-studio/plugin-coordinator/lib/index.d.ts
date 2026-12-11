import type { Context } from '@deepseek-ai/cordis';
import { type Board, type StorageServiceLike } from './board.js';
import { Config, type CoordinatorConfig } from './config.js';
import { type AgentDefaultModelLike, type AgentServiceLike, type Coordinator, type HostAgentLike, type SessionTitleLike, type SubagentServiceLike, type TokenMeterLike, type WorkingDirectoryLike, type WorkspaceRegistryLike } from './lifecycle.js';
/**
 * Workspace session coordinator, Host half: one ordinary pinned root Session
 * per workspace generation decides escalated coordination questions from a
 * durable board. The plugin records and delivers every outcome; the users mark
 * lives in the Client half.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-coordinator";
/** Services the coordinator depends on; a Host without them stays inert. */
export declare const inject: string[];
export { Config };
/** The tool that escalates a question and publishes a decision. */
export declare const COORDINATOR_TOOL = "coordinator";
/** One exact Fetch route of the Host Connection service. */
export interface FetchRouteLike {
    readonly path: string;
    readonly methods: readonly string[];
    readonly requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
}
/** The services one coordinator Host needs. */
export interface CoordinatorHostServices {
    readonly agents: AgentServiceLike;
    readonly agentDefaultModel: AgentDefaultModelLike;
    readonly subagents: SubagentServiceLike;
    readonly workingDirectory: WorkingDirectoryLike;
    readonly workspaceRegistry: WorkspaceRegistryLike;
    readonly sessionTitle: SessionTitleLike;
    readonly tokenMeter: TokenMeterLike;
    readonly storageDomain: StorageServiceLike;
}
export interface CoordinatorHostOptions extends CoordinatorHostServices {
    readonly config: CoordinatorConfig;
    readonly now: () => number;
    /** Stable Host profile identity; omitted uses the default identity. */
    readonly hostId?: string;
    /** The identity the earlier build derived from `DSH_PROFILE`, for board migration. */
    readonly legacyHostId?: string;
    readonly log?: (message: string) => void;
}
/** The opened durable board and the lifecycle that drives it. */
export interface CoordinatorHost {
    readonly board: Board;
    readonly coordinator: Coordinator;
}
/**
 * Open the durable board and build the lifecycle. Exported so the Host wiring
 * and the tests drive the same rules; the plugin's `apply` is the production
 * caller.
 */
export declare function openCoordinatorHost(options: CoordinatorHostOptions): Promise<CoordinatorHost>;
/** The tool registration shape the Host tool registry accepts. */
export interface CoordinatorToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: {
        readonly schema: Record<string, unknown>;
        render(args: unknown, value: unknown): readonly unknown[];
    };
    execute(args: unknown, exec: {
        readonly agent?: HostAgentLike;
        readonly signal: AbortSignal;
    }): Promise<unknown>;
}
/** Build the escalation and decision tool over one opened coordinator Host. */
export declare function coordinatorToolDefinition(coordinator: Coordinator): CoordinatorToolDefinition;
/** Build the read-only Client lookup route over one opened coordinator Host. */
export declare function coordinatorLookupRoute(coordinator: Coordinator): FetchRouteLike;
/**
 * Mount the Host half: open the durable board, register the escalation and
 * decision tool, install the deadline timer, listen for coordinator turn
 * outcomes, and serve the Client's Session-ID lookup route.
 */
export declare function apply(rawCtx: Context, config?: unknown): Promise<void>;
