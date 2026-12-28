import { assertSnapshotSafe } from '@dsh-studio/mesh-core'
import { describe, expect, it } from 'vitest'
import {
  applyBoardCommand,
  type BoardCommand,
  type BoardState,
  emptyBoardState,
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
})
