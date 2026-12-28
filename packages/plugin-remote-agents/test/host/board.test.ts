import { assertSnapshotSafe } from '@dsh-studio/mesh-core'
import { describe, expect, it } from 'vitest'
import {
  applyBoardCommand,
  type BoardCommand,
  type BoardState,
  emptyBoardState,
  type TaskDispatch,
  unsatisfiedTaskDependencies,
} from '../../src/host/board.js'

function run(state: BoardState, command: BoardCommand): BoardState {
  return applyBoardCommand(state, command).state
}

function command(state: BoardState, input: BoardCommand) {
  return applyBoardCommand(state, input)
}

describe('replicated orchestration board', () => {
  it('binds one current lead and runs a task through every lifecycle state idempotently', () => {
    let state = emptyBoardState()
    const bound = command(state, {
      id: 'bind-1',
      kind: 'lead.bind',
      nodeId: 'pc-a',
      sessionId: 'session-1',
      term: 1,
      epoch: 1,
      at: 1,
    })
    expect(bound.result.ok).toBe(true)
    expect(bound.state.leadBinding).toMatchObject({
      nodeId: 'pc-a',
      sessionId: 'session-1',
      term: 1,
      epoch: 1,
    })
    state = bound.state
    state = run(state, {
      id: 'bind-2',
      kind: 'lead.bind',
      nodeId: 'pc-b',
      sessionId: 'session-2',
      term: 2,
      epoch: 1,
      at: 1,
    })
    const stale = command(state, {
      id: 'bind-stale',
      kind: 'lead.bind',
      nodeId: 'pc-a',
      sessionId: 'session-1',
      term: 1,
      epoch: 1,
    })
    expect(stale.result).toMatchObject({ ok: false, code: 'stale-leadership' })
    state = stale.state

    state = run(state, {
      id: 'create-1',
      kind: 'task.create',
      taskId: 'task-1',
      title: 'Build artifacts',
      description: 'summary only',
      at: 2,
    })
    expect(state.tasks['task-1']?.status).toBe('accepted')
    state = run(state, {
      id: 'assign-1',
      kind: 'task.assign',
      taskId: 'task-1',
      workerId: 'pc-b',
      attemptId: 'attempt-1',
      at: 3,
    })
    expect(state.tasks['task-1']?.status).toBe('assigned')
    state = run(state, {
      id: 'start-1',
      kind: 'task.start',
      taskId: 'task-1',
      workerId: 'pc-b',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      at: 4,
    })
    expect(state.tasks['task-1']?.status).toBe('running')
    state = run(state, {
      id: 'attention-1',
      kind: 'task.attention',
      taskId: 'task-1',
      attentionId: 'ask-1',
      at: 5,
    })
    expect(state.tasks['task-1']?.status).toBe('waiting-human')
    expect(state.tasks['task-1']?.attention?.id).toBe('ask-1')
    const secondAttention = command(state, {
      id: 'attention-2',
      kind: 'task.attention',
      taskId: 'task-1',
      attentionId: 'ask-2',
      at: 6,
    })
    expect(secondAttention.result).toMatchObject({ ok: false, code: 'attention-pending' })
    state = secondAttention.state
    state = run(state, {
      id: 'resume-1',
      kind: 'task.resume',
      taskId: 'task-1',
      attentionId: 'ask-1',
      at: 7,
    })
    expect(state.tasks['task-1']?.status).toBe('running')
    const staleComplete = command(state, {
      id: 'complete-stale',
      kind: 'task.complete',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 2,
      epoch: 1,
      resultRef: { commit: 'deadbeef' },
      at: 8,
    })
    expect(staleComplete.result).toMatchObject({ ok: false, code: 'stale-attempt' })
    state = staleComplete.state
    const completed = command(state, {
      id: 'complete-1',
      kind: 'task.complete',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      resultRef: { commit: 'abc123', branch: 'feature/demo' },
      at: 9,
    })
    expect(completed.result.ok).toBe(true)
    expect(completed.state.tasks['task-1']?.status).toBe('done')
    expect(completed.state.tasks['task-1']?.result).toMatchObject({
      outcome: 'done',
      reference: { commit: 'abc123', branch: 'feature/demo' },
    })
    const duplicate = command(completed.state, {
      id: 'complete-1',
      kind: 'task.complete',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      term: 1,
      epoch: 1,
      resultRef: { commit: 'other' },
      at: 10,
    })
    expect(duplicate.result).toEqual(completed.result)
    expect(duplicate.state).toBe(completed.state)
    expect(duplicate.state.revision).toBe(completed.state.revision)
  })

  it('rejects self, unknown and cyclic edges and gates work on prerequisites', () => {
    let state = emptyBoardState()
    for (const taskId of ['a', 'b', 'c']) {
      state = run(state, { id: `create-${taskId}`, kind: 'task.create', taskId, title: taskId })
    }
    const self = command(state, {
      id: 'self',
      kind: 'task.edge.add',
      prerequisite: 'a',
      dependent: 'a',
    })
    expect(self.result).toMatchObject({ ok: false, code: 'self-dependency' })
    const unknown = command(self.state, {
      id: 'unknown',
      kind: 'task.edge.add',
      prerequisite: 'a',
      dependent: 'missing',
    })
    expect(unknown.result).toMatchObject({ ok: false, code: 'unknown-task' })
    state = run(unknown.state, {
      id: 'a-b',
      kind: 'task.edge.add',
      prerequisite: 'a',
      dependent: 'b',
      at: 1,
    })
    state = run(state, {
      id: 'b-c',
      kind: 'task.edge.add',
      prerequisite: 'b',
      dependent: 'c',
      at: 2,
    })
    expect(state.tasks.b?.status).toBe('blocked')
    expect(state.tasks.c?.status).toBe('blocked')
    expect(unsatisfiedTaskDependencies(state, 'c')).toEqual(['b'])
    const cycle = command(state, {
      id: 'c-a',
      kind: 'task.edge.add',
      prerequisite: 'c',
      dependent: 'a',
    })
    expect(cycle.result).toMatchObject({ ok: false, code: 'dependency-cycle' })
    const blockedAssign = command(cycle.state, {
      id: 'assign-b',
      kind: 'task.assign',
      taskId: 'b',
      workerId: 'w',
      attemptId: 'attempt-b',
    })
    expect(blockedAssign.result).toMatchObject({ ok: false, code: 'task-not-ready' })
    state = blockedAssign.state
    state = run(state, {
      id: 'a-assign',
      kind: 'task.assign',
      taskId: 'a',
      workerId: 'w',
      attemptId: 'attempt-a',
    })
    state = run(state, {
      id: 'a-start',
      kind: 'task.start',
      taskId: 'a',
      workerId: 'w',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
    })
    const runningEdge = command(state, {
      id: 'add-to-running',
      kind: 'task.edge.add',
      prerequisite: 'b',
      dependent: 'a',
    })
    expect(runningEdge.result).toMatchObject({ ok: false, code: 'task-in-progress' })
    state = run(runningEdge.state, {
      id: 'a-complete',
      kind: 'task.complete',
      taskId: 'a',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
      resultRef: { ref: 'a-result' },
    })
    expect(state.tasks.b?.status).toBe('accepted')
    expect(state.tasks.c?.status).toBe('blocked')
    const doneEdge = command(state, {
      id: 'add-to-done',
      kind: 'task.edge.add',
      prerequisite: 'b',
      dependent: 'a',
    })
    expect(doneEdge.result).toMatchObject({ ok: false, code: 'task-in-progress' })
    const duplicateEdge = command(state, {
      id: 'duplicate-edge',
      kind: 'task.edge.add',
      prerequisite: 'a',
      dependent: 'b',
    })
    expect(duplicateEdge.result.ok).toBe(true)
    expect(duplicateEdge.state.revision).toBe(state.revision)
    expect(duplicateEdge.state.commandResults['duplicate-edge']).toMatchObject({ ok: true })
  })

  it('keeps dependents blocked when a prerequisite stops or is unknown until reconciled or unlinked', () => {
    let state = emptyBoardState()
    for (const taskId of ['p1', 'c1', 'p2', 'c2']) {
      state = run(state, { id: `create-${taskId}`, kind: 'task.create', taskId, title: taskId })
    }
    state = run(state, {
      id: 'bug-edge',
      kind: 'task.edge.add',
      prerequisite: 'p1',
      dependent: 'c1',
    })
    state = run(state, {
      id: 'unknown-edge',
      kind: 'task.edge.add',
      prerequisite: 'p2',
      dependent: 'c2',
    })

    state = run(state, {
      id: 'p1-assign',
      kind: 'task.assign',
      taskId: 'p1',
      workerId: 'w',
      attemptId: 'p1-a',
    })
    state = run(state, {
      id: 'p1-start',
      kind: 'task.start',
      taskId: 'p1',
      workerId: 'w',
      attemptId: 'p1-a',
      term: 1,
      epoch: 1,
    })
    state = run(state, { id: 'p1-stop', kind: 'task.stop', taskId: 'p1', attemptId: 'p1-a' })
    expect(state.tasks.p1?.status).toBe('stopped')
    expect(state.tasks.c1?.status).toBe('blocked')
    state = run(state, {
      id: 'remove-bug-edge',
      kind: 'task.edge.remove',
      prerequisite: 'p1',
      dependent: 'c1',
    })
    expect(state.tasks.c1?.status).toBe('accepted')

    state = run(state, {
      id: 'p2-assign',
      kind: 'task.assign',
      taskId: 'p2',
      workerId: 'w',
      attemptId: 'p2-a',
    })
    state = run(state, {
      id: 'p2-start',
      kind: 'task.start',
      taskId: 'p2',
      workerId: 'w',
      attemptId: 'p2-a',
      term: 2,
      epoch: 3,
    })
    state = run(state, { id: 'p2-unknown', kind: 'task.unknown', taskId: 'p2', attemptId: 'p2-a' })
    expect(state.tasks.p2?.status).toBe('unknown')
    expect(state.tasks.c2?.status).toBe('blocked')
    const staleReconcile = command(state, {
      id: 'p2-reconcile-stale',
      kind: 'task.reconcile',
      taskId: 'p2',
      attemptId: 'p2-a',
      term: 1,
      epoch: 1,
      outcome: 'done',
    })
    expect(staleReconcile.result).toMatchObject({ ok: false, code: 'stale-attempt' })
    state = run(staleReconcile.state, {
      id: 'p2-reconcile',
      kind: 'task.reconcile',
      taskId: 'p2',
      attemptId: 'p2-a',
      term: 2,
      epoch: 3,
      outcome: 'done',
      resultRef: { commit: 'p2-result' },
    })
    expect(state.tasks.p2?.status).toBe('done')
    expect(state.tasks.c2?.status).toBe('accepted')
  })

  it('keeps snapshots transcript-free and preserves deterministic state through the reducer', () => {
    let state = emptyBoardState()
    state = run(state, { id: 'c', kind: 'task.create', taskId: 't', title: 'Task' })
    state = run(state, {
      id: 'assign',
      kind: 'task.assign',
      taskId: 't',
      workerId: 'w',
      attemptId: 'a',
    })
    state = run(state, {
      id: 'start',
      kind: 'task.start',
      taskId: 't',
      workerId: 'w',
      attemptId: 'a',
      term: 1,
      epoch: 1,
    })
    state = run(state, {
      id: 'complete',
      kind: 'task.complete',
      taskId: 't',
      attemptId: 'a',
      term: 1,
      epoch: 1,
      resultRef: { commit: 'abc', patch: 'refs/patches/1' },
    })
    expect(() => assertSnapshotSafe(state)).not.toThrow()
    const snapshot = JSON.stringify(state)
    expect(snapshot).not.toMatch(/transcript|attachment|private\s*key|credential/i)
    expect(snapshot).toContain('refs/patches/1')
  })

  it('replicates dispatch and reservations through snapshots and clears them on done', () => {
    let state = emptyBoardState()
    state = run(state, { id: 'create-a', kind: 'task.create', taskId: 'a', title: 'A' })
    state = run(state, {
      id: 'assign-a',
      kind: 'task.assign',
      taskId: 'a',
      workerId: 'w1',
      attemptId: 'attempt-a',
      dispatch: {
        workspacePath: '/work/project',
        repo: { commit: 'abc123', branch: 'feature/demo' },
        agentPreset: 'standard',
        resources: ['gpu', 'build'],
        timeBudgetMs: 30_000,
        costBudget: 5_000,
      },
      at: 2,
    })
    const dispatch = {
      workspacePath: '/work/project',
      repo: { commit: 'abc123', branch: 'feature/demo' },
      agentPreset: 'standard',
      resources: ['gpu', 'build'],
      timeBudgetMs: 30_000,
      costBudget: 5_000,
    }
    const reservation = {
      taskId: 'a',
      workerId: 'w1',
      attemptId: 'attempt-a',
      resources: ['gpu', 'build'],
      reservedAt: 2,
    }
    expect(state.tasks.a?.dispatch).toEqual(dispatch)
    expect(state.tasks.a?.reservation).toEqual(reservation)
    const snapshot = JSON.parse(JSON.stringify(state)) as BoardState
    expect(snapshot.tasks.a).toEqual(state.tasks.a)
    expect(structuredClone(state).tasks.a).toEqual(state.tasks.a)
    expect(() => assertSnapshotSafe(snapshot)).not.toThrow()

    const withoutDispatch = run(snapshot, {
      id: 'create-b',
      kind: 'task.create',
      taskId: 'b',
      title: 'B',
      at: 2,
    })
    const legacy = run(withoutDispatch, {
      id: 'assign-b',
      kind: 'task.assign',
      taskId: 'b',
      workerId: 'w2',
      attemptId: 'attempt-b',
      at: 3,
    })
    expect(legacy.tasks.b?.dispatch).toBeUndefined()
    expect(legacy.tasks.b?.reservation).toEqual({
      taskId: 'b',
      workerId: 'w2',
      attemptId: 'attempt-b',
      resources: [],
      reservedAt: 3,
    })

    const started = command(snapshot, {
      id: 'start-a',
      kind: 'task.start',
      taskId: 'a',
      workerId: 'w1',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
      at: 3,
    })
    expect(started.result.ok).toBe(true)
    expect(started.state.tasks.a?.dispatch).toEqual(dispatch)
    expect(started.state.tasks.a?.reservation).toEqual(reservation)
    const paused = command(started.state, {
      id: 'attention-a',
      kind: 'task.attention',
      taskId: 'a',
      attentionId: 'ask-a',
      at: 4,
    })
    expect(paused.result.ok).toBe(true)
    expect(paused.state.tasks.a?.status).toBe('waiting-human')
    expect(paused.state.tasks.a?.reservation).toEqual(reservation)
    const completed = command(paused.state, {
      id: 'complete-a',
      kind: 'task.complete',
      taskId: 'a',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
      resultRef: { commit: 'abc123' },
      at: 5,
    })
    expect(completed.result.ok).toBe(true)
    expect(completed.state.tasks.a?.status).toBe('done')
    expect(completed.state.tasks.a?.reservation).toBeUndefined()
    expect(completed.state.tasks.a?.dispatch).toBeUndefined()
    expect(completed.state.tasks.a?.assignment).toBeUndefined()
    expect(completed.state.tasks.a?.attention).toBeUndefined()
    const completedSnapshot = JSON.parse(JSON.stringify(completed.state)) as BoardState
    expect(completedSnapshot.tasks.a).toEqual(completed.state.tasks.a)
  })

  it('rejects malformed dispatch and reserved resource conflicts deterministically', () => {
    let state = emptyBoardState()
    for (const taskId of ['a', 'b', 'c']) {
      state = run(state, { id: `create-${taskId}`, kind: 'task.create', taskId, title: taskId })
    }
    const malformed: readonly unknown[] = [
      'not-an-object',
      null,
      [],
      { workspaceId: '' },
      { workspacePath: 7 },
      { repo: { commit: '' } },
      { repo: { commit: 'abc', branch: '' } },
      { repo: { commit: 'abc', extra: true } },
      { agentPreset: '' },
      { resources: 'gpu' },
      { resources: ['gpu', ''] },
      { timeBudgetMs: 0 },
      { costBudget: -1 },
      { unexpected: true },
    ]
    for (const [index, dispatch] of malformed.entries()) {
      const input: BoardCommand = {
        id: `malformed-assign-${index}`,
        kind: 'task.assign',
        taskId: 'a',
        workerId: 'w1',
        attemptId: `malformed-attempt-${index}`,
        dispatch: dispatch as TaskDispatch,
        at: 1,
      }
      const rejected = command(state, input)
      expect(rejected.result).toMatchObject({ ok: false, code: 'invalid-command' })
      expect(rejected.state.revision).toBe(state.revision)
      expect(rejected.state.tasks.a?.status).toBe('accepted')
      expect(rejected.state.tasks.a?.reservation).toBeUndefined()
      expect(rejected.state.tasks.a?.dispatch).toBeUndefined()
      const repeated = command(rejected.state, input)
      expect(repeated.result).toEqual(rejected.result)
      state = rejected.state
    }

    const assignedA = command(state, {
      id: 'assign-a',
      kind: 'task.assign',
      taskId: 'a',
      workerId: 'w1',
      attemptId: 'attempt-a',
      dispatch: { workspaceId: 'project', resources: ['gpu', 'build'] },
      at: 2,
    })
    expect(assignedA.result.ok).toBe(true)
    state = assignedA.state
    const conflict = command(state, {
      id: 'assign-b-conflict',
      kind: 'task.assign',
      taskId: 'b',
      workerId: 'w1',
      attemptId: 'attempt-b',
      dispatch: { resources: ['build'] },
      at: 3,
    })
    expect(conflict.result).toMatchObject({ ok: false, code: 'resource-busy' })
    expect(conflict.state.tasks.b?.status).toBe('accepted')
    expect(conflict.state.tasks.b?.reservation).toBeUndefined()
    state = conflict.state
    const otherWorker = command(state, {
      id: 'assign-b-other-worker',
      kind: 'task.assign',
      taskId: 'b',
      workerId: 'w2',
      attemptId: 'attempt-b',
      dispatch: { resources: ['build'] },
      at: 4,
    })
    expect(otherWorker.result.ok).toBe(true)
    state = otherWorker.state

    let unknownState = run(state, {
      id: 'create-d',
      kind: 'task.create',
      taskId: 'd',
      title: 'd',
      at: 5,
    })
    unknownState = run(unknownState, {
      id: 'assign-d',
      kind: 'task.assign',
      taskId: 'd',
      workerId: 'w3',
      attemptId: 'attempt-d',
      dispatch: { resources: ['oven'] },
      at: 6,
    })
    unknownState = run(unknownState, {
      id: 'start-d',
      kind: 'task.start',
      taskId: 'd',
      workerId: 'w3',
      attemptId: 'attempt-d',
      term: 1,
      epoch: 1,
      at: 7,
    })
    unknownState = run(unknownState, {
      id: 'unknown-d',
      kind: 'task.unknown',
      taskId: 'd',
      attemptId: 'attempt-d',
      at: 8,
    })
    expect(unknownState.tasks.d?.reservation?.resources).toEqual(['oven'])
    const withE = run(unknownState, {
      id: 'create-e',
      kind: 'task.create',
      taskId: 'e',
      title: 'e',
      at: 9,
    })
    const conflictUnknown = command(withE, {
      id: 'assign-e',
      kind: 'task.assign',
      taskId: 'e',
      workerId: 'w3',
      attemptId: 'attempt-e',
      dispatch: { resources: ['oven'] },
      at: 10,
    })
    expect(conflictUnknown.result).toMatchObject({ ok: false, code: 'resource-busy' })
    expect(conflictUnknown.state.tasks.e?.reservation).toBeUndefined()

    state = run(state, {
      id: 'start-a',
      kind: 'task.start',
      taskId: 'a',
      workerId: 'w1',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
      at: 11,
    })
    state = run(state, {
      id: 'complete-a',
      kind: 'task.complete',
      taskId: 'a',
      attemptId: 'attempt-a',
      term: 1,
      epoch: 1,
      resultRef: { commit: 'abc' },
      at: 12,
    })
    expect(state.tasks.a?.reservation).toBeUndefined()
    expect(state.tasks.a?.dispatch).toBeUndefined()
    state = run(state, {
      id: 'create-f',
      kind: 'task.create',
      taskId: 'f',
      title: 'f',
      at: 13,
    })
    const reassigned = command(state, {
      id: 'assign-f',
      kind: 'task.assign',
      taskId: 'f',
      workerId: 'w1',
      attemptId: 'attempt-f',
      dispatch: { resources: ['gpu', 'build'] },
      at: 14,
    })
    expect(reassigned.result.ok).toBe(true)
  })

  it('clears attention and reservations on terminal completion, stop and reconciliation', () => {
    const startWaiting = (taskId: string): BoardState => {
      let state = emptyBoardState()
      state = run(state, { id: `create-${taskId}`, kind: 'task.create', taskId, title: taskId })
      state = run(state, {
        id: `assign-${taskId}`,
        kind: 'task.assign',
        taskId,
        workerId: 'w',
        attemptId: `attempt-${taskId}`,
        dispatch: { workspaceId: 'project', resources: ['gpu'] },
        at: 1,
      })
      state = run(state, {
        id: `start-${taskId}`,
        kind: 'task.start',
        taskId,
        workerId: 'w',
        attemptId: `attempt-${taskId}`,
        term: 1,
        epoch: 1,
        at: 2,
      })
      return run(state, {
        id: `attention-${taskId}`,
        kind: 'task.attention',
        taskId,
        attentionId: `ask-${taskId}`,
        at: 3,
      })
    }
    const completed = command(startWaiting('done-task'), {
      id: 'complete-done-task',
      kind: 'task.complete',
      taskId: 'done-task',
      attemptId: 'attempt-done-task',
      term: 1,
      epoch: 1,
      resultRef: { commit: 'abc' },
      at: 4,
    })
    expect(completed.result.ok).toBe(true)
    expect(completed.state.tasks['done-task']?.status).toBe('done')
    expect(completed.state.tasks['done-task']?.attention).toBeUndefined()
    expect(completed.state.tasks['done-task']?.reservation).toBeUndefined()
    expect(completed.state.tasks['done-task']?.dispatch).toBeUndefined()

    const stopped = command(startWaiting('stopped-task'), {
      id: 'stop-stopped-task',
      kind: 'task.stop',
      taskId: 'stopped-task',
      attemptId: 'attempt-stopped-task',
      at: 4,
    })
    expect(stopped.result.ok).toBe(true)
    expect(stopped.state.tasks['stopped-task']?.status).toBe('stopped')
    expect(stopped.state.tasks['stopped-task']?.attention).toBeUndefined()
    expect(stopped.state.tasks['stopped-task']?.reservation).toBeUndefined()

    const unknown = run(startWaiting('reconciled-task'), {
      id: 'unknown-reconciled-task',
      kind: 'task.unknown',
      taskId: 'reconciled-task',
      attemptId: 'attempt-reconciled-task',
      at: 4,
    })
    expect(unknown.tasks['reconciled-task']?.reservation).toBeDefined()
    const reconciled = command(unknown, {
      id: 'reconcile-reconciled-task',
      kind: 'task.reconcile',
      taskId: 'reconciled-task',
      attemptId: 'attempt-reconciled-task',
      term: 1,
      epoch: 1,
      outcome: 'done',
      resultRef: { commit: 'done' },
      at: 5,
    })
    expect(reconciled.result.ok).toBe(true)
    expect(reconciled.state.tasks['reconciled-task']?.status).toBe('done')
    expect(reconciled.state.tasks['reconciled-task']?.attention).toBeUndefined()
    expect(reconciled.state.tasks['reconciled-task']?.reservation).toBeUndefined()
    expect(reconciled.state.tasks['reconciled-task']?.dispatch).toBeUndefined()

    let assigned = emptyBoardState()
    assigned = run(assigned, {
      id: 'c-assigned',
      kind: 'task.create',
      taskId: 'assigned',
      title: 'assigned',
    })
    assigned = run(assigned, {
      id: 'assign-assigned',
      kind: 'task.assign',
      taskId: 'assigned',
      workerId: 'w',
      attemptId: 'attempt-assigned',
      dispatch: { resources: ['gpu'] },
      at: 1,
    })
    assigned = run(assigned, {
      id: 'stop-assigned',
      kind: 'task.stop',
      taskId: 'assigned',
      attemptId: 'attempt-assigned',
      at: 2,
    })
    expect(assigned.tasks.assigned?.status).toBe('stopped')
    expect(assigned.tasks.assigned?.reservation).toBeUndefined()
    expect(assigned.tasks.assigned?.dispatch).toBeUndefined()
  })
})
