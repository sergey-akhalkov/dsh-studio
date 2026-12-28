import type { Context } from '@deepseek-ai/cordis';
import { type RootLifecycleContext } from './schedule.js';
/** Companion-row module identity, distinct from the worker row that owns the Config schema. */
export declare const name = "@dsh-studio/plugin-weekly-git-cleanup/lifecycle";
export declare const inject: string[];
export declare function rootLifecycleContext(ctx: Context): RootLifecycleContext | undefined;
export declare function bindingFileFor(ctx: Context): string;
/** Always-active companion: owns Loader observation, grace timers, and pending removals. */
export declare function applyLifecycleOwner(ctx: Context): void;
export declare function apply(ctx: Context): void;
