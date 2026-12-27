import {
  type ClientReport,
  type PreviewReport,
  REPORT_PROTOCOL,
  type ReportStoreLike,
  type StoredReport,
} from './contracts.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validate the bounded observer payload without trusting Client-supplied shapes. */
export function parseReport(value: unknown): ClientReport | undefined {
  if (!isRecord(value) || value.protocol !== REPORT_PROTOCOL) return undefined
  if (
    typeof value.rendererId !== 'string' ||
    value.rendererId.length === 0 ||
    value.rendererId.length > 128
  )
    return undefined
  if (
    typeof value.generation !== 'number' ||
    !Number.isInteger(value.generation) ||
    value.generation < 1
  ) {
    return undefined
  }
  if (value.sessionId !== null && typeof value.sessionId !== 'string') return undefined
  if (typeof value.documentVisible !== 'boolean' || typeof value.observedAt !== 'number')
    return undefined
  const window = value.window
  if (!isRecord(window)) return undefined
  for (const key of [
    'screenX',
    'screenY',
    'outerWidth',
    'outerHeight',
    'innerWidth',
    'innerHeight',
    'dpr',
  ]) {
    if (typeof window[key] !== 'number' || !Number.isFinite(window[key] as number)) return undefined
  }
  if (!Array.isArray(value.previews) || value.previews.length > 32) return undefined
  const previews: PreviewReport[] = []
  for (const raw of value.previews) {
    if (!isRecord(raw) || !isRecord(raw.rect)) return undefined
    const rect = raw.rect
    if (typeof raw.selector !== 'string' || typeof raw.label !== 'string') return undefined
    if (
      ['visible', 'chromeHidden', 'occluded', 'streaming'].some(
        (key) => typeof raw[key] !== 'boolean',
      )
    )
      return undefined
    const numbers = ['x', 'y', 'width', 'height']
    if (
      numbers.some((key) => typeof rect[key] !== 'number' || !Number.isFinite(rect[key] as number))
    )
      return undefined
    if (typeof raw.sampleMs !== 'number' || raw.sampleMs < 0) return undefined
    for (const key of ['presentedFps', 'maxGapMs']) {
      if (
        raw[key] !== null &&
        (typeof raw[key] !== 'number' || !Number.isFinite(raw[key] as number))
      )
        return undefined
    }
    previews.push({
      selector: raw.selector,
      label: raw.label,
      rect: {
        x: rect.x as number,
        y: rect.y as number,
        width: rect.width as number,
        height: rect.height as number,
      },
      visible: raw.visible as boolean,
      chromeHidden: raw.chromeHidden as boolean,
      occluded: raw.occluded as boolean,
      streaming: raw.streaming as boolean,
      presentedFps: raw.presentedFps as number | null,
      maxGapMs: raw.maxGapMs as number | null,
      sampleMs: raw.sampleMs,
    })
  }
  return {
    protocol: REPORT_PROTOCOL,
    rendererId: value.rendererId,
    generation: value.generation,
    sessionId: value.sessionId,
    documentVisible: value.documentVisible,
    window: {
      screenX: window.screenX as number,
      screenY: window.screenY as number,
      outerWidth: window.outerWidth as number,
      outerHeight: window.outerHeight as number,
      innerWidth: window.innerWidth as number,
      innerHeight: window.innerHeight as number,
      dpr: window.dpr as number,
    },
    previews,
    observedAt: value.observedAt,
  }
}

export class ReportStore implements ReportStoreLike {
  readonly #reports = new Map<string, StoredReport>()

  ingest(report: ClientReport, now: number): void {
    const previous = this.#reports.get(report.rendererId)
    if (previous && previous.report.generation >= report.generation) return
    this.#reports.set(report.rendererId, { report, receivedAt: now })
    for (const [id, stored] of this.#reports) {
      if (now - stored.receivedAt > 60_000) this.#reports.delete(id)
    }
  }

  latest(sessionId: string, maxAgeMs: number, now: number): StoredReport[] {
    const result: StoredReport[] = []
    for (const stored of this.#reports.values()) {
      if (now - stored.receivedAt <= maxAgeMs && stored.report.sessionId === sessionId)
        result.push(stored)
    }
    return result.sort((a, b) => b.receivedAt - a.receivedAt)
  }

  all(): StoredReport[] {
    return [...this.#reports.values()]
  }
}
