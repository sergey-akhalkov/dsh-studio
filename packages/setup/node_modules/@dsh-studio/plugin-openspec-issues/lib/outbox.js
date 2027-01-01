export const SUPERSEDED_REASON = 'superseded by a newer command';
export function beginOutbox(item, record) {
    const existing = item.outbox.find((entry) => entry.id === record.id);
    if (existing !== undefined)
        return existing;
    item.outbox.push(record);
    return record;
}
export function finishOutbox(item, id, patch) {
    const record = item.outbox.find((entry) => entry.id === id);
    if (record === undefined)
        return;
    Object.assign(record, patch);
    if (patch.attempts === undefined)
        record.attempts = (record.attempts ?? 0) + 1;
}
export function isSupersededOutbox(record) {
    return record.state === 'parked' && record.reason === SUPERSEDED_REASON;
}
export function isUnresolvedOutbox(record) {
    return record.state !== 'done' && !isSupersededOutbox(record);
}
export function outboxTarget(record) {
    if (record.target === undefined)
        return undefined;
    const match = /^(issue|pr):(\d+)$/u.exec(record.target);
    if (match === null)
        return undefined;
    return { target: match[1], number: Number(match[2]) };
}
export function labelFromOutboxId(id) {
    const match = /^label:(?:issue|pr):\d+:([\s\S]+):(add|remove):\d+(?::\d+)?$/u.exec(id);
    if (match === null)
        return undefined;
    return { label: match[1], present: match[2] === 'add' };
}
export function prFromOutboxId(id) {
    const match = /^pr:(explore|propose|apply|archive):(\d+)$/u.exec(id);
    if (match === null)
        return undefined;
    return { phase: match[1], iteration: Number(match[2]) };
}
