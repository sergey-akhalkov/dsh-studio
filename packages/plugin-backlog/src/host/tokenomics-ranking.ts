import { savingEstimate } from './tokenomics-accounting.js'
import {
  type BaselineSource,
  type EvidenceLevel,
  type FindingType,
  type GuardrailCheck,
  type GuardrailName,
  type MeasurementGap,
  type QualifiedCandidate,
  TOKENOMICS_POLICY,
  type TokenomicsBaseline,
  type TokenomicsCandidate,
  type TokenomicsFollowUp,
  type TokenomicsFollowUpObservation,
  type TokenomicsFollowUpTarget,
  type TokenomicsWindowLabel,
} from './tokenomics-contract.js'

export type {
  GuardrailCheck,
  MeasurementGap,
  QualifiedCandidate,
  TokenomicsBaseline,
  TokenomicsCandidate,
  TokenomicsFollowUp,
  TokenomicsFollowUpObservation,
  TokenomicsFollowUpTarget,
} from './tokenomics-contract.js'

/** Higher-precedence baselines first; a budget needs demonstrated attainability. */
export const BASELINE_PRECEDENCE: readonly BaselineSource[] = [
  'controlled',
  'comparable',
  'historical',
  'budget',
]

export function evaluateBaseline(
  baselines: readonly TokenomicsBaseline[],
): { readonly baseline: TokenomicsBaseline; readonly precedence: number } | undefined {
  const supported = baselines
    .filter((baseline) => {
      if (!Number.isFinite(baseline.cost) || baseline.cost < 0 || baseline.unit.trim() === '') {
        return false
      }
      if (baseline.source === 'budget' && baseline.attainable !== true) return false
      return true
    })
    .sort(
      (left, right) =>
        BASELINE_PRECEDENCE.indexOf(left.source) - BASELINE_PRECEDENCE.indexOf(right.source),
    )
  const baseline = supported[0]
  if (baseline === undefined) return undefined
  return { baseline, precedence: BASELINE_PRECEDENCE.indexOf(baseline.source) }
}

export interface ExposureObservation {
  readonly id?: string
  readonly observedCost: number
  readonly baselineCost: number
  readonly unit: string
  readonly occurrences?: number
  readonly overlappingMechanism?: string
}

export interface DailySavingResult {
  readonly saving?: number
  readonly unit?: string
  readonly byUnit: Readonly<Record<string, number>>
  readonly negative: boolean
  readonly incompatibleUnits: boolean
  readonly preservedSign: true
  readonly entries: readonly {
    readonly id?: string
    readonly unit: string
    readonly saving: number
  }[]
}

function dailySavingTotal(observations: readonly ExposureObservation[]): DailySavingResult {
  const byUnit: Record<string, number> = {}
  const entries: { id?: string; unit: string; saving: number }[] = []
  const seenIds = new Set<string>()
  const seenOverlaps = new Set<string>()
  for (const observation of observations) {
    if (
      !Number.isFinite(observation.observedCost) ||
      !Number.isFinite(observation.baselineCost) ||
      observation.unit.trim() === ''
    ) {
      continue
    }
    if (observation.id !== undefined) {
      if (seenIds.has(observation.id)) continue
      seenIds.add(observation.id)
    }
    const overlap = observation.overlappingMechanism?.trim()
    if (overlap !== undefined && overlap !== '') {
      if (seenOverlaps.has(overlap)) continue
      seenOverlaps.add(overlap)
    }
    const saving = observation.observedCost - observation.baselineCost
    byUnit[observation.unit] = (byUnit[observation.unit] ?? 0) + saving
    entries.push({
      ...(observation.id === undefined ? {} : { id: observation.id }),
      unit: observation.unit,
      saving,
    })
  }
  const units = Object.keys(byUnit)
  if (units.length === 0) {
    return { byUnit: {}, negative: false, incompatibleUnits: false, preservedSign: true, entries }
  }
  const only = units.length === 1 ? units[0] : undefined
  const saving = only === undefined ? undefined : byUnit[only]
  return {
    ...(saving === undefined ? {} : { saving }),
    ...(only === undefined ? {} : { unit: only }),
    byUnit,
    negative: entries.some((entry) => entry.saving < 0),
    incompatibleUnits: units.length > 1,
    preservedSign: true,
    entries,
  }
}

/** `Sum(ObservedCost - AttainableBaselineCost)` preserving sign and native unit. */
export function dailySaving(
  input: ExposureObservation | readonly ExposureObservation[],
): DailySavingResult {
  return dailySavingTotal(Array.isArray(input) ? input : [input as ExposureObservation])
}

const MATERIAL_GUARDRAILS: readonly GuardrailName[] = [
  'verified-completion',
  'overall-completion',
  'failures-and-cuts',
  'active-time-p50',
  'active-time-p90',
  'verification',
  'owner-autonomy',
  'process-effort',
  'cost-per-verified-result',
  'workload',
  'route',
  'tariff',
  'cache',
]

export interface GuardrailEvaluation {
  readonly checks: readonly GuardrailCheck[]
  readonly preserved: boolean
  readonly regressed: boolean
  readonly materialUnknown: boolean
  readonly associationOnly: true
  readonly causeEstablished: boolean
  readonly reason: string
}

export interface ScorecardInput {
  readonly rowId: string
  readonly label: string
  readonly matched: boolean
  readonly weekRelaxed?: boolean
  readonly insufficient?: boolean
  readonly deltas?: {
    readonly verifiedShare?: number
    readonly tokensP50?: number
    readonly activeMinutesP50?: number
    readonly activeMinutesP90?: number
    readonly stepsPerHumanMessageP50?: number
  }
  readonly treated?: {
    readonly n?: number
    readonly verifiedShare?: number
    readonly activeMinutes?: { readonly n?: number; readonly p50?: number; readonly p90?: number }
  }
  readonly control?: {
    readonly n?: number
    readonly verifiedShare?: number
    readonly activeMinutes?: { readonly n?: number; readonly p50?: number; readonly p90?: number }
  }
  readonly cohorts?: {
    readonly treated?: {
      readonly completed?: number
      readonly verifiedResults?: number
      readonly verifiedShare?: number
      readonly overallCompletion?: number
      readonly failureRate?: number
      readonly cutRate?: number
      readonly humanMessagesPerEpisode?: number
      readonly tokensTotal?: number
      readonly tokensPerVerifiedResult?: number
    }
    readonly control?: {
      readonly completed?: number
      readonly verifiedResults?: number
      readonly verifiedShare?: number
      readonly overallCompletion?: number
      readonly failureRate?: number
      readonly cutRate?: number
      readonly humanMessagesPerEpisode?: number
      readonly tokensTotal?: number
      readonly tokensPerVerifiedResult?: number
    }
  }
  readonly association?: string
}

export interface HypothesisGuardrailInput {
  readonly metric: string
  readonly direction?: 'increase' | 'decrease'
  readonly threshold?: number
  readonly status: 'collecting' | 'supported' | 'refuted' | 'inconclusive'
  readonly samples?: number
  readonly minSamples?: number
  readonly baseline?: number
  readonly current?: number
  readonly guardrail?: {
    readonly metric?: string
    readonly regressed?: boolean
    readonly baseline?: number
    readonly current?: number
  }
}

export interface GuardrailInput {
  readonly guardrails?: readonly GuardrailCheck[]
  readonly scorecards?: readonly ScorecardInput[]
  readonly hypotheses?: readonly HypothesisGuardrailInput[]
  readonly workloadComparable?: boolean
  readonly routeComparable?: boolean
  readonly tariffComparable?: boolean
  readonly cacheComparable?: boolean
  readonly verificationPreserved?: boolean
  readonly ownerIntervention?: { readonly before?: number; readonly after?: number }
  readonly processEffort?: { readonly before?: number; readonly after?: number }
  readonly activeTime?: {
    readonly beforeP50?: number
    readonly afterP50?: number
    readonly beforeP90?: number
    readonly afterP90?: number
  }
  readonly completion?: {
    readonly verifiedBefore?: number
    readonly verifiedAfter?: number
    readonly overallBefore?: number
    readonly overallAfter?: number
    readonly failedBefore?: number
    readonly failedAfter?: number
    readonly cutBefore?: number
    readonly cutAfter?: number
  }
  readonly costPerVerifiedResult?: { readonly before?: number; readonly after?: number }
  readonly mechanismDemonstrated?: boolean
  readonly relaxedWeekMatching?: boolean
}

function check(
  name: GuardrailName,
  status: GuardrailCheck['status'],
  before?: number,
  after?: number,
  detail?: string,
): GuardrailCheck {
  return {
    name,
    status,
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    ...(detail === undefined ? {} : { detail }),
  }
}

/**
 * Combine observable scorecards, hypotheses, and explicit comparison evidence.
 * Associations never establish causation; unavailable or regressed material
 * guardrails block a verified optimization claim.
 */
export function evaluateGuardrails(input: GuardrailInput): GuardrailEvaluation {
  const checks: GuardrailCheck[] = []
  const explicit = input.guardrails ?? []
  for (const entry of explicit) checks.push(entry)
  const completion = input.completion
  if (completion !== undefined) {
    if (completion.verifiedBefore !== undefined && completion.verifiedAfter !== undefined) {
      checks.push(
        check(
          'verified-completion',
          completion.verifiedAfter < completion.verifiedBefore ? 'regressed' : 'preserved',
          completion.verifiedBefore,
          completion.verifiedAfter,
        ),
      )
    }
    if (completion.overallBefore !== undefined && completion.overallAfter !== undefined) {
      checks.push(
        check(
          'overall-completion',
          completion.overallAfter < completion.overallBefore ? 'regressed' : 'preserved',
          completion.overallBefore,
          completion.overallAfter,
        ),
      )
    }
    const failedPair = completion.failedBefore !== undefined && completion.failedAfter !== undefined
    const cutPair = completion.cutBefore !== undefined && completion.cutAfter !== undefined
    if (failedPair || cutPair) {
      const failedWorse =
        failedPair && (completion.failedAfter ?? 0) > (completion.failedBefore ?? 0)
      const cutWorse = cutPair && (completion.cutAfter ?? 0) > (completion.cutBefore ?? 0)
      const status =
        failedWorse || cutWorse ? 'regressed' : failedPair && cutPair ? 'preserved' : 'unknown'
      checks.push(
        check(
          'failures-and-cuts',
          status,
          completion.failedBefore ?? completion.cutBefore,
          completion.failedAfter ?? completion.cutAfter,
          status === 'unknown' ? 'failure or cut frequency is unavailable' : undefined,
        ),
      )
    }
  }
  if (input.activeTime !== undefined) {
    const a = input.activeTime
    if (a.beforeP50 !== undefined && a.afterP50 !== undefined) {
      checks.push(
        check(
          'active-time-p50',
          a.afterP50 > a.beforeP50 ? 'regressed' : 'preserved',
          a.beforeP50,
          a.afterP50,
        ),
      )
    }
    if (a.beforeP90 !== undefined && a.afterP90 !== undefined) {
      checks.push(
        check(
          'active-time-p90',
          a.afterP90 > a.beforeP90 ? 'regressed' : 'preserved',
          a.beforeP90,
          a.afterP90,
        ),
      )
    }
  }
  if (input.verificationPreserved !== undefined) {
    checks.push(check('verification', input.verificationPreserved ? 'preserved' : 'regressed'))
  }
  if (input.ownerIntervention !== undefined) {
    const o = input.ownerIntervention
    if (o.before !== undefined && o.after !== undefined) {
      checks.push(
        check('owner-autonomy', o.after > o.before ? 'regressed' : 'preserved', o.before, o.after),
      )
    }
  }
  if (input.processEffort !== undefined) {
    const p = input.processEffort
    if (p.before !== undefined && p.after !== undefined) {
      checks.push(
        check('process-effort', p.after > p.before ? 'regressed' : 'preserved', p.before, p.after),
      )
    }
  }
  if (input.costPerVerifiedResult !== undefined) {
    const c = input.costPerVerifiedResult
    if (c.before !== undefined && c.after !== undefined) {
      checks.push(
        check(
          'cost-per-verified-result',
          c.after > c.before ? 'regressed' : 'preserved',
          c.before,
          c.after,
        ),
      )
    }
  }
  for (const [name, value] of [
    ['workload', input.workloadComparable],
    ['route', input.routeComparable],
    ['tariff', input.tariffComparable],
    ['cache', input.cacheComparable],
  ] as const) {
    if (value !== undefined) {
      checks.push(
        check(
          name,
          value ? 'preserved' : 'unknown',
          undefined,
          undefined,
          value ? undefined : 'material comparability differs',
        ),
      )
    }
  }
  for (const scorecard of input.scorecards ?? []) {
    if (scorecard.insufficient === true || scorecard.matched === false) {
      checks.push(
        check(
          'overall-completion',
          'unknown',
          undefined,
          undefined,
          `${scorecard.label}: matched comparable cohorts unavailable`,
        ),
      )
      continue
    }
    const delta = scorecard.deltas ?? {}
    if (delta.verifiedShare !== undefined) {
      checks.push(
        check(
          'verified-completion',
          delta.verifiedShare < 0 ? 'regressed' : 'preserved',
          scorecard.control?.verifiedShare,
          scorecard.treated?.verifiedShare,
          scorecard.weekRelaxed === true || input.relaxedWeekMatching === true
            ? `${scorecard.label}: week matching relaxed across weeks; tool-call bin preserved`
            : `${scorecard.label}: tool-call bin and week matched`,
        ),
      )
    }
    if (delta.activeMinutesP50 !== undefined) {
      checks.push(
        check(
          'active-time-p50',
          delta.activeMinutesP50 > 0 ? 'regressed' : 'preserved',
          undefined,
          delta.activeMinutesP50,
          scorecard.label,
        ),
      )
    }
    const activeP90 =
      delta.activeMinutesP90 ??
      (scorecard.treated?.activeMinutes?.p90 !== undefined &&
      scorecard.control?.activeMinutes?.p90 !== undefined
        ? scorecard.treated.activeMinutes.p90 - scorecard.control.activeMinutes.p90
        : undefined)
    if (activeP90 !== undefined) {
      checks.push(
        check(
          'active-time-p90',
          activeP90 > 0 ? 'regressed' : 'preserved',
          scorecard.control?.activeMinutes?.p90,
          scorecard.treated?.activeMinutes?.p90,
          scorecard.label,
        ),
      )
    }
    if (delta.stepsPerHumanMessageP50 !== undefined) {
      checks.push(
        check(
          'process-effort',
          delta.stepsPerHumanMessageP50 > 0 ? 'regressed' : 'preserved',
          undefined,
          delta.stepsPerHumanMessageP50,
          scorecard.label,
        ),
      )
    }
    const treated = scorecard.cohorts?.treated
    const control = scorecard.cohorts?.control
    if (treated?.overallCompletion !== undefined && control?.overallCompletion !== undefined) {
      checks.push(
        check(
          'overall-completion',
          treated.overallCompletion < control.overallCompletion ? 'regressed' : 'preserved',
          control.overallCompletion,
          treated.overallCompletion,
          scorecard.label,
        ),
      )
    }
    if (
      treated?.failureRate !== undefined &&
      control?.failureRate !== undefined &&
      treated?.cutRate !== undefined &&
      control?.cutRate !== undefined
    ) {
      checks.push(
        check(
          'failures-and-cuts',
          treated.failureRate > control.failureRate || treated.cutRate > control.cutRate
            ? 'regressed'
            : 'preserved',
          control.failureRate + control.cutRate,
          treated.failureRate + treated.cutRate,
          scorecard.label,
        ),
      )
    }
    if (
      treated?.humanMessagesPerEpisode !== undefined &&
      control?.humanMessagesPerEpisode !== undefined
    ) {
      checks.push(
        check(
          'owner-autonomy',
          treated.humanMessagesPerEpisode > control.humanMessagesPerEpisode
            ? 'regressed'
            : 'preserved',
          control.humanMessagesPerEpisode,
          treated.humanMessagesPerEpisode,
          scorecard.label,
        ),
      )
    }
    if (treated?.verifiedShare !== undefined && control?.verifiedShare !== undefined) {
      checks.push(
        check(
          'verification',
          treated.verifiedShare < control.verifiedShare ? 'regressed' : 'preserved',
          control.verifiedShare,
          treated.verifiedShare,
          scorecard.label,
        ),
      )
    }
    if (
      treated?.tokensPerVerifiedResult !== undefined &&
      control?.tokensPerVerifiedResult !== undefined
    ) {
      checks.push(
        check(
          'cost-per-verified-result',
          treated.tokensPerVerifiedResult > control.tokensPerVerifiedResult
            ? 'regressed'
            : 'preserved',
          control.tokensPerVerifiedResult,
          treated.tokensPerVerifiedResult,
          scorecard.label,
        ),
      )
    }
    // Tokens are diagnostic only; an association never establishes cause.
  }
  const guardrailMetrics: ReadonlySet<string> = new Set([
    'verified-completion-rate',
    'checkpoint-coverage',
    'failure-rate',
    'active-minutes-per-episode',
    'steps-per-human-message',
    'human-messages-per-completed-goal',
  ])
  for (const hypothesis of input.hypotheses ?? []) {
    if (hypothesis.guardrail?.regressed === true) {
      checks.push(
        check(
          'verification',
          'regressed',
          hypothesis.guardrail.baseline,
          hypothesis.guardrail.current,
          `hypothesis ${hypothesis.metric} guardrail regressed`,
        ),
      )
    }
    if (!guardrailMetrics.has(hypothesis.metric)) continue
    const name: GuardrailName =
      hypothesis.metric === 'failure-rate'
        ? 'failures-and-cuts'
        : hypothesis.metric === 'active-minutes-per-episode'
          ? 'active-time-p50'
          : hypothesis.metric === 'steps-per-human-message' ||
              hypothesis.metric === 'human-messages-per-completed-goal'
            ? 'process-effort'
            : hypothesis.metric === 'checkpoint-coverage'
              ? 'verification'
              : 'verified-completion'
    const baseline = hypothesis.baseline
    const current = hypothesis.current
    if (
      baseline !== undefined &&
      current !== undefined &&
      Number.isFinite(baseline) &&
      Number.isFinite(current)
    ) {
      const higherIsBetter =
        hypothesis.metric === 'verified-completion-rate' ||
        hypothesis.metric === 'checkpoint-coverage'
      const regressed = higherIsBetter ? current < baseline : current > baseline
      if (regressed) {
        checks.push(
          check(
            name,
            'regressed',
            hypothesis.baseline,
            hypothesis.current,
            `hypothesis ${hypothesis.metric} shows a measured guardrail regression`,
          ),
        )
        continue
      }
      if (hypothesis.status === 'collecting' || hypothesis.status === 'inconclusive') {
        checks.push(
          check(
            name,
            'unknown',
            hypothesis.baseline,
            hypothesis.current,
            `hypothesis ${hypothesis.metric} is ${hypothesis.status}`,
          ),
        )
      } else {
        checks.push(check(name, 'preserved', hypothesis.baseline, hypothesis.current))
      }
      continue
    }
    if (hypothesis.status === 'collecting' || hypothesis.status === 'inconclusive') {
      checks.push(
        check(
          name,
          'unknown',
          hypothesis.baseline,
          hypothesis.current,
          `hypothesis ${hypothesis.metric} is ${hypothesis.status}`,
        ),
      )
    } else {
      checks.push(
        check(
          name,
          'unknown',
          hypothesis.baseline,
          hypothesis.current,
          `hypothesis ${hypothesis.metric} has no measured before/after guardrail values`,
        ),
      )
    }
  }
  // A scorecard's higher verified share paired with abandonment is caught by the
  // explicit overall completion check; if overall completion is unavailable it
  // stays materially unknown.
  const present = new Set(checks.map((entry) => entry.name))
  for (const name of MATERIAL_GUARDRAILS) {
    if (!present.has(name))
      checks.push(check(name, 'unknown', undefined, undefined, 'material guardrail unavailable'))
  }
  const regressed = checks.some((entry) => entry.status === 'regressed')
  const materialUnknown = MATERIAL_GUARDRAILS.some((name) =>
    checks.some((entry) => entry.name === name && entry.status === 'unknown'),
  )
  return {
    checks,
    preserved: !regressed && !materialUnknown,
    regressed,
    materialUnknown,
    associationOnly: true,
    causeEstablished: input.mechanismDemonstrated === true,
    reason: regressed
      ? 'a material quality, speed, verification, autonomy, or effectiveness guardrail regressed'
      : materialUnknown
        ? 'a material guardrail is unavailable or incomparable'
        : input.mechanismDemonstrated === true
          ? 'all material guardrails preserved with a demonstrated mechanism'
          : 'guardrails preserved, but scorecards establish association only, not causation',
  }
}

/** Gate one candidate into signal, measured, or verified with explicit reasons. */
export function qualifyCandidate(candidate: TokenomicsCandidate): QualifiedCandidate {
  const gates: string[] = []
  if (candidate.type === 'measurement-gap') {
    return { ...candidate, level: 'signal', gates: ['measurement-gap'] }
  }
  if (!Number.isFinite(candidate.observedCost) || candidate.observedCost < 0)
    gates.push('observed-cost-unknown')
  if (!Number.isFinite(candidate.currentExposure) || candidate.currentExposure < 1) {
    gates.push('no-current-exposure')
  }
  const evaluatedBaseline =
    candidate.baseline === undefined ? undefined : evaluateBaseline([candidate.baseline])
  if (candidate.baseline === undefined) gates.push('baseline-absent')
  else if (
    evaluatedBaseline === undefined ||
    candidate.baseline.unit !== candidate.unit ||
    (candidate.baseline.source === 'budget' && candidate.baseline.attainable !== true) ||
    (candidate.cacheCondition !== undefined &&
      candidate.baseline.conditions?.includes(candidate.cacheCondition) !== true)
  ) {
    gates.push('baseline-unsupported')
  }
  if (candidate.mechanismEvidence === undefined || candidate.mechanismEvidence.trim() === '') {
    gates.push('mechanism-absent')
  }
  if (candidate.verification === undefined || candidate.verification.trim() === '') {
    gates.push('verification-absent')
  }
  const required =
    candidate.claim === 'direct'
      ? TOKENOMICS_POLICY.directSamples
      : candidate.claim === 'comparative'
        ? TOKENOMICS_POLICY.comparativePerSide
        : TOKENOMICS_POLICY.statisticalPerSide
  if (candidate.independentSamples < required) gates.push('insufficient-samples')
  if (candidate.claim !== 'direct' && (candidate.baselineSamples ?? 0) < required) {
    gates.push('insufficient-baseline-samples')
  }
  if (candidate.coverage < TOKENOMICS_POLICY.coverage) gates.push('coverage')
  let estimate: { midpoint: number; uncertainty: number } | undefined
  if (candidate.supportedRange === undefined) {
    gates.push('missing-bounds')
  } else {
    if (candidate.supportedRange.lower <= 0) gates.push('lower-saving-nonpositive')
    estimate = savingEstimate(candidate.supportedRange)
    if (estimate === undefined) gates.push('missing-bounds')
    else if (estimate.uncertainty > TOKENOMICS_POLICY.uncertainty) gates.push('uncertainty')
  }
  const validBaseline = evaluatedBaseline?.baseline
  const observedSaving =
    validBaseline !== undefined &&
    validBaseline.unit === candidate.unit &&
    Number.isFinite(candidate.observedCost)
      ? candidate.observedCost - validBaseline.cost
      : undefined
  if (observedSaving !== undefined && observedSaving <= 0) {
    gates.push('nonpositive-observed-saving')
  }
  if (
    observedSaving !== undefined &&
    observedSaving > 0 &&
    candidate.supportedRange !== undefined &&
    candidate.supportedRange.lower > observedSaving
  ) {
    gates.push('saving-exceeds-observations')
  }
  if (candidate.guardrails.length === 0) {
    gates.push('material-guardrails-unavailable')
  } else {
    const names = new Set(candidate.guardrails.map((entry) => entry.name))
    for (const name of MATERIAL_GUARDRAILS) {
      if (!names.has(name)) gates.push(`material-guardrail-missing:${name}`)
    }
    for (const guardrail of candidate.guardrails) {
      if (guardrail.status === 'regressed') gates.push(`guardrail-regressed:${guardrail.name}`)
      else if (guardrail.status === 'unknown') gates.push(`guardrail-unknown:${guardrail.name}`)
    }
  }
  if (candidate.mode === 'resource' && candidate.unit.trim() === '') gates.push('unit-absent')
  if (candidate.mode !== 'resource' && candidate.currency === undefined)
    gates.push('currency-absent')
  if (candidate.type === 'optimization' && candidate.gap !== undefined)
    gates.push('material-attribution-gap')
  const baselineSupported = gates.every(
    (gate) =>
      gate !== 'baseline-absent' &&
      gate !== 'baseline-unsupported' &&
      gate !== 'no-current-exposure',
  )
  const level: EvidenceLevel =
    gates.length === 0 ? 'verified' : baselineSupported ? 'measured' : 'signal'
  return {
    ...candidate,
    level,
    gates,
    ...(estimate === undefined
      ? {}
      : { estimatedSaving: estimate.midpoint, uncertainty: estimate.uncertainty }),
  }
}

const LEVEL_ORDER: Readonly<Record<EvidenceLevel, number>> = {
  verified: 3,
  measured: 2,
  signal: 1,
}

function populationKey(candidate: TokenomicsCandidate): string {
  return [
    candidate.mode,
    candidate.unit,
    candidate.currency ?? '',
    candidate.population ?? 'default',
  ].join('\u0000')
}

export interface RankedCandidate extends QualifiedCandidate {
  readonly rank: number
  readonly conservativeSaving?: number
}

export interface ComparableRankingGroup {
  readonly key: string
  readonly mode: TokenomicsCandidate['mode']
  readonly unit: string
  readonly currency?: string
  readonly population?: string
  readonly order: readonly RankedCandidate[]
  readonly signals: readonly QualifiedCandidate[]
  readonly winner?: RankedCandidate
}

export interface RankingResult {
  readonly groups: readonly ComparableRankingGroup[]
  readonly order: readonly RankedCandidate[]
  readonly signals: readonly QualifiedCandidate[]
  readonly winner?: RankedCandidate
  readonly globalWinner?: RankedCandidate
  readonly withheldGlobalWinner: boolean
  readonly reason: string
}

/**
 * Deterministic ranking by conservative daily saving (lower bound), evidence
 * level, persistence, then stable id, strictly inside comparable populations.
 * Covered candidates keep their actual rank; incompatible material contenders
 * withhold a global winner.
 */
export function rankCandidates(
  candidates: readonly TokenomicsCandidate[],
  options: { readonly eligible?: readonly string[] } = {},
): RankingResult {
  void options
  const qualified = candidates.map((candidate) => qualifyCandidate(candidate))
  const grouped = new Map<string, QualifiedCandidate[]>()
  for (const candidate of qualified) {
    if (candidate.type === 'measurement-gap') continue
    const key = populationKey(candidate)
    const list = grouped.get(key) ?? []
    list.push(candidate)
    grouped.set(key, list)
  }
  const groups: ComparableRankingGroup[] = [...grouped.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entries]) => {
      const sample = entries[0]
      const rankable = entries
        .filter((entry) => entry.level === 'measured' || entry.level === 'verified')
        .map((entry) => ({
          ...entry,
          conservativeSaving: entry.supportedRange?.lower,
        }))
        .sort((left, right) => {
          const a = left.conservativeSaving
          const b = right.conservativeSaving
          const savingOrder =
            a === undefined && b === undefined
              ? 0
              : a === undefined
                ? 1
                : b === undefined
                  ? -1
                  : b - a
          return (
            savingOrder ||
            LEVEL_ORDER[right.level] - LEVEL_ORDER[left.level] ||
            (right.persistence ?? 0) - (left.persistence ?? 0) ||
            (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
          )
        })
        .map((entry, index) => ({ ...entry, rank: index + 1 }))
      const signals = entries
        .filter((entry) => entry.level === 'signal')
        .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      return {
        key,
        ...(sample === undefined
          ? { mode: 'resource' as const, unit: '' }
          : {
              mode: sample.mode,
              unit: sample.unit,
              ...(sample.currency === undefined ? {} : { currency: sample.currency }),
              ...(sample.population === undefined ? {} : { population: sample.population }),
            }),
        order: rankable,
        signals,
        ...(rankable[0] === undefined ? {} : { winner: rankable[0] }),
      }
    })
  const order = groups.flatMap((group) => group.order)
  const signals = groups.flatMap((group) => group.signals)
  const rankedGroups = groups.filter((group) => group.order.length > 0)
  if (rankedGroups.length === 0) {
    return {
      groups,
      order,
      signals,
      withheldGlobalWinner: true,
      reason: 'no comparable measured or verified candidate exists',
    }
  }
  if (rankedGroups.length > 1) {
    const materialGroups = rankedGroups.filter((group) =>
      group.order.some((entry) => entry.material !== false),
    )
    if (materialGroups.length === 1 && materialGroups[0]?.winner !== undefined) {
      return {
        groups,
        order,
        signals,
        winner: materialGroups[0].winner,
        globalWinner: materialGroups[0].winner,
        withheldGlobalWinner: false,
        reason:
          'only one comparable population has material contenders; the other populations are explicitly non-material context',
      }
    }
    return {
      groups,
      order,
      signals,
      withheldGlobalWinner: true,
      reason:
        'incompatible measurement populations or currencies prevent a defensible global winner',
    }
  }
  const only = rankedGroups[0]
  const winner = only?.winner
  if (winner === undefined) {
    return {
      groups,
      order,
      signals,
      withheldGlobalWinner: true,
      reason: 'no ranked winner exists in the comparable population',
    }
  }
  const excludedMaterial = qualified.some(
    (candidate) =>
      candidate.type === 'optimization' &&
      populationKey(candidate) !== only?.key &&
      candidate.material !== false &&
      candidate.currentExposure > 0 &&
      (candidate.level === 'measured' || candidate.level === 'verified'),
  )
  if (excludedMaterial) {
    return {
      groups,
      order,
      signals,
      winner,
      withheldGlobalWinner: true,
      reason: 'a material contender outside the comparable population prevents a global winner',
    }
  }
  return {
    groups,
    order,
    signals,
    winner,
    globalWinner: winner,
    withheldGlobalWinner: false,
    reason: 'one comparable population ranks deterministically by conservative daily saving',
  }
}

export interface RankedMeasurementGap extends MeasurementGap {
  readonly rank: number
  readonly comparableUnit: string
}

export function measurementGapQualifies(gap: MeasurementGap): boolean {
  return (
    gap.observedExposure > 0 &&
    Number.isFinite(gap.observedExposure) &&
    gap.currentExposure !== undefined &&
    Number.isFinite(gap.currentExposure) &&
    gap.currentExposure > 0 &&
    gap.unit.trim() !== '' &&
    gap.blockedDecision.trim() !== '' &&
    gap.missingMeasurement.trim() !== '' &&
    gap.checkedSources.length > 0 &&
    gap.acceptance.length > 0 &&
    gap.savings === 'unknown'
  )
}

/** Rank qualifying gaps by measured exposure inside each comparable unit. */
export function rankMeasurementGaps(
  gaps: readonly MeasurementGap[],
): readonly RankedMeasurementGap[] {
  const qualifying = gaps.filter(measurementGapQualifies)
  const byUnit = new Map<string, MeasurementGap[]>()
  for (const gap of qualifying) {
    const list = byUnit.get(gap.unit) ?? []
    list.push(gap)
    byUnit.set(gap.unit, list)
  }
  const out: RankedMeasurementGap[] = []
  for (const unit of [...byUnit.keys()].sort()) {
    const current = (gap: MeasurementGap): number => gap.currentExposure ?? gap.observedExposure
    const list = (byUnit.get(unit) ?? []).sort(
      (left, right) =>
        current(right) - current(left) ||
        right.observedExposure - left.observedExposure ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    )
    list.forEach((gap, index) => {
      out.push({ ...gap, comparableUnit: unit, rank: index + 1 })
    })
  }
  return out
}

export interface FindingSelection {
  readonly outcome: 'optimization' | 'measurement-gap' | 'quiet'
  readonly type?: FindingType
  readonly candidate?: QualifiedCandidate
  readonly rank?: number
  readonly reason: string
  readonly gap?: RankedMeasurementGap
  readonly gapsByUnit?: Readonly<Record<string, readonly RankedMeasurementGap[]>>
}

/** Optimization-first selection, then one qualifying measurement gap, else quiet. */
export function selectFinding(input: {
  readonly ranking: RankingResult
  readonly gaps?: readonly MeasurementGap[]
  readonly eligibleIds?: readonly string[]
}): FindingSelection {
  const eligible = input.eligibleIds === undefined ? undefined : new Set(input.eligibleIds)
  const winnerGroup =
    input.ranking.withheldGlobalWinner === true || input.ranking.globalWinner === undefined
      ? undefined
      : input.ranking.groups.find((group) =>
          group.order.some((entry) => entry.id === input.ranking.globalWinner?.id),
        )
  const optimizationOrder =
    winnerGroup !== undefined
      ? winnerGroup.order
      : input.ranking.withheldGlobalWinner === true || input.ranking.globalWinner === undefined
        ? []
        : input.ranking.order
  for (const candidate of optimizationOrder) {
    if (candidate.type !== 'optimization') continue
    if (candidate.level !== 'verified' || candidate.gates.length > 0) continue
    if (candidate.covered === true) continue
    if (eligible !== undefined && !eligible.has(candidate.id)) continue
    return {
      outcome: 'optimization',
      type: 'optimization',
      candidate,
      rank: candidate.rank,
      reason: 'highest-ranked verified optimization with satisfied guardrails',
    }
  }
  const rankedAll = rankMeasurementGaps(input.gaps ?? [])
  const ranked =
    eligible === undefined ? rankedAll : rankedAll.filter((gap) => eligible.has(gap.id))
  if (ranked.length > 0) {
    const units = [...new Set(ranked.map((gap) => gap.comparableUnit))]
    if (units.length === 1) {
      const gap = ranked[0]
      if (gap !== undefined) {
        return {
          outcome: 'measurement-gap',
          type: 'measurement-gap',
          gap,
          rank: gap.rank,
          reason:
            'no verified optimization qualifies; highest measured exposure creates a specific measurement gap',
        }
      }
    }
    const grouped: Record<string, RankedMeasurementGap[]> = {}
    for (const gap of ranked) {
      const list = grouped[gap.comparableUnit] ?? []
      list.push(gap)
      grouped[gap.comparableUnit] = list
    }
    return {
      outcome: 'quiet',
      reason:
        'qualifying measurement gaps span incompatible units; keep their separate rankings private',
      gapsByUnit: grouped,
    }
  }
  return {
    outcome: 'quiet',
    reason: 'no verified optimization or qualifying measurement gap exists for this window',
  }
}

/** Private follow-up verification: never closes an issue or grants approval. */
export function followUp(
  target: TokenomicsFollowUpTarget,
  observation: TokenomicsFollowUpObservation,
): TokenomicsFollowUp {
  const base = { autoClose: false as const, ownerApproval: false as const }
  if (
    observation.inactive === true ||
    observation.comparable !== true ||
    observation.mergedWithoutMeasurement === true ||
    observation.observedCost === undefined ||
    !Number.isFinite(observation.observedCost) ||
    observation.samples <= 0
  ) {
    return {
      ...base,
      status: 'pending',
      stopRecurrence: false,
      reason:
        'no comparable active follow-up measurement is available yet; the issue stays unchanged',
    }
  }
  if (
    (observation.mode !== undefined && observation.mode !== target.mode) ||
    (observation.unit !== undefined && observation.unit !== target.unit)
  ) {
    return {
      ...base,
      status: 'pending',
      stopRecurrence: false,
      reason:
        'follow-up measurement differs in mode, unit, route, tariff, workload, cache, or horizon',
    }
  }
  const guardrail = (observation.guardrails ?? []).find((entry) => entry.status === 'regressed')
  if (guardrail !== undefined) {
    return {
      ...base,
      status: 'regressed',
      stopRecurrence: false,
      reason: `material guardrail regressed: ${guardrail.name}`,
    }
  }
  const requiredGuardrails =
    target.guardrails !== undefined && target.guardrails.length > 0
      ? target.guardrails.map((entry) => entry.name)
      : MATERIAL_GUARDRAILS
  const observedGuardrails = observation.guardrails ?? []
  const unconfirmed = requiredGuardrails.filter(
    (name) =>
      !observedGuardrails.some((entry) => entry.name === name && entry.status === 'preserved'),
  )
  if (unconfirmed.length > 0 || observation.samples < TOKENOMICS_POLICY.directSamples) {
    return {
      ...base,
      status: 'pending',
      stopRecurrence: false,
      reason:
        unconfirmed.length > 0
          ? `required guardrails are not confirmed preserved: ${unconfirmed.join(', ')}`
          : 'insufficient independent follow-up observations; keep verification pending',
    }
  }
  if (observation.observedCost > target.baselineCost) {
    return {
      ...base,
      status: 'regressed',
      stopRecurrence: false,
      remainingLoss: observation.observedCost - target.targetCost,
      reason: 'comparable follow-up cost is worse than the recorded baseline',
    }
  }
  if (observation.observedCost > target.targetCost) {
    return {
      ...base,
      status: 'missed-target',
      stopRecurrence: false,
      remainingLoss: observation.observedCost - target.targetCost,
      reason:
        'comparable follow-up leaves a supported recoverable loss; it may enter normal ranking',
    }
  }
  return {
    ...base,
    status: 'improved',
    stopRecurrence: true,
    improvement: target.baselineCost - observation.observedCost,
    reason:
      'comparable follow-up establishes the expected saving without a material guardrail regression',
  }
}

/** Alias used by publication integration. */
export const verifyTokenomicsFollowUp = followUp

/** A labelled occurrence frequency used to keep current exposure separate from history. */
export interface ExposureFrequency {
  readonly currentOccurrences: number
  readonly historicalOccurrences: number
  readonly unit: string
  readonly windowLabel?: TokenomicsWindowLabel
}

export function currentExposureOf(frequency: ExposureFrequency): number {
  return Math.max(0, frequency.currentOccurrences)
}

export function evidenceQuality(level: EvidenceLevel): number {
  return LEVEL_ORDER[level]
}
