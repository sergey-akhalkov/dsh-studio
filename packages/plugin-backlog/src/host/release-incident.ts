import { createHash } from 'node:crypto'
import type { CommandRunner } from './command.js'
import { appTokenEnv } from './github.js'
import { sanitizePublicContent } from './publisher.js'
import type { ReleaseState } from './release-state.js'

/**
 * One GitHub App escalation issue per unresolved release incident.
 *
 * The incident identity is a stable hidden marker derived from the repository
 * and the release identity (run, baseline tag, version, planned head). Before
 * creating anything the helper searches existing issues for that marker, so a
 * repeated check, a restart, or an uncertain create response never duplicates
 * the escalation. An existing incident is updated only when its substantive
 * state changes; an unreadable API leaves the escalation pending.
 */

export function releaseIdentityOf(state: ReleaseState): string {
  return `${state.runId}/${state.baseline?.tag ?? 'untagged'}/${state.version}/${state.head}`
}

/** The stable hidden marker of one repository's release incident. */
export function incidentMarker(repository: string, identity: string): string {
  const repo = createHash('sha256').update(repository.trim()).digest('hex').slice(0, 16)
  const release = createHash('sha256').update(identity.trim()).digest('hex').slice(0, 16)
  return `<!-- dsh-studio:release-incident repo=${repo} release=${release} -->`
}

/** The substantive state that may change an incident's public payload. */
export function releaseIncidentSignature(state: ReleaseState): string {
  return [
    state.phase,
    state.lastErrorStage ?? '',
    state.lastError ?? '',
    state.workflowRun?.status ?? '',
    state.workflowRun?.conclusion ?? '',
    state.preparedCommit ?? '',
    state.version,
  ].join('|')
}

function incidentBody(repository: string, state: ReleaseState, marker: string): string {
  const baseline =
    state.baseline === undefined
      ? 'not established'
      : `${state.baseline.tag} (${state.baseline.commit.slice(0, 12)}, version ${state.baseline.version})`
  const stage = state.lastErrorStage ?? state.phase
  const lines = [
    `Release incident for ${repository === '' ? 'this repository' : repository}: the automated release is ${state.phase}.`,
    '',
    `- Baseline: ${baseline}`,
    `- Intended version: ${state.version === '' ? 'not selected' : state.version}`,
    `- Affected stage: ${stage}`,
    `- Planned head: ${state.head}`,
    ...(state.preparedCommit === undefined ? [] : [`- Prepared commit: ${state.preparedCommit}`]),
    ...(state.workflowRun?.url === undefined ? [] : [`- Workflow run: ${state.workflowRun.url}`]),
    ...(state.lastError === undefined ? [] : [`- Last error: ${state.lastError.slice(0, 300)}`]),
    '',
    'Recovery: run `backlog_release status` to reconcile the release, then follow the recovery procedure in docs/releasing.md. Do not move an existing tag or bump the version again before reconciliation.',
    '',
    marker,
  ]
  return lines.join('\n')
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export interface EnsureReleaseIncidentInput {
  readonly root: string
  readonly repository: string
  readonly state: ReleaseState
  readonly now: number
  readonly token: string
  readonly gh: CommandRunner
  readonly signal?: AbortSignal
}

export type ReleaseIncidentResult =
  | {
      readonly status: 'created' | 'updated' | 'unchanged'
      readonly marker: string
      readonly issue: number
      readonly url?: string
      readonly substantive: string
      readonly reason?: string
    }
  | {
      readonly status: 'pending' | 'rejected'
      readonly marker: string
      readonly issue?: number
      readonly url?: string
      readonly substantive: string
      readonly reason: string
    }

/**
 * Create or refresh the single escalation issue of one unresolved release
 * incident. The function never creates a second issue for the same marker.
 */
export async function ensureReleaseIncident(
  input: EnsureReleaseIncidentInput,
): Promise<ReleaseIncidentResult> {
  const identity = releaseIdentityOf(input.state)
  const marker = incidentMarker(input.repository, identity)
  const substantive = releaseIncidentSignature(input.state)
  const options = {
    cwd: input.root,
    env: appTokenEnv(input.token),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const fullBody = incidentBody(input.repository, input.state, marker)
  let body = fullBody
  const fullCheck = sanitizePublicContent(fullBody)
  if (!fullCheck.ok) {
    // The last error may carry a private path; keep the deterministic incident
    // payload without it rather than publishing the raw text.
    const withoutError = incidentBody(
      input.repository,
      { ...input.state, lastError: undefined },
      marker,
    )
    const retry = sanitizePublicContent(withoutError)
    if (!retry.ok) {
      return {
        status: 'rejected',
        marker,
        substantive,
        reason: `the release incident body was rejected by the public-content sanitizer (${retry.rule})`,
      }
    }
    body = withoutError
  }
  const listed = await input.gh.run(
    'gh',
    ['issue', 'list', '--state', 'all', '--limit', '100', '--json', 'number,body,url'],
    options,
  )
  if (listed.exitCode !== 0) {
    return {
      status: 'pending',
      marker,
      substantive,
      reason: `the release incident list could not be read: ${firstLine(listed.stderr)}; the escalation stays pending`,
    }
  }
  const parsed = parseJson(listed.stdout)
  if (!Array.isArray(parsed)) {
    return {
      status: 'pending',
      marker,
      substantive,
      reason: 'the release incident list returned no issue list; the escalation stays pending',
    }
  }
  const existing = parsed.find(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      typeof entry.number === 'number' &&
      typeof entry.body === 'string' &&
      entry.body.includes(marker),
  )
  if (existing !== undefined) {
    const issue = existing.number as number
    const url = typeof existing.url === 'string' ? existing.url : undefined
    if (
      input.state.escalation?.issue === issue &&
      input.state.escalation.lastSubstantive === substantive
    ) {
      return {
        status: 'unchanged',
        marker,
        issue,
        ...(url === undefined ? {} : { url }),
        substantive,
      }
    }
    if (existing.body === body) {
      return {
        status: 'unchanged',
        marker,
        issue,
        ...(url === undefined ? {} : { url }),
        substantive,
      }
    }
    const edited = await input.gh.run(
      'gh',
      ['issue', 'edit', String(issue), '--body', body],
      options,
    )
    if (edited.exitCode !== 0) {
      return {
        status: 'pending',
        marker,
        issue,
        ...(url === undefined ? {} : { url }),
        substantive,
        reason: `the existing release incident #${String(issue)} could not be updated: ${firstLine(edited.stderr)}`,
      }
    }
    return {
      status: 'updated',
      marker,
      issue,
      ...(url === undefined ? {} : { url }),
      substantive,
    }
  }
  const title = `Release incident: v${input.state.version === '' ? 'unreleased' : input.state.version} ${input.state.lastErrorStage ?? input.state.phase}`
  const created = await input.gh.run(
    'gh',
    ['issue', 'create', '--title', title, '--body', body],
    options,
  )
  if (created.exitCode !== 0) {
    return {
      status: 'pending',
      marker,
      substantive,
      reason: `the release incident could not be created: ${firstLine(created.stderr) || `exit ${String(created.exitCode)}`}; the escalation stays pending`,
    }
  }
  const match = /\/issues\/(\d+)/u.exec(created.stdout)
  const issue = match?.[1] === undefined ? undefined : Number(match[1])
  const url = created.stdout
    .trim()
    .split(/\s+/u)
    .find((value) => /^https?:\/\//u.test(value))
  if (issue === undefined || !Number.isSafeInteger(issue) || issue <= 0) {
    return {
      status: 'pending',
      marker,
      substantive,
      reason:
        'the created release incident carries no readable issue number; the next attempt checks the marker before creating again',
    }
  }
  const verified = await input.gh.run(
    'gh',
    ['issue', 'view', String(issue), '--json', 'number,body,url'],
    options,
  )
  if (verified.exitCode !== 0) {
    return {
      status: 'pending',
      marker,
      issue,
      ...(url === undefined ? {} : { url }),
      substantive,
      reason: `the created release incident #${String(issue)} could not be read back; the next attempt verifies the marker`,
    }
  }
  const viewed = parseJson(verified.stdout)
  if (
    !isRecord(viewed) ||
    viewed.number !== issue ||
    typeof viewed.body !== 'string' ||
    !viewed.body.includes(marker)
  ) {
    return {
      status: 'pending',
      marker,
      issue,
      ...(url === undefined ? {} : { url }),
      substantive,
      reason: `the created release incident #${String(issue)} could not be verified by its marker`,
    }
  }
  const verifiedUrl = typeof viewed.url === 'string' ? viewed.url : url
  return {
    status: 'created',
    marker,
    issue,
    ...(verifiedUrl === undefined ? {} : { url: verifiedUrl }),
    substantive,
  }
}

export { RELEASE_PENDING_THRESHOLD_MS, releaseMonitorDecision } from './release-monitor.js'
