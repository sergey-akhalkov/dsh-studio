import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { DependenciesRuntime } from './runtime.js';
/** Extract the invoking session id from a tool execution context. */
export declare function sessionIdOf(exec: unknown): string | undefined;
/** Build the three Host tools over one Dependencies runtime. */
export declare function createDependenciesTools(runtime: DependenciesRuntime): ToolDefinition[];
