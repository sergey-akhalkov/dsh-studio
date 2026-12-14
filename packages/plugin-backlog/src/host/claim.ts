import { randomUUID } from 'node:crypto'
import type { GithubApi } from './github.js'
import {
  type ClaimRecord,
  clearClaimRecord,
  listClaimRecords,
  readClaimRecord,
  writeClaimRecord,
} from './state.js'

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

function refPath(repository: string, change: string): string {
  return `/repos/${repository}/git/ref/heads/automation/claim/${encodeURIComponent(change)}`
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

async function clearOwnClaim(
  root: string,
  change: string,
  runId: string,
  attempt: string,
): Promise<void> {
  await clearClaimRecord(root, change, runId, attempt)
}

export interface RemoteRef {
  readonly status: number
  readonly ref?: string
  readonly sha?: string
}

export interface ClaimRefInput {
  readonly repository: string
  readonly change: string
  readonly token: string
  readonly api: GithubApi
  readonly signal?: AbortSignal
}

/** Read the existing claim ref; 404 means the ref is absent. */
export async function readClaimRef(input: ClaimRefInput): Promise<RemoteRef> {
  const response = await input.api.request<{ ref?: unknown; object?: { sha?: unknown } }>({
    method: 'GET',
    path: refPath(input.repository, input.change),
    token: input.token,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  return {
    status: response.status,
    ...(typeof response.data.ref === 'string' ? { ref: response.data.ref } : {}),
    ...(typeof response.data.object?.sha === 'string' ? { sha: response.data.object.sha } : {}),
  }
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
 * Create or take over a change claim. A live claim is refused untouched; a
 * same-run claim whose Create Reference response was lost is compared with the
 * existing ref before anything is re-created, so a crashed response can never
 * orphan the ref or delete the record. An expired claim releases its stale ref
 * first, then records the new run and lease before the Create Reference call.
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
  // A live claim of another run is never overwritten, not even while its own
  // Create Reference outcome is still unknown: the ref must be resolved by its
  // owner or after its lease expires.
  if (existing !== undefined && existing.runId !== input.runId && existing.expiresAt > now) {
    return { created: false, reason: 'claimed', claim: existing }
  }
  const unresolved =
    existing !== undefined && existing.runId === input.runId && existing.refSha === undefined
  let pendingRetry: ClaimRecord | undefined
  if (unresolved && existing.expiresAt > now) {
    if (existing.sha !== input.sha) {
      throw new Error(
        `backlog: the pending claim of "${input.change}" records commit ${existing.sha}, not ${input.sha}; release it or wait for the lease to expire`,
      )
    }
    // The lease is still ours but the response was lost: the ref may already
    // exist. Compare it with the record before re-creating, and keep the record
    // whenever the outcome is not known.
    const remote = await readClaimRef(input)
    if (remote.status === 200) {
      if (remote.ref === claimRef(input.change) && remote.sha === input.sha) {
        const claim: ClaimRecord = { ...existing, refSha: input.sha }
        await writeClaimRecord(input.root, claim)
        return { created: true, claim }
      }
      await clearOwnClaim(input.root, input.change, input.runId, existing.attempt)
      return { created: false, reason: 'ref-exists', status: 200 }
    }
    if (remote.status !== 404) {
      throw new Error(
        `backlog: the claim ref "${claimRef(input.change)}" could not be read (HTTP ${String(remote.status)}); the recorded claim is kept`,
      )
    }
    // The ref was absent a moment ago, so the first create may still complete
    // after this retry; a conflict on it must not discard the record.
    pendingRetry = existing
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
    attempt: randomUUID(),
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
      await clearOwnClaim(input.root, input.change, input.runId, pending.attempt)
      throw new Error(
        `backlog: the Create Reference response for "${pending.ref}" did not read back the requested ref and commit`,
      )
    }
    const claim: ClaimRecord = { ...pending, refSha: input.sha }
    await writeClaimRecord(input.root, claim)
    return { created: true, claim }
  }
  if (response.status === 422 || response.status === 409) {
    // A retry whose first response was lost can conflict with the ref that
    // create itself made: compare it again and keep the record while the
    // outcome is unknown, so a later release can delete the ref it owns.
    if (pendingRetry !== undefined) {
      const remote = await readClaimRef(input)
      if (
        remote.status === 200 &&
        remote.ref === claimRef(input.change) &&
        remote.sha === input.sha
      ) {
        const claim: ClaimRecord = { ...pendingRetry, refSha: input.sha }
        await writeClaimRecord(input.root, claim)
        return { created: true, claim }
      }
      if (remote.status !== 200 && remote.status !== 404) {
        throw new Error(
          `backlog: the claim ref "${claimRef(input.change)}" could not be read (HTTP ${String(remote.status)}); the recorded claim is kept`,
        )
      }
      if (remote.status === 200) {
        // Another run's ref answered: this run never made it.
        await clearOwnClaim(input.root, input.change, input.runId, pending.attempt)
        return { created: false, reason: 'ref-exists', status: response.status }
      }
      return { created: false, reason: 'ref-exists', status: response.status }
    }
    // Another run won the ref; never overwrite its record with ours.
    await clearOwnClaim(input.root, input.change, input.runId, pending.attempt)
    return { created: false, reason: 'ref-exists', status: response.status }
  }
  await clearOwnClaim(input.root, input.change, input.runId, pending.attempt)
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
  /** The exact claim attempt being released; omitted, the record itself names it. */
  readonly attempt?: string
  readonly now?: number
  readonly signal?: AbortSignal
  /** Confirmation that the implementation pull request and its association exist. */
  readonly confirmHandoff?: () => Promise<boolean> | boolean
}

/**
 * Release a claim by deleting its ref; a live claim is released only by its
 * owner run, and a late release of an earlier attempt never clears a newer one.
 */
export async function releaseClaim(input: ClaimReleaseInput): Promise<{
  readonly released: boolean
  readonly reason?: 'absent' | 'not-owner' | 'unconfirmed'
}> {
  if (!REPOSITORY.test(input.repository))
    throw new Error('backlog: the repository must be "owner/name"')
  if (!CHANGE.test(input.change)) throw new Error(`backlog: "${input.change}" is not a change name`)
  const record = await readClaimRecord(input.root, input.change)
  if (record === undefined) return { released: false, reason: 'absent' }
  const now = input.now ?? Date.now()
  if (input.attempt !== undefined && record.attempt !== input.attempt) {
    return { released: false, reason: 'not-owner' }
  }
  if (record.expiresAt > now && record.runId !== input.runId) {
    return { released: false, reason: 'not-owner' }
  }
  if (input.confirmHandoff !== undefined && !(await input.confirmHandoff())) {
    return { released: false, reason: 'unconfirmed' }
  }
  const status = await deleteRef(input, input.change)
  if (status !== 204 && status !== 404) {
    throw new Error(
      `backlog: the claim ref "${claimRef(input.change)}" could not be deleted (HTTP ${String(status)})`,
    )
  }
  await clearClaimRecord(input.root, input.change, record.runId, record.attempt)
  return { released: true }
}

/**
 * Renew one live, confirmed claim owned by the run. An expired or unresolved
 * claim is never revived; the owner must reconcile it instead.
 */
export async function renewClaim(input: {
  readonly root: string
  readonly change: string
  readonly runId: string
  readonly ttlMs: number
  readonly attempt?: string
  readonly now?: number
}): Promise<
  | { readonly renewed: true; readonly claim: ClaimRecord }
  | {
      readonly renewed: false
      readonly reason: 'absent' | 'not-owner' | 'expired' | 'unresolved'
      readonly claim?: ClaimRecord
    }
> {
  const now = input.now ?? Date.now()
  const record = await readClaimRecord(input.root, input.change)
  if (record === undefined) return { renewed: false, reason: 'absent' }
  if (
    record.runId !== input.runId ||
    (input.attempt !== undefined && record.attempt !== input.attempt)
  ) {
    return { renewed: false, reason: 'not-owner', claim: record }
  }
  if (record.expiresAt <= now) return { renewed: false, reason: 'expired', claim: record }
  if (record.refSha === undefined) return { renewed: false, reason: 'unresolved', claim: record }
  const claim: ClaimRecord = {
    ...record,
    acquiredAt: record.acquiredAt,
    expiresAt: Math.max(record.expiresAt, now + input.ttlMs),
  }
  await writeClaimRecord(input.root, claim)
  return { renewed: true, claim }
}

/**
 * Whether the run still owns an active or unresolved claim in this checkout.
 * The implementation lease ends with its last claim, not with any single write.
 */
export async function holdsOpenClaim(
  root: string,
  runId: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const records = await listClaimRecords(root)
  return records.some(
    (record) => record.runId === runId && (record.refSha === undefined || record.expiresAt > now()),
  )
}

/** The live, created claim of one change, if any. */
export async function activeClaim(
  root: string,
  change: string,
  now: () => number = Date.now,
): Promise<ClaimRecord | undefined> {
  const record = await readClaimRecord(root, change)
  if (record === undefined || record.refSha === undefined || record.expiresAt <= now())
    return undefined
  return record
}
