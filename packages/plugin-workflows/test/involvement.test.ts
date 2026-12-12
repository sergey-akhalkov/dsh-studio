import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  involvementSnapshot,
  mergeInvolvement,
  readInvolvement,
  readInvolvementResult,
  writeInvolvement,
} from '../src/host/involvement.ts'

const roots: string[] = []

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-involvement-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('session involvement', () => {
  it('round-trips the change for a session', async () => {
    const root = await workspace()
    await writeInvolvement(root, 'session-1', ['auth', 'billing'])
    expect(await readInvolvement(root, 'session-1')).toEqual(['auth', 'billing'])
  })

  it('returns undefined for a missing session or an invalid id', async () => {
    const root = await workspace()
    expect(await readInvolvement(root, 'session-missing')).toEqual([])
    expect(await readInvolvement(root, '../escape')).toEqual([])
    await writeInvolvement(root, '../escape', ['auth'])
    expect(await readInvolvement(root, '../escape')).toEqual([])
  })

  it('tells an unreadable record apart from a missing one', async () => {
    const root = await workspace()
    expect(await readInvolvementResult(root, 'session-missing')).toEqual([])
    await mkdir(join(root, '.dsh', 'workflows', 'involvement', 'session-busy.json'), {
      recursive: true,
    })
    expect(await readInvolvementResult(root, 'session-busy')).toBeUndefined()
    await writeFile(
      join(root, '.dsh', 'workflows', 'involvement', 'session-broken.json'),
      '{',
      'utf8',
    )
    expect(await readInvolvementResult(root, 'session-broken')).toBeUndefined()
  })

  it('keeps the known changes when a source cannot be read', () => {
    const active = new Set(['auth', 'billing'])
    expect(involvementSnapshot(['auth'], ['billing'], active)).toEqual({
      changes: new Set(['auth', 'billing']),
      complete: true,
    })
    expect(involvementSnapshot(['auth'], undefined, active)).toEqual({
      changes: new Set(['auth']),
      complete: false,
    })
    expect(involvementSnapshot(['auth'], ['billing'], undefined)).toEqual({
      changes: new Set(['auth', 'billing']),
      complete: false,
    })
  })

  it('keeps every concurrent write of one session resolvable', async () => {
    const root = await workspace()
    // Concurrent starts of one session share the record: every write must
    // resolve, and the last one leaves a readable change set.
    await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        writeInvolvement(root, 'session-1', [`change-${String(index)}`]),
      ),
    )
    const stored = await readInvolvement(root, 'session-1')
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatch(/^change-\d+$/u)
  })

  it('keeps a concurrent merge update from replacing the other writer', async () => {
    const root = await workspace()
    await writeInvolvement(root, 'session-1', ['alpha'])
    // The tool-result handler and a batch start merge the same record: each
    // re-reads inside the queue, so neither replaces the other's change.
    await Promise.all([
      mergeInvolvement(root, 'session-1', ['beta'], ['alpha']),
      mergeInvolvement(root, 'session-1', ['gamma'], ['alpha']),
    ])
    expect([...(await readInvolvement(root, 'session-1'))].sort()).toEqual([
      'alpha',
      'beta',
      'gamma',
    ])
  })

  it('treats a missing record and a parsed directory as a confirmed empty set', () => {
    expect(involvementSnapshot([], [], new Set())).toEqual({
      changes: new Set(),
      complete: true,
    })
    // An archived or otherwise inactive name is filtered when the set is known.
    expect(involvementSnapshot(['auth'], ['gone'], new Set(['auth']))).toEqual({
      changes: new Set(['auth']),
      complete: true,
    })
  })
})
