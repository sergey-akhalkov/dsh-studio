/**
 * Pages artifact selection and visibility for the release publish job.
 *
 * A rerun keeps the artifacts of the previous attempt, and an upload can take a
 * moment to appear in the REST artifact list. The workflow therefore selects
 * the single live `github-pages` artifact of the run before uploading, uploads
 * only when none exists, and waits for the expected artifact id before deploy.
 * Decisions and polling take injected I/O so they stay unit-testable.
 */

export const PAGES_ARTIFACT_NAME = 'github-pages'
export const DEFAULT_WAIT_TIMEOUT_MS = 60_000
export const DEFAULT_WAIT_INTERVAL_MS = 2_000

export interface RunArtifact {
  id: number
  name: string
  expired: boolean
  runId: number
}

export type PagesArtifactSelection =
  | { kind: 'none' }
  | { kind: 'one'; artifactId: number }
  | { kind: 'multiple'; artifactIds: number[] }

export interface GitHubArtifactsClientOptions {
  token: string
  repository: string
  runId: number
  apiUrl?: string
  fetchImpl?: typeof fetch
}

export interface GitHubArtifactsClient {
  listRunArtifacts(): Promise<RunArtifact[]>
}

export interface WaitForPagesArtifactOptions {
  runId: number
  expectedArtifactId: number
  listArtifacts: () => Promise<readonly RunArtifact[]>
  sleep?: (milliseconds: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
  intervalMs?: number
}

/** Live `github-pages` artifacts of this run, sorted by id. */
export function selectPagesArtifact(
  artifacts: readonly RunArtifact[],
  runId: number,
): PagesArtifactSelection {
  const matches = artifacts
    .filter(
      (artifact) =>
        artifact.name === PAGES_ARTIFACT_NAME && artifact.runId === runId && !artifact.expired,
    )
    .map((artifact) => artifact.id)
    .sort((left, right) => left - right)
  const [first, ...rest] = matches
  if (first === undefined) return { kind: 'none' }
  if (rest.length === 0) return { kind: 'one', artifactId: first }
  return { kind: 'multiple', artifactIds: matches }
}

/** Validate and normalize a run-artifact list response from the REST API. */
export function parseRunArtifacts(body: unknown, runId: number): RunArtifact[] {
  if (typeof body !== 'object' || body === null) {
    throw new Error('GitHub artifact list response is not an object')
  }
  const rawArtifacts = (body as { artifacts?: unknown }).artifacts
  if (!Array.isArray(rawArtifacts)) {
    throw new Error('GitHub artifact list response has no artifacts array')
  }
  return rawArtifacts.map((raw) => {
    if (typeof raw !== 'object' || raw === null) {
      throw new Error('GitHub artifact list entry is not an object')
    }
    const entry = raw as {
      id?: unknown
      name?: unknown
      expired?: unknown
      workflow_run?: unknown
    }
    if (typeof entry.id !== 'number' || !Number.isSafeInteger(entry.id) || entry.id <= 0) {
      throw new Error('GitHub artifact list entry has no numeric id')
    }
    if (typeof entry.name !== 'string') {
      throw new Error(`GitHub artifact ${entry.id} has no name`)
    }
    if (typeof entry.expired !== 'boolean') {
      throw new Error(`GitHub artifact ${entry.id} has no expired flag`)
    }
    const workflowRunId =
      typeof entry.workflow_run === 'object' &&
      entry.workflow_run !== null &&
      typeof (entry.workflow_run as { id?: unknown }).id === 'number'
        ? (entry.workflow_run as { id: number }).id
        : runId
    return { id: entry.id, name: entry.name, expired: entry.expired, runId: workflowRunId }
  })
}

/** GitHub REST client for the artifacts of one workflow run; only ever GETs the list. */
export function createGitHubArtifactsClient({
  token,
  repository,
  runId,
  apiUrl = 'https://api.github.com',
  fetchImpl = fetch,
}: GitHubArtifactsClientOptions): GitHubArtifactsClient {
  const url = `${apiUrl.replace(/\/+$/u, '')}/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`
  return {
    async listRunArtifacts(): Promise<RunArtifact[]> {
      const response = await fetchImpl(url, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'dsh-studio-pages-artifact',
          'x-github-api-version': '2022-11-28',
        },
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        const statusText = response.statusText === '' ? '' : ` ${response.statusText}`
        throw new Error(
          `GitHub artifact list for run ${runId} answered HTTP ${response.status}${statusText}`,
        )
      }
      const body: unknown = await response.json()
      return parseRunArtifacts(body, runId)
    },
  }
}

export function multiplePagesArtifactsError(runId: number, artifactIds: readonly number[]): string {
  return `multiple live ${PAGES_ARTIFACT_NAME} artifacts exist in run ${runId}: ${artifactIds.join(', ')}; delete the duplicate artifacts in GitHub Actions manually before rerunning (the workflow never deletes artifacts)`
}

/** Poll until the expected artifact is visible; empty lists wait, mismatches fail at once. */
export async function waitForPagesArtifact({
  runId,
  expectedArtifactId,
  listArtifacts,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now = Date.now,
  timeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
  intervalMs = DEFAULT_WAIT_INTERVAL_MS,
}: WaitForPagesArtifactOptions): Promise<number> {
  const deadline = now() + timeoutMs
  for (;;) {
    const selection = selectPagesArtifact(await listArtifacts(), runId)
    if (selection.kind === 'multiple') {
      throw new Error(multiplePagesArtifactsError(runId, selection.artifactIds))
    }
    if (selection.kind === 'one') {
      if (selection.artifactId !== expectedArtifactId) {
        throw new Error(
          `expected ${PAGES_ARTIFACT_NAME} artifact ${expectedArtifactId} for run ${runId}, but the run lists artifact ${selection.artifactId}; refusing to deploy the wrong artifact`,
        )
      }
      return selection.artifactId
    }
    const remaining = deadline - now()
    if (remaining <= 0) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${PAGES_ARTIFACT_NAME} artifact ${expectedArtifactId} to become visible in run ${runId}`,
      )
    }
    await sleep(Math.min(intervalMs, remaining))
  }
}
