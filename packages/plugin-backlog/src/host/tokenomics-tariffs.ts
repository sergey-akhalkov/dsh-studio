import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { TOKENOMICS_TARIFF_RELATIVE_PATH } from './tokenomics-contract.js'

/**
 * Optional owner-managed machine-local tariffs. No built-in prices, currency
 * conversion, or inference from model names exists here; diagnostics identify
 * fields without echoing private values.
 */

export type TariffBillingMode = 'metered' | 'subscription' | 'quota' | 'unknown'

export interface TariffEntry {
  readonly provider: string
  readonly model: string
  readonly billingMode: TariffBillingMode
  readonly currency?: string
  readonly effectiveFrom: string
  readonly effectiveTo?: string
  readonly inputPerMillion?: number
  readonly cacheReadPerMillion?: number
  readonly cacheWritePerMillion?: number
  readonly outputPerMillion?: number
  readonly subscriptionAmount?: number
  readonly quotaUnit?: string
  readonly allocationBasis?: string
  readonly billingPeriodFrom?: string
  readonly billingPeriodTo?: string
  readonly billingPeriodQuotaUnits?: number
}

export interface TariffDiagnostic {
  readonly path: string
  readonly message: string
}

export interface TokenomicsConfigParse {
  readonly ok: boolean
  readonly present: boolean
  readonly entries: readonly TariffEntry[]
  readonly diagnostics: readonly TariffDiagnostic[]
}

export interface TariffRoute {
  readonly provider: string
  readonly model: string
}

export type TariffResolution =
  | { readonly ok: true; readonly tariff: TariffEntry }
  | {
      readonly ok: false
      readonly reason: 'absent' | 'unmatched' | 'ambiguous' | 'invalid'
      readonly diagnostic?: string
    }

const ROOT_KEYS = new Set(['tariffs'])
const ENTRY_KEYS = new Set([
  'provider',
  'model',
  'billingMode',
  'currency',
  'effectiveFrom',
  'effectiveTo',
  'inputPerMillion',
  'cacheReadPerMillion',
  'cacheWritePerMillion',
  'outputPerMillion',
  'subscriptionAmount',
  'quotaUnit',
  'allocationBasis',
  'billingPeriodFrom',
  'billingPeriodTo',
  'billingPeriodQuotaUnits',
])
const BILLING_MODES: ReadonlySet<string> = new Set(['metered', 'subscription', 'quota', 'unknown'])
const ISO_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** Strict ISO timestamp with a real calendar date (rejects 2026-02-31 and invalid clock fields). */
export function parseIsoTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const match = ISO_TIMESTAMP.exec(value)
  if (match === null) return undefined
  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    offsetHour,
    offsetMinute,
  ] = match
  if (
    yearText === undefined ||
    monthText === undefined ||
    dayText === undefined ||
    hourText === undefined ||
    minuteText === undefined ||
    secondText === undefined
  ) {
    return undefined
  }
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  const second = Number(secondText)
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return undefined
  const calendar = new Date(Date.UTC(year, month - 1, day))
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return undefined
  }
  if (
    (offsetHour !== undefined && Number(offsetHour) > 23) ||
    (offsetMinute !== undefined && Number(offsetMinute) > 59)
  ) {
    return undefined
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function timestamp(value: unknown): number | undefined {
  return parseIsoTimestamp(value)
}

function rate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function absentOr(
  record: Record<string, unknown>,
  key: string,
  at: string,
  valid: (value: unknown) => boolean,
  message: string,
  diagnostics: TariffDiagnostic[],
): void {
  if (record[key] === undefined) return
  if (!valid(record[key])) diagnostics.push({ path: `${at}.${key}`, message })
}

function parseEntry(
  value: unknown,
  index: number,
  diagnostics: TariffDiagnostic[],
): TariffEntry | undefined {
  const at = `tariffs[${index}]`
  if (!isRecord(value)) {
    diagnostics.push({ path: at, message: 'entry must be an object' })
    return undefined
  }
  let valid = true
  for (const key of Object.keys(value)) {
    if (!ENTRY_KEYS.has(key)) {
      diagnostics.push({ path: `${at}.${key}`, message: 'unknown tariff field' })
      valid = false
    }
  }
  const fail = (key: string, message: string): void => {
    diagnostics.push({ path: `${at}.${key}`, message })
    valid = false
  }
  if (!nonEmpty(value.provider)) fail('provider', 'provider must be a non-empty route identifier')
  if (!nonEmpty(value.model)) fail('model', 'model must be a non-empty route identifier')
  if (typeof value.billingMode !== 'string' || !BILLING_MODES.has(value.billingMode)) {
    fail('billingMode', 'billingMode must be metered, subscription, quota, or unknown')
  }
  if (value.currency !== undefined && !nonEmpty(value.currency)) {
    fail('currency', 'currency must be a non-empty identifier')
  }
  const from = timestamp(value.effectiveFrom)
  if (from === undefined) {
    fail('effectiveFrom', 'effectiveFrom must be a valid ISO timestamp')
  }
  const to = value.effectiveTo === undefined ? undefined : timestamp(value.effectiveTo)
  if (value.effectiveTo !== undefined && to === undefined) {
    fail('effectiveTo', 'effectiveTo must be a valid ISO timestamp')
  }
  if (from !== undefined && to !== undefined && to <= from) {
    fail('effectiveTo', 'effectiveTo must be later than effectiveFrom')
  }
  const isRate = (entry: unknown): boolean => rate(entry)
  const numericKeys: readonly [string, (entry: unknown) => boolean, string][] = [
    ['inputPerMillion', isRate, 'rate must be finite and non-negative'],
    ['cacheReadPerMillion', isRate, 'rate must be finite and non-negative'],
    ['cacheWritePerMillion', isRate, 'rate must be finite and non-negative'],
    ['outputPerMillion', isRate, 'rate must be finite and non-negative'],
    ['subscriptionAmount', isRate, 'subscriptionAmount must be finite and non-negative'],
    [
      'billingPeriodQuotaUnits',
      (entry) => typeof entry === 'number' && Number.isFinite(entry) && entry > 0,
      'billingPeriodQuotaUnits must be finite and positive',
    ],
  ]
  for (const [key, validator, message] of numericKeys) {
    const before = diagnostics.length
    absentOr(value, key, at, validator, message, diagnostics)
    if (diagnostics.length > before) valid = false
  }
  for (const key of [
    'inputPerMillion',
    'cacheReadPerMillion',
    'cacheWritePerMillion',
    'outputPerMillion',
    'subscriptionAmount',
  ] as const) {
    if (rate(value[key]) && value.currency === undefined) {
      fail('currency', 'monetary tariff values require a currency')
    }
  }
  for (const key of ['quotaUnit', 'allocationBasis'] as const) {
    if (value[key] !== undefined && !nonEmpty(value[key])) fail(key, `${key} must be non-empty`)
  }
  const periodFrom =
    value.billingPeriodFrom === undefined ? undefined : timestamp(value.billingPeriodFrom)
  const periodTo =
    value.billingPeriodTo === undefined ? undefined : timestamp(value.billingPeriodTo)
  if (value.billingPeriodFrom !== undefined && periodFrom === undefined) {
    fail('billingPeriodFrom', 'billingPeriodFrom must be a valid ISO timestamp')
  }
  if (value.billingPeriodTo !== undefined && periodTo === undefined) {
    fail('billingPeriodTo', 'billingPeriodTo must be a valid ISO timestamp')
  }
  if (periodFrom !== undefined && periodTo !== undefined && periodTo <= periodFrom) {
    fail('billingPeriodTo', 'billingPeriodTo must be later than billingPeriodFrom')
  }
  if (!valid) return undefined
  return {
    provider: String(value.provider).trim(),
    model: String(value.model).trim(),
    billingMode: value.billingMode as TariffBillingMode,
    ...(value.currency === undefined ? {} : { currency: String(value.currency).trim() }),
    effectiveFrom: String(value.effectiveFrom),
    ...(value.effectiveTo === undefined ? {} : { effectiveTo: String(value.effectiveTo) }),
    ...(value.inputPerMillion === undefined
      ? {}
      : { inputPerMillion: value.inputPerMillion as number }),
    ...(value.cacheReadPerMillion === undefined
      ? {}
      : { cacheReadPerMillion: value.cacheReadPerMillion as number }),
    ...(value.cacheWritePerMillion === undefined
      ? {}
      : { cacheWritePerMillion: value.cacheWritePerMillion as number }),
    ...(value.outputPerMillion === undefined
      ? {}
      : { outputPerMillion: value.outputPerMillion as number }),
    ...(value.subscriptionAmount === undefined
      ? {}
      : { subscriptionAmount: value.subscriptionAmount as number }),
    ...(value.quotaUnit === undefined ? {} : { quotaUnit: String(value.quotaUnit).trim() }),
    ...(value.allocationBasis === undefined
      ? {}
      : { allocationBasis: String(value.allocationBasis).trim() }),
    ...(value.billingPeriodFrom === undefined
      ? {}
      : { billingPeriodFrom: String(value.billingPeriodFrom) }),
    ...(value.billingPeriodTo === undefined
      ? {}
      : { billingPeriodTo: String(value.billingPeriodTo) }),
    ...(value.billingPeriodQuotaUnits === undefined
      ? {}
      : { billingPeriodQuotaUnits: value.billingPeriodQuotaUnits as number }),
  }
}

function overlaps(left: TariffEntry, right: TariffEntry): boolean {
  if (left.provider !== right.provider || left.model !== right.model) return false
  const leftFrom = Date.parse(left.effectiveFrom)
  const rightFrom = Date.parse(right.effectiveFrom)
  const leftTo =
    left.effectiveTo === undefined ? Number.POSITIVE_INFINITY : Date.parse(left.effectiveTo)
  const rightTo =
    right.effectiveTo === undefined ? Number.POSITIVE_INFINITY : Date.parse(right.effectiveTo)
  return leftFrom < rightTo && rightFrom < leftTo
}

/** Parse optional `.dsh/tokenomics.json`; invalid entries never hide valid unrelated ones. */
export function parseTokenomicsConfig(text: string | undefined): TokenomicsConfigParse {
  if (text === undefined || text.trim() === '') {
    return { ok: true, present: false, entries: [], diagnostics: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return {
      ok: false,
      present: true,
      entries: [],
      diagnostics: [{ path: 'tariffs', message: 'tokenomics configuration is not valid JSON' }],
    }
  }
  const diagnostics: TariffDiagnostic[] = []
  if (!isRecord(parsed)) {
    return {
      ok: false,
      present: true,
      entries: [],
      diagnostics: [{ path: 'tariffs', message: 'configuration root must be an object' }],
    }
  }
  for (const key of Object.keys(parsed)) {
    if (!ROOT_KEYS.has(key)) {
      diagnostics.push({ path: key, message: 'unknown configuration field' })
    }
  }
  if (!Array.isArray(parsed.tariffs)) {
    diagnostics.push({ path: 'tariffs', message: 'tariffs must be an array' })
    return { ok: false, present: true, entries: [], diagnostics }
  }
  const entries: TariffEntry[] = []
  parsed.tariffs.forEach((raw, index) => {
    const entry = parseEntry(raw, index, diagnostics)
    if (entry !== undefined) entries.push(entry)
  })
  for (let left = 0; left < entries.length; left += 1) {
    for (let right = left + 1; right < entries.length; right += 1) {
      const a = entries[left]
      const b = entries[right]
      if (a === undefined || b === undefined || !overlaps(a, b)) continue
      diagnostics.push({
        path: `tariffs[${String(right)}].effectiveFrom`,
        message: `overlaps another interval for the same route at tariffs[${String(left)}]`,
      })
    }
  }
  return {
    ok: diagnostics.length === 0,
    present: true,
    entries,
    diagnostics,
  }
}

/** Resolve one tariff by explicit provider, model, and consumption time. */
export function resolveTariff(
  entries: readonly TariffEntry[],
  route: TariffRoute,
  at: number,
): TariffResolution {
  if (!Number.isFinite(at))
    return { ok: false, reason: 'invalid', diagnostic: 'consumption time is invalid' }
  if (route.provider.trim() === '' || route.model.trim() === '') {
    return { ok: false, reason: 'invalid', diagnostic: 'route provider and model are required' }
  }
  const matchingRoute = entries.filter(
    (entry) => entry.provider === route.provider && entry.model === route.model,
  )
  if (matchingRoute.length === 0) return { ok: false, reason: 'unmatched' }
  // Any overlap on the matched route makes that route's price ambiguous even at a timestamp covered by one entry.
  for (let left = 0; left < matchingRoute.length; left += 1) {
    for (let right = left + 1; right < matchingRoute.length; right += 1) {
      const a = matchingRoute[left]
      const b = matchingRoute[right]
      if (a !== undefined && b !== undefined && overlaps(a, b)) {
        return {
          ok: false,
          reason: 'ambiguous',
          diagnostic: 'overlapping tariff intervals for the same provider and model',
        }
      }
    }
  }
  for (const entry of matchingRoute) {
    const from = timestamp(entry.effectiveFrom)
    const to = entry.effectiveTo === undefined ? undefined : timestamp(entry.effectiveTo)
    if (
      from === undefined ||
      (entry.effectiveTo !== undefined && to === undefined) ||
      (to !== undefined && to <= from)
    ) {
      return { ok: false, reason: 'invalid', diagnostic: 'invalid or inverted tariff interval' }
    }
    if (at >= from && (to === undefined || at < to)) {
      return { ok: true, tariff: entry }
    }
  }
  return { ok: false, reason: 'unmatched' }
}

/** Read optional owner configuration from `<bound main checkout>/.dsh/tokenomics.json`. */
export async function loadTokenomicsConfig(root: string): Promise<TokenomicsConfigParse> {
  let text: string
  try {
    text = await readFile(join(root, TOKENOMICS_TARIFF_RELATIVE_PATH), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, present: false, entries: [], diagnostics: [] }
    }
    return {
      ok: false,
      present: true,
      entries: [],
      diagnostics: [{ path: 'tariffs', message: 'tokenomics configuration could not be read' }],
    }
  }
  return parseTokenomicsConfig(text)
}
