import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-weekly-git-cleanup";
export { Config } from './config.js';
/** Schedule owns the task; sessionController supplies the first Session's creation provider. */
export declare const inject: string[];
/**
 * Bootstrap row: ensure the one weekly Automation task exists, keep its
 * packaged prompt current, pause on row disable, and join the lifecycle owner.
 * The companion lifecycle row is an always-active group row (an empty entry
 * list), so it runs while this opt-in row is disabled but stays out of the
 * Plugins page that lists non-group Loader entries.
 */
export declare function apply(ctx: Context, rawConfig?: Config | readonly unknown[]): void;
