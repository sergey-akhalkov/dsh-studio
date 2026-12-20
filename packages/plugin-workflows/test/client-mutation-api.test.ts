import { afterEach, describe, expect, it, vi } from 'vitest'
import { EN } from '../src/client/locale.ts'
import {
  fetchMutationReceipt,
  fetchMutationReceipts,
  mutationReceiptsUrl,
  mutationReceiptUrl,
} from '../src/client/mutation-client.ts'
import { createWorkflowRoutes, MUTATION_RECEIPTS_ROUTE } from '../src/host/api.ts'
import { WorkflowMutationQueue } from '../src/host/mutation-receipts.ts'
import {
  parseMutationReceipt,
  projectMutationStatus,
  type WorkflowsMutationReceiptView,
} from '../src/host/mutation-status.ts'
import { call, elements, loadClientModules, text } from './client-harness.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

function receipt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    requestId: 'req-1',
    operation: 'start',
    status: 'submitted',
    durable: false,
    phase: 'queued',
    ...overrides,
  }
}

function projectionOf(
  value: Record<string, unknown>,
  clock?: { readonly startedAt?: number; readonly now?: number },
) {
  const parsed = parseMutationReceipt(value)
  if (parsed === undefined) throw new Error('the fixture receipt did not parse')
  return projectMutationStatus(parsed, clock)
}

function stubFetch(response: Response): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('mutation receipt client API', () => {
  it('builds the session-scoped lookup URL with an encoded request identity', () => {
    expect(mutationReceiptUrl('session 1', 'req:1')).toBe(
      '/api/workflows/mutation-receipts?session=session+1&requestId=req%3A1',
    )
    expect(mutationReceiptsUrl('session 1')).toBe(
      '/api/workflows/mutation-receipts?session=session+1',
    )
  })

  it('returns the parsed receipt and projects pending phases truthfully', async () => {
    const fetchMock = stubFetch(
      Response.json({
        session: 's1',
        receipt: receipt({
          status: 'accepted',
          durable: true,
          phase: 'preparing-inputs',
          runId: 'run-1',
          stepId: 'review',
        }),
      }),
    )
    const value = await fetchMutationReceipt('s1', 'req-1')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/workflows/mutation-receipts?session=s1&requestId=req-1',
      { headers: { accept: 'application/json' } },
    )
    expect(value).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'preparing-inputs',
      runId: 'run-1',
      stepId: 'review',
    })
    expect(
      projectMutationStatus(value as WorkflowsMutationReceiptView, {
        startedAt: 1_000,
        now: 4_000,
      }),
    ).toMatchObject({
      pending: true,
      terminal: false,
      durable: true,
      phase: 'preparing-inputs',
      waitingReasonKey: 'mutation.waiting.preparing-inputs',
      cancelAvailability: 'run',
      cancelAvailable: true,
      elapsedMs: 3_000,
    })
  })

  it('treats an unknown receipt as undefined and refuses failed or malformed responses', async () => {
    stubFetch(Response.json({ error: 'the mutation receipt is not known' }, { status: 404 }))
    await expect(fetchMutationReceipt('s1', 'req-gone')).resolves.toBeUndefined()

    stubFetch(Response.json({ error: 'the mutation receipt is malformed' }, { status: 500 }))
    await expect(fetchMutationReceipt('s1', 'req-1')).rejects.toThrow(
      'the mutation receipt is malformed',
    )

    stubFetch(Response.json({}, { status: 503 }))
    await expect(fetchMutationReceipt('s1', 'req-1')).rejects.toThrow('the request failed (503)')

    stubFetch(new Response('not json', { status: 502 }))
    await expect(fetchMutationReceipt('s1', 'req-1')).rejects.toThrow('the request failed (502)')

    stubFetch(
      Response.json({
        session: 's1',
        receipt: receipt({ durable: true }),
      }),
    )
    await expect(fetchMutationReceipt('s1', 'req-1')).rejects.toThrow(
      'the host returned an invalid mutation receipt',
    )

    stubFetch(Response.json({ session: 's1' }))
    await expect(fetchMutationReceipt('s1', 'req-1')).rejects.toThrow(
      'the host returned an invalid mutation receipt',
    )
  })

  it('fetches and parses the session receipt list with explicit empty and error results', async () => {
    const fetchMock = stubFetch(
      Response.json({
        session: 's1',
        receipts: [
          receipt(),
          receipt({
            requestId: 'req-2',
            status: 'accepted',
            durable: true,
            phase: 'running',
            runId: 'run-2',
          }),
        ],
      }),
    )
    const listed = await fetchMutationReceipts('s1')
    expect(fetchMock).toHaveBeenCalledWith('/api/workflows/mutation-receipts?session=s1', {
      headers: { accept: 'application/json' },
    })
    expect(listed.map((entry) => entry.requestId)).toEqual(['req-1', 'req-2'])
    expect(listed[1]).toMatchObject({
      status: 'accepted',
      durable: true,
      phase: 'running',
      runId: 'run-2',
    })

    stubFetch(Response.json({ session: 's1', receipts: [] }))
    await expect(fetchMutationReceipts('s1')).resolves.toEqual([])

    stubFetch(Response.json({ error: 'the receipt list failed' }, { status: 500 }))
    await expect(fetchMutationReceipts('s1')).rejects.toThrow('the receipt list failed')

    stubFetch(new Response('not json', { status: 502 }))
    await expect(fetchMutationReceipts('s1')).rejects.toThrow('the request failed (502)')

    stubFetch(Response.json({ session: 's1' }))
    await expect(fetchMutationReceipts('s1')).rejects.toThrow(
      'the host returned an invalid mutation receipt list',
    )

    stubFetch(Response.json({ session: 's1', receipts: [receipt({ durable: true })] }))
    await expect(fetchMutationReceipts('s1')).rejects.toThrow(
      'the host returned an invalid mutation receipt',
    )
  })

  it('round-trips the host route through the typed client and shared projection', async () => {
    const queue = new WorkflowMutationQueue()
    try {
      const scope = { workspace: '/ws/round-trip', session: 's1' }
      const enqueued = queue.enqueue({
        requestId: 'req-round-trip',
        scope,
        operation: 'start',
        fingerprint: 'start:round-trip',
        admit: async () => ({
          status: 'accepted',
          runId: 'run-round-trip',
          phase: 'preparing-inputs',
          stepId: 'review',
        }),
      })
      expect(enqueued.ok).toBe(true)
      const route = createWorkflowRoutes({
        agents: { get: (id) => (id === 's1' ? { session: { id } } : undefined) },
        workingDirectory: { get: () => scope.workspace },
        journal: { read: async () => ({ records: [] }) } as never,
        healthFor: () => ({}) as never,
        triggers: [],
        mutationReceiptFor: (lookupScope, requestId) => queue.receipt(lookupScope, requestId),
        mutationReceiptsFor: (lookupScope) => queue.list(lookupScope),
      }).find((candidate) => candidate.path === MUTATION_RECEIPTS_ROUTE)
      if (route === undefined) throw new Error('the mutation receipts route is missing')
      vi.stubGlobal('fetch', async (input: string | URL | Request) => {
        const href =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        return await route.fetch(new Request(`http://localhost${href}`))
      })
      await vi.waitFor(() => {
        expect(queue.receipt(scope, 'req-round-trip')?.status).toBe('accepted')
      })
      const value = await fetchMutationReceipt('s1', 'req-round-trip')
      expect(value).toMatchObject({
        ok: true,
        requestId: 'req-round-trip',
        operation: 'start',
        status: 'accepted',
        durable: true,
        phase: 'preparing-inputs',
        runId: 'run-round-trip',
        stepId: 'review',
      })
      const projection = projectMutationStatus(value as WorkflowsMutationReceiptView, {
        startedAt: 1_000,
        now: 2_500,
      })
      expect(projection).toMatchObject({
        pending: true,
        phase: 'preparing-inputs',
        waitingReasonKey: 'mutation.waiting.preparing-inputs',
        cancelAvailability: 'run',
        cancelAvailable: true,
        elapsedMs: 1_500,
      })
      await expect(fetchMutationReceipt('s1', 'req-missing')).resolves.toBeUndefined()
      const listed = await fetchMutationReceipts('s1')
      expect(listed).toMatchObject([
        {
          ok: true,
          requestId: 'req-round-trip',
          operation: 'start',
          status: 'accepted',
          durable: true,
          phase: 'preparing-inputs',
          runId: 'run-round-trip',
          stepId: 'review',
        },
      ])
    } finally {
      queue.stop('test complete')
    }
  })
})

describe('mutation status view', () => {
  const ui = loadClientModules(['mutation-status-view.tsx'])
  const translate = (key: string): string => EN[key] ?? key

  function render(value: Record<string, unknown>, clock?: { startedAt: number; now: number }) {
    const projection = projectionOf(value, clock)
    const tree = call(ui, 'MutationStatusView', { projection, t: translate })
    return {
      tree,
      root: elements(tree).find((element) => typeof element.props['data-mutation'] === 'string'),
    }
  }

  it('renders submitted/queued as pending, non-durable, with elapsed and request cancellation', () => {
    const { tree, root } = render(receipt(), { startedAt: 1_000, now: 5_000 })
    expect(root?.props).toMatchObject({
      'data-mutation': 'req-1',
      'data-operation': 'start',
      'data-status': 'submitted',
      'data-phase': 'queued',
      'data-durable': 'false',
      'data-pending': 'true',
      'data-cancel': 'request',
    })
    const body = text(tree)
    expect(body).toContain(EN['mutation.phase.queued'])
    expect(body).toContain(EN['mutation.waiting.admission'])
    expect(body).toContain(EN['mutation.cancel.request'])
    expect(body).toContain('4s')
    expect(elements(tree).find((element) => element.props['data-elapsed'] === '4s')).toBeDefined()
  })

  it('renders accepted preparation phases with waiting reason, run cancellation, and elapsed', () => {
    const { tree, root } = render(
      receipt({
        status: 'accepted',
        durable: true,
        phase: 'activating',
        runId: 'run-1',
      }),
      { startedAt: 1_000, now: 66_000 },
    )
    expect(root?.props).toMatchObject({
      'data-status': 'accepted',
      'data-phase': 'activating',
      'data-durable': 'true',
      'data-pending': 'true',
      'data-cancel': 'run',
    })
    const body = text(tree)
    expect(body).toContain(EN['mutation.phase.activating'])
    expect(body).toContain(EN['mutation.waiting.activation-confirmation'])
    expect(body).toContain(EN['mutation.cancel.run'])
    expect(body).toContain('1m 5s')
    expect(
      elements(tree).find(
        (element) => element.props['data-waiting'] === 'mutation.waiting.activation-confirmation',
      ),
    ).toBeDefined()
  })

  it('renders terminal failures and completions without waiting, elapsed, or cancellation', () => {
    const failed = render(
      receipt({
        ok: false,
        status: 'failed',
        phase: 'failed',
        reason: 'admission failed',
      }),
      { startedAt: 1_000, now: 8_000 },
    )
    expect(failed.root?.props).toMatchObject({
      'data-status': 'failed',
      'data-phase': 'failed',
      'data-durable': 'false',
      'data-pending': 'false',
      'data-cancel': 'none',
    })
    const failedText = text(failed.tree)
    expect(failedText).toContain(EN['mutation.phase.failed'])
    expect(failedText).toContain('admission failed')
    expect(failedText).toContain(EN['mutation.cancel.none'])
    expect(failedText).not.toContain(EN['mutation.waiting.reviewer'])
    expect(
      elements(failed.tree).find((element) => element.props['data-waiting'] !== undefined),
    ).toBeUndefined()
    expect(
      elements(failed.tree).find((element) => element.props['data-elapsed'] !== undefined),
    ).toBeUndefined()

    const completed = render(
      receipt({
        status: 'accepted',
        durable: true,
        phase: 'completed',
        runId: 'run-1',
      }),
      { startedAt: 1_000, now: 8_000 },
    )
    expect(completed.root?.props).toMatchObject({
      'data-status': 'accepted',
      'data-phase': 'completed',
      'data-durable': 'true',
      'data-pending': 'false',
      'data-cancel': 'none',
    })
    const completedText = text(completed.tree)
    expect(completedText).toContain(EN['mutation.phase.completed'])
    expect(completedText).toContain(EN['mutation.cancel.none'])
    expect(
      elements(completed.tree).find((element) => element.props['data-elapsed'] !== undefined),
    ).toBeUndefined()
  })
})
