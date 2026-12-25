import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { currentSpecDigest } from '../src/host/evidence.ts'
import { defaultGit } from '../src/host/git.ts'
import {
  evaluateIntegrationReadiness,
  integrationLiveFallbackRefusal,
} from '../src/host/integration-readiness.ts'
import {
  readLaneHandoff,
  recordLaneDelivery,
  recordLaneDispatch,
  recordProvisionalLaneDispatch,
  rollbackProvisionalLaneDispatch,
} from '../src/host/lane-handoff.ts'
import { writeMergeState } from '../src/host/merge-authorization.ts'
import type { ReviewLiveEntry, ReviewSettledEntry } from '../src/host/review-status.ts'
import { taskIdOf } from '../src/host/tasks.ts'

/**
 * The shared integration-readiness decision: one assembled branch, committed
 * portable approvals, settled task reviews, a current whole-spec PASS, merged
 * lanes, and a readable Git index. Every refusal names the unmet prerequisite.
 */

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-readiness-'))
  roots.push(root)
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  // The engine's local state never belongs to the assembled branch.
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  return root
}

async function write(root: string, path: string, text: string): Promise<void> {
  const file = join(root, ...path.split('/'))
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, text, 'utf8')
}

async function commit(root: string, message: string): Promise<string> {
  git(root, 'add', '-A')
  git(root, 'commit', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

const PLAN = `# Tasks

## 1. Lane (lane 1, owns \`src/**\`)

- [x] 1.1 Add the engine
`

async function plan(root: string, text = PLAN): Promise<void> {
  await write(root, 'openspec/changes/auth/tasks.md', text)
}

async function approval(
  root: string,
  taskText: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const taskId = taskIdOf(taskText)
  await write(
    root,
    `openspec/changes/auth/reviews/${taskId}.json`,
    JSON.stringify({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
      ...overrides,
    }),
  )
  return taskId
}

async function specPass(root: string): Promise<string> {
  const digest = await currentSpecDigest(root, 'auth')
  if (digest === undefined) throw new Error('the test change is missing')
  await write(
    root,
    '.dsh/workflows/records/spec-review/auth/spec.json',
    JSON.stringify({
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'spawn' },
      time: '2026-01-01T00:00:00.000Z',
    }),
  )
  return digest
}

function liveEntry(overrides: Partial<ReviewLiveEntry> = {}): ReviewLiveEntry {
  return {
    session: 'session-1',
    runId: 'run-1',
    change: 'auth',
    definition: 'task-review',
    unit: 'tasks',
    state: 'live',
    attempt: 1,
    since: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function settledEntry(overrides: Partial<ReviewSettledEntry> = {}): ReviewSettledEntry {
  return {
    session: 'session-1',
    runId: 'run-1',
    change: 'auth',
    definition: 'task-review',
    unit: 'tasks',
    title: 'Task review',
    state: 'settled',
    attempt: 1,
    since: '2026-01-01T00:00:00.000Z',
    verdict: 'FINDINGS',
    findings: 1,
    classes: [],
    settledAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

/** A committed plan, approval, and current whole-spec PASS: the ready baseline. */
async function approvedChange(): Promise<{ root: string; approvalHead: string }> {
  const root = await repository()
  await plan(root)
  await commit(root, 'plan')
  await approval(root, 'Add the engine')
  const approvalHead = await commit(root, 'approval')
  await specPass(root)
  return { root, approvalHead }
}

describe('integration readiness', () => {
  it('persists dispatched lane handoffs and requires a delivered included head', async () => {
    const { root, approvalHead } = await approvedChange()
    await recordLaneDispatch(root, 'auth', 'auth#1')
    const dispatched = await readLaneHandoff(root, 'auth')
    expect(dispatched).toEqual({ ok: true, deliveries: [{ lane: 'auth#1' }] })
    if (!dispatched.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: dispatched.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead)
    const delivered = await readLaneHandoff(root, 'auth')
    expect(delivered).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: approvalHead }],
    })
    if (!delivered.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: delivered.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: true })
    // A malformed handoff fails closed and is not silently replaced.
    await write(root, '.dsh/workflows/lane-handoff/auth.json', '{ broken')
    expect((await readLaneHandoff(root, 'auth')).ok).toBe(false)
    expect(await recordLaneDispatch(root, 'auth', 'auth#2')).toMatchObject({ ok: false })
    expect((await readLaneHandoff(root, 'auth')).ok).toBe(false)

    // A provisional record cannot carry a delivered head or omit its reservation,
    // and a delivery cannot confirm a provisional launch by itself.
    const handoffPath = '.dsh/workflows/lane-handoff/auth.json'
    await write(
      root,
      handoffPath,
      JSON.stringify({
        version: 1,
        change: 'auth',
        lanes: [
          {
            lane: 'auth#1',
            head: approvalHead,
            assignment: 'reservation-1',
            provisional: { previous: { head: approvalHead, assignment: 'worker-old' } },
          },
        ],
      }),
    )
    expect((await readLaneHandoff(root, 'auth')).ok).toBe(false)
    await write(
      root,
      handoffPath,
      JSON.stringify({
        version: 1,
        change: 'auth',
        lanes: [
          {
            lane: 'auth#1',
            provisional: { previous: { head: approvalHead, assignment: 'worker-old' } },
          },
        ],
      }),
    )
    expect((await readLaneHandoff(root, 'auth')).ok).toBe(false)
    await write(
      root,
      handoffPath,
      JSON.stringify({
        version: 1,
        change: 'auth',
        lanes: [
          {
            lane: 'auth#1',
            assignment: 'reservation-1',
            provisional: { previous: { head: approvalHead, assignment: 'worker-old' } },
          },
        ],
      }),
    )
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-1' }],
    })
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'reservation-1')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-1' }],
    })
  })

  it('rolls back only its provisional lane dispatch and restores the prior delivered head', async () => {
    const { root, approvalHead } = await approvedChange()
    // Initial launch failure removes only its own provisional entry.
    expect(await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-1')).toEqual({
      ok: true,
    })
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-1' }],
    })
    const dispatched = await readLaneHandoff(root, 'auth')
    if (!dispatched.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: dispatched.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
    // A stale rollback for another reservation leaves the newer state intact.
    await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-other')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-1' }],
    })
    await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-1')
    expect(await readLaneHandoff(root, 'auth')).toEqual({ ok: true, deliveries: [] })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: true })

    // Repeat launch failure restores the previous delivered head and owner.
    await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-old')
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-old')
    await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-2')
    await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-2')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-2' }],
    })
    // An old worker's late delivery cannot overwrite a newer provisional state.
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-old')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-2' }],
    })
    // A newer provisional replaces the entry; the older rollback is stale.
    await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-3')
    await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-2')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'reservation-3' }],
    })
    await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-3')
    // A fresh read after restart sees the restored delivered head.
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: approvalHead, assignment: 'worker-old' }],
    })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: true })

    // A confirmed child binding cannot be undone by the provisional rollback.
    await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-4')
    await recordLaneDispatch(root, 'auth', 'auth#1', 'child-new')
    await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-4')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'child-new' }],
    })
  })

  it('binds launch confirmation to the current provisional reservation', async () => {
    const { root, approvalHead } = await approvedChange()
    git(root, 'checkout', '-b', 'lane-b')
    await write(root, 'src/lane-b.ts', 'export const laneB = 1\n')
    const headB = await commit(root, 'lane b')
    git(root, 'checkout', 'main')
    expect(headB).not.toBe(approvalHead)
    // Two launches for the same lane: B is the current provisional launch.
    await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'call-A')
    await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'call-B')
    // Confirming B first then receiving A's delayed confirmation must keep B.
    expect(await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-B', 'call-B')).toEqual({
      ok: true,
    })
    expect(await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-A', 'call-A')).toEqual({
      ok: true,
    })
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'worker-B' }],
    })
    // A's stale delivery cannot publish its commit; B's delivered commit stays unmerged.
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-A')
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'worker-B' }],
    })
    await recordLaneDelivery(root, 'auth', 'auth#1', headB, 'worker-B')
    const delivered = await readLaneHandoff(root, 'auth')
    expect(delivered).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: headB, assignment: 'worker-B' }],
    })
    if (!delivered.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: delivered.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('not included in branch') })

    // Reversed confirmation order: A arrives while B is still the provisional
    // launch, so A is stale and B later confirms normally.
    const second = await approvedChange()
    await recordProvisionalLaneDispatch(second.root, 'auth', 'auth#1', 'call-A')
    await recordProvisionalLaneDispatch(second.root, 'auth', 'auth#1', 'call-B')
    expect(await recordLaneDispatch(second.root, 'auth', 'auth#1', 'worker-A', 'call-A')).toEqual({
      ok: true,
    })
    expect(await readLaneHandoff(second.root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'call-B' }],
    })
    expect(await recordLaneDispatch(second.root, 'auth', 'auth#1', 'worker-B', 'call-B')).toEqual({
      ok: true,
    })
    await recordLaneDelivery(second.root, 'auth', 'auth#1', second.approvalHead, 'worker-B')
    // Repeated confirmation of the same launch keeps the delivered head.
    expect(await recordLaneDispatch(second.root, 'auth', 'auth#1', 'worker-B', 'call-B')).toEqual({
      ok: true,
    })
    expect(await readLaneHandoff(second.root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: second.approvalHead, assignment: 'worker-B' }],
    })
  })

  it('restores the previous reservation so a late launch cannot replace the confirmed owner', async () => {
    const { root, approvalHead } = await approvedChange()
    git(root, 'checkout', '-b', 'lane-b')
    await write(root, 'src/lane-b.ts', 'export const laneB = 1\n')
    const headB = await commit(root, 'lane b')
    git(root, 'checkout', 'main')
    // A confirms first; B's provisional launch displaces A and B confirms.
    expect(await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'call-A')).toEqual({
      ok: true,
    })
    expect(await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-A', 'call-A')).toEqual({
      ok: true,
    })
    expect(await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'call-B')).toEqual({
      ok: true,
    })
    expect(await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-B', 'call-B')).toEqual({
      ok: true,
    })
    expect(await recordLaneDelivery(root, 'auth', 'auth#1', headB, 'worker-B', 'call-B')).toEqual({
      ok: true,
    })
    // C displaces B and fails; rollback must restore B's reservation too.
    expect(await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'call-C')).toEqual({
      ok: true,
    })
    expect(await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'call-C')).toEqual({
      ok: true,
    })
    expect(await readLaneHandoff(root, 'auth')).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: headB, assignment: 'worker-B' }],
    })
    const stored = JSON.parse(
      await readFile(join(root, '.dsh', 'workflows', 'lane-handoff', 'auth.json'), 'utf8'),
    ) as { readonly lanes: ReadonlyArray<Record<string, unknown>> }
    expect(stored.lanes[0]).toMatchObject({
      lane: 'auth#1',
      head: headB,
      assignment: 'worker-B',
      reservation: 'call-B',
    })
    expect(stored.lanes[0]?.provisional).toBeUndefined()
    // A's delayed confirmation and delivery cannot take B's place; A's commit
    // is already included while B's unmerged head must keep readiness false.
    expect(await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-A', 'call-A')).toEqual({
      ok: true,
    })
    expect(await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-A')).toEqual({
      ok: true,
    })
    const after = await readLaneHandoff(root, 'auth')
    expect(after).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: headB, assignment: 'worker-B' }],
    })
    if (!after.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: after.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('not included in branch') })

    // The previous rollback metadata rejects a malformed reservation identity.
    const malformed = await approvedChange()
    await write(
      malformed.root,
      '.dsh/workflows/lane-handoff/auth.json',
      JSON.stringify({
        version: 1,
        change: 'auth',
        lanes: [
          {
            lane: 'auth#1',
            assignment: 'reservation-1',
            provisional: { previous: { reservation: 'bad reservation id' } },
          },
        ],
      }),
    )
    expect((await readLaneHandoff(malformed.root, 'auth')).ok).toBe(false)
  })

  it('preserves an existing empty lane assignment across a failed repeated launch', async () => {
    const { root } = await approvedChange()
    expect(await recordLaneDispatch(root, 'auth', 'auth#1')).toEqual({ ok: true })
    const before = await readLaneHandoff(root, 'auth')
    expect(before).toEqual({ ok: true, deliveries: [{ lane: 'auth#1' }] })
    if (!before.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: before.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
    expect(await recordProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-1')).toEqual({
      ok: true,
    })
    expect(await rollbackProvisionalLaneDispatch(root, 'auth', 'auth#1', 'reservation-1')).toEqual({
      ok: true,
    })
    const restored = await readLaneHandoff(root, 'auth')
    expect(restored).toEqual({ ok: true, deliveries: [{ lane: 'auth#1' }] })
    if (!restored.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: restored.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
  })

  it('accepts a fully approved assembled change', async () => {
    const { root } = await approvedChange()
    const readiness = await evaluateIntegrationReadiness({
      workspace: root,
      change: 'auth',
      runGit: defaultGit,
    })
    expect(readiness).toEqual({
      ready: true,
      state: 'ready',
      detail: '',
      remedy: '',
      specDigest: expect.any(String),
    })
  })

  it('clears a delivered head on re-dispatch and rejects a delivery from the old assignment', async () => {
    const { root, approvalHead } = await approvedChange()
    await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-old')
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-old')
    const delivered = await readLaneHandoff(root, 'auth')
    expect(delivered).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: approvalHead, assignment: 'worker-old' }],
    })
    if (!delivered.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: delivered.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: true })
    await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-new')
    const redispatched = await readLaneHandoff(root, 'auth')
    expect(redispatched).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'worker-new' }],
    })
    if (!redispatched.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: redispatched.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
    // The previous worker's late exit cannot restore its old delivered head.
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-old')
    expect(await readLaneHandoff(root, 'auth')).toEqual(redispatched)
    await recordLaneDelivery(root, 'auth', 'auth#1', approvalHead, 'worker-new')
    const redelivered = await readLaneHandoff(root, 'auth')
    expect(redelivered).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', head: approvalHead, assignment: 'worker-new' }],
    })
    if (!redelivered.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: redelivered.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: true })
    // A restart reads the persisted assignment, and another dispatch clears the head again.
    await recordLaneDispatch(root, 'auth', 'auth#1', 'worker-after-restart')
    const restarted = await readLaneHandoff(root, 'auth')
    expect(restarted).toEqual({
      ok: true,
      deliveries: [{ lane: 'auth#1', assignment: 'worker-after-restart' }],
    })
    if (!restarted.ok) throw new Error('handoff unreadable')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        lanes: restarted.deliveries,
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
  })

  it('refuses an integration live fallback when the snapshot saw unmerged-index or the recheck finds conflicts', async () => {
    const root = await repository()
    expect(
      await integrationLiveFallbackRefusal({
        workspace: root,
        fallbackCategory: 'unmerged-index',
        runGit: (async () => Buffer.from('')) as never,
      }),
    ).toContain('unresolved entries')
    let reads = 0
    const changing = (async (args: readonly string[]) => {
      if (args[0] !== 'ls-files') throw new Error('unexpected git command')
      reads += 1
      return Buffer.from('100644 aaa 1\tconflict.txt\n')
    }) as never
    expect(await integrationLiveFallbackRefusal({ workspace: root, runGit: changing })).toContain(
      'unresolved entries',
    )
    expect(reads).toBe(1)
    expect(
      await integrationLiveFallbackRefusal({
        workspace: root,
        runGit: (async () => {
          throw new Error('git unavailable')
        }) as never,
      }),
    ).toContain('cannot be read')
    expect(
      await integrationLiveFallbackRefusal({
        workspace: root,
        runGit: (async () => Buffer.from('')) as never,
      }),
    ).toBeUndefined()
  })

  it('refuses an empty plan, an incomplete plan, and a malformed checked line', async () => {
    const empty = await repository()
    await write(empty, 'openspec/changes/auth/tasks.md', '# Tasks\n\nNo numbered work.\n')
    await commit(empty, 'empty plan')
    expect(
      await evaluateIntegrationReadiness({ workspace: empty, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('no numbered tasks'),
    })

    const incomplete = await repository()
    await plan(
      incomplete,
      '# Tasks\n\n## 1. Lane (lane 1, owns `src/**`)\n\n- [x] 1.1 Done\n- [ ] 1.2 Missing\n',
    )
    await commit(incomplete, 'incomplete plan')
    expect(
      await evaluateIntegrationReadiness({
        workspace: incomplete,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('1.2') })

    const malformed = await repository()
    await plan(
      malformed,
      '# Tasks\n\n## 1. Lane (lane 1, owns `src/**`)\n\n- [x] 1.1 Done\n- [X] not numbered\n',
    )
    await commit(malformed, 'malformed plan')
    expect(
      await evaluateIntegrationReadiness({
        workspace: malformed,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('not a numbered task') })
  })

  it('refuses a missing, malformed, or uncommitted committed approval', async () => {
    const root = await repository()
    await plan(root)
    await commit(root, 'plan')
    const missing = await evaluateIntegrationReadiness({
      workspace: root,
      change: 'auth',
      runGit: defaultGit,
    })
    expect(missing).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('no committed portable task-review PASS'),
      remedy: expect.stringContaining('task-review'),
    })
    // An uncommitted approval cannot approve the branch.
    await approval(root, 'Add the engine')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('no committed portable') })
    // A committed malformed record is named, not treated as absent.
    await write(root, `openspec/changes/auth/reviews/${taskIdOf('Add the engine')}.json`, '{ nope')
    await commit(root, 'malformed approval')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({
      ready: false,
      state: 'unverifiable',
      detail: expect.stringContaining('not valid JSON'),
    })
  })

  it('reads the reviewer binding from the committed marker, not the dirty worktree', async () => {
    const root = await repository()
    await write(
      root,
      'openspec/review-approval.json',
      JSON.stringify({ version: 1, archiveGate: false, reviewerModel: 'model-A' }),
    )
    await plan(root)
    await commit(root, 'plan and marker')
    const taskId = await approval(root, 'Add the engine', {
      target: { provider: 'spawn', model: 'model-B' },
    })
    await commit(root, 'approval')
    await specPass(root)
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('model') })
    // A dirty marker matching the approval must not rebind this branch revision.
    await write(
      root,
      'openspec/review-approval.json',
      JSON.stringify({ version: 1, archiveGate: false, reviewerModel: 'model-B' }),
    )
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('model') })
    expect(taskId).toMatch(/^[0-9a-f]{16}$/u)
  })

  it('ignores a malformed stale approval but refuses a malformed current one', async () => {
    const { root } = await approvedChange()
    await write(root, 'openspec/changes/auth/reviews/0590f3bd6b2a129d.json', '{ broken')
    await commit(root, 'stale malformed approval')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: true })
    const taskId = taskIdOf('Add the engine')
    await write(root, `openspec/changes/auth/reviews/${taskId}.json`, '{ broken')
    await commit(root, 'current approval corrupted')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, state: 'unverifiable' })
  })

  it('refuses a stale or missing whole-spec PASS', async () => {
    const root = await repository()
    await plan(root)
    await commit(root, 'plan')
    await approval(root, 'Add the engine')
    await commit(root, 'approval')
    const missing = await evaluateIntegrationReadiness({
      workspace: root,
      change: 'auth',
      runGit: defaultGit,
    })
    expect(missing).toMatchObject({
      ready: false,
      detail: expect.stringContaining('no whole-spec PASS'),
    })
    await specPass(root)
    await write(root, 'openspec/changes/auth/design.md', '# Changed plan\n')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('stale') })
  })

  it('rejects portable approvals with unsupported fields or invalid worktreeDigest', async () => {
    const { root } = await approvedChange()
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: true })
    await approval(root, 'Add the engine', { session: 'session-1' })
    await commit(root, 'extra approval field')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('unsupported field "session"'),
    })
    await approval(root, 'Add the engine', { worktreeDigest: 'bad' })
    await commit(root, 'bad worktree digest')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('worktreeDigest must be 64 hex characters'),
    })
  })

  it('blocks a newer task-review ERROR after an older PASS and ignores removed-task history', async () => {
    const { root } = await approvedChange()
    const taskId = taskIdOf('Add the engine')
    const pass = settledEntry({
      runId: 'run-pass',
      verdict: 'PASS',
      findings: 0,
      unitKey: `task:${taskId}`,
      covered: [taskId],
      settledAt: '2026-01-01T00:00:00.000Z',
    })
    const lateError = settledEntry({
      runId: 'run-error',
      verdict: 'ERROR',
      failureClass: 'timeout',
      findings: 0,
      unitKey: `task:${taskId}`,
      covered: [taskId],
      settledAt: '2026-01-02T00:00:00.000Z',
    })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [pass, lateError],
      }),
    ).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('ERROR'),
      remedy: expect.stringContaining('retry the task review'),
    })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [
          settledEntry({
            runId: 'older-pass',
            verdict: 'PASS',
            findings: 0,
            settledAt: '2026-01-01T00:00:00.000Z',
          }),
          settledEntry({
            runId: 'newer-error',
            verdict: 'ERROR',
            failureClass: 'timeout',
            findings: 0,
            settledAt: '2026-01-02T00:00:00.000Z',
          }),
        ],
      }),
    ).toMatchObject({ ready: false, state: 'incomplete', detail: expect.stringContaining('ERROR') })
    const historical = settledEntry({
      runId: 'run-removed',
      verdict: 'FINDINGS',
      unitKey: 'task:0000000000000000',
      covered: ['0000000000000000'],
    })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [pass, lateError, historical],
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('ERROR') })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [pass, historical],
      }),
    ).toMatchObject({ ready: true })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [
          settledEntry({ runId: 'older-findings', settledAt: '2026-01-01T00:00:00.000Z' }),
          settledEntry({
            runId: 'newer-pass',
            verdict: 'PASS',
            findings: 0,
            settledAt: '2026-01-02T00:00:00.000Z',
          }),
        ],
      }),
    ).toMatchObject({ ready: true })
  })

  it('keeps FINDINGS for one covered set visible when another task set passes without unitKey', async () => {
    const root = await repository()
    const first = taskIdOf('First lane task')
    const second = taskIdOf('Second lane task')
    await plan(
      root,
      '# Tasks\n\n## 1. Lane (lane 1, owns `src/**`)\n\n- [x] 1.1 First lane task\n- [x] 1.2 Second lane task\n',
    )
    await commit(root, 'plan')
    await approval(root, 'First lane task')
    await approval(root, 'Second lane task')
    await commit(root, 'approvals')
    await specPass(root)
    const findings = settledEntry({
      runId: 'record:first',
      verdict: 'FINDINGS',
      findings: 1,
      covered: [first],
      settledAt: '2026-01-01T00:00:00.000Z',
    })
    const foreignPass = settledEntry({
      runId: 'record:second',
      verdict: 'PASS',
      findings: 0,
      covered: [second],
      settledAt: '2026-01-02T00:00:00.000Z',
    })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [findings, foreignPass],
      }),
    ).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('FINDINGS'),
    })
    const unidentifiedPass = settledEntry({
      runId: 'record:legacy-pass',
      verdict: 'PASS',
      findings: 0,
      settledAt: '2026-01-03T00:00:00.000Z',
    })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [findings, unidentifiedPass],
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('FINDINGS') })
  })

  it('refuses a live or settled unsuccessful task review', async () => {
    const { root } = await approvedChange()
    const live = await evaluateIntegrationReadiness({
      workspace: root,
      change: 'auth',
      runGit: defaultGit,
      live: [liveEntry()],
    })
    expect(live).toMatchObject({ ready: false, detail: expect.stringContaining('is live') })
    const settled = await evaluateIntegrationReadiness({
      workspace: root,
      change: 'auth',
      runGit: defaultGit,
      settled: [settledEntry({ runId: 'run-A', unitKey: 'task:e7ad7f91daa6b9d2' })],
    })
    expect(settled).toMatchObject({
      ready: false,
      detail: expect.stringContaining(
        'FINDINGS for change "auth" (run "run-A", unit "task:e7ad7f91daa6b9d2")',
      ),
      remedy: expect.stringContaining(
        'fix reproduced P0 blockers and blocking conformance gaps at either severity, including P1 conformance gaps, defer only non-blocking P1 observations in local review records, and re-review after the reviewed inputs change',
      ),
    })
    const policyRefused = await evaluateIntegrationReadiness({
      workspace: root,
      change: 'auth',
      runGit: defaultGit,
      settled: [
        settledEntry({
          verdict: 'ERROR',
          failureClass: 'permission',
          policyRefusal: true,
          findings: 0,
        }),
      ],
    })
    expect(policyRefused).toMatchObject({
      ready: false,
      detail: expect.stringContaining('CYBER_POLICY'),
      remedy: expect.stringContaining('/workflows retry-policy'),
    })
    // The same settlement for another change does not block this one.
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        settled: [settledEntry({ change: 'other' })],
      }),
    ).toMatchObject({ ready: true })
  })

  it('requires every dispatched lane delivery to be included in the branch', async () => {
    const { root } = await approvedChange()
    const head = git(root, 'rev-parse', 'HEAD')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        lanes: [{ lane: 'auth#1', head }],
      }),
    ).toMatchObject({ ready: true })
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        lanes: [{ lane: 'auth#1' }],
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('delivered no head') })
    // A lane commit outside the assembled branch is not merged.
    git(root, 'checkout', '-b', 'lane/side')
    await write(root, 'src/side.ts', 'export const side = 1\n')
    const sideHead = await commit(root, 'lane work')
    git(root, 'checkout', 'main')
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
        lanes: [{ lane: 'auth#2', head: sideHead }],
      }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('not included') })
    // The lead-only lane needs no delivery, so no entry is required.
    expect(
      await evaluateIntegrationReadiness({
        workspace: root,
        change: 'auth',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ready: true })
  })

  it('refuses an index with unresolved entries', async () => {
    const { root } = await approvedChange()
    git(root, 'checkout', '-b', 'side')
    await write(root, 'conflict.txt', 'side\n')
    await commit(root, 'side')
    git(root, 'checkout', 'main')
    await write(root, 'conflict.txt', 'main\n')
    await commit(root, 'main')
    expect(() => git(root, 'merge', 'side')).toThrow()
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({
      ready: false,
      state: 'incomplete',
      detail: expect.stringContaining('unresolved entries'),
    })
  })

  it('reports unreadable Git state as unverifiable', async () => {
    const { root } = await approvedChange()
    const broken: typeof defaultGit = async (args, cwd, signal) => {
      if (args[0] === 'ls-files' && args[1] === '-u') {
        throw new Error('the index cannot be read')
      }
      return await defaultGit(args, cwd, signal)
    }
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: broken }),
    ).toMatchObject({
      ready: false,
      state: 'unverifiable',
      detail: expect.stringContaining('Git index state'),
    })
  })

  it('keeps a recorded conflict ineligible until a completed resolution', async () => {
    const { root } = await approvedChange()
    const attempted = git(root, 'rev-parse', 'HEAD')
    const state = {
      version: 1 as const,
      baseRef: 'main',
      baseHead: attempted,
      branchHead: attempted,
      state: 'review-required' as const,
      conflictAt: { baseHead: attempted, branchHead: attempted },
    }
    expect((await writeMergeState(root, 'auth', state)).ok).toBe(true)
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, detail: expect.stringContaining('completed resolution') })
    // A commit that contains the attempted branch and base is a resolution.
    await write(root, 'resolved.txt', 'resolved\n')
    const resolution = await commit(root, 'resolve')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({
      ready: true,
    })
    expect(resolution).not.toBe(attempted)
  })

  it('fails closed on a malformed merge state', async () => {
    const { root } = await approvedChange()
    await write(root, '.dsh/workflows/records/integration-review/auth/merge.json', '{ broken')
    expect(
      await evaluateIntegrationReadiness({ workspace: root, change: 'auth', runGit: defaultGit }),
    ).toMatchObject({ ready: false, state: 'unverifiable' })
  })
})
