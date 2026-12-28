import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REMOTE_SECTIONS,
  moveSectionAmong,
  normalizeSectionOrder,
  visibleSectionIds,
} from '../../src/client/sections.js'

describe('remote session section order', () => {
  it('keeps a valid stored order and repairs unknown, duplicate and missing ids', () => {
    expect(normalizeSectionOrder(['relation', 'unknown', 'environment', 'relation'])).toEqual([
      'relation',
      'environment',
      'subagents',
      'waiting',
    ])
    expect(normalizeSectionOrder(null)).toEqual([...DEFAULT_REMOTE_SECTIONS])
  })

  it('moves the relation section across visible sections only', () => {
    const visible = visibleSectionIds(DEFAULT_REMOTE_SECTIONS, { waiting: false, relation: true })
    expect(visible).toEqual(['environment', 'subagents', 'relation'])
    expect(moveSectionAmong(DEFAULT_REMOTE_SECTIONS, 'relation', -1, visible)).toEqual([
      'environment',
      'relation',
      'waiting',
      'subagents',
    ])
    expect(moveSectionAmong(DEFAULT_REMOTE_SECTIONS, 'relation', 1, visible)).toEqual([
      ...DEFAULT_REMOTE_SECTIONS,
    ])
  })

  it('does not move past the first visible section', () => {
    const order = ['relation', 'environment', 'subagents', 'waiting'] as const
    const visible = visibleSectionIds(order, { waiting: false, relation: true })
    expect(moveSectionAmong(order, 'relation', -1, visible)).toEqual([...order])
  })
})
