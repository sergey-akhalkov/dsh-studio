import type { AdapterSession, AdapterSessionEvent } from '@dsh-studio/mesh-core'
import { describe, expect, it, vi } from 'vitest'
import { RemoteSessionReadModel } from '../../src/host/read-model.js'
import {
  NATIVE_COMPACTION_FIXTURE,
  NATIVE_CONVERSATION_FIXTURE,
  NATIVE_IGNORABLE_EVENT,
} from '../fixtures/native-conversation-rc1.js'

function liveWith(events: readonly AdapterSessionEvent[]): AdapterSession {
  return {
    id: 'native-1',
    header: { cwd: '/work/project' },
    snapshotEvents: () => events,
  }
}

function host(events: readonly AdapterSessionEvent[]) {
  const live = liveWith(events)
  const getProjections = vi.fn(() => ({
    asOfSeq: 8,
    values: {
      title: 'Native title',
      workingDirectory: '/work/project',
      sessionListMetadata: { blank: false, lastPromptAt: 1_008 },
      inbox: { 'next-turn': [] },
      subagentCatalog: [],
    },
  }))
  const observeSession = vi.fn(async () => ({
    projections: {
      asOfSeq: 8,
      values: { title: 'Cold native title', workingDirectory: '/work/project' },
    },
    [Symbol.dispose]: () => {},
  }))
  const model = new RemoteSessionReadModel({
    nodeId: 'pc-b',
    clusterId: 'cluster-1',
    controller: {
      list: vi.fn(async () => ({
        items: [
          {
            sessionId: 'native-1',
            running: false,
            updatedAt: 1_008,
            projections: {
              kind: 'sequenced',
              asOfSeq: 8,
              values: { title: 'Native title', sessionListMetadata: { blank: false } },
            },
          },
        ],
      })),
      prompt: vi.fn(async () => ({ accepted: true as const })),
      cancel: vi.fn(() => ({ accepted: true as const })),
    },
    sessions: { get: (id) => (id === 'native-1' ? live : undefined), flush: async () => true },
    sessionQuery: {
      readSession: vi.fn(async () => ({ session: { cwd: '/work/project' }, events })),
      observeSession,
    },
    sessionProjections: { getProjections },
    workspaceRegistry: {
      list: () => [{ id: 'ws-1', title: 'project', path: '/work/project' }],
      archivedSessionIds: [],
    },
  })
  return { model, getProjections, observeSession }
}

describe('native Host read model contract', () => {
  it('preserves the complete DSH 0.4.0-rc.1 event envelope without synthesizing fields', async () => {
    const h = host(NATIVE_CONVERSATION_FIXTURE as unknown as AdapterSessionEvent[])
    const opened = await h.model.openSession('native-1')
    expect(opened.history).toEqual(NATIVE_CONVERSATION_FIXTURE)
    expect(opened.history.find((event) => event.type === 'user/message')).toMatchObject({
      seq: 2,
      surfaceOp: 'append',
      data: {
        source: { kind: 'user', rpcId: 'req-1' },
      },
    })
  })

  it('transports replacement, source citations and ignorable metadata verbatim', async () => {
    const replacement = NATIVE_COMPACTION_FIXTURE.at(-1)
    const h = host([
      ...NATIVE_COMPACTION_FIXTURE,
      NATIVE_IGNORABLE_EVENT,
    ] as unknown as AdapterSessionEvent[])
    const opened = await h.model.openSession('native-1')
    expect(opened.history.at(-2)).toEqual(replacement)
    expect(opened.history.at(-2)).toMatchObject({
      surfaceOp: { op: 'replace', startSeq: 2, endSeq: 7 },
      sourceEventSeqs: [2, 3, 5, 7],
    })
    expect(opened.history.at(-1)).toEqual(NATIVE_IGNORABLE_EVENT)
  })

  it('includes Host-computed projections in open and stream responses', async () => {
    const h = host(NATIVE_CONVERSATION_FIXTURE as unknown as AdapterSessionEvent[])
    const opened = await h.model.openSession('native-1')
    expect(h.getProjections).toHaveBeenCalledWith(expect.objectContaining({ id: 'native-1' }))
    expect(opened.projections).toEqual({
      asOfSeq: 8,
      values: {
        title: 'Native title',
        workingDirectory: '/work/project',
        sessionListMetadata: { blank: false, lastPromptAt: 1_008 },
        inbox: { 'next-turn': [] },
        subagentCatalog: [],
      },
    })
    await expect(h.model.stream('native-1', 8)).resolves.toMatchObject({
      projections: { asOfSeq: 8 },
    })
  })

  it('reads cold-session projections through sessionQuery.observeSession', async () => {
    const h = host(NATIVE_CONVERSATION_FIXTURE as unknown as AdapterSessionEvent[])
    const coldModel = new RemoteSessionReadModel({
      nodeId: 'pc-b',
      controller: undefined,
      sessions: undefined,
      sessionQuery: {
        readSession: vi.fn(async () => ({
          session: { cwd: '/work/project' },
          events: NATIVE_CONVERSATION_FIXTURE as unknown as AdapterSessionEvent[],
        })),
        observeSession: h.observeSession,
      },
      workspaceRegistry: {
        list: () => [{ id: 'ws-1', title: 'project', path: '/work/project' }],
        archivedSessionIds: [],
      },
    })
    const opened = await coldModel.openSession('cold-1')
    expect(h.observeSession).toHaveBeenCalledWith('cold-1', { projectionMode: 'all' })
    expect(opened.projections?.values.title).toBe('Cold native title')
  })

  it('carries summary projection hints from the real session catalog', async () => {
    const h = host(NATIVE_CONVERSATION_FIXTURE as unknown as AdapterSessionEvent[])
    const catalog = await h.model.catalog()
    expect(catalog.sessions[0]?.projections).toEqual({
      kind: 'sequenced',
      asOfSeq: 8,
      values: { title: 'Native title', sessionListMetadata: { blank: false } },
    })
  })
})
