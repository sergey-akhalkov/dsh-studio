import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type DependenciesStatusPayload,
  decodeStatusPayload,
  fetchStatus,
  STATUS_PATH,
  type StatusRequester,
} from '../../src/client/status.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

function payload(): DependenciesStatusPayload {
  return {
    placement: {
      status: 'configured',
      mode: 'cluster',
      previouslyConfigured: true,
      confirmationRequired: false,
      confirmationId: null,
      providerAvailable: true,
      reason: null,
    },
    frequency: 'weekly',
    nextRunAt: '2027-01-04T06:00:00.000Z',
    repositories: [
      {
        id: 'repo-1',
        workspaceId: 'ws-1',
        title: 'dsh-setup',
        path: winPath('D', '\\sa-gh\\dsh-setup'),
        isGit: true,
        selected: true,
      },
      {
        id: 'repo-2',
        workspaceId: 'ws-2',
        title: 'Notes',
        path: winPath('D', '\\notes'),
        isGit: false,
        selected: false,
      },
    ],
    escalations: [
      {
        key: 'repo-1:2026-12-28T06:00:00.000Z',
        occurrenceAt: '2026-12-28T06:00:00.000Z',
        repository: 'dsh-setup',
        cause: 'no-active-leader',
        status: 'pending',
        url: null,
      },
      {
        key: 'repo-1:2026-12-21T06:00:00.000Z',
        occurrenceAt: '2026-12-21T06:00:00.000Z',
        repository: 'dsh-setup',
        cause: 'runtime crash',
        status: 'published',
        url: 'https://forge.example/dsh-studio/issues/7',
      },
    ],
  }
}

function response(value: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => value }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Dependencies status client', () => {
  it('decodes the full Host payload and tolerates nulls', () => {
    expect(decodeStatusPayload(payload())).toEqual(payload())
    const minimal = {
      ...payload(),
      nextRunAt: null,
      placement: { ...payload().placement, confirmationId: 'conf-1', reason: 'removed' },
      escalations: [],
    }
    expect(decodeStatusPayload(minimal)).toEqual(minimal)
  })

  it('fetches the relative Host status route with JSON accept', async () => {
    const requester = vi.fn<StatusRequester>(async () => response(payload()))
    await expect(fetchStatus(requester)).resolves.toEqual(payload())
    expect(requester).toHaveBeenCalledTimes(1)
    expect(requester).toHaveBeenCalledWith(STATUS_PATH, {
      headers: { accept: 'application/json' },
    })
    expect(STATUS_PATH).toBe('api/plugins/dsh-studio-dependencies/status')

    const fetchMock = vi.fn(async () => response(payload()))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchStatus()).resolves.toEqual(payload())
    expect(fetchMock).toHaveBeenCalledWith(STATUS_PATH, {
      headers: { accept: 'application/json' },
    })
  })

  it('rejects non-OK responses with the HTTP status', async () => {
    const requester = vi.fn<StatusRequester>(async () => response({}, false, 503))
    await expect(fetchStatus(requester)).rejects.toThrow('HTTP 503')
  })

  it('rejects malformed payloads instead of rendering unknown shapes', () => {
    const cases: unknown[] = [
      null,
      [],
      {},
      { ...payload(), placement: undefined },
      { ...payload(), frequency: 'hourly' },
      { ...payload(), nextRunAt: 12 },
      { ...payload(), repositories: 'nope' },
      { ...payload(), escalations: {} },
      {
        ...payload(),
        placement: { ...payload().placement, status: 'removed' },
      },
      {
        ...payload(),
        placement: { ...payload().placement, mode: 'local' },
      },
      {
        ...payload(),
        placement: { ...payload().placement, previouslyConfigured: 'yes' },
      },
      {
        ...payload(),
        placement: { ...payload().placement, confirmationId: 3 },
      },
      {
        ...payload(),
        repositories: [{ ...payload().repositories[0], isGit: 'true' }],
      },
      {
        ...payload(),
        repositories: [{ ...payload().repositories[0], id: 3 }],
      },
      {
        ...payload(),
        escalations: [{ ...payload().escalations[0], status: 'done' }],
      },
      {
        ...payload(),
        escalations: [{ ...payload().escalations[0], url: 5 }],
      },
    ]
    for (const value of cases) {
      expect(() => decodeStatusPayload(value), JSON.stringify(value)).toThrow(
        /Invalid dependencies status/,
      )
    }
  })
})
