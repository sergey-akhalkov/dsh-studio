import { describe, expect, it } from 'vitest'
import { ProcessPathBook } from '../src/host/path.js'

const joinPath = (...entries: string[]): string => entries.join(':')

function environment(platform: NodeJS.Platform = 'linux', initial = joinPath('/usr/bin', '/bin')) {
  let value: string | undefined = initial
  const env = {
    get: () => value,
    set: (next: string) => {
      value = next
    },
    platform,
    delimiter: platform === 'win32' ? ';' : ':',
  }
  return {
    env,
    read: () => value,
    write: (next: string | undefined) => {
      value = next
    },
  }
}

describe('plugin-owned process PATH entries', () => {
  const drive = `${String.fromCharCode(67)}:`
  it('prepends one directory and removes only its own contribution', () => {
    const { env, read, write } = environment()
    const book = new ProcessPathBook(env)
    const owner = Symbol('owner')
    book.update(owner, '/managed/v1')
    expect(read()).toBe(joinPath('/managed/v1', '/usr/bin', '/bin'))
    write(joinPath('/custom', '/managed/v1', '/usr/bin', '/bin'))
    book.remove(owner)
    expect(read()).toBe(joinPath('/custom', '/usr/bin', '/bin'))
    expect(book.directoryOf(owner)).toBeUndefined()
  })

  it('shares ownership across instances and keeps the latest activation first', () => {
    const { env, read } = environment()
    const book = new ProcessPathBook(env)
    const first = Symbol('first')
    const second = Symbol('second')
    book.update(first, '/managed/a')
    book.update(second, '/managed/b')
    expect(read()).toBe(joinPath('/managed/b', '/managed/a', '/usr/bin', '/bin'))
    book.remove(second)
    expect(read()).toBe(joinPath('/managed/a', '/usr/bin', '/bin'))
    book.remove(first)
    expect(read()).toBe(joinPath('/usr/bin', '/bin'))
  })

  it('replaces an owner directory and preserves pre-existing copies', () => {
    const { env, read } = environment('win32', `${drive}\\Tools;${drive}\\Windows`)
    const book = new ProcessPathBook(env)
    const owner = Symbol('owner')
    book.update(owner, `${drive.toLowerCase()}\\managed\\v1`)
    expect(read()).toBe(`${drive.toLowerCase()}\\managed\\v1;${drive}\\Tools;${drive}\\Windows`)
    book.update(owner, `${drive}\\managed\\v2`)
    expect(read()).toBe(`${drive}\\managed\\v2;${drive}\\Tools;${drive}\\Windows`)
    book.remove(owner)
    expect(read()).toBe(`${drive}\\Tools;${drive}\\Windows`)
  })

  it('does not restore a stale whole-PATH snapshot', () => {
    const { env, read, write } = environment()
    const book = new ProcessPathBook(env)
    const owner = Symbol('owner')
    book.update(owner, '/managed')
    write(joinPath('/new', '/managed', '/usr/bin', '/bin'))
    write(joinPath('/new2', '/usr/bin', '/bin'))
    book.update(owner, null)
    expect(read()).toBe(joinPath('/new2', '/usr/bin', '/bin'))
  })
})
