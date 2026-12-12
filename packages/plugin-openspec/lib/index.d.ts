import type { Context } from '@deepseek-ai/cordis';
/**
 * OpenSpec plugin: registers the six generated core skills from a pinned
 * upstream release as on-demand catalog entries in the profile's global skill
 * layer, plus one short always-on change-delegation rule read from a
 * plugin-owned asset. The skill bodies load from the vendored assets only when
 * invoked.
 *
 * The OpenSpec CLI is a machine prerequisite, not a bundle dependency: this
 * module never installs, downloads, or fetches it. The Web-only change-list
 * route runs the documented CLI on demand for the `/openspec-apply` picker;
 * the adapter note carried by every loaded skill states the prerequisite and
 * the project-local root/cleanup rules at the point of use, the task-lifecycle
 * skills also carry the plugin-owned task-lane guidance, and `openspec-explore`
 * carries the plugin-owned explore-handoff guidance.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-openspec";
/** Services both registrations depend on. */
export declare const inject: string[];
/** Refuse a lock that no longer contains every skill the guidance targets. */
export declare function assertGuidanceTargets(skills: ReadonlyArray<{
    name: string;
}>): void;
/** Row configuration; only an explicit false hides the always-on rule. */
interface BundleConfig {
    alwaysOn?: boolean;
}
/** Register the pinned skill set and the change-delegation rule from the committed assets. */
export declare function apply(ctx: Context, config?: BundleConfig): void;
/**
 * Read-only fetch routes the Client picker and panel ask for the session
 * workspace's OpenSpec data. They live under `/api` so the carrier-neutral
 * `connection.fetch` registry serves them: the Web carrier through the `/api`
 * bridge and the desktop shell carrier through its directly dispatched Fetch
 * handler.
 */
export declare const CHANGES_ROUTE = "/api/plugins/dsh-studio-openspec/changes";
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
 * Register the OpenSpec routes when the Host services exist.
 *
 * The plain Web profile provides `connection`, `agents`, and
 * `workingDirectory` after this row mounts, so an absent probe waits through
 * cordis `inject` instead of silently registering nothing; the child context
 * owns the registrations. A host without `inject` (or an older host without
 * `connection.fetch`) keeps the six skills and registers nothing.
 */
export declare function registerChangeRoute(ctx: Context): void;
export {};
