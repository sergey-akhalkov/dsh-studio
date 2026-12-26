import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { samePath } from './checkout.js'
import type { BacklogConfig } from './config.js'
import {
  derivePublicationWindow,
  publicationRecurrenceOf,
  publicationWindowBounds,
} from './publication-window.js'
import { backlogTaskMarker, registryIdOf } from './schedule.js'
import { accountModes, type BilledCharge, estimateComponentCost } from './tokenomics-accounting.js'
import {
  type GuardrailCheck,
  type MeasurementGap,
  TOKENOMICS_JOB,
  TOKENOMICS_POLICY,
  TOKENOMICS_WINDOW_LABELS,
  type TokenomicsCandidate,
  type TokenomicsWindowLabel,
  type TokenomicsWindowRecord,
  type UsageComponents,
} from './tokenomics-contract.js'
import { dailySaving, evaluateGuardrails } from './tokenomics-ranking.js'
import {
  loadTokenomicsConfig,
  resolveTariff,
  type TariffEntry,
  type TokenomicsConfigParse,
} from './tokenomics-tariffs.js'

/**
 * The bounded read-only tokenomics evidence boundary. Authorization, the bound
 * main project, and the derived scheduled window are validated before any
 * project or tariff read; the response contains aggregates only.
 */

type ObservedNumber =
  | { readonly status: 'absent' }
  | { readonly status: 'invalid'; readonly reason: string }
  | { readonly status: 'value'; readonly value: number }

export interface UsageTotalShape {
  readonly inputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly messages: number
  readonly messagesWithUsage: number
  readonly completeMessages: number
}

export interface RouteUsageShape {
  readonly provider?: string
  readonly model?: string
  readonly resolved: boolean
  readonly usage: UsageTotalShape
  readonly attempts: number
  readonly consumption?: readonly RouteConsumptionShape[]
}

export interface RouteConsumptionShape {
  readonly time: number
  readonly usage: {
    readonly present?: boolean
    readonly inputTokens: ObservedNumber
    readonly cacheReadTokens: ObservedNumber
    readonly cacheWriteTokens: ObservedNumber
    readonly outputTokens: ObservedNumber
    readonly totalTokens?: ObservedNumber
  }
}

export interface EpisodeShape {
  readonly id: string
  readonly sessionId: string
  readonly start: number
  readonly end: number
  readonly durationMs: number
  readonly activeMs: number
  readonly steps: number
  readonly toolCalls: number
  readonly outcome: string
  readonly verified: boolean
  readonly verifiedResult: boolean
  readonly finalOutcome?: string
  readonly finalVerifiedResult?: boolean
  readonly checkpoints: readonly {
    readonly at: number
    readonly outcome: string
    readonly verifiedCount: number
  }[]
  readonly humanMessages: number
  readonly failures: number
  readonly children: readonly string[]
  readonly usage: UsageTotalShape
}

export interface ProjectUsageEvidenceShape {
  readonly root: string
  readonly window: { readonly from: number; readonly to: number }
  readonly sessions: number
  readonly excluded: number
  readonly unlinkedChildren: number
  readonly episodes: readonly EpisodeShape[]
  readonly omittedEpisodes: number
  readonly usage: {
    readonly attributed: UsageTotalShape
    readonly own: UsageTotalShape
    readonly children: UsageTotalShape
    readonly outsideEpisodes: UsageTotalShape
    readonly unlinked: UsageTotalShape
    readonly attempts: {
      readonly attributed: UsageTotalShape
      readonly unresolved: UsageTotalShape
      readonly independentDeltas: number
      readonly cumulativeSnapshots: number
      readonly alreadyRepresented: number
      readonly ambiguous: number
    }
  }
  readonly routes: readonly RouteUsageShape[]
  readonly comparisons?: readonly ComparisonShape[]
  readonly omittedComparisons?: number
  readonly outcomes?: OutcomeAggregateShape
  readonly cohort?: {
    readonly usage: UsageTotalShape
    readonly routes: readonly RouteUsageShape[]
    readonly componentCoverage?: number
    readonly attempts: {
      readonly attributed: UsageTotalShape
      readonly unresolved: UsageTotalShape
      readonly independentDeltas: number
      readonly cumulativeSnapshots: number
      readonly alreadyRepresented: number
      readonly ambiguous: number
    }
  }
  readonly attempts: readonly {
    readonly id: string
    readonly sessionId: string
    readonly seq: number
    readonly time: number
    readonly kind: string
    readonly usage?: unknown
  }[]
  readonly unlinked: readonly {
    readonly sessionId: string
    readonly parentSession: string
    readonly usage: UsageTotalShape
    readonly attempts: readonly unknown[]
  }[]
  readonly outsideEpisodes: readonly {
    readonly sessionId: string
    readonly usage: UsageTotalShape
  }[]
  readonly coverage: {
    readonly steps: number
    readonly stepsWithUsage: number
    readonly messages: number
    readonly messagesWithUsage: number
    readonly stepCoverage: number
    readonly messageCoverage: number
    readonly componentCoverage: number
    readonly routeCoverage: number
    readonly attemptCoverage: number
    readonly outcomeCoverage: number
    readonly coverage: number
  }
}

export interface ComparisonShape {
  readonly rowId: string
  readonly label: string
  readonly matched: boolean
  readonly weekRelaxed?: boolean
  readonly insufficient?: boolean
  /** Eligible episodes where the signal fired in this observation window. */
  readonly fired?: number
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
    readonly tokens?: { readonly n?: number; readonly p50?: number; readonly p90?: number }
    readonly activeMinutes?: { readonly n?: number; readonly p50?: number; readonly p90?: number }
  }
  readonly control?: {
    readonly n?: number
    readonly verifiedShare?: number
    readonly tokens?: { readonly n?: number; readonly p50?: number; readonly p90?: number }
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

export interface OutcomeAggregateShape {
  readonly completed: number
  readonly verified: number
  readonly verifiedResult: number
  readonly unverifiedCompleted: number
  readonly failed: number
  readonly cut: number
  readonly blocked: number
  readonly other: number
  readonly open: number
  readonly total: number
  readonly outsideWindow?: number
  readonly activeMinutes: {
    readonly n: number
    readonly p50?: number
    readonly p90?: number
    readonly p95?: number
  }
  readonly durationMinutes: {
    readonly n: number
    readonly p50?: number
    readonly p90?: number
    readonly p95?: number
  }
  readonly tokensPerEpisode: {
    readonly n: number
    readonly p50?: number
    readonly p90?: number
    readonly p95?: number
  }
  readonly cohortTokens?: number
}

export interface ProjectUsageQueryShape {
  readonly root: string
  readonly from: number
  readonly to: number
  readonly exclude?: readonly string[]
  readonly include?: readonly string[]
  readonly kind?: 'workload' | 'research'
}

export type ProjectUsageResultShape =
  | { readonly ok: true; readonly evidence: ProjectUsageEvidenceShape }
  | {
      readonly ok: false
      readonly reason: string
      readonly remedy: string
    }

export interface TokenomicsEvidenceSource {
  collectProjectUsageEvidence(query: ProjectUsageQueryShape): Promise<ProjectUsageResultShape>
}

export interface TokenomicsEvidenceRequest {
  readonly window?: string
  readonly root?: string
  readonly exclude?: readonly string[]
}

export interface TokenomicsEvidenceDeps {
  readonly boundRoot: string
  readonly automationCheckout: string
  readonly config: BacklogConfig
  readonly callerPrompt: string
  readonly callerSessionId?: string
  readonly now: number
  readonly runStart?: number
  readonly source?: TokenomicsEvidenceSource
  readonly loadRecords?: () => Promise<readonly TokenomicsWindowRecord[]>
  readonly records?: readonly TokenomicsWindowRecord[]
  readonly loadTariffs?: (root: string) => Promise<TokenomicsConfigParse>
  readonly researchSessions?: readonly string[]
  readonly loadResearchSessions?: () => Promise<readonly string[]>
  readonly billedCharges?: readonly BilledCharge[]
  readonly candidates?: readonly TokenomicsCandidate[]
  readonly maxBytes?: number
  readonly isDirectory?: (path: string) => boolean
}

export type TokenomicsEvidenceFailure = {
  readonly ok: false
  readonly reason: string
  readonly remedy: string
}

export type TokenomicsEvidenceResult =
  | ({ readonly ok: true } & Record<string, unknown>)
  | TokenomicsEvidenceFailure

function failure(reason: string, remedy: string): TokenomicsEvidenceFailure {
  return { ok: false, reason, remedy }
}

function isWindowLabel(value: string): value is TokenomicsWindowLabel {
  return (TOKENOMICS_WINDOW_LABELS as readonly string[]).includes(value)
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function zeroUsage(): UsageTotalShape {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    messages: 0,
    messagesWithUsage: 0,
    completeMessages: 0,
  }
}

export function renderTokenomicsEvidence(value: unknown): string {
  return JSON.stringify(value)
}

function bytes(value: unknown): number {
  return Buffer.byteLength(renderTokenomicsEvidence(value), 'utf8')
}

function emptyCounter() {
  return {
    completed: 0,
    verified: 0,
    verifiedResult: 0,
    unverifiedCompleted: 0,
    failed: 0,
    cut: 0,
    blocked: 0,
    other: 0,
    open: 0,
    total: 0,
  }
}

function outcomeSummary(evidence: ProjectUsageEvidenceShape) {
  const counts = emptyCounter()
  if (evidence.outcomes !== undefined) {
    const full = evidence.outcomes
    const distributionOf = (value: {
      readonly n: number
      readonly p50?: number
      readonly p90?: number
      readonly p95?: number
    }) => {
      if (value.n === 0) return { n: 0 }
      return {
        n: value.n,
        p50: value.p50 ?? 0,
        p90: value.p90 ?? 0,
        p95: value.p95 ?? 0,
      }
    }
    return {
      completed: full.completed,
      verified: full.verified,
      verifiedResult: full.verifiedResult,
      unverifiedCompleted: full.unverifiedCompleted,
      failed: full.failed,
      cut: full.cut,
      blocked: full.blocked,
      other: full.other,
      open: full.open,
      total: full.total,
      ...(full.outsideWindow === undefined ? {} : { outsideWindow: full.outsideWindow }),
      ...(evidence.cohort === undefined
        ? {}
        : {
            cohortTokens:
              evidence.cohort.usage.inputTokens +
              evidence.cohort.usage.cacheReadTokens +
              evidence.cohort.usage.cacheWriteTokens +
              evidence.cohort.usage.outputTokens,
          }),
      percentiles: {
        activeMinutes: distributionOf(full.activeMinutes),
        durationMinutes: distributionOf(full.durationMinutes),
        tokensPerEpisode: distributionOf(full.tokensPerEpisode),
      },
    }
  }
  for (const episode of evidence.episodes) {
    counts.total += 1
    switch (episode.outcome) {
      case 'completed':
        counts.completed += 1
        if (episode.verifiedResult) counts.verifiedResult += 1
        else counts.unverifiedCompleted += 1
        if (episode.verified) counts.verified += 1
        break
      case 'failed':
        counts.failed += 1
        break
      case 'cut':
        counts.cut += 1
        break
      case 'blocked':
        counts.blocked += 1
        break
      case 'open':
        counts.open += 1
        break
      default:
        counts.other += 1
        break
    }
  }
  const metric = (values: readonly number[]) => {
    if (values.length === 0) return { n: 0 }
    const sorted = [...values].sort((left, right) => left - right)
    const at = (fraction: number): number =>
      sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? 0
    return { n: values.length, p50: at(0.5), p90: at(0.9), p95: at(0.95) }
  }
  return {
    ...counts,
    percentiles: {
      activeMinutes: metric(evidence.episodes.map((episode) => episode.activeMs / 60_000)),
      durationMinutes: metric(evidence.episodes.map((episode) => episode.durationMs / 60_000)),
      tokensPerEpisode: metric(
        evidence.episodes
          .filter((episode) => episode.usage.messagesWithUsage > 0)
          .map(
            (episode) =>
              episode.usage.inputTokens +
              episode.usage.cacheReadTokens +
              episode.usage.cacheWriteTokens +
              episode.usage.outputTokens,
          ),
      ),
    },
  }
}

function usageComponentsFromTotals(usage: UsageTotalShape): UsageComponents {
  const observed = (value: number): ObservedNumber =>
    usage.completeMessages === usage.messages && usage.messages > 0
      ? { status: 'value', value }
      : { status: 'absent' }
  return {
    inputTokens: observed(usage.inputTokens),
    cacheReadTokens: observed(usage.cacheReadTokens),
    cacheWriteTokens: observed(usage.cacheWriteTokens),
    outputTokens: observed(usage.outputTokens),
  }
}

function usageComponentsFromRecorded(usage: RouteConsumptionShape['usage']): UsageComponents {
  const observed = (value: ObservedNumber | undefined): ObservedNumber =>
    value ?? { status: 'absent' }
  return {
    inputTokens: observed(usage.inputTokens),
    cacheReadTokens: observed(usage.cacheReadTokens),
    cacheWriteTokens: observed(usage.cacheWriteTokens),
    outputTokens: observed(usage.outputTokens),
    ...(usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
  }
}

function chargeRefs(charge: BilledCharge): readonly string[] {
  return [
    ...new Set((charge.refs ?? []).map((ref) => ref.trim()).filter((ref) => ref !== '')),
  ].sort()
}

/**
 * A general invoice and its route detail may describe the same referenced
 * expenses. Count proven detail once; keep monetary effectiveness unknown when
 * overlap or independence cannot be established from the references and totals.
 */
function resolveBilledOverlap(
  charges: readonly BilledCharge[],
  measuredRoutePopulations: ReadonlySet<string>,
  attemptsMeasured: boolean,
): {
  readonly charges: readonly BilledCharge[]
  readonly removed: ReadonlySet<BilledCharge>
  readonly overlapUnknown: boolean
} {
  const untouched = { charges, removed: new Set<BilledCharge>(), overlapUnknown: false }
  const defaults = charges.filter((charge) => (charge.population ?? 'default') === 'default')
  if (defaults.length === 0) return untouched
  const details = charges.filter((charge) => (charge.population ?? 'default') !== 'default')
  if (details.length === 0) {
    const seen = new Set<string>()
    let overlapUnknown = false
    for (const charge of defaults) {
      for (const ref of chargeRefs(charge)) {
        if (seen.has(ref)) overlapUnknown = true
        seen.add(ref)
      }
    }
    return overlapUnknown
      ? { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
      : untouched
  }
  const isMatchedDetail = (charge: BilledCharge): boolean => {
    const population = charge.population ?? 'default'
    return population === 'attempts' ? attemptsMeasured : measuredRoutePopulations.has(population)
  }
  const matchedDetails = details.filter(isMatchedDetail)
  if (matchedDetails.length === 0) return untouched
  const defaultRefs = defaults.map(chargeRefs)
  if (
    defaults.some((_charge, index) => (defaultRefs[index]?.length ?? 0) === 0) ||
    matchedDetails.some((charge) => chargeRefs(charge).length === 0)
  ) {
    return { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
  }
  const generalRefs = new Set<string>()
  for (const refs of defaultRefs) {
    for (const ref of refs) {
      if (generalRefs.has(ref)) {
        return { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
      }
      generalRefs.add(ref)
    }
  }
  const defaultCurrency = defaults[0]?.currency
  if (defaults.some((charge) => charge.currency !== defaultCurrency)) {
    return { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
  }
  const defaultTotal = defaults.reduce((sum, charge) => sum + charge.amount, 0)
  const covered: BilledCharge[] = []
  const coveredRefs = new Set<string>()
  let coveredTotal = 0
  for (const detail of matchedDetails) {
    const refs = chargeRefs(detail)
    const intersects = refs.some((ref) => generalRefs.has(ref))
    if (!intersects) continue
    if (!refs.every((ref) => generalRefs.has(ref))) {
      return { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
    }
    if (detail.currency !== defaultCurrency) {
      return { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
    }
    covered.push(detail)
    coveredTotal += detail.amount
    for (const ref of refs) coveredRefs.add(ref)
  }
  if (covered.length === 0) return untouched
  const coversAll = [...generalRefs].every((ref) => coveredRefs.has(ref))
  if (coveredTotal > defaultTotal || (coversAll && coveredTotal !== defaultTotal)) {
    return { charges, removed: new Set<BilledCharge>(), overlapUnknown: true }
  }
  const removed = new Set(covered)
  return {
    charges: charges.filter((charge) => !removed.has(charge)),
    removed,
    overlapUnknown: false,
  }
}

function costSummary(input: {
  readonly evidence: ProjectUsageEvidenceShape
  readonly entries: readonly TariffEntry[]
  readonly at: number
  readonly billed?: readonly BilledCharge[]
}) {
  const { evidence, entries, at } = input
  const estimated: {
    readonly amount?: number
    readonly currency?: string
    readonly population?: string
    readonly complete?: boolean
    readonly reason?: string
  }[] = []
  const resource = []
  const routeCoverage: {
    readonly provider?: string
    readonly model?: string
    readonly status: string
    readonly coverage: number
  }[] = []
  const attemptUsage = evidence.usage.attempts.attributed
  const attemptTokens =
    attemptUsage.inputTokens +
    attemptUsage.cacheReadTokens +
    attemptUsage.cacheWriteTokens +
    attemptUsage.outputTokens
  const attemptsMeasured = attemptTokens > 0
  const measuredRoutePopulations = new Set(
    evidence.routes.flatMap((route) =>
      route.provider !== undefined && route.model !== undefined
        ? [`${route.provider}/${route.model}`]
        : [],
    ),
  )
  const rawValidBilled = (input.billed ?? []).filter(
    (charge) =>
      charge.attributable === true &&
      charge.confirmed === true &&
      Number.isFinite(charge.amount) &&
      charge.amount >= 0 &&
      charge.currency.trim() !== '',
  )
  const overlapResolution = resolveBilledOverlap(
    rawValidBilled,
    measuredRoutePopulations,
    attemptsMeasured,
  )
  const validBilled = overlapResolution.charges
  const billedPopulations = new Set(validBilled.map((charge) => charge.population ?? 'default'))
  const defaultBilled = billedPopulations.has('default')
  const routeBilled = (route: RouteUsageShape): boolean =>
    defaultBilled ||
    (route.provider !== undefined &&
      route.model !== undefined &&
      billedPopulations.has(`${route.provider}/${route.model}`))
  const attemptsBilled = defaultBilled || billedPopulations.has('attempts')
  for (const route of evidence.routes) {
    const usage = route.usage
    const components = usageComponentsFromTotals(usage)
    const provider = route.provider
    const model = route.model
    if (provider === undefined || model === undefined) {
      estimated.push({
        population: `${provider ?? 'unknown'}/${model ?? 'unknown'}`,
        complete: false,
        reason: 'execution route is absent or unresolved',
      })
      routeCoverage.push({
        ...(provider === undefined ? {} : { provider }),
        ...(model === undefined ? {} : { model }),
        status: 'unknown-route',
        coverage: 0,
      })
      continue
    }
    if (routeBilled(route)) {
      routeCoverage.push({
        provider,
        model,
        status: 'billed',
        coverage: usage.completeMessages === usage.messages ? 1 : 0,
      })
      continue
    }
    if (route.consumption !== undefined) {
      const consumption = route.consumption
      let failedReason: string | undefined
      const byCurrency = new Map<string, number>()
      if (consumption.length !== usage.messages) {
        failedReason = 'one or more assistant messages lack complete component usage'
      }
      if (failedReason === undefined) {
        for (const entry of consumption) {
          const resolved = resolveTariff(entries, { provider, model }, entry.time)
          if (!resolved.ok) {
            failedReason =
              resolved.reason === 'ambiguous'
                ? 'overlapping or ambiguous tariff interval'
                : resolved.reason === 'invalid'
                  ? 'invalid tariff interval'
                  : 'no applicable owner tariff'
            break
          }
          const cost = estimateComponentCost(
            usageComponentsFromRecorded(entry.usage),
            resolved.tariff,
          )
          if (!cost.ok) {
            failedReason = cost.reason
            break
          }
          const currency = resolved.tariff.currency ?? ''
          byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + cost.cost)
        }
      }
      if (failedReason !== undefined) {
        estimated.push({
          population: `${provider}/${model}`,
          complete: false,
          reason: failedReason,
        })
        routeCoverage.push({
          provider,
          model,
          status:
            failedReason === 'no applicable owner tariff'
              ? 'no-match'
              : 'incomplete-usage-or-price',
          coverage: 0,
        })
        continue
      }
      for (const [currency, amount] of [...byCurrency.entries()].sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      )) {
        estimated.push({
          amount,
          currency,
          population: `${provider}/${model}`,
          complete: true,
        })
      }
      routeCoverage.push({
        provider,
        model,
        status: 'estimated',
        coverage: usage.completeMessages === usage.messages ? 1 : 0,
      })
      continue
    }
    const resolved = resolveTariff(entries, { provider, model }, at)
    if (!resolved.ok) {
      estimated.push({
        population: `${provider}/${model}`,
        complete: false,
        reason:
          resolved.reason === 'ambiguous'
            ? 'overlapping or ambiguous tariff interval'
            : resolved.reason === 'invalid'
              ? 'invalid tariff interval'
              : 'no applicable owner tariff',
      })
      routeCoverage.push({ provider, model, status: resolved.reason, coverage: 0 })
      continue
    }
    const cost = estimateComponentCost(components, resolved.tariff)
    if (!cost.ok) {
      estimated.push({
        population: `${provider}/${model}`,
        complete: false,
        reason: cost.reason,
      })
      routeCoverage.push({ provider, model, status: 'incomplete-usage-or-price', coverage: 0 })
      continue
    }
    estimated.push({
      amount: cost.cost,
      currency: resolved.tariff.currency ?? '',
      population: `${provider}/${model}`,
      complete: true,
    })
    routeCoverage.push({
      provider,
      model,
      status: 'estimated',
      coverage: usage.completeMessages === usage.messages ? 1 : 0,
    })
  }
  const resourceUnit = 'tokens'
  const unmatchedBilled = [...billedPopulations].some((population) =>
    population === 'default'
      ? false
      : population === 'attempts'
        ? !attemptsMeasured
        : !measuredRoutePopulations.has(population),
  )
  if (attemptTokens > 0 && !attemptsBilled) {
    estimated.push({
      population: 'attempts',
      complete: false,
      reason: 'independent attempt usage has no resolved execution route',
    })
  }
  if (evidence.usage.attributed.messagesWithUsage > 0 || attemptTokens > 0) {
    resource.push({
      amount:
        evidence.usage.attributed.inputTokens +
        evidence.usage.attributed.cacheReadTokens +
        evidence.usage.attributed.cacheWriteTokens +
        evidence.usage.attributed.outputTokens +
        attemptTokens,
      unit: resourceUnit,
      population: 'workload',
      kind: 'tokens' as const,
    })
  }
  const accountedForBilled =
    overlapResolution.removed.size === 0
      ? input.billed
      : (input.billed ?? []).filter((charge) => !overlapResolution.removed.has(charge))
  const accounted = accountModes({
    ...(accountedForBilled === undefined ? {} : { billed: accountedForBilled }),
    estimated,
    resource,
  })
  const tariffCoverage =
    evidence.routes.length === 0
      ? 0
      : routeCoverage.filter((entry) => entry.status === 'estimated').length /
        evidence.routes.length
  const attributedTokens =
    evidence.usage.attributed.inputTokens +
    evidence.usage.attributed.cacheReadTokens +
    evidence.usage.attributed.cacheWriteTokens +
    evidence.usage.attributed.outputTokens
  const measuredTokens = attributedTokens + attemptTokens
  const routeTokens = (route: RouteUsageShape): number =>
    route.usage.inputTokens +
    route.usage.cacheReadTokens +
    route.usage.cacheWriteTokens +
    route.usage.outputTokens
  const coveredTokens = defaultBilled
    ? measuredTokens
    : evidence.routes.reduce(
        (sum, route) => (routeBilled(route) ? sum + routeTokens(route) : sum),
        0,
      ) + (attemptsBilled ? attemptTokens : 0)
  const coveredRouteGroups = evidence.routes.filter(routeBilled).length
  const measuredAttemptGroup = attemptsMeasured ? 1 : 0
  const coveredAttemptGroup = attemptsMeasured && attemptsBilled ? 1 : 0
  const measuredGroupCount = evidence.routes.length + measuredAttemptGroup
  const groupCoverage =
    measuredGroupCount === 0 ? 0 : (coveredRouteGroups + coveredAttemptGroup) / measuredGroupCount
  const tokenCoverage =
    measuredTokens > 0 ? Math.min(1, coveredTokens / measuredTokens) : groupCoverage
  const billingCoverage =
    validBilled.length === 0
      ? 0
      : unmatchedBilled
        ? 0
        : defaultBilled
          ? 1
          : Math.min(tokenCoverage, groupCoverage)
  return {
    summary: {
      mode: accounted.mode,
      totals: accounted.totals,
      entries: accounted.entries,
      unknown: overlapResolution.overlapUnknown
        ? [...accounted.unknown, 'overlapping-billed-charges']
        : accounted.unknown,
      compatible: accounted.compatible,
      tariffCoverage,
      resource: {
        unit: resourceUnit,
        attributedTokens: resource[0]?.amount ?? 0,
        components: evidence.usage.attributed,
      },
      billingCoverage,
      routeCoverage,
    },
  }
}

function usageTokens(usage: UsageTotalShape | undefined): number {
  return usage === undefined
    ? 0
    : usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens
}

function measurementCandidates(
  evidence: ProjectUsageEvidenceShape,
  currentEvidence: ProjectUsageEvidenceShape | undefined,
): TokenomicsCandidate[] {
  const candidates: TokenomicsCandidate[] = []
  const unlinkedTokens =
    evidence.usage.unlinked.inputTokens +
    evidence.usage.unlinked.cacheReadTokens +
    evidence.usage.unlinked.cacheWriteTokens +
    evidence.usage.unlinked.outputTokens
  if (evidence.unlinkedChildren > 0 && unlinkedTokens > 0) {
    const gap: MeasurementGap = {
      id: 'measurement:child-attribution',
      component: 'Observability',
      missingMeasurement: 'originating task ownership for unlinked child sessions',
      blockedDecision:
        'decide whether unlinked child consumption is recoverable without inventing ownership',
      observedExposure: unlinkedTokens,
      currentExposure: usageTokens(currentEvidence?.usage.unlinked),
      unit: 'tokens',
      coverage: evidence.coverage.routeCoverage,
      checkedSources: ['sessions', 'parent links', 'episode boundaries'],
      acceptance: [
        'attribute child work across an idle gap and a resumed execution',
        'attribute parallel children independently and exclude inherited prefixes',
        'reconcile consumption across adjacent windows exactly once',
        'report unresolved work without invented ownership',
      ],
      savings: 'unknown',
    }
    candidates.push({
      id: 'measurement:child-attribution',
      type: 'measurement-gap',
      component: 'Observability',
      mechanism: gap.missingMeasurement,
      missingMeasurement: gap.missingMeasurement,
      mode: 'resource',
      unit: 'tokens',
      claim: 'direct',
      occurrences: evidence.unlinkedChildren,
      independentSamples: evidence.unlinkedChildren,
      currentExposure: usageTokens(currentEvidence?.usage.unlinked),
      observedCost: unlinkedTokens,
      coverage: evidence.coverage.routeCoverage,
      guardrails: [],
      gap,
      acceptance: gap.acceptance,
      refs: ['sessions:unlinked'],
    })
  }
  if (evidence.usage.attempts.ambiguous > 0) {
    const unresolved = evidence.usage.attempts.unresolved
    const tokens =
      unresolved.inputTokens +
      unresolved.cacheReadTokens +
      unresolved.cacheWriteTokens +
      unresolved.outputTokens
    if (tokens > 0) {
      const gap: MeasurementGap = {
        id: 'measurement:attempt-attribution',
        component: 'Observability',
        missingMeasurement: 'producer semantics for assistant/attempt stream usage',
        blockedDecision:
          'decide whether ambiguous attempt usage is independent, cumulative, or already represented',
        observedExposure: tokens,
        currentExposure: usageTokens(currentEvidence?.usage.attempts.unresolved),
        unit: 'tokens',
        coverage: evidence.coverage.attemptCoverage,
        checkedSources: ['sessions', 'assistant/attempt', 'committed assistant messages'],
        acceptance: [
          'identify delta, cumulative, or represented ownership for each attempt usage chunk',
          'count each independently attributable attempt once across adjacent windows',
          'retain ambiguous consumption separately from authoritative totals',
        ],
        savings: 'unknown',
      }
      candidates.push({
        id: 'measurement:attempt-attribution',
        type: 'measurement-gap',
        component: 'Observability',
        mechanism: gap.missingMeasurement,
        missingMeasurement: gap.missingMeasurement,
        mode: 'resource',
        unit: 'tokens',
        claim: 'direct',
        occurrences: evidence.usage.attempts.ambiguous,
        independentSamples: evidence.usage.attempts.ambiguous,
        currentExposure: usageTokens(currentEvidence?.usage.attempts.unresolved),
        observedCost: tokens,
        coverage: evidence.coverage.attemptCoverage,
        guardrails: [],
        gap,
        acceptance: gap.acceptance,
        refs: ['sessions:attempts'],
      })
    }
  }
  return candidates
}

function comparisonChecks(comparison: ComparisonShape): readonly GuardrailCheck[] {
  return evaluateGuardrails({ scorecards: [comparison] }).checks
}

/**
 * Turn matched scorecard associations into bounded, comparative resource
 * candidates. They stay association-only: workload, route, tariff, cache, and
 * mechanism evidence remain unknown unless separately established.
 */
function comparisonCandidates(
  evidence: ProjectUsageEvidenceShape,
  comparisons: readonly ComparisonShape[],
  currentEvidence: ProjectUsageEvidenceShape | undefined,
): TokenomicsCandidate[] {
  const candidates: TokenomicsCandidate[] = []
  for (const comparison of comparisons) {
    if (comparison.matched === false || comparison.insufficient === true) continue
    const treated = comparison.treated
    const control = comparison.control
    const treatedMedian = treated?.tokens?.p50
    const controlMedian = control?.tokens?.p50
    const delta =
      treatedMedian !== undefined && controlMedian !== undefined
        ? treatedMedian - controlMedian
        : comparison.deltas?.tokensP50
    if (delta === undefined || !(delta < 0)) continue
    if (treatedMedian === undefined || controlMedian === undefined) continue
    const treatedN = treated?.n ?? comparison.cohorts?.treated?.completed ?? 0
    const controlN = control?.n ?? 0
    if (!(treatedN > 0) || !(controlN > 0)) continue
    const saving = controlMedian - treatedMedian
    if (!(saving > 0) || !Number.isFinite(saving)) continue
    const rowId = comparison.rowId.trim() === '' ? 'signal' : comparison.rowId.trim()
    const fired = currentEvidence?.comparisons?.find((entry) => entry.rowId === rowId)?.fired
    const currentExposure =
      typeof fired === 'number' && Number.isFinite(fired) && fired >= 0 ? Math.floor(fired) : 0
    const daily =
      currentExposure > 0
        ? dailySaving(
            Array.from({ length: currentExposure }, () => ({
              observedCost: controlMedian,
              baselineCost: treatedMedian,
              unit: 'tokens',
            })),
          )
        : undefined
    const dailySavingValue =
      daily !== undefined && daily.unit === 'tokens' && !daily.incompatibleUnits
        ? daily.saving
        : undefined
    const dailyConfirmed = dailySavingValue !== undefined
    candidates.push({
      id: `comparison:${rowId}`,
      type: 'optimization',
      component: comparison.label.trim() === '' ? rowId : comparison.label.trim(),
      mechanism: `matched signal cohort ${rowId} uses fewer tokens per comparable episode`,
      mode: 'resource',
      unit: 'tokens',
      claim: 'comparative',
      occurrences: treatedN,
      independentSamples: treatedN,
      baselineSamples: controlN,
      currentExposure,
      observedCost: dailyConfirmed ? controlMedian * currentExposure : controlMedian,
      baseline: {
        cost: dailyConfirmed ? treatedMedian * currentExposure : treatedMedian,
        unit: 'tokens',
        source: 'comparable',
        samples: controlN,
        conditions: [
          comparison.weekRelaxed === true ? 'week-relaxed' : 'week-matched',
          'tool-call-size-bin-matched',
        ],
      },
      ...(dailySavingValue === undefined
        ? {}
        : { supportedRange: { lower: dailySavingValue, upper: dailySavingValue } }),
      coverage: evidence.coverage.coverage,
      guardrails: comparisonChecks(comparison),
      persistence: 1,
      population: 'workload',
      refs: [`scorecard:${rowId}`],
    })
  }
  return candidates
}

/** Collect the bounded tokenomics evidence bundle for one authorized scheduled window. */
export async function collectTokenomicsEvidence(
  request: TokenomicsEvidenceRequest,
  deps: TokenomicsEvidenceDeps,
): Promise<TokenomicsEvidenceResult> {
  const label = request.window ?? 'current'
  if (!isWindowLabel(label)) {
    return failure(
      'unsupported-window',
      `Use one of the window selectors: ${TOKENOMICS_WINDOW_LABELS.join(', ')}`,
    )
  }
  const providedRoot = request.root
  if (providedRoot !== undefined && !isAbsolute(providedRoot)) {
    return failure('root', 'Pass the absolute path of the bound main project as "root"')
  }
  const root = providedRoot === undefined ? deps.boundRoot : providedRoot
  if (!samePath(root, deps.boundRoot)) {
    return failure(
      'unrelated-root',
      'Use the main project bound to the tokenomics job; another checkout is not its evidence source',
    )
  }
  if (!(deps.isDirectory ?? isDirectory)(root)) {
    return failure('unreadable-root', 'Restore the bound main project checkout and retry')
  }
  const expectedMarker = backlogTaskMarker(
    TOKENOMICS_JOB,
    deps.automationCheckout,
    registryIdOf(deps.boundRoot),
  )
  if (!deps.callerPrompt.includes(expectedMarker)) {
    return failure(
      'caller',
      'Run this tool from the scheduled tokenomics session in its automation checkout; an unbound session reads no project evidence',
    )
  }
  const job = deps.config.jobs.find((entry) => entry.id === TOKENOMICS_JOB)
  if (job === undefined || !job.enabled) {
    return failure(
      'disabled',
      `Enable the "${TOKENOMICS_JOB}" job in .dsh/backlog.json and run backlog_admin action "bootstrap"`,
    )
  }
  const recurrence = publicationRecurrenceOf(job.rrule)
  if (recurrence === undefined) {
    return failure('recurrence', 'Use a daily UTC recurrence rule for the tokenomics job')
  }
  if (deps.source === undefined) {
    return failure(
      'required-source',
      'Enable the observability row so its read-only evidence service is mounted, then retry',
    )
  }
  let records: readonly TokenomicsWindowRecord[]
  try {
    records = deps.loadRecords ? await deps.loadRecords() : (deps.records ?? [])
  } catch {
    return failure(
      'window-journal',
      'The tokenomics window journal could not be read; inspect .dsh/backlog/tokenomics/ and retry',
    )
  }
  const derivation = derivePublicationWindow({
    runStart: deps.runStart ?? deps.now,
    recurrence,
    records,
    jobName: TOKENOMICS_JOB,
  })
  if (derivation.status === 'ambiguous' || derivation.status === 'not-due') {
    return failure(
      `window-${derivation.status}`,
      derivation.remedy ?? 'Reconcile the tokenomics recurrence journal and retry',
    )
  }
  const bounds = publicationWindowBounds(derivation.instant, label)
  const windowDays = (bounds.to - bounds.from) / 24 / 60 / 60_000
  let researchSessions: readonly string[]
  try {
    researchSessions = deps.loadResearchSessions
      ? await deps.loadResearchSessions()
      : (deps.researchSessions ??
        records.flatMap((record) => [
          ...(record.researchSessions ?? []),
          ...(record.owner?.sessionId === undefined ? [] : [record.owner.sessionId]),
        ]))
  } catch {
    return failure(
      'research-exclusions',
      'The research session binding could not be read; restore the read-only window journal and retry',
    )
  }
  const exclude = [
    ...new Set([
      ...(request.exclude ?? []),
      ...researchSessions,
      ...(deps.callerSessionId === undefined ? [] : [deps.callerSessionId]),
    ]),
  ]
  let workload: ProjectUsageResultShape
  try {
    workload = await deps.source.collectProjectUsageEvidence({
      root: deps.boundRoot,
      from: bounds.from,
      to: bounds.to,
      exclude,
      kind: 'workload',
    })
  } catch {
    return failure(
      'required-source',
      'The observability evidence source failed; restore it and retry',
    )
  }
  if (!workload.ok) {
    return failure(
      'required-source',
      workload.remedy || 'Restore the required project-scoped evidence source and retry',
    )
  }
  const evidence = workload.evidence
  const currentBounds = publicationWindowBounds(derivation.instant, 'current')
  let currentEvidence: ProjectUsageEvidenceShape | undefined
  let currentExposureFailure: string | undefined
  if (label === 'current') {
    currentEvidence = evidence
  } else {
    try {
      const currentResult = await deps.source.collectProjectUsageEvidence({
        root: deps.boundRoot,
        from: currentBounds.from,
        to: currentBounds.to,
        exclude,
        kind: 'workload',
      })
      if (currentResult.ok) currentEvidence = currentResult.evidence
      else currentExposureFailure = 'the current-window observation source refused the query'
    } catch {
      currentExposureFailure = 'the current-window observation source failed'
    }
  }
  const researchIds = [
    ...new Set([
      ...(deps.loadResearchSessions !== undefined || deps.researchSessions !== undefined
        ? researchSessions
        : records
            .filter((record) => record.instant === derivation.instant)
            .flatMap((record) => [
              ...(record.researchSessions ?? []),
              ...(record.owner?.sessionId === undefined ? [] : [record.owner.sessionId]),
            ])),
      ...(deps.callerSessionId === undefined ? [] : [deps.callerSessionId]),
    ]),
  ]
  let researchEvidence: ProjectUsageEvidenceShape | undefined
  let researchFailure: string | undefined
  if (researchIds.length > 0) {
    try {
      const result = await deps.source.collectProjectUsageEvidence({
        root: deps.automationCheckout,
        from: bounds.from,
        to: Math.max(deps.now, bounds.to),
        include: researchIds,
        kind: 'research',
      })
      if (result.ok) researchEvidence = result.evidence
      else researchFailure = result.reason
    } catch {
      researchFailure = 'research evidence could not be collected'
    }
  }
  let tariffs: TokenomicsConfigParse
  try {
    tariffs = deps.loadTariffs
      ? await deps.loadTariffs(deps.boundRoot)
      : await loadTokenomicsConfig(deps.boundRoot)
  } catch {
    tariffs = {
      ok: false,
      present: true,
      entries: [],
      diagnostics: [{ path: 'tariffs', message: 'tokenomics configuration could not be read' }],
    }
  }
  const missing: { readonly area: string; readonly reason: string }[] = []
  const billedInput = deps.billedCharges ?? []
  const validBilled = billedInput.filter(
    (charge) =>
      charge.attributable === true &&
      charge.confirmed === true &&
      Number.isFinite(charge.amount) &&
      charge.amount >= 0 &&
      charge.currency.trim() !== '',
  ).length
  const sources = [
    {
      name: 'sessions',
      status: 'read',
      provenance: 'observabilityEvidence.collectProjectUsageEvidence',
      observations: evidence.sessions,
    },
    {
      name: 'tariffs',
      status: !tariffs.present ? 'missing' : tariffs.ok ? 'read' : 'invalid',
      provenance: '.dsh/tokenomics.json',
      observations: tariffs.entries.length,
    },
    {
      name: 'billing',
      status: validBilled > 0 ? 'read' : 'missing',
      provenance: 'attributable confirmed charges',
      observations: validBilled,
    },
    {
      name: 'workflows',
      status: 'missing',
      provenance: 'workflow review and verification evidence',
      observations: 0,
    },
  ]
  for (const diagnostic of tariffs.diagnostics) {
    missing.push({ area: `tariffs.${diagnostic.path}`, reason: diagnostic.message })
  }
  if (!tariffs.present)
    missing.push({
      area: 'tariffs',
      reason:
        'no owner tariff configuration; resource analysis remains available and monetary expenditure stays unknown',
    })
  if (validBilled === 0)
    missing.push({
      area: 'billing',
      reason:
        'no attributable confirmed provider charges; billed mode is unavailable and confirmed expenditure stays unknown',
    })
  missing.push({
    area: 'workflows',
    reason:
      'workflow and review verification evidence is unavailable to this bounded evidence bundle',
  })
  if (evidence.coverage.componentCoverage < 1) {
    let absent = 0
    let invalid = 0
    for (const route of evidence.routes) {
      for (const entry of route.consumption ?? []) {
        for (const field of [
          entry.usage.inputTokens,
          entry.usage.cacheReadTokens,
          entry.usage.cacheWriteTokens,
          entry.usage.outputTokens,
        ]) {
          if (field.status === 'absent') absent += 1
          else if (field.status === 'invalid') invalid += 1
        }
      }
    }
    missing.push({
      area: 'usage.components',
      reason:
        absent + invalid > 0
          ? `usage components are incomplete: ${String(absent)} absent and ${String(invalid)} invalid component value(s)`
          : 'one or more assistant messages lack complete component usage',
    })
  }
  if (evidence.coverage.routeCoverage < 1)
    missing.push({
      area: 'usage.routes',
      reason: 'one or more assistant messages lack a resolved execution route',
    })
  if (evidence.usage.attempts.ambiguous > 0)
    missing.push({
      area: 'usage.attempts',
      reason: 'ambiguous attempt usage remains separate from authoritative totals',
    })
  if (evidence.unlinkedChildren > 0)
    missing.push({
      area: 'attribution.unlinked',
      reason: 'unlinked child consumption remains separate from result cohorts',
    })
  if (deps.callerSessionId !== undefined && researchIds.length > 0) {
    missing.push({
      area: 'research',
      reason:
        'investigation activity is accounted separately with its own cutoff and partial coverage',
    })
  }
  if (researchFailure !== undefined) missing.push({ area: 'research', reason: researchFailure })
  if (currentExposureFailure !== undefined)
    missing.push({
      area: 'current-exposure',
      reason: `${currentExposureFailure}; historical exposure cannot qualify a daily finding`,
    })
  const cost = costSummary({
    evidence,
    entries: tariffs.entries,
    at: bounds.to - 1,
    ...(deps.billedCharges === undefined ? {} : { billed: deps.billedCharges }),
  }).summary
  const cohortComponentCoverage =
    evidence.cohort === undefined
      ? evidence.coverage.componentCoverage
      : (evidence.cohort.componentCoverage ??
        (evidence.cohort.usage.messages === 0
          ? 0
          : Math.min(1, evidence.cohort.usage.completeMessages / evidence.cohort.usage.messages)))
  const cohortEvidence: ProjectUsageEvidenceShape =
    evidence.cohort === undefined
      ? evidence
      : {
          ...evidence,
          usage: {
            ...evidence.usage,
            attributed: evidence.cohort.usage,
            ...(evidence.cohort.attempts === undefined
              ? {}
              : { attempts: evidence.cohort.attempts }),
          },
          routes: evidence.cohort.routes,
          coverage: { ...evidence.coverage, componentCoverage: cohortComponentCoverage },
        }
  const basisCost =
    evidence.cohort === undefined
      ? cost
      : costSummary({
          evidence: cohortEvidence,
          entries: tariffs.entries,
          at: bounds.to - 1,
          ...(deps.billedCharges === undefined ? {} : { billed: deps.billedCharges }),
        }).summary
  const outcomes = outcomeSummary(evidence)
  const minimumVerified = TOKENOMICS_POLICY.directSamples
  const horizonDays = windowDays
  const effectivenessApplicable =
    label === 'recent' || label === 'historical'
      ? horizonDays >= TOKENOMICS_POLICY.horizonDaysMin &&
        horizonDays <= TOKENOMICS_POLICY.horizonDaysMax
      : false
  const estimatedEntries = basisCost.entries.filter((entry) => entry.mode === 'estimated')
  const estimatedTotals = basisCost.totals.filter((entry) => entry.mode === 'estimated')
  const estimatedCurrency = estimatedTotals[0]?.currency
  // A partial tariff table prices only some routes; it cannot establish a
  // complete cost per verified result for the whole cohort.
  const estimatedComplete =
    !basisCost.entries.some((entry) => entry.mode === 'billed') &&
    evidence.unlinkedChildren === 0 &&
    basisCost.compatible &&
    estimatedEntries.length > 0 &&
    estimatedTotals.length > 0 &&
    estimatedEntries.every((entry) => entry.status === 'supported') &&
    estimatedTotals.every(
      (entry) =>
        entry.currency !== undefined &&
        entry.currency !== '' &&
        entry.currency === estimatedCurrency,
    )
  const estimatedAmount = estimatedComplete
    ? estimatedTotals.reduce((sum, entry) => sum + entry.amount, 0)
    : undefined
  const billedEntries = basisCost.entries.filter((entry) => entry.mode === 'billed')
  const billedTotals = basisCost.totals.filter((entry) => entry.mode === 'billed')
  const billedCurrencies = new Set(
    billedTotals
      .map((entry) => entry.currency)
      .filter((value): value is string => value !== undefined),
  )
  const billedCurrency = billedCurrencies.size === 1 ? [...billedCurrencies][0] : undefined
  const supportedEstimated = basisCost.entries.some(
    (entry) => entry.mode === 'estimated' && entry.status === 'supported',
  )
  const billedComplete =
    billedEntries.length > 0 &&
    billedEntries.every((entry) => entry.status === 'supported') &&
    billedTotals.every((entry) => entry.unit === 'currency') &&
    billedTotals.length > 0 &&
    billedCurrency !== undefined &&
    billedCurrency !== '' &&
    billedTotals.every(
      (entry) =>
        entry.currency === billedCurrency &&
        !basisCost.unknown.includes('unconfirmed-or-invalid-billed-charge') &&
        !basisCost.unknown.includes('overlapping-billed-charges'),
    ) &&
    basisCost.billingCoverage === 1 &&
    !supportedEstimated &&
    basisCost.compatible &&
    evidence.unlinkedChildren === 0
  const billedAmount = billedComplete
    ? billedTotals.reduce((sum, entry) => sum + entry.amount, 0)
    : undefined
  const resourceTotal = basisCost.totals.find(
    (entry) => entry.mode === 'resource' && entry.unit === 'tokens',
  )
  const cohortComplete =
    evidence.outcomes !== undefined
      ? true
      : evidence.omittedEpisodes === 0 &&
        evidence.episodes.every(
          (episode) => episode.start >= bounds.from && episode.start < bounds.to,
        )
  const resourceComplete =
    resourceTotal !== undefined &&
    cohortComplete &&
    cohortComponentCoverage >= TOKENOMICS_POLICY.coverage &&
    evidence.unlinkedChildren === 0
  const billedBasis =
    billedComplete && billedAmount !== undefined && billedCurrency !== undefined
      ? { mode: 'billed' as const, unit: billedCurrency, amount: billedAmount }
      : undefined
  const supportedBilledPresent = billedEntries.length > 0
  const estimatedBasis =
    estimatedComplete && estimatedAmount !== undefined
      ? {
          mode: 'estimated' as const,
          unit: estimatedCurrency ?? 'currency',
          amount: estimatedAmount,
        }
      : undefined
  const resourceBasis =
    resourceComplete && resourceTotal !== undefined
      ? { mode: 'resource' as const, unit: 'tokens', amount: resourceTotal.amount }
      : undefined
  const basis =
    billedBasis ?? (supportedBilledPresent ? undefined : (estimatedBasis ?? resourceBasis))
  const effectivenessValue =
    basis !== undefined &&
    cohortComplete &&
    outcomes.verifiedResult >= minimumVerified &&
    effectivenessApplicable
      ? basis.amount / outcomes.verifiedResult
      : undefined
  const effectiveness = {
    metric: 'CostPerVerifiedResult',
    known: effectivenessValue !== undefined,
    ...(effectivenessValue === undefined ? {} : { value: effectivenessValue }),
    mode: basis?.mode ?? 'unknown',
    unit: basis?.unit ?? 'tokens',
    verifiedResults: outcomes.verifiedResult,
    minimumVerified,
    horizonDays,
    windowDays,
    cutoff: bounds.to,
    applicable: effectivenessApplicable,
    reason:
      effectivenessValue !== undefined
        ? 'comparable cohort over seven to thirty days with supported verified outcomes'
        : !effectivenessApplicable
          ? 'current and previous daily windows are not an effectiveness horizon; use seven- to thirty-day observations'
          : outcomes.verifiedResult === 0
            ? 'zero verified results in the cohort; value is unknown without division by zero'
            : outcomes.verifiedResult < minimumVerified
              ? 'insufficient verified results for an effectiveness comparison'
              : supportedBilledPresent && billedBasis === undefined
                ? 'confirmed charge basis is incomplete or incompatible for the verified-result cohort'
                : 'pricing or component/attribution coverage is incomplete for the verified-result cohort',
  }
  const comparisons = evidence.comparisons ?? []
  const guardrailEvaluation = evaluateGuardrails({ scorecards: comparisons })
  const guardrails = {
    comparison: comparisons.length > 0 ? 'matched-scorecards' : 'current-window-only',
    comparisons,
    ...guardrailEvaluation,
    outcome: outcomes,
  }
  const candidates = [
    ...comparisonCandidates(evidence, comparisons, currentEvidence),
    ...measurementCandidates(evidence, currentEvidence),
    ...(deps.candidates ?? []),
  ]
  const researchCost =
    researchEvidence === undefined
      ? undefined
      : costSummary({ evidence: researchEvidence, entries: tariffs.entries, at: deps.now - 1 })
          .summary
  const research = {
    available: researchEvidence !== undefined,
    usage: researchEvidence?.usage.attributed ?? zeroUsage(),
    routes: (researchEvidence?.routes ?? []).map(
      ({ consumption: _consumption, ...route }) => route,
    ),
    coverage: researchEvidence?.coverage ?? {
      coverage: 0,
      routeCoverage: 0,
      componentCoverage: 0,
      attemptCoverage: 0,
    },
    cutoff: deps.now,
    partial: true,
    sessions: researchEvidence?.sessions ?? 0,
    cost:
      researchCost === undefined
        ? undefined
        : { mode: researchCost.mode, totals: researchCost.totals, unknown: researchCost.unknown },
    ...(researchFailure === undefined ? {} : { limitation: researchFailure }),
    netSaving: 'unknown',
  }
  const responseWithoutCandidates = {
    ok: true as const,
    window: { from: bounds.from, to: bounds.to, label },
    occurrence: { instant: derivation.instant, status: derivation.status },
    mode: cost.mode === 'unknown' ? 'resource' : cost.mode,
    sources,
    coverage: {
      ...evidence.coverage,
      tariffCoverage: cost.tariffCoverage,
      attributionCoverage: evidence.unlinkedChildren === 0 ? 1 : 0,
      outcomeCoverage: evidence.coverage.outcomeCoverage,
      comparisonCoverage:
        comparisons.length === 0
          ? 0
          : comparisons.filter(
              (comparison) => comparison.matched !== false && comparison.insufficient !== true,
            ).length / comparisons.length,
    },
    usage: {
      components: evidence.usage.attributed,
      attributed: evidence.usage.attributed,
      ...(evidence.cohort === undefined ? {} : { cohort: evidence.cohort.usage }),
      own: evidence.usage.own,
      children: evidence.usage.children,
      outsideEpisodes: evidence.usage.outsideEpisodes,
      unlinked: evidence.usage.unlinked,
      attempts: evidence.usage.attempts,
      byRoute: evidence.routes.map(({ consumption: _consumption, ...route }) => route),
      routes: evidence.routes.map(({ consumption: _consumption, ...route }) => route),
    },
    cost,
    outcomes,
    effectiveness,
    guardrails,
    candidates: [] as readonly TokenomicsCandidate[],
    research,
    missing,
    omitted: { candidates: 0, episodes: evidence.omittedEpisodes },
  }
  const maxBytes = deps.maxBytes ?? 64 * 1024
  let kept: TokenomicsCandidate[] = []
  const withOmissionMetadata = (keptCount: number) => {
    const omittedCount = candidates.length - keptCount
    return {
      missing:
        omittedCount === 0
          ? missing
          : [
              ...missing,
              {
                area: 'candidate-bundle',
                reason: `${String(omittedCount)} candidate(s) omitted at the response size cap`,
              },
            ],
      coverage: {
        ...responseWithoutCandidates.coverage,
        ...(candidates.length === 0 ? {} : { candidateCoverage: keptCount / candidates.length }),
      },
    }
  }
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    if (candidate === undefined) continue
    const trial = [...kept, candidate]
    const trialResponse = {
      ...responseWithoutCandidates,
      ...withOmissionMetadata(trial.length),
      candidates: trial,
      omitted: { candidates: candidates.length - trial.length, episodes: evidence.omittedEpisodes },
    }
    if (bytes(trialResponse) <= maxBytes) kept = trial
    else break
  }
  let result: TokenomicsEvidenceResult = {
    ...responseWithoutCandidates,
    ...withOmissionMetadata(kept.length),
    candidates: kept,
    omitted: { candidates: candidates.length - kept.length, episodes: evidence.omittedEpisodes },
  }
  if (bytes(result) > maxBytes) {
    result = {
      ...responseWithoutCandidates,
      sources: sources.map((source) => ({ ...source, provenance: source.provenance.slice(0, 80) })),
      usage: {
        ...responseWithoutCandidates.usage,
        routes: [],
        byRoute: [],
      },
      cost: { ...cost, entries: [], routeCoverage: [] },
      guardrails: { ...guardrails, comparisons: [], checks: [] },
      candidates: [],
      research: { ...research, routes: [] },
      missing: missing
        .slice(0, 8)
        .map((entry) => ({ area: entry.area.slice(0, 80), reason: entry.reason.slice(0, 160) })),
      omitted: { candidates: candidates.length, episodes: evidence.omittedEpisodes },
    }
  }
  if (bytes(result) > maxBytes) {
    result = {
      ...responseWithoutCandidates,
      sources: sources.map((source) => ({ name: source.name, status: source.status })),
      coverage: {
        coverage: evidence.coverage.coverage,
        componentCoverage: evidence.coverage.componentCoverage,
        routeCoverage: evidence.coverage.routeCoverage,
        attemptCoverage: evidence.coverage.attemptCoverage,
        outcomeCoverage: evidence.coverage.outcomeCoverage,
        tariffCoverage: cost.tariffCoverage,
        ...(candidates.length === 0 ? {} : { candidateCoverage: 0 }),
      },
      usage: {
        components: evidence.usage.attributed,
        byRoute: [],
        routes: [],
        attempts: evidence.usage.attempts,
      },
      cost: {
        mode: cost.mode,
        totals: [],
        entries: [],
        unknown: ['response size cap'],
        compatible: cost.compatible,
      },
      guardrails: { comparison: guardrails.comparison, comparisons: [], checks: [] },
      candidates: [],
      research: {
        available: false,
        usage: zeroUsage(),
        coverage: { coverage: 0 },
        cutoff: deps.now,
        partial: true,
        sessions: 0,
        netSaving: 'unknown',
      },
      missing: [
        {
          area: 'response-size',
          reason: 'full aggregate exceeded the size cap; narrow the window or exclusions',
        },
        ...(kept.length < candidates.length
          ? [
              {
                area: 'candidate-bundle',
                reason: `${String(candidates.length - kept.length)} candidate(s) omitted at the response size cap`,
              },
            ]
          : []),
      ],
      omitted: { candidates: candidates.length, episodes: evidence.omittedEpisodes },
    }
  }
  return result
}

export interface TokenomicsEvidenceSeams {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly readConfig: (root: string) => BacklogConfig
  readonly mainRoot: (exec: ToolRunContext) => string | undefined
  readonly callerPrompt: (exec: ToolRunContext) => string | undefined | Promise<string | undefined>
  readonly callerSessionId?: (exec: ToolRunContext) => string | undefined
  readonly now: () => number
  readonly runStart?: (exec: ToolRunContext) => number
  readonly evidenceService?: () => TokenomicsEvidenceSource | undefined
  readonly readWindows?: (checkoutPath: string) => Promise<readonly TokenomicsWindowRecord[]>
  readonly loadTariffs?: (root: string) => Promise<TokenomicsConfigParse>
  readonly candidates?: readonly TokenomicsCandidate[]
  readonly billedCharges?: readonly BilledCharge[]
  readonly maxBytes?: number
  readonly isDirectory?: (path: string) => boolean
}

const JSON_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text' as const, text: renderTokenomicsEvidence(value) },
  ],
} satisfies ToolDefinition['output']

export function buildTokenomicsEvidenceTool(seams: TokenomicsEvidenceSeams): ToolDefinition {
  return {
    name: 'tokenomics_evidence',
    description:
      'Collect the bounded, read-only tokenomics evidence bundle for one observation window of the bound main project. Returns window, mode, sources, coverage, component usage grouped by route, cost uncertainty, outcomes, effectiveness, guardrails, candidates, separate research accounting, missing dimensions, and omitted counts. Refuses callers not bound to the scheduled tokenomics job; never writes, reads no transcript, and exposes no private tariff table.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        window: { type: 'string', enum: [...TOKENOMICS_WINDOW_LABELS] },
        root: { type: 'string' },
        exclude: { type: 'array', items: { type: 'string' } },
      },
      required: [],
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      const record =
        typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {}
      try {
        const callerRoot = seams.resolveRoot(exec)
        const config = seams.readConfig(callerRoot)
        const boundRoot = seams.mainRoot(exec)
        if (boundRoot === undefined) {
          return failure(
            'unbound-project',
            'Run backlog_admin action "bootstrap" so the tokenomics job has its bound main project',
          )
        }
        const exclude = Array.isArray(record.exclude)
          ? record.exclude.filter((value): value is string => typeof value === 'string')
          : undefined
        const callerSessionId = seams.callerSessionId?.(exec)
        return await collectTokenomicsEvidence(
          {
            ...(typeof record.window === 'string' ? { window: record.window } : {}),
            ...(typeof record.root === 'string' ? { root: record.root } : {}),
            ...(exclude === undefined ? {} : { exclude }),
          },
          {
            boundRoot,
            automationCheckout: callerRoot,
            config,
            callerPrompt: (await seams.callerPrompt(exec)) ?? '',
            ...(callerSessionId === undefined ? {} : { callerSessionId }),
            now: seams.now(),
            ...(seams.runStart === undefined ? {} : { runStart: seams.runStart(exec) }),
            ...(seams.evidenceService === undefined ? {} : { source: seams.evidenceService() }),
            ...(seams.readWindows === undefined
              ? {}
              : { loadRecords: () => seams.readWindows?.(callerRoot) ?? Promise.resolve([]) }),
            ...(seams.loadTariffs === undefined ? {} : { loadTariffs: seams.loadTariffs }),
            ...(seams.candidates === undefined ? {} : { candidates: seams.candidates }),
            ...(seams.billedCharges === undefined ? {} : { billedCharges: seams.billedCharges }),
            ...(seams.maxBytes === undefined ? {} : { maxBytes: seams.maxBytes }),
            ...(seams.isDirectory === undefined ? {} : { isDirectory: seams.isDirectory }),
          },
        )
      } catch {
        return failure(
          'host-input',
          'The tokenomics evidence inputs could not be read; restore the Host configuration and retry',
        )
      }
    },
  }
}
