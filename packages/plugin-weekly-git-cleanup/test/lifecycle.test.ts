import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../lib/config.js'
import { apply, inject, name } from '../lib/index.js'
import { TASK_MARKER } from '../lib/prompt.js'
import {
  beginRemoval,
  classifyDisposal,
  flushPendingRemovals,
  type LoaderEntryLike,
  reconcile,
  teardown,
} from '../lib/schedule.js'
import {
  bindingFilePath,
  readBinding,
  scopeIdFor,
  withScopeLock,
  writeBinding,
} from '../lib/state.js'
import { FakeSchedule } from './fake-schedule.js'

const prompt = `${TASK_MARKER}\n\nPrompt.`
const stateRoots: string[] = []
const savedEnv: Record<string, string | undefined> = {
  DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT: process.env.DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT,
  DSH_SETUP_WEEKLY_GIT_CLEANUP_REMOVAL_GRACE_MS:
    process.env.DSH_SETUP_WEEKLY_GIT_CLEANUP_REMOVAL_GRACE_MS,
}

afterEach(async () => {
  await flushPendingRemovals()
  vi.restoreAllMocks()
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const root of stateRoots) rmSync(root, { recursive: true, force: true })
  stateRoots.length = 0
})

function isolatedRoot(graceMs = 25): string {
  const root = mkdtempSync(join(tmpdir(), 'weekly-git-cleanup-lifecycle-'))
  stateRoots.push(root)
  process.env.DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT = join(root, 'state')
  process.env.DSH_SETUP_WEEKLY_GIT_CLEANUP_REMOVAL_GRACE_MS = String(graceMs)
  return root
}

function options(root: string) {
  return resolveConfig({ workspaceRegistryFile: join(root, 'workspace.json') }, {}, root)
}

function stateFile(root: string, name = 'scope'): string {
  return bindingFilePath(join(root, 'state'), name)
}

function profileBindingFile(root: string): string {
  return bindingFilePath(join(root, 'state'), scopeIdFor({ profileDir: join(root, 'profile') }))
}

type EntryState = {
  readonly registered: boolean
  readonly disabled?: boolean
  readonly rootUid?: number | null
  readonly getterDisabled?: boolean
}

type MutableEntry = LoaderEntryLike & {
  options: { id: string; disabled: boolean }
  parent: {
    tree: {
      store: Record<string, unknown>
      ctx: { fiber: { uid: number | null } }
    }
  }
}

function loaderEntry(state: EntryState): MutableEntry {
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
  return entry as unknown as MutableEntry
}

type Listener = (...args: unknown[]) => void

class FakeRoot {
  readonly listeners = new Map<string, Set<Listener>>()
  readonly effects: Array<() => unknown> = []

  on(event: string, listener: Listener): () => boolean {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(event, set)
    return () => set.delete(listener)
  }

  effect(execute: () => (() => unknown) | void): () => void {
    const disposer = execute()
    if (typeof disposer === 'function') this.effects.push(disposer)
    return () => undefined
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  async dispose(): Promise<void> {
    for (const disposer of this.effects.splice(0).reverse()) await disposer()
  }
}

function fakeContext(
  schedule: FakeSchedule | undefined,
  entry: LoaderEntryLike,
  dir: string,
  root: FakeRoot = new FakeRoot(),
  loaderEntries?: MutableEntry[],
) {
  let disposer: (() => Promise<void> | void) | undefined
  const listeners = new Map<string, Set<() => void>>()
  const symbolRoot = Symbol.for('cordis.root')
  const ctx = {
    [symbolRoot]: root,
    get(service: string): unknown {
      if (service === 'schedule') return schedule
      if (service === 'profileContext') return { dir }
      if (service === 'loader') {
        return loaderEntries === undefined ? undefined : { entries: () => loaderEntries }
      }
      return undefined
    },
    fiber: { entry },
    on(event: string, listener: () => void): () => void {
      const set = listeners.get(event) ?? new Set<() => void>()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    },
    effect(callback: () => (() => Promise<void> | void) | void): () => void {
      disposer = callback() ?? undefined
      return () => {
        void disposer?.()
      }
    },
  }
  return {
    ctx,
    root,
    emit(event: string): void {
      for (const listener of listeners.get(event) ?? []) listener()
    },
    async dispose(): Promise<void> {
      await disposer?.()
    },
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function waitFor(condition: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition was not reached in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function emitRemoval(root: FakeRoot, entry: MutableEntry): void {
  delete entry.parent.tree.store[entry.options.id]
  root.emit('loader/partial-dispose', entry, entry.options, false)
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
    const file = stateFile(root)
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
    expect(readBinding(file)).toMatchObject({
      taskId: 'task-1',
      state: 'paused-by-plugin',
      promptOwned: true,
    })
    expect(schedule.tasks[0]?.target?.sessionId).toBe(session)
  })

  it('leaves an independently owner-paused task paused and unmarked', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    schedule.tasks[0] = { ...schedule.tasks[0]!, status: 'paused' }
    const editsBefore = schedule.edits.length
    await teardown({ kind: 'row-disabled', schedule, bindingFile: file })
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(readBinding(file)?.state).toBe('bound')
  })

  it('pauses immediately on bundle removal and deletes the task and binding after the grace window', async () => {
    const root = isolatedRoot(20)
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    schedule.deliverFirst('task-1')
    await teardown({ kind: 'bundle-removed', schedule, bindingFile: file })
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(file)).toMatchObject({
      taskId: 'task-1',
      state: 'removing',
      removalPaused: true,
    })
    await waitFor(() => schedule.tasks.length === 0 && readBinding(file) === undefined)
    expect(schedule.edits.some((edit) => edit.action === 'delete')).toBe(true)
  })

  it('reattaches before the grace window and preserves task, Session, and delivery history on update', async () => {
    const root = isolatedRoot(120)
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    const configured = options(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    schedule.deliverFirst('task-1')
    const before = { ...schedule.tasks[0]! }
    await beginRemoval({ schedule, bindingFile: file, log: () => undefined })
    expect(schedule.tasks[0]?.status).toBe('paused')
    const reattached = await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    expect(reattached.actions).toContain('reattached')
    expect(reattached.actions).toContain('resumed')
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.tasks[0]).toMatchObject({ id: 'task-1', status: 'active' })
    expect(schedule.tasks[0]?.target).toEqual(before.target)
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.id).toBe('task-1')
    expect(readBinding(file)?.state).toBe('bound')
    for (const edit of schedule.edits) {
      if (edit.action === 'update') expect(edit.patch).not.toHaveProperty('target')
    }
  })

  it('does not resume an owner-paused task that is reattached during removal', async () => {
    const root = isolatedRoot(120)
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    const configured = options(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    await schedule.edit({
      id: 'task-1',
      action: 'update',
      patch: { active: false },
      expectedUpdatedAt: schedule.tasks[0]?.updatedAt ?? null,
    })
    await beginRemoval({ schedule, bindingFile: file, log: () => undefined })
    const reattached = await reconcile({ schedule, bindingFile: file, prompt, options: configured })
    expect(reattached.actions).toContain('reattached')
    expect(schedule.tasks[0]?.status).toBe('paused')
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.status).toBe('paused')
  })

  it('flushes a pending removal on demand and retries a failed delete on the next activation', async () => {
    const root = isolatedRoot(100000)
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    schedule.deliverFirst('task-1')
    const oldSession = schedule.tasks[0]?.target?.sessionId
    await beginRemoval({ schedule, bindingFile: file, log: () => undefined })
    schedule.failEdits = 1
    await flushPendingRemovals()
    expect(schedule.tasks).toHaveLength(1)
    expect(readBinding(file)?.state).toBe('deleting')
    const fresh = await reconcile({ schedule, bindingFile: file, prompt, options: options(root) })
    expect(fresh.actions).toEqual(['deleted-stale', 'created'])
    expect(schedule.tasks[0]?.id).not.toBe('task-1')
    expect(schedule.tasks[0]?.target?.sessionId).not.toBe(oldSession)
    expect(readBinding(file)?.state).toBe('bound')
  })

  it('clears an absent binding on removal without touching Schedule', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    writeBinding(file, {
      version: 1,
      taskId: 'gone',
      templateVersion: 1,
      lastAppliedPrompt: prompt,
      promptOwned: true,
      state: 'absent',
    })
    await beginRemoval({ schedule, bindingFile: file, log: () => undefined })
    expect(readBinding(file)).toBeUndefined()
    expect(schedule.edits).toHaveLength(0)
  })

  it('serializes teardown against an in-flight reconciliation', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = stateFile(root)
    const order: string[] = []
    let release!: () => void
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = withScopeLock(file, async () => {
      order.push('first-start')
      await released
      order.push('first-end')
    })
    const second = withScopeLock(file, async () => {
      order.push('second')
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(order).toEqual(['first-start'])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first-start', 'first-end', 'second'])
    expect(schedule.tasks).toHaveLength(0)
  })
})

describe('weekly-git-cleanup apply lifecycle', () => {
  const configFor = (root: string) => ({ workspaceRegistryFile: join(root, 'workspace.json') })

  it('pauses on live row disable and resumes the same task and Session on re-enable', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const rootHub = new FakeRoot()
    const entry = loaderEntry({ registered: true })
    const first = fakeContext(schedule, entry, join(root, 'profile'), rootHub)
    apply(first.ctx as never, configFor(root))
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    schedule.deliverFirst('task-1')
    const sessionId = schedule.tasks[0]?.target?.sessionId

    await first.dispose()
    expect(schedule.tasks[0]?.status).toBe('active')
    entry.options.disabled = true
    await first.dispose()
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(profileBindingFile(root))?.state).toBe('paused-by-plugin')

    const enabled = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
      rootHub,
    )
    apply(enabled.ctx as never, configFor(root))
    await flush()
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]).toMatchObject({ id: 'task-1', status: 'active' })
    expect(schedule.tasks[0]?.target?.sessionId).toBe(sessionId)
    expect(readBinding(profileBindingFile(root))?.state).toBe('bound')
    for (const edit of schedule.edits) {
      if (edit.action === 'update') expect(edit.patch).not.toHaveProperty('target')
    }
    await enabled.dispose()
  })

  it('deletes the task after a row disable followed by bundle removal, with no running plugin fiber', async () => {
    const root = isolatedRoot(20)
    const schedule = new FakeSchedule()
    const rootHub = new FakeRoot()
    const entry = loaderEntry({ registered: true })
    const active = fakeContext(schedule, entry, join(root, 'profile'), rootHub)
    apply(active.ctx as never, configFor(root))
    await flush()
    schedule.deliverFirst('task-1')

    entry.options.disabled = true
    await active.dispose()
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(profileBindingFile(root))?.state).toBe('paused-by-plugin')

    // EntryGroup.remove removes the already-disabled entry and emits partial-dispose.
    emitRemoval(rootHub, entry)
    await flush()
    expect(readBinding(profileBindingFile(root))?.state).toBe('removing')
    await waitFor(
      () => schedule.tasks.length === 0 && readBinding(profileBindingFile(root)) === undefined,
    )

    const reinstalled = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
      rootHub,
    )
    apply(reinstalled.ctx as never, configFor(root))
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.creates).toHaveLength(2)
    expect(schedule.tasks[0]?.id).not.toBe('task-1')
    await reinstalled.dispose()
  })

  it('reattaches a Plugin Manager update (remove then install) to the same task and Session', async () => {
    const root = isolatedRoot(100)
    const schedule = new FakeSchedule()
    const rootHub = new FakeRoot()
    const oldEntry = loaderEntry({ registered: true })
    const oldPlugin = fakeContext(schedule, oldEntry, join(root, 'profile'), rootHub)
    apply(oldPlugin.ctx as never, configFor(root))
    await flush()
    schedule.deliverFirst('task-1')
    const sessionId = schedule.tasks[0]?.target?.sessionId

    oldEntry.options.disabled = true
    const oldDispose = oldPlugin.dispose()
    emitRemoval(rootHub, oldEntry)
    await oldDispose
    await flush()
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(profileBindingFile(root))).toMatchObject({
      taskId: 'task-1',
      state: 'removing',
      removalPaused: true,
    })

    const newPlugin = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
      rootHub,
    )
    apply(newPlugin.ctx as never, configFor(root))
    await flush()
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]).toMatchObject({ id: 'task-1', status: 'active' })
    expect(schedule.tasks[0]?.target?.sessionId).toBe(sessionId)
    expect(readBinding(profileBindingFile(root))?.state).toBe('bound')
    await new Promise((resolve) => setTimeout(resolve, 160))
    expect(schedule.tasks[0]?.id).toBe('task-1')
    expect(schedule.tasks[0]?.status).toBe('active')
    await newPlugin.dispose()
  })

  it('deletes a truly removed bundle after the grace window and creates fresh on reinstall', async () => {
    const root = isolatedRoot(20)
    const schedule = new FakeSchedule()
    const rootHub = new FakeRoot()
    const removedEntry = loaderEntry({ registered: true })
    const removed = fakeContext(schedule, removedEntry, join(root, 'profile'), rootHub)
    apply(removed.ctx as never, configFor(root))
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    const oldId = schedule.tasks[0]!.id
    const oldSession = schedule.tasks[0]?.target?.sessionId
    removedEntry.options.disabled = true
    const disposing = removed.dispose()
    emitRemoval(rootHub, removedEntry)
    await disposing
    await waitFor(
      () => schedule.tasks.length === 0 && readBinding(profileBindingFile(root)) === undefined,
    )

    const reenabled = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
      rootHub,
    )
    apply(reenabled.ctx as never, configFor(root))
    await flush()
    expect(schedule.creates).toHaveLength(2)
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.id).not.toBe(oldId)
    expect(schedule.tasks[0]?.target?.sessionId).not.toBe(oldSession)
    await reenabled.dispose()
  })

  it('keeps lifecycle observation after a Host restart with the worker row disabled, then deletes on live removal', async () => {
    const root = isolatedRoot(25)
    const schedule = new FakeSchedule()
    const profile = join(root, 'profile')
    const firstRoot = new FakeRoot()
    const firstDir = join(root, 'first-host')
    const firstEntry = loaderEntry({ registered: true })
    const firstLoader = [firstEntry]
    const first = fakeContext(schedule, firstEntry, profile, firstRoot, firstLoader)
    apply(first.ctx as never, { workspaceRegistryFile: join(firstDir, 'workspace.json') })
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    firstEntry.options.disabled = true
    await first.dispose()
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(profileBindingFile(root))?.state).toBe('paused-by-plugin')
    await firstRoot.dispose()

    // New Host process: only the always-active companion row is applied.
    const restartedRoot = new FakeRoot()
    const workerEntry = loaderEntry({ registered: true, disabled: true })
    const restartedLoader = [workerEntry]
    const lifecycleEntry = loaderEntry({ registered: true })
    lifecycleEntry.options.id = 'dsh-studio-weekly-git-cleanup-lifecycle'
    const lifecycle = fakeContext(schedule, lifecycleEntry, profile, restartedRoot, restartedLoader)
    apply(lifecycle.ctx as never, [])
    await flush()
    expect(schedule.tasks[0]?.status).toBe('paused')

    emitRemoval(restartedRoot, workerEntry)
    restartedLoader.splice(restartedLoader.indexOf(workerEntry), 1)
    await flush()
    expect(readBinding(profileBindingFile(root))?.state).toBe('removing')
    await waitFor(
      () => schedule.tasks.length === 0 && readBinding(profileBindingFile(root)) === undefined,
    )
    await lifecycle.dispose()
    await restartedRoot.dispose()
  })

  it('preserves the paused task when a Plugin Manager update installs a disabled replacement inside grace', async () => {
    const root = isolatedRoot(120)
    const schedule = new FakeSchedule()
    const profile = join(root, 'profile')
    const rootHub = new FakeRoot()
    const oldEntry = loaderEntry({ registered: true })
    const loaderEntries = [oldEntry]
    const active = fakeContext(schedule, oldEntry, profile, rootHub, loaderEntries)
    apply(active.ctx as never, { workspaceRegistryFile: join(root, 'workspace.json') })
    await flush()
    schedule.deliverFirst('task-1')
    const sessionId = schedule.tasks[0]?.target?.sessionId

    oldEntry.options.disabled = true
    await active.dispose()
    expect(schedule.tasks[0]?.status).toBe('paused')

    emitRemoval(rootHub, oldEntry)
    loaderEntries.splice(loaderEntries.indexOf(oldEntry), 1)
    await flush()
    expect(readBinding(profileBindingFile(root))?.state).toBe('removing')

    // The update installs a replacement row, but the row stays disabled.
    const replacement = loaderEntry({ registered: true, disabled: true })
    loaderEntries.push(replacement)
    rootHub.emit('loader/config-update')
    await waitFor(() => readBinding(profileBindingFile(root))?.state === 'paused-by-plugin')
    expect(schedule.tasks[0]).toMatchObject({ id: 'task-1', status: 'paused' })
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(readBinding(profileBindingFile(root))?.state).toBe('paused-by-plugin')

    // Later enabling the replacement resumes that same task and Session.
    replacement.options.disabled = false
    const enabled = fakeContext(schedule, replacement, profile, rootHub, loaderEntries)
    apply(enabled.ctx as never, { workspaceRegistryFile: join(root, 'workspace.json') })
    await flush()
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]).toMatchObject({ id: 'task-1', status: 'active' })
    expect(schedule.tasks[0]?.target?.sessionId).toBe(sessionId)
    expect(readBinding(profileBindingFile(root))?.state).toBe('bound')
    await enabled.dispose()
    await rootHub.dispose()
  })

  it('leaves the task active on Host shutdown and HMR replacement', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const rootHub = new FakeRoot()
    const shutdown = fakeContext(
      schedule,
      loaderEntry({ registered: true, rootUid: null }),
      join(root, 'profile'),
      rootHub,
    )
    apply(shutdown.ctx as never, configFor(root))
    await flush()
    expect(schedule.tasks).toHaveLength(1)
    await shutdown.dispose()
    expect(schedule.tasks[0]?.status).toBe('active')
    expect(schedule.edits).toHaveLength(0)
    expect(readBinding(profileBindingFile(root))?.state).toBe('bound')

    const replacement = fakeContext(
      schedule,
      loaderEntry({ registered: true }),
      join(root, 'profile'),
      rootHub,
    )
    apply(replacement.ctx as never, configFor(root))
    await flush()
    await replacement.dispose()
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.status).toBe('active')
    expect(schedule.edits).toHaveLength(0)
    expect(schedule.creates).toHaveLength(1)
    await rootHub.dispose()
  })

  it('flushes a pending removal when the root Host shuts down', async () => {
    const root = isolatedRoot(100000)
    const schedule = new FakeSchedule()
    const rootHub = new FakeRoot()
    const entry = loaderEntry({ registered: true })
    const plugin = fakeContext(schedule, entry, join(root, 'profile'), rootHub)
    apply(plugin.ctx as never, configFor(root))
    await flush()
    entry.options.disabled = true
    const disposing = plugin.dispose()
    emitRemoval(rootHub, entry)
    await disposing
    expect(readBinding(profileBindingFile(root))?.state).toBe('removing')
    await rootHub.dispose()
    expect(schedule.tasks).toHaveLength(0)
    expect(readBinding(profileBindingFile(root))).toBeUndefined()
  })

  it('does nothing when the Schedule service is unavailable', () => {
    const root = isolatedRoot()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const context = fakeContext(undefined, loaderEntry({ registered: true }), join(root, 'profile'))
    expect(() => apply(context.ctx as never, {})).not.toThrow()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('schedule service is unavailable'))
  })

  it('updates the owned task prompt when the force-worktree setting changes live', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const entry = loaderEntry({ registered: true })
    const plugin = fakeContext(schedule, entry, join(root, 'profile'))
    let days = 28
    apply(
      plugin.ctx as never,
      {
        workspaceRegistryFile: join(root, 'workspace.json'),
        forceWorktreeDays: { get: () => days },
      } as never,
    )
    await waitFor(() => schedule.tasks.length === 1)
    const taskId = schedule.tasks[0]?.id
    expect(schedule.tasks[0]?.prompt).toContain('не менее 28 дней для worktree')
    days = 45
    plugin.emit('loader/volatile-update')
    await waitFor(
      () => schedule.tasks[0]?.prompt.includes('не менее 45 дней для worktree') === true,
    )
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.id).toBe(taskId)
    expect(readBinding(profileBindingFile(root))?.templateVersion).toBe(4)
  })

  it('does not resume an owner-paused task when the plugin row is re-enabled', async () => {
    const root = isolatedRoot()
    const schedule = new FakeSchedule()
    const file = stateFile(root)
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
    const file = stateFile(root)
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
