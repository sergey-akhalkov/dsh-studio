import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { assertReportedCapability, capabilitySpecVersion, limitConcurrency, listWorkspaceCapabilityRows, readCapabilityOverview, readWorkspaceCapability, readWorkspaceCapabilityExtra, readWorkspaceCapabilityHeader, readWorkspaceChange, readWorkspaceChangeBodies, readWorkspaceChangeCommit, readWorkspaceChangeDeltas, readWorkspaceChangeExtra, readWorkspaceChangeHeader, readWorkspaceChangeTasks, UnreportedItemError, unreportedArchivedChangeMessage, unreportedChangeMessage, } from './change-detail.js';
import { archiveWorkspaceChange, changePhase, enrichActiveChanges, enrichArchivedChanges, listWorkspaceCapabilities, listWorkspaceChanges, NO_LOCAL_ROOT_MESSAGE, readActiveWorkspaceRows, readWorkspaceChangeRows, scanArchiveProducers, } from './change-list.js';
import { currentOpenSpecCli, invalidateOpenSpecCli, withOpenSpecCli } from './cli-context.js';
import { readDeliveryFact } from './delivery-record.js';
import { loadExploreContextGuidance } from './explore-guidance.js';
import { readArchivedCanonicalAdmission, readArchivedIntegrationAdmission, readIntegrationAdmission, resolveEffectiveReviewState, } from './review-admission.js';
import { createFileOverlayStorage, ReviewGate } from './review-gate.js';
import { buildReviewerSettingsView, normalizeReviewerPreferences, REVIEWER_PROVIDERS, REVIEWER_TOOLS, } from './reviewers.js';
import { buildOpenSpecRulebook } from './rulebook.js';
import { OpenSpecRuntimeError, OpenSpecRuntimeManager } from './runtime.js';
import { registerOpenSpecSkills } from './skills.js';
import { observeWorkflowAvailability } from './workflows.js';
import { readStable, WorkspaceReads, } from './workspace-reads.js';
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
export const name = '@dsh-studio/plugin-openspec';
/** Re-export the Cordis config schema consumed by the Plugins page form. */
export { Config } from './config.js';
/** Register the private runtime and retained panel routes. */
export function apply(ctx, config = {}) {
    const log = (message) => {
        ctx.logger?.warn(message);
    };
    const runtime = new OpenSpecRuntimeManager({
        ...(config.autoInstall === undefined ? {} : { autoInstall: config.autoInstall }),
        ...(config.cacheDir === undefined ? {} : { cacheDir: config.cacheDir }),
        ...(config.executable === undefined ? {} : { executable: config.executable }),
        ...(config.updateIntervalHours === undefined
            ? {}
            : { updateIntervalHours: config.updateIntervalHours }),
        log,
    });
    const skills = registerOpenSpecSkills(ctx, runtime, log, {
        ...(config.alwaysOn === undefined ? {} : { alwaysOn: config.alwaysOn }),
        reviewers: () => config.reviewers,
    });
    let guidance = '';
    try {
        guidance = loadExploreContextGuidance();
    }
    catch (error) {
        log(`OpenSpec Explore context guidance was not registered: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (typeof ctx.provide === 'function') {
        try {
            ctx.provide('openspecRuntime', { status: () => runtime.status() });
        }
        catch {
            // Another generation already owns the optional observation service.
        }
    }
    registerRulebookRoute(ctx, runtime, guidance, () => config.reviewers);
    const reviewGate = new ReviewGate({
        workspaceOf: (sessionId) => {
            const agents = ctx.get('agents');
            const workingDirectory = ctx.get('workingDirectory');
            try {
                const session = agents?.get?.(sessionId)?.session;
                return session === undefined ? undefined : workingDirectory?.get?.(session);
            }
            catch {
                return undefined;
            }
        },
        isReviewerCallable: (sessionId, tool) => {
            try {
                const agents = ctx.get('agents');
                const agent = agents?.get?.(sessionId);
                const tools = ctx.get('tools');
                return agent !== undefined && tools?.get?.(tool, agent) !== undefined;
            }
            catch {
                return false;
            }
        },
        reviewerPreference: () => {
            try {
                return normalizeReviewerPreferences(config.reviewers).spec;
            }
            catch {
                return 'codex';
            }
        },
        overlayStorage: createFileOverlayStorage(join(runtime.config?.cacheDir ?? join(tmpdir(), 'dsh-openspec-cache'), 'review-overlays.json')),
    });
    registerChangeRoute(ctx, runtime, (name, archivedName, workspace) => reviewGate.archiveChange(name, archivedName, workspace), reviewGate);
    const agentsService = () => ctx.get('agents');
    const rebuildExisting = () => {
        try {
            const agents = agentsService()?.list?.();
            if (agents !== undefined)
                reviewGate.rebuildFromAgents(agents);
        }
        catch {
            // Session discovery is best-effort; new agents still rebuild on creation.
        }
    };
    rebuildExisting();
    const injectable = ctx;
    if (typeof injectable.inject === 'function')
        injectable.inject(['agents'], rebuildExisting);
    const on = ctx.on?.bind(ctx);
    if (on !== undefined) {
        const disposers = [];
        const listen = (event, listener) => {
            const dispose = on(event, listener);
            if (typeof dispose === 'function')
                disposers.push(dispose);
        };
        listen('agent/pre-step', async (...args) => {
            const [payload, next] = args;
            reviewGate.observePreStep(payload);
            return next();
        });
        listen('agent/created', async (...args) => {
            const [payload] = args;
            if (payload.agent.session?.header?.origin !== 'subagent') {
                reviewGate.rebuildFromSession(payload.agent);
            }
        });
        listen('agent/disposed', (...args) => {
            const [payload] = args;
            reviewGate.forgetAgent(payload.agent.id);
        });
        listen('subagent/start', (...args) => {
            const [info] = args;
            let label;
            let name;
            try {
                const agents = agentsService();
                for (const raw of agents?.get?.(info.id)?.session?.snapshotEvents?.() ?? []) {
                    const event = raw;
                    if (event.type === 'subagent/descriptor' && typeof event.data?.label === 'string') {
                        label = event.data.label;
                    }
                }
                for (const raw of agents?.get?.(info.parentSessionId)?.session?.snapshotEvents?.() ?? []) {
                    const event = raw;
                    if (event.type === 'subagent/catalog' && event.data?.childId === info.id) {
                        if (typeof event.data.label === 'string')
                            label = event.data.label;
                        if (typeof event.data.name === 'string')
                            name = event.data.name;
                    }
                }
            }
            catch {
                // Label matching falls back to provider identity when session facts are unreadable.
            }
            reviewGate.observeSubagentStart({
                ...info,
                ...(label === undefined ? {} : { label }),
                ...(name === undefined ? {} : { name }),
            });
        });
        listen('subagent/end', async (...args) => {
            const [info] = args;
            await reviewGate.observeSubagentEnd(info);
        });
        listen('tools/pre-execute', async (...args) => {
            const [exec, next] = args;
            return reviewGate.preTool(exec, next);
        });
        listen('tools/result', async (...args) => {
            const [exec, result] = args;
            await reviewGate.observeToolResult(exec, result);
        });
        listen('llm/stream', (...args) => {
            const [options, next] = args;
            return reviewGate.stream(options, next);
        });
        listen('agent/turn-stopping', async (...args) => {
            const [payload] = args;
            await reviewGate.onTurnStopping(payload.agent);
        });
        ctx.effect(() => () => {
            for (const dispose of disposers.splice(0)) {
                try {
                    dispose();
                }
                catch {
                    // An already detached listener is harmless during unload.
                }
            }
        });
    }
    ctx.effect(() => () => reviewGate.dispose());
    ctx.effect(() => {
        const stopSkills = runtime.onChange(() => {
            const selection = runtime.selectionNow();
            if (selection !== undefined)
                void skills.sync(selection);
        });
        void runtime.start().then(() => {
            const selection = runtime.selectionNow();
            if (selection !== undefined)
                return skills.sync(selection);
            return undefined;
        });
        const timer = setInterval(() => {
            void runtime.refresh();
        }, runtime.status().updateIntervalHours * 60 * 60 * 1000);
        timer.unref();
        return () => {
            stopSkills();
            clearInterval(timer);
            runtime.dispose();
            skills.dispose();
        };
    });
}
/**
 * Read-only fetch routes the Client panel asks for the session
 * workspace's OpenSpec data. They live under `/api` so the carrier-neutral
 * `connection.fetch` registry serves them: the Web carrier through the `/api`
 * bridge and the desktop shell carrier through its directly dispatched Fetch
 * handler.
 */
export const CHANGES_ROUTE = '/api/plugins/dsh-studio-openspec/changes';
/** Read-only rulebook and current runtime summary shown on the plugin settings page. */
export const RULES_ROUTE = '/api/plugins/dsh-studio-openspec/rules';
/** One change's artifact bodies and progress, addressed by its CLI-reported name. */
export const CHANGE_DETAIL_ROUTE = '/api/plugins/dsh-studio-openspec/change';
/** The capability inventory, or one capability's spec body when `id` is given. */
export const SPECS_ROUTE = '/api/plugins/dsh-studio-openspec/specs';
/**
 * The one authorized write: archive a completed change after the user clicked
 * `Archive`. The click is the confirmation; the body names the live session and
 * the change, never a path.
 */
export const ARCHIVE_ROUTE = '/api/plugins/dsh-studio-openspec/archive';
/** The artifact kinds a change detail can carry before its other bodies arrive. */
const CHANGE_ARTIFACTS = ['proposal', 'design', 'specs', 'tasks'];
/** Whether a request's artifact selector names one real artifact. */
function isChangeArtifact(value) {
    return CHANGE_ARTIFACTS.includes(value);
}
/** The named reads a change detail can perform after its first paint. */
const CHANGE_PARTS = ['bodies', 'deltas', 'tasks', 'commit', 'progress'];
/** Most successful CLI overview fallbacks one host context retains. */
const OVERVIEW_RETAIN_MAX = 64;
/** Whether a request's part selector names one named read. */
function isChangePart(value) {
    return CHANGE_PARTS.includes(value);
}
function changeRouteServices(ctx) {
    const connection = ctx.get('connection');
    const fetch = connection?.fetch;
    const agents = ctx.get('agents');
    const workingDirectory = ctx.get('workingDirectory');
    if (fetch === undefined ||
        typeof fetch.register !== 'function' ||
        agents === undefined ||
        workingDirectory === undefined) {
        return undefined;
    }
    return { connection: { fetch }, agents, workingDirectory };
}
function jsonResponse(status, body) {
    return Response.json(body, { status });
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** The readable 500 body a failed read returns. */
function errorResponse(error, fallback) {
    return jsonResponse(500, {
        error: error instanceof Error ? error.message : fallback,
    });
}
/** The 400 for an item the CLI did not report, otherwise the readable 500. */
function readErrorResponse(error, fallback) {
    if (error instanceof UnreportedItemError) {
        return jsonResponse(400, { error: error.message, code: 'absent' });
    }
    return errorResponse(error, fallback);
}
async function attachRuntimeMetadata(response, runtime, ctx) {
    if (!(response.headers.get('content-type') ?? '').includes('application/json'))
        return response;
    try {
        const body = await response.clone().json();
        if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
            const record = body;
            const workspace = typeof record.workspace === 'string' ? record.workspace : undefined;
            return jsonResponse(response.status, {
                ...record,
                runtime: runtime.status(),
                ...(workspace === undefined
                    ? {}
                    : { workflows: await observeWorkflowAvailability(ctx, workspace) }),
            });
        }
    }
    catch {
        // Keep the route's original body when it is not a JSON object.
    }
    return response;
}
async function withRuntime(runtime, ctx, run) {
    let selection = runtime.selectionNow();
    if (selection === undefined) {
        try {
            selection = await runtime.acquire();
        }
        catch (error) {
            return jsonResponse(503, {
                error: error instanceof Error ? error.message : 'No usable OpenSpec runtime is available.',
                code: 'runtime',
                phase: error instanceof OpenSpecRuntimeError ? error.phase : 'unavailable',
                runtime: runtime.status(),
            });
        }
    }
    try {
        const response = await withOpenSpecCli(selection, run);
        return await attachRuntimeMetadata(response, runtime, ctx);
    }
    catch (error) {
        return jsonResponse(500, {
            error: error instanceof Error ? error.message : String(error),
            runtime: runtime.status(),
        });
    }
}
/**
 * Resolve one live session id to its workspace. A returned `Response` is the
 * refusal; the workspace always comes from the session, never from request
 * text other than the session id.
 */
function liveWorkspace(services, sessionId) {
    if (sessionId === null || sessionId === '') {
        return {
            response: jsonResponse(400, { error: 'A session id is required.', code: 'session' }),
        };
    }
    const agent = services.agents.get(sessionId);
    if (agent === undefined) {
        return {
            response: jsonResponse(400, {
                error: 'The session is not live in this host.',
                code: 'session',
            }),
        };
    }
    return { workspace: services.workingDirectory.get(agent.session), session: sessionId };
}
function sessionWorkspace(services, request) {
    return liveWorkspace(services, new URL(request.url).searchParams.get('session'));
}
/** A bounded one-line reason, never the whole request body. */
function boundedReason(text) {
    return text.length > 500 ? `${text.slice(0, 499)}…` : text;
}
/** Canonical path of one confirmed workspace; aliases of one directory share reads. */
export function canonicalWorkspace(workspace) {
    try {
        return realpathSync.native(workspace);
    }
    catch {
        return resolve(workspace);
    }
}
/**
 * An opaque, stable identity of one confirmed workspace. The client keys its
 * page memory by it, so two sessions of the same directory can share a paint
 * without either supplying a path.
 */
export function workspaceIdentity(workspace) {
    return createHash('sha256').update(workspace).digest('hex').slice(0, 16);
}
/**
 * Resolve the live session's workspace, canonicalize it, and confirm its own
 * local `openspec/` root before any shared read can answer. A session that is
 * not live, and a workspace whose root is missing, never reach shared data.
 */
function readWorkspaceOf(services, request, allowWorkspaceParam = false) {
    const params = new URL(request.url).searchParams;
    const sessionId = params.get('session');
    if (allowWorkspaceParam && (sessionId === null || sessionId === '')) {
        const explicit = params.get('workspace');
        if (explicit !== null && explicit.trim() !== '') {
            if (!isAbsolute(explicit)) {
                return {
                    response: jsonResponse(400, {
                        error: 'The workspace path must be absolute.',
                        code: 'workspace',
                    }),
                };
            }
            const workspace = canonicalWorkspace(explicit);
            let live = false;
            try {
                for (const agent of services.agents.list?.() ?? []) {
                    if (agent.session === undefined)
                        continue;
                    try {
                        if (canonicalWorkspace(services.workingDirectory.get(agent.session)) === workspace) {
                            live = true;
                            break;
                        }
                    }
                    catch {
                        // Ignore a session whose workspace cannot be resolved.
                    }
                }
            }
            catch {
                live = false;
            }
            if (!live) {
                return {
                    response: jsonResponse(403, {
                        error: 'The workspace is not open in a live session of this host.',
                        code: 'workspace',
                    }),
                };
            }
            try {
                if (statSync(join(workspace, 'openspec')).isDirectory())
                    return { workspace };
            }
            catch {
                // Fall through to the no-root refusal.
            }
            return { response: jsonResponse(500, { error: NO_LOCAL_ROOT_MESSAGE, code: 'root' }) };
        }
    }
    const resolved = sessionWorkspace(services, request);
    if ('response' in resolved)
        return resolved;
    const workspace = canonicalWorkspace(resolved.workspace);
    try {
        if (statSync(join(workspace, 'openspec')).isDirectory())
            return { workspace };
    }
    catch {
        // The root is missing or unreadable; the shared stores must not answer.
    }
    return { response: jsonResponse(500, { error: NO_LOCAL_ROOT_MESSAGE, code: 'root' }) };
}
/** The current-version CLI membership rows of one workspace, shared by list and detail. */
function workspaceMembership(reads, workspace, fresh = false) {
    return reads.read(workspace, 'rows', () => readWorkspaceChangeRows(workspace), { fresh });
}
/** The active-only membership in the shape a change detail validates against. */
function workspaceActiveMembership(reads, workspace, fresh = false) {
    return workspaceActiveRows(reads, workspace, fresh).then((read) => ({
        version: read.version,
        value: { changes: read.value, archived: [] },
    }));
}
/** The current-version capability inventory, shared by the list and the Specs view. */
function workspaceCapabilities(reads, workspace, fresh = false) {
    return reads.read(workspace, 'capabilities', () => listWorkspaceCapabilities(workspace), {
        fresh,
    });
}
/** The current-version active-only CLI rows of one workspace. */
function workspaceActiveRows(reads, workspace, fresh = false) {
    return reads.read(workspace, 'activeRows', () => readActiveWorkspaceRows(workspace), { fresh });
}
/** The archive producer index, deferred until a Specs or history read needs it. */
function workspaceProducers(reads, workspace, fresh = false) {
    return reads.read(workspace, 'producers', () => Promise.resolve().then(() => scanArchiveProducers(workspace)), { fresh });
}
/**
 * One shared route read. The request's `fresh=1` forces verification even when
 * a current value is retained, and a request that displays the workspace's
 * current version and observed a write advances that version first, so no
 * in-flight read from before the write can publish. A request whose displayed
 * version is older than the current one already has a post-write read in hand:
 * it joins that version instead of starting another CLI run.
 */
function routeRead(reads, workspace, request, name, run, keep = [], bypassCache = false) {
    if (bypassCache) {
        const params = new URL(request.url).searchParams;
        const fresh = params.get('fresh') === '1';
        const observe = params.get('observe');
        let freshRun = false;
        if (fresh && observe !== null) {
            if (reads.applyObservation(workspace, observe)) {
                reads.invalidate(workspace, keep);
                freshRun = true;
            }
        }
        else {
            freshRun = forcedReadReconciles(reads, workspace, request);
            if (freshRun)
                reads.invalidate(workspace, keep);
        }
        return readStable(reads, workspace, run, freshRun);
    }
    const params = new URL(request.url).searchParams;
    const fresh = params.get('fresh') === '1';
    const observe = params.get('observe');
    if (fresh && observe !== null) {
        if (reads.applyObservation(workspace, observe)) {
            // A newly observed save advances the version even while an earlier read
            // is still running, so that obsolete completion cannot publish.
            reads.invalidate(workspace, keep);
            return reads.read(workspace, name, () => run(true), {
                fresh: true,
                retry: () => run(false),
            });
        }
        // Another session's notification of the same save joins the current
        // post-write read instead of advancing the version a second time.
        return reads.read(workspace, name, () => run(false), {
            fresh: false,
            retry: () => run(false),
        });
    }
    const reconcile = forcedReadReconciles(reads, workspace, request);
    if (reconcile)
        reads.invalidate(workspace, keep);
    return reads.read(workspace, name, () => run(reconcile), {
        fresh: reconcile,
        retry: () => run(false),
    });
}
/**
 * Whether one opaque observation batch reports a vanished file. A save batch
 * may reuse last-confirmed membership only while every observed file is still
 * present; a disappearance must be confirmed against the current family list.
 */
function observationHasAbsence(token) {
    return token.split('\n').some((part) => {
        const at = part.lastIndexOf('@');
        if (at < 0)
            return false;
        const observed = part.slice(at + 1);
        return observed === 'absent' || observed.startsWith('absent:');
    });
}
/**
 * Whether a request forces the source check at the workspace's current version.
 * A fresh request without a displayed version, or displaying the current one,
 * reconciles once; a request displaying an older version joins current work.
 */
function forcedReadReconciles(reads, workspace, request) {
    const params = new URL(request.url).searchParams;
    if (params.get('fresh') !== '1')
        return false;
    const observed = params.get('version');
    return observed === null || observed === String(reads.versionOf(workspace));
}
/**
 * Execute one save-triggered known-file preview without retaining its result in
 * the shared route cache. Its value may be produced from last-confirmed
 * membership before the replacement CLI read settles; caching it would let a
 * later ordinary request bypass the negative membership confirmation.
 */
async function previewRead(reads, workspace, request, keep, name, changeName, archived, run) {
    const observe = new URL(request.url).searchParams.get('observe');
    if (observe !== null && reads.applyObservation(workspace, observe)) {
        reads.invalidate(workspace, keep);
    }
    const excluded = () => {
        if (archived) {
            const rows = reads.lastConfirmed(workspace, 'rows');
            return rows !== undefined && !rows.archived.some((row) => row.name === changeName);
        }
        const active = reads.lastConfirmed(workspace, 'activeRows') ??
            reads.lastConfirmed(workspace, 'rows')?.changes;
        return active !== undefined && !active.some((row) => row.name === changeName);
    };
    const refuse = () => {
        throw new UnreportedItemError(archived ? unreportedArchivedChangeMessage(changeName) : unreportedChangeMessage(changeName));
    };
    if (excluded())
        refuse();
    const result = await reads.preview(workspace, name, run);
    if (excluded())
        refuse();
    return result;
}
/** The additive response fields every read route carries. */
function readResponse(workspace, version) {
    return { workspace: workspaceIdentity(workspace), version };
}
/**
 * Register the workspace-scoped OpenSpec routes on the Host's fetch registry:
 * the change list (now carrying artifact presence), one change's
 * artifacts, the capability inventory or one spec body, and the one authorized
 * write — archiving a completed change after its user-clicked authorization.
 * Every request carries a session id and at most an item name; the workspace
 * comes from that live session, never from the request. The carrier admits each
 * request (origin/cookie fence) before dispatching to these handlers. A
 * repeated read inside the snapshot window is answered from the last successful
 * response; `fresh=1` bypasses it, and a completed archive drops it. Each
 * registration is an effect, so disposal removes the routes with the context
 * that owns them.
 */
function registerRoutes(ctx, runtime, onArchived, reviewGate) {
    const services = changeRouteServices(ctx);
    if (services === undefined)
        return;
    const reads = new WorkspaceReads();
    const requestSession = (request) => new URL(request.url).searchParams.get('session');
    const hostReviewerAvailable = () => {
        try {
            const registry = ctx.get('tools');
            if (registry?.get === undefined)
                return false;
            return Object.values(REVIEWER_TOOLS).some((tool) => registry.get?.(tool) !== undefined);
        }
        catch {
            return false;
        }
    };
    const reviewOf = (workspace, request) => {
        const sessionId = requestSession(request);
        if (reviewGate === undefined)
            return undefined;
        if (sessionId === null || sessionId === '') {
            return async (_workspace, change, archived) => {
                if (archived)
                    return undefined;
                const canonical = await reviewGate.admission(workspace, change);
                return {
                    canonical,
                    effective: canonical.state,
                    callableReviewer: null,
                    sessionAvailable: false,
                    hostAvailable: hostReviewerAvailable(),
                };
            };
        }
        return async (_workspace, change, archived) => {
            if (archived)
                return undefined;
            const canonical = await reviewGate.admission(workspace, change);
            const overlay = reviewGate.reviewOverlay(sessionId, change, canonical);
            const callable = reviewGate.callableReviewer(sessionId);
            return {
                canonical,
                ...(overlay === undefined ? {} : { overlay }),
                effective: resolveEffectiveReviewState(canonical.state, overlay),
                callableReviewer: callable,
                sessionAvailable: callable !== null,
                hostAvailable: hostReviewerAvailable(),
            };
        };
    };
    // One overview fallback at a time per capability; the bounded wrapper keeps an
    // inventory with many purpose-less specs from spawning one CLI per row at once.
    // A successful overview is cached by the spec file's own version, outside the
    // workspace version, so an unrelated write neither clears it nor reruns it.
    const overviewLimit = limitConcurrency(4);
    const overviews = new Map();
    const overviewOf = (workspace, id) => Promise.resolve()
        .then(() => {
        const generation = currentOpenSpecCli()?.generation ?? 0;
        return { generation, version: capabilitySpecVersion(workspace, id) };
    })
        .then(({ generation, version }) => {
        const key = `${workspace}\u0000${generation}\u0000${id}`;
        const cached = overviews.get(key);
        if (cached !== undefined && cached.version === version)
            return cached.value;
        return overviewLimit(() => readCapabilityOverview(workspace, id)).then((value) => {
            // Only a success that still describes the file may be retained.
            if (capabilitySpecVersion(workspace, id) === version) {
                overviews.set(key, { version, value });
                while (overviews.size > OVERVIEW_RETAIN_MAX) {
                    const oldest = overviews.keys().next().value;
                    if (oldest === undefined)
                        break;
                    overviews.delete(oldest);
                }
            }
            return value;
        });
    });
    const subscribe = () => runtime.onChange(() => {
        invalidateOpenSpecCli();
        reads.invalidateAll();
        overviews.clear();
    });
    if (typeof ctx.effect === 'function')
        ctx.effect(subscribe);
    else
        subscribe();
    const routeHandlers = [
        {
            path: CHANGES_ROUTE,
            methods: ['GET', 'POST'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = readWorkspaceOf(services, request, request.method === 'GET');
                if ('response' in resolved)
                    return resolved.response;
                const workspace = resolved.workspace;
                if (request.method === 'POST') {
                    if (reviewGate === undefined) {
                        return jsonResponse(503, { error: 'Review gate is unavailable.' });
                    }
                    let body;
                    try {
                        body = await request.json();
                    }
                    catch {
                        return jsonResponse(400, { error: 'A review action body is required.' });
                    }
                    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
                        return jsonResponse(400, { error: 'A review action body is required.' });
                    }
                    const record = body;
                    const name = typeof record.name === 'string' ? record.name : '';
                    const action = record.action;
                    if (!/^[a-z0-9][a-z0-9-]*$/u.test(name)) {
                        return jsonResponse(400, { error: 'A change name is required.' });
                    }
                    if (action !== 'cancel-review' &&
                        action !== 'discuss-draft' &&
                        action !== 'retry-review') {
                        return jsonResponse(400, { error: 'The requested review action is not known.' });
                    }
                    const sessionId = requestSession(request);
                    if (sessionId === null || sessionId === '') {
                        return jsonResponse(400, { error: 'A session id is required.' });
                    }
                    if (action === 'cancel-review') {
                        const childId = reviewGate.activeReviewer(sessionId);
                        if (childId !== undefined) {
                            const child = services.agents.get(childId);
                            try {
                                child?.cancel?.({ kind: 'user' }, { keepInbox: true });
                            }
                            catch {
                                // The reviewer child may already have settled.
                            }
                        }
                    }
                    const overlay = reviewGate.transition(sessionId, action, name);
                    if (overlay === undefined) {
                        return jsonResponse(409, { error: 'The review action is not available in this state.' });
                    }
                    return jsonResponse(200, { ok: true, overlay });
                }
                const params = new URL(request.url).searchParams;
                if (params.get('life') === '1') {
                    const sessionId = requestSession(request);
                    if (sessionId === null || sessionId === '') {
                        return jsonResponse(400, { error: 'A session id is required.' });
                    }
                    if (reviewGate === undefined) {
                        return jsonResponse(503, { error: 'Review gate is unavailable.' });
                    }
                    try {
                        const result = await readStable(reads, workspace, async (fresh) => {
                            reviewGate.reconcileSession(sessionId, workspace);
                            const state = reviewGate.sessionState(sessionId);
                            let change;
                            let integration;
                            let delivery;
                            const boundChange = state.binding?.change;
                            if (boundChange !== undefined) {
                                const active = await workspaceActiveRows(reads, workspace, fresh);
                                const row = active.value.find((entry) => entry.name === boundChange);
                                if (row !== undefined) {
                                    const [enriched] = await enrichActiveChanges(workspace, [row], {
                                        reviewOf: reviewOf(workspace, request),
                                    });
                                    change = enriched;
                                    delivery = enriched?.delivery;
                                    integration = await readIntegrationAdmission(workspace, boundChange);
                                }
                            }
                            if (boundChange === undefined && state.archivedChange !== undefined) {
                                const archivedName = state.archivedChange;
                                const archivedDelivery = await readDeliveryFact(workspace, archivedName, archivedName);
                                delivery = archivedDelivery;
                                const membership = await workspaceMembership(reads, workspace, fresh);
                                const archivedRow = membership.value.archived.find((entry) => entry.name === archivedName);
                                if (archivedRow !== undefined) {
                                    const [enriched] = await enrichArchivedChanges(workspace, [archivedRow]);
                                    if (enriched !== undefined) {
                                        const baseName = archivedName.replace(/^\d{4}-\d{2}-\d{2}-/u, '');
                                        const canonical = await readArchivedCanonicalAdmission(workspace, archivedName, baseName);
                                        change = {
                                            ...enriched,
                                            delivery: archivedDelivery,
                                            review: {
                                                canonical,
                                                effective: canonical.state,
                                                callableReviewer: null,
                                                sessionAvailable: false,
                                                hostAvailable: hostReviewerAvailable(),
                                            },
                                        };
                                        integration = await readArchivedIntegrationAdmission(workspace, archivedName, baseName);
                                    }
                                }
                            }
                            return {
                                specFlow: state.specFlow,
                                ...(state.mode === undefined ? {} : { mode: state.mode }),
                                ...(state.binding === undefined ? {} : { binding: state.binding }),
                                ...(state.archivedChange === undefined
                                    ? {}
                                    : { archivedChange: state.archivedChange }),
                                archived: state.archivedChange !== undefined && state.binding?.change === undefined,
                                ...(change === undefined ? {} : { change }),
                                ...(integration === undefined ? {} : { integration }),
                                ...(delivery === undefined ? {} : { delivery }),
                            };
                        }, params.get('fresh') === '1');
                        return jsonResponse(200, {
                            session: result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    catch (error) {
                        return errorResponse(error, 'The OpenSpec life line could not be read.');
                    }
                }
                const rowName = params.get('row');
                if (rowName !== null) {
                    // One affected row after a save: the CLI-confirmed name gates the
                    // read and only that row's files are enriched.
                    try {
                        const result = await routeRead(reads, workspace, request, `row:${rowName}`, async (fresh) => {
                            const rows = await workspaceActiveRows(reads, workspace, fresh);
                            const row = rows.value.find((entry) => entry.name === rowName);
                            if (row === undefined)
                                return { row: null, removed: true };
                            const [enriched] = await enrichActiveChanges(workspace, [row], {
                                reviewOf: reviewOf(workspace, request),
                            });
                            return { row: enriched ?? null };
                        }, 
                        // One active row's files changed; the archive tree and accepted
                        // capabilities did not, so those retained reads stay valid.
                        ['producers', 'capabilities'], reviewGate !== undefined);
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    catch (error) {
                        return errorResponse(error, 'The change row could not be read.');
                    }
                }
                const mode = params.get('active') === '1'
                    ? 'active'
                    : params.get('preview') === '1'
                        ? 'preview'
                        : params.get('totals') === '1'
                            ? 'totals'
                            : params.get('archive') === '1'
                                ? 'archive'
                                : 'full';
                try {
                    if (mode === 'full') {
                        const result = await routeRead(reads, workspace, request, 'changes', async (fresh) => {
                            const rows = workspaceMembership(reads, workspace, fresh).then((read) => read.value);
                            const capabilities = workspaceCapabilities(reads, workspace, fresh).then((read) => read.value);
                            return listWorkspaceChanges(workspace, {
                                rows,
                                capabilities,
                                reviewOf: reviewOf(workspace, request),
                            });
                        }, [], reviewGate !== undefined);
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    const totalsSegment = params.get('segment');
                    const result = await routeRead(reads, workspace, request, mode === 'totals' ? `changes:totals:${totalsSegment ?? 'all'}` : `changes:${mode}`, async (fresh) => {
                        if (mode === 'totals') {
                            // Each family is counted by its own read, so one failing
                            // inventory leaves the other total usable.
                            const segment = totalsSegment;
                            if (segment === 'archive') {
                                const rows = await workspaceMembership(reads, workspace, fresh);
                                return { counts: { archived: rows.value.archived.length }, pending: [] };
                            }
                            if (segment === 'specs') {
                                const capabilities = await workspaceCapabilities(reads, workspace, fresh);
                                return { counts: { capabilities: capabilities.value.length }, pending: [] };
                            }
                            const [rows, capabilities] = await Promise.all([
                                workspaceMembership(reads, workspace, fresh),
                                workspaceCapabilities(reads, workspace, fresh),
                            ]);
                            return {
                                counts: {
                                    active: rows.value.changes.length,
                                    archived: rows.value.archived.length,
                                    capabilities: capabilities.value.length,
                                },
                                pending: [],
                            };
                        }
                        if (mode === 'preview') {
                            // The empty Changes view previews the newest archived cards; its
                            // own read keeps them off the active paint and the counters.
                            const all = await workspaceMembership(reads, workspace, fresh);
                            const capabilitiesKnown = reads.retained(workspace, 'capabilities');
                            const list = {
                                changes: [],
                                archived: await enrichArchivedChanges(workspace, all.value.archived, 3),
                                counts: {
                                    active: 0,
                                    archived: all.value.archived.length,
                                    ...(capabilitiesKnown === undefined
                                        ? {}
                                        : { capabilities: capabilitiesKnown.value.length }),
                                },
                                pending: [],
                            };
                            return { ...list, preview: true };
                        }
                        if (mode === 'archive') {
                            const [rows, capabilities] = await Promise.all([
                                workspaceMembership(reads, workspace, fresh),
                                workspaceCapabilities(reads, workspace, fresh),
                            ]);
                            return {
                                changes: [],
                                archived: await enrichArchivedChanges(workspace, rows.value.archived),
                                counts: {
                                    active: rows.value.changes.length,
                                    archived: rows.value.archived.length,
                                    capabilities: capabilities.value.length,
                                },
                                pending: [],
                            };
                        }
                        // Active paint: one active CLI list and active-row file facts. A
                        // known total is used as is; an unknown one is reported as pending
                        // and loaded by its own totals read after paint. The empty view's
                        // archive preview is another after-paint read, never a wait here.
                        const active = await workspaceActiveRows(reads, workspace, fresh);
                        const changes = await enrichActiveChanges(workspace, active.value, {
                            reviewOf: reviewOf(workspace, request),
                        });
                        const archivedKnown = reads.retained(workspace, 'rows');
                        const capabilitiesKnown = reads.retained(workspace, 'capabilities');
                        const archivedCount = archivedKnown?.value.archived.length;
                        const pending = [];
                        if (archivedCount === undefined)
                            pending.push('archive');
                        if (capabilitiesKnown === undefined)
                            pending.push('specs');
                        return {
                            changes,
                            archived: [],
                            counts: {
                                active: changes.length,
                                archived: archivedCount ?? 0,
                                capabilities: capabilitiesKnown?.value.length ?? 0,
                            },
                            pending,
                        };
                    }, [], reviewGate !== undefined && mode === 'active');
                    return jsonResponse(200, {
                        ...result.value,
                        ...readResponse(workspace, result.version),
                    });
                }
                catch (error) {
                    return errorResponse(error, 'The change list could not be read.');
                }
            },
        },
        {
            path: CHANGE_DETAIL_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = readWorkspaceOf(services, request, true);
                if ('response' in resolved)
                    return resolved.response;
                const workspace = resolved.workspace;
                const params = new URL(request.url).searchParams;
                const name = params.get('name');
                if (name === null || name === '') {
                    return jsonResponse(400, { error: 'A change name is required.' });
                }
                const archived = params.get('archived') === '1';
                const family = archived ? 'archived' : 'active';
                const observe = params.get('observe');
                const vanished = observe !== null && observationHasAbsence(observe);
                // Only a confirmed save refresh may read known text against the last
                // confirmed membership while its replacement CLI list is still running.
                // Manual Refresh, Retry, visibility returns and part reads must check
                // the current family membership before any file access.
                const saveUpdate = params.get('fresh') === '1' && observe !== null;
                const requestedArtifact = params.get('artifact');
                const artifact = requestedArtifact === 'auto' || requestedArtifact === null
                    ? undefined
                    : isChangeArtifact(requestedArtifact)
                        ? requestedArtifact
                        : 'invalid';
                if (artifact === 'invalid') {
                    return jsonResponse(400, { error: 'The requested artifact is not a known kind.' });
                }
                // A previously confirmed membership may authorize files of a known name
                // while a fresh progress read is still running; a new name never is.
                const confirmedRows = () => {
                    if (archived) {
                        const rows = reads.lastConfirmed(workspace, 'rows');
                        return rows === undefined ? undefined : { changes: [], archived: [...rows.archived] };
                    }
                    const active = reads.lastConfirmed(workspace, 'activeRows') ??
                        reads.lastConfirmed(workspace, 'rows')?.changes;
                    return active === undefined ? undefined : { changes: [...active], archived: [] };
                };
                const rowsFor = async (fresh, allowKnown) => {
                    if (allowKnown && !vanished) {
                        const known = confirmedRows();
                        const family = known === undefined ? undefined : archived ? known.archived : known.changes;
                        if (known !== undefined && family?.some((row) => row.name === name) === true) {
                            return { value: known, known: true };
                        }
                    }
                    const membership = archived
                        ? await workspaceMembership(reads, workspace, fresh)
                        : await workspaceActiveMembership(reads, workspace, fresh);
                    return { value: membership.value, known: false };
                };
                try {
                    const requireCurrentMembership = async () => {
                        const membership = await rowsFor(false, false);
                        const familyRows = archived ? membership.value.archived : membership.value.changes;
                        if (!familyRows.some((row) => row.name === name)) {
                            throw new UnreportedItemError(archived ? unreportedArchivedChangeMessage(name) : unreportedChangeMessage(name));
                        }
                    };
                    if (params.get('fast') === '1') {
                        const runFast = async (fresh) => {
                            const membership = await rowsFor(fresh, saveUpdate);
                            const rows = membership.value;
                            const progressPending = membership.known;
                            const pending = requestedArtifact === null
                                ? archived
                                    ? ['tasks', 'commit']
                                    : ['deltas', 'tasks', 'commit']
                                : ['bodies', 'deltas', 'tasks', 'commit'];
                            return {
                                change: await readWorkspaceChangeHeader(workspace, name, archived, {
                                    rows,
                                    reviewOf: reviewOf(workspace, request),
                                    ...(requestedArtifact === null ? {} : { artifact: artifact ?? 'auto' }),
                                }),
                                // An artifact request marks a Host that reads parts on demand:
                                // the rest are deferred and advertised by name.
                                pending: progressPending ? [...pending, 'progress'] : pending,
                                ...(requestedArtifact === null ? {} : { parts: true }),
                            };
                        };
                        if (!saveUpdate && !forcedReadReconciles(reads, workspace, request)) {
                            await requireCurrentMembership();
                        }
                        const result = saveUpdate
                            ? await previewRead(reads, workspace, request, [], `change-header:${family}:${name}:${requestedArtifact ?? 'legacy'}`, name, archived, () => runFast(false))
                            : await routeRead(reads, workspace, request, `change-header:${family}:${name}:${requestedArtifact ?? 'legacy'}`, runFast, [], reviewGate !== undefined && !archived);
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    if (params.get('rest') === '1') {
                        const result = await routeRead(reads, workspace, request, `change-extra:${family}:${name}`, async (fresh) => {
                            const rows = archived
                                ? await workspaceMembership(reads, workspace, fresh)
                                : await workspaceActiveMembership(reads, workspace, fresh);
                            return {
                                extra: await readWorkspaceChangeExtra(workspace, name, archived, {
                                    rows: rows.value,
                                }),
                            };
                        });
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    const part = params.get('part');
                    if (part !== null) {
                        if (!isChangePart(part)) {
                            return jsonResponse(400, { error: 'The requested part is not known.' });
                        }
                        const runPart = async (fresh) => {
                            if (part === 'progress') {
                                const rows = archived
                                    ? await workspaceMembership(reads, workspace, fresh)
                                    : await workspaceActiveMembership(reads, workspace, fresh);
                                const familyRows = archived ? rows.value.archived : rows.value.changes;
                                const row = familyRows.find((entry) => entry.name === name);
                                if (row === undefined) {
                                    throw new UnreportedItemError(archived
                                        ? unreportedArchivedChangeMessage(name)
                                        : unreportedChangeMessage(name));
                                }
                                const review = archived
                                    ? undefined
                                    : await reviewOf(workspace, request)?.(workspace, name, false);
                                const delivery = await readDeliveryFact(workspace, name, archived ? name : undefined);
                                return {
                                    progress: {
                                        status: row.status,
                                        completedTasks: row.completedTasks,
                                        totalTasks: row.totalTasks,
                                        phase: changePhase({
                                            ...row,
                                            archived,
                                            reviewState: review?.canonical.state,
                                            delivery,
                                        }),
                                    },
                                };
                            }
                            const rows = await rowsFor(fresh, saveUpdate);
                            const options = { rows: rows.value };
                            switch (part) {
                                case 'bodies':
                                    return {
                                        bodies: await readWorkspaceChangeBodies(workspace, name, archived, options),
                                    };
                                case 'deltas':
                                    return {
                                        deltas: await readWorkspaceChangeDeltas(workspace, name, archived, options),
                                    };
                                case 'tasks':
                                    return {
                                        taskFiles: await readWorkspaceChangeTasks(workspace, name, archived, options),
                                    };
                                case 'commit':
                                    return {
                                        commit: await readWorkspaceChangeCommit(workspace, name, archived, options),
                                    };
                            }
                        };
                        if (!saveUpdate && !forcedReadReconciles(reads, workspace, request)) {
                            await requireCurrentMembership();
                        }
                        const result = saveUpdate
                            ? await previewRead(reads, workspace, request, [], `change-${part}:${family}:${name}`, name, archived, () => runPart(false))
                            : await routeRead(reads, workspace, request, `change-${part}:${family}:${name}`, runPart, [], reviewGate !== undefined && !archived && part === 'progress');
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    const result = await routeRead(reads, workspace, request, `change:${family}:${name}`, async (fresh) => {
                        const rows = archived
                            ? await workspaceMembership(reads, workspace, fresh)
                            : await workspaceActiveMembership(reads, workspace, fresh);
                        return {
                            change: await readWorkspaceChange(workspace, name, archived, {
                                rows: rows.value,
                                reviewOf: reviewOf(workspace, request),
                            }),
                        };
                    }, [], reviewGate !== undefined && !archived);
                    return jsonResponse(200, {
                        ...result.value,
                        ...readResponse(workspace, result.version),
                    });
                }
                catch (error) {
                    return readErrorResponse(error, 'The change could not be read.');
                }
            },
        },
        {
            path: SPECS_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = readWorkspaceOf(services, request, true);
                if ('response' in resolved)
                    return resolved.response;
                const workspace = resolved.workspace;
                const params = new URL(request.url).searchParams;
                const id = params.get('id');
                if (id === '') {
                    return jsonResponse(400, { error: 'A capability id is required.' });
                }
                try {
                    if (id === null) {
                        const result = await routeRead(reads, workspace, request, 'specs', async (fresh) => {
                            const [capabilities, rows, producers] = await Promise.all([
                                workspaceCapabilities(reads, workspace, fresh).then((read) => read.value),
                                workspaceMembership(reads, workspace, fresh).then((read) => read.value),
                                workspaceProducers(reads, workspace, fresh).then((read) => read.value),
                            ]);
                            return {
                                capabilities: await listWorkspaceCapabilityRows(workspace, {
                                    inventory: capabilities,
                                    rows,
                                    producers,
                                    overview: (capabilityId) => overviewOf(workspace, capabilityId),
                                }),
                            };
                        });
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    // The inventory alone validates the id, so an unreported capability
                    // never starts membership, producer or history reads.
                    const inventoryAndRest = async (fresh) => {
                        const inventory = await workspaceCapabilities(reads, workspace, fresh).then((read) => read.value);
                        assertReportedCapability(inventory, id);
                        const [rows, producers] = await Promise.all([
                            workspaceMembership(reads, workspace, fresh).then((read) => read.value),
                            workspaceProducers(reads, workspace, fresh).then((read) => read.value),
                        ]);
                        return { inventory, rows, producers };
                    };
                    if (params.get('fast') === '1') {
                        const result = await routeRead(reads, workspace, request, `spec-header:${id}`, async (fresh) => ({
                            capability: await readWorkspaceCapabilityHeader(workspace, id, {
                                inventory: await workspaceCapabilities(reads, workspace, fresh).then((read) => read.value),
                            }),
                            pending: ['purpose', 'requirements', 'history', 'commit'],
                        }));
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    if (params.get('rest') === '1') {
                        const result = await routeRead(reads, workspace, request, `spec-extra:${id}`, async (fresh) => ({
                            extra: await readWorkspaceCapabilityExtra(workspace, id, await inventoryAndRest(fresh)),
                        }));
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                        });
                    }
                    const result = await routeRead(reads, workspace, request, `spec:${id}`, async (fresh) => ({
                        capability: await readWorkspaceCapability(workspace, id, await inventoryAndRest(fresh)),
                    }));
                    return jsonResponse(200, {
                        ...result.value,
                        ...readResponse(workspace, result.version),
                    });
                }
                catch (error) {
                    return readErrorResponse(error, 'The capability could not be read.');
                }
            },
        },
        {
            path: ARCHIVE_ROUTE,
            methods: ['POST'],
            requestBody: 'buffered',
            async fetch(request) {
                let body;
                try {
                    body = await request.json();
                }
                catch {
                    return jsonResponse(400, { error: 'The archive request body must be JSON.' });
                }
                const sessionId = isRecord(body) && typeof body.session === 'string' ? body.session : '';
                const name = isRecord(body) && typeof body.name === 'string' ? body.name.trim() : '';
                // The card's own workspace identity, when the client sends one. It is
                // compared before the membership read, the gate and the CLI, so a card
                // painted for a root the session has since left cannot archive a
                // same-named change in the new one.
                const claimed = isRecord(body) && typeof body.workspace === 'string' ? body.workspace : undefined;
                if (sessionId === '' || name === '') {
                    return jsonResponse(400, { error: 'A session id and a change name are required.' });
                }
                const resolved = liveWorkspace(services, sessionId);
                if ('response' in resolved)
                    return resolved.response;
                const workspace = canonicalWorkspace(resolved.workspace);
                if (claimed !== undefined && claimed !== workspaceIdentity(workspace)) {
                    return jsonResponse(409, {
                        error: boundedReason('The change belongs to a workspace this session has left; the list was refreshed.'),
                        code: 'workspace',
                    });
                }
                // The archive decision needs the CLI's own membership and counts, not the
                // card facts, and it must observe the CLI now: a read started before the
                // click can still finish with the state the user saw, so joining it would
                // archive on a stale completion. The decision therefore reads directly
                // and never joins the shared reads.
                let listed;
                try {
                    listed = await readWorkspaceChangeRows(workspace);
                }
                catch (error) {
                    if (error instanceof Error && error.message === NO_LOCAL_ROOT_MESSAGE) {
                        return jsonResponse(500, { error: error.message, code: 'root' });
                    }
                    return errorResponse(error, 'The change list could not be read.');
                }
                const change = listed.changes.find((row) => row.name === name);
                if (change === undefined) {
                    return jsonResponse(409, {
                        error: boundedReason(`The change "${name}" is not an active change in this workspace.`),
                        code: 'absent',
                    });
                }
                const delivery = await readDeliveryFact(workspace, name);
                if (delivery.mode === 'invalid') {
                    return jsonResponse(409, {
                        error: boundedReason(`The delivery record is invalid: ${delivery.error}`),
                        code: 'delivery',
                    });
                }
                if (delivery.mode === 'record' && delivery.record.implementationPr?.state !== 'merged') {
                    return jsonResponse(409, {
                        error: boundedReason(`The implementation PR for "${name}" is not merged; record its merged state before archiving.`),
                        code: 'delivery',
                    });
                }
                if (change.totalTasks === 0 || change.completedTasks !== change.totalTasks) {
                    return jsonResponse(409, {
                        error: boundedReason(`The change "${name}" is not complete (${String(change.completedTasks)}/${String(change.totalTasks)} tasks done); every task must be complete before it can be archived.`),
                    });
                }
                // The archive family before the CLI call distinguishes the newly added
                // row from a pre-existing archive with the same base name.
                const archivedBefore = new Set(listed.archived.map((row) => row.name));
                try {
                    await archiveWorkspaceChange(workspace, name);
                }
                catch (error) {
                    return jsonResponse(409, {
                        error: boundedReason(error instanceof Error ? error.message : String(error)),
                    });
                }
                // Every session of this workspace must see the row leave Changes and
                // enter Archive: the write advances the shared version and drops the
                // data read before it. The real version is reported to the client so it
                // never has to invent one (which would make every reply look obsolete).
                reads.invalidate(workspace);
                // The CLI renames the directory `<date>-<name>`; report the newly added
                // row so the client can open the real archived tab. A failed confirmation
                // read, or no identifiable new row, succeeds without an address: a
                // fabricated name is not a valid archived address.
                let archivedName;
                try {
                    archivedName = (await workspaceMembership(reads, workspace, true)).value.archived
                        .filter((row) => !archivedBefore.has(row.name))
                        .find((row) => row.name.replace(/^\d{4}-\d{2}-\d{2}-/u, '') === name)?.name;
                }
                catch {
                    archivedName = undefined;
                }
                onArchived?.(name, archivedName, workspace);
                return jsonResponse(200, {
                    ok: true,
                    version: reads.versionOf(workspace),
                    ...(archivedName === undefined ? {} : { name: archivedName }),
                });
            },
        },
    ];
    const routes = routeHandlers.map((route) => ({
        ...route,
        fetch: (request) => withRuntime(runtime, ctx, () => route.fetch(request)),
    }));
    for (const route of routes) {
        const register = () => services.connection.fetch.register(route);
        if (typeof ctx.effect === 'function') {
            ctx.effect(register);
        }
        else {
            // A minimal host stub exposes get() only; registering is still safe.
            register();
        }
    }
}
function rulebookReviewerView(ctx, preferences) {
    const unavailable = () => buildReviewerSettingsView(preferences, undefined);
    try {
        const tools = ctx.get('tools');
        if (tools === undefined)
            return unavailable();
        let registeredTool;
        if (typeof tools.get === 'function') {
            const get = tools.get.bind(tools);
            registeredTool = (tool) => get(tool) !== undefined;
        }
        else if (typeof tools.getAll === 'function') {
            const getAll = tools.getAll.bind(tools);
            registeredTool = (tool) => getAll().some((entry) => entry.name === tool);
        }
        else {
            return unavailable();
        }
        let subagents;
        try {
            subagents = ctx.get('subagents');
        }
        catch {
            subagents = undefined;
        }
        const isRegistered = (tool) => {
            if (registeredTool(tool))
                return true;
            // The native Subagent tool is normally preset-scoped; its Host-registered
            // spawn provider is the stable availability signal. Codex/Claude stay
            // tied to their registered reviewer tools.
            if (tool !== REVIEWER_TOOLS.subagent || typeof subagents?.getProvider !== 'function') {
                return false;
            }
            return subagents.getProvider(REVIEWER_PROVIDERS.subagent) !== undefined;
        };
        return buildReviewerSettingsView(preferences, isRegistered);
    }
    catch {
        return unavailable();
    }
}
export function registerRulebookRoute(ctx, runtime, guidance, reviewers = () => ({})) {
    const connection = ctx.get('connection');
    const registry = connection?.fetch;
    if (registry === undefined || typeof registry.register !== 'function') {
        if (typeof ctx.inject !== 'function')
            return;
        ctx.inject(['connection'], (serviceCtx) => {
            registerRulebookRoute(serviceCtx, runtime, guidance, reviewers);
        });
        return;
    }
    const route = {
        path: RULES_ROUTE,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch() {
            const reviewerView = rulebookReviewerView(ctx, reviewers());
            return jsonResponse(200, buildOpenSpecRulebook(guidance, runtime.status(), reviewerView));
        },
    };
    const register = () => registry.register(route);
    if (typeof ctx.effect === 'function')
        ctx.effect(register);
    else
        register();
}
/**
 * Register the OpenSpec routes when the Host services exist.
 *
 * The plain Web profile provides `connection`, `agents`, and
 * `workingDirectory` after this row mounts, so an absent probe waits through
 * cordis `inject` instead of silently registering nothing; the child context
 * owns the registrations. A host without `inject` (or an older host without
 * `connection.fetch`) keeps the runtime manager and registers no routes.
 */
export function registerChangeRoute(ctx, runtime, onArchived, reviewGate) {
    if (changeRouteServices(ctx) !== undefined) {
        registerRoutes(ctx, runtime, onArchived, reviewGate);
        return;
    }
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['connection', 'agents', 'workingDirectory'], (serviceCtx) => {
        registerRoutes(serviceCtx, runtime, onArchived, reviewGate);
    });
}
