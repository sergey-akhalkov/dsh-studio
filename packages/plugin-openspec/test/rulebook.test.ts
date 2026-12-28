import { describe, expect, it, vi } from 'vitest'
import { RULES_ROUTE, registerRulebookRoute } from '../src/host/index.ts'
import { buildOpenSpecRulebook } from '../src/host/rulebook.ts'

const status = {
  phase: 'ready' as const,
  selection: {
    executable: '/opt/openspec/openspec',
    version: '2.4.2',
    source: 'managed' as const,
    generation: 1,
  },
  cacheDir: '/opt/cache/dsh-studio/openspec',
  autoInstall: true,
  updateIntervalHours: 6,
  exposure: 'active' as const,
}

describe('OpenSpec rulebook', () => {
  it('shows the delivered Explore guidance and the delivery guidance on propose and apply', () => {
    const guidance = '## DSH Explore collaboration\nUse two independent drafts.'
    const rulebook = buildOpenSpecRulebook(guidance, status)
    expect(rulebook.runtime).toMatchObject({
      phase: 'ready',
      autoInstall: true,
      updateIntervalHours: 6,
      selection: { version: '2.4.2' },
    })
    expect(rulebook.workflows.map((workflow) => workflow.id)).toEqual([
      'explore',
      'propose',
      'apply',
      'archive',
    ])
    const explore = rulebook.workflows.find((workflow) => workflow.id === 'explore')
    expect(explore?.custom).toBe(true)
    expect(explore?.draft).toBe('/openspec-explore ')
    expect(explore?.instructions).toBe(guidance)
    expect(explore?.notes.join('\n')).toContain('never modified')
    expect(explore?.notes.join('\n')).toContain('independently investigate and draft')
    const propose = rulebook.workflows.find((workflow) => workflow.id === 'propose')
    expect(propose?.custom).toBe(true)
    expect(propose?.instructions).toContain('delivery guidance')
    expect(propose?.instructions).toContain('current target branch')
    expect(propose?.instructions).toContain('verifying no merge conflicts')
    expect(propose?.instructions).toContain('never merged by an agent')
    const apply = rulebook.workflows.find((workflow) => workflow.id === 'apply')
    expect(apply?.custom).toBe(true)
    expect(apply?.instructions).toContain('delivery guidance')
    expect(apply?.instructions).toContain('never merged by an agent')
    for (const workflow of rulebook.workflows.filter((entry) => entry.id === 'archive')) {
      expect(workflow.custom).toBe(false)
      expect(workflow.instructions).toContain('No plugin-owned instructions')
      expect(workflow.notes.join(' ')).toContain(
        'review records and whole-spec PASS are not required',
      )
    }
    expect(apply?.notes.join(' ')).toContain('does not consult review records or a whole-spec PASS')
  })

  it('serves the rulebook without acquiring or refreshing the runtime', async () => {
    const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
    const acquire = vi.fn()
    const refresh = vi.fn()
    const runtime = {
      acquire,
      refresh,
      status: () => status,
      onChange: () => () => {},
    }
    const ctx = {
      get(name: string) {
        if (name !== 'connection') return undefined
        return {
          fetch: {
            register(route: { path: string }) {
              routes.set(route.path, route as never)
              return () => routes.delete(route.path)
            },
          },
        }
      },
      effect(callback: () => () => void) {
        return callback()
      },
    }
    registerRulebookRoute(ctx as never, runtime as never, '## Policy\nManaged guidance.')
    const route = routes.get(RULES_ROUTE)
    if (route === undefined) throw new Error('rulebook route was not registered')
    const response = await route.fetch(new Request(`http://localhost${RULES_ROUTE}`))
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      workflows: Array<{ id: string; instructions: string }>
    }
    expect('policyRevision' in body).toBe(false)
    expect('sync' in body).toBe(false)
    expect(body.workflows.find((workflow) => workflow.id === 'explore')?.instructions).toContain(
      'Managed guidance.',
    )
    expect(acquire).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('does not throw when the connection service is unavailable', () => {
    expect(() =>
      registerRulebookRoute(
        { get: () => undefined } as never,
        { status: () => status } as never,
        '',
      ),
    ).not.toThrow()
  })
})
