import { existsSync } from 'node:fs'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CommandRunner } from './command.js'
import { type BacklogConfig, readBacklogConfig, trackerBoundaryError } from './config.js'
import { appTokenEnv, type GithubAccount, isAppAccount } from './github.js'
import {
  type ApprovalRecord,
  type ArchiveRecord,
  type ClaimRecord,
  type IssueBinding,
  listClaimRecords,
  listIssueBindings,
  type MonitorRecord,
  readApproval,
  readIdentity,
  readMonitorRecord,
} from './state.js'

/**
 * The read-only owner board: one row per change, its proposal and
 * implementation pull requests, the current state, and the next expected owner
 * action. It reads GitHub and the local state; it starts no session and writes
 * nothing.
 */

export type PullRequestState = 'OPEN' | 'CLOSED' | 'MERGED'

export interface BoardCheck {
  readonly name?: string
  readonly status?: string
  readonly conclusion?: string
}

export interface PullRequestInfo {
  readonly number: number
  readonly headRefName: string
  readonly state: PullRequestState
  readonly headRefOid?: string
  readonly mergedAt?: string | null
  readonly url?: string
  readonly author?: string
  /** Current required checks, merge state, and review decision from GitHub. */
  readonly checks?: readonly BoardCheck[]
  readonly mergeStateStatus?: string
  readonly mergeable?: string
  readonly reviewDecision?: string
}

export interface BoardRecords {
  /** The accepted owner approval by pull-request number. */
  readonly approvals?: Readonly<Record<number, ApprovalRecord>>
  readonly claims?: readonly ClaimRecord[]
  /** Persistent participating issue bindings. */
  readonly issues?: readonly IssueBinding[]
  /** Recorded archive transitions by pull-request number. */
  readonly archives?: Readonly<Record<number, ArchiveRecord>>
  /** Monitor records by pull-request number, for dependency check state. */
  readonly monitors?: Readonly<Record<number, MonitorRecord>>
}

export interface BoardRow {
  readonly change: string
  readonly issue?: number
  readonly stage?: string
  readonly linkedChange?: string
  readonly proposal?: string
  readonly implementation?: string
  readonly state: string
  readonly nextAction: string
}

export interface DependencyBoardRow {
  readonly number: number
  readonly branch: string
  readonly state: string
  readonly nextAction: string
}

const PROPOSAL_PREFIX = 'automation/change/'
const IMPLEMENTATION_PREFIX = 'automation/impl/'
const DEPENDENCY_PREFIX = 'automation/dependencies/'

const STATE_RANK: Readonly<Record<PullRequestState, number>> = {
  OPEN: 2,
  MERGED: 1,
  CLOSED: 0,
}

/**
 * The current pull request of one type: an open one wins, then a merged one,
 * then the highest closed number. A stale closed record never hides the live
 * pull request of the same change.
 */
function current(pullRequests: readonly PullRequestInfo[]): PullRequestInfo | undefined {
  return [...pullRequests].sort(
    (left, right) => STATE_RANK[right.state] - STATE_RANK[left.state] || right.number - left.number,
  )[0]
}

function changeOf(
  headRefName: string,
): { kind: 'proposal' | 'implementation'; change: string } | undefined {
  if (headRefName.startsWith(PROPOSAL_PREFIX)) {
    const change = headRefName.slice(PROPOSAL_PREFIX.length)
    return change === '' ? undefined : { kind: 'proposal', change }
  }
  if (headRefName.startsWith(IMPLEMENTATION_PREFIX)) {
    const change = headRefName.slice(IMPLEMENTATION_PREFIX.length)
    return change === '' ? undefined : { kind: 'implementation', change }
  }
  return undefined
}

function label(pullRequest: PullRequestInfo): string {
  return `#${String(pullRequest.number)} ${pullRequest.state.toLowerCase()}`
}

function approvedAt(records: BoardRecords, pullRequest: PullRequestInfo): boolean {
  const approval = records.approvals?.[pullRequest.number]
  return approval !== undefined && approval.commitSha === pullRequest.headRefOid
}

function checkResult(check: BoardCheck): 'failed' | 'pending' | 'green' {
  const status = (check.status ?? '').toUpperCase()
  const conclusion = (check.conclusion ?? '').toUpperCase()
  if (
    [
      'FAILURE',
      'FAILED',
      'ERROR',
      'TIMED_OUT',
      'CANCELLED',
      'ACTION_REQUIRED',
      'STARTUP_FAILURE',
    ].includes(conclusion) ||
    ['FAILURE', 'ERROR'].includes(status)
  ) {
    return 'failed'
  }
  if (['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING', 'REQUESTED'].includes(status)) {
    return 'pending'
  }
  if (conclusion === '' || ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) {
    return 'green'
  }
  if (
    ['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING', 'REQUESTED'].includes(conclusion)
  ) {
    return 'pending'
  }
  return 'failed'
}

function checksState(
  checks: readonly BoardCheck[] | undefined,
): 'none' | 'green' | 'pending' | 'failed' {
  if (checks === undefined || checks.length === 0) return 'none'
  const results = checks.map(checkResult)
  if (results.includes('failed')) return 'failed'
  if (results.includes('pending')) return 'pending'
  return 'green'
}

function parseBoardChecks(value: readonly unknown[]): BoardCheck[] {
  const checks: BoardCheck[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const name =
      typeof record.name === 'string'
        ? record.name
        : typeof record.context === 'string'
          ? record.context
          : undefined
    const status =
      typeof record.status === 'string'
        ? record.status
        : typeof record.state === 'string'
          ? record.state
          : undefined
    const conclusion =
      typeof record.conclusion === 'string'
        ? record.conclusion
        : typeof record.state === 'string'
          ? record.state
          : undefined
    checks.push({
      ...(name === undefined ? {} : { name }),
      ...(status === undefined ? {} : { status }),
      ...(conclusion === undefined ? {} : { conclusion }),
    })
  }
  return checks
}

/** The protection or merge-state block of one open pull request, if any. */
function protectionBlock(pullRequest: PullRequestInfo): string | undefined {
  if (pullRequest.mergeable === 'CONFLICTING') {
    return 'the pull request has merge conflicts with the base branch'
  }
  switch (pullRequest.mergeStateStatus) {
    case 'DIRTY':
      return 'the pull request has merge conflicts with the base branch'
    case 'BEHIND':
      return 'the pull request branch is behind the base branch'
    case 'DRAFT':
      return 'the pull request is a draft'
    case 'BLOCKED':
      return 'repository protection blocks the expected merge'
    default:
      return undefined
  }
}

/** Build the dependency rows: every open dependency pull request, outside change rows. */
export function buildDependencyBoard(
  pullRequests: readonly PullRequestInfo[],
  records: BoardRecords = {},
): DependencyBoardRow[] {
  const rows: DependencyBoardRow[] = []
  for (const pullRequest of pullRequests) {
    if (
      pullRequest.state !== 'OPEN' ||
      !pullRequest.headRefName.startsWith(DEPENDENCY_PREFIX) ||
      pullRequest.headRefName.length === DEPENDENCY_PREFIX.length
    ) {
      continue
    }
    const monitor = records.monitors?.[pullRequest.number]
    let state = 'awaiting owner review'
    let nextAction = `Approve the presented head of dependency pull request #${String(pullRequest.number)} with the standard GitHub review`
    if (approvedAt(records, pullRequest)) {
      state = 'approved; merge pending'
      nextAction = `Wait for the monitor to merge dependency pull request #${String(pullRequest.number)}`
    } else if (
      (monitor?.failures ?? 0) >= 2 ||
      monitor?.escalatedAt !== undefined ||
      monitor?.checkNotificationAt !== undefined
    ) {
      const notified =
        monitor?.escalatedAt !== undefined || monitor?.checkNotificationAt !== undefined
      state = 'checks failed; monitor waiting'
      nextAction = notified
        ? `Review the failed checks and escalation on dependency pull request #${String(pullRequest.number)}`
        : `Wait for the monitor to escalate or retry the failed checks on dependency pull request #${String(pullRequest.number)}`
    }
    rows.push({
      number: pullRequest.number,
      branch: pullRequest.headRefName,
      state,
      nextAction,
    })
  }
  return rows.sort((left, right) => left.number - right.number)
}

/** Build the board rows; only automation branches appear, newest state wins. */
export function buildBoard(
  pullRequests: readonly PullRequestInfo[],
  records: BoardRecords = {},
  now: number = Date.now(),
): BoardRow[] {
  interface Group {
    proposals: PullRequestInfo[]
    implementations: PullRequestInfo[]
    claimed: boolean
  }
  interface Evaluation {
    nextAction: string
    blockedReason?: string
    archiveStatus?: string
  }
  const groups = new Map<string, Group>()
  const groupOf = (change: string): Group => {
    const existing = groups.get(change)
    if (existing !== undefined) return existing
    const created: Group = { proposals: [], implementations: [], claimed: false }
    groups.set(change, created)
    return created
  }
  for (const pullRequest of pullRequests) {
    const split = changeOf(pullRequest.headRefName)
    if (split === undefined) continue
    const group = groupOf(split.change)
    if (split.kind === 'proposal') group.proposals.push(pullRequest)
    else group.implementations.push(pullRequest)
  }
  for (const claim of records.claims ?? []) {
    const group = groupOf(claim.change)
    if (claim.expiresAt > now) group.claimed = true
  }

  const rows: BoardRow[] = []
  const evaluations = new Map<string, Evaluation>()
  for (const [change, group] of [...groups].sort(([left], [right]) => left.localeCompare(right))) {
    const proposal = current(group.proposals)
    const implementation = current(group.implementations)
    const stateParts: string[] = []
    if (proposal !== undefined) stateParts.push(`proposal ${label(proposal)}`)
    if (implementation !== undefined) stateParts.push(`implementation ${label(implementation)}`)
    if (proposal === undefined && implementation === undefined) {
      stateParts.push(group.claimed ? 'claimed' : 'no pull request')
    }

    const evaluation: Evaluation = { nextAction: 'None' }
    const block = (reason: string, action: string): void => {
      evaluation.blockedReason = reason
      stateParts.push(`blocked: ${reason}`)
      evaluation.nextAction = action
    }
    if (implementation?.state === 'OPEN') {
      const archive =
        records.archives?.[implementation.number] ??
        records.monitors?.[implementation.number]?.archive
      const approval = records.approvals?.[implementation.number]
      const head = implementation.headRefOid
      const revoked = implementation.reviewDecision === 'CHANGES_REQUESTED'
      const checks = checksState(implementation.checks)
      const protectedBlock = protectionBlock(implementation)
      const number = String(implementation.number)
      if (archive !== undefined && head === archive.h2) {
        const verified = archive.verified === true || archive.planDigest !== undefined
        const approvedH1 =
          approval !== undefined &&
          (approval.commitSha === archive.h1 || approval.commitSha === archive.h2)
        if (!verified) {
          block(
            `archive commit ${archive.h2.slice(0, 12)} is not verified as the exact archive-only successor of H1 ${archive.h1.slice(0, 12)}`,
            `Recover the archive verification of implementation pull request #${number}; nothing merges without the verified H1 approval and archive receipt`,
          )
        } else if (revoked || !approvedH1) {
          block(
            `the H1 approval on ${archive.h1.slice(0, 12)} is missing or revoked for archive ${archive.h2.slice(0, 12)}`,
            `Recover implementation pull request #${number}: the recorded approval on H1 ${archive.h1.slice(0, 12)} no longer stands; archive merge is blocked`,
          )
        } else if (implementation.reviewDecision === 'REVIEW_REQUIRED') {
          block(
            `repository protection requires a separate approval of archive head ${archive.h2.slice(0, 12)}, incompatible with the single-approval H1 path`,
            `Recover implementation pull request #${number}: align repository protection with the single-approval H1 protocol; approve H1 ${archive.h1.slice(0, 12)}, never the archive-only H2`,
          )
        } else if (checks === 'failed') {
          block(
            `required archive checks failed on ${archive.h2.slice(0, 12)}`,
            `Fix the failed archive checks on implementation pull request #${number} and rerun the monitor`,
          )
        } else if (protectedBlock !== undefined) {
          block(
            `merge of archive ${archive.h2.slice(0, 12)} is blocked: ${protectedBlock}`,
            `Resolve the blocked merge on implementation pull request #${number}: ${protectedBlock}`,
          )
        } else {
          evaluation.archiveStatus = `H1 ${archive.h1.slice(0, 12)} approved; archive ${archive.h2.slice(0, 12)} pending checks`
          stateParts.push('implementation head H1 approved; verified archive-only H2 awaits checks')
          evaluation.nextAction =
            checks === 'green'
              ? `Wait for the monitor to merge implementation pull request #${number}; H1 approval remains the only approval`
              : `Wait for the verified archive checks on pull request #${number}; H1 approval remains the only approval`
        }
      } else if (archive !== undefined && head === archive.h1) {
        const approvedH1 = !revoked && approval !== undefined && approval.commitSha === archive.h1
        if (revoked) {
          block(
            'the owner approval on H1 was revoked or superseded by a changes-requested review',
            `Recover implementation pull request #${number}: wait for a fresh standard GitHub approval after the requested changes are resolved`,
          )
        } else if (approvedH1) {
          evaluation.archiveStatus = `H1 ${archive.h1.slice(0, 12)} approved; archive ${archive.h2.slice(0, 12)} pending checks`
          stateParts.push('implementation head approved; archive and merge pending')
          evaluation.nextAction = `Wait for the monitor to archive and merge implementation pull request #${number}`
        } else {
          stateParts.push('implementation awaits the owner approval review')
          evaluation.nextAction = `Approve the presented head of implementation pull request #${number} with the standard GitHub review`
        }
      } else if (revoked) {
        block(
          'the owner approval was revoked or superseded by a changes-requested review',
          `Recover implementation pull request #${number}: wait for a fresh standard GitHub approval after the requested changes are resolved`,
        )
      } else if (approvedAt(records, implementation)) {
        if (checks === 'failed') {
          block(
            `required checks failed on ${head?.slice(0, 12) ?? 'the presented head'}`,
            `Fix the failed checks on implementation pull request #${number} and rerun the monitor`,
          )
        } else if (protectedBlock !== undefined) {
          block(
            `merge is blocked: ${protectedBlock}`,
            `Resolve the blocked merge on implementation pull request #${number}: ${protectedBlock}`,
          )
        } else {
          stateParts.push('implementation head approved; archive and merge pending')
          evaluation.nextAction = `Wait for the monitor to archive and merge implementation pull request #${number}`
        }
      } else {
        stateParts.push('implementation awaits the owner approval review')
        evaluation.nextAction = `Approve the presented head of implementation pull request #${number} with the standard GitHub review`
      }
    } else if (proposal?.state === 'OPEN') {
      const revoked = proposal.reviewDecision === 'CHANGES_REQUESTED'
      const checks = checksState(proposal.checks)
      const protectedBlock = protectionBlock(proposal)
      const number = String(proposal.number)
      if (revoked) {
        block(
          'the proposal approval was revoked or superseded by a changes-requested review',
          `Recover proposal pull request #${number}: wait for a fresh standard GitHub approval after the requested changes are resolved`,
        )
      } else if (approvedAt(records, proposal)) {
        if (checks === 'failed') {
          block(
            `required checks failed on ${proposal.headRefOid?.slice(0, 12) ?? 'the presented head'}`,
            `Fix the failed checks on proposal pull request #${number} and rerun the monitor`,
          )
        } else if (protectedBlock !== undefined) {
          block(
            `merge is blocked: ${protectedBlock}`,
            `Resolve the blocked merge on proposal pull request #${number}: ${protectedBlock}`,
          )
        } else {
          stateParts.push('proposal approved; merge pending')
          evaluation.nextAction = `Wait for the monitor to merge proposal pull request #${number}`
        }
      } else {
        stateParts.push('proposal awaits the owner review')
        evaluation.nextAction = `Approve proposal pull request #${number} with the standard GitHub review`
      }
    } else if (implementation?.state === 'MERGED') {
      // A completed implementation is final even while a claim record has not
      // expired yet; the owner never waits for an already-merged pull request.
      stateParts.push('implementation merged; change complete')
    } else if (implementation?.state === 'CLOSED' && (implementation.mergedAt ?? null) === null) {
      stateParts.push('implementation closed without a merge')
      evaluation.nextAction = 'Wait for the implementation job to retry'
    } else if (proposal?.state === 'CLOSED' && (proposal.mergedAt ?? null) === null) {
      stateParts.push('proposal closed without a merge')
      evaluation.nextAction = 'Re-propose the change'
    } else if (group.claimed && proposal?.state === 'MERGED' && implementation === undefined) {
      // The plan merged and a run holds the change; nothing waits on the owner.
      stateParts.push('implementation claimed')
      evaluation.nextAction = `Wait for the implementation pull request for change "${change}"`
    } else if (proposal?.state === 'MERGED' && implementation === undefined) {
      stateParts.push('proposal merged')
      evaluation.nextAction = 'Wait for the implementation job to select the change'
    } else if (implementation === undefined && group.claimed) {
      evaluation.nextAction = 'Wait for the proposal pull request'
    }
    evaluations.set(change, evaluation)

    rows.push({
      change,
      ...(proposal === undefined ? {} : { proposal: label(proposal) }),
      ...(implementation === undefined ? {} : { implementation: label(implementation) }),
      state: stateParts.join('; '),
      nextAction: evaluation.nextAction,
    })
  }
  for (const binding of [...(records.issues ?? [])].sort(
    (left, right) => left.issue - right.issue,
  )) {
    const change = binding.change ?? ''
    const changeRow = rows.find((row) => row.change === change)
    const evaluation = change === '' ? undefined : evaluations.get(change)
    const stage =
      binding.stage ?? binding.stageHistory.at(-1)?.stage ?? binding.participation ?? 'waiting'
    let nextAction =
      changeRow?.nextAction ??
      (binding.participation === 'label-driven'
        ? `Wait for the owner's next stage request on issue #${String(binding.issue)}`
        : `Apply an OpenSpec stage label to issue #${String(binding.issue)}`)
    if (binding.status === 'suspended') {
      nextAction = `Recover the bound session of issue #${String(binding.issue)}: ${binding.blockedReason ?? 'the bound session is unavailable'}`
    } else if (
      stage === 'propose' &&
      binding.stageHistory.some(
        (entry) => entry.stage === 'propose' && entry.status === 'completed',
      ) &&
      evaluation?.blockedReason === undefined &&
      evaluation?.archiveStatus === undefined
    ) {
      nextAction = `Wait for the owner review of the proposal pull request; apply openspec-apply to issue #${String(binding.issue)} when ready`
    } else if (
      stage === 'explore' &&
      binding.stageHistory.some(
        (entry) => entry.stage === 'explore' && entry.status === 'completed',
      ) &&
      evaluation?.blockedReason === undefined &&
      evaluation?.archiveStatus === undefined
    ) {
      nextAction = `Wait for the owner's next stage label on issue #${String(binding.issue)} (openspec-explore does not request a proposal)`
    } else if (binding.status === 'completed') {
      nextAction = 'None (reopening the issue reuses the original session)'
    }
    rows.push({
      change: change === '' ? `issue #${String(binding.issue)}` : change,
      issue: binding.issue,
      stage,
      ...(change === '' ? {} : { linkedChange: change }),
      ...(changeRow?.proposal === undefined ? {} : { proposal: changeRow.proposal }),
      ...(changeRow?.implementation === undefined
        ? {}
        : { implementation: changeRow.implementation }),
      state: [
        `issue #${String(binding.issue)} stage ${stage}`,
        `session ${binding.sessionId ?? 'unbound'}`,
        ...(evaluation?.archiveStatus === undefined ? [] : [evaluation.archiveStatus]),
        ...(evaluation?.blockedReason === undefined
          ? []
          : [`blocked: ${evaluation.blockedReason}`]),
        ...(binding.status === 'suspended'
          ? [`blocked: ${binding.blockedReason ?? 'session recovery required'}`]
          : []),
      ].join('; '),
      nextAction,
    })
  }
  return rows
}

/** Render the board as a short text table. */
export function formatBoard(rows: readonly BoardRow[]): string {
  if (rows.length === 0) return 'No automation pull requests.'
  return rows
    .map((row) =>
      [
        `${row.change}: ${row.state}`,
        `  proposal: ${row.proposal ?? '-'}`,
        `  implementation: ${row.implementation ?? '-'}`,
        `  next: ${row.nextAction}`,
      ].join('\n'),
    )
    .join('\n\n')
}

const OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      rows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            change: { type: 'string' },
            issue: { type: 'integer' },
            stage: { type: 'string' },
            linkedChange: { type: 'string' },
            proposal: { type: 'string' },
            implementation: { type: 'string' },
            state: { type: 'string' },
            nextAction: { type: 'string' },
          },
          required: ['change', 'state', 'nextAction'],
          additionalProperties: false,
        },
      },
      dependencies: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            number: { type: 'integer' },
            branch: { type: 'string' },
            state: { type: 'string' },
            nextAction: { type: 'string' },
          },
          required: ['number', 'branch', 'state', 'nextAction'],
          additionalProperties: false,
        },
      },
    },
    required: ['rows', 'dependencies'],
    additionalProperties: false,
  },
  render: (_args: unknown, value: unknown) => {
    const rows =
      typeof value === 'object' &&
      value !== null &&
      Array.isArray((value as { rows?: unknown }).rows)
        ? ((value as { rows: ReadonlyArray<BoardRow> }).rows ?? [])
        : []
    const dependencies =
      typeof value === 'object' &&
      value !== null &&
      Array.isArray((value as { dependencies?: unknown }).dependencies)
        ? ((value as { dependencies: ReadonlyArray<DependencyBoardRow> }).dependencies ?? [])
        : []
    const dependencyText =
      dependencies.length === 0
        ? ''
        : `\n\nDependency updates:\n${dependencies
            .map((row) => `${row.branch}: ${row.state}\n  next: ${row.nextAction}`)
            .join('\n')}`
    const boardText = rows.length === 0 && dependencies.length > 0 ? '' : formatBoard(rows)
    return [{ type: 'text' as const, text: `${boardText}${dependencyText}` }]
  },
} satisfies ToolDefinition['output']

export interface BoardToolDeps {
  /** The session's working directory; the registry is read from here. */
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  /** Mint the app installation token for this read. */
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  /** Registry reader; the board state lives in the configured checkout. */
  readonly readConfig?: (root: string) => BacklogConfig
}

/** The read-only board tool; it lists pull requests and reads local records only. */
export function buildBoardTool(deps: BoardToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_board',
    description:
      'Read-only owner board for the backlog automation. For each change it lists the proposal pull request, the implementation pull request, the current state, and the next expected owner action. It reads GitHub and the local backlog state only.',
    parameters: {
      change: {
        type: 'string',
        description: 'Show only this change name; omit for every automation change.',
      },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const change =
        typeof args === 'object' &&
        args !== null &&
        typeof (args as { change?: unknown }).change === 'string'
          ? (args as { change: string }).change
          : undefined
      const root = deps.resolveRoot(exec)
      // The approval and claim records belong to the dedicated checkout, even
      // when this call arrives from the main checkout without an agent session.
      const config = readConfig(root)
      const trackerError = trackerBoundaryError(config)
      if (trackerError !== undefined) throw new Error(trackerError)
      const configured = config.checkoutPath
      const stateRoot = existsSync(configured) ? configured : root
      const token = await deps.token(root, exec.signal)
      const listed = await deps.gh.run(
        'gh',
        [
          'pr',
          'list',
          '--state',
          'all',
          '--limit',
          '100',
          '--json',
          'number,headRefName,state,headRefOid,mergedAt,url,author,statusCheckRollup,mergeStateStatus,mergeable,reviewDecision',
        ],
        { cwd: stateRoot, env: appTokenEnv(token), signal: exec.signal },
      )
      if (listed.exitCode !== 0) {
        throw new Error(
          `backlog: the owner board could not list pull requests (gh exit ${String(listed.exitCode)}): ${listed.stderr.trim().slice(0, 300)}`,
        )
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(listed.stdout)
      } catch {
        throw new Error('backlog: the owner board received an unreadable pull-request list')
      }
      const pullRequests: PullRequestInfo[] = []
      const identity = await readIdentity(stateRoot)
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (typeof entry !== 'object' || entry === null) continue
          const record = entry as Record<string, unknown>
          const state = record.state
          if (
            typeof record.number !== 'number' ||
            typeof record.headRefName !== 'string' ||
            (state !== 'OPEN' && state !== 'CLOSED' && state !== 'MERGED')
          ) {
            continue
          }
          const authorAccount =
            typeof record.author === 'object' && record.author !== null
              ? (record.author as GithubAccount)
              : undefined
          const author = typeof authorAccount?.login === 'string' ? authorAccount.login : undefined
          if (
            authorAccount !== undefined &&
            author !== undefined &&
            identity !== undefined &&
            !isAppAccount(
              authorAccount,
              {
                login: identity.appLogin,
                ...(identity.appAccountId === undefined ? {} : { id: identity.appAccountId }),
              },
              { isBot: authorAccount.is_bot === true || authorAccount.type === 'Bot' },
            )
          ) {
            continue
          }
          pullRequests.push({
            number: record.number,
            headRefName: record.headRefName,
            state,
            ...(typeof record.headRefOid === 'string' ? { headRefOid: record.headRefOid } : {}),
            ...(typeof record.mergedAt === 'string' || record.mergedAt === null
              ? { mergedAt: record.mergedAt as string | null }
              : {}),
            ...(typeof record.url === 'string' ? { url: record.url } : {}),
            ...(author === undefined ? {} : { author }),
            ...(Array.isArray(record.statusCheckRollup)
              ? { checks: parseBoardChecks(record.statusCheckRollup) }
              : {}),
            ...(typeof record.mergeStateStatus === 'string'
              ? { mergeStateStatus: record.mergeStateStatus }
              : {}),
            ...(typeof record.mergeable === 'string' ? { mergeable: record.mergeable } : {}),
            ...(typeof record.reviewDecision === 'string'
              ? { reviewDecision: record.reviewDecision }
              : {}),
          })
        }
      }
      const approvals: Record<number, ApprovalRecord> = {}
      for (const pullRequest of pullRequests) {
        const approval = await readApproval(stateRoot, pullRequest.number)
        if (approval !== undefined) approvals[pullRequest.number] = approval
      }
      const claims = await listClaimRecords(stateRoot)
      const issues = await listIssueBindings(stateRoot)
      const archives: Record<number, ArchiveRecord> = {}
      const monitors: Record<number, MonitorRecord> = {}
      for (const pullRequest of pullRequests) {
        const record = await readMonitorRecord(stateRoot, pullRequest.number)
        if (record?.archive !== undefined) archives[pullRequest.number] = record.archive
        if (record !== undefined) monitors[pullRequest.number] = record
      }
      const rows = buildBoard(pullRequests, { approvals, claims, issues, archives }).filter(
        (row) =>
          change === undefined ||
          row.change === change ||
          row.linkedChange === change ||
          (change !== undefined &&
            row.issue !== undefined &&
            row.change === `issue #${String(row.issue)}`),
      )
      const dependencies = buildDependencyBoard(pullRequests, { approvals, monitors })
      return { rows, dependencies }
    },
  }
}
