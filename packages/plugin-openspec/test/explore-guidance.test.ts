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
    expect(guidance).toContain(
      'Do not reference, quote, or summarize your earlier proposal, adopted ideas, or draft',
    )
    expect(guidance).not.toContain('facts-only pack')
    expect(guidance).not.toContain('Facts`, `Constraints`, and `Open questions')
  })

  it('keeps attribution, read-only boundaries, suspension, and reporting controls', () => {
    expect(guidance).toContain('complete usable Codex draft verbatim')
    expect(guidance).toContain('never attribute your merged synthesis or report to Codex')
    expect(guidance).toContain('read-only boundary forbidding implementation')
    expect(guidance).toContain('grants no implementation or review approval')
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

  it('contains the optional report, prototype, confinement, verification, and reuse rules', () => {
    expect(guidance).toContain('compatible `answer-me-with-html` policy')
    expect(guidance).toContain('offline, workspace-confined, bounded-prototype policy')
    expect(guidance).toContain("After inspecting the project's existing components and tokens")
    expect(guidance).toContain('at most one clearly labelled illustrative prototype')
    expect(guidance).toContain('scoped animated transitions')
    expect(guidance).toContain('checking paths against escaping symlinks')
    expect(guidance).toContain('`<workspace>/.tmp/answers/<slug>.md`')
    expect(guidance).toContain('`<workspace>/.tmp/answers/.am`')
    expect(guidance).toContain('update checks disabled')
    expect(guidance).toContain('AM_NO_UPDATE_CHECK=1')
    expect(guidance).toContain('Node.js 20 or newer')
    expect(guidance).toContain('draft passed by path')
    expect(guidance).toContain('hidden `#am-source` element')
    expect(guidance).toContain('prototype scratch file, screenshot, verification script')
    expect(guidance).toContain('never write them to OS temp directories')
    expect(guidance).toContain('`--no-open`')
    expect(guidance).toContain(
      'Prototype-authored scripts, event handlers, external resources, network requests, persistence, and real actions are forbidden',
    )
    expect(guidance).toContain('Do not start implementation during Explore')
    expect(guidance).toContain(
      'check opening, readability, visual fidelity, clipping, overlap, every demonstrated state, and the return path',
    )
    expect(guidance).toContain('prefer a verified static storyboard')
    expect(guidance).toContain('Rendering success alone is not visual acceptance')
    expect(guidance).toContain('Update the same draft and report paths')
    expect(guidance).toContain('distinct slugs for separate investigations')
    expect(guidance).toContain(
      'Stage replacement output so a failed render preserves the earlier report',
    )
    expect(guidance).toContain('Never present an old report as the current result')
  })
})
