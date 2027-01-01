import type { OutboxRecord, WorkItemRecord } from './store.js'
import type { Phase } from './workflow-types.js'

export const SUPERSEDED_REASON = 'superseded by a newer command'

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

export function isSupersededOutbox(record: OutboxRecord): boolean {
  return record.state === 'parked' && record.reason === SUPERSEDED_REASON
}

export function isUnresolvedOutbox(record: OutboxRecord): boolean {
  return record.state !== 'done' && !isSupersededOutbox(record)
}

export function outboxTarget(
  record: OutboxRecord,
): { target: 'issue' | 'pr'; number: number } | undefined {
  if (record.target === undefined) return undefined
  const match = /^(issue|pr):(\d+)$/u.exec(record.target)
  if (match === null) return undefined
  return { target: match[1] as 'issue' | 'pr', number: Number(match[2]) }
}

export function labelFromOutboxId(id: string): { label: string; present: boolean } | undefined {
  const match = /^label:(?:issue|pr):\d+:([\s\S]+):(add|remove):\d+(?::\d+)?$/u.exec(id)
  if (match === null) return undefined
  return { label: match[1] as string, present: match[2] === 'add' }
}

export function prFromOutboxId(id: string): { phase: Phase; iteration: number } | undefined {
  const match = /^pr:(explore|propose|apply|archive):(\d+)$/u.exec(id)
  if (match === null) return undefined
  return { phase: match[1] as Phase, iteration: Number(match[2]) }
}
