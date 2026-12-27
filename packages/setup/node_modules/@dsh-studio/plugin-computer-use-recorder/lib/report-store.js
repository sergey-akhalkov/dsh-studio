import { REPORT_PROTOCOL, } from './contracts.js';
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Validate the bounded observer payload without trusting Client-supplied shapes. */
export function parseReport(value) {
    if (!isRecord(value) || value.protocol !== REPORT_PROTOCOL)
        return undefined;
    if (typeof value.rendererId !== 'string' ||
        value.rendererId.length === 0 ||
        value.rendererId.length > 128)
        return undefined;
    if (typeof value.generation !== 'number' ||
        !Number.isInteger(value.generation) ||
        value.generation < 1) {
        return undefined;
    }
    if (value.sessionId !== null && typeof value.sessionId !== 'string')
        return undefined;
    if (typeof value.documentVisible !== 'boolean' || typeof value.observedAt !== 'number')
        return undefined;
    const window = value.window;
    if (!isRecord(window))
        return undefined;
    for (const key of [
        'screenX',
        'screenY',
        'outerWidth',
        'outerHeight',
        'innerWidth',
        'innerHeight',
        'dpr',
    ]) {
        if (typeof window[key] !== 'number' || !Number.isFinite(window[key]))
            return undefined;
    }
    if (!Array.isArray(value.previews) || value.previews.length > 32)
        return undefined;
    const previews = [];
    for (const raw of value.previews) {
        if (!isRecord(raw) || !isRecord(raw.rect))
            return undefined;
        const rect = raw.rect;
        if (typeof raw.selector !== 'string' || typeof raw.label !== 'string')
            return undefined;
        if (['visible', 'chromeHidden', 'occluded', 'streaming'].some((key) => typeof raw[key] !== 'boolean'))
            return undefined;
        const numbers = ['x', 'y', 'width', 'height'];
        if (numbers.some((key) => typeof rect[key] !== 'number' || !Number.isFinite(rect[key])))
            return undefined;
        if (typeof raw.sampleMs !== 'number' || raw.sampleMs < 0)
            return undefined;
        for (const key of ['presentedFps', 'maxGapMs']) {
            if (raw[key] !== null &&
                (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])))
                return undefined;
        }
        previews.push({
            selector: raw.selector,
            label: raw.label,
            rect: {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            },
            visible: raw.visible,
            chromeHidden: raw.chromeHidden,
            occluded: raw.occluded,
            streaming: raw.streaming,
            presentedFps: raw.presentedFps,
            maxGapMs: raw.maxGapMs,
            sampleMs: raw.sampleMs,
        });
    }
    return {
        protocol: REPORT_PROTOCOL,
        rendererId: value.rendererId,
        generation: value.generation,
        sessionId: value.sessionId,
        documentVisible: value.documentVisible,
        window: {
            screenX: window.screenX,
            screenY: window.screenY,
            outerWidth: window.outerWidth,
            outerHeight: window.outerHeight,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            dpr: window.dpr,
        },
        previews,
        observedAt: value.observedAt,
    };
}
export class ReportStore {
    #reports = new Map();
    ingest(report, now) {
        const previous = this.#reports.get(report.rendererId);
        if (previous && previous.report.generation >= report.generation)
            return;
        this.#reports.set(report.rendererId, { report, receivedAt: now });
        for (const [id, stored] of this.#reports) {
            if (now - stored.receivedAt > 60_000)
                this.#reports.delete(id);
        }
    }
    latest(sessionId, maxAgeMs, now) {
        const result = [];
        for (const stored of this.#reports.values()) {
            if (now - stored.receivedAt <= maxAgeMs && stored.report.sessionId === sessionId)
                result.push(stored);
        }
        return result.sort((a, b) => b.receivedAt - a.receivedAt);
    }
    all() {
        return [...this.#reports.values()];
    }
}
