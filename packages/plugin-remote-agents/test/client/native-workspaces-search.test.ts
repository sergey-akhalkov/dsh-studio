import { describe, expect, it } from 'vitest'
import { foldText, TextSearchIndex } from '../../src/client/native-workspaces/shims/text-search.js'

describe('native Workspaces search parity shim', () => {
  it('matches the stock word-boundary fuzzy rule', () => {
    const items = ['caXb', 'a b', 'Alpha Beta', 'Gamma']
    const index = new TextSearchIndex(items, (item: string) => ({ fuzzy: [item], substring: [] }))
    const hits = index.search('ab')
    expect(hits).not.toContain('caXb')
    expect(hits).toEqual(expect.arrayContaining(['a b', 'Alpha Beta']))
    expect(index.search('alpha')).toContain('Alpha Beta')
  })

  it('keeps substring keys contiguous and folds diacritics', () => {
    const index = new TextSearchIndex(
      [
        { id: 'one', path: '/Café/Notes' },
        { id: 'two', path: '/C/f/e' },
      ],
      (item: { readonly id: string; readonly path: string }) => ({
        fuzzy: [],
        substring: [foldText(item.path)],
      }),
    )
    expect(index.search('cafe').map((item: { readonly id: string }) => item.id)).toEqual(['one'])
    expect(index.search('c/')).toContainEqual({ id: 'two', path: '/C/f/e' })
  })
})
