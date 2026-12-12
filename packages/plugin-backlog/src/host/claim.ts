import type { GithubApi } from './github.js'
import { type ClaimRecord, clearClaimRecord, readClaimRecord, writeClaimRecord } from './state.js'

/**
 * The cross-run implementation claim. The full ref
 * `refs/heads/automation/claim/<change>` is created through the GitHub Create
 * Reference API, which fails when the ref exists, so two runs cannot both own
 * one change. The lease is recorded before the create; a crashed lease expires
 * and the next run deletes the stale ref.
 */

/** The full ref prefix one change claim uses. */
export const CLAIM_REF_PREFIX = 'refs/heads/automation/claim/'

const CHANGE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const REPOSITORY = /^[^/\s]+\/[^/\s]+$/u
const COMMIT = /^[0-9a-f]{40}$/u

/** The full claim ref of one change. */
export function claimRef(change: string): string {
  return `${CLAIM_REF_PREFIX}${change}`
}

function refsPath(repository: string): string {
  return `/repos/${repository}/git/refs`
}

function deletePath(repository: string, change: string): string {
  return `/repos/${repository}/git/refs/heads/automation/claim/${encodeURIComponent(change)}`
}

function validate(repository: string, change: string, sha: string): void {
  if (!REPOSITORY.test(repository)) throw new Error('backlog: the repository must be "owner/name"')
  if (!CHANGE.test(change)) throw new Error(`backlog: "${change}" is not a change name`)
  if (!COMMIT.test(sha)) throw new Error('backlog: a claim needs a full 40-character commit sha')
}

async function deleteRef(
  input: ClaimCreateInput | ClaimReleaseInput,
  change: string,
): Promise<number> {
  const response = await input.api.request({
    method: 'DELETE',
    path: deletePath(input.repository, change),
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  return response.status
}

async function clearOwnClaim(root: string, change: string, runId: string): Promise<void> {
  const record = await readClaimRecord(root, change)
  if (record?.runId === runId) await clearClaimRecord(root, change)
}

export interface ClaimCreateInput {
  readonly root: string
  readonly repository: string
  readonly change: string
  readonly sha: string
  readonly runId: string
  readonly ttlMs: number
  readonly token: string
  readonly api: GithubApi
  readonly now?: number
  readonly signal?: AbortSignal
}

export type ClaimCreateResult =
  | { readonly created: true; readonly claim: ClaimRecord }
  | { readonly created: false; readonly reason: 'claimed'; readonly claim: ClaimRecord }
  | { readonly created: false; readonly reason: 'ref-exists'; readonly status: number }

/**
 * Create or take over a change claim. A live claim is refused untouched; an
 * expired claim releases its stale ref first, then records the new run and
 * lease before the Create Reference call.
 */
export async function createClaim(input: ClaimCreateInput): Promise<ClaimCreateResult> {
  validate(input.repository, input.change, input.sha)
  const now = input.now ?? Date.now()
  const existing = await readClaimRecord(input.root, input.change)
  if (
    existing !== undefined &&
    existing.runId === input.runId &&
    existing.refSha !== undefined &&
    existing.expiresAt > now
  ) {
    return { created: true, claim: existing }
  }
  if (
    existing !== undefined &&
    existing.runId !== input.runId &&
    existing.expiresAt > now &&
    existing.refSha !== undefined
  ) {
    return { created: false, reason: 'claimed', claim: existing }
  }
  if (existing !== undefined && existing.expiresAt <= now) {
    const status = await deleteRef(input, input.change)
    if (status !== 204 && status !== 404) {
      throw new Error(
        `backlog: the expired claim ref "${claimRef(input.change)}" could not be deleted (HTTP ${String(status)})`,
      )
    }
  }

  const pending: ClaimRecord = {
    change: input.change,
    ref: claimRef(input.change),
    sha: input.sha,
    runId: input.runId,
    acquiredAt: now,
    expiresAt: now + input.ttlMs,
  }
  // The lease is the local authority: it exists before the remote create.
  await writeClaimRecord(input.root, pending)

  const response = await input.api.request<{ ref?: unknown; object?: { sha?: unknown } }>({
    method: 'POST',
    path: refsPath(input.repository),
    token: input.token,
    body: { ref: pending.ref, sha: input.sha },
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (response.status === 201) {
    const readBack = {
      ref: response.data.ref,
      sha: response.data.object?.sha,
    }
    if (readBack.ref !== pending.ref || readBack.sha !== input.sha) {
      await clearOwnClaim(input.root, input.change, input.runId)
      throw new Error(
        `backlog: the Create Reference response for "${pending.ref}" did not read back the requested ref and commit`,
      )
    }
    const claim: ClaimRecord = { ...pending, refSha: input.sha }
    await writeClaimRecord(input.root, claim)
    return { created: true, claim }
  }
  if (response.status === 422 || response.status === 409) {
    // Another run won the ref; never overwrite its record with ours.
    await clearOwnClaim(input.root, input.change, input.runId)
    return { created: false, reason: 'ref-exists', status: response.status }
  }
  await clearOwnClaim(input.root, input.change, input.runId)
  throw new Error(
    `backlog: the claim ref "${pending.ref}" could not be created (HTTP ${String(response.status)}); check the app contents write permission`,
  )
}

export interface ClaimReleaseInput {
  readonly root: string
  readonly repository: string
  readonly change: string
  readonly token: string
  readonly api: GithubApi
  readonly runId?: string
  readonly now?: number
  readonly signal?: AbortSignal
}

/** Release a claim by deleting its ref; a live claim is released only by its owner run. */
export async function releaseClaim(
  input: ClaimReleaseInput,
): Promise<{ readonly released: boolean; readonly reason?: 'absent' | 'not-owner' }> {
  if (!REPOSITORY.test(input.repository))
    throw new Error('backlog: the repository must be "owner/name"')
  if (!CHANGE.test(input.change)) throw new Error(`backlog: "${input.change}" is not a change name`)
  const record = await readClaimRecord(input.root, input.change)
  if (record === undefined) return { released: false, reason: 'absent' }
  const now = input.now ?? Date.now()
  if (record.expiresAt > now && record.runId !== input.runId) {
    return { released: false, reason: 'not-owner' }
  }
  const status = await deleteRef(input, input.change)
  if (status !== 204 && status !== 404) {
    throw new Error(
      `backlog: the claim ref "${claimRef(input.change)}" could not be deleted (HTTP ${String(status)})`,
    )
  }
  await clearClaimRecord(input.root, input.change)
  return { released: true }
}

/** The live, created claim of one change, if any. */
export async function activeClaim(
  root: string,
  change: string,
  now: number = Date.now(),
): Promise<ClaimRecord | undefined> {
  const record = await readClaimRecord(root, change)
  if (record === undefined || record.refSha === undefined || record.expiresAt <= now)
    return undefined
  return record
}
