import { describe, expect, it } from 'vitest'
import { managedExploreBlock } from '../src/host/explore-context.ts'
import { loadExploreContextGuidance } from '../src/host/explore-guidance.ts'

describe('managed Explore guidance asset', () => {
  const guidance = loadExploreContextGuidance()

  it('uses independent lead and Codex drafts from the user task without lead research', () => {
    expect(guidance).toContain('Two independent drafts')
    expect(guidance).toContain('same task the user gave')
    expect(guidance).toContain('Do not send your gathered facts')
    expect(guidance).toContain(
      'research conclusions, preferred options, rankings, analysis, or draft',
    )
    expect(guidance).toContain('While Codex works, do your own independent investigation')
    expect(guidance).toContain('Merge the drafts')
    expect(guidance).toContain('After both independent drafts exist')
    expect(guidance).toContain('Pure fact lookups and minor clarifications')
    expect(guidance).toContain('A substantive follow-up starts a fresh `subagent_codex` call')
    expect(guidance).toContain('Never continue through `send_message`')
    expect(guidance).not.toContain('facts-only pack')
    expect(guidance).not.toContain('Facts`, `Constraints`, and `Open questions')
  })

  it('keeps attribution, read-only boundaries, suspension, and reporting controls', () => {
    expect(guidance).toContain('complete usable Codex draft verbatim')
    expect(guidance).toContain('never attribute your merged synthesis or report to Codex')
    expect(guidance).toContain('read-only boundary forbidding implementation')
    expect(guidance).toContain('`stop explore collaboration`')
    expect(guidance).toContain('`stop change delegation`')
    expect(guidance).toContain('`normal mode`')
    expect(guidance).toContain('answer-me-with-html')
    expect(guidance).toContain('stop answer pages')
    expect(guidance).toContain('Do not start implementation during Explore')
    expect(guidance).toContain(
      'If Codex is unavailable, fails, times out, or returns no usable answer',
    )
  })

  it('wraps the same asset as the managed project block', () => {
    const block = managedExploreBlock(guidance)
    expect(
      block.startsWith('<!-- dsh-studio:openspec-explore:begin -->\npolicy-revision: 1\n\n'),
    ).toBe(true)
    expect(block).toContain(guidance)
    expect(block.endsWith('<!-- dsh-studio:openspec-explore:end -->')).toBe(true)
  })
})
