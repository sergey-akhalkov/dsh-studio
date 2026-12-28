/**
 * Telegram mesh plugin entry: inert without a token, owner id, and group id;
 * otherwise it starts the automatic or static LAN mesh runtime.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Config as TelegramConfig } from './config.js';
import { MeshRuntime } from './mesh/runtime.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-telegram";
/** Host services the mesh composes on. */
export declare const inject: string[];
/** Wire one mesh runtime into its Host context: artifact guidance and session listeners. */
export declare function wireMeshRuntimeContext(ctx: Context, setRuntime: (runtime: MeshRuntime | undefined) => void, runtime: MeshRuntime): void;
/** Wire the bridge into one Harness host. */
export { Config } from './config.js';
/** Keep the schema-owning fiber active while the runtime follows saved settings. */
export declare function apply(ctx: Context, rawConfig?: TelegramConfig): void;
