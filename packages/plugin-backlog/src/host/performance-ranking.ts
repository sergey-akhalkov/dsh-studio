/**
 * The performance candidate register and ranking: evidence levels, the shared
 * initial thresholds, one owner-wait comparison mode, the contender band, the
 * deterministic order, cost/ROI, and measurement-gap exposure ranking. It is a
 * pure calculation over collected evidence and writes nothing.
 */

/** The tested initial policy; a calibration change edits this one constant. */
export const RANKING_POLICY = {
  currentObservations: 1,
  directSamples: 3,
  comparativePerSide: 10,
  statisticalPerSide: 20,
  coverage: 0.8,
  uncertainty: 0.25,
  minimumQuality: 2,
  minimumCauseConfidence: 2,
} as const

export type FactorName = 'Q' | 'A' | 'S' | 'G' | 'E' | 'R' | 'F'

/** The seven ranking factors; `E`, `R`, and `F` also form the cost. */
export const FACTOR_NAMES: readonly FactorName[] = ['Q', 'A', 'S', 'G', 'E', 'R', 'F']

export type ClaimKind = 'direct' | 'comparative' | 'statistical'
export type ImpactBasis = 'confirmed' | 'estimated'
export type RankingMode = ImpactBasis | 'insufficient'
export type EvidenceLevel = 'signal' | 'measured' | 'verified'
export type FindingType = 'optimization' | 'measurement-gap'
export type BaselineSource = 'controlled' | 'comparable' | 'historical' | 'budget'

/** Higher-priority baselines first; a budget is last and must be attainable. */
export const BASELINE_PRECEDENCE: readonly BaselineSource[] = [
  'controlled',
  'comparable',
  'historical',
  'budget',
]

/** One evidence-referenced factor value: the score never travels without its source. */
export interface FactorScore {
  readonly score: 0 | 1 | 2 | 3
  readonly evidence: string
}

export type Factors = Partial<Record<FactorName, FactorScore>>

/** An attainable baseline; a budget baseline needs demonstrated attainability. */
export interface Baseline {
  readonly durationMs: number
  readonly source: BaselineSource
  readonly attainable?: boolean
  readonly conditions?: readonly string[]
}

/** Supported lower and upper impact bounds. */
export interface SupportedRange {
  readonly lowerMs: number
  readonly upperMs: number
}

/** Observed minus supported optimized consumption, in native units. */
export interface ResourceImpact {
  readonly unit: string
  readonly observed: number
  readonly optimized: number
}

/** The three independent impacts; none is folded into a blended score. */
export interface CandidateImpact {
  readonly confirmed?: SupportedRange
  readonly estimated?: SupportedRange
  readonly engineeringMs?: number
  readonly resources?: readonly ResourceImpact[]
  readonly unknown?: readonly string[]
}

/** The supported percentiles of one measured distribution. */
export interface Percentiles {
  readonly p50: number
  readonly p90: number
  readonly p95: number
}

/** One candidate as the collection sources report it, before gating. */
export interface Candidate {
  readonly id: string
  readonly type: FindingType
  readonly component: string
  readonly lossClass: string
  readonly mechanism: string
  readonly claim: ClaimKind
  readonly occurrences: number
  readonly samples: number
  readonly baselineSamples?: number
  readonly tasks: readonly string[]
  readonly sources: readonly string[]
  readonly percentiles?: Percentiles
  readonly measuredExcessMs?: number
  readonly baseline?: Baseline
  readonly impact?: CandidateImpact
  readonly factors: Factors
  readonly coverage?: number
  readonly refs: readonly string[]
  readonly verification?: string
  readonly sharedMechanisms?: readonly string[]
  readonly gap?: MeasurementGap
}

/** One register row: the candidate, its level, and why it is not higher. */
export interface CandidateEntry {
  readonly candidate: Candidate
  readonly level: EvidenceLevel
  readonly gate: readonly string[]
  readonly cost?: number
  readonly representative: boolean
  readonly sharedWith: readonly string[]
}

/** A row ordered by the selected owner basis, with its supporting ROI values. */
export interface RankedEntry extends CandidateEntry {
  readonly owner?: SupportedRange
  readonly ownerRoi?: number
  readonly engineeringRoi?: number
}

/** The register's selection result for one window. */
export interface Ranking {
  readonly mode: RankingMode
  readonly band: readonly string[]
  readonly order: readonly RankedEntry[]
  readonly throughput: readonly RankedEntry[]
  readonly winner?: RankedEntry
  readonly throughputWinner?: RankedEntry
}

/** Coverage of one measurement gap, by duration share or by event count. */
export interface GapCoverage {
  readonly kind: 'duration' | 'count'
  readonly value: number
}

/** One measurement gap; its exposure is observed cost, never recoverable time. */
export interface MeasurementGap {
  readonly id: string
  readonly exposureMs: number
  readonly coverage?: GapCoverage
  readonly knownDurationsMs?: number
  readonly blockedDecision: string
  readonly missingMeasurement: string
  readonly checkedSources: readonly string[]
  readonly acceptance: readonly string[]
}

export interface RankedMeasurementGap {
  readonly id: string
  readonly unmeasuredExposureMs: number
  readonly basis: 'duration-weighted' | 'count-known-durations'
}

function compareText(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** Descending with an unsupplied value after every supplied value. */
function compareKnownDescending(a: number | undefined, b: number | undefined): number {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  return b - a
}

/** Ascending with an unsupplied value after every supplied value. */
function compareKnownAscending(a: number | undefined, b: number | undefined): number {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  return a - b
}

function factorScore(candidate: Candidate, name: FactorName): number | undefined {
  return candidate.factors[name]?.score
}

/** The supported owner impact in one mode, or undefined when ungrounded. */
export function ownerRange(candidate: Candidate, basis: ImpactBasis): SupportedRange | undefined {
  return candidate.impact?.[basis]
}

/** The strongest available owner bounds, confirmed before estimated. */
export function primaryRange(candidate: Candidate): SupportedRange | undefined {
  return candidate.impact?.confirmed ?? candidate.impact?.estimated
}

/** The formula's two values, or undefined when the denominator is not positive. */
export function estimateImpact(
  range: SupportedRange,
): { readonly estimateMs: number; readonly uncertainty: number } | undefined {
  const denominator = range.upperMs + range.lowerMs
  if (denominator <= 0) return undefined
  return {
    estimateMs: denominator / 2,
    uncertainty: (range.upperMs - range.lowerMs) / denominator,
  }
}

/** A budget baseline ranks only with demonstrated attainability. */
export function baselineSupported(baseline: Baseline): boolean {
  if (!(baseline.durationMs > 0)) return false
  return baseline.source !== 'budget' || baseline.attainable === true
}

/** The highest-precedence supported baseline. */
export function selectBaseline(baselines: readonly Baseline[]): Baseline | undefined {
  const indexOf = (source: BaselineSource): number => BASELINE_PRECEDENCE.indexOf(source)
  return baselines
    .filter((baseline) => baselineSupported(baseline))
    .sort((a, b) => indexOf(a.source) - indexOf(b.source))[0]
}

/** `(E + 1) * (R + F + 1)`, or undefined when any cost factor is unsupplied. */
export function costOf(candidate: Candidate): number | undefined {
  const E = factorScore(candidate, 'E')
  const R = factorScore(candidate, 'R')
  const F = factorScore(candidate, 'F')
  if (E === undefined || R === undefined || F === undefined) return undefined
  return (E + 1) * (R + F + 1)
}

function requiredSamples(claim: ClaimKind): number {
  if (claim === 'direct') return RANKING_POLICY.directSamples
  if (claim === 'comparative') return RANKING_POLICY.comparativePerSide
  return RANKING_POLICY.statisticalPerSide
}

/** Gate one candidate into the register; the gate list explains every demotion. */
export function evaluateCandidate(candidate: Candidate): CandidateEntry {
  const shared = { candidate, representative: true, sharedWith: [] as readonly string[] }
  if (candidate.type === 'measurement-gap') {
    return { ...shared, level: 'signal', gate: ['measurement-gap'] }
  }
  const cost = costOf(candidate)
  const withCost = cost === undefined ? shared : { ...shared, cost }
  const gate: string[] = []
  if (candidate.impact === undefined) gate.push('impact-absent')
  if (candidate.baseline === undefined) gate.push('baseline-absent')
  else if (!baselineSupported(candidate.baseline)) gate.push('baseline-unsupported')
  if (candidate.occurrences < RANKING_POLICY.currentObservations)
    gate.push('no-current-observation')
  if (candidate.samples < requiredSamples(candidate.claim)) gate.push('insufficient-samples')
  if (
    candidate.claim !== 'direct' &&
    (candidate.baselineSamples ?? 0) < requiredSamples(candidate.claim)
  ) {
    gate.push('insufficient-baseline-samples')
  }
  if (gate.length > 0) return { ...withCost, level: 'signal', gate }

  const range = primaryRange(candidate)
  if (range === undefined) gate.push('owner-unmeasured')
  const estimate = range === undefined ? undefined : estimateImpact(range)
  if ((candidate.coverage ?? 0) < RANKING_POLICY.coverage) gate.push('coverage')
  if (estimate === undefined || estimate.uncertainty > RANKING_POLICY.uncertainty) {
    gate.push('uncertainty')
  }
  if ((factorScore(candidate, 'Q') ?? 0) < RANKING_POLICY.minimumQuality) gate.push('quality')
  if ((factorScore(candidate, 'A') ?? 0) < RANKING_POLICY.minimumCauseConfidence) {
    gate.push('cause-confidence')
  }
  if (candidate.verification === undefined) gate.push('verification')
  if ((range?.upperMs ?? 0) <= 0) gate.push('no-positive-impact')
  return { ...withCost, level: gate.length === 0 ? 'verified' : 'measured', gate }
}

/** The register: every candidate gated, with shared causes counted once. */
export function register(candidates: readonly Candidate[]): readonly CandidateEntry[] {
  const entries = candidates.map(evaluateCandidate)
  const groups = new Map<string, CandidateEntry[]>()
  for (const entry of entries) {
    if (entry.candidate.type !== 'optimization') continue
    const key = `${entry.candidate.component}\u0000${entry.candidate.mechanism}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [entry])
    else group.push(entry)
  }
  const replaced = new Map<string, CandidateEntry>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const levelOrder = (entry: CandidateEntry): number =>
      entry.level === 'verified' ? 0 : entry.level === 'measured' ? 1 : 2
    const ordered = [...group].sort((a, b) => {
      const ownerA = primaryRange(a.candidate)
      const ownerB = primaryRange(b.candidate)
      return (
        levelOrder(a) - levelOrder(b) ||
        compareKnownDescending(ownerA?.lowerMs, ownerB?.lowerMs) ||
        compareKnownDescending(ownerA?.upperMs, ownerB?.upperMs) ||
        compareKnownDescending(
          a.candidate.impact?.engineeringMs,
          b.candidate.impact?.engineeringMs,
        ) ||
        compareText(a.candidate.id, b.candidate.id)
      )
    })
    const representative = ordered[0]
    if (representative === undefined) continue
    const others = ordered.slice(1)
    const ids = others.map((entry) => entry.candidate.id)
    replaced.set(representative.candidate.id, { ...representative, sharedWith: ids })
    for (const entry of others) {
      replaced.set(entry.candidate.id, {
        ...entry,
        representative: false,
        gate: [...entry.gate, 'shared-cause'],
        sharedWith: [representative.candidate.id],
      })
    }
  }
  return entries.map((entry) => replaced.get(entry.candidate.id) ?? entry)
}

function rankable(entry: CandidateEntry): boolean {
  return entry.representative && (entry.level === 'measured' || entry.level === 'verified')
}

/** The whole comparison's owner basis: one mode, never mixed. */
export function selectRankingMode(entries: readonly CandidateEntry[]): RankingMode {
  const contenders = entries.filter(
    (entry) => rankable(entry) && primaryRange(entry.candidate) !== undefined,
  )
  if (contenders.length === 0) return 'insufficient'
  if (contenders.every((entry) => entry.candidate.impact?.confirmed !== undefined)) {
    return 'confirmed'
  }
  if (contenders.every((entry) => entry.candidate.impact?.estimated !== undefined)) {
    return 'estimated'
  }
  return 'insufficient'
}

/** The owner order's transitive criteria; the identity makes ties reproducible. */
function compareBasis(a: RankedEntry, b: RankedEntry): number {
  return (
    compareKnownDescending(a.owner?.lowerMs, b.owner?.lowerMs) ||
    compareKnownDescending(a.candidate.impact?.engineeringMs, b.candidate.impact?.engineeringMs) ||
    compareKnownDescending(factorScore(a.candidate, 'Q'), factorScore(b.candidate, 'Q')) ||
    compareKnownDescending(factorScore(a.candidate, 'S'), factorScore(b.candidate, 'S')) ||
    compareKnownDescending(factorScore(a.candidate, 'G'), factorScore(b.candidate, 'G')) ||
    compareKnownAscending(a.cost, b.cost) ||
    compareText(a.candidate.id, b.candidate.id)
  )
}

function ranked(entry: CandidateEntry, basis: ImpactBasis): RankedEntry {
  const owner = ownerRange(entry.candidate, basis)
  const estimate = owner === undefined ? undefined : estimateImpact(owner)
  const engineering = entry.candidate.impact?.engineeringMs
  return {
    ...entry,
    ...(owner === undefined ? {} : { owner }),
    ...(estimate === undefined || entry.cost === undefined
      ? {}
      : { ownerRoi: estimate.estimateMs / entry.cost }),
    ...(engineering === undefined || entry.cost === undefined
      ? {}
      : { engineeringRoi: engineering / entry.cost }),
  }
}

/** Order the register: the band winner by owner impact, plus a throughput order. */
export function rankCandidates(entries: readonly CandidateEntry[]): Ranking {
  const eligible = entries.filter(rankable)
  const mode = selectRankingMode(eligible)
  const measured =
    mode === 'insufficient'
      ? []
      : eligible
          .map((entry) => ({ entry, owner: ownerRange(entry.candidate, mode) }))
          .filter(
            (measuredEntry): measuredEntry is { entry: CandidateEntry; owner: SupportedRange } =>
              measuredEntry.owner !== undefined,
          )
  const maxLower =
    measured.length === 0
      ? undefined
      : Math.max(...measured.map((measuredEntry) => measuredEntry.owner.lowerMs))
  const bandEntries = measured
    .filter((measuredEntry) => measuredEntry.owner.upperMs >= (maxLower ?? 0))
    .map((measuredEntry) => measuredEntry.entry)
  const order =
    mode === 'insufficient'
      ? []
      : bandEntries
          .map((entry) => ranked(entry, mode))
          .filter((entry) => entry.owner !== undefined)
          .sort(compareBasis)
  const throughput = entries
    .filter((entry) => rankable(entry) && entry.candidate.impact?.engineeringMs !== undefined)
    .map((entry) => ranked(entry, mode === 'insufficient' ? 'estimated' : mode))
    .sort((a, b) => {
      const engineeringA = a.candidate.impact?.engineeringMs ?? 0
      const engineeringB = b.candidate.impact?.engineeringMs ?? 0
      return (
        compareKnownDescending(engineeringA, engineeringB) ||
        compareKnownDescending(a.owner?.lowerMs, b.owner?.lowerMs) ||
        compareKnownDescending(factorScore(a.candidate, 'Q'), factorScore(b.candidate, 'Q')) ||
        compareKnownDescending(factorScore(a.candidate, 'S'), factorScore(b.candidate, 'S')) ||
        compareKnownDescending(factorScore(a.candidate, 'G'), factorScore(b.candidate, 'G')) ||
        compareKnownAscending(a.cost, b.cost) ||
        compareText(a.candidate.id, b.candidate.id)
      )
    })
  return {
    mode,
    band: order.map((entry) => entry.candidate.id),
    order,
    throughput,
    ...(order[0] === undefined ? {} : { winner: order[0] }),
    ...(throughput[0] === undefined ? {} : { throughputWinner: throughput[0] }),
  }
}

/** A gap needs observed cost, the missing measurement, and a bounded check. */
export function measurementGapQualifies(gap: MeasurementGap): boolean {
  return (
    gap.exposureMs > 0 &&
    gap.blockedDecision.trim() !== '' &&
    gap.missingMeasurement.trim() !== '' &&
    gap.checkedSources.length > 0 &&
    gap.acceptance.length > 0
  )
}

/** Unobserved exposure in observed-cost units; never recoverable time. */
export function unmeasuredExposure(gap: MeasurementGap): RankedMeasurementGap {
  if (gap.coverage?.kind === 'duration') {
    const covered = Math.min(1, Math.max(0, gap.coverage.value))
    return {
      id: gap.id,
      unmeasuredExposureMs: gap.exposureMs * (1 - covered),
      basis: 'duration-weighted',
    }
  }
  return {
    id: gap.id,
    unmeasuredExposureMs: gap.knownDurationsMs ?? 0,
    basis: 'count-known-durations',
  }
}

/** Rank only qualifying gaps, by observed unmeasured exposure, deterministically. */
export function rankMeasurementGaps(
  gaps: readonly MeasurementGap[],
): readonly RankedMeasurementGap[] {
  return gaps
    .filter(
      (gap) =>
        measurementGapQualifies(gap) &&
        (gap.coverage?.kind === 'duration' || gap.knownDurationsMs !== undefined),
    )
    .map(unmeasuredExposure)
    .sort(
      (a, b) =>
        compareKnownDescending(a.unmeasuredExposureMs, b.unmeasuredExposureMs) ||
        compareText(a.id, b.id),
    )
}
