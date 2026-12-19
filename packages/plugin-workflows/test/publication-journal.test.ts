import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginPendingPublication,
  PENDING_PUBLICATION_FILE,
  parsePendingPublications,
  pendingApprovalPathsOf,
  portableApprovalChangeOf,
  readPendingPublications,
  settlePendingPublication,
  stagedApprovalPending,
} from '../src/shared/publication-journal.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-publication-journal-'))
  roots.push(root)
  return root
}

const activePath = 'openspec/changes/auth/reviews/0123456789abcdef.json'
const archivedPath = 'openspec/changes/archive/2026-12-19-auth/reviews/0123456789abcdef.json'

describe('pending publication journal', () => {
  it('treats a missing journal as none and malformed text as fail-closed', async () => {
    const root = await workspace()
    expect(readPendingPublications(root)).toEqual({ kind: 'none' })
    expect(parsePendingPublications('{')).toMatchObject({ kind: 'malformed' })
    expect(parsePendingPublications('{"v":1,"publications":[{"change":"auth"}]}')).toMatchObject({
      kind: 'malformed',
    })
  })

  it('withholds the exact approvals of a pending publication, including after an archive move', async () => {
    const root = await workspace()
    await beginPendingPublication(root, {
      change: 'auth',
      runId: 'run-1',
      paths: [{ path: activePath, prior: '{"old":true}' }],
    })
    const read = readPendingPublications(root)
    expect(pendingApprovalPathsOf(read, 'auth')).toEqual(new Set([activePath]))
    expect(pendingApprovalPathsOf(read, 'other').size).toBe(0)
    expect(stagedApprovalPending(read, activePath)).toBe(true)
    expect(stagedApprovalPending(read, archivedPath)).toBe(true)
    expect(portableApprovalChangeOf(archivedPath)).toBe('auth')
    expect(portableApprovalChangeOf('openspec/changes/auth/tasks.md')).toBeUndefined()
    await settlePendingPublication(root, 'auth', 'run-1')
    expect(readPendingPublications(root)).toEqual({ kind: 'none' })
  })

  it('never overwrites a malformed existing journal', async () => {
    const root = await workspace()
    await mkdir(join(root, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(root, PENDING_PUBLICATION_FILE), 'not json', 'utf8')
    await expect(
      beginPendingPublication(root, {
        change: 'auth',
        runId: 'run-1',
        paths: [{ path: activePath }],
      }),
    ).rejects.toThrow(/not valid JSON/u)
    expect(await readFile(join(root, PENDING_PUBLICATION_FILE), 'utf8')).toBe('not json')
  })
})
