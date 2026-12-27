/**
 * Telegram mesh plugin entry: inert without a token, owner id, and group id;
 * otherwise it starts the automatic or static LAN mesh runtime.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Config as TelegramConfig } from './config.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-telegram";
/** Host services the mesh composes on. */
export declare const inject: string[];
/** Wire the bridge into one Harness host. */
export { Config } from './config.js';
/** Keep the schema-owning fiber active while the runtime follows saved settings. */
export declare function apply(ctx: Context, rawConfig?: TelegramConfig): void;
