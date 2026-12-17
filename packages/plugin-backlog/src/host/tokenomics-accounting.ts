import {
  type MeasurementMode,
  type Observed,
  type SupportedRange,
  TOKENOMICS_DAY_MS,
  TOKENOMICS_POLICY,
  type TokenomicsUsageTotals,
  type UsageComponents,
} from './tokenomics-contract.js'
import { parseIsoTimestamp, type TariffEntry } from './tokenomics-tariffs.js'

/**
 * Deterministic tokenomics arithmetic. Missing, invalid, and explicit zero
 * quantities stay distinct; incompatible units or currencies are preserved
 * separately and never blended into one total.
 */

export type ComponentCostResult =
  | {
      readonly ok: true
      readonly cost: number
      readonly currency?: string
      readonly contributions: {
        readonly input: number
        readonly cacheRead: number
        readonly cacheWrite: number
        readonly output: number
      }
    }
  | { readonly ok: false; readonly reason: string; readonly missing?: readonly string[] }

type TariffRateFields = Pick<
  TariffEntry,
  | 'inputPerMillion'
  | 'cacheReadPerMillion'
  | 'cacheWritePerMillion'
  | 'outputPerMillion'
  | 'currency'
>

function rateOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * `(I*Pi + R*Pr + W*Pw + O*Po) / 1e6`. `totalTokens` is never an input; a zero
 * component contributes zero even without a price, while an absent/invalid
 * component or a positive component without a valid price makes the whole
 * estimate unknown.
 */
export function estimateComponentCost(
  usage: UsageComponents,
  tariff: TariffRateFields,
): ComponentCostResult {
  if (usage === undefined || usage === null || typeof usage !== 'object') {
    return { ok: false, reason: 'usage is absent', missing: ['usage:absent'] }
  }
  const components: ReadonlyArray<{
    readonly name: keyof Pick<
      UsageComponents,
      'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens'
    >
    readonly price?: number
    readonly label: string
  }> = [
    { name: 'inputTokens', price: tariff.inputPerMillion, label: 'input' },
    { name: 'cacheReadTokens', price: tariff.cacheReadPerMillion, label: 'cacheRead' },
    { name: 'cacheWriteTokens', price: tariff.cacheWritePerMillion, label: 'cacheWrite' },
    { name: 'outputTokens', price: tariff.outputPerMillion, label: 'output' },
  ]
  const missing: string[] = []
  const values: Record<string, number> = {}
  for (const component of components) {
    const observed: Observed<number> = usage[component.name]
    if (observed.status === 'absent') {
      missing.push(`${component.name}:absent`)
      continue
    }
    if (observed.status === 'invalid') {
      missing.push(`${component.name}:invalid`)
      continue
    }
    const quantity = observed.value
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) {
      missing.push(`${component.name}:invalid`)
      continue
    }
    if (quantity === 0) {
      values[component.label] = 0
      continue
    }
    const price = rateOf(component.price)
    if (price === undefined) {
      missing.push(`${component.name}:price`)
      continue
    }
    values[component.label] = (quantity * price) / 1_000_000
  }
  if (missing.length > 0) {
    return { ok: false, reason: 'usage or price is unknown', missing }
  }
  const contributions = {
    input: values.input ?? 0,
    cacheRead: values.cacheRead ?? 0,
    cacheWrite: values.cacheWrite ?? 0,
    output: values.output ?? 0,
  }
  return {
    ok: true,
    cost:
      contributions.input +
      contributions.cacheRead +
      contributions.cacheWrite +
      contributions.output,
    ...(tariff.currency === undefined ? {} : { currency: tariff.currency }),
    contributions,
  }
}

export interface BilledCharge {
  readonly amount: number
  readonly currency: string
  readonly population?: string
  readonly unit?: string
  readonly attributable?: boolean
  readonly confirmed?: boolean
  readonly additional?: boolean
  readonly subscription?: boolean
  readonly refs?: readonly string[]
}

export interface EstimatedAmount {
  readonly amount?: number
  readonly currency?: string
  readonly population?: string
  readonly complete?: boolean
  readonly reason?: string
  readonly calculation?: ComponentCostResult
}

export interface ResourceAmount {
  readonly amount: number
  readonly unit: string
  readonly population?: string
  readonly currency?: string
  readonly quotaUnit?: string
  readonly kind?: 'resource' | 'quota' | 'tokens'
  readonly additional?: boolean
}

export interface AccountingEntry {
  readonly mode: MeasurementMode
  readonly unit: string
  readonly currency?: string
  readonly population: string
  readonly amount?: number
  readonly status: 'supported' | 'unknown'
  readonly reason?: string
  readonly additional?: boolean
  readonly allocation?: boolean
  readonly quotaUnit?: string
}

export interface AccountModesResult {
  readonly mode: MeasurementMode | 'unknown'
  readonly entries: readonly AccountingEntry[]
  readonly totals: readonly {
    readonly population: string
    readonly mode: MeasurementMode
    readonly unit: string
    readonly currency?: string
    readonly amount: number
    readonly quotaUnit?: string
  }[]
  readonly unknown: readonly string[]
  readonly compatible: boolean
}

/**
 * Apply `billed > estimated`, keep native resource consumption beside monetary
 * values, and preserve incompatible currencies, populations, and quota units
 * as separate totals with no fabricated global sum.
 */
export function accountModes(input: {
  readonly billed?: readonly BilledCharge[]
  readonly estimated?: readonly EstimatedAmount[]
  readonly resource?: readonly ResourceAmount[]
}): AccountModesResult {
  const entries: AccountingEntry[] = []
  const unknown: string[] = []
  const billedByPopulation = new Map<string, BilledCharge[]>()
  for (const charge of input.billed ?? []) {
    if (
      charge.attributable !== true ||
      charge.confirmed !== true ||
      !Number.isFinite(charge.amount) ||
      charge.amount < 0 ||
      charge.currency.trim() === ''
    ) {
      unknown.push('unconfirmed-or-invalid-billed-charge')
      continue
    }
    const population = charge.population ?? 'default'
    const list = billedByPopulation.get(population) ?? []
    list.push(charge)
    billedByPopulation.set(population, list)
    entries.push({
      mode: 'billed',
      unit: charge.unit ?? 'currency',
      currency: charge.currency,
      population,
      amount: charge.amount,
      status: 'supported',
      ...(charge.additional === true ? { additional: true } : {}),
    })
  }
  for (const estimate of input.estimated ?? []) {
    const population = estimate.population ?? 'default'
    if ((billedByPopulation.get(population)?.length ?? 0) > 0) {
      // A confirmed charge for the same population takes precedence; its estimate is not added twice.
      continue
    }
    const calculation = estimate.calculation
    const calculatedCost = calculation?.ok === true ? calculation.cost : undefined
    const amount = estimate.complete === false ? undefined : (estimate.amount ?? calculatedCost)
    const currency =
      estimate.currency ?? (calculation?.ok === true ? calculation.currency : undefined)
    if (amount === undefined || !Number.isFinite(amount) || amount < 0) {
      unknown.push('estimate-unknown')
      entries.push({
        mode: 'estimated',
        unit: 'currency',
        ...(currency === undefined ? {} : { currency }),
        population,
        status: 'unknown',
        reason:
          estimate.reason ??
          (calculation?.ok === false ? calculation.reason : undefined) ??
          'incomplete pricing',
      })
      continue
    }
    entries.push({
      mode: 'estimated',
      unit: 'currency',
      ...(currency === undefined ? {} : { currency }),
      population,
      amount,
      status: 'supported',
    })
  }
  for (const resource of input.resource ?? []) {
    const population = resource.population ?? 'default'
    const valid =
      Number.isFinite(resource.amount) && resource.amount >= 0 && resource.unit.trim() !== ''
    if (!valid) {
      unknown.push('invalid-resource-measurement')
      entries.push({
        mode: 'resource',
        unit: resource.unit || 'unknown',
        population,
        status: 'unknown',
        reason: 'invalid native resource value',
      })
      continue
    }
    if (
      resource.quotaUnit !== undefined &&
      resource.currency !== undefined &&
      resource.quotaUnit !== resource.currency &&
      resource.kind === 'quota'
    ) {
      // Quota and monetary units coexist but are never the same unit.
    }
    entries.push({
      mode: 'resource',
      unit: resource.unit,
      population,
      amount: resource.amount,
      status: 'supported',
      ...(resource.additional === true ? { additional: true } : {}),
      ...(resource.quotaUnit === undefined ? {} : { quotaUnit: resource.quotaUnit }),
    })
  }
  const totalsMap = new Map<
    string,
    {
      population: string
      mode: MeasurementMode
      unit: string
      currency?: string
      amount: number
      quotaUnit?: string
    }
  >()
  for (const entry of entries) {
    if (entry.status !== 'supported' || entry.amount === undefined) continue
    const key = `${entry.population}\u0000${entry.mode}\u0000${entry.unit}\u0000${entry.currency ?? ''}\u0000${entry.quotaUnit ?? ''}\u0000${entry.additional === true ? 'additional' : 'base'}`
    const existing = totalsMap.get(key)
    if (existing === undefined) {
      totalsMap.set(key, {
        population: entry.population,
        mode: entry.mode,
        unit: entry.unit,
        ...(entry.currency === undefined ? {} : { currency: entry.currency }),
        ...(entry.quotaUnit === undefined ? {} : { quotaUnit: entry.quotaUnit }),
        amount: entry.amount,
      })
    } else {
      totalsMap.set(key, { ...existing, amount: existing.amount + entry.amount })
    }
  }
  const totals = [...totalsMap.values()].sort(
    (a, b) =>
      a.population.localeCompare(b.population) ||
      a.mode.localeCompare(b.mode) ||
      a.unit.localeCompare(b.unit) ||
      (a.currency ?? '').localeCompare(b.currency ?? ''),
  )
  const monetaryCurrencies = new Set(
    entries
      .filter(
        (entry) =>
          entry.status === 'supported' && entry.mode !== 'resource' && entry.currency !== undefined,
      )
      .map((entry) => entry.currency),
  )
  const compatible =
    monetaryCurrencies.size <= 1 &&
    new Set(
      entries
        .filter((entry) => entry.status === 'supported' && entry.quotaUnit !== undefined)
        .map((entry) => entry.quotaUnit),
    ).size <= 1 &&
    !entries.some(
      (entry) =>
        entry.mode === 'estimated' && entry.status === 'supported' && entry.currency === undefined,
    )
  const modes = new Set(
    entries.filter((entry) => entry.status === 'supported').map((entry) => entry.mode),
  )
  const mode: MeasurementMode | 'unknown' = modes.has('billed')
    ? 'billed'
    : modes.has('estimated')
      ? 'estimated'
      : modes.has('resource')
        ? 'resource'
        : 'unknown'
  return { mode, entries, totals, unknown, compatible }
}

export interface SubscriptionAllocationInput {
  readonly subscriptionAmount?: number
  readonly currency?: string
  readonly allocationBasis?: string
  readonly billingPeriodFrom?: string
  readonly billingPeriodTo?: string
  readonly billingPeriodQuotaUnits?: number
  readonly taskQuotaUnits?: number
  /** Basis of the task quota observation; must equal allocationBasis. */
  readonly taskBasis?: string
  /** Unit of the task quota observation; must equal quotaUnit when both are supplied. */
  readonly taskUnit?: string
  readonly quotaUnit?: string
  /** Period over which the task and full billing-period consumption were confirmed. */
  readonly observedPeriodFrom?: string
  readonly observedPeriodTo?: string
  /** Optional explicit period completeness flag; the interval must still cover the billing period. */
  readonly billingPeriodComplete?: boolean
}

export type SubscriptionAllocationResult =
  | {
      readonly ok: true
      readonly allocatedCost: number
      readonly currency?: string
      readonly basis: string
      readonly isAllocation: true
      readonly confirmedPaymentSaving: false
      readonly formula: 'SubscriptionAmount*TaskQuotaUnits/BillingPeriodQuotaUnits'
    }
  | { readonly ok: false; readonly reason: string }

function parsedTime(value: string | undefined): number | undefined {
  return parseIsoTimestamp(value)
}

/**
 * Allocate a share of a fixed subscription expense. Requires the amount, basis,
 * complete billing period, positive period denominator, and compatible task
 * basis. Never represents quota reduction as a confirmed payment saving.
 */
export function allocateSubscription(
  input: SubscriptionAllocationInput,
): SubscriptionAllocationResult {
  if (
    input.subscriptionAmount === undefined ||
    typeof input.subscriptionAmount !== 'number' ||
    !Number.isFinite(input.subscriptionAmount) ||
    input.subscriptionAmount < 0
  ) {
    return { ok: false, reason: 'missing-or-invalid-subscription-amount' }
  }
  if (input.allocationBasis === undefined || input.allocationBasis.trim() === '') {
    return { ok: false, reason: 'missing-allocation-basis' }
  }
  const periodFrom = parsedTime(input.billingPeriodFrom)
  const periodTo = parsedTime(input.billingPeriodTo)
  if (periodFrom === undefined || periodTo === undefined || periodTo <= periodFrom) {
    return { ok: false, reason: 'missing-or-invalid-billing-period' }
  }
  if (input.billingPeriodComplete === false) {
    return { ok: false, reason: 'incomplete-billing-period' }
  }
  const observedFrom = parsedTime(input.observedPeriodFrom)
  const observedTo = parsedTime(input.observedPeriodTo)
  if (observedFrom === undefined || observedTo === undefined) {
    return { ok: false, reason: 'incomplete-billing-period' }
  }
  if (observedFrom > periodFrom || observedTo < periodTo) {
    return { ok: false, reason: 'incomplete-billing-period' }
  }
  if (
    input.billingPeriodQuotaUnits === undefined ||
    typeof input.billingPeriodQuotaUnits !== 'number' ||
    !Number.isFinite(input.billingPeriodQuotaUnits) ||
    input.billingPeriodQuotaUnits <= 0
  ) {
    return { ok: false, reason: 'missing-or-zero-denominator' }
  }
  if (
    input.taskQuotaUnits === undefined ||
    typeof input.taskQuotaUnits !== 'number' ||
    !Number.isFinite(input.taskQuotaUnits) ||
    input.taskQuotaUnits < 0
  ) {
    return { ok: false, reason: 'missing-or-invalid-task-quota' }
  }
  if (input.taskBasis === undefined || input.taskBasis !== input.allocationBasis) {
    return { ok: false, reason: 'incompatible-allocation-basis' }
  }
  if (
    input.quotaUnit !== undefined &&
    (input.taskUnit === undefined || input.taskUnit !== input.quotaUnit)
  ) {
    return { ok: false, reason: 'incompatible-allocation-units' }
  }
  if (
    input.taskUnit !== undefined &&
    input.quotaUnit !== undefined &&
    input.taskUnit !== input.quotaUnit
  ) {
    return { ok: false, reason: 'incompatible-allocation-units' }
  }
  return {
    ok: true,
    allocatedCost:
      (input.subscriptionAmount * input.taskQuotaUnits) / input.billingPeriodQuotaUnits,
    ...(input.currency === undefined ? {} : { currency: input.currency }),
    basis: input.allocationBasis,
    isAllocation: true,
    confirmedPaymentSaving: false,
    formula: 'SubscriptionAmount*TaskQuotaUnits/BillingPeriodQuotaUnits',
  }
}

export interface ContributionUsage {
  readonly inputTokens?: number | Observed<number>
  readonly cacheReadTokens?: number | Observed<number>
  readonly cacheWriteTokens?: number | Observed<number>
  readonly outputTokens?: number | Observed<number>
}

export interface ExactlyOnceAttempt {
  readonly id: string
  readonly kind?: 'independent-delta' | 'cumulative' | 'already-represented' | 'ambiguous'
  readonly usage?: ContributionUsage
  readonly cost?: number
  readonly currency?: string
  readonly unit?: string
  readonly episodeId?: string
  readonly sessionId?: string
  readonly outsideEpisode?: boolean
  readonly unlinked?: boolean
  readonly representedBy?: string
}

export interface ExactlyOnceChild {
  readonly sessionId: string
  readonly parentSession?: string
  readonly episodeId?: string
  readonly attributed?: boolean
  readonly alreadyIncluded?: boolean
  readonly cost?: number
  readonly currency?: string
  readonly unit?: string
  readonly usage?: ContributionUsage
  readonly inheritedUsage?: ContributionUsage
  readonly inheritedEventCount?: number
  readonly attempts?: readonly ExactlyOnceAttempt[]
}

export interface AccountingBucket {
  readonly count: number
  readonly usage: {
    readonly inputTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly outputTokens: number
  }
  readonly costByUnit: Readonly<Record<string, number>>
  readonly ids: readonly string[]
}

export interface ExactlyOnceResult {
  readonly attributed: AccountingBucket
  readonly unresolved: AccountingBucket
  readonly outside: AccountingBucket
  readonly unlinked: AccountingBucket
  readonly alreadyRepresented: AccountingBucket
  readonly copiedPrefixesIgnored: number
  readonly compatible: boolean
  readonly incompatibleUnits: readonly string[]
}

function emptyBucket(): {
  count: number
  usage: {
    inputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    outputTokens: number
  }
  costByUnit: Record<string, number>
  ids: string[]
} {
  return {
    count: 0,
    usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
    costByUnit: {},
    ids: [],
  }
}

function observedContribution(value: number | Observed<number> | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  return value?.status === 'value' && Number.isFinite(value.value) ? value.value : 0
}

function addContribution(
  bucket: ReturnType<typeof emptyBucket>,
  id: string,
  contribution: {
    readonly usage?: ContributionUsage
    readonly cost?: number
    readonly currency?: string
    readonly unit?: string
  },
): void {
  if (!bucket.ids.includes(id)) bucket.ids.push(id)
  bucket.count += 1
  if (contribution.usage !== undefined) {
    bucket.usage.inputTokens += observedContribution(contribution.usage.inputTokens)
    bucket.usage.cacheReadTokens += observedContribution(contribution.usage.cacheReadTokens)
    bucket.usage.cacheWriteTokens += observedContribution(contribution.usage.cacheWriteTokens)
    bucket.usage.outputTokens += observedContribution(contribution.usage.outputTokens)
  }
  if (contribution.cost !== undefined && Number.isFinite(contribution.cost)) {
    const unit = contribution.unit ?? contribution.currency ?? 'unit'
    bucket.costByUnit[unit] = (bucket.costByUnit[unit] ?? 0) + contribution.cost
  }
}

/**
 * Include each supported attempt and attributed child contribution once.
 * Copied inheritable prefixes, represented observations, ambiguous attempts,
 * outside-episode work, and unlinked child consumption stay separate.
 */
export function accountExactlyOnce(input: {
  readonly attempts?: readonly ExactlyOnceAttempt[]
  readonly children?: readonly ExactlyOnceChild[]
  readonly copiedPrefixes?: readonly {
    readonly sessionId: string
    readonly id?: string
    readonly cost?: number
    readonly usage?: ContributionUsage
  }[]
}): ExactlyOnceResult {
  const attributed = emptyBucket()
  const unresolved = emptyBucket()
  const outside = emptyBucket()
  const unlinked = emptyBucket()
  const alreadyRepresented = emptyBucket()
  const seenAttemptIds = new Set<string>()
  const seenChildIds = new Set<string>()
  let copiedPrefixesIgnored = 0
  for (const prefix of input.copiedPrefixes ?? []) {
    if (prefix.sessionId !== '') copiedPrefixesIgnored += 1
  }
  const recordAttempt = (
    attempt: ExactlyOnceAttempt,
    parent?: { readonly id: string; readonly attributed?: boolean; readonly unlinked?: boolean },
  ): void => {
    if (attempt.representedBy !== undefined || attempt.kind === 'already-represented') {
      addContribution(alreadyRepresented, attempt.id, attempt)
      return
    }
    if (attempt.kind === 'ambiguous') {
      addContribution(unresolved, attempt.id, attempt)
      return
    }
    if (seenAttemptIds.has(attempt.id)) return
    seenAttemptIds.add(attempt.id)
    if (attempt.unlinked === true || parent?.unlinked === true) {
      addContribution(unlinked, attempt.id, attempt)
      return
    }
    if (attempt.outsideEpisode === true) {
      addContribution(outside, attempt.id, attempt)
      return
    }
    if (parent !== undefined && parent.attributed === false) {
      addContribution(unlinked, attempt.id, attempt)
      return
    }
    addContribution(attributed, attempt.id, attempt)
  }
  for (const attempt of input.attempts ?? []) recordAttempt(attempt)
  for (const child of input.children ?? []) {
    if (seenChildIds.has(child.sessionId)) continue
    seenChildIds.add(child.sessionId)
    if (child.alreadyIncluded === true) {
      // Child totals already represented by the parent episode are never added twice.
      continue
    }
    const ownContribution = {
      usage: child.usage,
      ...(child.cost === undefined ? {} : { cost: child.cost }),
      ...(child.currency === undefined ? {} : { currency: child.currency }),
      ...(child.unit === undefined ? {} : { unit: child.unit }),
    }
    if (child.attributed === false) {
      addContribution(unlinked, child.sessionId, ownContribution)
    } else {
      addContribution(attributed, child.sessionId, ownContribution)
    }
    for (const attempt of child.attempts ?? []) {
      recordAttempt(attempt, {
        id: child.sessionId,
        attributed: child.attributed !== false,
        unlinked: child.attributed === false,
      })
    }
  }
  const allUnits = new Set<string>([
    ...Object.keys(attributed.costByUnit),
    ...Object.keys(unresolved.costByUnit),
    ...Object.keys(unlinked.costByUnit),
    ...Object.keys(outside.costByUnit),
  ])
  const result = (bucket: ReturnType<typeof emptyBucket>): AccountingBucket => ({
    count: bucket.count,
    usage: bucket.usage,
    costByUnit: bucket.costByUnit,
    ids: [...new Set(bucket.ids)].sort(),
  })
  return {
    attributed: result(attributed),
    unresolved: result(unresolved),
    outside: result(outside),
    unlinked: result(unlinked),
    alreadyRepresented: result(alreadyRepresented),
    copiedPrefixesIgnored,
    compatible: allUnits.size <= 1,
    incompatibleUnits: [...allUnits].sort(),
  }
}

export interface EffectivenessEpisode {
  readonly id: string
  readonly start: number
  readonly end?: number
  readonly completedAt?: number
  readonly outcome: string
  readonly verifiedResult?: boolean
  readonly verified?: boolean
  readonly checkpoints?: readonly { readonly outcome: string; readonly verifiedCount: number }[]
  readonly cost?: number
}

export interface EffectivenessAttempt {
  readonly id?: string
  readonly episodeId: string
  readonly cost?: number
  readonly mode?: MeasurementMode
  readonly unit?: string
  readonly cutoff?: number
}

export interface EffectivenessCohort {
  readonly from: number
  readonly to: number
  readonly mode: MeasurementMode
  readonly unit: string
  readonly horizonDays?: number
  readonly minimumVerified?: number
  readonly minimumAttempts?: number
}

export type CostPerVerifiedResult =
  | {
      readonly ok: true
      readonly value: number
      readonly verifiedResults: number
      readonly totalCost: number
      readonly attempts: number
      readonly verifiedEpisodeIds: readonly string[]
      readonly unverifiedCompleted: readonly string[]
      readonly openEpisodes: readonly string[]
      readonly mode: MeasurementMode
      readonly unit: string
      readonly horizonDays: number
      readonly cutoff: number
      readonly cohort: { readonly from: number; readonly to: number }
    }
  | { readonly ok: false; readonly reason: string }

function horizonDaysOf(from: number, to: number, explicit: number | undefined): number | undefined {
  if (explicit !== undefined) {
    return Number.isFinite(explicit) &&
      explicit >= TOKENOMICS_POLICY.horizonDaysMin &&
      explicit <= TOKENOMICS_POLICY.horizonDaysMax
      ? explicit
      : undefined
  }
  const days = (to - from) / TOKENOMICS_DAY_MS
  return days >= TOKENOMICS_POLICY.horizonDaysMin && days <= TOKENOMICS_POLICY.horizonDaysMax
    ? days
    : undefined
}

/**
 * `Sum(attributed cost of all attempts in C) / verified results in C` over one
 * comparable cohort, mode, unit, horizon, and cutoff. Work in progress and
 * completions after the cutoff stay visible but never enter that cutoff's denominator.
 */
export function costPerVerifiedResult(input: {
  readonly episodes: readonly EffectivenessEpisode[]
  readonly attempts?: readonly EffectivenessAttempt[]
  readonly cohort?: EffectivenessCohort
  readonly from?: number
  readonly to?: number
  readonly mode?: MeasurementMode
  readonly unit?: string
  readonly horizonDays?: number
  readonly minimumVerified?: number
  readonly minimumAttempts?: number
}): CostPerVerifiedResult {
  const from = input.cohort?.from ?? input.from
  const to = input.cohort?.to ?? input.to
  if (
    from === undefined ||
    to === undefined ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from >= to
  ) {
    return { ok: false, reason: 'invalid-cohort-bounds' }
  }
  const mode = input.cohort?.mode ?? input.mode
  const unit = input.cohort?.unit ?? input.unit
  if (mode === undefined || unit === undefined || unit.trim() === '') {
    return { ok: false, reason: 'incompatible-or-missing-basis' }
  }
  const horizonDays = horizonDaysOf(from, to, input.cohort?.horizonDays ?? input.horizonDays)
  if (horizonDays === undefined) return { ok: false, reason: 'unsupported-horizon' }
  const cohortEpisodes = input.episodes.filter(
    (episode) => episode.start >= from && episode.start < to,
  )
  const classified = cohortEpisodes.map((episode) => {
    const completionAt = episode.completedAt ?? episode.end
    const completedInTime =
      episode.outcome === 'completed' &&
      completionAt !== undefined &&
      Number.isFinite(completionAt) &&
      completionAt < to
    const outcome = completedInTime
      ? 'completed'
      : episode.outcome === 'completed'
        ? 'open'
        : episode.outcome
    const checkpoints = episode.checkpoints ?? []
    const checkpointVerified = checkpoints.some(
      (checkpoint) => checkpoint.outcome === 'done' && checkpoint.verifiedCount > 0,
    )
    const verifiedResult =
      outcome === 'completed' &&
      checkpointVerified &&
      episode.verifiedResult !== false &&
      episode.verified !== false
    return {
      episode,
      outcome,
      verifiedResult,
    }
  })
  const verifiedEpisodeIds = classified
    .filter((entry) => entry.verifiedResult)
    .map((entry) => entry.episode.id)
    .sort()
  const unverifiedCompleted = classified
    .filter((entry) => entry.outcome === 'completed' && !entry.verifiedResult)
    .map((entry) => entry.episode.id)
    .sort()
  const openEpisodes = classified
    .filter(
      (entry) => entry.outcome === 'open' || entry.outcome === 'failed' || entry.outcome === 'cut',
    )
    .map((entry) => entry.episode.id)
    .sort()
  const minimumVerified =
    input.cohort?.minimumVerified ?? input.minimumVerified ?? TOKENOMICS_POLICY.directSamples
  if (verifiedEpisodeIds.length === 0) return { ok: false, reason: 'zero-verified-results' }
  if (verifiedEpisodeIds.length < minimumVerified)
    return { ok: false, reason: 'insufficient-observations' }
  const ids = new Set(cohortEpisodes.map((episode) => episode.id))
  let totalCost = 0
  let attemptCount = 0
  if (input.attempts !== undefined) {
    if (input.attempts.length === 0) return { ok: false, reason: 'unsupported-attempt-cost' }
    for (const attempt of input.attempts) {
      if (!ids.has(attempt.episodeId)) continue
      if (attempt.cutoff !== undefined && attempt.cutoff >= to) continue
      if (attempt.cost === undefined || !Number.isFinite(attempt.cost) || attempt.cost < 0) {
        return { ok: false, reason: 'unsupported-attempt-cost' }
      }
      if (attempt.mode !== undefined && attempt.mode !== mode) {
        return { ok: false, reason: 'incompatible-measurement-mode' }
      }
      if (attempt.unit !== undefined && attempt.unit !== unit) {
        return { ok: false, reason: 'incompatible-measurement-unit' }
      }
      totalCost += attempt.cost
      attemptCount += 1
    }
    if (attemptCount === 0) return { ok: false, reason: 'unsupported-attempt-cost' }
  } else {
    for (const episode of cohortEpisodes) {
      if (episode.cost === undefined || !Number.isFinite(episode.cost) || episode.cost < 0) {
        return { ok: false, reason: 'unsupported-attempt-cost' }
      }
      totalCost += episode.cost
      attemptCount += 1
    }
  }
  const minimumAttempts = input.cohort?.minimumAttempts ?? input.minimumAttempts
  if (minimumAttempts !== undefined && attemptCount < minimumAttempts) {
    return { ok: false, reason: 'insufficient-observations' }
  }
  return {
    ok: true,
    value: totalCost / verifiedEpisodeIds.length,
    verifiedResults: verifiedEpisodeIds.length,
    totalCost,
    attempts: attemptCount,
    verifiedEpisodeIds,
    unverifiedCompleted,
    openEpisodes,
    mode,
    unit,
    horizonDays,
    cutoff: to,
    cohort: { from, to },
  }
}

export interface CohortEffectiveness {
  readonly improved: boolean
  readonly status: 'improved' | 'not-improved' | 'incompatible-or-insufficient'
  readonly reason: string
  readonly guardrailsPreserved?: boolean
}

/** Lower expenditure alone is not an economic improvement; CPVR must fall on a compatible basis. */
export function assessCohortEffectiveness(input: {
  readonly baseline: CostPerVerifiedResult
  readonly alternative: CostPerVerifiedResult
  readonly guardrailsPreserved?: boolean
  readonly lowerExpenditure?: boolean
}): CohortEffectiveness {
  if (!input.baseline.ok || !input.alternative.ok) {
    return {
      improved: false,
      status: 'incompatible-or-insufficient',
      reason: 'one or both cohorts have an unknown effectiveness value',
    }
  }
  if (
    input.baseline.mode !== input.alternative.mode ||
    input.baseline.unit !== input.alternative.unit ||
    input.baseline.horizonDays !== input.alternative.horizonDays
  ) {
    return {
      improved: false,
      status: 'incompatible-or-insufficient',
      reason: 'cohorts differ in measurement mode, unit, or observation horizon',
    }
  }
  if (input.guardrailsPreserved === false) {
    return {
      improved: false,
      status: 'not-improved',
      reason: 'a material guardrail regressed',
      guardrailsPreserved: false,
    }
  }
  if (input.guardrailsPreserved !== true) {
    return {
      improved: false,
      status: 'incompatible-or-insufficient',
      reason: 'preservation of material guardrails was not confirmed',
    }
  }
  if (input.alternative.value < input.baseline.value) {
    return {
      improved: true,
      status: 'improved',
      reason: 'cost per verified result decreased on a comparable positive cohort',
      guardrailsPreserved: true,
    }
  }
  return {
    improved: false,
    status: 'not-improved',
    reason:
      input.lowerExpenditure === true
        ? 'total expenditure fell but cost per verified result did not improve'
        : 'cost per verified result did not decrease',
    guardrailsPreserved: true,
  }
}

/** Presence-aware sum of observed usage into the bounded summary shape. */
export function summarizeObservedUsage(
  observations: readonly (UsageComponents | undefined)[],
): TokenomicsUsageTotals {
  let inputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let messages = 0
  let messagesWithUsage = 0
  let completeMessages = 0
  for (const usage of observations) {
    messages += 1
    if (usage === undefined) continue
    messagesWithUsage += 1
    const fields = [
      usage.inputTokens,
      usage.cacheReadTokens,
      usage.cacheWriteTokens,
      usage.outputTokens,
    ]
    if (fields.every((field) => field.status === 'value')) completeMessages += 1
    for (const field of fields) {
      if (field.status === 'value') {
        if (field === usage.inputTokens) inputTokens += field.value
        else if (field === usage.cacheReadTokens) cacheReadTokens += field.value
        else if (field === usage.cacheWriteTokens) cacheWriteTokens += field.value
        else outputTokens += field.value
      }
    }
    if (usage.totalTokens?.status === 'value') totalTokens += usage.totalTokens.value
  }
  return {
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens,
    messages,
    messagesWithUsage,
    completeMessages,
  }
}

/** Validate supported saving bounds; returns midpoint and relative uncertainty when usable. */
export function savingEstimate(range: SupportedRange):
  | {
      readonly midpoint: number
      readonly uncertainty: number
    }
  | undefined {
  if (
    !Number.isFinite(range.lower) ||
    !Number.isFinite(range.upper) ||
    range.upper < range.lower ||
    range.upper + range.lower <= 0
  ) {
    return undefined
  }
  return {
    midpoint: (range.upper + range.lower) / 2,
    uncertainty: (range.upper - range.lower) / (range.upper + range.lower),
  }
}
