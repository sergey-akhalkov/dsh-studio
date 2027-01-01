function reasonCode(reason) {
    if (reason === undefined)
        return null;
    const text = reason.toLowerCase();
    if (text.includes('multiple openspec intent labels'))
        return 'intent-conflict';
    if (text.includes('bound lead session is missing'))
        return 'session-missing';
    if (text.includes('lead session could not be created'))
        return 'session-unavailable';
    if (text.includes('prompt delivery outcome is unknown'))
        return 'delivery-unknown';
    if (text.includes('lead session refused'))
        return 'prompt-refused';
    if (text.includes('closed without merge'))
        return 'pr-closed';
    if (text.includes('marked pull request was not found'))
        return 'pr-unresolved';
    if (text.includes('marked question comment was not found'))
        return 'comment-unresolved';
    if (text.includes('marked comment was not found'))
        return 'comment-unresolved';
    if (text.includes('provider write outcome is unknown'))
        return 'publication-unknown';
    if (text.includes('provider write was refused'))
        return 'publication-refused';
    if (text.includes('publication outcome is unresolved'))
        return 'publication-unresolved';
    return 'attention-required';
}
/** Read-only operator view: fixed reason codes, never raw provider or model text. */
export function projectStatus(state) {
    const counts = { queued: 0, running: 0, waiting: 0, parked: 0, done: 0 };
    for (const item of Object.values(state.items)) {
        if (item.state === 'attention')
            counts.parked += 1;
        else if (item.state === 'waiting-owner')
            counts.waiting += 1;
        else if (item.state === 'done')
            counts.done += 1;
        else if (item.job?.state === 'queued' ||
            item.job?.state === 'dispatching' ||
            item.job?.state === 'unknown')
            counts.running += 1;
        else if (item.pending !== undefined || item.state === 'working')
            counts.queued += 1;
    }
    return {
        bindings: Object.entries(state.bindings).map(([id, entry]) => ({
            id,
            cursor: entry.cursor ?? null,
            lastScanAt: entry.lastScanAt ?? null,
            backoffUntil: entry.backoffUntil ?? null,
            lastError: entry.lastError === undefined ? null : 'scan-failed',
        })),
        counts,
        items: Object.entries(state.items).map(([key, item]) => ({
            key,
            phase: item.phase ?? null,
            state: item.state,
            sessionId: item.sessionId,
            prs: item.prs.map((pr) => ({
                phase: pr.phase,
                iteration: pr.iteration,
                url: pr.url,
                state: pr.state,
            })),
            attentionReason: reasonCode(item.attentionReason),
        })),
    };
}
