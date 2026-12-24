import { createHash } from 'node:crypto'
import { redactText } from '../redact.js'
import type {
  SessionReviewObligation,
  SessionReviewRedFlag,
  SessionReviewRedFlagKind,
  SessionReviewRole,
  SessionReviewSeverity,
} from './contracts.js'

/**
 * Deterministic Session Execution Review red flags (design D4). This module is
 * a pure function over already-observed Workflows facts: it reads review
 * rounds, execution events and tool/job observations, never calls a model,
 * and never mutates its input.
 */

export interface SessionReviewRedFlagThresholds {
  /** Identical failed attempts needed before a command is flagged. */
  readonly failedCommandRepeats: number
  /** Active-time window without progress that marks an active agent stalled. */
  readonly stalledAfterMs: number
  /** Age after which a blocked resource, worker or decision wait is long. */
  readonly longWaitMs: number
  /** Review interval after which an open obligation or decision is stale. */
  readonly staleAfterMs: number
  /** Elapsed interval over which effort must grow without verified progress. */
  readonly effortWindowMs: number
}

export const SESSION_REVIEW_RED_FLAG_DEFAULTS: SessionReviewRedFlagThresholds = {
  failedCommandRepeats: 2,
  stalledAfterMs: 10 * 60_000,
  longWaitMs: 10 * 60_000,
  staleAfterMs: 30 * 60_000,
  effortWindowMs: 30 * 60_000,
}

/** One Workflows review round, mapped from a ReviewRecord or ReviewStageObservation. */
export interface RedFlagReviewRound {
  readonly id: string
  readonly unitId: string
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR' | 'PENDING'
  readonly digest: string
  readonly at: number
  /** Reviewed worktree/change identity; falls back to digest when omitted. */
  readonly worktreeDigest?: string
  readonly findings?: number
}

/** One tool/job command observation, mapped from ShellResultObservation. */
export interface RedFlagCommandAttempt {
  readonly callId: string
  /** Observed session that ran the command; attempts never combine across sessions. */
  readonly sessionId: string
  readonly command: string
  readonly at: number
  readonly exitCode: number
  readonly kind?: 'command' | 'build' | 'test'
  readonly output?: string
  readonly failureSignature?: string
  /** Relevant input identity; a different value clears an earlier repeat streak. */
  readonly changeDigest?: string
}

export type RedFlagAgentState =
  | 'active'
  | 'idle'
  | 'paused'
  | 'exited'
  | 'failed'
  | 'blocked'
  | 'completed'
  | 'stopped'

export interface RedFlagAgentObservation {
  readonly sessionId: string
  readonly parentSessionId?: string
  readonly role?: SessionReviewRole
  readonly state: RedFlagAgentState
  readonly lastProgressAt?: number
  readonly openObligationIds?: readonly string[]
  readonly lastActivityKind?: string
}

export interface RedFlagReadyLane {
  readonly laneId: string
  readonly independent: boolean
  readonly ready: boolean
  readonly mode?: 'read' | 'write'
  readonly hasActiveWriter?: boolean
  readonly blockedBy?: string
}

export interface RedFlagCapacityObservation {
  readonly freeWriteSlots?: number
  readonly freeRuntimeSlots?: number
  readonly lanes: readonly RedFlagReadyLane[]
}

export type RedFlagWaitKind = 'resource' | 'worker' | 'decision' | 'gate' | 'other'

export interface RedFlagWaitObservation {
  readonly id: string
  readonly kind: RedFlagWaitKind
  readonly waitingSince: number
  /** Defaults to true: an open wait blocks progress unless explicitly denied. */
  readonly progressBlocked?: boolean
  readonly reason?: string
  readonly owner?: string
  readonly subject?: string
}

export interface RedFlagGateObservation {
  readonly id: string
  readonly name?: string
  readonly status: 'open' | 'blocked' | 'passed' | 'failed' | 'waiting'
  readonly blockedAt?: number
  readonly reason?: string
  readonly nextAction?: string
  readonly availableActions?: readonly string[]
  readonly owner?: string
}

export interface RedFlagWorkflowTransition {
  readonly id: string
  readonly workflowId?: string
  readonly from: string
  readonly to: string
  readonly at: number
  /** Result identity after the transition; omitted means unchanged. */
  readonly resultDigest?: string
  /** Explicit marker that the transition produced a new result. */
  readonly resultChanged?: boolean
}

export interface RedFlagClaimedFix {
  readonly id: string
  readonly kind: SessionReviewRedFlagKind
  readonly subject: string
  readonly claimedAt: number
  readonly evidence: string
  /** Optional exact original fingerprint; defaults to kind + subject. */
  readonly flagFingerprint?: string
}

export interface RedFlagEffortObservation {
  readonly subject?: string
  readonly sessionId?: string
  readonly baseline: {
    readonly at: number
    readonly activeMs: number
    readonly inputTokens?: number
    readonly outputTokens?: number
  }
  readonly current: {
    readonly at: number
    readonly activeMs: number
    readonly inputTokens?: number
    readonly outputTokens?: number
  }
  readonly lastVerifiedProgressAt?: number
  readonly progress?: readonly { readonly at: number; readonly evidence: string }[]
}

export interface RedFlagOwnerDecisionObservation {
  readonly id: string
  readonly sessionId?: string
  readonly question: string
  readonly requestedAt: number
  readonly status: 'open' | 'answered' | 'withdrawn'
  readonly answer?: string
  readonly releaseCondition?: string
  /** Defaults to true: an open owner decision blocks completion. */
  readonly blocksCompletion?: boolean
  readonly owner?: string
  readonly nextAction?: string
}

export interface SessionReviewRedFlagInput {
  readonly now: number
  /** Root tree owning the observed facts; emitted flags carry this ownership. */
  readonly rootSessionId?: string
  readonly thresholds?: Partial<SessionReviewRedFlagThresholds>
  readonly previousFlags?:
    | readonly SessionReviewRedFlag[]
    | Readonly<Record<string, SessionReviewRedFlag>>
  /** Workflows review records: repeated rounds, unchanged digests, FINDINGS loops. */
  readonly reviewRounds?: readonly RedFlagReviewRound[]
  /** Tool/job observations: failed command, build and test attempts. */
  readonly commandAttempts?: readonly RedFlagCommandAttempt[]
  /** Session tree observations: active, idle, exited and failed agents. */
  readonly agents?: readonly RedFlagAgentObservation[]
  readonly capacity?: RedFlagCapacityObservation
  readonly waits?: readonly RedFlagWaitObservation[]
  readonly gates?: readonly RedFlagGateObservation[]
  /** Execution events: workflow state transitions and their result identity. */
  readonly transitions?: readonly RedFlagWorkflowTransition[]
  readonly claimedFixes?: readonly RedFlagClaimedFix[]
  readonly efforts?: readonly RedFlagEffortObservation[]
  readonly obligations?: readonly SessionReviewObligation[]
  readonly ownerDecisions?: readonly RedFlagOwnerDecisionObservation[]
}

export interface SessionReviewRedFlagCollection {
  /** Flags detected in the current observations; firstSeenAt survives reruns. */
  readonly active: readonly SessionReviewRedFlag[]
  /** Previously active flags no longer detected, now marked inactive. */
  readonly closed: readonly SessionReviewRedFlag[]
  /** Registry-ready map of active, closed and historically retained flags by id. */
  readonly redFlags: Readonly<Record<string, SessionReviewRedFlag>>
}

interface DraftFlag {
  readonly kind: SessionReviewRedFlagKind
  readonly severity: SessionReviewSeverity
  readonly subject: string
  readonly summary: string
  readonly evidence: readonly string[]
  readonly suggestedOwner: string
  readonly suggestedAction: string
  readonly discriminator: string
  readonly observedAt: number
  readonly sessionId?: string
}

function digestOf(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function fingerprintFor(
  kind: SessionReviewRedFlagKind,
  subject: string,
  discriminator: string,
  rootSessionId = '',
): string {
  const identity = rootSessionId === '' ? discriminator : `${rootSessionId}\u0000${discriminator}`
  return `${kind}:${digestOf(`${kind}\u0000${subject}\u0000${identity}`).slice(0, 32)}`
}

function redFlagIdFor(fingerprint: string): string {
  return `rf-${digestOf(fingerprint).slice(0, 16)}`
}

function cleanText(value: string, maximum = 240): string {
  const redacted = redactText(value).replace(/\s+/gu, ' ').trim()
  return redacted.length <= maximum ? redacted : `${redacted.slice(0, Math.max(0, maximum - 1))}…`
}

function commandKeyOf(value: string): string {
  return redactText(value).replace(/\s+/gu, ' ').trim()
}

function resolveThresholds(input: SessionReviewRedFlagInput): SessionReviewRedFlagThresholds {
  const custom = input.thresholds
  const numberOr = (key: keyof SessionReviewRedFlagThresholds): number => {
    const value = custom?.[key]
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : SESSION_REVIEW_RED_FLAG_DEFAULTS[key]
  }
  return {
    failedCommandRepeats: Math.max(2, Math.floor(numberOr('failedCommandRepeats'))),
    stalledAfterMs: numberOr('stalledAfterMs'),
    longWaitMs: numberOr('longWaitMs'),
    staleAfterMs: numberOr('staleAfterMs'),
    effortWindowMs: numberOr('effortWindowMs'),
  }
}

function previousFlagsOf(input: SessionReviewRedFlagInput): SessionReviewRedFlag[] {
  const raw = input.previousFlags
  if (raw === undefined) return []
  const list: readonly SessionReviewRedFlag[] = Array.isArray(raw)
    ? raw
    : Object.values(raw as Readonly<Record<string, SessionReviewRedFlag>>)
  return list.filter(
    (flag) =>
      typeof flag?.id === 'string' &&
      typeof flag.fingerprint === 'string' &&
      Number.isFinite(flag.firstSeenAt) &&
      Number.isFinite(flag.lastSeenAt),
  )
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function detectReviewRounds(rounds: readonly RedFlagReviewRound[] | undefined): DraftFlag[] {
  if (rounds === undefined || rounds.length === 0) return []
  const byUnit = new Map<string, RedFlagReviewRound[]>()
  for (const round of rounds) {
    if (
      !Number.isFinite(round.at) ||
      round.id.trim() === '' ||
      round.unitId.trim() === '' ||
      round.digest.trim() === ''
    ) {
      continue
    }
    const list = byUnit.get(round.unitId) ?? []
    list.push(round)
    byUnit.set(round.unitId, list)
  }
  const flags: DraftFlag[] = []
  for (const unitId of [...byUnit.keys()].sort(compareText)) {
    const unitRounds = byUnit.get(unitId) ?? []
    unitRounds.sort((left, right) => left.at - right.at || compareText(left.id, right.id))
    const unitLabel = cleanText(unitId, 160)
    const worktreeOf = (round: RedFlagReviewRound): string => round.worktreeDigest ?? round.digest
    interface ReviewAnchor {
      readonly digest: string
      readonly worktreeId: string
      readonly rounds: RedFlagReviewRound[]
    }
    const anchors: ReviewAnchor[] = []
    let anchor: ReviewAnchor | undefined
    for (const round of unitRounds) {
      const worktreeId = worktreeOf(round)
      if (
        anchor !== undefined &&
        anchor.digest === round.digest &&
        anchor.worktreeId === worktreeId
      ) {
        anchor.rounds.push(round)
        continue
      }
      if (round.verdict === 'FINDINGS') {
        anchor = { digest: round.digest, worktreeId, rounds: [round] }
        anchors.push(anchor)
      } else {
        anchor = undefined
      }
    }
    const coveredRounds = new Set<string>()
    for (const current of anchors) {
      if (current.rounds.length < 2) continue
      const ids = current.rounds.map((round) => round.id)
      for (const id of ids) coveredRounds.add(id)
      const first = current.rounds[0] as RedFlagReviewRound
      const last = current.rounds.at(-1) as RedFlagReviewRound
      const digestLabel = cleanText(current.digest, 120)
      const worktreeLabel = cleanText(current.worktreeId, 120)
      const named =
        ids.length === 2
          ? `${cleanText(ids[0] ?? '', 100)} and ${cleanText(ids[1] ?? '', 100)}`
          : `${cleanText(ids[0] ?? '', 100)} through ${cleanText(last.id, 100)} (${String(ids.length)} rounds)`
      flags.push({
        kind: 'repeated_review_without_fix',
        severity: 'high',
        subject: unitLabel,
        summary: `Review rounds ${named} for ${unitLabel} repeated after FINDINGS on unchanged digest ${digestLabel}.`,
        evidence: [
          ...ids.map((id) => `review-round:${cleanText(id, 100)}`),
          `review-digest:${digestLabel}`,
          `worktree:${worktreeLabel}`,
          `first-round:${cleanText(first.id, 100)}`,
          `latest-round:${cleanText(last.id, 100)}`,
          `round-count:${String(ids.length)}`,
        ],
        suggestedOwner: 'lead',
        suggestedAction: `Repair the FINDINGS for ${unitLabel} before starting another review round on the unchanged digest.`,
        discriminator: `${current.digest}\u0000${current.worktreeId}`,
        observedAt: last.at,
      })
    }

    const runs: RedFlagReviewRound[][] = []
    let run: RedFlagReviewRound[] = []
    for (const round of unitRounds) {
      const worktreeId = worktreeOf(round)
      if (run.length === 0 || worktreeOf(run[0] as RedFlagReviewRound) === worktreeId) {
        run.push(round)
      } else {
        runs.push(run)
        run = [round]
      }
    }
    if (run.length > 0) runs.push(run)
    for (const current of runs) {
      if (current.length < 2) continue
      if (current.every((round) => coveredRounds.has(round.id))) continue
      const ids = current.map((round) => round.id)
      const latest = current.at(-1) as RedFlagReviewRound
      const worktreeId = worktreeOf(current[0] as RedFlagReviewRound)
      const worktreeLabel = cleanText(worktreeId, 120)
      const named = ids.map((id) => cleanText(id, 100)).join(', ')
      flags.push({
        kind: 'repeated_round_without_change',
        severity: 'medium',
        subject: unitLabel,
        summary: `Review rounds ${named} for ${unitLabel} repeated without an intervening worktree change (${worktreeLabel}).`,
        evidence: [
          ...ids.map((id) => `review-round:${cleanText(id, 100)}`),
          `worktree:${worktreeLabel}`,
          `round-count:${String(ids.length)}`,
        ],
        suggestedOwner: 'lead',
        suggestedAction: `Change the reviewed worktree or stop repeating review rounds for ${unitLabel}.`,
        discriminator: worktreeId,
        observedAt: latest.at,
      })
    }
  }
  return flags
}

function failureSignatureOf(attempt: RedFlagCommandAttempt): string {
  const explicit = attempt.failureSignature?.trim()
  if (explicit !== undefined && explicit !== '') return cleanText(explicit, 160)
  const output = attempt.output?.trim()
  if (output !== undefined && output !== '') {
    return `output-${digestOf(output.replace(/\r\n?/gu, '\n')).slice(0, 16)}`
  }
  return `exit-${String(attempt.exitCode)}`
}

function detectCommandAttempts(
  attempts: readonly RedFlagCommandAttempt[] | undefined,
  thresholds: SessionReviewRedFlagThresholds,
): DraftFlag[] {
  if (attempts === undefined || attempts.length === 0) return []
  const bySession = new Map<string, Map<string, RedFlagCommandAttempt[]>>()
  for (const attempt of attempts) {
    const sessionId = attempt.sessionId?.trim() ?? ''
    if (
      sessionId === '' ||
      !Number.isFinite(attempt.at) ||
      !Number.isFinite(attempt.exitCode) ||
      attempt.callId.trim() === ''
    ) {
      continue
    }
    const commandKey = commandKeyOf(attempt.command)
    if (commandKey === '') continue
    const byCommand = bySession.get(sessionId) ?? new Map<string, RedFlagCommandAttempt[]>()
    const list = byCommand.get(commandKey) ?? []
    list.push(attempt)
    byCommand.set(commandKey, list)
    bySession.set(sessionId, byCommand)
  }
  const flags: DraftFlag[] = []
  for (const sessionId of [...bySession.keys()].sort(compareText)) {
    const byCommand = bySession.get(sessionId) as Map<string, RedFlagCommandAttempt[]>
    const sessionLabel = cleanText(sessionId, 120)
    for (const commandKey of [...byCommand.keys()].sort(compareText)) {
      const commandAttempts = byCommand.get(commandKey) ?? []
      commandAttempts.sort(
        (left, right) => left.at - right.at || compareText(left.callId, right.callId),
      )
      const label = cleanText(commandKey, 200)
      let currentChange: string | undefined
      const streaks = new Map<
        string,
        {
          readonly ids: string[]
          readonly kind: string
          lastAt: number
          lastExitCode: number
        }
      >()
      for (const attempt of commandAttempts) {
        const change = attempt.changeDigest ?? ''
        if (currentChange === undefined) currentChange = change
        else if (change !== currentChange) {
          streaks.clear()
          currentChange = change
        }
        if (attempt.exitCode === 0) {
          streaks.clear()
          continue
        }
        const signature = failureSignatureOf(attempt)
        let streak = streaks.get(signature)
        if (streak === undefined) {
          streak = {
            ids: [],
            kind: attempt.kind ?? 'command',
            lastAt: attempt.at,
            lastExitCode: attempt.exitCode,
          }
          streaks.set(signature, streak)
        }
        streak.ids.push(attempt.callId)
        streak.lastAt = attempt.at
        streak.lastExitCode = attempt.exitCode
      }
      for (const signature of [...streaks.keys()].sort(compareText)) {
        const streak = streaks.get(signature)
        if (streak === undefined || streak.ids.length < thresholds.failedCommandRepeats) continue
        const summary = `Identical ${streak.kind} command "${label}" failed ${String(streak.ids.length)} times with failure signature ${signature} and no relevant change between attempts.`
        flags.push({
          kind: 'identical_failed_command',
          severity: 'medium',
          subject: label,
          summary,
          evidence: [
            ...streak.ids.map((id) => `command-attempt:${cleanText(id, 100)}`),
            `failure-signature:${signature}`,
            `repeat-count:${String(streak.ids.length)}`,
            `exit-code:${String(streak.lastExitCode)}`,
            `command-kind:${streak.kind}`,
            `session:${sessionLabel}`,
          ],
          suggestedOwner: 'worker',
          suggestedAction: `Fix the cause of the repeated ${streak.kind} failure or change the command inputs before retrying.`,
          discriminator: `${commandKey}\u0000${signature}\u0000${sessionId}`,
          observedAt: streak.lastAt,
          sessionId: sessionLabel,
        })
      }
    }
  }
  return flags
}

function detectAgents(
  agents: readonly RedFlagAgentObservation[] | undefined,
  now: number,
  thresholds: SessionReviewRedFlagThresholds,
): DraftFlag[] {
  if (agents === undefined || agents.length === 0) return []
  const flags: DraftFlag[] = []
  const sorted = [...agents].sort((left, right) => compareText(left.sessionId, right.sessionId))
  for (const agent of sorted) {
    if (agent.sessionId.trim() === '') continue
    const open = (agent.openObligationIds ?? []).filter((id) => id.trim() !== '')
    if (open.length === 0) continue
    const sessionId = cleanText(agent.sessionId, 120)
    const openLabel = open.map((id) => cleanText(id, 100)).join(', ')
    if (
      agent.state === 'active' &&
      agent.lastProgressAt !== undefined &&
      Number.isFinite(agent.lastProgressAt)
    ) {
      const age = now - agent.lastProgressAt
      if (age >= thresholds.stalledAfterMs) {
        flags.push({
          kind: 'stalled_agent',
          severity: 'medium',
          subject: sessionId,
          summary: `Agent ${sessionId} has made no progress for ${String(age)}ms while ${String(open.length)} obligation(s) remain unfinished: ${openLabel}.`,
          evidence: [
            `session:${sessionId}`,
            `agent-state:${agent.state}`,
            `last-progress-at:${String(agent.lastProgressAt)}`,
            `stalled-for-ms:${String(age)}`,
            `open-obligations:${openLabel}`,
          ],
          suggestedOwner: 'lead',
          suggestedAction:
            'Inspect the stalled agent and unblock, replace, or reassign its unfinished obligations.',
          discriminator: '',
          observedAt: now,
          sessionId,
        })
      }
    }
    if (agent.state === 'idle' || agent.state === 'exited' || agent.state === 'failed') {
      flags.push({
        kind: 'idle_agent',
        severity: 'medium',
        subject: sessionId,
        summary: `Agent ${sessionId} is ${agent.state} while ${String(open.length)} obligation(s) remain unfinished: ${openLabel}.`,
        evidence: [
          `session:${sessionId}`,
          `agent-state:${agent.state}`,
          `open-obligations:${openLabel}`,
          ...(agent.lastProgressAt === undefined
            ? []
            : [`last-progress-at:${String(agent.lastProgressAt)}`]),
        ],
        suggestedOwner: 'lead',
        suggestedAction:
          'Reassign the unfinished obligations of the idle agent or close them with evidence.',
        discriminator: '',
        observedAt: now,
        sessionId,
      })
    }
  }
  return flags
}

function detectCapacity(
  capacity: RedFlagCapacityObservation | undefined,
  now: number,
): DraftFlag[] {
  if (capacity === undefined) return []
  const flags: DraftFlag[] = []
  const lanes = [...(capacity.lanes ?? [])].sort((left, right) =>
    compareText(left.laneId, right.laneId),
  )
  for (const lane of lanes) {
    if (lane.laneId.trim() === '') continue
    if (!lane.ready || !lane.independent) continue
    if (lane.hasActiveWriter === true) continue
    if (lane.blockedBy !== undefined && lane.blockedBy.trim() !== '') continue
    const mode = lane.mode ?? 'write'
    const free = mode === 'write' ? capacity.freeWriteSlots : capacity.freeRuntimeSlots
    if (free === undefined || !Number.isFinite(free) || free <= 0) continue
    const laneId = cleanText(lane.laneId, 120)
    const resource = mode === 'write' ? 'write' : 'runtime'
    flags.push({
      kind: 'unused_capacity',
      severity: 'medium',
      subject: laneId,
      summary: `Ready independent ${mode} lane ${laneId} has no active writer while ${String(free)} compatible ${resource} slot(s) are free.`,
      evidence: [`lane:${laneId}`, `mode:${mode}`, `free-${resource}-slots:${String(free)}`],
      suggestedOwner: 'scheduler',
      suggestedAction: `Dispatch the ready independent lane ${laneId} using the free compatible capacity.`,
      discriminator: mode,
      observedAt: now,
    })
  }
  return flags
}

function detectWaits(
  waits: readonly RedFlagWaitObservation[] | undefined,
  now: number,
  thresholds: SessionReviewRedFlagThresholds,
): DraftFlag[] {
  if (waits === undefined || waits.length === 0) return []
  const flags: DraftFlag[] = []
  const sorted = [...waits].sort((left, right) => compareText(left.id, right.id))
  for (const wait of sorted) {
    if (wait.id.trim() === '' || !Number.isFinite(wait.waitingSince)) continue
    if (wait.progressBlocked === false) continue
    const age = now - wait.waitingSince
    if (age < thresholds.longWaitMs) continue
    const subject = cleanText(wait.subject ?? wait.id, 160)
    const waitId = cleanText(wait.id, 120)
    const reason = wait.reason === undefined ? '' : cleanText(wait.reason, 160)
    flags.push({
      kind: 'long_wait',
      severity: 'medium',
      subject,
      summary: `Wait ${waitId} for ${wait.kind} has been blocking progress for ${String(age)}ms${reason === '' ? '' : `: ${reason}`}.`,
      evidence: [
        `wait:${waitId}`,
        `wait-kind:${wait.kind}`,
        `waiting-since:${String(wait.waitingSince)}`,
        `wait-age-ms:${String(age)}`,
        ...(reason === '' ? [] : [`wait-reason:${reason}`]),
      ],
      suggestedOwner: wait.owner === undefined ? 'lead' : cleanText(wait.owner, 60),
      suggestedAction: `Release or escalate the ${wait.kind} wait; if no action is available, record the blocking reason.`,
      discriminator: wait.id,
      observedAt: now,
    })
  }
  return flags
}

function detectGates(
  gates: readonly RedFlagGateObservation[] | undefined,
  now: number,
): DraftFlag[] {
  if (gates === undefined || gates.length === 0) return []
  const flags: DraftFlag[] = []
  const sorted = [...gates].sort((left, right) => compareText(left.id, right.id))
  for (const gate of sorted) {
    if (gate.id.trim() === '' || gate.status !== 'blocked') continue
    const nextAction = gate.nextAction?.trim() ?? ''
    const available = (gate.availableActions ?? []).filter((action) => action.trim() !== '')
    if (nextAction !== '' || available.length > 0) continue
    const gateId = cleanText(gate.id, 120)
    const reason = gate.reason === undefined ? '' : cleanText(gate.reason, 200)
    flags.push({
      kind: 'blocked_gate_without_action',
      severity: 'medium',
      subject: gateId,
      summary: `Gate ${gateId} is blocked with no available next action${reason === '' ? '' : `: ${reason}`}.`,
      evidence: [
        `gate:${gateId}`,
        `gate-status:${gate.status}`,
        ...(reason === '' ? [] : [`gate-reason:${reason}`]),
        ...(gate.blockedAt === undefined || !Number.isFinite(gate.blockedAt)
          ? []
          : [`blocked-at:${String(gate.blockedAt)}`]),
      ],
      suggestedOwner: gate.owner === undefined ? 'lead' : cleanText(gate.owner, 60),
      suggestedAction: `Define an available next action for gate ${gateId} or escalate the blocking condition.`,
      discriminator: '',
      observedAt: now,
    })
  }
  return flags
}

function detectWorkflowCycles(
  transitions: readonly RedFlagWorkflowTransition[] | undefined,
): DraftFlag[] {
  if (transitions === undefined || transitions.length === 0) return []
  const byWorkflow = new Map<string, RedFlagWorkflowTransition[]>()
  for (const transition of transitions) {
    if (
      !Number.isFinite(transition.at) ||
      transition.id.trim() === '' ||
      transition.from.trim() === '' ||
      transition.to.trim() === ''
    ) {
      continue
    }
    const workflowId = transition.workflowId ?? 'workflow'
    const list = byWorkflow.get(workflowId) ?? []
    list.push(transition)
    byWorkflow.set(workflowId, list)
  }
  const flags: DraftFlag[] = []
  for (const workflowId of [...byWorkflow.keys()].sort(compareText)) {
    const workflowTransitions = byWorkflow.get(workflowId) ?? []
    workflowTransitions.sort((left, right) => left.at - right.at || compareText(left.id, right.id))
    const first = workflowTransitions[0] as RedFlagWorkflowTransition
    let resultId = 'initial'
    let resultChangedSinceStart = false
    const states: string[] = [first.from]
    const path: RedFlagWorkflowTransition[] = []
    const seen = new Map<string, number>()
    const keyOf = (state: string, result: string): string => `${state}\u0000${result}`
    seen.set(keyOf(first.from, resultId), 0)
    for (const transition of workflowTransitions) {
      if (transition.resultDigest !== undefined) {
        const declared = `digest:${transition.resultDigest}`
        if (resultId !== 'initial' && resultId !== declared) resultChangedSinceStart = true
        resultId = declared
      }
      if (transition.resultChanged === true) {
        resultChangedSinceStart = true
        resultId = `changed:${transition.id}`
      }
      path.push(transition)
      states.push(transition.to)
      const key = keyOf(transition.to, resultId)
      // The start state has no observed result identity yet, so a loop returning
      // to it before any result change closes the cycle on the first transition.
      const prior =
        seen.get(key) ?? (transition.to === first.from && !resultChangedSinceStart ? 0 : undefined)
      if (prior === undefined) {
        seen.set(key, states.length - 1)
        continue
      }
      const cycleStates = states.slice(prior)
      const cycleTransitions = path.slice(prior)
      const statePath = cycleStates.join(' -> ')
      const transitionIds = cycleTransitions.map((entry) => entry.id)
      const workflowLabel = cleanText(workflowId, 120)
      const canonical = [...new Set(cycleStates)].sort(compareText).join('|') || statePath
      flags.push({
        kind: 'cyclic_workflow',
        severity: 'medium',
        subject: workflowLabel,
        summary: `Workflow ${workflowLabel} cycled through ${statePath} without a result change (result ${cleanText(resultId, 120)}).`,
        evidence: [
          ...transitionIds.map((id) => `transition:${cleanText(id, 100)}`),
          `cycle-states:${statePath}`,
          `result:${cleanText(resultId, 120)}`,
        ],
        suggestedOwner: 'lead',
        suggestedAction: `Break the ${workflowLabel} cycle by changing its input or result before taking the same transition again.`,
        discriminator: canonical,
        observedAt: Math.max(...cycleTransitions.map((entry) => entry.at)),
      })
      break
    }
  }
  return flags
}

function detectEfforts(
  efforts: readonly RedFlagEffortObservation[] | undefined,
  thresholds: SessionReviewRedFlagThresholds,
): DraftFlag[] {
  if (efforts === undefined || efforts.length === 0) return []
  const flags: DraftFlag[] = []
  for (const effort of efforts) {
    const { baseline, current } = effort
    if (
      !Number.isFinite(baseline.at) ||
      !Number.isFinite(current.at) ||
      !Number.isFinite(baseline.activeMs) ||
      !Number.isFinite(current.activeMs)
    ) {
      continue
    }
    const elapsed = current.at - baseline.at
    if (elapsed <= 0 || elapsed < thresholds.effortWindowMs) continue
    const activeDelta = current.activeMs - baseline.activeMs
    const baseTokens = (baseline.inputTokens ?? 0) + (baseline.outputTokens ?? 0)
    const currentTokens = (current.inputTokens ?? 0) + (current.outputTokens ?? 0)
    const tokenDelta = currentTokens - baseTokens
    if (!(activeDelta > 0 || tokenDelta > 0)) continue
    const progressTimes: number[] = []
    for (const progress of effort.progress ?? []) {
      if (Number.isFinite(progress.at) && progress.at > baseline.at && progress.at <= current.at) {
        progressTimes.push(progress.at)
      }
    }
    if (
      effort.lastVerifiedProgressAt !== undefined &&
      Number.isFinite(effort.lastVerifiedProgressAt) &&
      effort.lastVerifiedProgressAt > baseline.at &&
      effort.lastVerifiedProgressAt <= current.at
    ) {
      progressTimes.push(effort.lastVerifiedProgressAt)
    }
    if (progressTimes.length > 0) continue
    const known: number[] = []
    if (
      effort.lastVerifiedProgressAt !== undefined &&
      Number.isFinite(effort.lastVerifiedProgressAt) &&
      effort.lastVerifiedProgressAt <= current.at
    ) {
      known.push(effort.lastVerifiedProgressAt)
    }
    for (const progress of effort.progress ?? []) {
      if (Number.isFinite(progress.at) && progress.at <= current.at) known.push(progress.at)
    }
    const lastProgress = known.length > 0 ? Math.max(...known) : undefined
    const subjectLabel = cleanText(effort.subject ?? effort.sessionId ?? 'session', 120)
    flags.push({
      kind: 'effort_without_progress',
      severity: 'medium',
      subject: subjectLabel,
      summary: `Effort increased by ${String(Math.max(0, activeDelta))}ms active time and ${String(Math.max(0, tokenDelta))} token(s) over ${String(elapsed)}ms without verified progress (last verified progress: ${lastProgress === undefined ? 'none' : String(lastProgress)}).`,
      evidence: [
        `effort-subject:${subjectLabel}`,
        `elapsed-ms:${String(elapsed)}`,
        `active-time-delta-ms:${String(Math.max(0, activeDelta))}`,
        `token-delta:${String(Math.max(0, tokenDelta))}`,
        `baseline-at:${String(baseline.at)}`,
        `current-at:${String(current.at)}`,
        `last-verified-progress:${lastProgress === undefined ? 'none' : String(lastProgress)}`,
      ],
      suggestedOwner: 'lead',
      suggestedAction:
        'Stop or redirect the work until a verified change or completed obligation is recorded.',
      discriminator: '',
      observedAt: current.at,
      ...(effort.sessionId === undefined ? {} : { sessionId: cleanText(effort.sessionId, 120) }),
    })
  }
  return flags
}

function detectObligations(
  obligations: readonly SessionReviewObligation[] | undefined,
  ownerDecisions: readonly RedFlagOwnerDecisionObservation[] | undefined,
  now: number,
  thresholds: SessionReviewRedFlagThresholds,
): DraftFlag[] {
  const flags: DraftFlag[] = []
  const decisionIds = new Set<string>()
  for (const decision of [...(ownerDecisions ?? [])].sort((left, right) =>
    compareText(left.id, right.id),
  )) {
    if (decision.status !== 'open' || decision.blocksCompletion === false) continue
    if (decision.id.trim() === '' || !Number.isFinite(decision.requestedAt)) continue
    const age = now - decision.requestedAt
    if (age < thresholds.staleAfterMs) continue
    const id = cleanText(decision.id, 120)
    decisionIds.add(id)
    const question = cleanText(decision.question, 200)
    const nextAction = decision.nextAction?.trim() || `Ask the owner to decide: ${question}`
    flags.push({
      kind: 'unresolved_owner_decision',
      severity: 'medium',
      subject: id,
      summary: `Owner decision ${id} blocking completion has been unresolved for ${String(age)}ms: ${question}`,
      evidence: [
        `owner-decision:${id}`,
        `requested-at:${String(decision.requestedAt)}`,
        `age-ms:${String(age)}`,
        ...(decision.sessionId === undefined
          ? []
          : [`session:${cleanText(decision.sessionId, 100)}`]),
        ...(decision.releaseCondition === undefined
          ? []
          : [`release-condition:${cleanText(decision.releaseCondition, 160)}`]),
      ],
      suggestedOwner: decision.owner === undefined ? 'owner' : cleanText(decision.owner, 60),
      suggestedAction: cleanText(nextAction, 240),
      discriminator: '',
      observedAt: now,
      ...(decision.sessionId === undefined
        ? {}
        : { sessionId: cleanText(decision.sessionId, 120) }),
    })
  }
  for (const obligation of [...(obligations ?? [])].sort((left, right) =>
    compareText(left.id, right.id),
  )) {
    if (obligation.status !== 'open' || !Number.isFinite(obligation.observedAt)) continue
    if (obligation.id.trim() === '') continue
    const age = now - obligation.observedAt
    if (age < thresholds.staleAfterMs) continue
    const id = cleanText(obligation.id, 120)
    const description = cleanText(obligation.description, 200)
    if (obligation.requiresOwnerDecision === true) {
      if (decisionIds.has(id)) continue
      const nextAction =
        obligation.nextAction?.trim() ||
        `Ask the owner to decide the open question for obligation ${id}.`
      flags.push({
        kind: 'unresolved_owner_decision',
        severity: 'medium',
        subject: id,
        summary: `Owner decision for obligation ${id} blocking completion has been unresolved for ${String(age)}ms: ${description}`,
        evidence: [
          `obligation:${id}`,
          `observed-at:${String(obligation.observedAt)}`,
          `age-ms:${String(age)}`,
          ...(obligation.sessionId === undefined
            ? []
            : [`session:${cleanText(obligation.sessionId, 100)}`]),
        ],
        suggestedOwner: 'owner',
        suggestedAction: cleanText(nextAction, 240),
        discriminator: '',
        observedAt: now,
        ...(obligation.sessionId === undefined
          ? {}
          : { sessionId: cleanText(obligation.sessionId, 120) }),
      })
      continue
    }
    const owner = obligation.owner === undefined ? 'lead' : cleanText(obligation.owner, 60)
    const nextAction =
      obligation.nextAction?.trim() || 'Review and either complete or reassign the obligation.'
    flags.push({
      kind: 'stale_obligation',
      severity: 'medium',
      subject: id,
      summary: `Obligation ${id} has been open for ${String(age)}ms without completion: ${description} (owner ${owner}, next action: ${cleanText(nextAction, 160)}).`,
      evidence: [
        `obligation:${id}`,
        `observed-at:${String(obligation.observedAt)}`,
        `age-ms:${String(age)}`,
        `obligation-owner:${owner}`,
        `next-action:${cleanText(nextAction, 160)}`,
        ...(obligation.sessionId === undefined
          ? []
          : [`session:${cleanText(obligation.sessionId, 100)}`]),
        ...(obligation.evidence ?? [])
          .slice(0, 4)
          .map((entry) => `evidence:${cleanText(entry, 160)}`),
      ],
      suggestedOwner: owner,
      suggestedAction: cleanText(nextAction, 240),
      discriminator: '',
      observedAt: now,
      ...(obligation.sessionId === undefined
        ? {}
        : { sessionId: cleanText(obligation.sessionId, 120) }),
    })
  }
  return flags
}

function withRecurrence(
  drafts: readonly DraftFlag[],
  claimedFixes: readonly RedFlagClaimedFix[] | undefined,
  rootSessionId: string,
): DraftFlag[] {
  if (claimedFixes === undefined || claimedFixes.length === 0) return [...drafts]
  const result = [...drafts]
  for (const draft of drafts) {
    const draftFingerprint = fingerprintFor(
      draft.kind,
      draft.subject,
      draft.discriminator,
      rootSessionId,
    )
    let match: RedFlagClaimedFix | undefined
    for (const fix of claimedFixes) {
      if (fix.id.trim() === '' || !Number.isFinite(fix.claimedAt)) continue
      if (fix.claimedAt >= draft.observedAt) continue
      const matches =
        fix.flagFingerprint !== undefined
          ? fix.flagFingerprint === draftFingerprint
          : fix.kind === draft.kind && cleanText(fix.subject, 200) === draft.subject
      if (!matches) continue
      if (match === undefined || fix.claimedAt > match.claimedAt) match = fix
    }
    if (match === undefined) continue
    const fixId = cleanText(match.id, 80)
    const fixEvidence = cleanText(match.evidence, 160)
    result.push({
      kind: 'recurrence_after_fix',
      severity: 'medium',
      subject: draft.subject,
      summary: `Problem ${draft.kind} on ${draft.subject} recurred after claimed fix ${fixId} (${fixEvidence}).`,
      evidence: [
        `claimed-fix:${fixId}`,
        `claimed-at:${String(match.claimedAt)}`,
        `claimed-fix-evidence:${fixEvidence}`,
        `recurred-kind:${draft.kind}`,
        `recurred-at:${String(draft.observedAt)}`,
        ...draft.evidence.slice(0, 6),
      ],
      suggestedOwner: draft.suggestedOwner,
      suggestedAction:
        'Reopen the problem and verify the claimed fix with fresh evidence before treating it as resolved.',
      discriminator: `${draft.kind}\u0000${match.id}`,
      observedAt: draft.observedAt,
      ...(draft.sessionId === undefined ? {} : { sessionId: draft.sessionId }),
    })
  }
  return result
}

function finalize(
  drafts: readonly DraftFlag[],
  now: number,
  previous: readonly SessionReviewRedFlag[],
  rootSessionId: string,
): SessionReviewRedFlagCollection {
  const sortedDrafts = [...drafts].sort(
    (left, right) =>
      compareText(left.kind, right.kind) ||
      compareText(left.subject, right.subject) ||
      compareText(left.discriminator, right.discriminator) ||
      left.observedAt - right.observedAt,
  )
  const previousById = new Map<string, SessionReviewRedFlag>()
  const previousByFingerprint = new Map<string, SessionReviewRedFlag>()
  for (const flag of previous) {
    previousById.set(flag.id, flag)
    previousByFingerprint.set(flag.fingerprint, flag)
  }
  const activeByFingerprint = new Map<string, SessionReviewRedFlag>()
  for (const draft of sortedDrafts) {
    const fingerprint = fingerprintFor(
      draft.kind,
      draft.subject,
      draft.discriminator,
      rootSessionId,
    )
    if (activeByFingerprint.has(fingerprint)) continue
    const id = redFlagIdFor(fingerprint)
    const prior = previousById.get(id) ?? previousByFingerprint.get(fingerprint)
    const firstSeenAt = prior === undefined ? now : prior.firstSeenAt
    const lastSeenAt = prior === undefined ? now : Math.max(now, prior.lastSeenAt)
    activeByFingerprint.set(fingerprint, {
      id,
      kind: draft.kind,
      severity: draft.severity,
      subject: draft.subject,
      summary: draft.summary,
      evidence: [...draft.evidence],
      firstSeenAt,
      lastSeenAt,
      suggestedOwner: draft.suggestedOwner,
      suggestedAction: draft.suggestedAction,
      fingerprint,
      active: true,
      rootSessionId,
      ...(draft.sessionId === undefined ? {} : { sessionId: draft.sessionId }),
    })
  }
  const closed: SessionReviewRedFlag[] = []
  const redFlags: Record<string, SessionReviewRedFlag> = {}
  for (const flag of previous) {
    if (flag.active !== false && !activeByFingerprint.has(flag.fingerprint)) {
      const resolved: SessionReviewRedFlag = { ...flag, active: false }
      closed.push(resolved)
      redFlags[resolved.id] = resolved
    } else if (flag.active === false && !activeByFingerprint.has(flag.fingerprint)) {
      redFlags[flag.id] = flag
    }
  }
  closed.sort((left, right) => compareText(left.id, right.id))
  for (const flag of activeByFingerprint.values()) redFlags[flag.id] = flag
  return {
    active: [...activeByFingerprint.values()],
    closed,
    redFlags,
  }
}

/**
 * Collect deterministic Session Execution Review red flags. The function is
 * synchronous, model-free and side-effect-free; callers pass already observed
 * Workflows records/events/tool-job facts plus the previous flag set so
 * firstSeenAt and stable ids survive runs.
 */
export function collectSessionReviewRedFlags(
  input: SessionReviewRedFlagInput,
): SessionReviewRedFlagCollection {
  if (typeof input?.now !== 'number' || !Number.isFinite(input.now)) {
    throw new TypeError('collectSessionReviewRedFlags requires a finite now timestamp')
  }
  const thresholds = resolveThresholds(input)
  const rootSessionId = typeof input.rootSessionId === 'string' ? input.rootSessionId : ''
  const previous = previousFlagsOf(input).filter(
    (flag) => (flag.rootSessionId ?? '') === rootSessionId,
  )
  const drafts = withRecurrence(
    [
      ...detectReviewRounds(input.reviewRounds),
      ...detectCommandAttempts(input.commandAttempts, thresholds),
      ...detectAgents(input.agents, input.now, thresholds),
      ...detectCapacity(input.capacity, input.now),
      ...detectWaits(input.waits, input.now, thresholds),
      ...detectGates(input.gates, input.now),
      ...detectWorkflowCycles(input.transitions),
      ...detectEfforts(input.efforts, thresholds),
      ...detectObligations(input.obligations, input.ownerDecisions, input.now, thresholds),
    ],
    input.claimedFixes,
    rootSessionId,
  )
  return finalize(drafts, input.now, previous, rootSessionId)
}
