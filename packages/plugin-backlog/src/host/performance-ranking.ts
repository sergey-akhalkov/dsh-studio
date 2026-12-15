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

import {
  BASELINE_PRECEDENCE,
  type Baseline,
  type BaselineSource,
  type Candidate,
  type CandidateEntry,
  type ClaimKind,
  type FactorName,
  type ImpactBasis,
  type MeasurementGap,
  type RankedEntry,
  type RankedMeasurementGap,
  type Ranking,
  type RankingMode,
  SUBSTANTIVE_GAP_MS,
  type SupportedRange,
} from './performance-contract.js'

export type {
  Baseline,
  BaselineSource,
  Candidate,
  CandidateEntry,
  CandidateImpact,
  ClaimKind,
  EvidenceLevel,
  FactorName,
  FactorScore,
  Factors,
  FindingType,
  GapCoverage,
  ImpactBasis,
  MeasurementGap,
  Percentiles,
  RankedEntry,
  RankedMeasurementGap,
  Ranking,
  RankingMode,
  ResourceImpact,
  SupportedRange,
} from './performance-contract.js'
export { BASELINE_PRECEDENCE, FACTOR_NAMES } from './performance-contract.js'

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
  const factor = candidate.factors[name]
  if (factor === undefined || factor.evidence.trim() === '') return undefined
  return factor.score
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
  if (candidate.type === 'optimization') {
    const engineering = candidate.impact?.engineeringMs
    const unknownEngineering = (candidate.impact?.unknown ?? []).some(
      (reason) =>
        reason.startsWith('task:') ||
        reason === 'dependency-graph-unsupported' ||
        reason === 'engineering-impact-unsupported',
    )
    if (unknownEngineering || (engineering !== undefined && engineering <= 0)) {
      gate.push('critical-path-unproven')
    }
  }
  if (
    (candidate.impact?.unknown ?? []).some(
      (reason) => reason === 'interval-conflict' || reason === 'acceptance-conflict',
    )
  ) {
    gate.push('criteria-conflict')
  }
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

function supportedBounds(candidate: Candidate): {
  readonly lower?: number
  readonly upper?: number
} {
  const ranges = [candidate.impact?.confirmed, candidate.impact?.estimated].filter(
    (range): range is SupportedRange => range !== undefined,
  )
  if (ranges.length === 0) return {}
  return {
    lower: Math.min(...ranges.map((range) => range.lowerMs)),
    upper: Math.max(...ranges.map((range) => range.upperMs)),
  }
}

/** The whole comparison's owner basis: one mode over the material contenders only. */
export function selectRankingMode(entries: readonly CandidateEntry[]): RankingMode {
  const contenders = entries
    .filter(rankable)
    .map((entry) => ({ entry, bounds: supportedBounds(entry.candidate) }))
    .filter((entry) => entry.bounds.upper !== undefined)
  if (contenders.length === 0) return 'insufficient'
  const maxLower = Math.max(...contenders.map((entry) => entry.bounds.lower ?? 0))
  const material = contenders.filter((entry) => (entry.bounds.upper ?? 0) >= maxLower)
  if (material.every((entry) => entry.entry.candidate.impact?.confirmed !== undefined)) {
    return 'confirmed'
  }
  if (material.every((entry) => entry.entry.candidate.impact?.estimated !== undefined)) {
    return 'estimated'
  }
  return 'insufficient'
}

const MODE_GATES: ReadonlySet<string> = new Set([
  'owner-unmeasured',
  'uncertainty',
  'no-positive-impact',
])

/** Recompute the publication gates against the mode actually selected for the comparison. */
export function gateForMode(entry: CandidateEntry, mode: RankingMode): CandidateEntry {
  if (mode === 'insufficient' || entry.candidate.type === 'measurement-gap') return entry
  if (entry.gate.some((reason) => !MODE_GATES.has(reason))) return entry
  const range = ownerRange(entry.candidate, mode)
  const gate: string[] = []
  if (range === undefined) gate.push('owner-unmeasured')
  const estimate = range === undefined ? undefined : estimateImpact(range)
  if (estimate === undefined || estimate.uncertainty > RANKING_POLICY.uncertainty) {
    gate.push('uncertainty')
  }
  if ((range?.upperMs ?? 0) <= 0) gate.push('no-positive-impact')
  return { ...entry, level: gate.length === 0 ? 'verified' : 'measured', gate }
}

/** Apply one comparison mode's gates to the whole register. */
export function applyModeGates(
  entries: readonly CandidateEntry[],
  mode: RankingMode,
): readonly CandidateEntry[] {
  return entries.map((entry) => gateForMode(entry, mode))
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
  const effective = entries.map((entry) => gateForMode(entry, mode))
  const measured =
    mode === 'insufficient'
      ? []
      : effective
          .filter(rankable)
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
  const bandIds = new Set(order.map((entry) => entry.candidate.id))
  const allRanked =
    mode === 'insufficient'
      ? []
      : effective
          .filter(rankable)
          .map((entry) => ranked(entry, mode))
          .sort(compareBasis)
  const fullOrder = [...order, ...allRanked.filter((entry) => !bandIds.has(entry.candidate.id))]
  const throughput = effective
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
    fullOrder,
    throughput,
    ...(order[0] === undefined ? {} : { winner: order[0] }),
    ...(throughput[0] === undefined ? {} : { throughputWinner: throughput[0] }),
  }
}

/** A gap needs observed cost, the missing measurement, and a bounded check. */
export function measurementGapQualifies(gap: MeasurementGap): boolean {
  const nonBlank = (values: readonly string[]): boolean =>
    values.length > 0 && values.every((value) => value.trim() !== '')
  return (
    gap.exposureMs >= SUBSTANTIVE_GAP_MS &&
    gap.blockedDecision.trim() !== '' &&
    gap.missingMeasurement.trim() !== '' &&
    nonBlank(gap.checkedSources) &&
    nonBlank(gap.acceptance)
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
