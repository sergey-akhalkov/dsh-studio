// @ts-nocheck
/**
 * DSH 0.4.0-rc.2 baseline @deepseek-ai/dsh-util-text-search algorithm with the
 * bundled fuzzysort surface reduced to a local subsequence scorer. The word
 * boundary rules, folding and tier scoring match the stock implementation.
 */
const FUZZY_PREFIX = 4
const FUZZY_SUBSTRING = 3
const FUZZY_SUBSEQUENCE = 2
const SUBSTRING = 1

function localizedValues(text) {
  if (text === void 0) return []
  return typeof text === 'string' ? [text] : Object.values(text)
}

const WORD_CHAR = /[\p{L}\p{N}]/u
const UPPER = /\p{Lu}/u
const LOWER = /\p{Ll}/u
const UNSPACED = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}]/u

function codePointAt(text, index) {
  return String.fromCodePoint(text.codePointAt(index))
}

function codePointBefore(text, index) {
  const low = text.charCodeAt(index - 1)
  return codePointAt(text, low >= 56320 && low <= 57343 && index >= 2 ? index - 2 : index - 1)
}

function wordStart(text, index) {
  if (index === 0) return true
  const char = codePointAt(text, index)
  const previous = codePointBefore(text, index)
  return (
    !WORD_CHAR.test(previous) || UNSPACED.test(char) || (UPPER.test(char) && LOWER.test(previous))
  )
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/
const DIACRITIC = /[\u0300-\u036f]/gu
const STROKED = {
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  ð: 'd',
  Ð: 'D',
  ı: 'i',
  ħ: 'h',
  Ħ: 'H',
  ŧ: 't',
  Ŧ: 'T',
}
const STROKED_CHAR = /[øØłŁđĐðÐıħĦŧŦ]/gu

function strip(value) {
  if (PRINTABLE_ASCII.test(value)) return value
  return value
    .normalize('NFKD')
    .replace(DIACRITIC, '')
    .normalize('NFKC')
    .replace(STROKED_CHAR, (char) => STROKED[char])
}

function foldText(value) {
  return strip(value).toLowerCase()
}

function prepareKeys(keys, reuse, into) {
  return {
    fuzzy: (keys.fuzzy ?? []).flatMap((value) => {
      if (value === void 0 || value === '') return []
      let name = into.fuzzy.get(value) ?? reuse?.fuzzy.get(value)
      if (name === void 0) {
        const stripped = strip(value)
        name = {
          stripped,
          folded: stripped.toLowerCase(),
          starts: void 0,
          tails: new Map(),
        }
      }
      into.fuzzy.set(value, name)
      return [name]
    }),
    substring: (keys.substring ?? []).flatMap((value) => {
      if (value === void 0 || value === '') return []
      const folded = into.substring.get(value) ?? reuse?.substring.get(value) ?? foldText(value)
      into.substring.set(value, folded)
      return [folded]
    }),
  }
}

function build(items, keys, reuse) {
  const preparations = { fuzzy: new Map(), substring: new Map() }
  return {
    keys: items.map((item) => prepareKeys(keys(item), reuse, preparations)),
    preparations,
  }
}

function inOrder(term, text) {
  let at = 0
  for (const char of term) {
    at = text.indexOf(char, at)
    if (at === -1) return false
    at += char.length
  }
  return true
}

const fuzzysort = {
  prepare(text) {
    return { target: text.toLowerCase() }
  },
  single(term, prepared) {
    const needle = term.toLowerCase()
    let at = 0
    let last = -1
    let gaps = 0
    const indexes = []
    for (const char of needle) {
      const next = prepared.target.indexOf(char, at)
      if (next === -1) return null
      indexes.push(next)
      if (last >= 0 && next > last + 1) gaps += 1
      last = next
      at = next + char.length
    }
    const span = (indexes.at(-1) ?? -1) - (indexes[0] ?? 0) + 1
    const density = span <= 0 ? 1 : needle.length / span
    const score = Math.max(0, Math.min(0.99, 0.5 + density * 0.49 - gaps * 0.02))
    return { score, indexes }
  },
}

function fuzzyNameScore(term, name) {
  if (!inOrder(term.folded, name.folded)) return void 0
  if (name.starts === void 0) {
    const starts = []
    let index = 0
    for (const char of name.stripped) {
      if (wordStart(name.stripped, index)) starts.push(index)
      index += char.length
    }
    name.starts = starts
  }
  const first = codePointAt(term.stripped, 0).toLowerCase()
  let best: number | undefined
  for (const start of name.starts) {
    if (codePointAt(name.stripped, start).toLowerCase() !== first) continue
    let tail = name.tails.get(start)
    if (tail === void 0) {
      tail = fuzzysort.prepare(name.stripped.slice(start))
      name.tails.set(start, tail)
    }
    const result = fuzzysort.single(term.stripped, tail)
    if (result !== null && wordStart(name.stripped, start + result.indexes[0])) {
      best = best === void 0 ? result.score : Math.max(best, result.score)
    }
  }
  return best
}

function termScore(term, keys) {
  let best: number | undefined
  const take = (score) => {
    best = best === void 0 ? score : Math.max(best, score)
  }
  for (const name of keys.fuzzy) {
    const at = name.folded.indexOf(term.folded)
    if (at === 0) take(FUZZY_PREFIX)
    else if (at > 0) take(FUZZY_SUBSTRING)
    else {
      const score = fuzzyNameScore(term, name)
      if (score !== void 0) take(FUZZY_SUBSEQUENCE + Math.min(score, 0.99))
    }
  }
  for (const text of keys.substring) if (text.includes(term.folded)) take(SUBSTRING)
  return best
}

export class TextSearchIndex {
  #items
  #keys
  #preparations

  constructor(items, keys) {
    const built = build(items, keys, void 0)
    this.#items = items
    this.#keys = built.keys
    this.#preparations = built.preparations
  }

  update(items, keys) {
    const next = new TextSearchIndex([], keys)
    const built = build(items, keys, this.#preparations)
    next.#items = items
    next.#keys = built.keys
    next.#preparations = built.preparations
    return next
  }

  search(query) {
    const terms = query
      .trim()
      .split(/\s+/u)
      .map((term) => ({ stripped: strip(term), folded: foldText(term) }))
      .filter((term) => term.folded !== '')
    if (terms.length === 0) return this.#items
    const ranked = []
    this.#keys.forEach((itemKeys, index) => {
      let score = 0
      for (const term of terms) {
        const hit = termScore(term, itemKeys)
        if (hit === void 0) return
        score += hit
      }
      ranked.push({ index, score })
    })
    ranked.sort((left, right) => right.score - left.score || left.index - right.index)
    return ranked.map((entry) => this.#items[entry.index])
  }
}

export { foldText, localizedValues }
