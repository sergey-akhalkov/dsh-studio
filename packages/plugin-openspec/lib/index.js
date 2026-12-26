import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReportedCapability, capabilitySpecVersion, limitConcurrency, listWorkspaceCapabilityRows, readCapabilityOverview, readWorkspaceCapability, readWorkspaceCapabilityExtra, readWorkspaceCapabilityHeader, readWorkspaceChange, readWorkspaceChangeBodies, readWorkspaceChangeCommit, readWorkspaceChangeDeltas, readWorkspaceChangeExtra, readWorkspaceChangeHeader, readWorkspaceChangeTasks, UnreportedItemError, unreportedArchivedChangeMessage, unreportedChangeMessage, } from './change-detail.js';
import { archiveWorkspaceChange, changePhase, enrichActiveChanges, enrichArchivedChanges, listWorkspaceCapabilities, listWorkspaceChanges, NO_LOCAL_ROOT_MESSAGE, readActiveWorkspaceRows, readWorkspaceChangeRows, scanArchiveProducers, } from './change-list.js';
import { registerWorkflowsContribution } from './workflows.js';
import { WorkspaceReads } from './workspace-reads.js';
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
export const name = '@dsh-studio/plugin-openspec';
/** Services both registrations depend on. */
export const inject = ['skills', 'systemPrompt'];
/** Skill provider name unique inside the global skill layer. */
const PROVIDER_NAME = 'dsh-studio-openspec';
/** Namespaced prompt-section name, unique inside the system-prompt registry. */
const SECTION_NAME = 'dsh-studio:change-delegation';
/**
 * Beside the answer-page rule (140); equal orders sort by name, and the
 * change-delegation name sorts first.
 */
const SECTION_ORDER = 130;
/**
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill@0.2.1-rc.3`, hardcoded
 * because the plugin intentionally imports no DSH package at runtime.
 */
const BUNDLED_SKILL_RANK = 600;
/** Exact number of skills the pinned core profile generates. */
const SKILL_COUNT = 6;
const OPENSPEC_REPOSITORY = 'https://github.com/Fission-AI/OpenSpec';
const OPENSPEC_PACKAGE = '@fission-ai/openspec';
const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
const assetsDirectory = join(packageDirectory, 'assets', 'openspec');
const guidanceFile = join(packageDirectory, 'assets', 'guidance', 'task-lanes.md');
const exploreGuidanceFile = join(packageDirectory, 'assets', 'guidance', 'explore-handoff.md');
const delegationFile = join(packageDirectory, 'assets', 'guidance', 'change-delegation.md');
const lockFile = join(packageDirectory, 'openspec.lock.json');
/** Skills whose loaded body carries the plugin-owned task-lane guidance. */
const GUIDANCE_SKILLS = new Set([
    'openspec-apply-change',
    'openspec-propose',
    'openspec-update-change',
]);
/** Skill whose loaded body carries the plugin-owned explore-handoff guidance. */
const EXPLORE_SKILL = 'openspec-explore';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function requireString(value, field) {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${name}: ${field} must be a non-empty string`);
    }
    return value;
}
/** Read and validate the vendored provenance lock that describes the pin. */
function readLock() {
    const parsed = JSON.parse(readFileSync(lockFile, 'utf8'));
    if (!isRecord(parsed))
        throw new Error(`${name}: openspec.lock.json must be a JSON object`);
    if (!isRecord(parsed.upstream))
        throw new Error(`${name}: openspec.lock.json is missing upstream`);
    if (!Array.isArray(parsed.skills))
        throw new Error(`${name}: openspec.lock.json is missing skills`);
    const version = requireString(parsed.upstream.version, 'upstream.version');
    const skills = parsed.skills.map((entry, index) => {
        if (!isRecord(entry))
            throw new Error(`${name}: skills[${index}] must be a JSON object`);
        return {
            name: requireString(entry.name, `skills[${index}].name`),
            description: requireString(entry.description, `skills[${index}].description`),
            path: requireString(entry.path, `skills[${index}].path`),
        };
    });
    if (skills.length !== SKILL_COUNT) {
        throw new Error(`${name}: expected ${SKILL_COUNT} skills, found ${skills.length}`);
    }
    const seen = new Set();
    for (const skill of skills) {
        if (seen.has(skill.name))
            throw new Error(`${name}: duplicate skill "${skill.name}"`);
        seen.add(skill.name);
    }
    return { version, skills };
}
/** Read one plugin-owned guidance asset. */
function readGuidance(file) {
    const text = readFileSync(file, 'utf8');
    if (text.trim() === '')
        throw new Error(`${name}: guidance asset ${file} is empty`);
    return text;
}
/** Register the change-delegation rule as a literal system-prompt section. */
function registerDelegationSection(ctx) {
    const section = {
        name: SECTION_NAME,
        order: SECTION_ORDER,
        text: readGuidance(delegationFile),
        interpolate: false,
    };
    ctx.systemPrompt.section(section);
}
/** Refuse a lock that no longer contains every skill the guidance targets. */
export function assertGuidanceTargets(skills) {
    for (const skillName of [...GUIDANCE_SKILLS, EXPLORE_SKILL]) {
        if (!skills.some((skill) => skill.name === skillName)) {
            throw new Error(`${name}: guidance targets missing skill "${skillName}"`);
        }
    }
}
/** Resolve one recorded skill path, refusing anything outside the vendored assets directory. */
function skillFile(record) {
    const file = resolve(packageDirectory, record.path);
    if (!file.startsWith(`${assetsDirectory}${sep}`)) {
        throw new Error(`${name}: skill "${record.name}" resolves outside ${assetsDirectory}`);
    }
    return file;
}
function resourceBase(file) {
    return { kind: 'directory', path: dirname(file).replaceAll('\\', '/') };
}
function stripFrontmatter(text) {
    return text.replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/^\n+/, '');
}
function adapterNote(version) {
    return [
        '',
        '',
        '---',
        '',
        `DeepSeek Harness adapter: this skill is packaged from OpenSpec ${version} (${OPENSPEC_REPOSITORY}, MIT) and is available in every workspace of this profile.`,
        "Specs live in the workspace's own `openspec/` root. When none exists, run `openspec init --tools none` at the workspace root; do not install skills into the project, because these skills are already global.",
        'Delete any project-local `.dsh/skills/openspec-*` copies left by an earlier `openspec init --tools dsh`; they shadow this packaged set and drift on every OpenSpec update.',
        `The OpenSpec CLI is a machine prerequisite. If \`openspec\` is not found, ask the user to run \`npm install -g ${OPENSPEC_PACKAGE}@${version}\`; the setup does not install runtime prerequisites.`,
    ].join('\n');
}
/** Build the provider that lists the pinned candidates and reads their bodies on demand. */
function createSkillProvider(lock, guidance, exploreGuidance) {
    const invocation = { modelInvocable: true, userInvocable: true };
    const candidates = new Map();
    for (const record of lock.skills) {
        const file = skillFile(record);
        candidates.set(record.name, {
            name: record.name,
            description: record.description,
            invocation,
            provider: PROVIDER_NAME,
            source: 'bundled',
            resourceBase: resourceBase(file),
            rank: BUNDLED_SKILL_RANK,
            locator: file,
        });
    }
    return {
        name: PROVIDER_NAME,
        list: () => Promise.resolve([...candidates.values()]),
        async get(loaded, options) {
            const candidate = candidates.get(loaded.name);
            if (candidate === undefined)
                return undefined;
            const file = String(candidate.locator);
            const raw = await readFile(file, { encoding: 'utf8', signal: options.signal });
            return {
                name: candidate.name,
                description: candidate.description,
                invocation,
                provider: PROVIDER_NAME,
                source: 'bundled',
                resourceBase: resourceBase(file),
                content: `${stripFrontmatter(raw)}${GUIDANCE_SKILLS.has(candidate.name) ? `\n\n${guidance}` : ''}${candidate.name === EXPLORE_SKILL ? `\n\n${exploreGuidance}` : ''}${adapterNote(lock.version)}`,
            };
        },
    };
}
/** Register the pinned skill set and the change-delegation rule from the committed assets. */
export function apply(ctx, config = {}) {
    const lock = readLock();
    assertGuidanceTargets(lock.skills);
    const guidance = readGuidance(guidanceFile);
    const exploreGuidance = readGuidance(exploreGuidanceFile);
    ctx.skills.registerProvider(() => createSkillProvider(lock, guidance, exploreGuidance));
    if (config.alwaysOn !== false)
        registerDelegationSection(ctx);
    registerChangeRoute(ctx);
    registerWorkflowsContribution(ctx);
}
/**
 * Read-only fetch routes the Client picker and panel ask for the session
 * workspace's OpenSpec data. They live under `/api` so the carrier-neutral
 * `connection.fetch` registry serves them: the Web carrier through the `/api`
 * bridge and the desktop shell carrier through its directly dispatched Fetch
 * handler.
 */
export const CHANGES_ROUTE = '/api/plugins/dsh-studio-openspec/changes';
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
/** Read the optional engine service at request time; a host without it skips the engine checks. */
function archiveGateOf(ctx) {
    try {
        const gate = ctx.get('workflowsArchiveGate');
        return gate !== undefined && typeof gate.authorizeAndCheck === 'function' ? gate : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Pending exceptional-publication rollback data is a workspace-local journal
 * owned by the workflows plugin. The archive route must fail closed on it even
 * when the engine service is absent; a missing journal blocks nothing, while
 * malformed data or an entry for this change refuses the move.
 */
function pendingRollbackRefusal(workspace, change) {
    const journal = join(workspace, '.dsh', 'workflows', 'pending-publications.json');
    let raw;
    try {
        raw = readFileSync(journal, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        return 'pending exceptional-publication rollback data is unreadable';
    }
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' ||
            parsed === null ||
            Array.isArray(parsed) ||
            parsed.v !== 1 ||
            !Array.isArray(parsed.publications)) {
            return 'pending exceptional-publication rollback data is malformed';
        }
        const publications = parsed.publications;
        let pending = false;
        for (const candidate of publications) {
            if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
                return 'pending exceptional-publication rollback data is malformed';
            }
            const entry = candidate;
            if (typeof entry.change !== 'string' ||
                entry.change === '' ||
                typeof entry.runId !== 'string' ||
                entry.runId === '' ||
                !Array.isArray(entry.paths) ||
                (entry.recordPath !== undefined && typeof entry.recordPath !== 'string') ||
                (entry.approvalTime !== undefined && typeof entry.approvalTime !== 'string')) {
                return 'pending exceptional-publication rollback data is malformed';
            }
            for (const rawPath of entry.paths) {
                if (typeof rawPath !== 'object' || rawPath === null || Array.isArray(rawPath)) {
                    return 'pending exceptional-publication rollback data is malformed';
                }
                const pathEntry = rawPath;
                if (typeof pathEntry.path !== 'string' ||
                    !/^openspec\/changes\/[A-Za-z0-9._-]+\/reviews\/[0-9a-f]{16}\.json$/u.test(pathEntry.path.replaceAll('\\', '/')) ||
                    pathEntry.path.replaceAll('\\', '/').split('/').includes('..') ||
                    (pathEntry.prior !== undefined && typeof pathEntry.prior !== 'string')) {
                    return 'pending exceptional-publication rollback data is malformed';
                }
            }
            if (entry.change === change)
                pending = true;
        }
        return pending
            ? `an exceptional publication rollback is pending for change "${change}"`
            : undefined;
    }
    catch {
        return 'pending exceptional-publication rollback data is malformed';
    }
}
/** Read the optional review service at request time; absent means no review field. */
function reviewStatusOf(ctx) {
    try {
        const status = ctx.get('workflowsReviewStatus');
        return status !== undefined && typeof status.summaries === 'function' ? status : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Attach the engine's static review facts to the active and archived rows. A
 * host without the workflows plugin, a failed summary, or an unknown row
 * leaves the list exactly as it was.
 */
function startReviewFacts(workspace, status, names) {
    if (status === undefined)
        return undefined;
    // The engine is present, so the live route is available even when the static
    // summaries below fail; the panel must keep polling it either way.
    try {
        return Promise.resolve(status.summaries(workspace, names)).catch(() => undefined);
    }
    catch {
        return Promise.resolve(undefined);
    }
}
async function attachReviewFacts(list, status, facts) {
    if (status === undefined || facts === undefined)
        return list;
    const summaries = await facts;
    const withReviews = (rows) => rows.map((row) => summaries?.[row.name] === undefined ? row : { ...row, review: summaries[row.name] });
    return {
        ...list,
        reviewAvailable: true,
        changes: withReviews(list.changes),
        archived: withReviews(list.archived),
    };
}
async function withReviewFacts(list, workspace, status) {
    if (status === undefined)
        return list;
    return attachReviewFacts(list, status, startReviewFacts(workspace, status, [...list.changes, ...list.archived].map((row) => row.name)));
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
function readWorkspaceOf(services, request) {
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
function routeRead(reads, workspace, request, name, run, keep = []) {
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
 * the picker's change list (now carrying artifact presence), one change's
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
function registerRoutes(ctx) {
    const services = changeRouteServices(ctx);
    if (services === undefined)
        return;
    const reads = new WorkspaceReads();
    // One overview fallback at a time per capability; the bounded wrapper keeps an
    // inventory with many purpose-less specs from spawning one CLI per row at once.
    // A successful overview is cached by the spec file's own version, outside the
    // workspace version, so an unrelated write neither clears it nor reruns it.
    const overviewLimit = limitConcurrency(4);
    const overviews = new Map();
    const overviewOf = (workspace, id) => Promise.resolve()
        .then(() => capabilitySpecVersion(workspace, id))
        .then((version) => {
        const cached = overviews.get(`${workspace}\u0000${id}`);
        if (cached !== undefined && cached.version === version)
            return cached.value;
        return overviewLimit(() => readCapabilityOverview(workspace, id)).then((value) => {
            // Only a success that still describes the file may be retained.
            if (capabilitySpecVersion(workspace, id) === version) {
                overviews.set(`${workspace}\u0000${id}`, { version, value });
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
    const routes = [
        {
            path: CHANGES_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = readWorkspaceOf(services, request);
                if ('response' in resolved)
                    return resolved.response;
                const workspace = resolved.workspace;
                const params = new URL(request.url).searchParams;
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
                            const status = reviewStatusOf(ctx);
                            const reviewFacts = startReviewFacts(workspace, status, [row.name]);
                            const [enriched] = await enrichActiveChanges(workspace, [row]);
                            const listed = await attachReviewFacts({
                                changes: enriched === undefined ? [] : [enriched],
                                archived: [],
                                counts: {
                                    active: rows.value.length,
                                    archived: 0,
                                    capabilities: 0,
                                },
                            }, status, reviewFacts);
                            return {
                                row: listed.changes[0] ?? null,
                                ...(status === undefined ? {} : { reviewAvailable: true }),
                            };
                        }, 
                        // One active row's files changed; the archive tree and accepted
                        // capabilities did not, so those retained reads stay valid.
                        ['producers', 'capabilities']);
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
                            return withReviewFacts(await listWorkspaceChanges(workspace, { rows, capabilities }), workspace, reviewStatusOf(ctx));
                        });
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
                            return {
                                ...(await withReviewFacts(list, workspace, reviewStatusOf(ctx))),
                                preview: true,
                            };
                        }
                        if (mode === 'archive') {
                            const [rows, capabilities] = await Promise.all([
                                workspaceMembership(reads, workspace, fresh),
                                workspaceCapabilities(reads, workspace, fresh),
                            ]);
                            return withReviewFacts({
                                changes: [],
                                archived: await enrichArchivedChanges(workspace, rows.value.archived),
                                counts: {
                                    active: rows.value.changes.length,
                                    archived: rows.value.archived.length,
                                    capabilities: capabilities.value.length,
                                },
                                pending: [],
                            }, workspace, reviewStatusOf(ctx));
                        }
                        // Active paint: one active CLI list and active-row file facts. A
                        // known total is used as is; an unknown one is reported as pending
                        // and loaded by its own totals read after paint. The empty view's
                        // archive preview is another after-paint read, never a wait here.
                        const active = await workspaceActiveRows(reads, workspace, fresh);
                        const status = reviewStatusOf(ctx);
                        const reviewFacts = startReviewFacts(workspace, status, active.value.map((row) => row.name));
                        const changes = await enrichActiveChanges(workspace, active.value);
                        const archivedKnown = reads.retained(workspace, 'rows');
                        const capabilitiesKnown = reads.retained(workspace, 'capabilities');
                        const archivedCount = archivedKnown?.value.archived.length;
                        const pending = [];
                        if (archivedCount === undefined)
                            pending.push('archive');
                        if (capabilitiesKnown === undefined)
                            pending.push('specs');
                        return attachReviewFacts({
                            changes,
                            archived: [],
                            counts: {
                                active: changes.length,
                                archived: archivedCount ?? 0,
                                capabilities: capabilitiesKnown?.value.length ?? 0,
                            },
                            pending,
                        }, status, reviewFacts);
                    });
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
                const resolved = readWorkspaceOf(services, request);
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
                            : await routeRead(reads, workspace, request, `change-header:${family}:${name}:${requestedArtifact ?? 'legacy'}`, runFast);
                        return jsonResponse(200, {
                            ...result.value,
                            ...readResponse(workspace, result.version),
                            ...(reviewStatusOf(ctx) === undefined ? {} : { reviewAvailable: true }),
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
                                return {
                                    progress: {
                                        status: row.status,
                                        completedTasks: row.completedTasks,
                                        totalTasks: row.totalTasks,
                                        phase: changePhase({ ...row, archived }),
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
                            : await routeRead(reads, workspace, request, `change-${part}:${family}:${name}`, runPart);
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
                            change: await readWorkspaceChange(workspace, name, archived, { rows: rows.value }),
                        };
                    });
                    return jsonResponse(200, {
                        ...result.value,
                        ...readResponse(workspace, result.version),
                        ...(reviewStatusOf(ctx) === undefined ? {} : { reviewAvailable: true }),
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
                const resolved = readWorkspaceOf(services, request);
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
                if (change.totalTasks === 0 || change.completedTasks !== change.totalTasks) {
                    return jsonResponse(409, {
                        error: boundedReason(`The change "${name}" is not complete (${String(change.completedTasks)}/${String(change.totalTasks)} tasks done); every task must be complete before it can be archived.`),
                    });
                }
                const gate = archiveGateOf(ctx);
                if (gate !== undefined) {
                    let decision;
                    try {
                        decision = await gate.authorizeAndCheck(workspace, name);
                    }
                    catch (error) {
                        return errorResponse(error, 'The archive gate could not be evaluated.');
                    }
                    if (!decision.ok)
                        return jsonResponse(409, { error: boundedReason(decision.reason) });
                }
                // The engine gate above may have completed pending rollback recovery.
                // Any remaining pending/malformed journal data, or the same guard when
                // the engine service is absent, refuses the move here.
                const pendingRefusal = pendingRollbackRefusal(workspace, name);
                if (pendingRefusal !== undefined) {
                    return jsonResponse(409, {
                        error: boundedReason(`The archive of "${name}" is refused: ${pendingRefusal}.`),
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
                return jsonResponse(200, {
                    ok: true,
                    version: reads.versionOf(workspace),
                    ...(archivedName === undefined ? {} : { name: archivedName }),
                });
            },
        },
    ];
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
/**
 * Register the OpenSpec routes when the Host services exist.
 *
 * The plain Web profile provides `connection`, `agents`, and
 * `workingDirectory` after this row mounts, so an absent probe waits through
 * cordis `inject` instead of silently registering nothing; the child context
 * owns the registrations. A host without `inject` (or an older host without
 * `connection.fetch`) keeps the six skills and registers nothing.
 */
export function registerChangeRoute(ctx) {
    if (changeRouteServices(ctx) !== undefined) {
        registerRoutes(ctx);
        return;
    }
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['connection', 'agents', 'workingDirectory'], (serviceCtx) => {
        registerRoutes(serviceCtx);
    });
}
