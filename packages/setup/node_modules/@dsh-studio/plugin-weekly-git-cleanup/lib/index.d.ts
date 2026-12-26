import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-weekly-git-cleanup";
/** Schedule owns the task; sessionController supplies the first Session's creation provider. */
export declare const inject: string[];
/**
 * Ensure the one weekly Automation task exists, keep its packaged prompt
 * current, and couple pause/delete cleanup to live plugin disable/removal.
 */
export declare function apply(ctx: Context, rawConfig?: Config): void;
