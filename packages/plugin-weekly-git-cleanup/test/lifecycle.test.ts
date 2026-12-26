import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../lib/config.js'
import { apply, inject, name } from '../lib/index.js'
import { TASK_MARKER } from '../lib/prompt.js'
import { classifyDisposal, type LoaderEntryLike, reconcile, teardown } from '../lib/schedule.js'
import { bindingFilePath, readBinding, scopeIdFor, writeBinding } from '../lib/state.js'
import { FakeSchedule } from './fake-schedule.js'

const prompt = `${TASK_MARKER}\n\nPrompt.\n`
const stateRoots: string[] = []
const savedStateRoot = process.env.DSH_SETUP_WEEKLY_CLEANUP_STATE_ROOT

afterEach(() => {
  vi.restoreAllMocks()
  if (savedStateRoot === undefined) delete process.env.DSH_SETUP_WEEKLY_CLEANUP_STATE_ROOT
  else process.env.DSH_SETUP_WEEKLY_CLEANUP_STATE_ROOT = savedStateRoot
  for (const root of stateRoots) rmSync(root, { recursive: true, force: true })
  stateRoots.length = 0
})

function isolatedRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'weekly-git-cleanup-lifecycle-'))
  stateRoots.push(root)
  process.env.DSH_SETUP_WEEKLY_CLEANUP_STATE_ROOT = join(root, 'state')
  return root
}

function options(root: string) {
  return resolveConfig({ workspaceRegistryFile: join(root, 'workspace.json') }, {}, root)
}

function rowDisabled(root: string) {
  return bindingFilePath(join(root, 'state'), scopeIdFor({ profileDir: join(root, 'profile') }))
}

type EntryState = {
  readonly registered: boolean
  readonly disabled?: boolean
  readonly rootUid?: number | null
  readonly getterDisabled?: boolean
}

function loaderEntry(state: EntryState): LoaderEntryLike {
  const options = { id: 'dsh-studio-weekly-git-cleanup', disabled: state.disabled ?? false }
  const tree: {
    store: Record<string, unknown>
    ctx: { fiber: { uid: number | null } }
  } = {
    store: {},
    ctx: { fiber: { uid: state.rootUid === undefined ? 1 : state.rootUid } },
  }
  const entry: {
    options: typeof options
    disabled?: boolean
    parent: { tree: typeof tree }
  } = { options, parent: { tree } }
  if (state.getterDisabled !== undefined) entry.disabled = state.getterDisabled
  if (state.registered) tree.store[options.id] = entry
  return entry as LoaderEntryLike
}

function fakeContext(schedule: FakeSchedule | undefined, entry: LoaderEntryLike, dir: string) {
  let disposer: (() => Promise<void> | void) | undefined
  const ctx = {
    get(service: string): unknown {
      if (service === 'schedule') return schedule
      if (service === 'profileContext') return { dir }
      return undefined
    },
    fiber: { entry },
    effect(callback: () => (() => Promise<void> | void) | void): () => void {
      disposer = callback() ?? undefined
      return () => {
        void disposer?.()
      }
    },
  }
  return {
    ctx,
    async dispose(): Promise<void> {
      await disposer?.()
    },
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

describe('Loader disposal classification', () => {
  it('maps the observed entry/tree states to shutdown, replacement, disable, and removal', () => {
    expect(classifyDisposal(undefined)).toBe('unknown')
    expect(classifyDisposal(loaderEntry({ registered: true, rootUid: null }))).toBe('shutdown')
    expect(classifyDisposal(loaderEntry({ registered: true }))).toBe('replacement')
    expect(classifyDisposal(loaderEntry({ registered: true, disabled: true }))).toBe('row-disabled')
    expect(
      classifyDisposal(loaderEntry({ registered: true, disabled: false, getterDisabled: true })),
    ).toBe('row-disabled')
    expect(classifyDisposal(loaderEntry({ registered: false }))).toBe('bundle-removed')
  })

  it('exports the package identity and waits for Schedule and Session creation', () => {
    expect(name).toBe('@dsh-studio/plugin-weekly-git-cleanup')
    expect(inject).toEqual(['schedule', 'sessionController'])
  })
})

describe('lifecycle teardown primitives', () => {
  it('pauses an active task on row disable and keeps its binding for resume', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = bindingFilePath(join(root, 'state'), 'scope')
    await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    schedule.deliverFirst('task-1')
    const session = schedule.tasks[0]?.target?.sessionId
    await teardown({ kind: 'row-disabled', schedule, bindingFile: file })
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(schedule.edits.at(-1)).toMatchObject({
      id: 'task-1',
      action: 'update',
      patch: { active: false },
    })
    expect(readBinding(file)).toMatchObject({ taskId: 'task-1', state: 'paused-by-plugin' })
    expect(schedule.tasks[0]?.target?.sessionId).toBe(session)
  })

  it('leaves an independently owner-paused task paused and unmarked', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = bindingFilePath(join(root, 'state'), 'scope')
    await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    schedule.tasks[0] = { ...schedule.tasks[0]!, status: 'paused' }
    const editsBefore = schedule.edits.length
    await teardown({ kind: 'row-disabled', schedule, bindingFile: file })
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(readBinding(file)?.state).toBe('bound')
  })

  it('deletes the task and binding on bundle removal, including after a failed first attempt', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = bindingFilePath(join(root, 'state'), 'scope')
    await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    schedule.failEdits = 1
    await teardown({ kind: 'bundle-removed', schedule, bindingFile: file })
    expect(schedule.tasks).toHaveLength(1)
    expect(readBinding(file)?.state).toBe('deleting')

    await teardown({ kind: 'bundle-removed', schedule, bindingFile: file })
    expect(schedule.tasks).toHaveLength(0)
    expect(readBinding(file)).toBeUndefined()
    expect(schedule.edits.some((edit) => edit.action === 'delete')).toBe(true)
  })

  it('clears an absent binding on bundle removal without touching Schedule', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = bindingFilePath(join(root, 'state'), 'scope')
    writeBinding(file, {
      version: 1,
      taskId: 'gone',
      templateVersion: 1,
      lastAppliedPrompt: prompt,
      state: 'absent',
    })
    await teardown({ kind: 'bundle-removed', schedule, bindingFile: file })
    expect(readBinding(file)).toBeUndefined()
    expect(schedule.edits).toHaveLength(0)
  })
})

describe('weekly-git-cleanup apply lifecycle', () => {
  it('creates one task on enable, pauses on live row disable, and resumes the same task and Session on re-enable', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const config = { workspaceRegistryFile: join(root, 'workspace.json') }
    const first = fakeContext(schedule, loaderEntry({ registered: true }), join(root, 'profile'))
    apply(first.ctx as never, config)
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    schedule.deliverFirst('task-1')
    const sessionId = schedule.tasks[0]?.target?.sessionId

    await first.dispose()
    expect(schedule.tasks[0]?.status).toBe('active')
    expect(schedule.edits).toHaveLength(0)

    const disabled = fakeContext(
      schedule,
      loaderEntry({ registered: true, disabled: true }),
      join(root, 'profile'),
    )
    // The running instance is the one entering disposal while its row is disabled.
    apply(disabled.ctx as never, config)
    await flush()
    await disabled.dispose()
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(rowDisabled(root))?.state).toBe('paused-by-plugin')

    const enabled = fakeContext(schedule, loaderEntry({ registered: true }), join(root, 'profile'))
    apply(enabled.ctx as never, config)
    await flush()
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]).toMatchObject({ id: 'task-1', status: 'active' })
    expect(schedule.tasks[0]?.target?.sessionId).toBe(sessionId)
    expect(readBinding(rowDisabled(root))?.state).toBe('bound')
    for (const edit of schedule.edits) {
      if (edit.action === 'update') expect(edit.patch).not.toHaveProperty('target')
    }
    await enabled.dispose()
  })

  it('deletes the task when its bundle entry is removed while the tree stays active', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const config = { workspaceRegistryFile: join(root, 'workspace.json') }
    const removed = fakeContext(schedule, loaderEntry({ registered: false }), join(root, 'profile'))
    apply(removed.ctx as never, config)
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    const oldId = schedule.tasks[0]!.id
    const oldSession = schedule.tasks[0]?.target?.sessionId
    await removed.dispose()
    expect(schedule.tasks).toHaveLength(0)
    expect(readBinding(rowDisabled(root))).toBeUndefined()

    const reenabled = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
    )
    apply(reenabled.ctx as never, config)
    await flush()
    expect(schedule.creates).toHaveLength(2)
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.id).not.toBe(oldId)
    expect(schedule.tasks[0]?.target?.sessionId).not.toBe(oldSession)
    await reenabled.dispose()
  })

  it('leaves the task active on Host shutdown and HMR replacement', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const config = { workspaceRegistryFile: join(root, 'workspace.json') }
    const shutdown = fakeContext(
      schedule,
      loaderEntry({ registered: true, rootUid: null }),
      join(root, 'profile'),
    )
    apply(shutdown.ctx as never, config)
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    await shutdown.dispose()
    expect(schedule.tasks[0]?.status).toBe('active')
    expect(schedule.edits).toHaveLength(0)
    expect(readBinding(rowDisabled(root))?.state).toBe('bound')

    const replacement = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
    )
    apply(replacement.ctx as never, config)
    await flush()
    await replacement.dispose()
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.status).toBe('active')
    expect(schedule.edits).toHaveLength(0)
    expect(schedule.creates).toHaveLength(1)
  })

  it('retries a failed removal delete on the next activation and creates a fresh task', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const config = { workspaceRegistryFile: join(root, 'workspace.json') }
    const removed = fakeContext(schedule, loaderEntry({ registered: false }), join(root, 'profile'))
    apply(removed.ctx as never, config)
    await flush()
    schedule.deliverFirst('task-1')
    const oldId = schedule.tasks[0]!.id
    schedule.failEdits = 1
    await removed.dispose()
    expect(schedule.tasks.map((task) => task.id)).toEqual([oldId])
    expect(readBinding(rowDisabled(root))?.state).toBe('deleting')

    const fresh = fakeContext(schedule, loaderEntry({ registered: true }), join(root, 'profile'))
    apply(fresh.ctx as never, config)
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.id).not.toBe(oldId)
    expect(schedule.creates).toHaveLength(2)
    expect(readBinding(rowDisabled(root))?.state).toBe('bound')
    await fresh.dispose()
  })

  it('does nothing when the Schedule service is unavailable', () => {
    const root = isolatedRoot()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const context = fakeContext(undefined, loaderEntry({ registered: true }), join(root, 'profile'))
    expect(() => apply(context.ctx as never, {})).not.toThrow()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('schedule service is unavailable'))
  })

  it('does not resume an owner-paused task when the plugin row is re-enabled', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = bindingFilePath(join(root, 'state'), 'scope')
    const configured = options(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    await schedule.edit({
      id: 'task-1',
      action: 'update',
      patch: { active: false },
      expectedUpdatedAt: schedule.tasks[0]?.updatedAt ?? null,
    })
    await teardown({ kind: 'row-disabled', schedule, bindingFile: file })
    expect(readBinding(file)?.state).toBe('bound')
    const editsBefore = schedule.edits.length
    await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(schedule.tasks[0]?.status).toBe('paused')
  })

  it('does not resume when the owner already resumed the task while the row was disabled', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = bindingFilePath(join(root, 'state'), 'scope')
    const configured = options(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    await teardown({ kind: 'row-disabled', schedule, bindingFile: file })
    schedule.tasks[0] = { ...schedule.tasks[0]!, status: 'active' }
    const editsBefore = schedule.edits.length
    const result = await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    expect(result.actions).toEqual([])
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(readBinding(file)?.state).toBe('bound')
  })
})
