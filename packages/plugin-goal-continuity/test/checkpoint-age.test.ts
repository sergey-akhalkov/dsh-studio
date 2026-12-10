import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckpointHarness, type CheckpointHarnessOptions } from './checkpoint-harness.js'
import { noticeText } from './harness.js'

/**
 * Bottleneck age: the same owner keeping the same lanes blocked is not progress.
 * The plugin reads the previous checkpoint record of the same session and
 * refuses the close at `bottleneckAge`, until the data changes or the user was
 * asked. A legacy, foreign, or unreadable record is never a count.
 */

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

async function create(options: CheckpointHarnessOptions = {}): Promise<CheckpointHarness> {
  const created = await CheckpointHarness.create(options)
  cleanup = created.cleanup
  return created.harness
}

/** One serial plan with the given bottleneck overrides. */
function plan(bottleneck: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    outcome: 'continue',
    lanes: [{ id: 'lane-a', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
    bottleneck: {
      id: 'guard-missing',
      owner: 'lead',
      action: 'lead_action',
      blockingLanes: ['lane-a'],
      targets: ['src/a.ts'],
      ...bottleneck,
    },
    next: 'execute the remedy',
  }
}

/** Execute the declared lead remedy so only the age gate can refuse. */
function remedy(harness: CheckpointHarness): void {
  const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
  harness.toolResult(call, 'ok')
}

describe('bottleneck age', () => {
  it('refuses the close when the same owner and blocking lanes survive a second checkpoint', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan())
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(1)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('guard-missing')
    expect(text).toContain('persisted for 2 checkpoints')
    expect(text).toContain('Change the route')
  })

  it('resets the count when the owner changes', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan({ owner: 'lane-docs' }))
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('resets the count when the blocking lane set changes', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan({ blockingLanes: [] }))
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not let a mere question escape an aged user_decision bottleneck', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan({ action: 'user_decision' }))
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
    const question = harness.toolCall('ask_user_question', {
      questions: [{ id: 'guard-missing', question: 'which route?' }],
    })
    harness.toolResult(question, JSON.stringify({ pending: true, callId: question }))
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(1)
  })

  it('lets an authenticated answered user_decision escape an aged bottleneck', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    const question = harness.toolCall('ask_user_question', {
      questions: [
        {
          id: 'guard-missing',
          question: 'which route?',
          options: [{ label: 'src/a.ts' }],
        },
      ],
    })
    harness.toolResult(
      question,
      JSON.stringify({ answers: [{ id: 'guard-missing', selected: ['src/a.ts'] }] }),
    )
    await harness.checkpoint({
      ...plan({ action: 'user_decision' }),
      decisions: [
        {
          id: 'guard-missing',
          askCallId: question,
          kind: 'answered',
          option: 'src/a.ts',
        },
      ],
    })
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('counts periodic checkpoints within the same turn', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    await harness.checkpoint(plan())
    expect((await harness.readRecord(1)).bottleneckAge).toBe(2)
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('persisted for 2 checkpoints')
  })

  it('keeps the age across a truncated display owner', async () => {
    const harness = await create()
    const owner = 'o'.repeat(200)
    harness.turnStart(1)
    await harness.checkpoint(plan({ owner }))
    harness.turnStart(2)
    await harness.checkpoint(plan({ owner }))
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
  })

  it('does not let a duplicate blocking entry reset the age', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan({ blockingLanes: ['lane-a'] }))
    harness.turnStart(2)
    await harness.checkpoint(plan({ blockingLanes: ['lane-a', 'lane-a'] }))
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
  })

  it('keeps the state escape for a lane id the record truncates', async () => {
    const harness = await create()
    const id = 'l'.repeat(121)
    harness.turnStart(1)
    await harness.checkpoint({
      ...plan({ blockingLanes: [id] }),
      lanes: [{ id, owner: 'lead', scope: ['src/a.ts'], state: 'blocked' }],
    })
    harness.turnStart(2)
    await harness.checkpoint({
      ...plan({ blockingLanes: [id] }),
      lanes: [{ id, owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
    })
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
  })

  it('allows a new owner at threshold 1', async () => {
    const harness = await create({ config: { checkpoint: { bottleneckAge: 1 } } })
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan({ owner: 'lane-docs' }))
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('refuses a repeated bottleneck at threshold 1', async () => {
    const harness = await create({ config: { checkpoint: { bottleneckAge: 1 } } })
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan())
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('persisted for 2 checkpoints')
  })

  it('does not enforce an older same-turn record after a failed state amendment', async () => {
    const harness = await create()
    const lanes = (state: 'blocked' | 'running'): Record<string, unknown>[] => [
      { id: 'lane-a', owner: 'lead', scope: ['src/a.ts'], state },
    ]
    harness.turnStart(1)
    await harness.checkpoint({ ...plan(), lanes: lanes('blocked') })
    await harness.checkpoint({ ...plan(), lanes: lanes('blocked') })
    const stale = await readFile(harness.recordPath(1), 'utf8')
    await harness.checkpoint({ ...plan(), lanes: lanes('running') })
    // Simulate the amendment's write failing and leaving the earlier record.
    await writeFile(harness.recordPath(1), stale, 'utf8')
    remedy(harness)
    await harness.turnStopping(1)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not enforce an older same-turn record after a failed amendment', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    await harness.checkpoint(plan())
    const stale = await readFile(harness.recordPath(1), 'utf8')
    await harness.checkpoint(plan({ owner: 'lane-docs' }))
    // Simulate the amendment's write failing and leaving the earlier record.
    await writeFile(harness.recordPath(1), stale, 'utf8')
    remedy(harness)
    await harness.turnStopping(1)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not enforce an older record when the current write fails', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint(plan())
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
    harness.turnStart(3)
    // A directory at the record path makes the write fail while older records read.
    await mkdir(harness.recordPath(3))
    await expect(harness.checkpoint(plan({ owner: 'lane-docs' }))).rejects.toThrow(
      /could not read the previous record/u,
    )
    remedy(harness)
    await harness.turnStopping(3)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not enforce the age on an expired done checkpoint', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 1 } } })
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.turnStart(2)
    await harness.checkpoint({
      outcome: 'done',
      verified: ['shipped'],
      lanes: [{ id: 'lane-a', owner: 'lead', scope: ['src/a.ts'], state: 'done' }],
      bottleneck: {
        id: 'guard-missing',
        owner: 'lead',
        action: 'lead_action',
        blockingLanes: ['lane-a'],
        targets: ['src/a.ts'],
      },
      next: 'report',
    })
    await harness.preStep(2)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('refuses the first checkpoint at threshold 1 with no route change', async () => {
    const harness = await create({ config: { checkpoint: { bottleneckAge: 1 } } })
    harness.turnStart(1)
    await harness.checkpoint(plan())
    remedy(harness)
    await harness.turnStopping(1)
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('persisted for 1 checkpoints')
  })

  it('refuses an aged bottleneck even after the checkpoint expires', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 1 } } })
    harness.turnStart(1)
    await harness.checkpoint(plan())
    await harness.checkpoint(plan())
    remedy(harness)
    await harness.preStep(1)
    await harness.turnStopping(1)
    expect(harness.steers).toHaveLength(2)
    expect(noticeText(harness.steers[1] as never)).toContain('persisted for 2 checkpoints')
  })

  it('resets the count when a blocking lane moves from blocked to running', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint({
      ...plan(),
      lanes: [{ id: 'lane-a', owner: 'lead', scope: ['src/a.ts'], state: 'blocked' }],
    })
    harness.turnStart(2)
    await harness.checkpoint(plan())
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('resets the count when a blocking lane moves from blocked to done', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint({
      ...plan(),
      lanes: [{ id: 'lane-a', owner: 'lead', scope: ['src/a.ts'], state: 'blocked' }],
    })
    harness.turnStart(2)
    await harness.checkpoint({
      ...plan(),
      lanes: [{ id: 'lane-a', owner: 'lead', scope: ['src/a.ts'], state: 'done' }],
    })
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('ignores a legacy record without a bottleneck object', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    await writeFile(
      harness.recordPath(1),
      `${JSON.stringify({
        version: 1,
        checkpoint: 'checkpoint-1-00000000',
        turn: 1,
        outcome: 'continue',
        parallel: false,
        serialReason: 'one ordered edit',
        bottleneck: 'the guard must exist',
        next: 'finish',
        time: new Date().toISOString(),
        session: harness.sessionId,
      })}\n`,
      'utf8',
    )
    harness.turnStart(2)
    await harness.checkpoint(plan())
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('ignores a record from another session', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    harness.resetSessionId('other-session')
    harness.turnStart(2)
    await harness.checkpoint(plan())
    expect((await harness.readRecord(2)).bottleneckAge).toBe(1)
  })

  it('keeps the rollback copy and fails retryably when the previous record is unreadable', async () => {
    const harness = await create({ config: { checkpoint: { bottleneckAge: 3 } } })
    harness.turnStart(1)
    await harness.checkpoint(plan())
    const previous = await readFile(harness.recordPath(1), 'utf8')
    const rollback = `${harness.recordPath(1)}.rollback`
    await writeFile(harness.recordPath(1), 'not json', 'utf8')
    harness.turnStart(2)
    // The unreadable current record is not absence: the call keeps the rollback
    // copy and fails with the retry remedy instead of deleting it.
    await expect(harness.checkpoint(plan())).rejects.toThrow(
      /could not recover a previous checkpoint record.*retry/u,
    )
    expect(await readFile(rollback, 'utf8')).toContain('rejectedCallId')
    // A readable record confirms the predecessor; the recorded age is counted.
    await writeFile(harness.recordPath(1), previous, 'utf8')
    await harness.checkpoint(plan())
    expect((await harness.readRecord(2)).bottleneckAge).toBe(2)
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('keeps the rollback copy when the current record has no checkpoint identity', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    // The second call leaves the only confirmed predecessor in the rollback copy.
    await harness.checkpoint(plan({ owner: 'lane-docs' }))
    const rollback = `${harness.recordPath(1)}.rollback`
    const copyText = await readFile(rollback, 'utf8')
    const copy = JSON.parse(copyText) as { record: string }
    expect(typeof copy.record).toBe('string')
    expect(typeof (JSON.parse(copy.record) as { callId?: string }).callId).toBe('string')
    // A readable current record with no call id or digest is not the confirmed
    // result and not the saved predecessor: it must keep the only good copy and
    // fail the call retryably instead of deleting it.
    await writeFile(harness.recordPath(1), '{}\n', 'utf8')
    await expect(harness.checkpoint(plan())).rejects.toThrow(
      /could not recover a previous checkpoint record.*retry/u,
    )
    expect(await readFile(rollback, 'utf8')).toBe(copyText)
    expect(await readFile(harness.recordPath(1), 'utf8')).toBe('{}\n')
    // A record that claims the predecessor's call identity but differs in its
    // stored bytes is restored from the copy before the next publish.
    const predecessor = JSON.parse(copy.record) as { callId: string; digest: string }
    await writeFile(
      harness.recordPath(1),
      `${JSON.stringify({ callId: predecessor.callId, digest: predecessor.digest })}\n`,
      'utf8',
    )
    const retry = await harness.checkpoint(plan())
    expect(retry.text).toContain('recorded')
    // The restored predecessor (one running lane) was the previous record, so
    // its lane age counts twice; a damaged record without lanes would reset it.
    expect((await harness.readRecord(1)).laneAges).toEqual([{ id: 'lane-a', checkpoints: 2 }])
  })

  it('restores the saved predecessor when the receipt loses its lanes', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    const recordPath = harness.recordPath(1)
    const rollback = `${recordPath}.rollback`
    const full = await readFile(recordPath, 'utf8')
    const record = JSON.parse(full) as { callId: string; lanes: unknown[] }
    expect(record.lanes).toHaveLength(1)
    const damaged = JSON.parse(full) as Record<string, unknown>
    delete damaged.lanes
    // A failed repeat publish leaves the full predecessor beside a receipt that
    // kept the same call id and a digest that never covered the plan lanes.
    await writeFile(
      rollback,
      `${JSON.stringify({
        version: 1,
        rejectedCallId: 'call-failed-repeat',
        record: full,
        recordDigest: createHash('sha256').update(full).digest('hex'),
      })}\n`,
      'utf8',
    )
    await writeFile(recordPath, `${JSON.stringify(damaged)}\n`, 'utf8')
    // The recovery restores the saved bytes before any other check; an invalid
    // amendment then stops the call, so the restored record stays observable.
    await expect(
      harness.checkpoint({
        ...plan(),
        decisions: [
          { id: 'guard-missing', askCallId: 'call-missing', kind: 'answered', option: 'x' },
        ],
      }),
    ).rejects.toThrow(/does not name an ask_user_question call/u)
    expect(await readFile(recordPath, 'utf8')).toBe(full)
    await expect(readFile(rollback, 'utf8')).rejects.toThrow()
  })

  it('does not let a damaged rollback copy overwrite the confirmed receipt', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(plan())
    const recordPath = harness.recordPath(1)
    const rollback = `${recordPath}.rollback`
    const full = await readFile(recordPath, 'utf8')
    const damaged = JSON.parse(full) as Record<string, unknown>
    delete damaged.lanes
    // A failed repeat publish saved the receipt's exact bytes and checksum;
    // removing the plan lanes only from the copy makes it unverifiable.
    const copy = `${JSON.stringify({
      version: 1,
      rejectedCallId: 'call-failed-repeat',
      record: `${JSON.stringify(damaged)}\n`,
      recordDigest: createHash('sha256').update(full).digest('hex'),
    })}\n`
    await writeFile(rollback, copy, 'utf8')
    // The copy must never restore over the confirmed receipt: the call fails
    // retryably and both files stay for inspection.
    await expect(harness.checkpoint(plan())).rejects.toThrow(
      /could not recover a previous checkpoint record.*retry/u,
    )
    expect(await readFile(recordPath, 'utf8')).toBe(full)
    expect(await readFile(rollback, 'utf8')).toBe(copy)
  })
})
