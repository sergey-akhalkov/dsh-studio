/**
 * Dependencies Host entry: local repository settings status, task
 * reconciliation, run admission/finish, maintenance journal, incidents, and
 * lifecycle cleanup. The Host never calls a forge directly.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type HostOptions } from './runtime.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-dependencies";
/** Optional services are looked up dynamically so status works without Schedule. */
export declare const inject: readonly string[];
export type { Config as DependenciesConfig } from './config.js';
export { Config } from './config.js';
export type { HostOptions } from './runtime.js';
export { createDependenciesHost, DependenciesRuntime } from './runtime.js';
export { DEPENDENCIES_STATUS_ROUTE } from './status-route.js';
/**
 * Register the read-only status route, the Host tools, and the task lifecycle.
 * Shutdown and HMR replacement leave tasks untouched; live row disable pauses
 * owned tasks and bundle removal deletes them without touching user tasks.
 */
export declare function apply(ctx: Context, rawConfig?: unknown, options?: HostOptions): void;
