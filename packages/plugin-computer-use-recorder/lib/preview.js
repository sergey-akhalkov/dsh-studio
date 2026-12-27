import { MAX_PRESENTATION_GAP_MS, MIN_PREFLIGHT_MS, MIN_PRESENTED_FPS, RECORDING_MAX_PRESENTATION_GAP_MS, RECORDING_MIN_PRESENTED_FPS, REPORT_LEASE_MS, } from './contracts.js';
export function previewHealthy(preview) {
    return (previewStreaming(preview) &&
        preview.presentedFps !== null &&
        preview.presentedFps >= MIN_PRESENTED_FPS &&
        preview.maxGapMs !== null &&
        preview.maxGapMs <= MAX_PRESENTATION_GAP_MS &&
        preview.sampleMs >= MIN_PREFLIGHT_MS);
}
function previewStreaming(preview) {
    return (preview.visible &&
        preview.chromeHidden &&
        !preview.occluded &&
        preview.streaming &&
        preview.rect.width > 0 &&
        preview.rect.height > 0 &&
        preview.sampleMs >= MIN_PREFLIGHT_MS);
}
/** Active takes survive DSH renderer stalls while still rejecting a stalled or 15 fps preview. */
export function previewRecordingHealthy(preview) {
    return (previewStreaming(preview) &&
        preview.presentedFps !== null &&
        preview.presentedFps >= RECORDING_MIN_PRESENTED_FPS &&
        preview.maxGapMs !== null &&
        preview.maxGapMs <= RECORDING_MAX_PRESENTATION_GAP_MS);
}
export function eligiblePreviews(reports, sessionId, now, maxAgeMs = REPORT_LEASE_MS) {
    const result = [];
    for (const stored of reports) {
        if (now - stored.receivedAt > maxAgeMs)
            continue;
        if (!stored.report.documentVisible || stored.report.sessionId !== sessionId)
            continue;
        for (const preview of stored.report.previews) {
            if (previewHealthy(preview)) {
                result.push({ report: stored.report, preview, receivedAt: stored.receivedAt });
            }
        }
    }
    return result;
}
export function choosePreview(reports, sessionId, now, target) {
    let candidates = eligiblePreviews(reports, sessionId, now);
    if (target !== undefined) {
        candidates = candidates.filter((item) => item.preview.selector === target || item.preview.label === target);
    }
    if (candidates.length === 0)
        return { kind: 'none' };
    if (candidates.length > 1) {
        return {
            kind: 'target_required',
            choices: candidates.map((item) => ({
                selector: item.preview.selector,
                label: item.preview.label,
            })),
        };
    }
    return { kind: 'selected', value: candidates[0] };
}
export function samePreview(a, b) {
    return (a.selector === b.selector &&
        Math.abs(a.rect.x - b.rect.x) < 0.75 &&
        Math.abs(a.rect.y - b.rect.y) < 0.75 &&
        Math.abs(a.rect.width - b.rect.width) < 0.75 &&
        Math.abs(a.rect.height - b.rect.height) < 0.75);
}
