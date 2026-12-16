import { spawn } from 'node:child_process'
import { verifyWholeSpecRecord } from './adoption.js'
import { CHANGE_NAME } from './command-parse.js'
import {
  declaresSkipSpecsText,
  hashSpecArtifactFiles,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
} from './evidence.js'
import type { GitRunner } from './git.js'
import type { HostAuth } from './host-auth.js'
import { localRecordError } from './projection.js'
import { issueAdoptionReceipt, type ReceiptKind, readReceipt } from './receipts.js'
import { containsHarnessState } from './review-snapshot.js'

/**
 * The automation approval receipt. The backlog monitor reads the owner's GitHub
 * review and the pull-request checks, and this module is the Host's own gate
 * over them: it accepts only an APPROVED review by the owner on the presented
 * head, computes the plan digest from that approved commit's tree, requires the
 * strict validation and the current whole-spec `PASS` at the same digest, and
 * then signs the standard adoption receipt. The implementation job verifies the
 * same receipt read-only before it selects a change, and the archive gate
 * compares the signed digest with the current `PASS`.
 */

/** One pull-request review as GitHub reports it: the CLI may report a string id. */
export interface AutomationReview {
  readonly id: number | string
  readonly login: string
  readonly state: string
  readonly commitId: string
  readonly submittedAt: string
}

/** One pull-request check as GitHub reports it. */
export interface AutomationCheck {
  readonly name: string
  readonly status: string
  readonly conclusion: string | null
}

/** The head SHA and moment the monitor presented to the owner. */
export interface AutomationPresentation {
  readonly headSha: string
  readonly presentedAt: string
}

const COMMIT = /^[0-9a-f]{40}$/u
const DIGEST = /^[a-f0-9]{64}$/u
const MAX_ARTIFACT_FILES = 500

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function bounded(text: string): string {
  const single = text.replace(/\s+/gu, ' ').trim()
  return single.length <= 300 ? single : `${single.slice(0, 299)}…`
}

/** The latest APPROVED review by the owner on the presented head after the presentation. */
export function acceptedOwnerReview(input: {
  readonly reviews: readonly AutomationReview[]
  readonly presentation: AutomationPresentation
  readonly ownerLogin: string
  readonly appLogin: string
}): AutomationReview | undefined {
  const owner = input.ownerLogin.trim()
  const app = input.appLogin.trim()
  if (owner === '' || app === '' || owner === app) return undefined
  if (!COMMIT.test(input.presentation.headSha)) return undefined
  const presentedAt = Date.parse(input.presentation.presentedAt)
  if (Number.isNaN(presentedAt)) return undefined
  let accepted: AutomationReview | undefined
  for (const review of input.reviews) {
    // The app's own review can never be the owner's approval, whatever the state.
    if (review.login === app) continue
    if (review.state !== 'APPROVED') continue
    if (review.login !== owner) continue
    if (review.commitId !== input.presentation.headSha) continue
    const submittedAt = Date.parse(review.submittedAt)
    if (Number.isNaN(submittedAt) || submittedAt < presentedAt) continue
    // Recency comes from the submission time: a string review id has no order.
    if (accepted === undefined || submittedAt > Date.parse(accepted.submittedAt)) {
      accepted = review
    }
  }
  if (accepted !== undefined) {
    const acceptedAt = Date.parse(accepted.submittedAt)
    // A later changes-requested or dismissed owner review revokes the
    // approval; the earlier APPROVED row may still be listed by GitHub.
    const revoked = input.reviews.some(
      (review) =>
        review.login === owner &&
        review.commitId === input.presentation.headSha &&
        (review.state === 'CHANGES_REQUESTED' || review.state === 'DISMISSED') &&
        Date.parse(review.submittedAt) > acceptedAt,
    )
    if (revoked) return undefined
  }
  return accepted
}

/** Every expected check is green; an absent set is still waiting for its CI, never green. */
export function checksAreGreen(checks: readonly AutomationCheck[]): boolean {
  if (checks.length === 0) return false
  return checks.every(
    (check) =>
      check.status === 'completed' &&
      (check.conclusion === 'success' ||
        check.conclusion === 'neutral' ||
        check.conclusion === 'skipped'),
  )
}

/** One tree entry the plan digest reads: a regular blob under the change directory. */
interface PlanBlob {
  readonly name: string
  readonly blob: string
}

/**
 * The regular blobs under one change directory in a commit's tree. A linked
 * artifact is skipped the way the working-copy digest skips it; the portable
 * `reviews/` directory and harness state are not change input.
 */
async function planBlobsAt(
  workspace: string,
  change: string,
  commit: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<PlanBlob[] | undefined> {
  const prefix = `openspec/changes/${change}/`
  let raw: Buffer
  try {
    raw = await runGit(
      ['ls-tree', '-r', '-z', '--full-tree', commit, '--', `openspec/changes/${change}`],
      workspace,
      signal,
    )
  } catch {
    return undefined
  }
  const records = raw.toString('utf8').split('\0')
  if (records.length > MAX_ARTIFACT_FILES + 1) return undefined
  const blobs: PlanBlob[] = []
  for (const record of records) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const meta = record.slice(0, tab).split(' ')
    const path = record.slice(tab + 1)
    // A symlink (120000) is not real change input, matching the on-disk walk.
    if (meta[1] !== 'blob' || meta[0] === '120000') continue
    if (!path.startsWith(prefix)) continue
    const name = path.slice(prefix.length)
    if (name === '' || name === 'reviews' || name.startsWith('reviews/')) continue
    if (containsHarnessState(name)) continue
    const blob = meta[2]
    if (typeof blob !== 'string' || !COMMIT.test(blob)) return undefined
    blobs.push({ name, blob })
  }
  return blobs
}

/**
 * The plan digest of one change in a commit's tree, computed by the same
 * algorithm as the working-copy digest. Undefined when the commit, the change,
 * or a blob cannot be read; nothing is signed from an unreadable tree.
 */
export async function planDigestAtCommit(input: {
  readonly workspace: string
  readonly change: string
  readonly commit: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}): Promise<string | undefined> {
  if (!CHANGE_NAME.test(input.change) || !COMMIT.test(input.commit)) return undefined
  const blobs = await planBlobsAt(
    input.workspace,
    input.change,
    input.commit,
    input.runGit,
    input.signal,
  )
  if (blobs === undefined) return undefined
  const files = new Map<string, string>()
  let skipSpecs = false
  try {
    for (const blob of blobs) {
      const content = (
        await input.runGit(['cat-file', 'blob', blob.blob], input.workspace, input.signal)
      ).toString('utf8')
      if (blob.name === '.openspec.yaml') skipSpecs = declaresSkipSpecsText(content)
      else files.set(blob.name, content)
    }
  } catch {
    return undefined
  }
  return hashSpecArtifactFiles(files, skipSpecs)
}

/**
 * The digest recorded by the current whole-spec `PASS` record, without the
 * working-copy freshness comparison: the implementation selection reads the
 * fetched remote tree, which a local checkout behind the remote must not hide.
 */
export async function passRecordDigest(
  workspace: string,
  change: string,
): Promise<string | undefined> {
  if (!CHANGE_NAME.test(change)) return undefined
  const read = await readWorkspaceFile(
    workspace,
    `.dsh/workflows/records/spec-review/${change}/spec.json`,
    MAX_REVIEW_RECORD_BYTES,
  )
  if (read === undefined) return undefined
  let record: unknown
  try {
    record = JSON.parse(read.text)
  } catch {
    return undefined
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return undefined
  const value = record as Record<string, unknown>
  if (localRecordError(value) !== undefined) return undefined
  if (
    value.rule !== 'spec-review' ||
    value.change !== change ||
    value.phase !== 'spec' ||
    value.scope !== 'whole' ||
    value.verdict !== 'PASS' ||
    typeof value.digest !== 'string' ||
    !DIGEST.test(value.digest)
  ) {
    return undefined
  }
  return value.digest
}

/** Run `openspec validate <change> --strict` once; tests replace the seam. */
export type ValidatePlan = (
  workspace: string,
  change: string,
  signal?: AbortSignal,
) => Promise<{ readonly ok: boolean; readonly detail: string }>

function windowsArgument(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

/** The production validation runner: no shell on POSIX, a cmd shim on Windows. */
export const defaultValidatePlan: ValidatePlan = (workspace, change, signal) => {
  const args = ['validate', change, '--strict']
  const windows = process.platform === 'win32'
  const command = windows ? (process.env.ComSpec ?? 'cmd.exe') : 'openspec'
  const childArgs = windows
    ? ['/d', '/s', '/c', `openspec ${args.map(windowsArgument).join(' ')}`]
    : args
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: { readonly ok: boolean; readonly detail: string }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const child = spawn(command, childArgs, {
      cwd: workspace,
      windowsHide: true,
      ...(windows ? { windowsVerbatimArguments: true } : {}),
      ...(signal === undefined ? {} : { signal }),
      timeout: 120_000,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 8_000) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8_000) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      finish({ ok: false, detail: messageOf(error) })
    })
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true, detail: '' })
      else {
        const detail = (stderr || stdout).trim().split('\n')[0] ?? `exit ${String(code)}`
        finish({ ok: false, detail })
      }
    })
  })
}

export interface AutomationReceiptIssueInput {
  readonly workspace: string
  readonly change: string
  readonly presentation: AutomationPresentation
  readonly reviews: readonly AutomationReview[]
  readonly checks: readonly AutomationCheck[]
  readonly ownerLogin: string
  readonly appLogin: string
  readonly auth: HostAuth
  /** The git seam; the plan digest is computed from the approved commit's tree. */
  readonly runGit: GitRunner
  readonly validate: ValidatePlan
  readonly now?: number
  readonly signal?: AbortSignal
}

export type AutomationReceiptIssueResult =
  | { readonly ok: true; readonly digest: string; readonly kind: ReceiptKind }
  | { readonly ok: false; readonly reason: string }

/**
 * Verify the owner review, the approved commit tree, the strict validation,
 * the current whole-spec `PASS`, and the checks, then sign the standard
 * adoption receipt for the approved tree's plan digest. Any failed condition
 * writes nothing; a local `PASS` for another plan signs nothing.
 */
export async function issueAutomationReceipt(
  input: AutomationReceiptIssueInput,
): Promise<AutomationReceiptIssueResult> {
  if (!CHANGE_NAME.test(input.change)) {
    return { ok: false, reason: `"${input.change}" is not a valid change name` }
  }
  if (
    input.ownerLogin.trim() === '' ||
    input.appLogin.trim() === '' ||
    input.ownerLogin.trim() === input.appLogin.trim()
  ) {
    return {
      ok: false,
      reason:
        'the repository owner and the automation app must be two recorded, distinct GitHub accounts; no receipt was signed',
    }
  }
  const review = acceptedOwnerReview({
    reviews: input.reviews,
    presentation: input.presentation,
    ownerLogin: input.ownerLogin,
    appLogin: input.appLogin,
  })
  if (review === undefined) {
    return {
      ok: false,
      reason:
        'no APPROVED review by the repository owner on the presented head after its presentation; nothing was signed',
    }
  }
  if (!checksAreGreen(input.checks)) {
    const failed = input.checks
      .filter(
        (check) =>
          check.status !== 'completed' ||
          (check.conclusion !== 'success' &&
            check.conclusion !== 'neutral' &&
            check.conclusion !== 'skipped'),
      )
      .slice(0, 3)
      .map((check) => `${check.name} (${check.conclusion ?? check.status})`)
      .join(', ')
    return {
      ok: false,
      reason:
        input.checks.length === 0
          ? 'no pull-request check result has arrived on the approved head yet; no receipt was signed'
          : `pull-request checks are not green${failed === '' ? '' : `: ${failed}`}; no receipt was signed`,
    }
  }
  const digest = await planDigestAtCommit({
    workspace: input.workspace,
    change: input.change,
    commit: input.presentation.headSha,
    runGit: input.runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (digest === undefined) {
    return {
      ok: false,
      reason: `the approved commit ${input.presentation.headSha.slice(0, 12)} carries no readable plan for "${input.change}"; no receipt was signed`,
    }
  }
  const validated = await input.validate(input.workspace, input.change, input.signal)
  if (!validated.ok) {
    return {
      ok: false,
      reason: `openspec validate ${input.change} --strict failed (${bounded(validated.detail)}); no receipt was signed`,
    }
  }
  const record = await verifyWholeSpecRecord(input.workspace, input.change)
  if (!record.ok) {
    return {
      ok: false,
      reason: `the current whole-spec PASS record is ${record.failure.reason === 'missing-file' ? 'missing' : 'stale or unreadable'} (${bounded(record.failure.detail)}); no receipt was signed`,
    }
  }
  if (record.evidence.digest !== digest) {
    return {
      ok: false,
      reason:
        'the approved commit tree carries a different plan than the current whole-spec PASS; the local PASS is not for the approved tree, so no receipt was signed',
    }
  }
  try {
    await issueAdoptionReceipt(input.workspace, input.change, digest, input.auth, input.now)
  } catch (error) {
    return { ok: false, reason: `the receipt could not be written: ${bounded(messageOf(error))}` }
  }
  return { ok: true, digest, kind: 'adoption' }
}

export interface AutomationReceiptVerifyInput {
  readonly workspace: string
  readonly change: string
  readonly auth: HostAuth
  /** The plan digest the caller expects; when absent the PASS record's digest is used. */
  readonly digest?: string
  /** The commit whose tree must carry the signed plan, when one is known. */
  readonly commit?: string
  readonly runGit: GitRunner
  readonly signal?: AbortSignal
}

export type AutomationReceiptVerification =
  | { readonly ok: true; readonly digest: string; readonly kind: ReceiptKind }
  | { readonly ok: false; readonly reason: string }

/**
 * Read-only receipt verification for the implementation selection: signature,
 * workspace, change name, and plan digest, with no write of any kind. A bad
 * signature, a digest for another plan, or a plan absent from the commit tree
 * authorizes nothing.
 */
export async function verifyAutomationReceipt(
  input: AutomationReceiptVerifyInput,
): Promise<AutomationReceiptVerification> {
  if (!CHANGE_NAME.test(input.change)) {
    return { ok: false, reason: `"${input.change}" is not a valid change name` }
  }
  const receipt = await readReceipt(input.workspace, input.change, input.auth)
  if (receipt === undefined) {
    return {
      ok: false,
      reason: `no valid host-signed receipt for "${input.change}" exists in this workspace`,
    }
  }
  if (input.commit === undefined || !COMMIT.test(input.commit)) {
    return {
      ok: false,
      reason:
        'the receipt check needs the commit whose tree must carry the signed plan; the receipt authorizes nothing',
    }
  }
  if (input.digest !== undefined && receipt.digest !== input.digest) {
    return {
      ok: false,
      reason:
        'the signed receipt is for another plan than the one the caller expects; it authorizes nothing',
    }
  }
  const treeDigest = await planDigestAtCommit({
    workspace: input.workspace,
    change: input.change,
    commit: input.commit,
    runGit: input.runGit,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if (treeDigest === undefined) {
    return {
      ok: false,
      reason: `the change's plan cannot be read from commit ${input.commit.slice(0, 12)}; the receipt authorizes nothing`,
    }
  }
  if (treeDigest !== receipt.digest) {
    return {
      ok: false,
      reason:
        'the signed receipt is for another plan than the one on the commit tree; it authorizes nothing',
    }
  }
  const pass = await passRecordDigest(input.workspace, input.change)
  if (pass === undefined) {
    return {
      ok: false,
      reason: 'the current whole-spec PASS record is missing, unreadable, or not a PASS',
    }
  }
  if (pass !== receipt.digest) {
    return {
      ok: false,
      reason:
        'the signed receipt digest differs from the current whole-spec PASS digest; the owner must approve the current plan before this change can be implemented or archived',
    }
  }
  return { ok: true, digest: receipt.digest, kind: receipt.kind }
}

/**
 * The Host service the backlog monitor and implementation job read. The model
 * never calls it: the backlog Host tools own the GitHub reads and only they
 * reach these methods.
 */
export interface WorkflowsAutomationReceiptService {
  issue(
    input: Omit<AutomationReceiptIssueInput, 'auth' | 'runGit' | 'validate'>,
  ): Promise<AutomationReceiptIssueResult>
  verify(
    input: Omit<AutomationReceiptVerifyInput, 'auth' | 'runGit'>,
  ): Promise<AutomationReceiptVerification>
  planDigest(input: {
    readonly workspace: string
    readonly change: string
    readonly commit: string
    readonly signal?: AbortSignal
  }): Promise<string | undefined>
}

export interface AutomationReceiptServiceDeps {
  /** The host key; absent means no receipt can be signed or verified. */
  readonly auth: () => Promise<HostAuth | undefined>
  readonly runGit: GitRunner
  readonly validate?: ValidatePlan
  readonly now?: () => number
}

/** Build the production service the workflows Host provides. */
export function createAutomationReceiptService(
  deps: AutomationReceiptServiceDeps,
): WorkflowsAutomationReceiptService {
  const validate = deps.validate ?? defaultValidatePlan
  return {
    async issue(input) {
      const auth = await deps.auth()
      if (auth === undefined) {
        return {
          ok: false,
          reason: 'the workflows host key is unavailable, so no receipt was signed',
        }
      }
      return issueAutomationReceipt({
        ...input,
        auth,
        runGit: deps.runGit,
        validate,
        ...(deps.now === undefined ? {} : { now: deps.now() }),
      })
    },
    async verify(input) {
      const auth = await deps.auth()
      if (auth === undefined) {
        return { ok: false, reason: 'the workflows host key is unavailable' }
      }
      return verifyAutomationReceipt({ ...input, auth, runGit: deps.runGit })
    },
    planDigest: (input) =>
      planDigestAtCommit({
        workspace: input.workspace,
        change: input.change,
        commit: input.commit,
        runGit: deps.runGit,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      }),
  }
}
