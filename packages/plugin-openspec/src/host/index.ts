import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  assertReportedCapability,
  type CapabilityReadOptions,
  type ChangeArtifactKind,
  capabilitySpecVersion,
  limitConcurrency,
  listWorkspaceCapabilityRows,
  readCapabilityOverview,
  readWorkspaceCapability,
  readWorkspaceCapabilityExtra,
  readWorkspaceCapabilityHeader,
  readWorkspaceChange,
  readWorkspaceChangeBodies,
  readWorkspaceChangeCommit,
  readWorkspaceChangeDeltas,
  readWorkspaceChangeExtra,
  readWorkspaceChangeHeader,
  readWorkspaceChangeTasks,
  UnreportedItemError,
  unreportedArchivedChangeMessage,
  unreportedChangeMessage,
} from './change-detail.js'
import {
  type ArchiveProducer,
  archiveWorkspaceChange,
  type CapabilitySummary,
  changePhase,
  enrichActiveChanges,
  enrichArchivedChanges,
  listWorkspaceCapabilities,
  listWorkspaceChanges,
  NO_LOCAL_ROOT_MESSAGE,
  readActiveWorkspaceRows,
  readWorkspaceChangeRows,
  scanArchiveProducers,
  type WorkspaceChange,
  type WorkspaceChangeList,
  type WorkspaceChangeRow,
} from './change-list.js'
import { currentOpenSpecCli, invalidateOpenSpecCli, withOpenSpecCli } from './cli-context.js'
import { loadExploreContextGuidance } from './explore-guidance.js'
import { type ContextSyncMonitor, registerExploreContextSync } from './explore-sync.js'
import { buildOpenSpecRulebook } from './rulebook.js'
import { OpenSpecRuntimeError, OpenSpecRuntimeManager } from './runtime.js'
import { observeWorkflowAvailability } from './workflows.js'
import { type VersionedRead, type WorkspaceChangeRows, WorkspaceReads } from './workspace-reads.js'

/**
 * OpenSpec plugin: manages a verified standalone OpenSpec CLI in a private
 * cache, exposes its selected executable to the retained right-sidebar panel,
 * and keeps the selected command directory in the Host process PATH so newly
 * launched DSH commands and terminals resolve the managed CLI. The six packed
 * skills, always-on change-delegation section, and Apply picker were removed;
 * official upstream workflow skills remain the workflow definitions.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-openspec'

/** Row configuration; legacy alwaysOn values are reported once and ignored. */
interface BundleConfig {
  autoInstall?: boolean
  cacheDir?: string
  executable?: string
  updateIntervalHours?: number
  alwaysOn?: boolean
}

/** Register the private runtime and retained panel routes. */
export function apply(ctx: Context, config: BundleConfig = {}): void {
  const log = (message: string): void => {
    ctx.logger?.warn(message)
  }
  if (config.alwaysOn !== undefined) {
    log(
      'OpenSpec plugin: the alwaysOn setting is obsolete and ignored; the always-on delegation section was removed.',
    )
  }
  const runtime = new OpenSpecRuntimeManager({
    ...(config.autoInstall === undefined ? {} : { autoInstall: config.autoInstall }),
    ...(config.cacheDir === undefined ? {} : { cacheDir: config.cacheDir }),
    ...(config.executable === undefined ? {} : { executable: config.executable }),
    ...(config.updateIntervalHours === undefined
      ? {}
      : { updateIntervalHours: config.updateIntervalHours }),
    log,
  })
  let guidance = ''
  try {
    guidance = loadExploreContextGuidance()
  } catch (error: unknown) {
    log(
      `OpenSpec Explore context guidance was not registered: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
  const contextStatus = registerExploreContextSync(ctx, runtime, guidance)
  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('openspecRuntime' as never, { status: () => runtime.status() } as never)
    } catch {
      // Another generation already owns the optional observation service.
    }
  }
  registerRulebookRoute(ctx, runtime, guidance)
  registerChangeRoute(ctx, runtime, contextStatus)
  ctx.effect(() => {
    void runtime.start()
    const timer = setInterval(
      () => {
        void runtime.refresh()
      },
      runtime.status().updateIntervalHours * 60 * 60 * 1000,
    )
    timer.unref()
    return () => {
      clearInterval(timer)
      runtime.dispose()
    }
  })
}

/**
 * Read-only fetch routes the Client panel asks for the session
 * workspace's OpenSpec data. They live under `/api` so the carrier-neutral
 * `connection.fetch` registry serves them: the Web carrier through the `/api`
 * bridge and the desktop shell carrier through its directly dispatched Fetch
 * handler.
 */
export const CHANGES_ROUTE = '/api/plugins/dsh-studio-openspec/changes'

/** Read-only rulebook and current runtime summary shown on the plugin settings page. */
export const RULES_ROUTE = '/api/plugins/dsh-studio-openspec/rules'

/** One change's artifact bodies and progress, addressed by its CLI-reported name. */
export const CHANGE_DETAIL_ROUTE = '/api/plugins/dsh-studio-openspec/change'

/** The capability inventory, or one capability's spec body when `id` is given. */
export const SPECS_ROUTE = '/api/plugins/dsh-studio-openspec/specs'

/**
 * The one authorized write: archive a completed change after the user clicked
 * `Archive`. The click is the confirmation; the body names the live session and
 * the change, never a path.
 */
export const ARCHIVE_ROUTE = '/api/plugins/dsh-studio-openspec/archive'

/** The artifact kinds a change detail can carry before its other bodies arrive. */
const CHANGE_ARTIFACTS: readonly ChangeArtifactKind[] = ['proposal', 'design', 'specs', 'tasks']

/** Whether a request's artifact selector names one real artifact. */
function isChangeArtifact(value: string): value is ChangeArtifactKind {
  return (CHANGE_ARTIFACTS as readonly string[]).includes(value)
}

/** The named reads a change detail can perform after its first paint. */
const CHANGE_PARTS = ['bodies', 'deltas', 'tasks', 'commit', 'progress'] as const

/** Most successful CLI overview fallbacks one host context retains. */
const OVERVIEW_RETAIN_MAX = 64

type ChangePart = (typeof CHANGE_PARTS)[number]

/** Whether a request's part selector names one named read. */
function isChangePart(value: string): value is ChangePart {
  return (CHANGE_PARTS as readonly string[]).includes(value)
}

/** One exact Fetch route of the Host Connection service. */
interface FetchRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
}

/**
 * The Host services the OpenSpec read routes need. They are probed with
 * `ctx.get` so a CLI, TUI, or ACP host keeps the six skills and registers
 * nothing; `connection.fetch` appeared in DSH 0.2.1-rc.5, so an older host
 * registers nothing either.
 */
interface ChangeRouteServices {
  readonly connection: {
    readonly fetch: { register(route: FetchRoute): () => void }
  }
  readonly agents: {
    get(id: string): { readonly session: unknown } | undefined
  }
  readonly workingDirectory: {
    get(session: unknown): string
  }
}

function changeRouteServices(ctx: Context): ChangeRouteServices | undefined {
  const connection = ctx.get('connection') as
    | { readonly fetch?: { register(route: FetchRoute): () => void } }
    | undefined
  const fetch = connection?.fetch
  const agents = ctx.get('agents') as ChangeRouteServices['agents'] | undefined
  const workingDirectory = ctx.get('workingDirectory') as
    | ChangeRouteServices['workingDirectory']
    | undefined
  if (
    fetch === undefined ||
    typeof fetch.register !== 'function' ||
    agents === undefined ||
    workingDirectory === undefined
  ) {
    return undefined
  }
  return { connection: { fetch }, agents, workingDirectory }
}

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The readable 500 body a failed read returns. */
function errorResponse(error: unknown, fallback: string): Response {
  return jsonResponse(500, {
    error: error instanceof Error ? error.message : fallback,
  })
}

/** The 400 for an item the CLI did not report, otherwise the readable 500. */
function readErrorResponse(error: unknown, fallback: string): Response {
  if (error instanceof UnreportedItemError) {
    return jsonResponse(400, { error: error.message, code: 'absent' })
  }
  return errorResponse(error, fallback)
}

async function attachRuntimeMetadata(
  response: Response,
  runtime: OpenSpecRuntimeManager,
  contextStatus: ContextSyncMonitor,
  ctx: Context,
): Promise<Response> {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return response
  try {
    const body: unknown = await response.clone().json()
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      const record = body as Record<string, unknown>
      const workspace = typeof record.workspace === 'string' ? record.workspace : undefined
      return jsonResponse(response.status, {
        ...record,
        runtime: runtime.status(),
        context: contextStatus.status(workspace),
        ...(workspace === undefined
          ? {}
          : { workflows: await observeWorkflowAvailability(ctx, workspace) }),
      })
    }
  } catch {
    // Keep the route's original body when it is not a JSON object.
  }
  return response
}

async function withRuntime(
  runtime: OpenSpecRuntimeManager,
  contextStatus: ContextSyncMonitor,
  ctx: Context,
  run: () => Promise<Response>,
): Promise<Response> {
  let selection = runtime.selectionNow()
  if (selection === undefined) {
    try {
      selection = await runtime.acquire()
    } catch (error: unknown) {
      return jsonResponse(503, {
        error: error instanceof Error ? error.message : 'No usable OpenSpec runtime is available.',
        code: 'runtime',
        phase: error instanceof OpenSpecRuntimeError ? error.phase : 'unavailable',
        runtime: runtime.status(),
        context: contextStatus.latest(),
      })
    }
  }
  try {
    const response = await withOpenSpecCli(selection, run)
    return await attachRuntimeMetadata(response, runtime, contextStatus, ctx)
  } catch (error: unknown) {
    return jsonResponse(500, {
      error: error instanceof Error ? error.message : String(error),
      runtime: runtime.status(),
      context: contextStatus.latest(),
    })
  }
}

type ResolvedWorkspace =
  | { readonly workspace: string; readonly session: string }
  | { readonly response: Response }

/**
 * Resolve one live session id to its workspace. A returned `Response` is the
 * refusal; the workspace always comes from the session, never from request
 * text other than the session id.
 */
function liveWorkspace(services: ChangeRouteServices, sessionId: string | null): ResolvedWorkspace {
  if (sessionId === null || sessionId === '') {
    return {
      response: jsonResponse(400, { error: 'A session id is required.', code: 'session' }),
    }
  }
  const agent = services.agents.get(sessionId)
  if (agent === undefined) {
    return {
      response: jsonResponse(400, {
        error: 'The session is not live in this host.',
        code: 'session',
      }),
    }
  }
  return { workspace: services.workingDirectory.get(agent.session), session: sessionId }
}

function sessionWorkspace(services: ChangeRouteServices, request: Request): ResolvedWorkspace {
  return liveWorkspace(services, new URL(request.url).searchParams.get('session'))
}

/** The optional host service the workflows engine provides when it is installed. */
interface ArchiveGateService {
  authorizeAndCheck(
    workspace: string,
    change: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>
}

/** Read the optional engine service at request time; a host without it skips the engine checks. */
function archiveGateOf(ctx: Context): ArchiveGateService | undefined {
  try {
    const gate = ctx.get('workflowsArchiveGate') as ArchiveGateService | undefined
    return gate !== undefined && typeof gate.authorizeAndCheck === 'function' ? gate : undefined
  } catch {
    return undefined
  }
}

/**
 * Pending exceptional-publication rollback data is a workspace-local journal
 * owned by the workflows plugin. The archive route must fail closed on it even
 * when the engine service is absent; a missing journal blocks nothing, while
 * malformed data or an entry for this change refuses the move.
 */
function pendingRollbackRefusal(workspace: string, change: string): string | undefined {
  const journal = join(workspace, '.dsh', 'workflows', 'pending-publications.json')
  let raw: string
  try {
    raw = readFileSync(journal, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return 'pending exceptional-publication rollback data is unreadable'
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      (parsed as { v?: unknown }).v !== 1 ||
      !Array.isArray((parsed as { publications?: unknown }).publications)
    ) {
      return 'pending exceptional-publication rollback data is malformed'
    }
    const publications = (parsed as { publications: unknown[] }).publications
    let pending = false
    for (const candidate of publications) {
      if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
        return 'pending exceptional-publication rollback data is malformed'
      }
      const entry = candidate as Record<string, unknown>
      if (
        typeof entry.change !== 'string' ||
        entry.change === '' ||
        typeof entry.runId !== 'string' ||
        entry.runId === '' ||
        !Array.isArray(entry.paths) ||
        (entry.recordPath !== undefined && typeof entry.recordPath !== 'string') ||
        (entry.approvalTime !== undefined && typeof entry.approvalTime !== 'string')
      ) {
        return 'pending exceptional-publication rollback data is malformed'
      }
      for (const rawPath of entry.paths) {
        if (typeof rawPath !== 'object' || rawPath === null || Array.isArray(rawPath)) {
          return 'pending exceptional-publication rollback data is malformed'
        }
        const pathEntry = rawPath as Record<string, unknown>
        if (
          typeof pathEntry.path !== 'string' ||
          !/^openspec\/changes\/[A-Za-z0-9._-]+\/reviews\/[0-9a-f]{16}\.json$/u.test(
            pathEntry.path.replaceAll('\\', '/'),
          ) ||
          pathEntry.path.replaceAll('\\', '/').split('/').includes('..') ||
          (pathEntry.prior !== undefined && typeof pathEntry.prior !== 'string')
        ) {
          return 'pending exceptional-publication rollback data is malformed'
        }
      }
      if (entry.change === change) pending = true
    }
    return pending
      ? `an exceptional publication rollback is pending for change "${change}"`
      : undefined
  } catch {
    return 'pending exceptional-publication rollback data is malformed'
  }
}

/** The optional engine service that carries the review facts for active rows. */
interface ReviewStatusService {
  summaries(
    workspace: string,
    changes: readonly string[],
  ): Promise<Readonly<Record<string, unknown>>>
}

/** Read the optional review service at request time; absent means no review field. */
function reviewStatusOf(ctx: Context): ReviewStatusService | undefined {
  try {
    const status = ctx.get('workflowsReviewStatus') as ReviewStatusService | undefined
    return status !== undefined && typeof status.summaries === 'function' ? status : undefined
  } catch {
    return undefined
  }
}

/**
 * Attach the engine's static review facts to the active and archived rows. A
 * host without the workflows plugin, a failed summary, or an unknown row
 * leaves the list exactly as it was.
 */
function startReviewFacts(
  workspace: string,
  status: ReviewStatusService | undefined,
  names: readonly string[],
): Promise<Readonly<Record<string, unknown>> | undefined> | undefined {
  if (status === undefined) return undefined
  // The engine is present, so the live route is available even when the static
  // summaries below fail; the panel must keep polling it either way.
  try {
    return Promise.resolve(status.summaries(workspace, names)).catch(() => undefined)
  } catch {
    return Promise.resolve(undefined)
  }
}

type ReviewableChangeList = Omit<WorkspaceChangeList, 'changes' | 'archived' | 'counts'> & {
  readonly changes: readonly WorkspaceChange[]
  readonly archived: readonly WorkspaceChange[]
  readonly counts: {
    readonly active: number
    readonly archived: number
    readonly capabilities?: number
  }
}

async function attachReviewFacts<L extends ReviewableChangeList>(
  list: L,
  status: ReviewStatusService | undefined,
  facts: Promise<Readonly<Record<string, unknown>> | undefined> | undefined,
): Promise<L> {
  if (status === undefined || facts === undefined) return list
  const summaries = await facts
  const withReviews = (rows: readonly WorkspaceChange[]): WorkspaceChange[] =>
    rows.map((row) =>
      summaries?.[row.name] === undefined ? row : { ...row, review: summaries[row.name] },
    )
  return {
    ...list,
    reviewAvailable: true,
    changes: withReviews(list.changes),
    archived: withReviews(list.archived),
  } as L
}

async function withReviewFacts<L extends ReviewableChangeList>(
  list: L,
  workspace: string,
  status: ReviewStatusService | undefined,
): Promise<L> {
  if (status === undefined) return list
  return attachReviewFacts(
    list,
    status,
    startReviewFacts(
      workspace,
      status,
      [...list.changes, ...list.archived].map((row) => row.name),
    ),
  )
}

/** A bounded one-line reason, never the whole request body. */
function boundedReason(text: string): string {
  return text.length > 500 ? `${text.slice(0, 499)}…` : text
}

/** Canonical path of one confirmed workspace; aliases of one directory share reads. */
export function canonicalWorkspace(workspace: string): string {
  try {
    return realpathSync.native(workspace)
  } catch {
    return resolve(workspace)
  }
}

/**
 * An opaque, stable identity of one confirmed workspace. The client keys its
 * page memory by it, so two sessions of the same directory can share a paint
 * without either supplying a path.
 */
export function workspaceIdentity(workspace: string): string {
  return createHash('sha256').update(workspace).digest('hex').slice(0, 16)
}

/** A canonical workspace whose own local OpenSpec root was confirmed, or the refusal. */
type ResolvedReadWorkspace = { readonly workspace: string } | { readonly response: Response }

/**
 * Resolve the live session's workspace, canonicalize it, and confirm its own
 * local `openspec/` root before any shared read can answer. A session that is
 * not live, and a workspace whose root is missing, never reach shared data.
 */
function readWorkspaceOf(services: ChangeRouteServices, request: Request): ResolvedReadWorkspace {
  const resolved = sessionWorkspace(services, request)
  if ('response' in resolved) return resolved
  const workspace = canonicalWorkspace(resolved.workspace)
  try {
    if (statSync(join(workspace, 'openspec')).isDirectory()) return { workspace }
  } catch {
    // The root is missing or unreadable; the shared stores must not answer.
  }
  return { response: jsonResponse(500, { error: NO_LOCAL_ROOT_MESSAGE, code: 'root' }) }
}

/** The current-version CLI membership rows of one workspace, shared by list and detail. */
function workspaceMembership(
  reads: WorkspaceReads,
  workspace: string,
  fresh = false,
): Promise<VersionedRead<WorkspaceChangeRows>> {
  return reads.read(workspace, 'rows', () => readWorkspaceChangeRows(workspace), { fresh })
}

/** The active-only membership in the shape a change detail validates against. */
function workspaceActiveMembership(
  reads: WorkspaceReads,
  workspace: string,
  fresh = false,
): Promise<VersionedRead<WorkspaceChangeRows>> {
  return workspaceActiveRows(reads, workspace, fresh).then((read) => ({
    version: read.version,
    value: { changes: read.value, archived: [] },
  }))
}

/** The current-version capability inventory, shared by the list and the Specs view. */
function workspaceCapabilities(
  reads: WorkspaceReads,
  workspace: string,
  fresh = false,
): Promise<VersionedRead<CapabilitySummary[]>> {
  return reads.read(workspace, 'capabilities', () => listWorkspaceCapabilities(workspace), {
    fresh,
  })
}

/** The current-version active-only CLI rows of one workspace. */
function workspaceActiveRows(
  reads: WorkspaceReads,
  workspace: string,
  fresh = false,
): Promise<VersionedRead<WorkspaceChangeRow[]>> {
  return reads.read(workspace, 'activeRows', () => readActiveWorkspaceRows(workspace), { fresh })
}

/** The archive producer index, deferred until a Specs or history read needs it. */
function workspaceProducers(
  reads: WorkspaceReads,
  workspace: string,
  fresh = false,
): Promise<VersionedRead<ReadonlyMap<string, ArchiveProducer[]>>> {
  return reads.read(
    workspace,
    'producers',
    () => Promise.resolve().then(() => scanArchiveProducers(workspace)),
    { fresh },
  )
}

/**
 * One shared route read. The request's `fresh=1` forces verification even when
 * a current value is retained, and a request that displays the workspace's
 * current version and observed a write advances that version first, so no
 * in-flight read from before the write can publish. A request whose displayed
 * version is older than the current one already has a post-write read in hand:
 * it joins that version instead of starting another CLI run.
 */
function routeRead<T>(
  reads: WorkspaceReads,
  workspace: string,
  request: Request,
  name: string,
  run: (fresh: boolean) => Promise<T>,
  keep: readonly string[] = [],
): Promise<VersionedRead<T>> {
  const params = new URL(request.url).searchParams
  const fresh = params.get('fresh') === '1'
  const observe = params.get('observe')
  if (fresh && observe !== null) {
    if (reads.applyObservation(workspace, observe)) {
      // A newly observed save advances the version even while an earlier read
      // is still running, so that obsolete completion cannot publish.
      reads.invalidate(workspace, keep)
      return reads.read(workspace, name, () => run(true), {
        fresh: true,
        retry: () => run(false),
      })
    }
    // Another session's notification of the same save joins the current
    // post-write read instead of advancing the version a second time.
    return reads.read(workspace, name, () => run(false), {
      fresh: false,
      retry: () => run(false),
    })
  }
  const reconcile = forcedReadReconciles(reads, workspace, request)
  if (reconcile) reads.invalidate(workspace, keep)
  return reads.read(workspace, name, () => run(reconcile), {
    fresh: reconcile,
    retry: () => run(false),
  })
}

/**
 * Whether one opaque observation batch reports a vanished file. A save batch
 * may reuse last-confirmed membership only while every observed file is still
 * present; a disappearance must be confirmed against the current family list.
 */
function observationHasAbsence(token: string): boolean {
  return token.split('\n').some((part) => {
    const at = part.lastIndexOf('@')
    if (at < 0) return false
    const observed = part.slice(at + 1)
    return observed === 'absent' || observed.startsWith('absent:')
  })
}

/**
 * Whether a request forces the source check at the workspace's current version.
 * A fresh request without a displayed version, or displaying the current one,
 * reconciles once; a request displaying an older version joins current work.
 */
function forcedReadReconciles(reads: WorkspaceReads, workspace: string, request: Request): boolean {
  const params = new URL(request.url).searchParams
  if (params.get('fresh') !== '1') return false
  const observed = params.get('version')
  return observed === null || observed === String(reads.versionOf(workspace))
}

/**
 * Execute one save-triggered known-file preview without retaining its result in
 * the shared route cache. Its value may be produced from last-confirmed
 * membership before the replacement CLI read settles; caching it would let a
 * later ordinary request bypass the negative membership confirmation.
 */
async function previewRead<T>(
  reads: WorkspaceReads,
  workspace: string,
  request: Request,
  keep: readonly string[],
  name: string,
  changeName: string,
  archived: boolean,
  run: () => Promise<T>,
): Promise<VersionedRead<T>> {
  const observe = new URL(request.url).searchParams.get('observe')
  if (observe !== null && reads.applyObservation(workspace, observe)) {
    reads.invalidate(workspace, keep)
  }
  const excluded = (): boolean => {
    if (archived) {
      const rows = reads.lastConfirmed<WorkspaceChangeRows>(workspace, 'rows')
      return rows !== undefined && !rows.archived.some((row) => row.name === changeName)
    }
    const active =
      reads.lastConfirmed<readonly WorkspaceChangeRow[]>(workspace, 'activeRows') ??
      reads.lastConfirmed<WorkspaceChangeRows>(workspace, 'rows')?.changes
    return active !== undefined && !active.some((row) => row.name === changeName)
  }
  const refuse = (): never => {
    throw new UnreportedItemError(
      archived ? unreportedArchivedChangeMessage(changeName) : unreportedChangeMessage(changeName),
    )
  }
  if (excluded()) refuse()
  const result = await reads.preview(workspace, name, run)
  if (excluded()) refuse()
  return result
}

/** The additive response fields every read route carries. */
function readResponse(workspace: string, version: number): Record<string, number | string> {
  return { workspace: workspaceIdentity(workspace), version }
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
function registerRoutes(
  ctx: Context,
  runtime: OpenSpecRuntimeManager,
  contextStatus: ContextSyncMonitor,
): void {
  const services = changeRouteServices(ctx)
  if (services === undefined) return
  const reads = new WorkspaceReads()
  // One overview fallback at a time per capability; the bounded wrapper keeps an
  // inventory with many purpose-less specs from spawning one CLI per row at once.
  // A successful overview is cached by the spec file's own version, outside the
  // workspace version, so an unrelated write neither clears it nor reruns it.
  const overviewLimit = limitConcurrency(4)
  const overviews = new Map<string, { readonly version: string; readonly value: string }>()
  const overviewOf = (workspace: string, id: string): Promise<string> =>
    Promise.resolve()
      .then(() => {
        const generation = currentOpenSpecCli()?.generation ?? 0
        return { generation, version: capabilitySpecVersion(workspace, id) }
      })
      .then(({ generation, version }) => {
        const key = `${workspace}\u0000${generation}\u0000${id}`
        const cached = overviews.get(key)
        if (cached !== undefined && cached.version === version) return cached.value
        return overviewLimit(() => readCapabilityOverview(workspace, id)).then((value) => {
          // Only a success that still describes the file may be retained.
          if (capabilitySpecVersion(workspace, id) === version) {
            overviews.set(key, { version, value })
            while (overviews.size > OVERVIEW_RETAIN_MAX) {
              const oldest = overviews.keys().next().value
              if (oldest === undefined) break
              overviews.delete(oldest)
            }
          }
          return value
        })
      })
  const subscribe = (): (() => void) =>
    runtime.onChange(() => {
      invalidateOpenSpecCli()
      reads.invalidateAll()
      overviews.clear()
    })
  if (typeof ctx.effect === 'function') ctx.effect(subscribe)
  else subscribe()
  const routeHandlers: readonly FetchRoute[] = [
    {
      path: CHANGES_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const resolved = readWorkspaceOf(services, request)
        if ('response' in resolved) return resolved.response
        const workspace = resolved.workspace
        const params = new URL(request.url).searchParams
        const rowName = params.get('row')
        if (rowName !== null) {
          // One affected row after a save: the CLI-confirmed name gates the
          // read and only that row's files are enriched.
          try {
            const result = await routeRead(
              reads,
              workspace,
              request,
              `row:${rowName}`,
              async (fresh) => {
                const rows = await workspaceActiveRows(reads, workspace, fresh)
                const row = rows.value.find((entry) => entry.name === rowName)
                if (row === undefined) return { row: null, removed: true }
                const status = reviewStatusOf(ctx)
                const reviewFacts = startReviewFacts(workspace, status, [row.name])
                const [enriched] = await enrichActiveChanges(workspace, [row])
                const listed = await attachReviewFacts(
                  {
                    changes: enriched === undefined ? [] : [enriched],
                    archived: [],
                    counts: {
                      active: rows.value.length,
                      archived: 0,
                      capabilities: 0,
                    },
                  },
                  status,
                  reviewFacts,
                )
                return {
                  row: listed.changes[0] ?? null,
                  ...(status === undefined ? {} : { reviewAvailable: true }),
                }
              },
              // One active row's files changed; the archive tree and accepted
              // capabilities did not, so those retained reads stay valid.
              ['producers', 'capabilities'],
            )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          } catch (error) {
            return errorResponse(error, 'The change row could not be read.')
          }
        }
        const mode =
          params.get('active') === '1'
            ? 'active'
            : params.get('preview') === '1'
              ? 'preview'
              : params.get('totals') === '1'
                ? 'totals'
                : params.get('archive') === '1'
                  ? 'archive'
                  : 'full'
        try {
          if (mode === 'full') {
            const result = await routeRead(reads, workspace, request, 'changes', async (fresh) => {
              const rows = workspaceMembership(reads, workspace, fresh).then((read) => read.value)
              const capabilities = workspaceCapabilities(reads, workspace, fresh).then(
                (read) => read.value,
              )
              return withReviewFacts(
                await listWorkspaceChanges(workspace, { rows, capabilities }),
                workspace,
                reviewStatusOf(ctx),
              )
            })
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          }
          const totalsSegment = params.get('segment')
          const result = await routeRead(
            reads,
            workspace,
            request,
            mode === 'totals' ? `changes:totals:${totalsSegment ?? 'all'}` : `changes:${mode}`,
            async (fresh): Promise<WorkspaceChangeList | Record<string, unknown>> => {
              if (mode === 'totals') {
                // Each family is counted by its own read, so one failing
                // inventory leaves the other total usable.
                const segment = totalsSegment
                if (segment === 'archive') {
                  const rows = await workspaceMembership(reads, workspace, fresh)
                  return { counts: { archived: rows.value.archived.length }, pending: [] }
                }
                if (segment === 'specs') {
                  const capabilities = await workspaceCapabilities(reads, workspace, fresh)
                  return { counts: { capabilities: capabilities.value.length }, pending: [] }
                }
                const [rows, capabilities] = await Promise.all([
                  workspaceMembership(reads, workspace, fresh),
                  workspaceCapabilities(reads, workspace, fresh),
                ])
                return {
                  counts: {
                    active: rows.value.changes.length,
                    archived: rows.value.archived.length,
                    capabilities: capabilities.value.length,
                  },
                  pending: [],
                }
              }
              if (mode === 'preview') {
                // The empty Changes view previews the newest archived cards; its
                // own read keeps them off the active paint and the counters.
                const all = await workspaceMembership(reads, workspace, fresh)
                const capabilitiesKnown = reads.retained<CapabilitySummary[]>(
                  workspace,
                  'capabilities',
                )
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
                }
                return {
                  ...(await withReviewFacts(list, workspace, reviewStatusOf(ctx))),
                  preview: true,
                }
              }
              if (mode === 'archive') {
                const [rows, capabilities] = await Promise.all([
                  workspaceMembership(reads, workspace, fresh),
                  workspaceCapabilities(reads, workspace, fresh),
                ])
                return withReviewFacts(
                  {
                    changes: [],
                    archived: await enrichArchivedChanges(workspace, rows.value.archived),
                    counts: {
                      active: rows.value.changes.length,
                      archived: rows.value.archived.length,
                      capabilities: capabilities.value.length,
                    },
                    pending: [],
                  },
                  workspace,
                  reviewStatusOf(ctx),
                )
              }
              // Active paint: one active CLI list and active-row file facts. A
              // known total is used as is; an unknown one is reported as pending
              // and loaded by its own totals read after paint. The empty view's
              // archive preview is another after-paint read, never a wait here.
              const active = await workspaceActiveRows(reads, workspace, fresh)
              const status = reviewStatusOf(ctx)
              const reviewFacts = startReviewFacts(
                workspace,
                status,
                active.value.map((row) => row.name),
              )
              const changes = await enrichActiveChanges(workspace, active.value)
              const archivedKnown = reads.retained<WorkspaceChangeRows>(workspace, 'rows')
              const capabilitiesKnown = reads.retained<CapabilitySummary[]>(
                workspace,
                'capabilities',
              )
              const archivedCount = archivedKnown?.value.archived.length
              const pending: ('archive' | 'specs')[] = []
              if (archivedCount === undefined) pending.push('archive')
              if (capabilitiesKnown === undefined) pending.push('specs')
              return attachReviewFacts(
                {
                  changes,
                  archived: [],
                  counts: {
                    active: changes.length,
                    archived: archivedCount ?? 0,
                    capabilities: capabilitiesKnown?.value.length ?? 0,
                  },
                  pending,
                },
                status,
                reviewFacts,
              )
            },
          )
          return jsonResponse(200, {
            ...result.value,
            ...readResponse(workspace, result.version),
          })
        } catch (error) {
          return errorResponse(error, 'The change list could not be read.')
        }
      },
    },
    {
      path: CHANGE_DETAIL_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const resolved = readWorkspaceOf(services, request)
        if ('response' in resolved) return resolved.response
        const workspace = resolved.workspace
        const params = new URL(request.url).searchParams
        const name = params.get('name')
        if (name === null || name === '') {
          return jsonResponse(400, { error: 'A change name is required.' })
        }
        const archived = params.get('archived') === '1'
        const family = archived ? 'archived' : 'active'
        const observe = params.get('observe')
        const vanished = observe !== null && observationHasAbsence(observe)
        // Only a confirmed save refresh may read known text against the last
        // confirmed membership while its replacement CLI list is still running.
        // Manual Refresh, Retry, visibility returns and part reads must check
        // the current family membership before any file access.
        const saveUpdate = params.get('fresh') === '1' && observe !== null
        const requestedArtifact = params.get('artifact')
        const artifact =
          requestedArtifact === 'auto' || requestedArtifact === null
            ? undefined
            : isChangeArtifact(requestedArtifact)
              ? requestedArtifact
              : 'invalid'
        if (artifact === 'invalid') {
          return jsonResponse(400, { error: 'The requested artifact is not a known kind.' })
        }
        // A previously confirmed membership may authorize files of a known name
        // while a fresh progress read is still running; a new name never is.
        const confirmedRows = (): WorkspaceChangeRows | undefined => {
          if (archived) {
            const rows = reads.lastConfirmed<WorkspaceChangeRows>(workspace, 'rows')
            return rows === undefined ? undefined : { changes: [], archived: [...rows.archived] }
          }
          const active =
            reads.lastConfirmed<readonly WorkspaceChangeRow[]>(workspace, 'activeRows') ??
            reads.lastConfirmed<WorkspaceChangeRows>(workspace, 'rows')?.changes
          return active === undefined ? undefined : { changes: [...active], archived: [] }
        }
        const rowsFor = async (
          fresh: boolean,
          allowKnown: boolean,
        ): Promise<{ readonly value: WorkspaceChangeRows; readonly known: boolean }> => {
          if (allowKnown && !vanished) {
            const known = confirmedRows()
            const family =
              known === undefined ? undefined : archived ? known.archived : known.changes
            if (known !== undefined && family?.some((row) => row.name === name) === true) {
              return { value: known, known: true }
            }
          }
          const membership = archived
            ? await workspaceMembership(reads, workspace, fresh)
            : await workspaceActiveMembership(reads, workspace, fresh)
          return { value: membership.value, known: false }
        }
        try {
          const requireCurrentMembership = async (): Promise<void> => {
            const membership = await rowsFor(false, false)
            const familyRows = archived ? membership.value.archived : membership.value.changes
            if (!familyRows.some((row) => row.name === name)) {
              throw new UnreportedItemError(
                archived ? unreportedArchivedChangeMessage(name) : unreportedChangeMessage(name),
              )
            }
          }
          if (params.get('fast') === '1') {
            const runFast = async (fresh: boolean) => {
              const membership = await rowsFor(fresh, saveUpdate)
              const rows = membership.value
              const progressPending = membership.known
              const pending =
                requestedArtifact === null
                  ? archived
                    ? ['tasks', 'commit']
                    : ['deltas', 'tasks', 'commit']
                  : ['bodies', 'deltas', 'tasks', 'commit']
              return {
                change: await readWorkspaceChangeHeader(workspace, name, archived, {
                  rows,
                  ...(requestedArtifact === null ? {} : { artifact: artifact ?? 'auto' }),
                }),
                // An artifact request marks a Host that reads parts on demand:
                // the rest are deferred and advertised by name.
                pending: progressPending ? [...pending, 'progress'] : pending,
                ...(requestedArtifact === null ? {} : { parts: true }),
              }
            }
            if (!saveUpdate && !forcedReadReconciles(reads, workspace, request)) {
              await requireCurrentMembership()
            }
            const result = saveUpdate
              ? await previewRead(
                  reads,
                  workspace,
                  request,
                  [],
                  `change-header:${family}:${name}:${requestedArtifact ?? 'legacy'}`,
                  name,
                  archived,
                  () => runFast(false),
                )
              : await routeRead(
                  reads,
                  workspace,
                  request,
                  `change-header:${family}:${name}:${requestedArtifact ?? 'legacy'}`,
                  runFast,
                )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
              ...(reviewStatusOf(ctx) === undefined ? {} : { reviewAvailable: true }),
            })
          }
          if (params.get('rest') === '1') {
            const result = await routeRead(
              reads,
              workspace,
              request,
              `change-extra:${family}:${name}`,
              async (fresh) => {
                const rows = archived
                  ? await workspaceMembership(reads, workspace, fresh)
                  : await workspaceActiveMembership(reads, workspace, fresh)
                return {
                  extra: await readWorkspaceChangeExtra(workspace, name, archived, {
                    rows: rows.value,
                  }),
                }
              },
            )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          }
          const part = params.get('part')
          if (part !== null) {
            if (!isChangePart(part)) {
              return jsonResponse(400, { error: 'The requested part is not known.' })
            }
            const runPart = async (fresh: boolean) => {
              if (part === 'progress') {
                const rows = archived
                  ? await workspaceMembership(reads, workspace, fresh)
                  : await workspaceActiveMembership(reads, workspace, fresh)
                const familyRows = archived ? rows.value.archived : rows.value.changes
                const row = familyRows.find((entry) => entry.name === name)
                if (row === undefined) {
                  throw new UnreportedItemError(
                    archived
                      ? unreportedArchivedChangeMessage(name)
                      : unreportedChangeMessage(name),
                  )
                }
                return {
                  progress: {
                    status: row.status,
                    completedTasks: row.completedTasks,
                    totalTasks: row.totalTasks,
                    phase: changePhase({ ...row, archived }),
                  },
                }
              }
              const rows = await rowsFor(fresh, saveUpdate)
              const options = { rows: rows.value }
              switch (part) {
                case 'bodies':
                  return {
                    bodies: await readWorkspaceChangeBodies(workspace, name, archived, options),
                  }
                case 'deltas':
                  return {
                    deltas: await readWorkspaceChangeDeltas(workspace, name, archived, options),
                  }
                case 'tasks':
                  return {
                    taskFiles: await readWorkspaceChangeTasks(workspace, name, archived, options),
                  }
                case 'commit':
                  return {
                    commit: await readWorkspaceChangeCommit(workspace, name, archived, options),
                  }
              }
            }
            if (!saveUpdate && !forcedReadReconciles(reads, workspace, request)) {
              await requireCurrentMembership()
            }
            const result = saveUpdate
              ? await previewRead(
                  reads,
                  workspace,
                  request,
                  [],
                  `change-${part}:${family}:${name}`,
                  name,
                  archived,
                  () => runPart(false),
                )
              : await routeRead(
                  reads,
                  workspace,
                  request,
                  `change-${part}:${family}:${name}`,
                  runPart,
                )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          }
          const result = await routeRead(
            reads,
            workspace,
            request,
            `change:${family}:${name}`,
            async (fresh) => {
              const rows = archived
                ? await workspaceMembership(reads, workspace, fresh)
                : await workspaceActiveMembership(reads, workspace, fresh)
              return {
                change: await readWorkspaceChange(workspace, name, archived, { rows: rows.value }),
              }
            },
          )
          return jsonResponse(200, {
            ...result.value,
            ...readResponse(workspace, result.version),
            ...(reviewStatusOf(ctx) === undefined ? {} : { reviewAvailable: true }),
          })
        } catch (error) {
          return readErrorResponse(error, 'The change could not be read.')
        }
      },
    },
    {
      path: SPECS_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const resolved = readWorkspaceOf(services, request)
        if ('response' in resolved) return resolved.response
        const workspace = resolved.workspace
        const params = new URL(request.url).searchParams
        const id = params.get('id')
        if (id === '') {
          return jsonResponse(400, { error: 'A capability id is required.' })
        }
        try {
          if (id === null) {
            const result = await routeRead(
              reads,
              workspace,
              request,
              'specs',
              async (fresh): Promise<Record<string, unknown>> => {
                const [capabilities, rows, producers] = await Promise.all([
                  workspaceCapabilities(reads, workspace, fresh).then((read) => read.value),
                  workspaceMembership(reads, workspace, fresh).then((read) => read.value),
                  workspaceProducers(reads, workspace, fresh).then((read) => read.value),
                ])
                return {
                  capabilities: await listWorkspaceCapabilityRows(workspace, {
                    inventory: capabilities,
                    rows,
                    producers,
                    overview: (capabilityId) => overviewOf(workspace, capabilityId),
                  }),
                }
              },
            )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          }
          // The inventory alone validates the id, so an unreported capability
          // never starts membership, producer or history reads.
          const inventoryAndRest = async (fresh: boolean): Promise<CapabilityReadOptions> => {
            const inventory = await workspaceCapabilities(reads, workspace, fresh).then(
              (read) => read.value,
            )
            assertReportedCapability(inventory, id)
            const [rows, producers] = await Promise.all([
              workspaceMembership(reads, workspace, fresh).then((read) => read.value),
              workspaceProducers(reads, workspace, fresh).then((read) => read.value),
            ])
            return { inventory, rows, producers }
          }
          if (params.get('fast') === '1') {
            const result = await routeRead(
              reads,
              workspace,
              request,
              `spec-header:${id}`,
              async (fresh) => ({
                capability: await readWorkspaceCapabilityHeader(workspace, id, {
                  inventory: await workspaceCapabilities(reads, workspace, fresh).then(
                    (read) => read.value,
                  ),
                }),
                pending: ['purpose', 'requirements', 'history', 'commit'],
              }),
            )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          }
          if (params.get('rest') === '1') {
            const result = await routeRead(
              reads,
              workspace,
              request,
              `spec-extra:${id}`,
              async (fresh) => ({
                extra: await readWorkspaceCapabilityExtra(
                  workspace,
                  id,
                  await inventoryAndRest(fresh),
                ),
              }),
            )
            return jsonResponse(200, {
              ...result.value,
              ...readResponse(workspace, result.version),
            })
          }
          const result = await routeRead(
            reads,
            workspace,
            request,
            `spec:${id}`,
            async (fresh) => ({
              capability: await readWorkspaceCapability(
                workspace,
                id,
                await inventoryAndRest(fresh),
              ),
            }),
          )
          return jsonResponse(200, {
            ...result.value,
            ...readResponse(workspace, result.version),
          })
        } catch (error) {
          return readErrorResponse(error, 'The capability could not be read.')
        }
      },
    },
    {
      path: ARCHIVE_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        let body: unknown
        try {
          body = await request.json()
        } catch {
          return jsonResponse(400, { error: 'The archive request body must be JSON.' })
        }
        const sessionId = isRecord(body) && typeof body.session === 'string' ? body.session : ''
        const name = isRecord(body) && typeof body.name === 'string' ? body.name.trim() : ''
        // The card's own workspace identity, when the client sends one. It is
        // compared before the membership read, the gate and the CLI, so a card
        // painted for a root the session has since left cannot archive a
        // same-named change in the new one.
        const claimed =
          isRecord(body) && typeof body.workspace === 'string' ? body.workspace : undefined
        if (sessionId === '' || name === '') {
          return jsonResponse(400, { error: 'A session id and a change name are required.' })
        }
        const resolved = liveWorkspace(services, sessionId)
        if ('response' in resolved) return resolved.response
        const workspace = canonicalWorkspace(resolved.workspace)
        if (claimed !== undefined && claimed !== workspaceIdentity(workspace)) {
          return jsonResponse(409, {
            error: boundedReason(
              'The change belongs to a workspace this session has left; the list was refreshed.',
            ),
            code: 'workspace',
          })
        }
        // The archive decision needs the CLI's own membership and counts, not the
        // card facts, and it must observe the CLI now: a read started before the
        // click can still finish with the state the user saw, so joining it would
        // archive on a stale completion. The decision therefore reads directly
        // and never joins the shared reads.
        let listed: WorkspaceChangeRows
        try {
          listed = await readWorkspaceChangeRows(workspace)
        } catch (error) {
          if (error instanceof Error && error.message === NO_LOCAL_ROOT_MESSAGE) {
            return jsonResponse(500, { error: error.message, code: 'root' })
          }
          return errorResponse(error, 'The change list could not be read.')
        }
        const change = listed.changes.find((row) => row.name === name)
        if (change === undefined) {
          return jsonResponse(409, {
            error: boundedReason(`The change "${name}" is not an active change in this workspace.`),
            code: 'absent',
          })
        }
        if (change.totalTasks === 0 || change.completedTasks !== change.totalTasks) {
          return jsonResponse(409, {
            error: boundedReason(
              `The change "${name}" is not complete (${String(change.completedTasks)}/${String(change.totalTasks)} tasks done); every task must be complete before it can be archived.`,
            ),
          })
        }
        const gate = archiveGateOf(ctx)
        if (gate !== undefined) {
          let decision: Awaited<ReturnType<ArchiveGateService['authorizeAndCheck']>>
          try {
            decision = await gate.authorizeAndCheck(workspace, name)
          } catch (error) {
            return errorResponse(error, 'The archive gate could not be evaluated.')
          }
          if (!decision.ok) return jsonResponse(409, { error: boundedReason(decision.reason) })
        }
        // The engine gate above may have completed pending rollback recovery.
        // Any remaining pending/malformed journal data, or the same guard when
        // the engine service is absent, refuses the move here.
        const pendingRefusal = pendingRollbackRefusal(workspace, name)
        if (pendingRefusal !== undefined) {
          return jsonResponse(409, {
            error: boundedReason(`The archive of "${name}" is refused: ${pendingRefusal}.`),
          })
        }
        // The archive family before the CLI call distinguishes the newly added
        // row from a pre-existing archive with the same base name.
        const archivedBefore: ReadonlySet<string> | undefined = new Set(
          listed.archived.map((row) => row.name),
        )
        try {
          await archiveWorkspaceChange(workspace, name)
        } catch (error) {
          return jsonResponse(409, {
            error: boundedReason(error instanceof Error ? error.message : String(error)),
          })
        }
        // Every session of this workspace must see the row leave Changes and
        // enter Archive: the write advances the shared version and drops the
        // data read before it. The real version is reported to the client so it
        // never has to invent one (which would make every reply look obsolete).
        reads.invalidate(workspace)
        // The CLI renames the directory `<date>-<name>`; report the newly added
        // row so the client can open the real archived tab. A failed confirmation
        // read, or no identifiable new row, succeeds without an address: a
        // fabricated name is not a valid archived address.
        let archivedName: string | undefined
        try {
          archivedName = (await workspaceMembership(reads, workspace, true)).value.archived
            .filter((row) => !archivedBefore.has(row.name))
            .find((row) => row.name.replace(/^\d{4}-\d{2}-\d{2}-/u, '') === name)?.name
        } catch {
          archivedName = undefined
        }
        return jsonResponse(200, {
          ok: true,
          version: reads.versionOf(workspace),
          ...(archivedName === undefined ? {} : { name: archivedName }),
        })
      },
    },
  ]
  const routes: readonly FetchRoute[] = routeHandlers.map((route) => ({
    ...route,
    fetch: (request: Request) =>
      withRuntime(runtime, contextStatus, ctx, () => route.fetch(request)),
  }))
  for (const route of routes) {
    const register = (): (() => void) => services.connection.fetch.register(route)
    if (typeof ctx.effect === 'function') {
      ctx.effect(register)
    } else {
      // A minimal host stub exposes get() only; registering is still safe.
      register()
    }
  }
}

/**
 * Register the read-only rulebook route without requiring an OpenSpec runtime
 * or a live session. The settings page must still explain the managed rules
 * while installation is pending or unavailable.
 */
export function registerRulebookRoute(
  ctx: Context,
  runtime: OpenSpecRuntimeManager,
  guidance: string,
): void {
  const connection = ctx.get('connection') as
    | { readonly fetch?: { register(route: FetchRoute): () => void } }
    | undefined
  const registry = connection?.fetch
  if (registry === undefined || typeof registry.register !== 'function') {
    if (typeof ctx.inject !== 'function') return
    ctx.inject(['connection'], (serviceCtx) => {
      registerRulebookRoute(serviceCtx, runtime, guidance)
    })
    return
  }
  const route: FetchRoute = {
    path: RULES_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch() {
      return jsonResponse(200, buildOpenSpecRulebook(guidance, runtime.status()))
    },
  }
  const register = (): (() => void) => registry.register(route)
  if (typeof ctx.effect === 'function') ctx.effect(register)
  else register()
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
export function registerChangeRoute(
  ctx: Context,
  runtime: OpenSpecRuntimeManager,
  contextStatus: ContextSyncMonitor,
): void {
  if (changeRouteServices(ctx) !== undefined) {
    registerRoutes(ctx, runtime, contextStatus)
    return
  }
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection', 'agents', 'workingDirectory'], (serviceCtx) => {
    registerRoutes(serviceCtx, runtime, contextStatus)
  })
}
