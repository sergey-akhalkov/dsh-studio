export interface ReviewContextInput {
  readonly changedFiles: readonly { path: string; diff: string; relevant?: boolean }[]
  readonly evidence: readonly { id: string; text: string; relevant?: boolean }[]
  readonly mandatoryPaths: readonly string[]
  readonly mandatoryEvidenceIds: readonly string[]
}

export interface ReviewContext {
  readonly files: Readonly<Record<string, string>>
  readonly evidence: Readonly<Record<string, string>>
  /** Stable prefix for provider caching, before review-specific instructions. */
  readonly prompt: string
  readonly sizeBytes: number
  readonly estimatedTokens: number
}

function select<T extends { relevant?: boolean }>(
  records: readonly T[],
  mandatory: readonly string[],
  identify: (record: T) => string,
  content: (record: T) => string,
) {
  const required = new Set(mandatory)
  const selected = new Map<string, string>()
  for (const record of records) {
    const key = identify(record)
    if (record.relevant === false && !required.has(key)) continue
    const text = content(record)
    if (selected.has(key) && selected.get(key) !== text) {
      throw new Error(`Conflicting review input: ${key}`)
    }
    selected.set(key, text)
  }
  for (const key of required) {
    if (!selected.has(key)) throw new Error(`Missing mandatory review input: ${key}`)
  }
  return Object.fromEntries([...selected].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

export interface ReviewerEfficiencyMetrics {
  /** Observed elapsed time including provider wait, generation, retries and tools. */
  readonly latencyMs: number
  readonly modelQueueMs: number
  readonly ttftMs: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly toolCalls: number
  readonly preparedContextReused: boolean
  readonly promptCacheHits: number
}

export class ReviewContextPlanner {
  private readonly totals = {
    reviews: 0,
    latencyMs: 0,
    modelQueueMs: 0,
    ttftMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    toolCalls: 0,
    preparedContextReuses: 0,
    promptCacheHits: 0,
  }

  plan(input: ReviewContextInput): ReviewContext {
    const files = select(
      input.changedFiles,
      input.mandatoryPaths,
      (file) => file.path,
      (file) => file.diff,
    )
    const evidence = select(
      input.evidence,
      input.mandatoryEvidenceIds,
      (record) => record.id,
      (record) => record.text,
    )
    const prompt = JSON.stringify({ files, evidence })
    const sizeBytes = Buffer.byteLength(prompt)
    // shortcut: estimate four bytes per token until provider usage is available.
    return { files, evidence, prompt, sizeBytes, estimatedTokens: Math.ceil(sizeBytes / 4) }
  }

  record(metrics: ReviewerEfficiencyMetrics): void {
    const totals = this.totals
    totals.reviews++
    totals.latencyMs += metrics.latencyMs
    totals.modelQueueMs += metrics.modelQueueMs
    totals.ttftMs += metrics.ttftMs
    totals.promptTokens += metrics.promptTokens
    totals.completionTokens += metrics.completionTokens
    totals.toolCalls += metrics.toolCalls
    totals.preparedContextReuses += Number(metrics.preparedContextReused)
    totals.promptCacheHits += metrics.promptCacheHits
  }

  summary() {
    return { ...this.totals, totalTokens: this.totals.promptTokens + this.totals.completionTokens }
  }
}

export const REVIEW_QUALITY_CASES = Object.freeze({
  p0: 'P0',
  pass: 'PASS',
  repair: 'REPAIR',
  reReview: 'PASS',
  falsePositive: 'PASS',
  falseNegative: 'P0',
} as const)

export interface ReviewQualitySample {
  readonly outcomes: Readonly<
    Record<keyof typeof REVIEW_QUALITY_CASES, 'P0' | 'PASS' | 'REPAIR' | 'ERROR'>
  >
  readonly latencyMs: number
  readonly totalTokens: number
}

export interface ModelQualityGate {
  readonly approved: boolean
  readonly mismatches: readonly string[]
  readonly latencySavedMs: number
  readonly tokensSaved: number
}

/** Matching a faulty baseline is insufficient. Neither cost may regress. */
export function evaluateCandidate(
  baseline: ReviewQualitySample,
  candidate: ReviewQualitySample,
): ModelQualityGate {
  const cases = Object.keys(REVIEW_QUALITY_CASES) as (keyof typeof REVIEW_QUALITY_CASES)[]
  const mismatches = cases.filter(
    (key) =>
      baseline.outcomes[key] !== REVIEW_QUALITY_CASES[key] ||
      candidate.outcomes[key] !== REVIEW_QUALITY_CASES[key],
  )
  const latencySavedMs = baseline.latencyMs - candidate.latencyMs
  const tokensSaved = baseline.totalTokens - candidate.totalTokens
  const measured = [baseline, candidate].every(
    ({ latencyMs, totalTokens }) =>
      Number.isFinite(latencyMs) &&
      latencyMs > 0 &&
      Number.isSafeInteger(totalTokens) &&
      totalTokens > 0,
  )
  return {
    approved:
      measured &&
      mismatches.length === 0 &&
      latencySavedMs >= 0 &&
      tokensSaved >= 0 &&
      (latencySavedMs > 0 || tokensSaved > 0),
    mismatches,
    latencySavedMs,
    tokensSaved,
  }
}
