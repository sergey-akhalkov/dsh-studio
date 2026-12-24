import type { BacklogConfig } from './config.js'
import { publicationWindowKey } from './publication-window.js'
import { fingerprintOf, type SanitizerRule, sanitizePublicContent } from './publisher.js'
import { readTaskBinding } from './state.js'
import {
  type FindingIdentity,
  type FindingType,
  type MeasurementMode,
  TOKENOMICS_JOB,
  TOKENOMICS_LABEL,
  type TokenomicsCandidate,
  type TokenomicsFollowUp,
  type TokenomicsFollowUpObservation,
  type TokenomicsFollowUpRecord,
  type TokenomicsFollowUpTarget,
  type TokenomicsFrozenIntent,
  type TokenomicsWindowLabel,
  type TokenomicsWindowRecord,
} from './tokenomics-contract.js'
import { followUp, type RankingResult } from './tokenomics-ranking.js'
import { loadTokenomicsConfig } from './tokenomics-tariffs.js'
import {
  publicationBodyDigest,
  publicationDigests,
  publicationMetadataDigest,
  readTokenomicsWindowRecords,
  recordTokenomicsRejection,
  tokenomicsDraftLabelsConflict,
  tokenomicsLabelConflict,
} from './tokenomics-window.js'

export const TOKENOMICS_OPTIMIZE_TITLE_PREFIX = '[Tokenomics][Optimize] '
export const TOKENOMICS_MEASURE_TITLE_PREFIX = '[Tokenomics][Measure] '

export const TOKENOMICS_PUBLIC_SECTIONS = [
  '1. Expected daily impact',
  '2. Selection rationale and anonymized comparison',
  '3. Measurement evidence',
  '4. Root cause and reproduction',
  '5. Proposed optimization direction',
  '6. Checkable acceptance criteria and independent verification',
  '7. Quality, speed, verification, autonomy, and privacy guardrails',
  '8. Related issues, pull requests, and active OpenSpec changes',
] as const

function normalizeIdentityPart(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase()
}

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/gu, ' ')
}

export function canonicalFindingIdentity(input: {
  readonly type: FindingType
  readonly component: string
  readonly mechanism?: string
  readonly missingMeasurement?: string
}): FindingIdentity {
  const part = input.type === 'optimization' ? input.mechanism : input.missingMeasurement
  if (part === undefined || part.trim() === '') {
    throw new Error(
      `tokenomics publication: a ${input.type} finding needs its ${input.type === 'optimization' ? 'mechanism' : 'missing measurement'}`,
    )
  }
  return {
    type: input.type,
    component: normalizeIdentityPart(input.component),
    mechanism: normalizeIdentityPart(part),
    ...(input.type === 'measurement-gap'
      ? { missingMeasurement: normalizeIdentityPart(part) }
      : {}),
  }
}

export function canonicalTitleFor(input: {
  readonly type: FindingType
  readonly component: string
  readonly mechanism?: string
  readonly missingMeasurement?: string
}): string {
  const part = input.type === 'optimization' ? input.mechanism : input.missingMeasurement
  if (part === undefined || part.trim() === '') {
    throw new Error('tokenomics publication: missing canonical finding part')
  }
  const prefix =
    input.type === 'optimization'
      ? TOKENOMICS_OPTIMIZE_TITLE_PREFIX
      : TOKENOMICS_MEASURE_TITLE_PREFIX
  return `${prefix}${collapseWhitespace(input.component)} - ${collapseWhitespace(part)}`
}

export function tokenomicsFingerprint(title: string): string {
  return fingerprintOf(TOKENOMICS_JOB, title)
}

function findingPart(
  candidate: Pick<TokenomicsCandidate, 'type' | 'mechanism' | 'missingMeasurement'>,
): string {
  return candidate.type === 'measurement-gap'
    ? (candidate.missingMeasurement ?? candidate.mechanism)
    : candidate.mechanism
}

function titleOfCandidate(candidate: TokenomicsCandidate): string {
  return canonicalTitleFor({
    type: candidate.type,
    component: candidate.component,
    ...(candidate.type === 'optimization'
      ? { mechanism: candidate.mechanism }
      : { missingMeasurement: findingPart(candidate) }),
  })
}

export interface TokenomicsExistingIssue {
  readonly number: number
  readonly title: string
  readonly body?: string
  readonly author?: string
  readonly appAuthor?: boolean
  readonly state?: 'OPEN' | 'CLOSED'
  readonly labels?: readonly string[]
  readonly type?: FindingType
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly association?: 'certain' | 'uncertain'
  readonly covered?: boolean
  readonly implemented?: boolean
  readonly merged?: boolean
  readonly followUp?: TokenomicsFollowUp
  readonly coverage?: 'full' | 'partial'
  readonly remainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly verified: boolean
  }
}

export interface TokenomicsExistingChange {
  readonly name: string
  readonly type?: FindingType
  readonly component?: string
  readonly mechanism?: string
  readonly interval?: string
  readonly coverage: 'full' | 'partial'
  readonly association?: 'certain' | 'uncertain'
  readonly acceptance?: readonly string[]
  readonly implemented?: boolean
  readonly archived?: boolean
  readonly remainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly verified: boolean
  }
}

export interface TokenomicsExistingPullRequest {
  readonly number: number
  readonly title: string
  readonly body?: string
  readonly type?: FindingType
  readonly component?: string
  readonly mechanism?: string
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly association?: 'certain' | 'uncertain'
  readonly merged?: boolean
  readonly implemented?: boolean
}

export interface TokenomicsExistingPrivateRecord {
  readonly id: string
  readonly type?: FindingType
  readonly component: string
  readonly mechanism: string
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly coverage?: 'full' | 'partial'
  readonly issue?: number
  readonly association?: 'certain' | 'uncertain'
  readonly implemented?: boolean
  readonly followUp?: TokenomicsFollowUp
  readonly remainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly verified: boolean
  }
}

export interface TokenomicsPerformanceFinding {
  readonly id?: string
  readonly job?: string
  readonly title?: string
  readonly type?: FindingType
  readonly component: string
  readonly mechanism: string
  readonly interval?: string
  readonly acceptance?: readonly string[]
  readonly coverage?: 'full' | 'partial'
  readonly association?: 'certain' | 'uncertain'
  readonly issue?: number
  readonly remainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
    readonly verified: boolean
  }
}

export interface TokenomicsExistingWork {
  readonly issues?: readonly TokenomicsExistingIssue[]
  readonly activeChanges?: readonly TokenomicsExistingChange[]
  readonly pullRequests?: readonly TokenomicsExistingPullRequest[]
  readonly privateRecords?: readonly TokenomicsExistingPrivateRecord[]
  readonly performanceFindings?: readonly TokenomicsPerformanceFinding[]
  readonly followUps?: readonly TokenomicsFollowUpRecord[]
  readonly appLogin?: string
}

export type ReconciliationState =
  | 'eligible'
  | 'full'
  | 'partial'
  | 'foreign'
  | 'implemented'
  | 'improved'
  | 'uncertain'

export type ReconciliationAction = 'create' | 'comment' | 'reopen' | 'none'

export interface TokenomicsReconciliationResult {
  readonly candidateId: string
  readonly identity: FindingIdentity
  readonly status: ReconciliationState
  readonly action: ReconciliationAction
  readonly coverage: 'full' | 'partial' | 'none'
  readonly canonicalIssue?: number
  readonly canonicalTitle?: string
  readonly canonicalFingerprint?: string
  readonly relatedMeasurementIssue?: number
  readonly reason: string
  readonly references: readonly string[]
  readonly uncoveredRemainder?: {
    readonly mechanism: string
    readonly acceptance: readonly string[]
  }
}

const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'to',
  'in',
  'for',
  'measure',
  'reduce',
  'eliminate',
  'fix',
  'optimize',
  'avoid',
  'repeated',
  'redundant',
])

function words(value: string): readonly string[] {
  return normalizeIdentityPart(value)
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
}

function mechanismsEquivalent(left: string, right: string): boolean {
  if (normalizeIdentityPart(left) === normalizeIdentityPart(right)) return true
  const leftWords = new Set(words(left))
  const rightWords = new Set(words(right))
  if (leftWords.size === 0 || rightWords.size === 0) return false
  const [small, large] =
    leftWords.size <= rightWords.size ? [leftWords, rightWords] : [rightWords, leftWords]
  return [...small].every((word) => large.has(word))
}

function parseCanonicalTitle(
  title: string,
):
  | { readonly type: FindingType; readonly component: string; readonly mechanism: string }
  | undefined {
  const match = /^\[Tokenomics\]\[(Optimize|Measure)\] (.+) - (.+)$/u.exec(title.trim())
  if (match === null) return undefined
  const [, kind, component, mechanism] = match
  if (kind === undefined || component === undefined || mechanism === undefined) return undefined
  return {
    type: kind === 'Optimize' ? 'optimization' : 'measurement-gap',
    component: normalizeIdentityPart(component),
    mechanism: normalizeIdentityPart(mechanism),
  }
}

function carriesOwnTokenomicsMarker(body: unknown, fingerprint: string): boolean {
  if (typeof body !== 'string') return false
  const marker = /<!--\s*dsh-studio:backlog job=([^ ]+) fingerprint=([0-9a-f]+) -->/gu
  return [...body.matchAll(marker)].some(
    (match) => match[1] === TOKENOMICS_JOB && match[2] === fingerprint,
  )
}

function criteriaMatch(
  entry: { readonly interval?: string; readonly acceptance?: readonly string[] },
  candidate: TokenomicsCandidate,
): boolean {
  if (entry.interval !== undefined) {
    const candidateInterval = (candidate as TokenomicsCandidate & { readonly interval?: string })
      .interval
    if (
      candidateInterval === undefined ||
      normalizeIdentityPart(entry.interval) !== normalizeIdentityPart(candidateInterval)
    ) {
      return false
    }
  }
  if (entry.acceptance !== undefined && entry.acceptance.length > 0) {
    const acceptance = candidate.acceptance ?? candidate.gap?.acceptance
    if (acceptance === undefined) return false
    const left = entry.acceptance.map(normalizeIdentityPart).sort()
    const right = [...acceptance].map(normalizeIdentityPart).sort()
    if (left.length !== right.length || left.some((value, index) => value !== right[index]))
      return false
  }
  return true
}

function mentions(text: string, part: string): boolean {
  const normalizedText = normalizeIdentityPart(text)
  const normalizedPart = normalizeIdentityPart(part)
  return normalizedPart !== '' && normalizedText.includes(normalizedPart)
}

function isForeign(
  subject: { readonly author?: string; readonly appAuthor?: boolean },
  existing: TokenomicsExistingWork,
): boolean {
  return !(
    subject.appAuthor === true ||
    (existing.appLogin !== undefined && subject.author === existing.appLogin)
  )
}

/**
 * Reconcile a candidate with canonical issues, pull requests, active changes,
 * private records, and performance findings. Measurement and optimization
 * identities stay distinct and linked; full coverage suppresses a duplicate,
 * a proven uncovered remainder stays eligible, and implemented work awaits
 * private verification rather than being republished.
 */
export function reconcileExistingWork(
  candidate: TokenomicsCandidate,
  existing: TokenomicsExistingWork,
): TokenomicsReconciliationResult {
  const part = findingPart(candidate)
  const identity = canonicalFindingIdentity({
    type: candidate.type,
    component: candidate.component,
    ...(candidate.type === 'optimization'
      ? { mechanism: candidate.mechanism }
      : { missingMeasurement: part }),
  })
  const component = normalizeIdentityPart(candidate.component)
  const normalizedPart = normalizeIdentityPart(part)
  const candidateFingerprint = tokenomicsFingerprint(titleOfCandidate(candidate))
  const issues = existing.issues ?? []
  const issueFor = (number: number | undefined): TokenomicsExistingIssue | undefined =>
    number === undefined ? undefined : issues.find((issue) => issue.number === number)
  const relatedMeasurement =
    candidate.type === 'optimization'
      ? issues.find((issue) => {
          const parsed = parseCanonicalTitle(issue.title)
          return (
            parsed?.type === 'measurement-gap' &&
            parsed.component === component &&
            mechanismsEquivalent(parsed.mechanism, normalizedPart)
          )
        })
      : undefined
  const relatedFields =
    relatedMeasurement === undefined
      ? {}
      : {
          relatedMeasurementIssue: relatedMeasurement.number,
          references: [`measurement:#${String(relatedMeasurement.number)}`],
        }
  const stopsRecurrence = (verdict: TokenomicsFollowUp | undefined): boolean =>
    verdict?.status === 'improved' && verdict.stopRecurrence === true
  const improvedResult = (input: {
    readonly refs: readonly string[]
    readonly issue?: number
    readonly title?: string
  }): TokenomicsReconciliationResult => ({
    candidateId: candidate.id,
    identity,
    status: 'improved',
    action: 'none',
    coverage: 'full',
    ...(input.issue === undefined ? {} : { canonicalIssue: input.issue }),
    canonicalTitle: input.title ?? titleOfCandidate(candidate),
    canonicalFingerprint:
      input.title === undefined ? candidateFingerprint : tokenomicsFingerprint(input.title),
    reason: 'a supported follow-up improvement stops routine recurrence comments',
    references: input.refs,
    ...relatedFields,
  })
  const pendingResult = (input: {
    readonly refs: readonly string[]
    readonly issue?: number
    readonly title?: string
  }): TokenomicsReconciliationResult => ({
    candidateId: candidate.id,
    identity,
    status: 'implemented',
    action: 'none',
    coverage: 'full',
    ...(input.issue === undefined ? {} : { canonicalIssue: input.issue }),
    canonicalTitle: input.title ?? titleOfCandidate(candidate),
    canonicalFingerprint:
      input.title === undefined ? candidateFingerprint : tokenomicsFingerprint(input.title),
    reason:
      'follow-up verification is pending on insufficient comparable observations; the existing issue stays unchanged',
    references: input.refs,
    ...relatedFields,
  })
  let recurrenceVerdict = false
  const issueMatches = (issue: TokenomicsExistingIssue): boolean => {
    const parsed = parseCanonicalTitle(issue.title)
    if (parsed !== undefined) {
      if (parsed.type !== candidate.type || parsed.component !== component) return false
      if (!mechanismsEquivalent(parsed.mechanism, normalizedPart)) return false
      if (issue.type !== undefined && issue.type !== candidate.type) return false
      return criteriaMatch(issue, candidate)
    }
    const text = `${issue.title}\n${issue.body ?? ''}`
    if (!mentions(text, candidate.component) || !mentions(text, part)) return false
    if (issue.type !== undefined && issue.type !== candidate.type) return false
    const lower = text.toLowerCase()
    if (
      candidate.type === 'optimization' &&
      /\[tokenomics\]\[measure\]|\[performance\]\[measure\]|measurement-gap/u.test(lower)
    )
      return false
    if (
      candidate.type === 'measurement-gap' &&
      /\[tokenomics\]\[optimize\]|\[performance\]\[optimize\]/u.test(lower)
    )
      return false
    return criteriaMatch(issue, candidate)
  }
  const matchIssue = (
    issue: TokenomicsExistingIssue,
    refs: readonly string[],
  ): TokenomicsReconciliationResult | undefined => {
    if (issue.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with #${String(issue.number)} is uncertain; keep it private`,
        references: refs,
        ...relatedFields,
      }
    }
    const appOwned = !isForeign(issue, existing)
    const parsed = parseCanonicalTitle(issue.title)
    const canonicalTitle =
      parsed === undefined
        ? canonicalTitleFor({
            type: candidate.type,
            component: candidate.component,
            ...(candidate.type === 'optimization'
              ? { mechanism: candidate.mechanism }
              : { missingMeasurement: part }),
          })
        : issue.title
    if (!appOwned) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'foreign',
        action: 'none',
        coverage: 'full',
        canonicalIssue: issue.number,
        canonicalTitle,
        canonicalFingerprint: tokenomicsFingerprint(canonicalTitle),
        reason: `equivalent work #${String(issue.number)} belongs to another author; preserve it and suppress automatic duplication`,
        references: refs,
        ...relatedFields,
      }
    }
    if (stopsRecurrence(issue.followUp)) {
      return improvedResult({ refs, issue: issue.number, title: canonicalTitle })
    }
    if (!recurrenceVerdict && (issue.implemented === true || issue.merged === true)) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'implemented',
        action: 'none',
        coverage: 'full',
        canonicalIssue: issue.number,
        canonicalTitle,
        canonicalFingerprint: tokenomicsFingerprint(canonicalTitle),
        reason:
          'the finding is implemented; follow-up verification remains pending until comparable observations exist',
        references: refs,
        ...relatedFields,
      }
    }
    if (
      parsed === undefined ||
      tokenomicsFingerprint(issue.title) !== candidateFingerprint ||
      !carriesOwnTokenomicsMarker(issue.body, candidateFingerprint)
    ) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'full',
        action: 'none',
        coverage: 'full',
        reason: `issue #${String(issue.number)} is not confirmed as this finding's canonical app-authored publication (canonical title and publisher marker); keep the association private`,
        references: refs,
        ...relatedFields,
      }
    }
    if (issue.coverage === 'partial') {
      const remainder = issue.remainder
      if (
        remainder !== undefined &&
        remainder.verified &&
        remainder.mechanism.trim() !== '' &&
        remainder.acceptance.length > 0
      ) {
        return {
          candidateId: candidate.id,
          identity: canonicalFindingIdentity({
            type: candidate.type,
            component: candidate.component,
            ...(candidate.type === 'optimization'
              ? { mechanism: remainder.mechanism }
              : { missingMeasurement: remainder.mechanism }),
          }),
          status: 'partial',
          action: 'create',
          coverage: 'partial',
          canonicalIssue: issue.number,
          canonicalTitle,
          canonicalFingerprint: tokenomicsFingerprint(canonicalTitle),
          reason: `#${String(issue.number)} covers part of the finding; publish only the independently supported remainder`,
          references: refs,
          ...relatedFields,
          uncoveredRemainder: { mechanism: remainder.mechanism, acceptance: remainder.acceptance },
        }
      }
      return {
        candidateId: candidate.id,
        identity,
        status: 'partial',
        action: 'none',
        coverage: 'partial',
        canonicalIssue: issue.number,
        canonicalTitle,
        canonicalFingerprint: tokenomicsFingerprint(canonicalTitle),
        reason: `#${String(issue.number)} covers part of the finding without a proven remainder; keep private`,
        references: refs,
        ...relatedFields,
      }
    }
    const closed = issue.state === 'CLOSED'
    return {
      candidateId: candidate.id,
      identity,
      status: 'full',
      action: closed ? 'reopen' : 'comment',
      coverage: 'full',
      canonicalIssue: issue.number,
      canonicalTitle,
      canonicalFingerprint: tokenomicsFingerprint(canonicalTitle),
      reason: closed
        ? `canonical issue #${String(issue.number)} is closed; reopen it with one occurrence comment`
        : `canonical issue #${String(issue.number)} is open; add one occurrence comment`,
      references: refs,
      ...relatedFields,
    }
  }
  // An existing canonical title with the same fingerprint but different criteria suppresses a duplicate.
  for (const issue of issues) {
    if (parseCanonicalTitle(issue.title) === undefined) continue
    if (tokenomicsFingerprint(issue.title) !== candidateFingerprint) continue
    if (criteriaMatch(issue, candidate)) continue
    return {
      candidateId: candidate.id,
      identity,
      status: isForeign(issue, existing) ? 'foreign' : 'full',
      action: 'none',
      coverage: 'full',
      canonicalIssue: issue.number,
      canonicalTitle: issue.title,
      canonicalFingerprint: candidateFingerprint,
      reason:
        'existing canonical issue has different interval or acceptance criteria; suppress this occurrence',
      references: [`issue:#${String(issue.number)}`],
      ...relatedFields,
    }
  }
  type VerdictInfo = {
    readonly verdict: TokenomicsFollowUp
    readonly issue?: number
    readonly title?: string
    readonly refs: readonly string[]
  }
  const latestVerdict: VerdictInfo | undefined = (() => {
    const followUps = existing.followUps ?? []
    for (let index = followUps.length - 1; index >= 0; index -= 1) {
      const entry = followUps[index]
      if (entry === undefined) continue
      if (entry.type !== undefined && entry.type !== candidate.type) continue
      if (normalizeIdentityPart(entry.component) !== component) continue
      if (!mechanismsEquivalent(entry.mechanism, normalizedPart)) continue
      const linked = issueFor(entry.issue)
      return {
        verdict: entry.followUp,
        ...(entry.issue === undefined ? {} : { issue: entry.issue }),
        ...(linked === undefined ? {} : { title: linked.title }),
        refs: entry.issue === undefined ? [] : [`issue:#${String(entry.issue)}`],
      }
    }
    const issueEntries = issues.filter(
      (issue) => issue.followUp !== undefined && issueMatches(issue),
    )
    for (let index = issueEntries.length - 1; index >= 0; index -= 1) {
      const issue = issueEntries[index]
      if (issue?.followUp === undefined) continue
      return {
        verdict: issue.followUp,
        issue: issue.number,
        title: issue.title,
        refs: [`issue:#${String(issue.number)}`],
      }
    }
    const recordEntries = (existing.privateRecords ?? []).filter(
      (record) =>
        record.association !== 'uncertain' &&
        record.followUp !== undefined &&
        (record.type === undefined || record.type === candidate.type) &&
        normalizeIdentityPart(record.component) === component &&
        normalizeIdentityPart(record.mechanism) === normalizedPart &&
        criteriaMatch(record, candidate),
    )
    for (let index = recordEntries.length - 1; index >= 0; index -= 1) {
      const record = recordEntries[index]
      if (record?.followUp === undefined) continue
      const linked = issueFor(record.issue)
      return {
        verdict: record.followUp,
        ...(record.issue === undefined ? {} : { issue: record.issue }),
        ...(linked === undefined ? {} : { title: linked.title }),
        refs: [
          `private:${record.id}`,
          ...(record.issue === undefined ? [] : [`issue:#${String(record.issue)}`]),
        ],
      }
    }
    return undefined
  })()
  if (latestVerdict !== undefined) {
    if (latestVerdict.verdict.status === 'improved' && latestVerdict.verdict.stopRecurrence) {
      return improvedResult({
        refs: latestVerdict.refs,
        ...(latestVerdict.issue === undefined ? {} : { issue: latestVerdict.issue }),
        ...(latestVerdict.title === undefined ? {} : { title: latestVerdict.title }),
      })
    }
    if (latestVerdict.verdict.status === 'pending' || latestVerdict.verdict.status === 'improved') {
      return pendingResult({
        refs: latestVerdict.refs,
        ...(latestVerdict.issue === undefined ? {} : { issue: latestVerdict.issue }),
        ...(latestVerdict.title === undefined ? {} : { title: latestVerdict.title }),
      })
    }
  }
  recurrenceVerdict =
    latestVerdict?.verdict.status === 'missed-target' ||
    latestVerdict?.verdict.status === 'regressed'
  // Implemented work in a pull request, active change, or private record wins over
  // commenting on or reopening an older canonical issue.
  const changeMatches = (entry: TokenomicsExistingChange): boolean =>
    (entry.type === undefined || entry.type === candidate.type) &&
    (entry.component === undefined || normalizeIdentityPart(entry.component) === component) &&
    (entry.mechanism === undefined || normalizeIdentityPart(entry.mechanism) === normalizedPart) &&
    criteriaMatch(entry, candidate)
  for (const change of existing.activeChanges ?? []) {
    if (
      !recurrenceVerdict &&
      change.association !== 'uncertain' &&
      change.coverage === 'full' &&
      (change.implemented === true || change.archived === true) &&
      changeMatches(change)
    ) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'implemented',
        action: 'none',
        coverage: 'full',
        reason: `active change ${change.name} implements the finding; follow-up verification stays pending`,
        references: [`change:${change.name}`],
        ...relatedFields,
      }
    }
  }
  for (const pull of existing.pullRequests ?? []) {
    if (
      recurrenceVerdict ||
      pull.association === 'uncertain' ||
      (pull.merged !== true && pull.implemented !== true)
    ) {
      continue
    }
    const text = `${pull.title}\n${pull.body ?? ''}`
    const parsed = parseCanonicalTitle(pull.title)
    const type = parsed?.type ?? pull.type
    const pullComponent =
      parsed?.component ??
      (pull.component === undefined ? undefined : normalizeIdentityPart(pull.component))
    const pullMechanism =
      parsed?.mechanism ??
      (pull.mechanism === undefined ? undefined : normalizeIdentityPart(pull.mechanism))
    const matches =
      (type === candidate.type &&
        pullComponent === component &&
        pullMechanism !== undefined &&
        mechanismsEquivalent(pullMechanism, normalizedPart) &&
        criteriaMatch(pull, candidate)) ||
      (pull.type === undefined &&
        mentions(text, candidate.component) &&
        mentions(text, part) &&
        (candidate.type === 'optimization' ? /optimi[sz]/iu : /measur/iu).test(text))
    if (matches) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'implemented',
        action: 'none',
        coverage: 'full',
        reason: `pull request #${String(pull.number)} implements the finding; verification is pending`,
        references: [`pr:#${String(pull.number)}`],
        ...relatedFields,
      }
    }
  }
  for (const record of existing.privateRecords ?? []) {
    if (
      !recurrenceVerdict &&
      record.association !== 'uncertain' &&
      record.implemented === true &&
      (record.type === undefined || record.type === candidate.type) &&
      normalizeIdentityPart(record.component) === component &&
      normalizeIdentityPart(record.mechanism) === normalizedPart &&
      criteriaMatch(record, candidate)
    ) {
      return {
        candidateId: candidate.id,
        identity,
        status: 'implemented',
        action: 'none',
        coverage: 'full',
        ...(record.issue === undefined ? {} : { canonicalIssue: record.issue }),
        reason: `private record ${record.id} marks the finding implemented; verify follow-up privately`,
        references: [`private:${record.id}`],
        ...relatedFields,
      }
    }
  }

  for (const issue of issues) {
    if (!issueMatches(issue)) continue
    const result = matchIssue(issue, [`issue:#${String(issue.number)}`])
    if (result !== undefined) return result
  }
  const matchChange = changeMatches
  for (const change of existing.activeChanges ?? []) {
    if (!matchChange(change)) continue
    if (recurrenceVerdict && (change.implemented === true || change.archived === true)) continue
    if (change.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with active change ${change.name} is uncertain; keep it private`,
        references: [`change:${change.name}`],
        ...relatedFields,
      }
    }
    if (change.coverage === 'full') {
      const implemented = change.implemented === true || change.archived === true
      return {
        candidateId: candidate.id,
        identity,
        status: implemented ? 'implemented' : 'full',
        action: 'none',
        coverage: 'full',
        reason: implemented
          ? `active change ${change.name} implements the finding; follow-up verification stays pending`
          : `fully covered by active change ${change.name}; suppress the duplicate`,
        references: [`change:${change.name}`],
        ...relatedFields,
      }
    }
    const remainder = change.remainder
    if (
      remainder !== undefined &&
      remainder.verified &&
      remainder.mechanism.trim() !== '' &&
      remainder.acceptance.length > 0
    ) {
      return {
        candidateId: candidate.id,
        identity: canonicalFindingIdentity({
          type: candidate.type,
          component: candidate.component,
          ...(candidate.type === 'optimization'
            ? { mechanism: remainder.mechanism }
            : { missingMeasurement: remainder.mechanism }),
        }),
        status: 'partial',
        action: 'create',
        coverage: 'partial',
        reason: `active change ${change.name} covers part; publish the proven uncovered remainder`,
        references: [`change:${change.name}`],
        ...relatedFields,
        uncoveredRemainder: { mechanism: remainder.mechanism, acceptance: remainder.acceptance },
      }
    }
    return {
      candidateId: candidate.id,
      identity,
      status: 'partial',
      action: 'none',
      coverage: 'partial',
      reason: `active change ${change.name} covers part without a proven remainder; keep private`,
      references: [`change:${change.name}`],
      ...relatedFields,
    }
  }
  for (const pull of existing.pullRequests ?? []) {
    const text = `${pull.title}\n${pull.body ?? ''}`
    const parsed = parseCanonicalTitle(pull.title)
    const type = parsed?.type ?? pull.type
    const pullComponent =
      parsed?.component ??
      (pull.component === undefined ? undefined : normalizeIdentityPart(pull.component))
    const pullMechanism =
      parsed?.mechanism ??
      (pull.mechanism === undefined ? undefined : normalizeIdentityPart(pull.mechanism))
    const matches =
      (type === candidate.type &&
        pullComponent === component &&
        pullMechanism !== undefined &&
        mechanismsEquivalent(pullMechanism, normalizedPart) &&
        criteriaMatch(pull, candidate)) ||
      (pull.type === undefined &&
        mentions(text, candidate.component) &&
        mentions(text, part) &&
        (candidate.type === 'optimization' ? /optimi[sz]/iu : /measur/iu).test(text))
    if (!matches) continue
    if (recurrenceVerdict && (pull.merged === true || pull.implemented === true)) continue
    if (pull.association === 'uncertain') {
      return {
        candidateId: candidate.id,
        identity,
        status: 'uncertain',
        action: 'none',
        coverage: 'none',
        reason: `association with pull request #${String(pull.number)} is uncertain; keep it private`,
        references: [`pr:#${String(pull.number)}`],
        ...relatedFields,
      }
    }
    return {
      candidateId: candidate.id,
      identity,
      status: pull.merged === true || pull.implemented === true ? 'implemented' : 'full',
      action: 'none',
      coverage: 'full',
      reason:
        pull.merged === true || pull.implemented === true
          ? `pull request #${String(pull.number)} implements the finding; verification is pending`
          : `covered by pull request #${String(pull.number)}; suppress the duplicate`,
      references: [`pr:#${String(pull.number)}`],
      ...relatedFields,
    }
  }
  for (const record of existing.privateRecords ?? []) {
    if (
      (record.type === undefined || record.type === candidate.type) &&
      normalizeIdentityPart(record.component) === component &&
      normalizeIdentityPart(record.mechanism) === normalizedPart &&
      criteriaMatch(record, candidate)
    ) {
      if (record.association === 'uncertain') {
        return {
          candidateId: candidate.id,
          identity,
          status: 'uncertain',
          action: 'none',
          coverage: 'none',
          reason: `association with private record ${record.id} is uncertain; keep it private`,
          references: [`private:${record.id}`],
          ...relatedFields,
        }
      }
      if (recurrenceVerdict && record.implemented === true) continue
      if (record.implemented === true) {
        return {
          candidateId: candidate.id,
          identity,
          status: 'implemented',
          action: 'none',
          coverage: 'full',
          ...(record.issue === undefined ? {} : { canonicalIssue: record.issue }),
          reason: `private record ${record.id} marks the finding implemented; verify follow-up privately`,
          references: [`private:${record.id}`],
          ...relatedFields,
        }
      }
      if ((record.coverage ?? 'full') === 'full') {
        return {
          candidateId: candidate.id,
          identity,
          status: 'full',
          action: 'none',
          coverage: 'full',
          ...(record.issue === undefined ? {} : { canonicalIssue: record.issue }),
          reason: `already associated with private record ${record.id}; suppress duplicate`,
          references: [`private:${record.id}`],
          ...relatedFields,
        }
      }
      const remainder = record.remainder
      if (
        remainder !== undefined &&
        remainder.verified &&
        remainder.mechanism.trim() !== '' &&
        remainder.acceptance.length > 0
      ) {
        return {
          candidateId: candidate.id,
          identity: canonicalFindingIdentity({
            type: candidate.type,
            component: candidate.component,
            ...(candidate.type === 'optimization'
              ? { mechanism: remainder.mechanism }
              : { missingMeasurement: remainder.mechanism }),
          }),
          status: 'partial',
          action: 'create',
          coverage: 'partial',
          reason: `private record ${record.id} covers part; publish the proven remainder`,
          references: [`private:${record.id}`],
          ...relatedFields,
          uncoveredRemainder: { mechanism: remainder.mechanism, acceptance: remainder.acceptance },
        }
      }
      return {
        candidateId: candidate.id,
        identity,
        status: 'partial',
        action: 'none',
        coverage: 'partial',
        reason: `private record ${record.id} covers part without a proven remainder; keep private`,
        references: [`private:${record.id}`],
        ...relatedFields,
      }
    }
  }
  for (const finding of existing.performanceFindings ?? []) {
    const parsed = finding.title === undefined ? undefined : parsePerformanceTitle(finding.title)
    const type = parsed?.type ?? finding.type
    const findingComponent = parsed?.component ?? normalizeIdentityPart(finding.component)
    const findingMechanism = parsed?.mechanism ?? normalizeIdentityPart(finding.mechanism)
    if (
      (type === undefined || type === candidate.type) &&
      findingComponent === component &&
      mechanismsEquivalent(findingMechanism, normalizedPart) &&
      criteriaMatch(finding, candidate)
    ) {
      if (finding.association === 'uncertain') {
        return {
          candidateId: candidate.id,
          identity,
          status: 'uncertain',
          action: 'none',
          coverage: 'none',
          reason: `association with performance finding ${finding.id ?? finding.title ?? 'unknown'} is uncertain`,
          references: [`performance:${finding.id ?? finding.issue ?? 'finding'}`],
          ...relatedFields,
        }
      }
      if (finding.coverage === 'partial') {
        const remainder = finding.remainder
        if (
          remainder?.verified &&
          remainder.mechanism.trim() !== '' &&
          remainder.acceptance.length > 0
        ) {
          return {
            candidateId: candidate.id,
            identity: canonicalFindingIdentity({
              type: candidate.type,
              component: candidate.component,
              ...(candidate.type === 'optimization'
                ? { mechanism: remainder.mechanism }
                : { missingMeasurement: remainder.mechanism }),
            }),
            status: 'partial',
            action: 'create',
            coverage: 'partial',
            ...(finding.issue === undefined ? {} : { canonicalIssue: finding.issue }),
            reason: `related performance finding covers part; publish the proven uncovered remainder`,
            references: [`performance:${finding.id ?? finding.issue ?? 'finding'}`],
            ...relatedFields,
            uncoveredRemainder: {
              mechanism: remainder.mechanism,
              acceptance: remainder.acceptance,
            },
          }
        }
        return {
          candidateId: candidate.id,
          identity,
          status: 'partial',
          action: 'none',
          coverage: 'partial',
          ...(finding.issue === undefined ? {} : { canonicalIssue: finding.issue }),
          reason: `related performance finding covers part without a proven remainder; keep private`,
          references: [`performance:${finding.id ?? finding.issue ?? 'finding'}`],
          ...relatedFields,
        }
      }
      return {
        candidateId: candidate.id,
        identity,
        status: 'full',
        action: 'none',
        coverage: finding.coverage ?? 'full',
        ...(finding.issue === undefined ? {} : { canonicalIssue: finding.issue }),
        reason:
          'related performance finding already covers the same mechanism despite a different job fingerprint',
        references: [`performance:${finding.id ?? finding.issue ?? 'finding'}`],
        ...relatedFields,
      }
    }
  }
  return {
    candidateId: candidate.id,
    identity,
    status: 'eligible',
    action: 'create',
    coverage: 'none',
    reason: 'no existing work covers this finding',
    references: [],
    ...relatedFields,
  }
}

function parsePerformanceTitle(
  title: string,
):
  | { readonly type: FindingType; readonly component: string; readonly mechanism: string }
  | undefined {
  const match = /^\[Performance\]\[(Optimize|Measure)\] (.+) - (.+)$/u.exec(title.trim())
  if (match === null) return undefined
  const [, kind, component, mechanism] = match
  if (kind === undefined || component === undefined || mechanism === undefined) return undefined
  return {
    type: kind === 'Optimize' ? 'optimization' : 'measurement-gap',
    component: normalizeIdentityPart(component),
    mechanism: normalizeIdentityPart(mechanism),
  }
}

export interface NextEligibleSelection {
  readonly candidate: TokenomicsCandidate
  readonly rank: number
  readonly reconciliation: TokenomicsReconciliationResult
  readonly title: string
  readonly fingerprint: string
}

/** Choose the highest-ranked candidate with an eligible public action, preserving its actual rank. */
export function selectNextEligible(
  ranking: RankingResult,
  candidates: readonly TokenomicsCandidate[],
  reconciliations: readonly TokenomicsReconciliationResult[],
): NextEligibleSelection | undefined {
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate] as const))
  const byReconciliation = new Map(
    reconciliations.map((entry) => [entry.candidateId, entry] as const),
  )
  if (ranking.withheldGlobalWinner === true || ranking.globalWinner === undefined) return undefined
  const winnerGroup = ranking.groups.find((group) =>
    group.order.some((entry) => entry.id === ranking.globalWinner?.id),
  )
  const order = winnerGroup?.order ?? ranking.order
  for (const entry of order) {
    if (entry.type !== 'optimization' || entry.level !== 'verified' || entry.gates.length > 0)
      continue
    if (entry.covered === true) continue
    const candidate = byId.get(entry.id) ?? (entry as unknown as TokenomicsCandidate)
    const reconciliation = byReconciliation.get(entry.id)
    if (reconciliation === undefined) continue
    if (
      reconciliation.action === 'none' ||
      (reconciliation.status !== 'eligible' &&
        reconciliation.status !== 'full' &&
        reconciliation.status !== 'partial')
    ) {
      continue
    }
    // An uncovered remainder needs its own measurements and qualification; the source
    // candidate's saving and rank can never be inherited by a different mechanism.
    if (reconciliation.uncoveredRemainder !== undefined) continue
    const mechanism = candidate.mechanism
    const title =
      reconciliation.uncoveredRemainder === undefined && reconciliation.canonicalTitle !== undefined
        ? reconciliation.canonicalTitle
        : canonicalTitleFor({
            type: 'optimization',
            component: candidate.component,
            mechanism,
          })
    const fingerprint =
      reconciliation.uncoveredRemainder === undefined &&
      reconciliation.canonicalFingerprint !== undefined
        ? reconciliation.canonicalFingerprint
        : tokenomicsFingerprint(title)
    return {
      candidate,
      rank: entry.rank,
      reconciliation,
      title,
      fingerprint,
    }
  }
  return undefined
}

export interface DisclosureInput {
  readonly title?: string
  readonly body?: string
  readonly labels?: readonly string[]
  readonly mode?: MeasurementMode
  readonly type?: FindingType
  readonly privateValues?: readonly string[]
  readonly substitutedRates?: readonly number[]
  readonly resourceQuantities?: readonly number[]
}

export type DisclosureResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly rule: string; readonly diagnostics: readonly string[] }

const PRIVATE_IDENTIFIER =
  /\b(?:session|sessionId|session_id|runId|run_id|traceId|attemptId)\b\s*[:=]\s*[A-Za-z0-9._:-]{4,}/iu
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu
const HIDDEN_MARKER = /<!--[\s\S]*?-->/u
const PRIVATE_CONFIG =
  /\.dsh\/(?:tokenomics|backlog)(?:\.json|\/)|tokenomics\.json|private report/iu
const TARIFF_KEY =
  /\b(?:inputPerMillion|cacheReadPerMillion|cacheWritePerMillion|outputPerMillion|subscriptionAmount|billingPeriodQuotaUnits|allocationBasis|billingPeriodFrom|billingPeriodTo|quotaUnit)\b/u
const CURRENCY =
  /(?:^|[^A-Za-z])(?:USD|EUR|GBP|RUB|CNY|JPY|CHF|CAD|AUD|₽|€|£|¥|\$)\s*\d|\b\d+(?:\.\d+)?\s*(?:USD|EUR|GBP|RUB|CNY|JPY|CHF|CAD|AUD)\b|[$€£₽¥]\s*\d/iu
const PER_MILLION =
  /\b\d+(?:\.\d+)?\s*(?:per\s+million|per\s+1[,\s]?000[,\s]?000|\/\s*(?:M|1e6))\b|\b(?:per\s+million|per\s+1[,\s]?000[,\s]?000)\b[^.\n]{0,20}\d/iu
const MONETARY_CLAIM =
  /\b(?:tariff|subscription amount|allocated cost|allocated expenditure|billing record|invoice|confirmed charge|provider charge|unit price|price per|rate per|cost per million)\b/iu
const COMMERCIAL_NUMBER =
  /\b(?:cost|saving|savings|expense|expenditure|charge|payment|price|rate|allocated)\b[^.\n]{0,40}(?:[$€£₽¥]|\b\d+(?:\.\d+)?\s*(?:currency|monetary|cash)\b)/iu
const MONETARY_CONTEXT =
  /\b(?:cost|costs|saving|savings|saved|saves|expense|expenditure|spend|spending|charge|charges|payment|payments|price|prices|discount|discounts|reduction|reductions)\b/iu
const RATE_CONTEXT =
  /\b(?:per\s+million|per\s+1[,\s]?000[,\s]?000|\/\s*(?:M|1e6)|per\s+token|per\s+1[,\s]?000\s+tokens?)\b/iu
const CURRENCY_NAME =
  /\b(?:dollars?|euros?|pounds?|sterling|rubles?|roubles?|yuan|renminbi|rupees?|yen|francs?|pesos?|reais|lira|dirhams?|riyals?|shekels?|zlotys?|koruna|forint|baht|ringgit|rupiah|hryvnias?|tenge|bitcoins?|cents?|bucks?|quid)\b/iu
const PER_UNIT_RATE =
  /\b(?:per|each|every)\s+(?:(?:million|thousand|billion|hundred|[KMB])\b|\d[\d,._]*\s*(?:million|thousand|billion|[KMB])?\b)[^.\n]{0,24}\btokens?\b|\b(?:per|each|every)\s+(?:[A-Za-z-]+\s+){0,2}tokens?\b|\/\s*(?:\d[\d,._]*\s*)?(?:[KMB]|million|thousand|1e[369])?\s*(?:[A-Za-z-]+\s+){0,2}tokens?\b/iu
const RELATIVE_IMPROVEMENT = /\b\d[\d,._]*\s*(?:%|percent\b)/giu
// Lowercase percentiles only, directly attached to a measured duration metric;
// this covers prose lists and the same metric label in a table field.
const MEASURED_PERCENTILE_PHRASE =
  /\b(?:[Aa]ctive[ \t-]*(?:[Tt]ime|[Mm]inutes?)|[Ee]xecution[ \t-]*[Tt]ime|[Dd]uration|[Ll]atency|[Pp]rocess[ \t-]*[Ee]ffort)(?:[ \t]+|-)(?:p(?:[1-9]\d?)(?:[ \t]*(?:,|\/|and)[ \t]*p(?:[1-9]\d?))*)\b/gu
const NATIVE_RESOURCE_UNITS =
  'tokens?|requests?|calls?|minutes?|hours?|days?|count|results?|bytes?|megabytes?|gigabytes?|lines?|characters?|steps?|images?|quota-units?'
const RESOURCE_DESCRIPTOR =
  '(?:uncached|cached|input|output|cache|read|write|total|native|measured|observed|repeated|verified|context|prompt|completion|reasoning|active|daily|estimated|reported|baseline|current|average|median)'
const NATIVE_RESOURCE_QUANTITY = new RegExp(
  `\\b\\d[\\d,._]*\\s*(?:(?:thousand|million|billion|[KMB])\\b\\s*)?(?:${RESOURCE_DESCRIPTOR}\\s+){0,3}(?:${NATIVE_RESOURCE_UNITS})\\b`,
  'giu',
)
const RESOURCE_QUANTITY = new RegExp(NATIVE_RESOURCE_QUANTITY.source, 'iu')

/** An absolute number not fully qualified as a relative or natural quantity. */
function hasUnqualifiedAbsoluteNumber(value: string): boolean {
  return /\d/u.test(
    value
      .replace(RELATIVE_IMPROVEMENT, '')
      .replace(MEASURED_PERCENTILE_PHRASE, ' ')
      .replace(NATIVE_RESOURCE_QUANTITY, ''),
  )
}

/**
 * Whether non-resource content contains a numeric amount or rate that is not
 * an annotated relative/resource value or a non-commercial template number.
 * Fail closed on anything else so arbitrary currency and rate wording is caught.
 */
function hasUnqualifiedNonResourceNumber(text: string): boolean {
  const cleaned = text
    .replace(/\bhttps?:\/\/[^\s)>]+/giu, ' ')
    .replace(
      /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/gu,
      ' ',
    )
    .replace(/^[ \t]*#{1,6}[ \t]+\d+(?:\.\d+)*\.?[ \t]*/gmu, ' ')
    .replace(/^[ \t]*\d+[.)][ \t]+/gmu, ' ')
    .replace(/#\d+\b/gu, ' ')
    .replace(
      /^[ \t]*\|[ \t]*(?:Affected results|Occurrences|Independent samples|Rank)[ \t]*\|[ \t]*(?:\d+(?:[ \t]+of[ \t]+\d+)?|unknown)[ \t]*\|[ \t]*$/gmu,
      ' ',
    )
    .replace(
      /^[ \t]*\|[ \t]*(?:Affected results|Occurrences|Independent samples)[ \t]*\|[ \t]*(?:\d+(?:[ \t]+of[ \t]+\d+)?|unknown)[ \t]*\|[ \t]*(?:\d+(?:[ \t]+of[ \t]+\d+)?|unknown)[ \t]*\|[ \t]*(?:[+-]?\d+(?:[ \t]+of[ \t]+\d+)?|unknown)[ \t]*\|[ \t]*$/gmu,
      ' ',
    )
    .replace(/^[ \t]*-[ \t]*(?:Occurrences|Independent samples):[ \t]*\d+[ \t]*$/gmu, ' ')
    .replace(
      /^[ \t]*-[ \t]*Affected results:[ \t]*Previous:[ \t]*(?:\d+|unknown)[ \t]*,[ \t]*current:[ \t]*(?:\d+|unknown)[ \t]*,[ \t]*delta:[ \t]*(?:[+-]?\d+|unknown)[ \t]*$/gmu,
      ' ',
    )
    .replace(/\bv\d+(?:\.\d+)+\b/giu, ' ')
    .replace(RELATIVE_IMPROVEMENT, ' ')
    .replace(MEASURED_PERCENTILE_PHRASE, ' ')
    .replace(NATIVE_RESOURCE_QUANTITY, ' ')
  return /\d/u.test(cleaned)
}

function tableHasAbsoluteMonetaryAmount(text: string): boolean {
  let impactColumn = -1
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|')) {
      impactColumn = -1
      continue
    }
    const cells = trimmed
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim())
    if (cells.length === 0 || cells.every((cell) => /^[-: ]*$/u.test(cell))) continue
    const headerIndex = cells.findIndex((cell) => /supported impact/i.test(cell))
    if (headerIndex >= 0) {
      impactColumn = headerIndex
      continue
    }
    if (/^candidate$/iu.test(cells[0] ?? '')) continue
    const label = (cells[0] ?? '').toLowerCase()
    if (/supported saving|savings?\b|\bcost\b|\bprice\b|\bamount\b|\bexpense\b/u.test(label)) {
      const value = cells[1] ?? ''
      if (hasUnqualifiedAbsoluteNumber(value)) return true
    }
    if (impactColumn >= 0) {
      const value = cells[impactColumn] ?? ''
      if (hasUnqualifiedAbsoluteNumber(value)) return true
    }
  }
  return false
}

function inferFindingType(input: {
  readonly type?: FindingType
  readonly title?: string
}): FindingType {
  return (
    input.type ??
    (input.title?.includes('[Tokenomics][Measure]') === true ? 'measurement-gap' : 'optimization')
  )
}

function canonicalPublicSectionHeadings(type: FindingType): readonly string[] {
  return [
    '## 1. Expected daily impact',
    '## 2. Selection rationale and anonymized comparison',
    '## 3. Measurement evidence',
    type === 'optimization'
      ? '## 4. Root cause and reproduction'
      : '## 4. Observed costly scenario and exact measurement gap',
    type === 'optimization'
      ? '## 5. Proposed optimization direction'
      : '## 5. Smallest sufficient additional measurement',
    '## 6. Checkable acceptance criteria and independent verification',
    '## 7. Quality, speed, verification, autonomy, and privacy guardrails',
    '## 8. Related issues, pull requests, and active OpenSpec changes',
  ]
}

/** Only exact canonical heading lines are immutable template text; user content stays scannable. */
function withoutCanonicalHeadings(input: DisclosureInput): string {
  const headings = new Set(canonicalPublicSectionHeadings(inferFindingType(input)))
  const body = (input.body ?? '')
    .split('\n')
    .filter((line) => !headings.has(line.trim()))
    .join('\n')
  return [input.title ?? '', body, ...(input.labels ?? [])].join('\n')
}

export function validateTokenomicsPublicStructure(input: {
  readonly title?: string
  readonly body: string
  readonly type?: FindingType
}): string | undefined {
  const inferred = inferFindingType(input)
  if (
    input.title !== undefined &&
    ((inferred === 'optimization' && !input.title.startsWith(TOKENOMICS_OPTIMIZE_TITLE_PREFIX)) ||
      (inferred === 'measurement-gap' && !input.title.startsWith(TOKENOMICS_MEASURE_TITLE_PREFIX)))
  ) {
    return 'the title prefix does not match the frozen finding type'
  }
  const expected = canonicalPublicSectionHeadings(inferred).map((heading) => heading.slice(3))
  const headings = input.body
    .split('\n')
    .map((line) => /^##\s+(.+?)\s*$/u.exec(line)?.[1])
    .filter((heading): heading is string => heading !== undefined)
  if (headings.length !== expected.length) {
    return `the public body must carry exactly the ${String(expected.length)} required sections in order`
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (headings[index] !== expected[index]) {
      return `public section ${String(index + 1)} must be "## ${expected[index]}" for a ${inferred} finding`
    }
  }
  return undefined
}

/**
 * Tokenomics disclosure boundary applied before the shared publisher sanitizer.
 * Public findings carry aggregated resource or relative values only; private
 * identifiers, machine paths, session material, secrets, hidden markers,
 * tariffs, billing records, and reconstructible commercial combinations fail closed.
 */
export function checkTokenomicsDisclosure(input: DisclosureInput): DisclosureResult {
  const text = [input.title ?? '', input.body ?? '', ...(input.labels ?? [])].join('\n')
  const fail = (rule: string, diagnostics: readonly string[]): DisclosureResult => ({
    ok: false,
    rule,
    diagnostics,
  })
  const sanitized = sanitizePublicContent(text)
  if (!sanitized.ok) {
    const rule = sanitized.rule as SanitizerRule
    return fail(
      rule === 'machine path'
        ? 'machine-path'
        : rule === 'session identifier'
          ? 'private-identifier'
          : rule === 'session quote'
            ? 'session-content'
            : 'secret',
      [`publisher sanitizer rule "${rule}" applies to tokenomics public content`],
    )
  }
  if (HIDDEN_MARKER.test(text))
    return fail('hidden-marker', ['hidden HTML markers are reserved for publisher bookkeeping'])
  if (PRIVATE_CONFIG.test(text) || TARIFF_KEY.test(text) || MONETARY_CLAIM.test(text)) {
    return fail('commercial-terms', [
      'public content may not carry tariffs, billing records, subscription terms, or private configuration paths',
    ])
  }
  if (PRIVATE_IDENTIFIER.test(text) || UUID.test(text)) {
    return fail('private-identifier', ['session and run identifiers are private operational data'])
  }
  if (
    CURRENCY.test(text) ||
    CURRENCY_NAME.test(text) ||
    PER_MILLION.test(text) ||
    PER_UNIT_RATE.test(text) ||
    COMMERCIAL_NUMBER.test(text)
  ) {
    return fail('commercial-terms', [
      'monetary values, currency amounts, and substituted rates are withheld from public tokenomics findings',
    ])
  }
  const userAuthoredText = withoutCanonicalHeadings(input)
  for (const value of input.privateValues ?? []) {
    if (value.trim() !== '' && userAuthoredText.includes(value)) {
      return fail('private-value', [
        'the outgoing draft repeats a private configuration or identifier value',
      ])
    }
  }
  if (
    input.substitutedRates !== undefined &&
    input.substitutedRates.length > 0 &&
    input.resourceQuantities !== undefined &&
    input.resourceQuantities.length > 0
  ) {
    if (
      input.mode !== 'resource' &&
      (input.substitutedRates.some((rate) => Number.isFinite(rate)) ||
        input.resourceQuantities.some((q) => Number.isFinite(q)))
    ) {
      return fail('reconstructible-disclosure', [
        'substituted rates combined with resource quantities could reveal private commercial terms',
      ])
    }
  }
  if (input.mode !== 'resource') {
    const lineAmount = text
      .split('\n')
      .some(
        (line) =>
          (MONETARY_CONTEXT.test(line) || RATE_CONTEXT.test(line)) &&
          hasUnqualifiedAbsoluteNumber(line),
      )
    const monetaryAmount =
      CURRENCY.test(text) ||
      CURRENCY_NAME.test(text) ||
      PER_MILLION.test(text) ||
      PER_UNIT_RATE.test(text) ||
      tableHasAbsoluteMonetaryAmount(text) ||
      lineAmount ||
      hasUnqualifiedNonResourceNumber(text)
    if (monetaryAmount) {
      if (RESOURCE_QUANTITY.test(text) || PER_UNIT_RATE.test(text)) {
        return fail('reconstructible-disclosure', [
          'an absolute monetary amount paired with a resource quantity could reveal a private commercial term',
        ])
      }
      return fail('commercial-terms', [
        'monetary mode content must use disclosure-safe resource or relative values',
      ])
    }
  }
  return { ok: true }
}

export interface PublicFindingDraftInput {
  readonly type: FindingType
  readonly mode: MeasurementMode
  readonly unit: string
  readonly component: string
  readonly mechanism?: string
  readonly missingMeasurement?: string
  readonly selectedCandidateId?: string
  readonly impact: {
    readonly supportedSaving?: string | number
    readonly lowerSaving?: number
    readonly upperSaving?: number
    readonly observedExposure?: string | number
    readonly affectedResults?: number
    readonly rank?: number
    readonly totalRanked?: number
    readonly evidenceQuality?: string
    readonly causeConfidence?: string
  }
  readonly selection: {
    readonly rationale: string
    readonly candidates: readonly {
      readonly label: string
      readonly summary: string
      readonly impact: string
    }[]
  }
  readonly evidence: {
    readonly window: {
      readonly from: string
      readonly to: string
      readonly label: TokenomicsWindowLabel
    }
    readonly occurrences?: number
    readonly independentSamples?: number
    readonly coverage?: string
    readonly baseline?: string
    readonly baselineProvenance?: string
    readonly calculationMethod?: string
    readonly publicSafeValues?: string
    readonly observedExposure?: string | number
    readonly limitations?: readonly string[]
  }
  readonly cause: string
  readonly direction: string
  readonly acceptance: readonly string[]
  readonly guardrails: readonly string[]
  readonly related?: {
    readonly issues?: readonly number[]
    readonly pullRequests?: readonly number[]
    readonly activeChanges?: readonly string[]
    readonly measurementIssue?: number
  }
}

export interface PublicFindingDraft {
  readonly title: string
  readonly body: string
  readonly labels: readonly string[]
  readonly sections: readonly string[]
  readonly identity: FindingIdentity
  readonly fingerprint: string
  readonly type: FindingType
  readonly mode: MeasurementMode
}

function display(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return 'unknown'
  const text = String(value)
  return text.trim() === '' ? 'unknown' : text
}

function bullets(values: readonly string[], fallback = '- unknown'): string {
  const present = values.filter((value) => value.trim() !== '')
  return present.length === 0 ? fallback : present.map((value) => `- ${value}`).join('\n')
}

/** Build the canonical public issue draft: both title forms and eight ordered sections. */
export function buildPublicDraft(input: PublicFindingDraftInput): PublicFindingDraft {
  const identity = canonicalFindingIdentity({
    type: input.type,
    component: input.component,
    ...(input.type === 'optimization'
      ? { mechanism: input.mechanism }
      : { missingMeasurement: input.missingMeasurement }),
  })
  const title = canonicalTitleFor({
    type: input.type,
    component: input.component,
    ...(input.type === 'optimization'
      ? { mechanism: input.mechanism }
      : { missingMeasurement: input.missingMeasurement }),
  })
  const fingerprint = tokenomicsFingerprint(title)
  const saving =
    input.impact.supportedSaving !== undefined
      ? display(input.impact.supportedSaving)
      : input.impact.lowerSaving !== undefined && input.impact.upperSaving !== undefined
        ? `${String(input.impact.lowerSaving)}..${String(input.impact.upperSaving)} ${input.unit}/day`
        : 'unknown'
  const rank =
    input.impact.rank === undefined
      ? 'unknown'
      : `${String(input.impact.rank)}${input.impact.totalRanked === undefined ? '' : ` of ${String(input.impact.totalRanked)}`}`
  const comparison =
    input.selection.candidates.length === 0
      ? '- unknown'
      : [
          '| Candidate | Finding | Supported impact |',
          '| --- | --- | --- |',
          ...input.selection.candidates.map(
            (candidate) =>
              `| ${display(candidate.label)} | ${display(candidate.summary)} | ${display(candidate.impact)} |`,
          ),
        ].join('\n')
  const relatedIssues = [...(input.related?.issues ?? [])]
  if (input.related?.measurementIssue !== undefined)
    relatedIssues.push(input.related.measurementIssue)
  const relatedLines = [
    ...(relatedIssues.length === 0
      ? []
      : [
          `- Issues: ${[...new Set(relatedIssues)].map((issue) => `#${String(issue)}`).join(', ')}`,
        ]),
    ...(input.related?.pullRequests?.length
      ? [
          `- Pull requests: ${input.related.pullRequests.map((pull) => `#${String(pull)}`).join(', ')}`,
        ]
      : []),
    ...(input.related?.activeChanges?.length
      ? [`- Active changes: ${input.related.activeChanges.join(', ')}`]
      : []),
  ]
  const causeHeading =
    input.type === 'optimization'
      ? '## 4. Root cause and reproduction'
      : '## 4. Observed costly scenario and exact measurement gap'
  const directionHeading =
    input.type === 'optimization'
      ? '## 5. Proposed optimization direction'
      : '## 5. Smallest sufficient additional measurement'
  const evidenceLines = [
    `- Window: ${input.evidence.window.label} [${display(input.evidence.window.from)}, ${display(input.evidence.window.to)})`,
    `- Measurement mode: ${display(input.mode)}`,
    `- Unit: ${display(input.unit)}`,
    `- Occurrences: ${display(input.evidence.occurrences)}`,
    `- Independent samples: ${display(input.evidence.independentSamples)}`,
    `- Coverage: ${display(input.evidence.coverage)}`,
    `- Baseline provenance: ${display(input.evidence.baselineProvenance ?? input.evidence.baseline)}`,
    `- Calculation method: ${display(input.evidence.calculationMethod)}`,
    `- Public-safe values: ${display(input.evidence.publicSafeValues)}`,
    ...(input.type === 'measurement-gap'
      ? [
          `- Observed exposure: ${display(input.evidence.observedExposure ?? input.impact.observedExposure)}`,
          '- Recoverable savings: unknown',
        ]
      : []),
    ...(input.evidence.limitations ?? []).map((line) => `- Limitation: ${line}`),
  ]
  const sections = [
    [
      '## 1. Expected daily impact',
      '',
      '| Impact | Value |',
      '| --- | --- |',
      `| Measurement mode | ${display(input.mode)} |`,
      `| Unit | ${display(input.unit)} |`,
      `| Supported saving / observed exposure | ${input.type === 'measurement-gap' ? display(input.impact.observedExposure ?? 'unknown') : saving} |`,
      `| Affected results | ${display(input.impact.affectedResults)} |`,
      `| Rank | ${rank} |`,
      `| Evidence quality | ${display(input.impact.evidenceQuality)} |`,
      `| Cause confidence | ${display(input.impact.causeConfidence)} |`,
    ].join('\n'),
    [
      '## 2. Selection rationale and anonymized comparison',
      '',
      display(input.selection.rationale),
      '',
      comparison,
    ].join('\n'),
    ['## 3. Measurement evidence', '', ...evidenceLines].join('\n'),
    [causeHeading, '', display(input.cause)].join('\n'),
    [directionHeading, '', display(input.direction)].join('\n'),
    [
      '## 6. Checkable acceptance criteria and independent verification',
      '',
      bullets(input.acceptance),
    ].join('\n'),
    [
      '## 7. Quality, speed, verification, autonomy, and privacy guardrails',
      '',
      bullets(input.guardrails),
    ].join('\n'),
    [
      '## 8. Related issues, pull requests, and active OpenSpec changes',
      '',
      bullets(relatedLines, '- None recorded'),
    ].join('\n'),
  ]
  const body = `${sections.join('\n\n')}\n`
  return {
    title,
    body,
    labels: [TOKENOMICS_LABEL],
    sections,
    identity,
    fingerprint,
    type: input.type,
    mode: input.mode,
  }
}

export interface RecurrenceMetrics {
  readonly label: string
  readonly previous?: string | number
  readonly current?: string | number
  readonly delta?: string | number
}

export interface RecurrenceCommentInput {
  readonly type: FindingType
  readonly metrics: readonly RecurrenceMetrics[]
  readonly affectedResults: {
    readonly previous?: number
    readonly current?: number
    readonly delta?: number
  }
  readonly coverageDelta?: string
  readonly comparabilityNote?: string
}

/** Recurrence comment preserves eight-section order and reports previous/current/delta metrics. */
export function buildRecurrenceComment(input: RecurrenceCommentInput): string {
  const rows =
    input.metrics.length === 0
      ? [
          '| Metric | Previous | Current | Delta |',
          '| --- | --- | --- | --- |',
          '| unknown | unknown | unknown | unknown |',
        ]
      : [
          '| Metric | Previous | Current | Delta |',
          '| --- | --- | --- | --- |',
          ...input.metrics.map(
            (row) =>
              `| ${display(row.label)} | ${display(row.previous)} | ${display(row.current)} | ${display(row.delta)} |`,
          ),
        ]
  const affected = `Previous: ${display(input.affectedResults.previous)}, current: ${display(input.affectedResults.current)}, delta: ${display(input.affectedResults.delta)}`
  const direction =
    input.type === 'optimization'
      ? '## 5. Proposed optimization direction'
      : '## 5. Smallest sufficient additional measurement'
  const causeHeading =
    input.type === 'optimization'
      ? '## 4. Root cause and reproduction'
      : '## 4. Observed costly scenario and exact measurement gap'
  return [
    '## 1. Expected daily impact',
    '',
    ...rows,
    '',
    '## 2. Selection rationale and anonymized comparison',
    '',
    'The same canonical finding recurred; fresh observations are reported without replacing the existing description.',
    '',
    '## 3. Measurement evidence',
    '',
    `- Affected results: ${affected}`,
    `- Coverage or comparability change: ${display(input.coverageDelta ?? 'none recorded')}`,
    ...(input.comparabilityNote === undefined
      ? []
      : [`- Comparability: ${input.comparabilityNote}`]),
    '',
    causeHeading,
    '',
    'Unchanged from the canonical issue; the recurrence comment adds fresh evidence only.',
    '',
    direction,
    '',
    'See the canonical issue for the recorded direction and criteria.',
    '',
    '## 6. Checkable acceptance criteria and independent verification',
    '',
    'Keep the recorded acceptance criteria on the canonical issue.',
    '',
    '## 7. Quality, speed, verification, autonomy, and privacy guardrails',
    '',
    'The existing correctness, verification, privacy, and autonomy guardrails remain in force.',
    '',
    '## 8. Related issues, pull requests, and active OpenSpec changes',
    '',
    '- The canonical issue and its linked work remain unchanged.',
    '',
  ].join('\n')
}

export interface TokenomicsPublishGuardInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly jobId: string
  readonly title: string
  readonly body: string
  readonly labels?: readonly string[]
  readonly occurrence?: string
  readonly runId?: string
  readonly logicalRunId?: string
  readonly callerSessionId?: string
  readonly now?: number
  readonly privateValues?: readonly string[]
  readonly substitutedRates?: readonly number[]
  readonly resourceQuantities?: readonly number[]
}

interface LocatedIntent {
  readonly pending: readonly TokenomicsWindowRecord[]
  readonly matches: readonly TokenomicsWindowRecord[]
}

async function locateFrozenIntent(
  input: TokenomicsPublishGuardInput,
): Promise<
  | { readonly ok: true; readonly located: LocatedIntent }
  | { readonly ok: false; readonly reason: string }
> {
  const logicalRunId = input.logicalRunId?.trim()
  const occurrence = input.occurrence?.trim() || logicalRunId || input.runId?.trim() || ''
  if (occurrence === '') {
    return { ok: false, reason: 'a tokenomics publication requires the frozen occurrence' }
  }
  let records: readonly TokenomicsWindowRecord[]
  try {
    records = await readTokenomicsWindowRecords(input.root)
  } catch (error) {
    return {
      ok: false,
      reason: `the tokenomics window journal could not be read (${error instanceof Error ? error.message : String(error)})`,
    }
  }
  const fingerprint = fingerprintOf(TOKENOMICS_JOB, input.title)
  const title = input.title.trim()
  const bodyDigest = publicationBodyDigest(input.body)
  const metadataDigest = publicationMetadataDigest({
    jobId: TOKENOMICS_JOB,
    title: input.title,
    labels: input.labels ?? [],
    occurrence,
  })
  const pending = records.filter(
    (record) => record.state === 'pending' && record.selection !== undefined,
  )
  const matches = pending.filter(
    (record) =>
      record.selection?.fingerprint === fingerprint &&
      record.selection.title === title &&
      record.selection.occurrence === occurrence &&
      record.selection.bodyDigest === bodyDigest &&
      record.selection.metadataDigest === metadataDigest &&
      (logicalRunId !== undefined
        ? record.selection.runId === logicalRunId
        : input.runId === undefined ||
          record.selection.runId === input.runId.trim() ||
          (input.runId.trim() === input.callerSessionId?.trim() &&
            record.owner?.sessionId === input.callerSessionId?.trim())),
  )
  return { ok: true, located: { pending, matches } }
}

function ownerRefusal(
  record: TokenomicsWindowRecord,
  input: TokenomicsPublishGuardInput,
): string | undefined {
  const owner = record.owner
  const caller = input.callerSessionId?.trim()
  if (owner?.sessionId === undefined || caller === undefined || caller === '') {
    return 'a tokenomics publication requires the trusted caller session that owns the frozen window'
  }
  if (owner.sessionId !== caller) {
    return 'the tokenomics window is owned by another session; claim it after the lease expires to replay the frozen intent'
  }
  if ((record.leaseExpiresAt ?? 0) <= (input.now ?? Date.now())) {
    return 'the tokenomics window claim lease expired; claim the window again to take over its frozen intent before publishing'
  }
  if (
    input.logicalRunId !== undefined &&
    record.selection !== undefined &&
    input.logicalRunId.trim() !== record.selection.runId
  ) {
    return 'the publication logical run id does not match the frozen tokenomics decision'
  }
  return undefined
}

async function privateTariffDisclosure(root: string): Promise<{
  readonly privateValues: readonly string[]
  readonly substitutedRates: readonly number[]
}> {
  const roots = [root]
  try {
    const binding = await readTaskBinding(root)
    const mainRoot = binding?.mainRoot?.trim()
    if (mainRoot !== undefined && mainRoot !== '' && mainRoot !== root) roots.unshift(mainRoot)
  } catch {
    // A missing or unreadable binding leaves the checkout root as the only tariff location.
  }
  for (const candidate of roots) {
    try {
      const parsed = await loadTokenomicsConfig(candidate)
      if (!parsed.present || parsed.entries.length === 0) continue
      const privateValues = new Set<string>()
      const substitutedRates = new Set<number>()
      for (const entry of parsed.entries) {
        for (const value of [
          entry.provider,
          entry.model,
          entry.currency,
          entry.quotaUnit,
          entry.allocationBasis,
          entry.effectiveFrom,
          entry.effectiveTo,
          entry.billingPeriodFrom,
          entry.billingPeriodTo,
        ]) {
          if (typeof value === 'string' && value.trim() !== '') privateValues.add(value.trim())
        }
        for (const value of [
          entry.inputPerMillion,
          entry.cacheReadPerMillion,
          entry.cacheWritePerMillion,
          entry.outputPerMillion,
          entry.subscriptionAmount,
          entry.billingPeriodQuotaUnits,
        ]) {
          if (typeof value === 'number' && Number.isFinite(value)) substitutedRates.add(value)
        }
      }
      return { privateValues: [...privateValues], substitutedRates: [...substitutedRates] }
    } catch {
      // An unreadable optional tariff file cannot supply private values.
    }
  }
  return { privateValues: [], substitutedRates: [] }
}

/**
 * Refuse any tokenomics publication that does not match one pending frozen
 * intent, and apply the tokenomics disclosure boundary before the shared
 * publisher sanitizer. A definitive pre-send commercial refusal records the
 * frozen window as withheld without any external write.
 */
export async function tokenomicsPublishGuard(
  input: TokenomicsPublishGuardInput,
): Promise<string | undefined> {
  if (input.jobId !== TOKENOMICS_JOB) return undefined
  const refuse = (reason: string): string => `backlog publish: ${reason}; nothing was sent`
  const labelRefusal = tokenomicsDraftLabelsConflict(input.config, input.labels ?? [])
  if (labelRefusal !== undefined) return refuse(labelRefusal)
  const located = await locateFrozenIntent(input)
  if (!located.ok) return refuse(located.reason)
  const { pending, matches } = located.located
  if (matches.length > 1) {
    return refuse(
      'more than one pending tokenomics window matches this intent; reconcile the journal before publishing',
    )
  }
  if (matches.length === 0) {
    if (pending.length === 0) {
      return refuse(
        'no frozen tokenomics publication intent exists; freeze the selected finding with tokenomics_window action "freeze" before publishing',
      )
    }
    return refuse(
      'the draft does not match the frozen tokenomics publication intent; retry the frozen intent or keep the rejection private',
    )
  }
  const selection = matches[0]?.selection
  if (selection === undefined) return refuse('the frozen tokenomics intent is unreadable')
  const owner = ownerRefusal(matches[0] as TokenomicsWindowRecord, input)
  if (owner !== undefined) return refuse(owner)
  const tariffDisclosure = await privateTariffDisclosure(input.root)
  const disclosure = checkTokenomicsDisclosure({
    title: input.title,
    body: input.body,
    labels: input.labels ?? [],
    mode: selection.mode,
    type: selection.type,
    privateValues: [...(input.privateValues ?? []), ...tariffDisclosure.privateValues],
    substitutedRates: [...(input.substitutedRates ?? []), ...tariffDisclosure.substitutedRates],
    resourceQuantities: input.resourceQuantities ?? [],
  })
  if (!disclosure.ok) {
    const recorded = await recordTokenomicsRejection({
      checkoutPath: input.root,
      occurrence: selection.occurrence,
      runId: selection.runId,
      reason: `disclosure rejected the frozen draft: ${disclosure.rule}`,
      diagnostics: disclosure.diagnostics,
    })
    if (!recorded.ok) {
      return refuse(
        `the tokenomics disclosure check rejected the draft (${disclosure.rule}) and withholding could not be recorded (${recorded.remedy})`,
      )
    }
    return refuse(
      `the tokenomics disclosure check rejected the draft (${disclosure.rule}); the frozen window is withheld and the rejected text is never retried`,
    )
  }
  const structure = validateTokenomicsPublicStructure({
    title: input.title,
    body: input.body,
    type: selection.type,
  })
  if (structure !== undefined) {
    const recorded = await recordTokenomicsRejection({
      checkoutPath: input.root,
      occurrence: selection.occurrence,
      runId: selection.runId,
      reason: `public structure rejected the frozen draft: ${structure}`,
      diagnostics: [structure],
    })
    if (!recorded.ok) {
      return refuse(
        `the public draft structure was rejected (${structure}) and withholding could not be recorded (${recorded.remedy})`,
      )
    }
    return refuse(
      `the public draft structure was rejected (${structure}); the frozen window is withheld`,
    )
  }
  const sanitized = sanitizePublicContent(`${input.title}\n${input.body}`)
  if (!sanitized.ok) {
    const recorded = await recordTokenomicsRejection({
      checkoutPath: input.root,
      occurrence: selection.occurrence,
      runId: selection.runId,
      reason: `sanitizer rejected the frozen draft: ${sanitized.rule}`,
      diagnostics: [`publisher sanitizer rule "${sanitized.rule}"`],
    })
    if (!recorded.ok) {
      return refuse(
        `the publisher sanitizer rejected the draft (${sanitized.rule}) and withholding could not be recorded (${recorded.remedy})`,
      )
    }
    return refuse(
      `the publisher sanitizer rejected the draft (${sanitized.rule}); the frozen window is withheld`,
    )
  }
  return undefined
}

export const tokenomicsPublishGuardAlias = tokenomicsPublishGuard

/** The stored draft labels of one verified pending tokenomics intent, in canonical order. */
export async function tokenomicsFrozenLabels(
  input: TokenomicsPublishGuardInput,
): Promise<readonly string[] | undefined> {
  if (input.jobId !== TOKENOMICS_JOB) return undefined
  const located = await locateFrozenIntent(input)
  if (!located.ok || located.located.matches.length !== 1) return undefined
  if (ownerRefusal(located.located.matches[0] as TokenomicsWindowRecord, input) !== undefined)
    return undefined
  return located.located.matches[0]?.selection?.labels
}

const ALLOWED_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  create: ['create', 'confirm-create'],
  comment: ['comment'],
  reopen: ['reopen', 'comment'],
}

/** Refuse a concrete publisher write that contradicts the frozen intent kind. */
export async function tokenomicsOperationGuard(
  input: TokenomicsPublishGuardInput & { readonly operation: string; readonly issue?: number },
): Promise<string | undefined> {
  if (input.jobId !== TOKENOMICS_JOB) return undefined
  const refusal = await tokenomicsPublishGuard(input)
  if (refusal !== undefined) return refusal
  const located = await locateFrozenIntent(input)
  if (!located.ok) return `backlog publish: ${located.reason}; nothing was sent`
  const { pending, matches } = located.located
  if (matches.length !== 1) {
    return `backlog publish: ${pending.length === 0 ? 'no frozen tokenomics publication intent exists for this operation' : 'the concrete publication operation does not match one frozen tokenomics intent'}; nothing was sent`
  }
  const intent = matches[0]?.selection
  if (intent === undefined)
    return 'backlog publish: the frozen tokenomics intent is unreadable; nothing was sent'
  const ownership = ownerRefusal(matches[0] as TokenomicsWindowRecord, input)
  if (ownership !== undefined) return `backlog publish: ${ownership}; nothing was sent`
  if (!(ALLOWED_OPERATIONS[intent.intent] ?? []).includes(input.operation)) {
    return `backlog publish: the frozen tokenomics publication intent is "${intent.intent}", which does not allow the concrete "${input.operation}" operation; nothing was sent`
  }
  return undefined
}

/** Assert the outgoing draft exactly matches one frozen tokenomics selection. */
export async function assertFrozenSelection(
  input: TokenomicsPublishGuardInput,
): Promise<
  | { readonly ok: true; readonly selection?: TokenomicsFrozenIntent }
  | { readonly ok: false; readonly reason: string }
> {
  if (input.jobId !== TOKENOMICS_JOB) return { ok: true }
  const labelRefusal = tokenomicsDraftLabelsConflict(input.config, input.labels ?? [])
  if (labelRefusal !== undefined) return { ok: false, reason: labelRefusal }
  const located = await locateFrozenIntent(input)
  if (!located.ok) return { ok: false, reason: located.reason }
  const { matches } = located.located
  if (matches.length !== 1) {
    return {
      ok: false,
      reason:
        matches.length > 1
          ? 'more than one pending tokenomics window matches the frozen intent'
          : 'no single pending frozen tokenomics intent matches the draft',
    }
  }
  const selection = matches[0]?.selection
  if (selection === undefined)
    return { ok: false, reason: 'the frozen tokenomics intent is unreadable' }
  const ownership = ownerRefusal(matches[0] as TokenomicsWindowRecord, input)
  if (ownership !== undefined) return { ok: false, reason: ownership }
  return { ok: true, selection }
}

export function tokenomicsLabelConflictRemedy(config: BacklogConfig): string | undefined {
  return tokenomicsLabelConflict(config)
}

/** Verify a completed optimization privately; never closes an issue or grants approval. */
export function verifyTokenomicsFollowUp(
  target: TokenomicsFollowUpTarget,
  observation: TokenomicsFollowUpObservation,
): TokenomicsFollowUp {
  return followUp(target, observation)
}

/** Re-exported helper for constructing a freeze payload without duplicating digest rules. */
export function buildFrozenIntent(input: {
  readonly window: {
    readonly instant: number
    readonly from: number
    readonly to: number
    readonly label: TokenomicsWindowLabel
  }
  readonly mode: MeasurementMode
  readonly type: FindingType
  readonly candidateId: string
  readonly title: string
  readonly runId: string
  readonly intent: 'create' | 'comment' | 'reopen'
  readonly body: string
  readonly labels?: readonly string[]
}): TokenomicsFrozenIntent {
  const labels = input.labels ?? [TOKENOMICS_LABEL]
  const occurrence = publicationWindowKey(input.window.instant)
  const digests = publicationDigests({
    title: input.title,
    body: input.body,
    labels,
    occurrence,
    jobId: TOKENOMICS_JOB,
  })
  return {
    window: input.window,
    mode: input.mode,
    type: input.type,
    candidateId: input.candidateId,
    title: input.title,
    fingerprint: tokenomicsFingerprint(input.title),
    occurrence,
    runId: input.runId,
    intent: input.intent,
    body: input.body,
    labels,
    ...digests,
  }
}
