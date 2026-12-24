import { describe, expect, it } from 'vitest'
import { createHarness, FakeStorageDomain, START, WORKSPACE } from './host-harness.ts'

/**
 * Two Host processes sharing one Harness home own separate board domains: a
 * second Host never opens, resumes, or retires the first Host's manager, and
 * each Host recovers only its own board after a restart.
 */

describe('Host instance isolation', () => {
  it('keeps two Hosts sharing one storage home apart, and restarts each into its own board', async () => {
    const storage = new FakeStorageDomain()

    const desktop = await createHarness({ storage, hostId: 'desktop' })
    const desktopA = desktop.root('desktop-a')
    desktop.root('desktop-b', { status: 'running' })
    const desktopTopic = await desktop.escalate(desktopA, 'Who builds the parser?', 'parser')
    expect(desktopTopic.kind).toBe('escalated')
    const desktopManager = desktop.board.currentManager(WORKSPACE)?.sessionId
    expect(desktopManager).toBeDefined()

    const web = await createHarness({ storage, hostId: 'web' })
    const webA = web.root('web-a')
    web.root('web-b', { status: 'running' })
    const webTopic = await web.escalate(webA, 'Who builds the parser?', 'parser')
    expect(webTopic.kind).toBe('escalated')

    // The Web Host did not resume, retire, or settle the Desktop Host's work.
    expect(webTopic.coordinator).not.toBe(desktopManager)
    expect(web.board.managers()).toHaveLength(1)
    expect(web.board.topic(desktopTopic.topicId ?? '')).toBeUndefined()
    expect(desktop.board.managers()).toHaveLength(1)
    expect(desktop.board.managerOf(desktopManager ?? '')?.status).toBe('current')
    expect(desktop.board.topic(desktopTopic.topicId ?? '')).toMatchObject({ status: 'open' })

    // Each Host profile restarts into its own persisted domain.
    const desktopRestarted = await desktop.restart(START + 1000)
    expect(desktopRestarted.board.currentManager(WORKSPACE)?.sessionId).toBe(desktopManager)
    expect(desktopRestarted.board.topic(desktopTopic.topicId ?? '')).toMatchObject({
      status: 'open',
    })
    expect(desktopRestarted.board.topic(webTopic.topicId ?? '')).toBeUndefined()
    const webRestarted = await web.restart(START + 1000)
    expect(webRestarted.board.currentManager(WORKSPACE)?.sessionId).toBe(webTopic.coordinator)
    expect(webRestarted.board.topic(webTopic.topicId ?? '')).toMatchObject({ status: 'open' })
    expect(webRestarted.board.topic(desktopTopic.topicId ?? '')).toBeUndefined()

    // The restarted Desktop Host reuses its own manager, never the Web one.
    const restartedA = desktopRestarted.root('desktop-a', { status: 'running' })
    desktopRestarted.root('desktop-b', { status: 'running' })
    const reused = await desktopRestarted.escalate(restartedA, 'Who reviews it?', 'parser')
    expect(reused.coordinator).toBe(desktopManager)
    expect(desktopRestarted.board.currentManager(WORKSPACE)?.sessionId).toBe(desktopManager)
  })

  it('never counts another Host running root as a peer', async () => {
    const storage = new FakeStorageDomain()
    const desktop = await createHarness({ storage, hostId: 'desktop' })
    const web = await createHarness({ storage, hostId: 'web' })
    const desktopA = desktop.root('desktop-a', { status: 'running' })
    const webA = web.root('web-a', { status: 'running' })
    web.root('web-b', { status: 'running' })

    const refused = await desktop.escalate(desktopA, 'Who builds?', 'parser')
    expect(refused).toEqual({ kind: 'no-peers', text: 'no peers' })
    expect(desktop.board.managers()).toHaveLength(0)
    expect(desktop.board.topics()).toHaveLength(0)
    expect(desktop.agents.created).toHaveLength(0)

    const accepted = await web.escalate(webA, 'Who builds?', 'parser')
    expect(accepted.kind).toBe('escalated')
    expect(web.board.topics(WORKSPACE)).toHaveLength(1)
    expect(desktop.board.managers()).toHaveLength(0)
    expect(desktop.board.topics()).toHaveLength(0)
  })
})
