import type { Context } from '@deepseek-ai/cordis';
import { type ContextSyncMonitor } from './explore-sync.js';
import { OpenSpecRuntimeManager } from './runtime.js';
/**
 * OpenSpec plugin: manages a verified standalone OpenSpec CLI in a private
 * cache and exposes its selected executable to the retained right-sidebar panel
 * and to newly launched DSH children. The plugin also provides the official
 * upstream OpenSpec skills as on-demand catalog entries, materialized from
 * the selected managed CLI and refreshed automatically when the runtime
 * selection changes; the task-lifecycle skills carry plugin-owned delivery
 * guidance, `openspec-explore` carries the explore handoff, and a short
 * always-on change-delegation section points at that guidance.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-openspec";
/** Row configuration; `alwaysOn: false` hides the change-delegation section. */
interface BundleConfig {
    autoInstall?: boolean;
    cacheDir?: string;
    executable?: string;
    updateIntervalHours?: number;
    alwaysOn?: boolean;
}
/** Register the private runtime and retained panel routes. */
export declare function apply(ctx: Context, config?: BundleConfig): void;
/**
 * Read-only fetch routes the Client panel asks for the session
 * workspace's OpenSpec data. They live under `/api` so the carrier-neutral
 * `connection.fetch` registry serves them: the Web carrier through the `/api`
 * bridge and the desktop shell carrier through its directly dispatched Fetch
 * handler.
 */
export declare const CHANGES_ROUTE = "/api/plugins/dsh-studio-openspec/changes";
/** Read-only rulebook and current runtime summary shown on the plugin settings page. */
export declare const RULES_ROUTE = "/api/plugins/dsh-studio-openspec/rules";
/** One change's artifact bodies and progress, addressed by its CLI-reported name. */
export declare const CHANGE_DETAIL_ROUTE = "/api/plugins/dsh-studio-openspec/change";
/** The capability inventory, or one capability's spec body when `id` is given. */
export declare const SPECS_ROUTE = "/api/plugins/dsh-studio-openspec/specs";
/**
 * The one authorized write: archive a completed change after the user clicked
 * `Archive`. The click is the confirmation; the body names the live session and
 * the change, never a path.
 */
export declare const ARCHIVE_ROUTE = "/api/plugins/dsh-studio-openspec/archive";
/** Canonical path of one confirmed workspace; aliases of one directory share reads. */
export declare function canonicalWorkspace(workspace: string): string;
/**
 * An opaque, stable identity of one confirmed workspace. The client keys its
 * page memory by it, so two sessions of the same directory can share a paint
 * without either supplying a path.
 */
export declare function workspaceIdentity(workspace: string): string;
/**
 * Register the read-only rulebook route without requiring an OpenSpec runtime
 * or a live session. The settings page must still explain the managed rules
 * while installation is pending or unavailable.
 */
export declare function registerRulebookRoute(ctx: Context, runtime: OpenSpecRuntimeManager, guidance: string): void;
/**
 * Register the OpenSpec routes when the Host services exist.
 *
 * The plain Web profile provides `connection`, `agents`, and
 * `workingDirectory` after this row mounts, so an absent probe waits through
 * cordis `inject` instead of silently registering nothing; the child context
 * owns the registrations. A host without `inject` (or an older host without
 * `connection.fetch`) keeps the runtime manager and registers no routes.
 */
export declare function registerChangeRoute(ctx: Context, runtime: OpenSpecRuntimeManager, contextStatus: ContextSyncMonitor): void;
export {};
