import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NodeEventQueue } from '../src/event-queue.js'

let fixtureRoot = ''

beforeEach(() => {
  const base = resolve('.tmp')
  mkdirSync(base, { recursive: true })
  fixtureRoot = mkdtempSync(join(base, 'mesh-core-events-'))
})

afterEach(() => {
  const base = resolve('.tmp')
  const target = resolve(fixtureRoot)
  const rel = relative(base, target)
  if (
    rel !== '' &&
    !rel.startsWith('..') &&
    !rel.startsWith(sep) &&
    rel.includes('mesh-core-events-')
  ) {
    rmSync(target, { recursive: true, force: true })
  }
})

function queue(
  name: string,
  options: Partial<{ maxEntries: number; maxBytes: number; reserveBytesPerEvent: number }> = {},
) {
  return new NodeEventQueue({
    statePath: join(fixtureRoot, `${name}.json`),
    maxEntries: options.maxEntries ?? 20,
    maxBytes: options.maxBytes ?? 100_000,
    reserveBytesPerEvent: options.reserveBytesPerEvent ?? 1000,
  })
}

describe('NodeEventQueue', () => {
  it('keeps events until acknowledged and replays them after restart without duplicates', () => {
    const first = queue('replay')
    expect(first.admitTask('task-1')).toBe(true)
    const result = first.enqueue({
      id: 'event-1',
      taskId: 'task-1',
      kind: 'attention',
      payload: { question: 'allow?' },
      createdAt: 1000,
    })
    expect(result.accepted).toBe(true)
    expect(first.acknowledge('missing')).toBe(false)

    const restarted = queue('replay')
    expect(restarted.pending()).toHaveLength(1)
    expect(restarted.pending()[0]?.id).toBe('event-1')
    const duplicate = restarted.enqueue({
      id: 'event-1',
      taskId: 'task-1',
      kind: 'attention',
      payload: { question: 'allow?' },
      createdAt: 1000,
    })
    expect(duplicate.accepted).toBe(true)
    expect(restarted.pending()).toHaveLength(1)
    expect(restarted.acknowledge('event-1')).toBe(true)
    expect(restarted.pending()).toHaveLength(0)
    expect(queue('replay').pending()).toHaveLength(0)
  })

  it('reserves attention and terminal headroom and survives all tasks finishing offline', () => {
    const events = queue('offline', { maxEntries: 8 })
    for (const taskId of ['t1', 't2', 't3', 't4']) {
      expect(events.admitTask(taskId)).toBe(true)
      expect(events.stats().reservedEntries).toBe(events.activeTasks().length * 2)
    }
    expect(events.admitTask('t5')).toBe(false)
    expect(events.stats().backpressured).toBe(true)

    for (const taskId of ['t1', 't2', 't3', 't4']) {
      expect(
        events.enqueue({
          id: `attention-${taskId}`,
          taskId,
          kind: 'attention',
          payload: { prompt: 'allow?' },
        }).accepted,
      ).toBe(true)
      expect(
        events.enqueue({
          id: `terminal-${taskId}`,
          taskId,
          kind: 'terminal',
          payload: { outcome: 'done' },
        }).accepted,
      ).toBe(true)
    }
    expect(events.pending()).toHaveLength(8)
    expect(events.stats().reservedEntries).toBe(0)
    expect(events.stats().entries).toBe(8)
    expect(events.admitTask('t5')).toBe(false)
  })

  it('allows only one unacknowledged attention record per task and unblocks after acknowledgement', () => {
    const events = queue('attention', { maxEntries: 6 })
    expect(events.admitTask('t1')).toBe(true)
    expect(events.enqueue({ id: 'a1', taskId: 't1', kind: 'attention', payload: 1 }).accepted).toBe(
      true,
    )
    const blocked = events.enqueue({ id: 'a2', taskId: 't1', kind: 'attention', payload: 2 })
    expect(blocked).toMatchObject({ accepted: false, code: 'attention-pending' })
    expect(events.pending()).toHaveLength(1)
    expect(events.hasUnacknowledgedAttention('t1')).toBe(true)

    expect(events.acknowledge('a1')).toBe(true)
    const second = events.enqueue({ id: 'a2', taskId: 't1', kind: 'attention', payload: 2 })
    expect(second.accepted).toBe(true)
    expect(events.enqueue({ id: 'end', taskId: 't1', kind: 'terminal' }).accepted).toBe(true)
    expect(events.enqueue({ id: 'late', taskId: 't1', kind: 'attention' })).toMatchObject({
      accepted: false,
      code: 'task-ended',
    })
  })

  it('coalesces routine progress by key and enforces byte headroom', () => {
    const events = queue('coalesce', { maxEntries: 20, maxBytes: 1000, reserveBytesPerEvent: 200 })
    expect(events.admitTask('t1')).toBe(true)
    const first = events.enqueue({
      id: 'p1',
      taskId: 't1',
      kind: 'progress',
      payload: 'one',
      coalesceKey: 'tool-output',
    })
    expect(first.accepted).toBe(true)
    const second = events.enqueue({
      id: 'p2',
      taskId: 't1',
      kind: 'progress',
      payload: 'two',
      coalesceKey: 'tool-output',
    })
    expect(second).toMatchObject({ accepted: true, coalesced: true })
    expect(events.pending()).toHaveLength(1)
    expect(events.pending()[0]?.id).toBe('p1')
    expect(events.pending()[0]?.payload).toBe('two')

    expect(events.admitTask('t2')).toBe(true)
    expect(events.admitTask('t3')).toBe(false)
    const oversized = events.enqueue({
      id: 'p3',
      taskId: 't1',
      kind: 'progress',
      payload: 'x'.repeat(500),
    })
    expect(oversized).toMatchObject({ accepted: false, code: 'event-too-large' })
  })

  it('returns queue-full when bounded progress records exhaust unreserved bytes', () => {
    const events = queue('byte-full', {
      maxEntries: 20,
      maxBytes: 900,
      reserveBytesPerEvent: 250,
    })
    expect(events.admitTask('t1')).toBe(true)
    let sawQueueFull = false
    for (let index = 0; index < 8; index += 1) {
      const result = events.enqueue({
        id: `progress-${index}`,
        taskId: 't1',
        kind: 'progress',
        payload: 'x'.repeat(80),
      })
      if (!result.accepted) {
        expect(result.code).toBe('queue-full')
        sawQueueFull = true
        break
      }
    }
    expect(sawQueueFull).toBe(true)
  })

  it('keeps maximum-size attention and terminal records for every task at the byte cap', () => {
    const reserve = 600
    const taskIds = ['t1', 't2', 't3']
    const events = queue('max-records', {
      maxEntries: 20,
      maxBytes: taskIds.length * 2 * reserve,
      reserveBytesPerEvent: reserve,
    })
    for (const taskId of taskIds) expect(events.admitTask(taskId)).toBe(true)
    const payload = { text: 'x'.repeat(400) }
    for (const taskId of taskIds) {
      const attention = events.enqueue({
        id: `attention-${taskId}`,
        taskId,
        kind: 'attention',
        payload,
        createdAt: 1000,
      })
      expect(attention.accepted).toBe(true)
      if (attention.accepted) {
        expect(Buffer.byteLength(JSON.stringify(attention.event))).toBeLessThanOrEqual(reserve)
      }
      const terminal = events.enqueue({
        id: `terminal-${taskId}`,
        taskId,
        kind: 'terminal',
        payload,
        createdAt: 1000,
      })
      expect(terminal.accepted).toBe(true)
      if (terminal.accepted) {
        expect(Buffer.byteLength(JSON.stringify(terminal.event))).toBeLessThanOrEqual(reserve)
      }
    }
    expect(events.pending()).toHaveLength(6)
    expect(events.stats().reservedBytes).toBe(0)
    expect(events.stats().bytes).toBeLessThanOrEqual(events.stats().hardMaxBytes)
  })
})
