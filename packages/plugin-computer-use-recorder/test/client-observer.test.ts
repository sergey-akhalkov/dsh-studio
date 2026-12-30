import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/observer.js'

function previewMarkup(label = 'Demo · Window'): string {
  return `<section aria-label="${label}">
    <div><div></div><span></span></div>
    <video></video>
    <div data-corner="nw"></div><div data-corner="ne"></div>
    <div data-corner="sw"></div><div data-corner="se"></div>
  </section>`
}

async function harness(
  markup: string,
  sessionRef: { current: string | null } = { current: 'session-1' },
) {
  const window = new Window({ url: 'http://127.0.0.1:64291' })
  const document = window.document
  document.body.innerHTML = markup
  const video = document.querySelector('video')
  const frameCallbacks: Array<() => void> = []
  if (video) {
    Object.defineProperty(video, 'readyState', { configurable: true, value: 4 })
    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 })
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 360 })
    Object.defineProperty(video, 'requestVideoFrameCallback', {
      configurable: true,
      value: (callback: () => void) => {
        frameCallbacks.push(callback)
        return frameCallbacks.length
      },
    })
  }
  for (const panel of document.querySelectorAll('section')) {
    Object.defineProperty(panel, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 100,
        y: 100,
        left: 100,
        top: 100,
        width: 640,
        height: 360,
        right: 740,
        bottom: 460,
        toJSON: () => ({}),
      }),
    })
  }
  document.elementFromPoint = () => document.querySelector('section')
  const calls: Array<Record<string, unknown>> = []
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('getComputedStyle', window.getComputedStyle.bind(window))
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return { ok: true, status: 204 } as Response
  })
  const disposers: Array<() => void> = []
  let effectCallback: (() => () => void) | undefined
  let mockNow = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => mockNow)
  const initialMarkup = document.body.innerHTML
  apply({
    effect(callback: () => () => void) {
      effectCallback = callback
      return () => undefined
    },
    get(name: string) {
      if (name === 'uiSession') {
        return { adapter: { current: { getSnapshot: () => ({ key: sessionRef.current }) } } }
      }
      return undefined
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  return {
    calls,
    initialMarkup,
    dispose() {
      disposers.push(effectCallback?.() ?? (() => undefined))
      for (const dispose of disposers) dispose()
      window.close()
    },
    async pumpFrames(count: number, stepMs: number) {
      for (let index = 0; index < count; index += 1) {
        const callback = frameCallbacks.shift()
        if (!callback) break
        mockNow += stepMs
        callback()
      }
    },
    advanceClock(ms: number) {
      mockNow += ms
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('recorder Client observer', () => {
  it('reports a visible preview, its label and session without touching the preview', async () => {
    const panel = await harness(previewMarkup())
    const report = panel.calls[0] as {
      protocol: number
      sessionId: string
      previews: Array<Record<string, unknown>>
    }
    expect(report.protocol).toBe(1)
    expect(report.sessionId).toBe('session-1')
    expect(report.previews).toHaveLength(1)
    expect(report.previews[0]).toMatchObject({
      label: 'Demo · Window',
      visible: true,
      chromeHidden: true,
      occluded: false,
      streaming: true,
      rect: { x: 100, y: 100, width: 640, height: 360 },
    })
    expect(typeof report.previews[0]!.selector).toBe('string')
    expect(document.body.innerHTML).toBe(panel.initialMarkup)
    panel.dispose()
  })

  it('reports duplicates separately and ignores markup without a video or all resize handles', async () => {
    const noVideo = previewMarkup('No video').replace('<video></video>', '')
    const noCorner = previewMarkup('No corner').replace('<div data-corner="se"></div>', '')
    const panel = await harness(
      `${previewMarkup('Same · Label')}${previewMarkup('Same · Label')}${noVideo}${noCorner}`,
    )
    const report = panel.calls[0] as { previews: Array<{ label: string; selector: string }> }
    expect(report.previews).toHaveLength(2)
    expect(new Set(report.previews.map((item) => item.selector)).size).toBe(2)
    panel.dispose()
  })

  it('marks chrome visible on hover and occlusion when another element is on top', async () => {
    const panel = await harness(previewMarkup())
    const section = document.querySelector('section')!
    Object.defineProperty(section, 'matches', {
      configurable: true,
      value: (selector: string) => selector === ':hover',
    })
    await new Promise((resolve) => setTimeout(resolve, 260))
    const latest = panel.calls[panel.calls.length - 1] as {
      previews: Array<Record<string, unknown>>
    }
    expect(latest.previews[0]!.chromeHidden).toBe(false)
    Object.defineProperty(section, 'matches', { configurable: true, value: () => false })
    document.elementFromPoint = () => document.createElement('div')
    await new Promise((resolve) => setTimeout(resolve, 260))
    const occluded = panel.calls[panel.calls.length - 1] as {
      previews: Array<Record<string, unknown>>
    }
    expect(occluded.previews[0]!.occluded).toBe(true)
    panel.dispose()
  })

  it('reports preview presentation cadence and stops reporting after disposal', async () => {
    const panel = await harness(previewMarkup())
    await panel.pumpFrames(70, 33)
    await new Promise((resolve) => setTimeout(resolve, 280))
    const latest = panel.calls[panel.calls.length - 1] as {
      previews: Array<{ presentedFps: number | null; maxGapMs: number | null; sampleMs: number }>
    }
    const preview = latest.previews[0]!
    expect(preview.presentedFps).not.toBeNull()
    expect(preview.presentedFps!).toBeGreaterThan(25)
    expect(preview.presentedFps!).toBeLessThan(35)
    expect(preview.maxGapMs).toBe(33)
    expect(preview.sampleMs).toBeGreaterThanOrEqual(2_000)
    panel.advanceClock(3_000)
    await new Promise((resolve) => setTimeout(resolve, 280))
    const stalled = panel.calls[panel.calls.length - 1] as {
      previews: Array<{ presentedFps: number | null; sampleMs: number }>
    }
    expect(stalled.previews[0]!.presentedFps).toBeNull()
    expect(stalled.previews[0]!.sampleMs).toBe(0)
    const beforeDispose = panel.calls.length
    panel.dispose()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(panel.calls.length).toBe(beforeDispose)
  })

  it('follows the displayed session and skips reports without a session association', async () => {
    const session = { current: 'session-1' as string | null }
    const panel = await harness(previewMarkup(), session)
    const first = panel.calls[0] as { sessionId: string; generation: number }
    expect(first.sessionId).toBe('session-1')
    expect(first.generation).toBe(1)
    session.current = 'session-2'
    await new Promise((resolve) => setTimeout(resolve, 280))
    const second = panel.calls[panel.calls.length - 1] as { sessionId: string; generation: number }
    expect(second.sessionId).toBe('session-2')
    expect(second.generation).toBeGreaterThan(first.generation)
    session.current = null
    await new Promise((resolve) => setTimeout(resolve, 280))
    const count = panel.calls.length
    await new Promise((resolve) => setTimeout(resolve, 280))
    expect(panel.calls.length).toBe(count)
    panel.dispose()
  })

  it('detects a pointer-events-disabled dialog layer overlapping the preview', async () => {
    const panel = await harness(`${previewMarkup()}<div role="dialog" id="modal"></div>`)
    const modal = document.getElementById('modal')!
    modal.style.pointerEvents = 'none'
    Object.defineProperty(modal, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 200,
        y: 150,
        left: 200,
        top: 150,
        width: 200,
        height: 100,
        right: 400,
        bottom: 250,
        toJSON: () => ({}),
      }),
    })
    await new Promise((resolve) => setTimeout(resolve, 280))
    const latest = panel.calls[panel.calls.length - 1] as {
      previews: Array<{ occluded: boolean }>
    }
    expect(latest.previews[0]!.occluded).toBe(true)
    panel.dispose()
  })
})
