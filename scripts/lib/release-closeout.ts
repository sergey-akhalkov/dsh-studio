/**
 * Shared GitHub Actions evidence for confirmed release closeout completion.
 *
 * The close-issues job succeeding in the original push run (any attempt) proves
 * closeout completed. When the original push run is the failure boundary, any
 * confirmed close-issues job success in a verified later recovery dispatch for
 * any recovery stage proves completion permanently, even when newer recoveries
 * after that boundary skipped or failed closeout. Without the original push run
 * there is no boundary to rule out stale evidence unless a persisted
 * closeout-failure commit status supplies the boundary; the close-issues job
 * publishes that status, so it survives even when the original push run
 * disappears. Run-level success alone is insufficient: a rerun can skip
 * close-issues when the Release already exists. Unreadable job evidence is
 * unavailable evidence, never confirmed non-completion. Current issue state
 * alone cannot distinguish an interrupted closeout from an owner reopening a
 * released issue.
 */

export interface CloseoutCommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type CloseoutCommand = (command: string, args: readonly string[]) => CloseoutCommandResult

export type CloseoutCompletion =
  | { readonly ok: true; readonly completed: boolean; readonly ambiguous?: boolean }
  | { readonly ok: false; readonly reason: string }

const RECOVERY_TITLE = /^release recovery ([0-9a-f]{40}) (release|close-issues|publish)$/u
const RUN_FIELDS =
  'databaseId,status,conclusion,url,name,headSha,displayTitle,event,createdAt,attempt'
const RECOVERY_RUN_JQ =
  '{total_count: .total_count, workflow_runs: [.workflow_runs[] | {id, status, conclusion, html_url, display_title, event, head_sha, name, run_attempt, created_at}]}'
const RECOVERY_PAGE_SIZE = 100
const RECOVERY_MAX_PAGES = 1000
const STATUS_PAGE_SIZE = 100
const STATUS_MAX_PAGES = 1000
const CLOSEOUT_CONTEXT = 'dsh-studio/closeout'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function detailOf(result: CloseoutCommandResult): string {
  return (result.stderr || result.stdout).trim().split('\n')[0]?.trim().slice(0, 300) ?? ''
}

function runNumericId(entry: Record<string, unknown>): number | undefined {
  const id = entry.databaseId ?? entry.id
  const value =
    typeof id === 'number' ? id : typeof id === 'string' && /^\d+$/u.test(id) ? Number(id) : NaN
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function runCreatedAt(entry: Record<string, unknown>): number | undefined {
  const raw = entry.createdAt ?? entry.created_at
  if (typeof raw !== 'string') return undefined
  const at = Date.parse(raw)
  return Number.isNaN(at) ? undefined : at
}

function runAttempt(entry: Record<string, unknown>): number {
  const raw = entry.attempt ?? entry.run_attempt
  const value =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^[1-9]\d*$/u.test(raw)
        ? Number(raw)
        : NaN
  return Number.isSafeInteger(value) && value >= 1 ? value : 1
}

function closeoutJobOutcome(payload: unknown): 'success' | 'none' | undefined {
  const jobs = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.jobs)
      ? payload.jobs
      : undefined
  if (jobs === undefined) return undefined
  return jobs.some(
    (job) =>
      isRecord(job) &&
      job.name === 'close-issues' &&
      job.conclusion === 'success' &&
      (job.status === undefined || job.status === 'completed'),
  )
    ? 'success'
    : 'none'
}

type JobProof =
  | { readonly status: 'confirmed' }
  | { readonly status: 'not_completed' }
  | { readonly status: 'unavailable'; readonly reason: string }

/** Read one run's closeout job outcome across every attempt, newest first. */
function runCloseoutProof(
  command: CloseoutCommand,
  run: Record<string, unknown> | undefined,
): JobProof {
  if (run === undefined) return { status: 'not_completed' }
  const id = runNumericId(run)
  if (id === undefined) {
    return { status: 'unavailable', reason: 'a release workflow run has no readable run id' }
  }
  const latestAttempt = runAttempt(run)
  let unavailable: string | undefined
  for (let attempt = latestAttempt; attempt >= 1; attempt -= 1) {
    const args = ['run', 'view', String(id)]
    if (latestAttempt > 1) args.push('--attempt', String(attempt))
    args.push('--json', 'jobs')
    const viewed = command('gh', args)
    if (viewed.status !== 0) {
      unavailable ??= `the close-issues job evidence for run ${String(id)} attempt ${String(attempt)} could not be read: ${detailOf(viewed) || `exit ${String(viewed.status ?? 'none')}`}`
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(viewed.stdout)
    } catch {
      unavailable ??= `the close-issues job evidence for run ${String(id)} attempt ${String(attempt)} returned unreadable JSON`
      continue
    }
    const outcome = closeoutJobOutcome(parsed)
    if (outcome === 'success') return { status: 'confirmed' }
    if (outcome === undefined) {
      unavailable ??= `the close-issues job evidence for run ${String(id)} attempt ${String(attempt)} returned no job list`
    }
  }
  return unavailable === undefined
    ? { status: 'not_completed' }
    : { status: 'unavailable', reason: unavailable }
}

function runLaterThan(
  candidate: Record<string, unknown>,
  original: Record<string, unknown>,
): boolean {
  const candidateId = runNumericId(candidate)
  const originalId = runNumericId(original)
  if (candidateId !== undefined && originalId !== undefined) return candidateId > originalId
  const candidateAt = runCreatedAt(candidate)
  const originalAt = runCreatedAt(original)
  if (candidateAt !== undefined && originalAt !== undefined) return candidateAt > originalAt
  return false
}

function runAtOrBefore(
  candidate: Record<string, unknown>,
  original: Record<string, unknown>,
): boolean {
  const candidateId = runNumericId(candidate)
  const originalId = runNumericId(original)
  if (candidateId !== undefined && originalId !== undefined) return candidateId <= originalId
  const candidateAt = runCreatedAt(candidate)
  const originalAt = runCreatedAt(original)
  if (candidateAt !== undefined && originalAt !== undefined) return candidateAt <= originalAt
  return false
}

function normalizeRecoveryRun(entry: Record<string, unknown>): Record<string, unknown> {
  return {
    ...entry,
    ...(entry.id !== undefined && entry.databaseId === undefined ? { databaseId: entry.id } : {}),
    ...(typeof entry.html_url === 'string' && entry.url === undefined
      ? { url: entry.html_url }
      : {}),
    ...(typeof entry.display_title === 'string' && entry.displayTitle === undefined
      ? { displayTitle: entry.display_title }
      : {}),
    ...(typeof entry.head_sha === 'string' && entry.headSha === undefined
      ? { headSha: entry.head_sha }
      : {}),
    ...(typeof entry.created_at === 'string' && entry.createdAt === undefined
      ? { createdAt: entry.created_at }
      : {}),
    ...(entry.run_attempt !== undefined && entry.attempt === undefined
      ? { attempt: entry.run_attempt }
      : {}),
  }
}

type RunsRead =
  | { readonly ok: true; readonly runs: unknown[] }
  | { readonly ok: false; readonly reason: string }

type CloseoutStatusRead =
  | { readonly ok: true; readonly kind: 'none' | 'success' }
  | { readonly ok: true; readonly kind: 'failure'; readonly createdAt: number }
  | { readonly ok: false; readonly reason: string }

type RecoveryPageRead =
  | { readonly ok: true; readonly runs: unknown[]; readonly totalCount?: number }
  | { readonly ok: false; readonly reason: string }

function readCloseoutStatus(input: {
  readonly command: CloseoutCommand
  readonly repository: string
  readonly sha: string
}): CloseoutStatusRead {
  const repository = input.repository !== '' ? input.repository : '{owner}/{repo}'
  let failureAt: number | undefined
  for (let page = 1; ; page += 1) {
    if (page > STATUS_MAX_PAGES) {
      return {
        ok: false,
        reason: `the closeout commit statuses for ${input.sha} exceeded ${String(STATUS_MAX_PAGES * STATUS_PAGE_SIZE)} statuses before a closeout success could be ruled out`,
      }
    }
    const endpoint = `repos/${repository}/commits/${input.sha}/statuses?per_page=${String(STATUS_PAGE_SIZE)}&page=${String(page)}`
    const result = input.command('gh', ['api', endpoint])
    if (result.status !== 0) {
      return {
        ok: false,
        reason: `the closeout commit statuses for ${input.sha} could not be read: ${detailOf(result)}`,
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(result.stdout)
    } catch {
      return {
        ok: false,
        reason: `the closeout commit statuses for ${input.sha} returned unreadable JSON`,
      }
    }
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        reason: `the closeout commit statuses for ${input.sha} returned no status list`,
      }
    }
    for (const entry of parsed) {
      if (!isRecord(entry)) {
        return {
          ok: false,
          reason: `the closeout commit statuses for ${input.sha} returned a malformed status entry`,
        }
      }
      if (entry.context !== CLOSEOUT_CONTEXT) continue
      // Success is irreversible: keep scanning older pages for it past newer failures.
      if (entry.state === 'success') return { ok: true, kind: 'success' }
      if (entry.state === 'failure') {
        const raw = entry.created_at ?? entry.createdAt
        const createdAt = typeof raw === 'string' ? Date.parse(raw) : NaN
        if (Number.isNaN(createdAt)) {
          return {
            ok: false,
            reason: `the closeout commit statuses for ${input.sha} returned a closeout failure without a readable timestamp`,
          }
        }
        failureAt ??= createdAt
      }
    }
    if (parsed.length < STATUS_PAGE_SIZE) {
      return failureAt === undefined
        ? { ok: true, kind: 'none' }
        : { ok: true, kind: 'failure', createdAt: failureAt }
    }
  }
}

type RecoveryBoundary =
  | { readonly kind: 'run'; readonly run: Record<string, unknown> }
  | { readonly kind: 'time'; readonly at: number }

function recoveryAfterBoundary(
  entry: Record<string, unknown>,
  boundary: RecoveryBoundary,
): boolean {
  if (boundary.kind === 'run') return runLaterThan(entry, boundary.run)
  const at = runCreatedAt(entry)
  return at !== undefined && at > boundary.at
}

function recoveryAtOrBeforeBoundary(
  entry: Record<string, unknown>,
  boundary: RecoveryBoundary,
): boolean {
  if (boundary.kind === 'run') return runAtOrBefore(entry, boundary.run)
  const at = runCreatedAt(entry)
  return at !== undefined && at <= boundary.at
}

function readRuns(input: {
  readonly command: CloseoutCommand
  readonly repository: string
  readonly sha: string
  readonly event: 'push' | 'workflow_dispatch'
  readonly commit?: string
  readonly limit: number
}): RunsRead {
  const args = ['run', 'list', '--workflow', 'release.yml', '--event', input.event]
  if (input.commit !== undefined) args.push('--commit', input.commit)
  if (input.repository !== '') args.push('--repo', input.repository)
  args.push('--limit', String(input.limit), '--json', RUN_FIELDS)
  const result = input.command('gh', args)
  if (result.status !== 0) {
    return {
      ok: false,
      reason: `the release workflow ${input.event} runs for ${input.sha} could not be read: ${detailOf(result)}`,
    }
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        reason: `the release workflow ${input.event} runs for ${input.sha} returned no run list`,
      }
    }
    return { ok: true, runs: parsed }
  } catch {
    return {
      ok: false,
      reason: `the release workflow ${input.event} runs for ${input.sha} returned unreadable JSON`,
    }
  }
}

function readRecoveryPage(input: {
  readonly command: CloseoutCommand
  readonly repository: string
  readonly sha: string
  readonly page: number
}): RecoveryPageRead {
  const repository = input.repository !== '' ? input.repository : '{owner}/{repo}'
  const endpoint = `repos/${repository}/actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=${String(RECOVERY_PAGE_SIZE)}&page=${String(input.page)}`
  const result = input.command('gh', ['api', endpoint, '--jq', RECOVERY_RUN_JQ])
  if (result.status !== 0) {
    return {
      ok: false,
      reason: `the release workflow workflow_dispatch runs for ${input.sha} could not be read: ${detailOf(result)}`,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    return {
      ok: false,
      reason: `the release workflow workflow_dispatch runs for ${input.sha} returned unreadable JSON`,
    }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.workflow_runs)) {
    return {
      ok: false,
      reason: `the release workflow workflow_dispatch runs for ${input.sha} returned no run list`,
    }
  }
  const total = parsed.total_count
  if (
    total !== undefined &&
    (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0)
  ) {
    return {
      ok: false,
      reason: `the release workflow workflow_dispatch runs for ${input.sha} returned an invalid total count`,
    }
  }
  return {
    ok: true,
    runs: parsed.workflow_runs,
    ...(total === undefined ? {} : { totalCount: total }),
  }
}

/** Check whether closeout already completed for the original release SHA. */
export function confirmedCloseoutCompletion(input: {
  readonly command: CloseoutCommand
  readonly repository: string
  readonly sha: string
}): CloseoutCompletion {
  const status = readCloseoutStatus({
    command: input.command,
    repository: input.repository,
    sha: input.sha,
  })
  if (!status.ok) return status
  if (status.kind === 'success') return { ok: true, completed: true }
  const push = readRuns({
    command: input.command,
    repository: input.repository,
    sha: input.sha,
    event: 'push',
    commit: input.sha,
    limit: 10,
  })
  if (!push.ok) return push
  let originalPushRun: Record<string, unknown> | undefined
  for (const entry of push.runs) {
    if (!isRecord(entry) || entry.event !== 'push' || entry.headSha !== input.sha) continue
    if (originalPushRun === undefined || runLaterThan(entry, originalPushRun)) {
      originalPushRun = entry
    }
  }
  let evidence = runCloseoutProof(input.command, originalPushRun)
  if (evidence.status === 'confirmed') return { ok: true, completed: true }
  let boundary: RecoveryBoundary | undefined =
    originalPushRun === undefined ? undefined : { kind: 'run', run: originalPushRun }
  if (status.kind === 'failure') {
    const statusBoundary: RecoveryBoundary = { kind: 'time', at: status.createdAt }
    const originalAt = originalPushRun === undefined ? undefined : runCreatedAt(originalPushRun)
    if (boundary === undefined || originalAt === undefined || status.createdAt > originalAt) {
      boundary = statusBoundary
    }
  }
  const finish = (): CloseoutCompletion =>
    evidence.status === 'unavailable'
      ? { ok: false, reason: evidence.reason }
      : { ok: true, completed: false }
  let unconfirmedRecovery = false
  let fetched = 0
  for (let page = 1; ; page += 1) {
    if (page > RECOVERY_MAX_PAGES) {
      return {
        ok: false,
        reason: `the release workflow workflow_dispatch history for ${input.sha} exceeded ${String(RECOVERY_MAX_PAGES * RECOVERY_PAGE_SIZE)} runs before reaching the release boundary or closeout proof`,
      }
    }
    const recovery = readRecoveryPage({
      command: input.command,
      repository: input.repository,
      sha: input.sha,
      page,
    })
    if (!recovery.ok) return recovery
    fetched += recovery.runs.length
    let reachedBoundary = false
    for (const raw of recovery.runs) {
      if (!isRecord(raw)) {
        return {
          ok: false,
          reason: `the release workflow workflow_dispatch history for ${input.sha} returned a malformed run entry`,
        }
      }
      const entry = normalizeRecoveryRun(raw)
      if (boundary !== undefined) {
        if (recoveryAtOrBeforeBoundary(entry, boundary)) {
          reachedBoundary = true
          break
        }
        if (!recoveryAfterBoundary(entry, boundary)) continue
      }
      if (
        entry.event !== 'workflow_dispatch' ||
        entry.status !== 'completed' ||
        entry.conclusion !== 'success' ||
        typeof entry.displayTitle !== 'string'
      ) {
        continue
      }
      const match = RECOVERY_TITLE.exec(entry.displayTitle.trim())
      if (match === null || match[1] !== input.sha) continue
      const proof = runCloseoutProof(input.command, entry)
      if (proof.status === 'confirmed') {
        return boundary === undefined && unconfirmedRecovery
          ? { ok: true, completed: false, ambiguous: true }
          : { ok: true, completed: true }
      }
      if (proof.status === 'unavailable' && evidence.status !== 'unavailable') evidence = proof
      // Without a boundary, a skipped newest recovery cannot rule out an older real closeout.
      if (boundary === undefined) {
        if (proof.status === 'unavailable') return finish()
        unconfirmedRecovery = true
      }
      // With a boundary, keep scanning strictly later runs for confirmed closeout proof.
    }
    if (reachedBoundary) return finish()
    if (recovery.totalCount !== undefined) {
      if (fetched > recovery.totalCount) {
        return {
          ok: false,
          reason: `the release workflow workflow_dispatch history for ${input.sha} returned more runs than its total count`,
        }
      }
      if (fetched === recovery.totalCount) return finish()
      if (recovery.runs.length < RECOVERY_PAGE_SIZE) {
        return {
          ok: false,
          reason: `the release workflow workflow_dispatch history for ${input.sha} is truncated at ${String(fetched)} of ${String(recovery.totalCount)} runs before closeout proof`,
        }
      }
    } else if (recovery.runs.length < RECOVERY_PAGE_SIZE) {
      return finish()
    }
  }
}
