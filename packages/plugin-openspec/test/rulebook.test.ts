import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { RULES_ROUTE, registerRulebookRoute } from '../src/host/index.ts'
import { buildReviewerSettingsView } from '../src/host/reviewers.ts'
import { buildOpenSpecRulebook } from '../src/host/rulebook.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const archiveGuidance = readFileSync(
  join(packageDir, 'assets', 'guidance', 'archive-guidance.md'),
  'utf8',
)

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
  it('shows the delivered Explore guidance and the delivery guidance on propose, update and apply', () => {
    const guidance = '## DSH Explore collaboration\nUse two independent drafts.'
    const rulebook = buildOpenSpecRulebook(guidance, status, archiveGuidance)
    expect(rulebook.runtime).toMatchObject({
      phase: 'ready',
      autoInstall: true,
      updateIntervalHours: 6,
      selection: { version: '2.4.2' },
    })
    expect(rulebook.workflows.map((workflow) => workflow.id)).toEqual([
      'explore',
      'propose',
      'update',
      'apply',
      'archive',
    ])
    const explore = rulebook.workflows.find((workflow) => workflow.id === 'explore')
    expect(explore?.custom).toBe(true)
    expect(explore?.draft).toBe('/openspec-explore ')
    expect(explore?.instructions).toBe(guidance)
    expect(explore?.notes.join('\n')).toContain('never modified')
    expect(explore?.notes.join('\n')).toContain('independently investigate and draft')
    expect(explore?.notes.join('\n')).toContain(
      'Options and prototypes are verified against actual contracts of the pinned/installed target version and allowed repositories before they are offered.',
    )
    expect(explore?.notes.join('\n')).toContain(
      'approved states/flows and decision are handed off to Propose/Update for tracked capture',
    )
    expect(explore?.notes.join('\n')).toContain('Explore writes no OpenSpec artifacts')
    expect(explore?.notes.join('\n')).toContain(
      'Accepting change creation loads openspec-propose and its complete planning workflow',
    )
    expect(explore?.notes.join('\n')).toContain('references/create-change.md is not terminal')
    const propose = rulebook.workflows.find((workflow) => workflow.id === 'propose')
    expect(propose?.custom).toBe(true)
    expect(propose?.instructions).toContain('delivery guidance')
    expect(propose?.instructions).toContain('bounded post-GREEN simplification before lane review')
    expect(propose?.instructions).toContain('change-scoped seam pass before conformance')
    expect(propose?.instructions).toContain(
      'verified feasibility of options and prototypes before user handoff',
    )
    expect(propose?.instructions).toContain(
      'independent feasibility checks against real contracts and allowed scope',
    )
    expect(propose?.instructions).toContain(
      'recording the tracked approved prototype reference before spec review',
    )
    expect(propose?.instructions).toContain(
      'verification of the tracked approved prototype reference',
    )
    expect(propose?.instructions).toContain(
      'final rendered/interaction comparison against the approved prototype',
    )
    expect(propose?.instructions).toContain('current target branch')
    expect(propose?.instructions).toContain('verifying no merge conflicts')
    expect(propose?.instructions).toContain('never merged by an agent')
    expect(propose?.instructions).toContain('plan-only PR after current spec-review PASS')
    expect(propose?.instructions).toContain('human owner merge before Apply')
    expect(propose?.instructions).toContain('agents never merge')
    expect(propose?.instructions).toContain('complete plan before any handoff or implementation')
    expect(propose?.instructions).toContain(
      'no plan handoff without current independent spec-review PASS',
    )
    expect(propose?.instructions).toContain('reviewer-neutral route and fallback')
    expect(propose?.instructions).toContain('unavailable draft-discussion rule')
    expect(propose?.instructions).toContain('reviews/delivery.json')
    expect(propose?.instructions).toContain('planPr open after the plan PR opens')
    expect(propose?.instructions).toContain('after owner merge and release verification')
    expect(propose?.instructions).toContain('/openspec-archive-change <name>')
    expect(propose?.instructions).toContain('third (archive) PR')
    expect(propose?.instructions).not.toContain('records-only')
    expect(propose?.instructions).not.toContain('human-owned')
    expect(propose?.instructions).not.toContain('Apply/Archive')
    expect(propose?.instructions).toContain('Done-Done requires archive in main')
    expect(propose?.instructions).toContain(
      "alpha releases under the project's documented release policy are optional internal test builds",
    )
    expect(propose?.instructions).toContain(
      'a verified RC release completes agent delivery and counts as delivery release',
    )
    expect(propose?.instructions).toContain(
      'owner-requested stable release, sync, archive and non-release direct pushes remain owner-owned',
    )
    expect(propose?.notes.join('\n')).toContain('delivery record reviews/delivery.json')
    expect(propose?.notes.join('\n')).toContain(
      'Host review gate withholds plan text and refuses implementation until current spec-review PASS',
    )
    expect(propose?.notes.join('\n')).toContain('A local motion-evidence path is not an attachment')
    const update = rulebook.workflows.find((workflow) => workflow.id === 'update')
    expect(update?.label).toBe('Update')
    expect(update?.skill).toBe('openspec-update-change')
    expect(update?.draft).toBe('/openspec-update-change <name>')
    expect(update?.custom).toBe(true)
    expect(update?.instructions).toContain('update-polish procedure')
    expect(update?.instructions).toContain('current loaded customizations')
    expect(update?.instructions).toContain('met, missing, stale, not applicable or unresolved')
    expect(update?.instructions).not.toContain('not applicable or blocked')
    expect(update?.instructions).toContain('polishes planning artifacts one at a time')
    expect(update?.instructions).toContain('already-approved tracked reference')
    expect(update?.instructions).toContain('never edits code')
    expect(update?.instructions).toContain('fresh independent spec review')
    expect(update?.notes.join('\n')).toContain(
      'after the delivery guidance and reviewer routing and before the adapter note',
    )
    expect(update?.notes.join('\n')).toContain(
      'current loaded customizations rather than a duplicated policy list',
    )
    expect(update?.notes.join('\n')).toContain('no panel button for Update')
    expect(update?.notes.join('\n')).toContain('enter /openspec-update-change <name> in chat')
    expect(update?.notes.join('\n')).toContain(
      'accepted spec resolves to its related active change without editing accepted specs',
    )
    expect(update?.notes.join('\n')).toContain('plan-only')
    expect(update?.notes.join('\n')).toContain('recorded for Apply or a verification pass')
    const apply = rulebook.workflows.find((workflow) => workflow.id === 'apply')
    expect(apply?.custom).toBe(true)
    expect(apply?.instructions).toContain('delivery guidance')
    expect(apply?.instructions).toContain('bounded post-GREEN simplification before lane review')
    expect(apply?.instructions).toContain('change-scoped seam pass before conformance')
    expect(apply?.instructions).toContain(
      'final rendered/interaction comparison against the approved prototype',
    )
    expect(apply?.instructions).toContain('never merged by an agent')
    expect(apply?.instructions).toContain('separate implementation PR after integration PASS')
    expect(apply?.instructions).toContain('human owner merge before Archive')
    expect(apply?.instructions).toContain('agents never merge')
    expect(apply?.instructions).toContain('current spec-review PASS before implementation')
    expect(apply?.instructions).toContain('reviewer-neutral route and fallback')
    expect(apply?.instructions).toContain('unavailable draft-discussion rule')
    expect(apply?.instructions).toContain(
      'Milestone Apply admission requires a valid reviews/delivery.json record',
    )
    expect(apply?.instructions).toContain('mergeCommit plan digest matches current plan inputs')
    expect(apply?.instructions).toContain('/openspec-archive-change <name>')
    expect(apply?.instructions).toContain('third archive PR')
    expect(apply?.instructions).not.toContain('records-only')
    expect(apply?.instructions).not.toContain('human-owned')
    expect(apply?.instructions).not.toContain('Apply/Archive')
    expect(apply?.instructions).toContain('never accept not-required release')
    expect(apply?.instructions).toContain('Done-Done requires archive in main')
    expect(apply?.instructions).toContain(
      "alpha releases under the project's documented release policy are optional internal test builds and do not count as delivery release",
    )
    expect(apply?.instructions).toContain(
      'a verified RC release completes agent delivery and counts as delivery release',
    )
    expect(apply?.instructions).toContain(
      'never merge, auto-merge, sync, archive or direct push except the project-authorized release-commit procedure',
    )
    for (const workflow of [propose, apply]) {
      expect(workflow?.instructions).toContain('recorded journey and three-variant selection')
      expect(workflow?.instructions).toContain(
        "Don't Make Me Think and pixel-perfect product consistency",
      )
      expect(workflow?.instructions).toContain('UI and journey audit in integration review')
      expect(workflow?.instructions).toContain('motion-evidence UX/UI audit, repair and re-record')
    }
    expect(apply?.notes.join('\n')).toContain(
      'If the platform base, allowed scope, approved prototype reference or approved UX changes, update the plan and its review instead of applying stale feasibility assumptions.',
    )
    for (const workflow of rulebook.workflows.filter((entry) => entry.id === 'archive')) {
      expect(workflow.custom).toBe(true)
      expect(workflow.skill).toBe('openspec-archive-change')
      expect(workflow.draft).toBe('/openspec-archive-change <name>')
      expect(workflow.instructions).toBe(archiveGuidance.trim())
      expect(workflow.notes.join(' ')).toContain('Preflight')
      expect(workflow.notes.join(' ')).toContain('evidence-backed')
      expect(workflow.notes.join(' ')).toContain('archive PR')
      expect(workflow.notes.join(' ')).toContain('owner-only merge')
    }
    expect(apply?.notes.join(' ')).toContain(
      'does not mutate project files or call an archive route',
    )
    expect(apply?.notes.join('\n')).toContain(
      'Host review gate refuses managed implementation writes without current spec-review PASS',
    )
    expect(apply?.notes.join('\n')).toContain('A local motion-evidence path is not an attachment')
    expect(apply?.notes.join('\n')).toContain('milestone Apply gate requires a merged plan PR')
    expect(apply?.notes.join('\n')).toContain(
      'preflight verifies the merged implementation, release and evidence-backed closeout tasks',
    )
    expect(propose?.notes.join(' ')).toContain('three-PR')
    expect(apply?.notes.join(' ')).toContain('only inserts')
  })

  it('includes the additive Host-backed reviewer view in the rulebook', () => {
    const reviewers = buildReviewerSettingsView(
      { spec: 'claude', lane: 'codex', integration: 'subagent' },
      (tool) => tool === 'subagent_codex' || tool === 'subagent',
    )
    const rulebook = buildOpenSpecRulebook(
      '## Policy\nManaged guidance.',
      status,
      archiveGuidance,
      reviewers,
    )
    expect(rulebook.reviewers).toMatchObject({
      status: 'ready',
      available: ['codex', 'subagent'],
    })
    expect(rulebook.reviewers?.routes.spec).toMatchObject({
      preferred: 'claude',
      effective: 'codex',
      fallback: true,
    })
    expect(rulebook.reviewers?.routes.integration).toMatchObject({
      preferred: 'subagent',
      effective: 'subagent',
      fallback: false,
    })
    expect(rulebook.workflows.map((workflow) => workflow.id)).toEqual([
      'explore',
      'propose',
      'update',
      'apply',
      'archive',
    ])
    expect(
      rulebook.workflows.find((workflow) => workflow.id === 'propose')?.notes.join(' '),
    ).toContain('reviewer tools and fallback order')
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
        if (name === 'tools') {
          return { get: (tool: string) => (tool === 'subagent_codex' ? {} : undefined) }
        }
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
    registerRulebookRoute(
      ctx as never,
      runtime as never,
      '## Policy\nManaged guidance.',
      () => ({
        spec: 'claude',
        lane: 'codex',
        integration: 'subagent',
      }),
      archiveGuidance,
    )
    const route = routes.get(RULES_ROUTE)
    if (route === undefined) throw new Error('rulebook route was not registered')
    const response = await route.fetch(new Request(`http://localhost${RULES_ROUTE}`))
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      workflows: Array<{ id: string; instructions: string; notes: string[] }>
      reviewers: {
        status: string
        available: string[]
        routes: Record<string, { preferred: string; effective: string | null; fallback: boolean }>
      }
    }
    expect('policyRevision' in body).toBe(false)
    expect('sync' in body).toBe(false)
    expect(body.workflows.find((workflow) => workflow.id === 'explore')?.instructions).toContain(
      'Managed guidance.',
    )
    expect(body.workflows.find((workflow) => workflow.id === 'archive')?.instructions).toBe(
      archiveGuidance.trim(),
    )
    expect(body.reviewers.status).toBe('ready')
    expect(body.reviewers.available).toEqual(['codex'])
    expect(body.reviewers.routes.spec).toMatchObject({
      preferred: 'claude',
      effective: 'codex',
      fallback: true,
    })
    expect(acquire).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('reports native Subagent available through its registered spawn provider', async () => {
    const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
    const runtime = {
      acquire: vi.fn(),
      refresh: vi.fn(),
      status: () => status,
      onChange: () => () => {},
    }
    const ctx = {
      get(name: string) {
        if (name === 'tools') {
          return { get: (tool: string) => (tool === 'subagent_codex' ? {} : undefined) }
        }
        if (name === 'subagents') {
          return { getProvider: (provider: string) => (provider === 'spawn' ? {} : undefined) }
        }
        if (name === 'connection') {
          return {
            fetch: {
              register(route: { path: string }) {
                routes.set(route.path, route as never)
                return () => routes.delete(route.path)
              },
            },
          }
        }
        return undefined
      },
      effect(callback: () => () => void) {
        return callback()
      },
    }
    registerRulebookRoute(ctx as never, runtime as never, '## Policy\nManaged guidance.')
    const route = routes.get(RULES_ROUTE)
    if (route === undefined) throw new Error('rulebook route was not registered')
    const body = (await (
      await route.fetch(new Request(`http://localhost${RULES_ROUTE}`))
    ).json()) as { reviewers: { status: string; available: string[] } }
    expect(body.reviewers.status).toBe('ready')
    expect(body.reviewers.available).toEqual(['codex', 'subagent'])
  })

  it('does not treat registered Codex or Claude providers as substitutes for their tools', async () => {
    for (const providerName of ['codex', 'claude-code']) {
      const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
      const runtime = {
        acquire: vi.fn(),
        refresh: vi.fn(),
        status: () => status,
        onChange: () => () => {},
      }
      const ctx = {
        get(name: string) {
          if (name === 'tools') return { get: () => undefined }
          if (name === 'subagents') {
            return {
              getProvider: (provider: string) => (provider === providerName ? {} : undefined),
            }
          }
          if (name === 'connection') {
            return {
              fetch: {
                register(route: { path: string }) {
                  routes.set(route.path, route as never)
                  return () => routes.delete(route.path)
                },
              },
            }
          }
          return undefined
        },
        effect(callback: () => () => void) {
          return callback()
        },
      }
      registerRulebookRoute(ctx as never, runtime as never, '## Policy\nManaged guidance.')
      const route = routes.get(RULES_ROUTE)
      if (route === undefined) throw new Error('rulebook route was not registered')
      const body = (await (
        await route.fetch(new Request(`http://localhost${RULES_ROUTE}`))
      ).json()) as { reviewers: { status: string; available: string[] } }
      expect(body.reviewers).toMatchObject({ status: 'ready', available: [] })
    }
  })

  it('reports unavailable reviewer availability when the tools registry cannot be read', async () => {
    const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
    const runtime = {
      acquire: vi.fn(),
      refresh: vi.fn(),
      status: () => status,
      onChange: () => () => {},
    }
    const ctx = {
      get(name: string) {
        if (name === 'connection') {
          return {
            fetch: {
              register(route: { path: string }) {
                routes.set(route.path, route as never)
                return () => routes.delete(route.path)
              },
            },
          }
        }
        if (name === 'tools') return undefined
        return undefined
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
      workflows: unknown[]
      reviewers: {
        status: string
        available: string[]
        routes: Record<string, { effective: string | null }>
      }
    }
    expect(body.workflows).toHaveLength(5)
    expect(body.reviewers).toMatchObject({
      status: 'unavailable',
      available: [],
      routes: {
        spec: { effective: null },
        lane: { effective: null },
        integration: { effective: null },
      },
    })
    expect(runtime.acquire).not.toHaveBeenCalled()
    expect(runtime.refresh).not.toHaveBeenCalled()
  })

  it('reports unavailable reviewer availability when reading the tools registry throws', async () => {
    const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
    const runtime = {
      acquire: vi.fn(),
      refresh: vi.fn(),
      status: () => status,
      onChange: () => () => {},
    }
    const ctx = {
      get(name: string) {
        if (name === 'tools') throw new Error('not injected')
        if (name === 'connection') {
          return {
            fetch: {
              register(route: { path: string }) {
                routes.set(route.path, route as never)
                return () => routes.delete(route.path)
              },
            },
          }
        }
        return undefined
      },
      effect(callback: () => () => void) {
        return callback()
      },
    }
    registerRulebookRoute(ctx as never, runtime as never, '## Policy\nManaged guidance.')
    const route = routes.get(RULES_ROUTE)
    if (route === undefined) throw new Error('rulebook route was not registered')
    const body = (await (
      await route.fetch(new Request(`http://localhost${RULES_ROUTE}`))
    ).json()) as { reviewers: { status: string } }
    expect(body.reviewers.status).toBe('unavailable')
  })

  it('keeps the rulebook response when reading registered tools throws', async () => {
    for (const tools of [
      {
        get() {
          throw new Error('registry read failed')
        },
      },
      {
        getAll() {
          throw new Error('registry read failed')
        },
      },
    ]) {
      const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
      const runtime = {
        acquire: vi.fn(),
        refresh: vi.fn(),
        status: () => status,
        onChange: () => () => {},
      }
      const ctx = {
        get(name: string) {
          if (name === 'tools') return tools
          if (name === 'connection') {
            return {
              fetch: {
                register(route: { path: string }) {
                  routes.set(route.path, route as never)
                  return () => routes.delete(route.path)
                },
              },
            }
          }
          return undefined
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
        runtime: unknown
        workflows: unknown[]
        reviewers: { status: string; available: string[] }
      }
      expect(body.runtime).not.toBeNull()
      expect(body.workflows).toHaveLength(5)
      expect(body.reviewers).toMatchObject({ status: 'unavailable', available: [] })
      expect(runtime.acquire).not.toHaveBeenCalled()
      expect(runtime.refresh).not.toHaveBeenCalled()
    }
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

  it('reports unavailable archive guidance as an error instead of a fallback', async () => {
    expect(() => buildOpenSpecRulebook('## Policy\nManaged guidance.', status, null)).toThrow(
      /archive guidance/u,
    )
    expect(() => buildOpenSpecRulebook('## Policy\nManaged guidance.', status, '  ')).toThrow(
      /archive guidance/u,
    )
    const routes = new Map<string, { fetch(request: Request): Promise<Response> }>()
    const runtime = {
      acquire: vi.fn(),
      refresh: vi.fn(),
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
    registerRulebookRoute(
      ctx as never,
      runtime as never,
      '## Policy\nManaged guidance.',
      () => ({}),
      null,
    )
    const route = routes.get(RULES_ROUTE)
    if (route === undefined) throw new Error('rulebook route was not registered')
    const response = await route.fetch(new Request(`http://localhost${RULES_ROUTE}`))
    expect(response.status).toBe(503)
    const body = (await response.json()) as { error: string }
    expect(body.error).toContain('archive guidance')
    expect(runtime.acquire).not.toHaveBeenCalled()
    expect(runtime.refresh).not.toHaveBeenCalled()
  })
})
