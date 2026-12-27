import {
  type ClientReport,
  MIN_PREFLIGHT_MS,
  type PreviewReport,
  REPORT_PATH,
  REPORT_PROTOCOL,
} from '../host/contracts.js'

interface ClientContext {
  effect?: (callback: () => () => void) => () => void
  get?: (name: string) => unknown
  [key: string]: unknown
}

interface Telemetry {
  stamps: number[]
  last: number
  pending?: boolean
}

const telemetry = new WeakMap<HTMLVideoElement, Telemetry>()
const selectors = new WeakMap<HTMLElement, string>()
let selectorCounter = 0
let sending = false

function telemetryOf(video: HTMLVideoElement): Telemetry {
  let current = telemetry.get(video)
  if (current) return current
  current = { stamps: [], last: 0, pending: false }
  telemetry.set(video, current)
  return current
}

function ensureFrameLoop(video: HTMLVideoElement): void {
  const current = telemetryOf(video)
  const request = (
    video as unknown as {
      requestVideoFrameCallback?: (callback: () => void) => number
    }
  ).requestVideoFrameCallback
  if (typeof request !== 'function' || current.pending) return
  current.pending = true
  const again = (): void => {
    if (!video.isConnected) {
      current.pending = false
      return
    }
    request.call(video, () => {
      const time = performance.now()
      current.last = time
      current.stamps.push(time)
      if (current.stamps.length > 240) current.stamps.shift()
      again()
    })
  }
  again()
}

function telemetrySample(
  video: HTMLVideoElement,
  now: number,
): { presentedFps: number | null; maxGapMs: number | null; sampleMs: number } {
  const current = telemetryOf(video)
  ensureFrameLoop(video)
  // Keep enough history that pruning still leaves the required minimum sample span.
  const windowStart = now - (MIN_PREFLIGHT_MS + 1_000)
  while (current.stamps.length > 0 && current.stamps[0]! < windowStart) current.stamps.shift()
  if (current.stamps.length < 2) return { presentedFps: null, maxGapMs: null, sampleMs: 0 }
  const first = current.stamps[0]!
  const last = current.stamps[current.stamps.length - 1]!
  const span = last - first
  let gap = 0
  for (let i = 1; i < current.stamps.length; i += 1)
    gap = Math.max(gap, current.stamps[i]! - current.stamps[i - 1]!)
  return {
    presentedFps: (current.stamps.length - 1) / (span / 1000),
    maxGapMs: gap,
    sampleMs: span,
  }
}

function currentSessionId(ctx: ClientContext): string | null {
  const get = (name: string): any => {
    if (typeof ctx.get === 'function') {
      try {
        return ctx.get(name)
      } catch {
        return undefined
      }
    }
    return ctx[name]
  }
  const uiSession = get('uiSession')
  const current = uiSession?.adapter?.current?.getSnapshot?.()?.key
  if (typeof current === 'string' && current !== '') return current
  const sessions = get('sessions')
  const byId = sessions?.list?.getSnapshot?.()?.byId
  if (byId && typeof byId === 'object') {
    for (const [id, value] of Object.entries(byId)) {
      if (
        typeof value === 'object' &&
        value !== null &&
        ((value as any).retainedBy?.mainView ?? 0) > 0
      )
        return id
    }
  }
  return null
}

function selectorOf(panel: HTMLElement): string {
  let selector = selectors.get(panel)
  if (!selector) {
    selector = `preview-${++selectorCounter}`
    selectors.set(panel, selector)
  }
  return selector
}

function chromeHidden(panel: HTMLElement): boolean {
  if (panel.matches(':hover')) return false
  const focused = document.activeElement
  return !(focused !== null && panel.contains(focused))
}

function intersects(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

function layerCovers(panel: HTMLElement, rect: DOMRect): boolean {
  const roles =
    '[role="dialog"],[role="alertdialog"],[role="menu"],[role="alert"],[role="status"],[aria-modal="true"]'
  for (const element of document.querySelectorAll<HTMLElement>(roles)) {
    if (panel.contains(element)) continue
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
    const bounds = element.getBoundingClientRect()
    if (bounds.width > 0 && bounds.height > 0 && intersects(rect, bounds)) return true
  }
  for (const other of document.querySelectorAll<HTMLElement>('section[aria-label]')) {
    if (other === panel || !other.querySelector('[data-corner="nw"]')) continue
    const style = getComputedStyle(other)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
    const bounds = other.getBoundingClientRect()
    if (bounds.width > 0 && bounds.height > 0 && intersects(rect, bounds)) return true
  }
  return false
}

function occluded(panel: HTMLElement, rect: DOMRect): boolean {
  const points: Array<[number, number]> = [
    [rect.left + rect.width / 2, rect.top + rect.height / 2],
    [rect.left + rect.width * 0.25, rect.top + rect.height * 0.25],
    [rect.left + rect.width * 0.75, rect.top + rect.height * 0.25],
    [rect.left + rect.width * 0.25, rect.top + rect.height * 0.75],
    [rect.left + rect.width * 0.75, rect.top + rect.height * 0.75],
  ]
  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return true
    const top = document.elementFromPoint(x, y)
    if (!top || !panel.contains(top)) return true
  }
  return layerCovers(panel, rect)
}

function readPreviews(now: number): PreviewReport[] {
  const result: PreviewReport[] = []
  const panels = document.querySelectorAll<HTMLElement>('section[aria-label]')
  for (const panel of panels) {
    if (
      !['nw', 'ne', 'sw', 'se'].every((corner) => panel.querySelector(`[data-corner="${corner}"]`))
    )
      continue
    const video = panel.querySelector<HTMLVideoElement>('video')
    if (!video) continue
    const rect = panel.getBoundingClientRect()
    const style = getComputedStyle(panel)
    const visible =
      panel.isConnected &&
      document.visibilityState === 'visible' &&
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden'
    const sample = telemetrySample(video, now)
    const streaming =
      panel.getAttribute('aria-busy') !== 'true' &&
      !video.paused &&
      (video.readyState >= 2 || video.videoWidth > 0)
    result.push({
      selector: selectorOf(panel),
      label: panel.getAttribute('aria-label') ?? '',
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      visible,
      chromeHidden: chromeHidden(panel),
      occluded: occluded(panel, rect),
      streaming,
      ...sample,
    })
  }
  return result
}

function rendererId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `renderer-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
}

/** Observe visible preview panels in this Desktop renderer and report geometry to the Host. */
export function apply(ctx: ClientContext): void {
  const renderer = rendererId()
  let generation = 0
  const send = async (): Promise<void> => {
    if (sending) return
    const sessionId = currentSessionId(ctx)
    if (sessionId === null) return
    sending = true
    try {
      const payload: ClientReport = {
        protocol: REPORT_PROTOCOL,
        rendererId: renderer,
        generation: ++generation,
        sessionId,
        documentVisible: document.visibilityState === 'visible',
        window: {
          screenX: window.screenX,
          screenY: window.screenY,
          outerWidth: window.outerWidth,
          outerHeight: window.outerHeight,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          dpr: window.devicePixelRatio || 1,
        },
        previews: readPreviews(performance.now()),
        observedAt: Date.now(),
      }
      await fetch(REPORT_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } catch {
      // Host may be unloading or the session may be switching; the next report retries.
    } finally {
      sending = false
    }
  }
  const timer = window.setInterval(() => {
    void send()
  }, 250)
  void send()
  const stop = (): void => {
    window.clearInterval(timer)
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => stop)
  else window.addEventListener('beforeunload', stop, { once: true })
}
