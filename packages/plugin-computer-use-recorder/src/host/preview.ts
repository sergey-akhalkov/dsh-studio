import {
  type ClientReport,
  MAX_PRESENTATION_GAP_MS,
  MIN_PREFLIGHT_MS,
  MIN_PRESENTED_FPS,
  type PreviewReport,
  REPORT_LEASE_MS,
  type StoredReport,
} from './contracts.js'

export interface SelectedPreview {
  report: ClientReport
  preview: PreviewReport
  receivedAt: number
}

export type Selection =
  | { kind: 'selected'; value: SelectedPreview }
  | { kind: 'none' }
  | { kind: 'target_required'; choices: Array<{ selector: string; label: string }> }

export function previewHealthy(preview: PreviewReport): boolean {
  return (
    preview.visible &&
    preview.chromeHidden &&
    !preview.occluded &&
    preview.streaming &&
    preview.rect.width > 0 &&
    preview.rect.height > 0 &&
    preview.presentedFps !== null &&
    preview.presentedFps >= MIN_PRESENTED_FPS &&
    preview.maxGapMs !== null &&
    preview.maxGapMs <= MAX_PRESENTATION_GAP_MS &&
    preview.sampleMs >= MIN_PREFLIGHT_MS
  )
}

export function eligiblePreviews(
  reports: readonly StoredReport[],
  sessionId: string,
  now: number,
  maxAgeMs = REPORT_LEASE_MS,
): SelectedPreview[] {
  const result: SelectedPreview[] = []
  for (const stored of reports) {
    if (now - stored.receivedAt > maxAgeMs) continue
    if (!stored.report.documentVisible || stored.report.sessionId !== sessionId) continue
    for (const preview of stored.report.previews) {
      if (previewHealthy(preview)) {
        result.push({ report: stored.report, preview, receivedAt: stored.receivedAt })
      }
    }
  }
  return result
}

export function choosePreview(
  reports: readonly StoredReport[],
  sessionId: string,
  now: number,
  target?: string,
): Selection {
  let candidates = eligiblePreviews(reports, sessionId, now)
  if (target !== undefined) {
    candidates = candidates.filter(
      (item) => item.preview.selector === target || item.preview.label === target,
    )
  }
  if (candidates.length === 0) return { kind: 'none' }
  if (candidates.length > 1) {
    return {
      kind: 'target_required',
      choices: candidates.map((item) => ({
        selector: item.preview.selector,
        label: item.preview.label,
      })),
    }
  }
  return { kind: 'selected', value: candidates[0]! }
}

export function samePreview(a: PreviewReport, b: PreviewReport): boolean {
  return (
    a.selector === b.selector &&
    Math.abs(a.rect.x - b.rect.x) < 0.75 &&
    Math.abs(a.rect.y - b.rect.y) < 0.75 &&
    Math.abs(a.rect.width - b.rect.width) < 0.75 &&
    Math.abs(a.rect.height - b.rect.height) < 0.75
  )
}
