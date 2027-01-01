import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ResolvedConfig } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import { HostSessionDriver } from '../../lib/host-sessions.js'
import { acquireOwner } from '../../lib/ownership.js'
import { Reconciler, type TimerApi } from '../../lib/reconciler.js'
import { StateStore, type WorkItemRecord } from '../../lib/store.js'
import {
  deferred,
  makeBinding,
  onlyItem,
  publish,
  ScriptedSessions,
  ScriptedTracker,
  setupLane,
} from './helpers.js'

function promptsFor(
  sessions: ScriptedSessions,
  sessionId: string,
): Array<{ sessionId: string; requestId: string; text: string }> {
  return sessions.prompts.filter((prompt) => prompt.sessionId === sessionId)
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error('condition was not reached')
}

class ManualTimers implements TimerApi {
  readonly #callbacks = new Map<number, () => void>()
  #next = 1

  setTimeout(callback: () => void, _ms: number): unknown {
    const id = this.#next
    this.#next += 1
    this.#callbacks.set(id, callback)
    return id
  }

  clearTimeout(id: unknown): void {
    this.#callbacks.delete(id as number)
  }

  pending(): number {
    return this.#callbacks.size
  }

  runNext(): boolean {
    const next = this.#callbacks.entries().next().value as [number, () => void] | undefined
    if (next === undefined) return false
    this.#callbacks.delete(next[0])
    next[1]()
    return true
  }
}

describe('full multi-session lifecycle across two providers', () => {
  it('runs two items across GitHub and OneDev with busy turns, queued comments, command change and unknown writes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openspec-lifecycle-'))
    const store = new StateStore(join(root, 'state.json'))
    const github = new ScriptedTracker('github')
    const onedev = new ScriptedTracker('onedev')
    const ghBinding = makeBinding('github', { id: 'gh', workspaceId: 'ws-gh' })
    const odBinding = makeBinding('onedev', {
      id: 'od',
      workspaceId: 'ws-od',
      scope: 'owner/project',
    })
    const sessions = new ScriptedSessions()
    const engine = new OpenspecIssuesEngine({
      store,
      adapters: new Map([
        ['github', github],
        ['onedev', onedev],
      ]),
      bindings: [ghBinding, odBinding],
      sessions,
      coordinatorId: 'coord',
      maxActiveItems: 2,
    })
    const config: ResolvedConfig = {
      scanIntervalSeconds: 60,
      fullSweepSeconds: 3600,
      maxActiveItems: 2,
      cluster: false,
      remoteAgentsStateDir: 'remote-agents',
      bindings: [ghBinding, odBinding],
    }
    const reconciler = new Reconciler({
      config,
      adapters: new Map([
        ['github', github],
        ['onedev', onedev],
      ]),
      engine,
      store,
      now: () => Date.parse('2027-01-01T00:00:00Z'),
      random: () => 0,
    })
    github.addIssue(1, ['openspec-explore'])
    onedev.addIssue(2, ['openspec-explore'])
    await Promise.all([reconciler.scanBinding(ghBinding), reconciler.scanBinding(odBinding)])
    let ghItem = store.read().items['gh:1'] as WorkItemRecord
    let odItem = store.read().items['od:2'] as WorkItemRecord
    const ghSession = ghItem.sessionId
    const odSession = odItem.sessionId
    expect(ghSession).not.toBe(odSession)
    expect(sessions.createdSessions).toHaveLength(2)
    expect(sessions.createdSessions).toEqual(expect.arrayContaining([ghSession, odSession]))
    expect(sessions.prompts).toHaveLength(2)
    expect(github.createdComments).toBe(1)
    expect(onedev.createdComments).toBe(1)
    expect(github.issues.get(1)?.labels).toEqual(['openspec-explore'])
    expect(onedev.issues.get(2)?.labels).toEqual(['openspec-explore'])

    github.addComment(1, 'owner', 'GH comment A')
    github.addComment(1, 'owner', 'GH comment B')
    onedev.addComment(2, 'owner', 'OD comment A')
    await Promise.all([reconciler.scanBinding(ghBinding), reconciler.scanBinding(odBinding)])
    ghItem = store.read().items['gh:1'] as typeof ghItem
    odItem = store.read().items['od:2'] as typeof odItem
    expect(ghItem.pending?.reason).toBe('comments')
    expect(ghItem.pending?.key).toContain('comments:')
    expect(odItem.pending?.reason).toBe('comments')
    expect(sessions.prompts).toHaveLength(2)

    await publish(engine, store, ghSession, { op: 'summary', body: 'Explore GH' })
    await publish(engine, store, ghSession, { op: 'reportPublished' })
    ghItem = store.read().items['gh:1'] as typeof ghItem
    expect(ghItem.state).toBe('review')
    expect(ghItem.pending?.reason).toBe('comments')
    expect(github.createdComments).toBe(1)
    expect(github.issues.get(1)?.labels).toEqual(['openspec-explore-review'])

    const ghPrompts1 = promptsFor(sessions, ghSession)
    expect(ghPrompts1).toHaveLength(1)
    sessions.complete(ghSession, ghPrompts1[0]?.requestId ?? '')
    await reconciler.scanBinding(ghBinding)
    expect(promptsFor(sessions, ghSession)).toHaveLength(2)
    ghItem = store.read().items['gh:1'] as typeof ghItem
    expect(ghItem.pending).toBeUndefined()
    expect(ghItem.job?.state).toBe('queued')
    expect(ghItem.state).toBe('review')

    const odPrompts1 = promptsFor(sessions, odSession)
    expect(odPrompts1).toHaveLength(1)
    sessions.complete(odSession, odPrompts1[0]?.requestId ?? '')
    await reconciler.scanBinding(odBinding)
    expect(promptsFor(sessions, odSession)).toHaveLength(2)
    odItem = store.read().items['od:2'] as typeof odItem
    expect(odItem.pending).toBeUndefined()
    expect(odItem.job?.state).toBe('queued')
    expect(odItem.state).toBe('working')

    github.upsertFailures.push('unknown-after')
    await expect(
      publish(engine, store, ghSession, { op: 'answer', body: 'GH answer', operationId: 'gh-a1' }),
    ).rejects.toMatchObject({ code: 'network' })
    ghItem = store.read().items['gh:1'] as typeof ghItem
    const answerId = `answer:${ghItem.workItemId}:gh-a1`
    expect(ghItem.outbox.find((entry) => entry.id === answerId)?.state).toBe('unknown')
    expect(ghItem.attentionReason).toContain('provider write outcome is unknown')
    expect(github.createdComments).toBe(2)
    const ghPrompts2 = promptsFor(sessions, ghSession)
    sessions.complete(ghSession, ghPrompts2[1]?.requestId ?? '')
    await reconciler.scanBinding(ghBinding)
    ghItem = store.read().items['gh:1'] as typeof ghItem
    expect(ghItem.outbox.find((entry) => entry.id === answerId)?.state).toBe('done')
    expect(ghItem.outbox.find((entry) => entry.id === answerId)?.remoteId).toBeDefined()
    expect(ghItem.attentionReason).toBeUndefined()
    expect(ghItem.job).toBeUndefined()
    expect(ghItem.state).toBe('review')
    expect(github.createdComments).toBe(2)
    expect(promptsFor(sessions, ghSession)).toHaveLength(2)

    const enteredGate = deferred()
    const releaseGate = deferred()
    let gated = false
    onedev.beforeSetLabel = async (_target, label, present) => {
      if (!gated && label === 'openspec-explore-review' && present) {
        gated = true
        enteredGate.resolve()
        await releaseGate.promise
      }
    }
    await publish(engine, store, odSession, { op: 'summary', body: 'Explore OD' })
    const publishing = publish(engine, store, odSession, { op: 'reportPublished' })
    await enteredGate.promise
    onedev.addLabel(2, 'openspec-propose')
    const scanDuringPublication = reconciler.scanBinding(odBinding)
    await new Promise((resolve) => setTimeout(resolve, 0))
    releaseGate.resolve()
    await publishing
    await scanDuringPublication
    odItem = store.read().items['od:2'] as typeof odItem
    expect(odItem.generation).toBe(2)
    expect(odItem.phase).toBe('propose')
    expect(odItem.state).toBe('working')
    expect(odItem.pending?.reason).toBe('intent')
    expect(odItem.job?.generation).toBe(1)
    expect(odItem.job?.state).toBe('queued')
    expect(onedev.issues.get(2)?.labels).toContain('openspec-propose')
    expect(onedev.issues.get(2)?.labels).not.toContain('openspec-explore-review')

    const odPrompts2 = promptsFor(sessions, odSession)
    expect(odPrompts2).toHaveLength(2)
    await expect(
      publish(engine, store, odSession, { op: 'summary', body: 'Stale OD result' }),
    ).rejects.toMatchObject({ code: 'stale-generation' })
    expect(onedev.createdComments).toBe(1)
    sessions.complete(odSession, odPrompts2[1]?.requestId ?? '')
    await reconciler.scanBinding(odBinding)
    odItem = store.read().items['od:2'] as typeof odItem
    expect(odItem.job?.generation).toBe(2)
    expect(odItem.job?.phase).toBe('propose')
    expect(odItem.job?.state).toBe('queued')
    expect(odItem.pending).toBeUndefined()
    expect(promptsFor(sessions, odSession)).toHaveLength(3)

    const promptsBefore = sessions.prompts.length
    const createsBefore = sessions.createdSessions.length
    const upsertsBefore = github.upsertCalls + onedev.upsertCalls
    const labelsBefore = github.setLabelCalls + onedev.setLabelCalls
    await Promise.all([reconciler.scanBinding(ghBinding), reconciler.scanBinding(odBinding)])
    expect(sessions.prompts).toHaveLength(promptsBefore)
    expect(sessions.createdSessions).toHaveLength(createsBefore)
    expect(sessions.createdSessions).toHaveLength(2)
    expect(github.upsertCalls + onedev.upsertCalls).toBe(upsertsBefore)
    expect(github.setLabelCalls + onedev.setLabelCalls).toBe(labelsBefore)
    expect(github.createdComments).toBe(2)
    expect(onedev.createdComments).toBe(1)
    expect(github.createdPulls + onedev.createdPulls).toBe(0)
  })

  it('unloads during an in-flight page, fences the old epoch, refuses a second coordinator and resumes under a new epoch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openspec-epoch-'))
    const binding = makeBinding('github')
    const lease1 = await acquireOwner(root, { ownerId: 'coord-a' })
    await expect(acquireOwner(root, { ownerId: 'intruder' })).rejects.toThrow(
      /another live coordinator/u,
    )
    const store = new StateStore(join(root, 'state.json'))
    const tracker = new ScriptedTracker('github')
    const sessions = new ScriptedSessions()
    const engine1 = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'coord',
      assertCurrent: () => lease1.assertCurrent(),
    })
    const config: ResolvedConfig = {
      scanIntervalSeconds: 60,
      fullSweepSeconds: 3600,
      maxActiveItems: 2,
      cluster: false,
      remoteAgentsStateDir: 'remote-agents',
      bindings: [binding],
    }
    const reconciler1 = new Reconciler({
      config,
      adapters: new Map([['github', tracker]]),
      engine: engine1,
      store,
      assertOwnerCurrent: () => lease1.assertCurrent(),
      now: () => Date.parse('2027-01-01T00:00:00Z'),
      random: () => 0,
    })
    tracker.addIssue(1, ['openspec-explore'])
    const started = deferred()
    const gate = deferred()
    let held = false
    tracker.beforeList = async () => {
      if (held) return
      held = true
      started.resolve()
      await gate.promise
    }
    const staleScan = reconciler1.scanBinding(binding)
    await started.promise

    reconciler1.stop()
    lease1.release()
    const lease2 = await acquireOwner(root, { ownerId: 'coord-b' })
    expect(lease2.epoch).toBeGreaterThan(lease1.epoch)
    await expect(acquireOwner(root, { ownerId: 'third' })).rejects.toThrow(
      /another live coordinator/u,
    )
    const store2 = new StateStore(join(root, 'state.json'))
    const engine2 = new OpenspecIssuesEngine({
      store: store2,
      adapters: new Map([['github', tracker]]),
      bindings: [binding],
      sessions,
      coordinatorId: 'coord',
      assertCurrent: () => lease2.assertCurrent(),
    })
    const reconciler2 = new Reconciler({
      config,
      adapters: new Map([['github', tracker]]),
      engine: engine2,
      store: store2,
      assertOwnerCurrent: () => lease2.assertCurrent(),
      now: () => Date.parse('2027-01-01T00:00:00Z'),
      random: () => 0,
    })
    gate.resolve()
    await staleScan
    expect(Object.keys(store2.read().items)).toHaveLength(0)
    expect(tracker.createdComments).toBe(0)
    expect(sessions.prompts).toHaveLength(0)
    await expect(
      engine1.processIssue(binding, await tracker.observeIssue(binding, 1)),
    ).rejects.toThrow()
    expect(Object.keys(store2.read().items)).toHaveLength(0)

    await reconciler2.scanBinding(binding)
    const item = onlyItem(store2)
    expect(sessions.createdSessions).toEqual([item.sessionId])
    expect(tracker.createdComments).toBe(1)
    expect(sessions.prompts).toHaveLength(1)
    const upserts = tracker.upsertCalls
    await expect(
      publish(engine1, store2, item.sessionId, { op: 'summary', body: 'Old epoch write' }),
    ).rejects.toThrow()
    expect(tracker.upsertCalls).toBe(upserts)
    expect(onlyItem(store2).outbox.some((entry) => entry.state === 'done')).toBe(true)
    lease2.release()
  })

  it('coalesces overlapping scan triggers into one scan at a time', async () => {
    const { store, tracker, sessions, engine, binding } = setupLane()
    tracker.addIssue(1, ['openspec-explore'])
    const timers = new ManualTimers()
    const config: ResolvedConfig = {
      scanIntervalSeconds: 60,
      fullSweepSeconds: 3600,
      maxActiveItems: 2,
      cluster: false,
      remoteAgentsStateDir: 'remote-agents',
      bindings: [binding],
    }
    const reconciler = new Reconciler({
      config,
      adapters: new Map([['github', tracker]]),
      engine,
      store,
      timers,
      now: () => 0,
      random: () => 0,
    })
    let active = 0
    let maxActive = 0
    let scans = 0
    const firstStarted = deferred()
    const gate = deferred()
    tracker.beforeList = async () => {
      scans += 1
      active += 1
      maxActive = Math.max(maxActive, active)
      if (scans === 1) {
        firstStarted.resolve()
        await gate.promise
      }
      active -= 1
    }
    reconciler.start()
    expect(timers.pending()).toBe(1)
    timers.runNext()
    await firstStarted.promise
    reconciler.trigger()
    expect(timers.pending()).toBe(1)
    timers.runNext()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(scans).toBe(1)
    gate.resolve()
    await waitFor(() => timers.pending() > 0)
    timers.runNext()
    await waitFor(() => scans === 2)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(maxActive).toBe(1)
    expect(scans).toBe(2)
    expect(sessions.createdSessions).toHaveLength(1)
    expect(sessions.prompts).toHaveLength(1)
    reconciler.stop()
  })

  it('fences session reads, creates and prompts once the owner is unloaded', async () => {
    let current = true
    let creates = 0
    let prompts = 0
    const assertCurrent = (): void => {
      if (!current) throw new Error('coordinator unloaded')
    }
    const readEntered = deferred()
    const readGate = deferred()
    const reader = new HostSessionDriver((name) => {
      if (name === 'sessionQuery') {
        return {
          readSession: async () => {
            readEntered.resolve()
            await readGate.promise
            return { events: [] }
          },
        }
      }
      if (name === 'sessionController') {
        return {
          create: async (request: { sessionId: string }) => {
            creates += 1
            return { sessionId: request.sessionId }
          },
          prompt: async () => {
            prompts += 1
            return { accepted: true }
          },
        }
      }
      return undefined
    }, assertCurrent)
    const prompting = reader.prompt('session-1', 'request-1', 'work')
    await readEntered.promise
    current = false
    readGate.resolve()
    await expect(prompting).rejects.toThrow(/coordinator unloaded/u)
    expect(prompts).toBe(0)
    expect(creates).toBe(0)

    current = true
    const existsEntered = deferred()
    const existsGate = deferred()
    const ensurer = new HostSessionDriver((name) => {
      if (name === 'sessionQuery') {
        return {
          readSession: async () => {
            existsEntered.resolve()
            await existsGate.promise
            return { events: [] }
          },
        }
      }
      if (name === 'sessionController') {
        return {
          create: async (request: { sessionId: string }) => {
            creates += 1
            return { sessionId: request.sessionId }
          },
          prompt: async () => ({ accepted: true }),
        }
      }
      return undefined
    }, assertCurrent)
    const ensuring = ensurer.ensure({
      workspaceId: 'workspace-1',
      sessionId: 'session-2',
      agentPreset: 'openspec-issues',
    })
    await existsEntered.promise
    current = false
    existsGate.resolve()
    await expect(ensuring).rejects.toThrow(/coordinator unloaded/u)
    expect(creates).toBe(0)

    current = true
    const promptEntered = deferred()
    const promptGate = deferred()
    const prompter = new HostSessionDriver((name) => {
      if (name === 'sessionController') {
        return {
          create: async (request: { sessionId: string }) => ({
            sessionId: request.sessionId,
          }),
          prompt: async () => {
            promptEntered.resolve()
            await promptGate.promise
            return { accepted: true }
          },
        }
      }
      return undefined
    }, assertCurrent)
    const accepted = prompter.prompt('session-3', 'request-3', 'work')
    await promptEntered.promise
    current = false
    promptGate.resolve()
    await expect(accepted).rejects.toThrow(/coordinator unloaded/u)

    current = true
    const createEntered = deferred()
    const createGate = deferred()
    const creator = new HostSessionDriver((name) => {
      if (name === 'sessionController') {
        return {
          create: async (request: { sessionId: string }) => {
            createEntered.resolve()
            await createGate.promise
            return { sessionId: request.sessionId }
          },
          prompt: async () => ({ accepted: true }),
        }
      }
      return undefined
    }, assertCurrent)
    const created = creator.ensure({
      workspaceId: 'workspace-1',
      sessionId: 'session-4',
      agentPreset: 'openspec-issues',
    })
    await createEntered.promise
    current = false
    createGate.resolve()
    await expect(created).rejects.toThrow(/coordinator unloaded/u)
  })
})
