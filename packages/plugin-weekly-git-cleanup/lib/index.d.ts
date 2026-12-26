import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-weekly-git-cleanup";
/** Schedule owns the task; sessionController supplies the first Session's creation provider. */
export declare const inject: string[];
/**
 * Bootstrap row: ensure the one weekly Automation task exists, keep its
 * packaged prompt current, pause on row disable, and join the lifecycle owner.
 * The companion lifecycle row runs even while this opt-in row is disabled.
 */
export declare function apply(ctx: Context, rawConfig?: Config): void;
