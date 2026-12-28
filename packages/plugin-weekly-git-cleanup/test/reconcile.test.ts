import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveConfig } from '../lib/config.js'
import { TASK_MARKER } from '../lib/prompt.js'
import { createRequest, isOwnedTask, reconcile, TASK_TITLE } from '../lib/schedule.js'
import {
  type Binding,
  bindingFilePath,
  clearBinding,
  defaultStateRoot,
  readBinding,
  scopeIdFor,
  writeBinding,
} from '../lib/state.js'
import { FakeSchedule } from './fake-schedule.js'

const root = mkdtempSync(join(tmpdir(), 'weekly-git-cleanup-reconcile-'))
const bindings = new Set<string>()

afterEach(() => {
  for (const file of bindings) clearBinding(file)
  bindings.clear()
})

function bindingFile(name: string): string {
  const file = join(root, `${name}.json`)
  bindings.add(file)
  return file
}

function options() {
  return resolveConfig(
    {
      weekday: 3,
      time: '05:30',
      timeZone: 'UTC',
      cwd: join(root, 'work', 'demo'),
      agentPreset: 'standard',
      workspaceRegistryFile: join(root, 'workspace.json'),
    },
    {},
    root,
  )
}

function prompt(version = 'v1'): string {
  return `${TASK_MARKER}\n\nPrompt ${version}.`
}

function binding(taskId: string, overrides: Partial<Binding> = {}): Binding {
  return {
    version: 1,
    taskId,
    templateVersion: 1,
    lastAppliedPrompt: prompt(),
    promptOwned: true,
    state: 'bound',
    ...overrides,
  }
}

describe('weekly-git-cleanup reconciliation', () => {
  it('creates exactly one weekly new_once task with the configured values', async () => {
    const schedule = new FakeSchedule()
    const file = bindingFile('create')
    const configured = options()
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt(),
      options: configured,
    })
    expect(result.actions).toEqual(['created'])
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.creates[0]).toEqual({
      title: TASK_TITLE,
      prompt: prompt(),
      timing: {
        kind: 'weekly',
        weekly: { weekdays: [3], time: '05:30:00', time_zone: 'UTC' },
      },
      target: {
        kind: 'new_once',
        create: { cwd: join(root, 'work', 'demo'), agentPreset: 'standard' },
      },
    })
    expect(result.taskId).toBe('task-1')
    expect(schedule.timingByTask.get('task-1')).toEqual({
      kind: 'weekly',
      weekly: { weekdays: [3], time: '05:30:00', time_zone: 'UTC' },
    })
    expect(readBinding(file)).toEqual({
      version: 1,
      taskId: 'task-1',
      templateVersion: 3,
      lastAppliedPrompt: prompt(),
      promptOwned: true,
      state: 'bound',
    })

    const again = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt(),
      options: configured,
    })
    expect(again.actions).toEqual([])
    expect(schedule.creates).toHaveLength(1)
  })

  it('omits create values when cwd and preset are not configured', () => {
    const configured = resolveConfig({ workspaceRegistryFile: join(root, 'w.json') }, {}, root)
    const request = createRequest(configured, prompt())
    expect(request.target).toEqual({ kind: 'new_once' })
    expect(request.timing.weekly).toEqual({
      weekdays: [1],
      time: '04:00:00',
      time_zone: 'Europe/Moscow',
    })
  })

  it('considers a created task prompt-owned even when Schedule trims surrounding whitespace', async () => {
    const schedule = new FakeSchedule()
    const file = bindingFile('trimmed-create')
    const rawPrompt = `${prompt('v1')}\n\n`
    await reconcile({ schedule, bindingFile: file, prompt: rawPrompt, options: options() })
    expect(schedule.tasks[0]?.prompt).toBe(prompt('v1'))
    expect(readBinding(file)).toMatchObject({
      lastAppliedPrompt: prompt('v1'),
      promptOwned: true,
    })
    const upgraded = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('v2'),
      options: options(),
    })
    expect(upgraded.actions).toEqual(['prompt-updated'])
    expect(schedule.tasks[0]?.prompt).toBe(prompt('v2'))
  })

  it('adopts one marked task without creating it or claiming ownership of its custom prompt', async () => {
    const schedule = new FakeSchedule()
    const existing = await schedule.create(createRequest(options(), prompt('adopted')))
    await schedule.edit({
      id: existing.id,
      action: 'update',
      patch: { active: false },
      expectedUpdatedAt: existing.updatedAt ?? null,
    })
    const editsBefore = schedule.edits.length
    const file = bindingFile('adopt')
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('new-template'),
      options: options(),
    })
    expect(result.actions).toEqual(['adopted'])
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(readBinding(file)).toMatchObject({
      taskId: existing.id,
      lastAppliedPrompt: prompt('adopted'),
      promptOwned: false,
      state: 'bound',
    })

    const next = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('new-template'),
      options: options(),
    })
    expect(next.actions).toEqual([])
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(schedule.tasks[0]?.prompt).toBe(prompt('adopted'))
    expect(schedule.creates).toHaveLength(1)
  })

  it('reports duplicate marked tasks and changes nothing', async () => {
    const schedule = new FakeSchedule()
    await schedule.create(createRequest(options(), prompt('one')))
    await schedule.create(createRequest(options(), prompt('two')))
    const file = bindingFile('duplicate')
    const logs: string[] = []
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('new'),
      options: options(),
      log: (message) => logs.push(message),
    })
    expect(result.actions).toEqual(['conflict'])
    expect(readBinding(file)).toBeUndefined()
    expect(schedule.tasks).toHaveLength(2)
    expect(schedule.edits).toHaveLength(0)
    expect(logs[0]).toContain('found 2 marked tasks')
  })

  it('serializes concurrent reconciliations for one binding scope', async () => {
    const schedule = new FakeSchedule()
    const file = bindingFile('concurrent')
    const input = { schedule, bindingFile: file, prompt: prompt(), options: options() }
    const [first, second] = await Promise.all([reconcile(input), reconcile(input)])
    expect(schedule.creates).toHaveLength(1)
    expect(schedule.tasks).toHaveLength(1)
    const actions = [...first.actions, ...second.actions]
    expect(actions).toContain('created')
    expect(actions.filter((action) => action === 'created')).toHaveLength(1)
    expect(readBinding(file)?.taskId).toBe(schedule.tasks[0]?.id)
  })

  it('marks a missing bound task absent and never recreates it', async () => {
    const schedule = new FakeSchedule()
    const file = bindingFile('missing')
    writeBinding(file, binding('task-gone'))
    const first = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt(),
      options: options(),
    })
    expect(first.actions).toEqual(['absent'])
    expect(readBinding(file)?.state).toBe('absent')
    expect(schedule.creates).toHaveLength(0)

    const second = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('v2'),
      options: options(),
    })
    expect(second.actions).toEqual(['absent'])
    expect(schedule.creates).toHaveLength(0)
  })

  it('leaves an owner-edited prompt alone', async () => {
    const schedule = new FakeSchedule()
    const created = await schedule.create(createRequest(options(), prompt('plugin-v1')))
    await schedule.edit({
      id: created.id,
      action: 'update',
      patch: { prompt: 'owner custom prompt' },
      expectedUpdatedAt: created.updatedAt ?? null,
    })
    const editsBefore = schedule.edits.length
    const file = bindingFile('owner-edit')
    writeBinding(file, binding(created.id, { lastAppliedPrompt: prompt('plugin-v1') }))
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('plugin-v2'),
      options: options(),
    })
    expect(result.actions).toContain('owner-edited')
    expect(schedule.edits).toHaveLength(editsBefore)
    expect(schedule.tasks[0]?.prompt).toBe('owner custom prompt')
    expect(readBinding(file)?.lastAppliedPrompt).toBe(prompt('plugin-v1'))
  })

  it('updates only the unchanged plugin-owned prompt and preserves the reused Session', async () => {
    const schedule = new FakeSchedule()
    const created = await schedule.create(createRequest(options(), prompt('plugin-v1')))
    schedule.deliverFirst(created.id)
    const before = { ...schedule.tasks[0]! }
    const file = bindingFile('upgrade')
    writeBinding(file, binding(created.id, { lastAppliedPrompt: prompt('plugin-v1') }))
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('plugin-v2'),
      options: options(),
    })
    expect(result.actions).toEqual(['prompt-updated'])
    expect(schedule.edits).toHaveLength(1)
    expect(schedule.edits[0]).toEqual({
      id: created.id,
      action: 'update',
      patch: { prompt: prompt('plugin-v2') },
      expectedUpdatedAt: before.updatedAt,
    })
    expect(schedule.edits[0]).not.toHaveProperty('patch.target')
    expect(schedule.tasks[0]?.target).toEqual(before.target)
    expect(schedule.tasks[0]?.title).toBe(before.title)
    expect(schedule.tasks[0]?.status).toBe('active')
    expect(readBinding(file)).toMatchObject({
      taskId: created.id,
      templateVersion: 3,
      lastAppliedPrompt: prompt('plugin-v2'),
      state: 'bound',
    })
  })

  it('retries a prompt update after a compare-and-swap conflict against a fresh read', async () => {
    const schedule = new FakeSchedule()
    const created = await schedule.create(createRequest(options(), prompt('plugin-v1')))
    const file = bindingFile('cas-conflict')
    writeBinding(file, binding(created.id, { lastAppliedPrompt: prompt('plugin-v1') }))
    schedule.conflictEdits = 1
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('plugin-v2'),
      options: options(),
    })
    expect(result.actions).toEqual(['prompt-updated'])
    expect(schedule.edits).toHaveLength(2)
    expect(schedule.tasks[0]?.prompt).toBe(prompt('plugin-v2'))
    expect(readBinding(file)?.lastAppliedPrompt).toBe(prompt('plugin-v2'))
  })

  it('respects an independent owner pause during a template upgrade', async () => {
    const schedule = new FakeSchedule()
    const created = await schedule.create(createRequest(options(), prompt('plugin-v1')))
    await schedule.edit({
      id: created.id,
      action: 'update',
      patch: { active: false },
      expectedUpdatedAt: created.updatedAt ?? null,
    })
    const file = bindingFile('owner-pause')
    writeBinding(file, binding(created.id, { lastAppliedPrompt: prompt('plugin-v1') }))
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('plugin-v2'),
      options: options(),
    })
    expect(result.actions).toEqual(['prompt-updated'])
    expect(schedule.tasks[0]?.status).toBe('paused')
    expect(schedule.edits.at(-1)).not.toHaveProperty('patch.active')
    expect(readBinding(file)?.state).toBe('bound')
  })

  it('does not reactivate an ended task while upgrading its prompt', async () => {
    const schedule = new FakeSchedule()
    const created = await schedule.create(createRequest(options(), prompt('plugin-v1')))
    schedule.tasks[0] = { ...created, status: 'ended' }
    const file = bindingFile('ended')
    writeBinding(file, binding(created.id, { lastAppliedPrompt: prompt('plugin-v1') }))
    const result = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('plugin-v2'),
      options: options(),
    })
    expect(result.actions).toEqual([])
    expect(schedule.edits).toHaveLength(0)
    expect(schedule.tasks[0]?.status).toBe('ended')
  })

  it('retries a pending deletion and creates fresh only after deletion succeeds', async () => {
    const schedule = new FakeSchedule()
    const old = await schedule.create(createRequest(options(), prompt('old')))
    schedule.deliverFirst(old.id)
    const file = bindingFile('deleting')
    writeBinding(file, binding(old.id, { state: 'deleting' }))
    schedule.failEdits = 1
    const failed = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('new'),
      options: options(),
    })
    expect(failed.actions).toEqual(['delete-retry-failed'])
    expect(readBinding(file)?.state).toBe('deleting')
    expect(schedule.tasks.map((task) => task.id)).toEqual([old.id])
    expect(schedule.creates).toHaveLength(1)

    const retried = await reconcile({
      schedule,
      bindingFile: file,
      prompt: prompt('new'),
      options: options(),
    })
    expect(retried.actions).toEqual(['deleted-stale', 'created'])
    expect(schedule.tasks).toHaveLength(1)
    expect(schedule.tasks[0]?.id).not.toBe(old.id)
    expect(schedule.tasks[0]?.target?.sessionId).not.toBe(old.target?.sessionId)
    expect(readBinding(file)).toMatchObject({
      taskId: schedule.tasks[0]?.id,
      state: 'bound',
      lastAppliedPrompt: prompt('new'),
    })
  })

  it('recognizes the private marker only at the start of the prompt', () => {
    expect(isOwnedTask({ prompt: prompt() })).toBe(true)
    expect(isOwnedTask({ prompt: `prefix ${prompt()}` })).toBe(false)
  })

  it('uses a deterministic machine-local scope and binding path', () => {
    const env = { DSH_HOME: join(root, 'home-a'), DSH_PROFILE: 'desktop' }
    const first = scopeIdFor({ env, home: root, platform: 'win32' })
    const second = scopeIdFor({
      env: { DSH_HOME: join(root, 'HOME-A').toUpperCase(), DSH_PROFILE: 'desktop' },
      home: root,
      platform: 'win32',
    })
    expect(second).toBe(first)
    const other = scopeIdFor({ env: { ...env, DSH_PROFILE: 'web' }, home: root, platform: 'win32' })
    expect(other).not.toBe(first)
    expect(bindingFilePath(join(root, 'state-root'), first)).toBe(
      join(root, 'state-root', `${first}.json`),
    )
    expect(
      defaultStateRoot({ DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT: join(root, 'state') }, root),
    ).toBe(join(root, 'state'))
    expect(defaultStateRoot({}, root)).toBe(join(root, '.dsh-setup', 'weekly-git-cleanup'))
  })
})
