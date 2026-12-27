import { describe, expect, it } from 'vitest'
import { observeWorkflowAvailability } from '../src/host/workflows.ts'

function context(
  registry:
    | {
        readonly snapshot: (options: { readonly cwd: string }) => Promise<{
          readonly skills: ReadonlyArray<{
            readonly name: string
            readonly source: string
            readonly provider: string
          }>
          readonly complete: boolean
        }>
        readonly get?: (
          name: string,
          options: { readonly cwd: string },
        ) => Promise<{ readonly metadata?: Readonly<Record<string, unknown>> } | undefined>
      }
    | undefined,
): unknown {
  return { get: (name: string) => (name === 'skills' ? registry : undefined) }
}

const summaries = [
  { name: 'openspec-explore', source: 'project-agents', provider: 'filesystem' },
  { name: 'openspec-propose', source: 'project-agents', provider: 'filesystem' },
  { name: 'openspec-apply-change', source: 'project-agents', provider: 'filesystem' },
] as const

describe('official workflow availability', () => {
  it('recognizes OpenSpec-generated skills by frontmatter metadata despite their local source', async () => {
    const ready = context({
      snapshot: async () => ({ skills: summaries, complete: true }),
      get: async (name) => ({
        metadata: {
          author: 'openspec',
          name,
        },
      }),
    })
    const result = await observeWorkflowAvailability(ready as never, '/opt/project')
    expect(result.complete).toBe(true)
    expect(result.workflows).toMatchObject({
      explore: { state: 'available', skill: 'openspec-explore', source: 'project-agents' },
      propose: { state: 'available', skill: 'openspec-propose' },
      applyChange: { state: 'available', skill: 'openspec-apply-change' },
    })
  })

  it('reports a local winner without OpenSpec provenance as an override and absent names as missing', async () => {
    const result = await observeWorkflowAvailability(
      context({
        snapshot: async () => ({
          skills: [
            summaries[0],
            { name: 'openspec-propose', source: 'user-dsh', provider: 'filesystem' },
          ],
          complete: true,
        }),
        get: async (name) =>
          name === 'openspec-explore'
            ? { metadata: { author: 'openspec' } }
            : { metadata: { author: 'local-team' } },
      }) as never,
      '/opt/project',
    )
    expect(result.workflows.explore.state).toBe('available')
    expect(result.workflows.propose).toMatchObject({
      state: 'overridden',
      source: 'user-dsh',
      provider: 'filesystem',
    })
    expect(result.workflows.applyChange).toEqual({
      state: 'missing',
      skill: 'openspec-apply-change',
    })
  })

  it('falls back to source and provider when definitions cannot be loaded', async () => {
    const result = await observeWorkflowAvailability(
      context({
        snapshot: async () => ({
          skills: [
            summaries[0],
            { name: 'openspec-propose', source: 'custom', provider: 'openspec' },
            { name: 'openspec-apply-change', source: 'user-dsh', provider: 'filesystem' },
          ],
          complete: false,
        }),
        get: async () => {
          throw new Error('definition unavailable')
        },
      }) as never,
      '/opt/project',
    )
    expect(result.complete).toBe(false)
    expect(result.workflows.explore.state).toBe('overridden')
    expect(result.workflows.propose.state).toBe('available')
    expect(result.workflows.applyChange.state).toBe('overridden')
  })

  it('reports unknown when the registry is absent or its snapshot fails', async () => {
    const absent = await observeWorkflowAvailability(context(undefined) as never, '/opt/project')
    expect(absent.complete).toBe(false)
    expect(absent.workflows.explore.state).toBe('unknown')
    const failed = await observeWorkflowAvailability(
      context({
        snapshot: async () => {
          throw new Error('catalog unavailable')
        },
      }) as never,
      '/opt/project',
    )
    expect(failed.complete).toBe(false)
    expect(failed.workflows.applyChange.state).toBe('unknown')
  })
})
