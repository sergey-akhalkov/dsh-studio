import { describe, expect, it, vi } from 'vitest'
import {
  createWorkflowRoutes,
  type FetchRoute,
  MUTATION_RECEIPTS_ROUTE,
  type WorkflowApiServices,
} from '../src/host/api.ts'
import {
  WorkflowMutationQueue,
  type WorkflowsMutationAdmission,
  type WorkflowsMutationReceipt,
  type WorkflowsMutationScope,
} from '../src/host/mutation-receipts.ts'

const WORKSPACES = new Map([
  ['s1', '/ws/one'],
  ['s2', '/ws/one'],
  ['s3', '/ws/two'],
])

function servicesFor(overrides: Partial<WorkflowApiServices> = {}): WorkflowApiServices {
  return {
    agents: {
      get: (id) => (WORKSPACES.has(id) ? { session: { id } } : undefined),
    },
    workingDirectory: {
      get: (session) => WORKSPACES.get((session as { id: string }).id) ?? '/ws/one',
    },
    journal: { read: async () => ({ records: [] }) } as never,
    healthFor: () =>
      ({
        snapshot: () => ({ listenerCount: 1, journalWritable: true, triggerCount: 0 }),
        stateFor: () => 'healthy',
      }) as never,
    triggers: [],
    ...overrides,
  }
}

function routeOf(services: WorkflowApiServices): FetchRoute {
  const route = createWorkflowRoutes(services).find(
    (candidate) => candidate.path === MUTATION_RECEIPTS_ROUTE,
  )
  if (route === undefined) throw new Error('the mutation receipts route is missing')
  return route
}

function lookup(
  route: FetchRoute,
  query: Record<string, string>,
  method = 'GET',
): Promise<Response> {
  const url = new URL(`http://localhost${MUTATION_RECEIPTS_ROUTE}`)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  return route.fetch(new Request(url, { method }))
}

async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>
}

function queued(
  queue: WorkflowMutationQueue,
  scope: WorkflowsMutationScope,
  requestId: string,
  operation: 'start' | 'resume' | 'cancel' = 'start',
  admit: (signal: AbortSignal) => Promise<WorkflowsMutationAdmission> = async () => ({
    status: 'accepted',
    runId: 'run-accepted',
    phase: 'admitted',
  }),
): void {
  const result = queue.enqueue({
    requestId,
    scope,
    operation,
    fingerprint: `${operation}:${requestId}`,
    admit,
  })
  expect(result.ok).toBe(true)
}

describe('workflows mutation receipts API', () => {
  it('serves the submitted receipt and later accepted phases truthfully', async () => {
    const queue = new WorkflowMutationQueue()
    try {
      const scope = { workspace: '/ws/one', session: 's1' }
      let release: (admission: WorkflowsMutationAdmission) => void = () => undefined
      const admission = new Promise<WorkflowsMutationAdmission>((resolve) => {
        release = resolve
      })
      queued(queue, scope, 'req-live', 'start', async () => await admission)
      const route = routeOf(
        servicesFor({
          mutationReceiptFor: (lookupScope, requestId) => queue.receipt(lookupScope, requestId),
        }),
      )

      let response = await lookup(route, { session: 's1', requestId: 'req-live' })
      expect(response.status).toBe(200)
      expect(await bodyOf(response)).toEqual({
        session: 's1',
        receipt: {
          ok: true,
          requestId: 'req-live',
          operation: 'start',
          status: 'submitted',
          durable: false,
          phase: 'queued',
        },
      })

      release({
        status: 'accepted',
        runId: 'run-live',
        phase: 'preparing-inputs',
        stepId: 'review',
      })
      await vi.waitFor(() => {
        expect(queue.receipt(scope, 'req-live')?.status).toBe('accepted')
      })
      response = await lookup(route, { session: 's1', requestId: 'req-live' })
      expect(await bodyOf(response)).toEqual({
        session: 's1',
        receipt: {
          ok: true,
          requestId: 'req-live',
          operation: 'start',
          status: 'accepted',
          durable: true,
          phase: 'preparing-inputs',
          runId: 'run-live',
          stepId: 'review',
        },
      })

      expect(queue.progress(scope, 'req-live', 'snapshot-ready')).toBe(true)
      response = await lookup(route, { session: 's1', requestId: 'req-live' })
      expect((await bodyOf(response)).receipt).toMatchObject({
        status: 'accepted',
        durable: true,
        phase: 'snapshot-ready',
        runId: 'run-live',
      })

      expect(queue.progress(scope, 'req-live', 'completed')).toBe(true)
      response = await lookup(route, { session: 's1', requestId: 'req-live' })
      expect((await bodyOf(response)).receipt).toMatchObject({
        status: 'accepted',
        durable: true,
        phase: 'completed',
        runId: 'run-live',
      })
    } finally {
      queue.stop('test complete')
    }
  })

  it('reports cancelled and failed requests without claiming durability', async () => {
    const queue = new WorkflowMutationQueue()
    try {
      const scope = { workspace: '/ws/one', session: 's1' }
      queued(queue, scope, 'req-cancel', 'cancel', async () => await new Promise(() => {}))
      const cancelled = queue.cancelRequest(scope, 'req-cancel', 'operator cancelled')
      expect(cancelled?.status).toBe('cancelled')
      queued(queue, scope, 'req-fail', 'start', async () => ({
        status: 'failed',
        reason: 'authorization: Bearer super-secret-token',
      }))
      await vi.waitFor(() => {
        expect(queue.receipt(scope, 'req-fail')?.status).toBe('failed')
      })
      const route = routeOf(
        servicesFor({
          mutationReceiptFor: (lookupScope, requestId) => queue.receipt(lookupScope, requestId),
        }),
      )

      let response = await lookup(route, { session: 's1', requestId: 'req-cancel' })
      expect(response.status).toBe(200)
      expect((await bodyOf(response)).receipt).toEqual({
        ok: true,
        requestId: 'req-cancel',
        operation: 'cancel',
        status: 'cancelled',
        durable: false,
        phase: 'cancelled',
        reason: 'operator cancelled',
      })

      response = await lookup(route, { session: 's1', requestId: 'req-fail' })
      expect(response.status).toBe(200)
      const body = await bodyOf(response)
      expect(body.receipt).toEqual({
        ok: false,
        requestId: 'req-fail',
        operation: 'start',
        status: 'failed',
        durable: false,
        phase: 'failed',
        reason: '[REDACTED PAYLOAD]',
      })
      expect(JSON.stringify(body)).not.toContain('super-secret-token')
    } finally {
      queue.stop('test complete')
    }
  })

  it('isolates receipts by the live session workspace and session scope', async () => {
    const queue = new WorkflowMutationQueue()
    try {
      const one = { workspace: '/ws/one', session: 's1' }
      const two = { workspace: '/ws/two', session: 's3' }
      queued(queue, one, 'req-shared', 'start')
      queued(queue, two, 'req-shared', 'cancel')
      queued(queue, two, 'req-other', 'resume')
      await vi.waitFor(() => {
        expect(queue.receipt(one, 'req-shared')?.status).toBe('accepted')
        expect(queue.receipt(two, 'req-shared')?.status).toBe('accepted')
      })
      const route = routeOf(
        servicesFor({
          mutationReceiptFor: (lookupScope, requestId) => queue.receipt(lookupScope, requestId),
        }),
      )

      let response = await lookup(route, { session: 's1', requestId: 'req-shared' })
      expect(response.status).toBe(200)
      expect((await bodyOf(response)).receipt).toMatchObject({
        requestId: 'req-shared',
        operation: 'start',
      })
      response = await lookup(route, { session: 's3', requestId: 'req-shared' })
      expect(response.status).toBe(200)
      expect((await bodyOf(response)).receipt).toMatchObject({
        requestId: 'req-shared',
        operation: 'cancel',
      })
      // A request of another workspace/session is unknown in this scope.
      response = await lookup(route, { session: 's1', requestId: 'req-other' })
      expect(response.status).toBe(404)
      // Another session in the same workspace is still a different scope.
      response = await lookup(route, { session: 's2', requestId: 'req-other' })
      expect(response.status).toBe(404)
    } finally {
      queue.stop('test complete')
    }
  })

  it('validates session, workspace, requestId, and method', async () => {
    const scope = { workspace: '/ws/one', session: 's1' }
    const receipt: WorkflowsMutationReceipt = {
      ok: true,
      requestId: 'req-one',
      operation: 'start',
      status: 'submitted',
      durable: false,
      phase: 'queued',
    }
    const route = routeOf(
      servicesFor({
        mutationReceiptFor: (lookupScope, requestId) =>
          lookupScope.workspace === scope.workspace &&
          lookupScope.session === scope.session &&
          requestId === 'req-one'
            ? receipt
            : undefined,
      }),
    )
    let response = await lookup(route, {
      session: 's1',
      requestId: 'req-one',
      workspace: '/ws/one',
    })
    expect(response.status).toBe(200)
    response = await lookup(route, { session: 's1', requestId: 'req-one' })
    expect(response.status).toBe(200)
    response = await lookup(route, { requestId: 'req-one' })
    expect(response.status).toBe(400)
    response = await lookup(route, { session: 'unknown', requestId: 'req-one' })
    expect(response.status).toBe(400)
    response = await lookup(route, { session: 's1' })
    expect(response.status).toBe(400)
    for (const requestId of ['', 'bad id', '../escape', 'r'.repeat(201)]) {
      response = await lookup(route, { session: 's1', requestId })
      expect(response.status).toBe(400)
    }
    response = await lookup(route, { session: 's1', requestId: 'req-one', workspace: '/ws/two' })
    expect(response.status).toBe(400)
    expect(JSON.stringify(await bodyOf(response))).not.toContain('/ws/two')
    response = await lookup(route, { session: 's1', requestId: 'req-unknown' })
    expect(response.status).toBe(404)
    response = await lookup(route, { session: 's1', requestId: 'req-one' }, 'POST')
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET')
    // A host without the receipt provider reports the receipt as unknown.
    response = await lookup(routeOf(servicesFor()), { session: 's1', requestId: 'req-one' })
    expect(response.status).toBe(404)
  })

  it('whitelists, validates, and bounds the served receipt at the route boundary', async () => {
    const makeRoute = (receipt: unknown): FetchRoute =>
      routeOf(
        servicesFor({
          mutationReceiptFor: () => receipt as unknown as WorkflowsMutationReceipt | undefined,
        }),
      )
    const query = { session: 's1', requestId: 'req-one' }

    let response = await lookup(
      makeRoute({
        ok: true,
        requestId: 'req-one',
        operation: 'cancel',
        status: 'accepted',
        durable: true,
        phase: 'admitted',
        runId: 'run-one',
        reason: 'token=secret-value',
        workspace: '/ws/private',
        secret: 'leak',
      }),
      query,
    )
    expect(response.status).toBe(200)
    const body = await bodyOf(response)
    expect(body).toEqual({
      session: 's1',
      receipt: {
        ok: true,
        requestId: 'req-one',
        operation: 'cancel',
        status: 'accepted',
        durable: true,
        phase: 'admitted',
        runId: 'run-one',
        reason: '[REDACTED PAYLOAD]',
      },
    })
    expect(JSON.stringify(body)).not.toContain('/ws/private')
    expect(JSON.stringify(body)).not.toContain('secret-value')

    // A submitted receipt claiming durability is inconsistent and refused.
    response = await lookup(
      makeRoute({
        ok: true,
        requestId: 'req-one',
        operation: 'start',
        status: 'submitted',
        durable: true,
        phase: 'queued',
      }),
      query,
    )
    expect(response.status).toBe(500)
    response = await lookup(
      makeRoute({
        ok: false,
        requestId: 'req-one',
        operation: 'start',
        status: 'failed',
        durable: false,
        phase: 'failed',
        reason: 'r'.repeat(601),
      }),
      query,
    )
    expect(response.status).toBe(500)

    const throwing = routeOf(
      servicesFor({
        mutationReceiptFor: () => {
          throw new Error('x'.repeat(1000))
        },
      }),
    )
    response = await lookup(throwing, query)
    expect(response.status).toBe(500)
    const error = (await bodyOf(response)).error
    expect(typeof error).toBe('string')
    expect((error as string).length).toBeLessThanOrEqual(330)
  })
})
