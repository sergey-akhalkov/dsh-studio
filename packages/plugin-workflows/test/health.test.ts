import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type ClosePreparationWarning,
  HEALTH_STALE_MS,
  type HealthFile,
  REQUIRED_LISTENERS,
  SELF_CHECK_MS,
  WorkflowHealth,
} from '../src/host/health.ts'

interface Harness {
  readonly health: WorkflowHealth
  readonly writes: Array<{ file: string; value: HealthFile }>
  readonly scheduled: Array<{ callback: () => void; intervalMs: number }>
  readonly disposed: boolean[]
  readonly probes: number[]
  advance(ms: number): void
  setProbe(available: boolean): void
  now(): number
}

function harness(): Harness {
  let now = 1_700_000_000_000
  let available = true
  const writes: Array<{ file: string; value: HealthFile }> = []
  const scheduled: Array<{ callback: () => void; intervalMs: number }> = []
  const disposed: boolean[] = []
  const probes: number[] = []
  const health = new WorkflowHealth({
    root: '/workspace/.dsh/workflows',
    triggerCount: 9,
    now: () => now,
    intervalMs: SELF_CHECK_MS,
    schedule(callback, intervalMs) {
      scheduled.push({ callback, intervalMs })
      return {
        dispose: () => {
          disposed.push(true)
        },
      }
    },
    probe: async () => {
      probes.push(now)
      return available
    },
    write: async (file, text) => {
      writes.push({ file, value: JSON.parse(text) as HealthFile })
    },
  })
  return {
    health,
    writes,
    scheduled,
    disposed,
    probes,
    advance: (ms) => {
      now += ms
    },
    setProbe: (value) => {
      available = value
    },
    now: () => now,
  }
}

describe('workflow health', () => {
  it('writes the required fields and arms the 60-second self-check', async () => {
    const test = harness()
    await test.health.start()
    expect(test.scheduled).toHaveLength(1)
    expect(test.scheduled[0]?.intervalMs).toBe(SELF_CHECK_MS)
    expect(test.writes.at(-1)?.value).toMatchObject({
      listenerCount: 0,
      journalWritable: true,
      triggerCount: 9,
      lastCheckAt: test.now(),
    })
    expect(test.writes.at(-1)?.file).toContain('health.json')
  })

  it('does not arm the self-check when disposed during startup', async () => {
    let release: (value: boolean) => void = () => undefined
    const probe = new Promise<boolean>((resolve) => {
      release = resolve
    })
    const scheduled: number[] = []
    const health = new WorkflowHealth({
      root: '/workspace/.dsh/workflows',
      triggerCount: 9,
      probe: () => probe,
      schedule: () => {
        scheduled.push(1)
        return { dispose: () => undefined }
      },
      write: async () => {},
    })
    const starting = health.start()
    health.dispose()
    release(true)
    await starting
    expect(scheduled).toEqual([])
  })

  it('distinguishes listener-down, journal-readonly, waiting, and healthy', async () => {
    const test = harness()
    await test.health.start()
    expect(test.health.stateFor(false, true)).toBe('listener-down')
    test.health.setListenerCount(6)
    expect(test.health.stateFor(false, true)).toBe('waiting')
    test.health.markEvent(test.now())
    expect(test.health.stateFor(true, true)).toBe('healthy')
    test.setProbe(false)
    await test.health.selfCheck()
    expect(test.health.stateFor(true, true)).toBe('journal-readonly')
    test.setProbe(true)
    await test.health.selfCheck()
    expect(test.health.stateFor(true, true)).toBe('healthy')
  })

  it('runs the scheduled self-check at the literal 60-second boundary', async () => {
    const test = harness()
    await test.health.start()
    expect(test.scheduled[0]?.intervalMs).toBe(60_000)
    expect(test.probes).toHaveLength(1)
    const firstCheck = test.health.snapshot().lastCheckAt
    test.advance(60_000)
    test.setProbe(false)
    test.scheduled[0]?.callback()
    await test.health.flush()
    expect(test.probes).toHaveLength(2)
    expect(test.health.snapshot().lastCheckAt).toBe(test.now())
    expect(test.health.snapshot().journalWritable).toBe(false)
    expect(firstCheck).toBeLessThan(test.now())
  })

  it('probes the actual journal destination and reports a blocked events directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-health-'))
    try {
      const workflows = join(root, '.dsh', 'workflows')
      await mkdir(workflows, { recursive: true })
      await writeFile(join(workflows, 'events'), 'blocked', 'utf8')
      const health = new WorkflowHealth({
        root: workflows,
        triggerCount: 1,
        schedule: () => ({ dispose: () => {} }),
      })
      await health.selfCheck()
      expect(health.snapshot().journalWritable).toBe(false)
      await rm(join(workflows, 'events'))
      await health.selfCheck()
      expect(health.snapshot().journalWritable).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('classifies a missing required listener as listener-down', async () => {
    const test = harness()
    await test.health.start()
    test.health.setListenerCount(REQUIRED_LISTENERS - 1)
    expect(test.health.stateFor(false, true)).toBe('listener-down')
    test.health.setListenerCount(REQUIRED_LISTENERS)
    expect(test.health.stateFor(false, true)).toBe('waiting')
  })

  it('reports a stale heartbeat as listener-down only while a session is running', async () => {
    const test = harness()
    await test.health.start()
    test.health.setListenerCount(6)
    test.advance(HEALTH_STALE_MS + 1)
    expect(test.health.stateFor(false, true)).toBe('listener-down')
    expect(test.health.stateFor(false, false)).toBe('waiting')
  })

  it('records a bounded last error and never throws on a failed write', async () => {
    const test = harness()
    await test.health.start()
    test.health.recordError(new Error('x'.repeat(1000)))
    await expect(test.health.flush()).resolves.toBeUndefined()
    const last = test.health.snapshot()
    expect(last.lastErrorAt).toBe(test.now())
    expect(last.lastError?.length).toBeLessThanOrEqual(300)
    const throwing = new WorkflowHealth({
      root: '/workspace/.dsh/workflows',
      triggerCount: 1,
      probe: async () => true,
      write: async () => {
        throw new Error('disk full')
      },
    })
    await expect(throwing.selfCheck()).resolves.toBeUndefined()
  })

  it('publishes a bounded redacted close warning and clears it on recovery', async () => {
    const test = harness()
    await test.health.start()
    test.health.setListenerCount(REQUIRED_LISTENERS)
    const warning: ClosePreparationWarning = {
      session: 'session-1',
      turn: 4,
      phase: `review-preparation Authorization: Bearer synthetic-secret ${'p'.repeat(800)}`,
      elapsedMs: 30_000,
      processedChanges: 7,
      totalChanges: 18,
      queueWaitMs: 1_250,
      timeoutMs: 30_000,
      blockingTicket: {
        ticket: 3,
        kind: 'fs.change',
        ageMs: 29_500,
        identity: 'token=synthetic-secret path/to/source.ts',
      },
      reason: `deadline reached token=synthetic-secret ${'r'.repeat(800)}`,
    }
    test.health.setCloseWarning(warning)
    await test.health.flush()
    const saved = test.writes.at(-1)?.value.closeWarning
    expect(saved).toMatchObject({
      session: 'session-1',
      turn: 4,
      elapsedMs: 30_000,
      processedChanges: 7,
      totalChanges: 18,
      queueWaitMs: 1_250,
      timeoutMs: 30_000,
    })
    expect(saved?.phase.length).toBeLessThanOrEqual(300)
    expect(saved?.reason.length).toBeLessThanOrEqual(300)
    expect(saved?.phase).not.toContain('synthetic-secret')
    expect(saved?.reason).not.toContain('synthetic-secret')
    expect(saved?.blockingTicket).toMatchObject({
      ticket: 3,
      kind: 'fs.change',
      ageMs: 29_500,
    })
    expect(saved?.blockingTicket?.identity).not.toContain('synthetic-secret')
    expect(saved?.blockingTicket?.identity?.length).toBeLessThanOrEqual(120)
    expect(test.health.snapshot().closeWarning).toEqual(saved)
    expect(test.health.snapshot().closeWarning).not.toBe(saved)
    expect(test.health.snapshot().journalWritable).toBe(true)
    expect(test.health.stateFor(false, true)).toBe('waiting')

    test.health.setJournalWritable(false)
    test.health.recordError(new Error(`storage failed ${'e'.repeat(800)}`))
    await test.health.flush()
    expect(test.health.snapshot().journalWritable).toBe(false)
    expect(test.health.snapshot().lastError?.length).toBeLessThanOrEqual(300)
    expect(test.health.snapshot().closeWarning?.reason).toBe(saved?.reason)
    expect(test.health.stateFor(false, true)).toBe('journal-readonly')

    test.health.setCloseWarning({ ...warning, reason: 'second timeout reason' })
    await test.health.flush()
    expect(test.health.snapshot().closeWarning?.reason).toBe('second timeout reason')
    test.setProbe(true)
    await test.health.selfCheck()
    expect(test.health.snapshot().journalWritable).toBe(true)
    expect(test.health.snapshot().closeWarning?.reason).toBe('second timeout reason')

    test.health.clearCloseWarning()
    await test.health.flush()
    expect(test.health.snapshot()).not.toHaveProperty('closeWarning')
    expect(test.writes.at(-1)?.value).not.toHaveProperty('closeWarning')
    expect(test.health.stateFor(false, true)).toBe('waiting')
  })

  it('keeps close warnings per session and clears only the named session', async () => {
    const test = harness()
    await test.health.start()
    test.health.setJournalWritable(false)
    test.health.setCloseWarning({
      session: 'session-1',
      turn: 1,
      phase: 'review-preparation',
      elapsedMs: 30_000,
      processedChanges: 1,
      totalChanges: 2,
      queueWaitMs: 10,
      timeoutMs: 30_000,
      blockingTicket: null,
      reason: 'first timeout',
    })
    test.health.setCloseWarning({
      session: 'session-2',
      turn: 2,
      phase: 'condition-evaluation',
      elapsedMs: 31_000,
      processedChanges: 3,
      totalChanges: 4,
      queueWaitMs: 20,
      timeoutMs: 30_000,
      blockingTicket: null,
      reason: 'second timeout',
    })
    await test.health.flush()
    expect(test.health.closeWarningFor('session-1')).toMatchObject({
      session: 'session-1',
      turn: 1,
    })
    expect(test.health.closeWarningFor('session-2')).toMatchObject({
      session: 'session-2',
      turn: 2,
    })
    expect(test.health.snapshot().closeWarnings?.map((warning) => warning.session)).toEqual([
      'session-1',
      'session-2',
    ])
    expect(test.writes.at(-1)?.value.closeWarnings?.map((warning) => warning.session)).toEqual([
      'session-1',
      'session-2',
    ])
    expect(test.health.snapshot().journalWritable).toBe(false)

    test.health.clearCloseWarning('session-1')
    await test.health.flush()
    expect(test.health.closeWarningFor('session-1')).toBeUndefined()
    expect(test.health.closeWarningFor('session-2')).toMatchObject({
      session: 'session-2',
      turn: 2,
    })
    expect(test.health.snapshot().closeWarning?.session).toBe('session-2')
    expect(test.writes.at(-1)?.value.closeWarning?.session).toBe('session-2')
    expect(test.writes.at(-1)?.value.closeWarnings).toHaveLength(1)

    test.health.clearCloseWarning('session-2')
    await test.health.flush()
    expect(test.health.snapshot()).not.toHaveProperty('closeWarning')
    expect(test.health.snapshot()).not.toHaveProperty('closeWarnings')
    expect(test.writes.at(-1)?.value).not.toHaveProperty('closeWarning')
    expect(test.writes.at(-1)?.value).not.toHaveProperty('closeWarnings')
  })

  it('restores writability after a successful probe or explicit append outcome', async () => {
    const test = harness()
    await test.health.start()
    test.setProbe(false)
    await test.health.selfCheck()
    expect(test.health.snapshot().journalWritable).toBe(false)
    test.health.setJournalWritable(true)
    await test.health.flush()
    expect(test.health.snapshot().journalWritable).toBe(true)
    test.setProbe(true)
    await test.health.selfCheck()
    expect(test.health.snapshot().journalWritable).toBe(true)
  })

  it('disposes the self-check timer', async () => {
    const test = harness()
    await test.health.start()
    test.health.dispose()
    expect(test.disposed).toEqual([true])
  })
})
