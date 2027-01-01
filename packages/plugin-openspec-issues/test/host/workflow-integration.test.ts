import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BindingConfig, ProviderKind, ResolvedConfig } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import { markerFor } from '../../lib/provider-contract.js'
import { StateStore } from '../../lib/store.js'
import { FakeSessions, FakeTracker } from '../support/fake.js'
import { publish } from './helpers.js'

const binding: BindingConfig = {
  id: 'main',
  provider: 'github',
  server: 'github.test',
  scope: 'owner/repo',
  nodeId: 'local',
  workspaceId: 'ws-1',
  targetBranch: 'main',
  agentPreset: 'openspec-issues',
  credentialRef: 'bot',
  maintainers: ['owner'],
}

function setup(kind: ProviderKind = 'github') {
  const store = new StateStore(join(mkdtempSync(join(tmpdir(), 'openspec-engine-')), 'state.json'))
  const tracker = new FakeTracker(kind)
  const sessions = new FakeSessions()
  const config: ResolvedConfig = {
    scanIntervalSeconds: 300,
    fullSweepSeconds: 3600,
    maxActiveItems: 2,
    bindings: [{ ...binding, provider: kind }],
  }
  const engine = new OpenspecIssuesEngine({
    store,
    adapters: new Map([[kind, tracker]]),
    bindings: config.bindings,
    sessions,
  })
  return { store, tracker, sessions, engine, binding: config.bindings[0] as BindingConfig }
}

async function observe(
  engine: OpenspecIssuesEngine,
  tracker: FakeTracker,
  binding: BindingConfig,
): Promise<void> {
  await engine.processIssue(binding, await tracker.observeIssue(binding, 1))
}

async function finishTurn(
  sessions: FakeSessions,
  engine: OpenspecIssuesEngine,
  sessionId: string,
): Promise<void> {
  const requestId = sessions.prompts.at(-1)?.requestId
  if (requestId !== undefined) sessions.complete(sessionId, requestId)
  await engine.syncActiveSessions()
}

describe('issue-driven OpenSpec workflow', () => {
  it.each<ProviderKind>(['github', 'onedev'])(
    'runs Explore, reviewed Propose, Apply and Archive through one lead session on %s',
    async (kind) => {
      const { store, tracker, sessions, engine, binding: active } = setup(kind)
      tracker.addIssue(1, ['openspec-explore'])
      await observe(engine, tracker, active)
      let item = Object.values(store.read().items)[0]
      expect(item?.sessionConfirmed).toBe(true)
      expect(sessions.existing.size).toBe(1)
      const sessionId = item?.sessionId as string
      await publish(engine, store, sessionId, { op: 'summary', body: 'Explore analysis' })
      await publish(engine, store, sessionId, { op: 'reportPublished' })
      await finishTurn(sessions, engine, sessionId)
      item = Object.values(store.read().items)[0]
      expect(item?.state).toBe('review')
      expect(tracker.issues.get(1)?.labels).toEqual(['openspec-explore-review'])

      tracker.addLabel(1, 'openspec-propose')
      await observe(engine, tracker, active)
      let result = await publish(engine, store, sessionId, {
        op: 'ensurePr',
        title: 'Plan',
        body: 'plan-only plan',
      })
      const planNumber = Number(result.number)
      await publish(engine, store, sessionId, { op: 'reportPublished' })
      await finishTurn(sessions, engine, sessionId)
      tracker.addLabel(1, 'openspec-apply')
      await observe(engine, tracker, active)
      expect(store.read().items[Object.keys(store.read().items)[0] as string]?.intent).toBe('apply')
      tracker.mergePull(planNumber)
      await engine.processPull(active, await tracker.observePullRequest(active, planNumber))
      item = Object.values(store.read().items)[0]
      expect(item?.phase).toBe('apply')
      expect(item?.state).toBe('working')
      expect(item?.job).toBeDefined()
      expect(sessions.prompts.at(-1)?.sessionId).toBe(sessionId)
      result = await publish(engine, store, sessionId, {
        op: 'ensurePr',
        title: 'Implementation',
        body: 'implementation PR',
      })
      const implementationNumber = Number(result.number)
      await publish(engine, store, sessionId, { op: 'reportPublished' })
      await finishTurn(sessions, engine, sessionId)
      tracker.mergePull(implementationNumber)
      await engine.processPull(
        active,
        await tracker.observePullRequest(active, implementationNumber),
      )
      item = Object.values(store.read().items)[0]
      expect(item?.phase).toBe('apply')
      expect(item?.state).toBe('done')
      expect(tracker.issues.get(1)?.labels).toContain('openspec-apply-done')

      tracker.addLabel(1, 'openspec-archive')
      await observe(engine, tracker, active)
      result = await publish(engine, store, sessionId, {
        op: 'ensurePr',
        title: 'Archive',
        body: 'archive PR',
      })
      const archiveNumber = Number(result.number)
      await publish(engine, store, sessionId, { op: 'reportPublished' })
      await finishTurn(sessions, engine, sessionId)
      tracker.mergePull(archiveNumber)
      await engine.processPull(active, await tracker.observePullRequest(active, archiveNumber))
      item = Object.values(store.read().items)[0]
      expect(item?.phase).toBe('archive')
      expect(item?.state).toBe('done')
      expect(sessions.existing.size).toBe(1)
      expect(tracker.createdPulls).toBe(3)
      expect(tracker.issues.get(1)?.labels).toContain('openspec-archive-done')
      expect(tracker.createdComments).toBe(1)
    },
  )

  it('keeps one durable question across restart and resumes the same session once', async () => {
    const { store, tracker, sessions, engine, binding: active } = setup()
    tracker.addIssue(1, ['openspec-explore'])
    await observe(engine, tracker, active)
    const item = Object.values(store.read().items)[0]
    const sessionId = item?.sessionId as string
    const requestId = sessions.prompts.at(-1)?.requestId as string
    await publish(engine, store, sessionId, {
      op: 'ask',
      question: 'Which scope?',
      operationId: 'q1',
    })
    sessions.complete(sessionId, requestId)
    await engine.syncActiveSessions()
    expect(store.read().items[Object.keys(store.read().items)[0] as string]?.state).toBe(
      'waiting-owner',
    )

    const restored = new OpenspecIssuesEngine({
      store,
      adapters: new Map([['github', tracker]]),
      bindings: [active],
      sessions,
    })
    tracker.addComment(1, 'owner', 'Scope is the visible editor only')
    await observe(restored, tracker, active)
    const updated = store.read().items[Object.keys(store.read().items)[0] as string]
    expect(updated?.state).toBe('working')
    expect(updated?.job).toBeDefined()
    expect(sessions.prompts.length).toBe(2)
    expect(sessions.prompts.at(-1)?.sessionId).toBe(sessionId)
    expect(tracker.issues.get(1)?.labels).toEqual(['openspec-explore'])
    await publish(restored, store, sessionId, { op: 'summary', body: 'Updated analysis' })
    await publish(restored, store, sessionId, { op: 'reportPublished' })
    expect(tracker.markerComments.has(markerFor(`item:${updated?.workItemId}`))).toBe(true)
    expect(tracker.createdComments).toBeGreaterThanOrEqual(2)
  })
})
