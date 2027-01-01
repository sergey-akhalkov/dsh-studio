import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CAPABILITIES,
  markerFor,
  markerOf,
  type ProviderCapabilities,
  revisionOf,
  withMarker,
} from '../../../lib/provider-contract.js'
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

  it('declares HTML capability off unless a provider can publish and read it back', () => {
    const defaults: ProviderCapabilities = { ...DEFAULT_CAPABILITIES }
    expect(defaults.issueComments).toBe(true)
    expect(defaults.labels).toBe(true)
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
