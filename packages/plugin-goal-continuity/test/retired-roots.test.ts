import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetRetiredRoot, rememberRetiredRoot, retiredRootOf } from '../src/host/retired-roots.ts'

const LEGACY_DIR = join('.dsh', 'workflows', 'retired-lane-roots')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function store(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'retired-roots-test-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

describe('settled-root records', () => {
  it('keeps one record per session for a shared child handle', async () => {
    const workspace = await store()
    expect(await rememberRetiredRoot(workspace, 'child-shared', 'tree-a', 'session-a')).toBe(true)
    expect(await rememberRetiredRoot(workspace, 'child-shared', 'tree-b', 'session-b')).toBe(true)

    expect(await retiredRootOf(workspace, 'child-shared', 'session-a')).toEqual({
      status: 'root',
      root: 'tree-a',
    })
    expect(await retiredRootOf(workspace, 'child-shared', 'session-b')).toEqual({
      status: 'root',
      root: 'tree-b',
    })

    await forgetRetiredRoot(workspace, 'child-shared', 'session-a')
    expect(await retiredRootOf(workspace, 'child-shared', 'session-a')).toEqual({
      status: 'missing',
    })
    expect(await retiredRootOf(workspace, 'child-shared', 'session-b')).toEqual({
      status: 'root',
      root: 'tree-b',
    })
  })

  it('refuses to use a pre-session record whose owner cannot be proven', async () => {
    const workspace = await store()
    const digest = createHash('sha256').update('child-shared').digest('hex').slice(0, 32)
    await mkdir(join(workspace, LEGACY_DIR), { recursive: true })
    await writeFile(
      join(workspace, LEGACY_DIR, `${digest}.json`),
      `${JSON.stringify({ child: 'child-shared', root: 'tree-old' })}\n`,
      'utf8',
    )

    // The old record carries no owner, so a scoped lookup cannot trust it.
    expect(await retiredRootOf(workspace, 'child-shared', 'session-a')).toEqual({
      status: 'unreadable',
    })
  })
})
