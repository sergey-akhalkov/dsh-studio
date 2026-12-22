/**
 * Shared GitHub Actions evidence for confirmed release closeout completion.
 *
 * The close-issues job succeeding in the original push run (any attempt), or in
 * a verified later successful recovery dispatch for any recovery stage, proves
 * the closeout stage completed. Run-level success alone is insufficient: a
 * rerun can skip close-issues when the Release already exists. Unreadable job
 * evidence is unavailable evidence, never confirmed non-completion. Current
 * issue state alone cannot distinguish an interrupted closeout from an owner
 * reopening a released issue.
 */

export interface CloseoutCommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type CloseoutCommand = (command: string, args: readonly string[]) => CloseoutCommandResult

export type CloseoutCompletion =
  | { readonly ok: true; readonly completed: boolean }
  | { readonly ok: false; readonly reason: string }

const RECOVERY_TITLE = /^release recovery ([0-9a-f]{40}) (release|close-issues|publish)$/u
const RUN_FIELDS =
  'databaseId,status,conclusion,url,name,headSha,displayTitle,event,createdAt,attempt'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function detailOf(result: CloseoutCommandResult): string {
  return (result.stderr || result.stdout).trim().split('\n')[0]?.trim().slice(0, 300) ?? ''
}

function runNumericId(entry: Record<string, unknown>): number | undefined {
  const id = entry.databaseId
  const value =
    typeof id === 'number' ? id : typeof id === 'string' && /^\d+$/u.test(id) ? Number(id) : NaN
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function runCreatedAt(entry: Record<string, unknown>): number | undefined {
  if (typeof entry.createdAt !== 'string') return undefined
  const at = Date.parse(entry.createdAt)
  return Number.isNaN(at) ? undefined : at
}

function runAttempt(entry: Record<string, unknown>): number {
  const raw = entry.attempt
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

type RunsRead =
  | { readonly ok: true; readonly runs: unknown[] }
  | { readonly ok: false; readonly reason: string }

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

/** Check whether closeout already completed for the original release SHA. */
export function confirmedCloseoutCompletion(input: {
  readonly command: CloseoutCommand
  readonly repository: string
  readonly sha: string
}): CloseoutCompletion {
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
  const recovery = readRuns({
    command: input.command,
    repository: input.repository,
    sha: input.sha,
    event: 'workflow_dispatch',
    limit: 50,
  })
  if (!recovery.ok) return recovery
  for (const entry of recovery.runs) {
    if (
      !isRecord(entry) ||
      entry.event !== 'workflow_dispatch' ||
      entry.status !== 'completed' ||
      entry.conclusion !== 'success' ||
      typeof entry.displayTitle !== 'string'
    ) {
      continue
    }
    const match = RECOVERY_TITLE.exec(entry.displayTitle.trim())
    if (match === null || match[1] !== input.sha) continue
    if (originalPushRun !== undefined && !runLaterThan(entry, originalPushRun)) continue
    const proof = runCloseoutProof(input.command, entry)
    if (proof.status === 'confirmed') return { ok: true, completed: true }
    if (evidence.status !== 'unavailable' && proof.status === 'unavailable') evidence = proof
  }
  if (evidence.status === 'unavailable') return { ok: false, reason: evidence.reason }
  return { ok: true, completed: false }
}
