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
