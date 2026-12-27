import { describe, expect, it } from 'vitest'
import { parseReport, ReportStore } from '../src/host/report-store.js'

function report() {
  return {
    protocol: 1,
    rendererId: 'renderer-1',
    generation: 1,
    sessionId: 'session-1',
    documentVisible: true,
    window: {
      screenX: 0,
      screenY: 0,
      outerWidth: 1200,
      outerHeight: 800,
      innerWidth: 1200,
      innerHeight: 800,
      dpr: 1,
    },
    previews: [
      {
        selector: 'preview-1',
        label: 'Demo · Window',
        rect: { x: 100, y: 100, width: 640, height: 360 },
        visible: true,
        chromeHidden: true,
        occluded: false,
        streaming: true,
        presentedFps: 30,
        maxGapMs: 33,
        sampleMs: 2500,
      },
    ],
    observedAt: 1000,
  }
}

describe('Client report protocol', () => {
  it('requires a positive observer generation and valid shape', () => {
    expect(parseReport(report())?.sessionId).toBe('session-1')
    expect(parseReport({ ...report(), generation: 0 })).toBeUndefined()
    expect(parseReport({ ...report(), generation: 1.5 })).toBeUndefined()
    expect(parseReport({ ...report(), protocol: 2 })).toBeUndefined()
    expect(parseReport({ ...report(), sessionId: 7 })).toBeUndefined()
    const badRect = report()
    badRect.previews[0]!.rect.width = Number.NaN
    expect(parseReport(badRect)).toBeUndefined()
  })

  it('drops stale/reordered reports from the same renderer', () => {
    const store = new ReportStore()
    const second = parseReport({ ...report(), generation: 2 })!
    const first = parseReport({ ...report(), generation: 1, sessionId: 'old-session' })!
    store.ingest(second, 1_000)
    store.ingest(first, 1_001)
    expect(store.latest('session-1', 1_000, 1_002)).toHaveLength(1)
    expect(store.latest('session-1', 1_000, 1_002)[0]!.report.generation).toBe(2)
    expect(store.latest('old-session', 1_000, 1_002)).toEqual([])
    const third = parseReport({ ...report(), generation: 3 })!
    store.ingest(third, 1_100)
    expect(store.latest('session-1', 1_000, 1_200)[0]!.report.generation).toBe(3)
    expect(store.latest('session-1', 100, 1_300)).toEqual([])
  })
})
