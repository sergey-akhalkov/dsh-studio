import type {
  ScheduleApi,
  ScheduleCreateRequest,
  ScheduleEditRequest,
  ScheduleTask,
  ScheduleUpdatePatch,
  WeeklyTiming,
} from '../lib/schedule.js'

/**
 * In-memory Schedule seam with compare-and-swap, delete results, and an
 * injectable failure count for teardown/retry tests.
 */
export class FakeSchedule implements ScheduleApi {
  readonly tasks: ScheduleTask[] = []
  readonly creates: ScheduleCreateRequest[] = []
  readonly edits: ScheduleEditRequest[] = []
  readonly timingByTask = new Map<string, WeeklyTiming>()
  failEdits = 0
  conflictEdits = 0
  private nextId = 1
  private clock = Date.parse('2026-12-26T00:00:00.000Z')

  private stamp(): string {
    this.clock += 1000
    return new Date(this.clock).toISOString()
  }

  private task(id: string): ScheduleTask | undefined {
    return this.tasks.find((task) => task.id === id)
  }

  async create(request: ScheduleCreateRequest): Promise<ScheduleTask> {
    this.creates.push(request)
    const id = `task-${String(this.nextId)}`
    const sessionId = `session-${String(this.nextId)}`
    this.nextId += 1
    const task: ScheduleTask = {
      id,
      title: request.title,
      prompt: request.prompt.trim(),
      status: 'active',
      updatedAt: this.stamp(),
      target:
        request.target.kind === 'new_once'
          ? { kind: 'new_once', sessionId }
          : request.target.kind === 'new'
            ? { kind: 'new' }
            : { kind: 'session', sessionId: request.target.sessionId },
    }
    this.tasks.push(task)
    this.timingByTask.set(id, request.timing)
    return { ...task }
  }

  async catalog(): Promise<readonly ScheduleTask[]> {
    return this.tasks.map((task) => ({ ...task }))
  }

  async edit(request: ScheduleEditRequest): Promise<unknown> {
    this.edits.push(request)
    if (this.conflictEdits > 0) {
      this.conflictEdits -= 1
      return { id: request.id, code: 'schedule_conflict' }
    }
    if (this.failEdits > 0) {
      this.failEdits -= 1
      throw new Error('injected Schedule edit failure')
    }
    const task = this.task(request.id)
    if (task === undefined) return { id: request.id, code: 'schedule_not_found' }
    if ((request.expectedUpdatedAt ?? null) !== (task.updatedAt ?? null)) {
      return { id: request.id, code: 'schedule_conflict' }
    }
    if (request.action === 'delete') {
      this.tasks.splice(this.tasks.indexOf(task), 1)
      return { id: request.id, deleted: true }
    }
    const patch: ScheduleUpdatePatch = request.patch
    const updated: ScheduleTask = {
      ...task,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.prompt === undefined ? {} : { prompt: patch.prompt.trim() }),
      ...(patch.active === undefined
        ? {}
        : { status: patch.active ? ('active' as const) : ('paused' as const) }),
      ...(patch.target === undefined
        ? {}
        : {
            target:
              patch.target.kind === 'session'
                ? { kind: 'session', sessionId: patch.target.sessionId }
                : { kind: patch.target.kind, sessionId: task.target?.sessionId },
          }),
      updatedAt: this.stamp(),
    }
    this.tasks.splice(this.tasks.indexOf(task), 1, updated)
    return { ...updated }
  }

  /** Simulate Schedule's first delivery converting new_once into a fixed Session. */
  deliverFirst(id: string): void {
    const index = this.tasks.findIndex((task) => task.id === id)
    const task = this.tasks[index]
    if (task?.target?.sessionId === undefined) throw new Error('task has no reserved Session')
    this.tasks[index] = {
      ...task,
      target: { kind: 'session', sessionId: task.target.sessionId },
    }
  }
}
