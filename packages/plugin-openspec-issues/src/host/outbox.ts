import type { OutboxRecord, WorkItemRecord } from './store.js'

export function beginOutbox(item: WorkItemRecord, record: OutboxRecord): OutboxRecord {
  const existing = item.outbox.find((entry) => entry.id === record.id)
  if (existing !== undefined) return existing
  item.outbox.push(record)
  return record
}

export function finishOutbox(
  item: WorkItemRecord,
  id: string,
  patch: Partial<Pick<OutboxRecord, 'state' | 'remoteId' | 'url' | 'attempts' | 'reason'>>,
): void {
  const record = item.outbox.find((entry) => entry.id === id)
  if (record === undefined) return
  Object.assign(record, patch)
  if (patch.attempts === undefined) record.attempts = (record.attempts ?? 0) + 1
}
