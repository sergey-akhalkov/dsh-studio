import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CAPABILITIES,
  markerFor,
  markerOf,
  type ProviderCapabilities,
  revisionOf,
  withMarker,
} from '../../../lib/provider-contract.js'
import { fetchTransport } from '../../../lib/provider-http.js'
import { INTENT_LABELS } from '../../../lib/workflow-types.js'

describe('provider contract', () => {
  it('has stable markers and extracts only the exact marker id', () => {
    const marker = markerFor('work-item/op:1')
    expect(marker).toBe('<!-- dsh-openspec-issues:work-item/op:1 -->')
    expect(markerOf(`body\n\n${marker}\n`)).toBe('work-item/op:1')
    expect(markerOf('body without a marker')).toBeUndefined()
    expect(withMarker('summary', marker)).toContain('summary')
    expect(withMarker('summary', marker)).toContain(marker)
  })

  it('builds content revisions independent of observation time', () => {
    const first = revisionOf('comment-1', 'same body', '2027-01-01T00:00:00Z')
    const second = revisionOf('comment-1', 'same body', '2027-01-01T00:00:00Z')
    const edited = revisionOf('comment-1', 'changed body', '2027-01-01T00:00:00Z')
    expect(first).toBe(second)
    expect(first).not.toBe(edited)
    expect(first).not.toContain('same body')
  })

  it('includes normalized review state and thread identity in revisions', () => {
    const base = revisionOf('comment-1', 'same body', '2027-01-01T00:00:00Z')
    const state = revisionOf(
      'comment-1',
      'same body',
      '2027-01-01T00:00:00Z',
      JSON.stringify(['review-comment', 'CHANGES_REQUESTED', 'PRRT_1', '', false]),
    )
    const approved = revisionOf(
      'comment-1',
      'same body',
      '2027-01-01T00:00:00Z',
      JSON.stringify(['review-comment', 'APPROVED', 'PRRT_1', '', false]),
    )
    const moved = revisionOf(
      'comment-1',
      'same body',
      '2027-01-01T00:00:00Z',
      JSON.stringify(['review-comment', 'CHANGES_REQUESTED', 'PRRT_2', '', false]),
    )
    expect(state).not.toBe(base)
    expect(approved).not.toBe(state)
    expect(moved).not.toBe(state)
  })

  it('bounds fetch transport calls with a timeout and honors external aborts', async () => {
    let timedOut = false
    const hangingFetch = ((_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          reject(new Error('aborted'))
          return
        }
        signal?.addEventListener(
          'abort',
          () => {
            timedOut = true
            reject(new Error('aborted'))
          },
          { once: true },
        )
      })) as typeof fetch
    const timeoutTransport = fetchTransport({ timeoutMs: 5, fetch: hangingFetch })
    await expect(
      timeoutTransport({ method: 'GET', url: 'https://example.invalid' }),
    ).rejects.toThrow('aborted')
    expect(timedOut).toBe(true)

    let externalAborted = false
    const externalFetch = ((
      _input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          externalAborted = true
          reject(new Error('aborted'))
          return
        }
        signal?.addEventListener(
          'abort',
          () => {
            externalAborted = true
            reject(new Error('aborted'))
          },
          { once: true },
        )
      })) as typeof fetch
    const externalTransport = fetchTransport({ timeoutMs: 1000, fetch: externalFetch })
    const controller = new AbortController()
    controller.abort()
    await expect(
      externalTransport({
        method: 'GET',
        url: 'https://example.invalid',
        signal: controller.signal,
      }),
    ).rejects.toThrow('aborted')
    expect(externalAborted).toBe(true)
  })

  it('parses JSON and preserves response headers through the fetch transport', async () => {
    const transport = fetchTransport({
      fetch: (async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { ETag: '"v1"' },
        })) as typeof fetch,
    })
    await expect(
      transport({ method: 'GET', url: 'https://example.invalid' }),
    ).resolves.toMatchObject({ status: 200, body: { ok: true }, headers: { etag: '"v1"' } })
  })

  it('declares HTML capability off unless a provider can publish and read it back', () => {
    const defaults: ProviderCapabilities = { ...DEFAULT_CAPABILITIES }
    expect(defaults.issueComments).toBe(true)
    expect(defaults.labels).toBe(true)
    expect(defaults.labelEvents).toBe(true)
    expect(defaults.pullRequests).toBe(true)
    expect(defaults.htmlArtifacts).toBe(false)
    expect(defaults.threadedReplies).toBe(false)
  })

  it('keeps phase intent labels distinct from review and done labels', () => {
    expect(Object.values(INTENT_LABELS)).toEqual([
      'openspec-explore',
      'openspec-propose',
      'openspec-apply',
      'openspec-archive',
    ])
  })
})
