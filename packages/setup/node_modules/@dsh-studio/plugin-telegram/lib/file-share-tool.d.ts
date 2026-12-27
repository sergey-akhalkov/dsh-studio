import type { Connector } from './mesh/connector.js';
import { type AgentLike } from './surfaces.js';
export declare const TELEGRAM_FILE_TOOL = "telegram_send_file";
/** Narrow tool registry surface used by the Host plugin entry. */
export interface ToolRegistryLike {
    register(tool: TelegramFileToolDefinition): (() => void) | undefined;
}
/** Narrow tool execution payload supplied by the Host. */
export interface ToolExecutionLike {
    readonly agent?: AgentLike;
    readonly signal: AbortSignal;
}
/** Tool registration shape accepted by the Host tool registry. */
export interface TelegramFileToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: {
        readonly schema: Record<string, unknown>;
        render(args: unknown, value: unknown): readonly unknown[];
    };
    execute(args: unknown, exec: ToolExecutionLike): Promise<{
        readonly text: string;
    }>;
}
/** Resolve the active mesh runtime while the plugin is serving a Hub or Connector. */
export declare function createTelegramFileTool(getRuntime: () => {
    readonly connector: Pick<Connector, 'shareFile'>;
} | undefined): TelegramFileToolDefinition;
