import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canApplyOlderPage,
  clearRemoteReturn,
  clearSessionOffline,
  createHostRuntime,
  createLatestRequestGuard,
  draftKey,
  isSessionOffline,
  markSessionOffline,
  mergeHistory,
  nextHistoryState,
  popRemoteReturn,
  prependHistory,
  promptCommandId,
  pushRemoteReturn,
  remoteAddressKey,
  remoteReturnStack,
  settlePromptCommand,
  settleStopCommand,
  shouldClearOlderLoading,
  stopCommandId,
} from '../../src/client/state.js'

const OPEN_RESULT_BASE = {
  nodeId: 'pc-b',
  sessionId: 's1',
  title: 'Session',
  session: null,
  cursor: 1,
  truncated: false,
  reset: false,
  capabilities: {
    prompt: true,
    stop: true,
    history: true,
    fork: false,
    archive: false,
    attachments: false,
  },
  pendingInteractions: [],
  subagents: [],
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('remote command request ids', () => {
  it('reuses an unknown prompt request id for retry and releases definitively settled commands', () => {
    const key = 'pc-b:prompt'
    const first = promptCommandId(key, 'run tests')
    expect(promptCommandId(key, 'run tests')).toBe(first)
    settlePromptCommand(key, first, 'unknown')
    expect(promptCommandId(key, 'run tests')).toBe(first)
    const changed = promptCommandId(key, 'run lint')
    expect(changed).not.toBe(first)
    settlePromptCommand(key, changed, 'refused')
    expect(promptCommandId(key, 'run lint')).not.toBe(changed)
  })

  it('keeps an unknown stop request id until a later stop settles definitively', () => {
    const key = 'pc-b:stop'
    const first = stopCommandId(key)
    expect(stopCommandId(key)).toBe(first)
    settleStopCommand(key, first, 'unknown')
    expect(stopCommandId(key)).toBe(first)
    settleStopCommand(key, first, 'accepted')
    expect(stopCommandId(key)).not.toBe(first)
  })
})

describe('remote Host runtime store', () => {
  it('exposes loading, then configured catalog, and retains the last catalog on read error', async () => {
    let resolveState: ((response: Response) => void) | undefined
    const statePending = new Promise<Response>((resolve) => {
      resolveState = resolve
    })
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => statePending)
      .mockResolvedValueOnce(
        response({
          ok: true,
          configured: true,
          peers: [
            {
              nodeId: 'pc-b',
              label: 'Studio',
              reachable: true,
              lastContact: 5,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(response({ ok: true, configured: true }))
      .mockRejectedValueOnce(new Error('catalog timeout'))
      .mockResolvedValueOnce(response({ ok: true, configured: true }))
    vi.stubGlobal('fetch', fetchMock)
    const host = createHostRuntime()
    expect(host.state.getSnapshot()).toEqual({ loaded: false, configured: false })
    const refresh = host.refresh()
    expect(host.state.getSnapshot().loaded).toBe(false)
    resolveState?.(response({ ok: true, configured: true, localNodeId: 'pc-a' }))
    await refresh
    expect(host.state.getSnapshot()).toMatchObject({
      loaded: true,
      configured: true,
      localNodeId: 'pc-a',
    })
    expect(host.catalog.getSnapshot()).toMatchObject({
      loaded: true,
      peers: [expect.objectContaining({ nodeId: 'pc-b', reachable: true })],
    })

    await host.refresh()
    expect(host.catalog.getSnapshot()).toMatchObject({
      loaded: true,
      peers: [
        expect.objectContaining({
          nodeId: 'pc-b',
          reachable: false,
          stale: true,
          error: { code: 'catalog-unavailable', message: 'catalog timeout' },
        }),
      ],
      error: 'catalog timeout',
    })
  })

  it('reports Host unavailability and clears remote peers without breaking the store', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/state')) {
          return response(
            { ok: false, error: { code: 'http-404', message: 'Host route absent' } },
            404,
          )
        }
        return response({ ok: true, peers: [] })
      }),
    )
    const host = createHostRuntime()
    await host.refresh()
    expect(host.state.getSnapshot()).toMatchObject({
      loaded: true,
      configured: false,
      error: 'Host route absent',
    })
    expect(host.catalog.getSnapshot()).toMatchObject({ loaded: true, peers: [] })
  })

  it('polls while started and stops scheduling after stop', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => response({ ok: true, configured: false }))
    vi.stubGlobal('fetch', fetchMock)
    const host = createHostRuntime()
    host.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3500)
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1)
    host.stop()
    const stoppedAt = fetchMock.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(stoppedAt)
  })
})

describe('remote address state isolation', () => {
  it('keys drafts and caches by cluster, node, profile, instance and session', () => {
    const base = {
      clusterId: 'cluster-1',
      nodeId: 'pc-a',
      profileId: 'desktop',
      instanceId: 'instance-a',
      sessionId: 's-1',
    }
    const key = remoteAddressKey(base)
    expect(key).not.toBe(remoteAddressKey({ ...base, clusterId: 'cluster-2' }))
    expect(key).not.toBe(remoteAddressKey({ ...base, profileId: 'other' }))
    expect(key).not.toBe(remoteAddressKey({ ...base, instanceId: 'instance-b' }))
    expect(key).not.toBe(remoteAddressKey({ ...base, sessionId: 's-2' }))
    expect(draftKey('pc-a', 's-1', { profileId: 'desktop' })).not.toBe(
      draftKey('pc-a', 's-1', { profileId: 'other' }),
    )
  })

  it('persists offline retry state and the remote return stack across view unmounts', () => {
    const key = draftKey('pc-b', 's-1')
    markSessionOffline(key)
    expect(isSessionOffline(key)).toBe(true)
    clearSessionOffline(key)
    expect(isSessionOffline(key)).toBe(false)
    clearRemoteReturn()
    const lead = {
      clusterId: 'cluster-1',
      nodeId: 'pc-a',
      profileId: 'default',
      instanceId: 'default',
      sessionId: 'lead-1',
    }
    const helper = { ...lead, nodeId: 'pc-b', sessionId: 'helper-1' }
    pushRemoteReturn(lead)
    pushRemoteReturn(helper)
    expect(remoteReturnStack.getSnapshot()).toEqual([lead, helper])
    expect(popRemoteReturn()).toEqual(helper)
    expect(popRemoteReturn()).toEqual(lead)
    expect(popRemoteReturn()).toBeNull()
  })
})

describe('remote session history and stale responses', () => {
  it('ignores an older request after a newer selection or refresh begins', () => {
    const guard = createLatestRequestGuard()
    const older = guard.begin()
    const newer = guard.begin()
    expect(guard.isCurrent(older)).toBe(false)
    expect(guard.isCurrent(newer)).toBe(true)
    guard.invalidate()
    expect(guard.isCurrent(newer)).toBe(false)
  })

  it('merges cursor deltas once and replaces history on reset', () => {
    const first = mergeHistory(
      [],
      {
        ...OPEN_RESULT_BASE,
        history: [
          { seq: 1, type: 'user/message', data: 'hello' },
          { seq: 2, type: 'assistant/message', data: 'hi' },
        ],
      },
      false,
    )
    expect(first.map((event) => event.seq)).toEqual([1, 2])
    const appended = mergeHistory(
      first,
      {
        ...OPEN_RESULT_BASE,
        cursor: 4,
        history: [
          { seq: 2, type: 'assistant/message', data: 'hi' },
          { seq: 3, type: 'assistant/message', data: 'again' },
        ],
      },
      true,
    )
    expect(appended.map((event) => event.seq)).toEqual([1, 2, 3])
    const reset = mergeHistory(
      appended,
      {
        ...OPEN_RESULT_BASE,
        cursor: 4,
        reset: true,
        history: [{ seq: 4, type: 'user/message', data: 'new' }],
      },
      true,
    )
    expect(reset.map((event) => event.seq)).toEqual([4])
  })

  it('prepends older history pages without duplicating events at the boundary', () => {
    const older = prependHistory(
      [
        { seq: 4, type: 'user/message', data: 'd' },
        { seq: 5, type: 'assistant/message', data: 'e' },
      ],
      [
        { seq: 2, type: 'assistant/message', data: 'b' },
        { seq: 3, type: 'user/message', data: 'c' },
        { seq: 4, type: 'user/message', data: 'd' },
      ],
    )
    expect(older.map((event) => event.seq)).toEqual([2, 3, 4, 5])
    expect(prependHistory(older, [{ seq: 4, type: 'user/message', data: 'd' }])).toBe(older)
  })

  it('preserves older-history availability across deltas and remounts, and refreshes it on reset', () => {
    const initial = nextHistoryState(
      null,
      { ...OPEN_RESULT_BASE, hasOlder: true, history: [{ seq: 201, type: 'user/message' }] },
      false,
    )
    expect(initial.hasOlder).toBe(true)
    const delta = nextHistoryState(
      initial.result,
      { ...OPEN_RESULT_BASE, history: [{ seq: 202, type: 'assistant/message' }] },
      true,
    )
    expect(delta.hasOlder).toBe(true)
    expect(delta.result.hasOlder).toBe(true)
    const remounted = nextHistoryState(
      delta.result,
      { ...OPEN_RESULT_BASE, history: [{ seq: 203, type: 'assistant/message' }] },
      true,
    )
    expect(remounted.result.hasOlder).toBe(true)
    const resetWithOlder = nextHistoryState(
      delta.result,
      {
        ...OPEN_RESULT_BASE,
        reset: true,
        hasOlder: true,
        history: [{ seq: 10, type: 'user/message' }],
      },
      true,
    )
    expect(resetWithOlder.hasOlder).toBe(true)
    const resetWithout = nextHistoryState(
      resetWithOlder.result,
      { ...OPEN_RESULT_BASE, reset: true, history: [{ seq: 1, type: 'user/message' }] },
      true,
    )
    expect(resetWithout.hasOlder).toBe(false)
    expect(resetWithout.result.hasOlder).toBeUndefined()
  })

  it('rejects an older-page response after unmount, invalidation or a changed baseline', () => {
    expect(canApplyOlderPage(true, true, 10, 10)).toBe(true)
    expect(canApplyOlderPage(false, true, 10, 10)).toBe(false)
    expect(canApplyOlderPage(true, false, 10, 10)).toBe(false)
    expect(canApplyOlderPage(true, true, 10, 9)).toBe(false)
  })

  it('does not let an older request clear the loading state of a newer page request', () => {
    const guard = createLatestRequestGuard()
    const first = guard.begin()
    guard.invalidate()
    const second = guard.begin()
    expect(shouldClearOlderLoading(true, guard.isCurrent(first))).toBe(false)
    expect(shouldClearOlderLoading(true, guard.isCurrent(second))).toBe(true)
  })
})
