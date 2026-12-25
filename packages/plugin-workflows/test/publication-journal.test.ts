import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginPendingPublication,
  completePendingPublicationPath,
  PENDING_PUBLICATION_FILE,
  parsePendingPublications,
  pendingApprovalPathsOf,
  pendingRollbackBlocks,
  portableApprovalChangeOf,
  readPendingPublications,
  rollbackPendingPublication,
  settlePendingPublication,
  stagedApprovalPending,
} from '../src/host/publication-journal.ts'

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

  it('rolls back only approvals owned by the attempt and preserves a successor', async () => {
    const root = await workspace()
    const reviews = join(root, 'openspec', 'changes', 'auth', 'reviews')
    await mkdir(reviews, { recursive: true })
    const createdPath = activePath
    const replacedPath = 'openspec/changes/auth/reviews/aaaaaaaaaaaaaaaa.json'
    const successorPath = 'openspec/changes/auth/reviews/bbbbbbbbbbbbbbbb.json'
    await writeFile(join(root, createdPath), '{"time":"t1"}\n', 'utf8')
    await writeFile(join(root, replacedPath), '{"time":"t1","attempt":true}\n', 'utf8')
    await writeFile(join(root, successorPath), '{"time":"t2","successor":true}\n', 'utf8')
    const complete = await rollbackPendingPublication(root, {
      change: 'auth',
      runId: 'run-1',
      approvalTime: 't1',
      paths: [
        { path: createdPath },
        { path: replacedPath, prior: '{"prior":true}\n' },
        { path: successorPath, prior: '{"prior":true}\n' },
      ],
    })
    expect(complete).toBe(true)
    await expect(readFile(join(root, createdPath), 'utf8')).rejects.toThrow()
    expect(await readFile(join(root, replacedPath), 'utf8')).toBe('{"prior":true}\n')
    expect(await readFile(join(root, successorPath), 'utf8')).toBe(
      '{"time":"t2","successor":true}\n',
    )
  })

  it('blocks approval boundaries for pending or malformed journal data', async () => {
    const root = await workspace()
    expect(pendingRollbackBlocks(root, 'auth')).toEqual({ ok: true })
    await beginPendingPublication(root, {
      change: 'auth',
      runId: 'run-1',
      paths: [{ path: activePath }],
    })
    expect(pendingRollbackBlocks(root, 'auth').ok).toBe(false)
    expect(pendingRollbackBlocks(root, 'other').ok).toBe(true)
    await writeFile(join(root, PENDING_PUBLICATION_FILE), 'broken', 'utf8')
    expect(pendingRollbackBlocks(root, 'other').ok).toBe(false)
  })

  it('serializes concurrent journal mutations without losing an entry', async () => {
    const root = await workspace()
    await Promise.all([
      beginPendingPublication(root, {
        change: 'auth',
        runId: 'run-1',
        paths: [{ path: activePath }],
      }),
      beginPendingPublication(root, {
        change: 'other',
        runId: 'run-2',
        paths: [{ path: 'openspec/changes/other/reviews/0123456789abcdef.json' }],
      }),
    ])
    const read = readPendingPublications(root)
    expect(read.kind).toBe('ok')
    if (read.kind === 'ok') {
      expect(read.publications.map((entry) => entry.change).sort()).toEqual(['auth', 'other'])
    }
  })
  it('keeps rollback pending while the Git index stages the unfinished approval', async () => {
    const root = await workspace()
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    }
    git('init', '-q')
    git('config', 'user.email', 'journal-test@example.invalid')
    git('config', 'user.name', 'Journal Test')
    await mkdir(join(root, 'openspec', 'changes', 'auth', 'reviews'), { recursive: true })
    await writeFile(join(root, activePath), JSON.stringify({ verdict: 'PASS', time: 't1' }), 'utf8')
    git('add', '--', activePath)
    const publication = {
      change: 'auth',
      runId: 'run-1',
      approvalTime: 't1',
      paths: [{ path: activePath }],
    }
    await beginPendingPublication(root, publication)
    await completePendingPublicationPath(root, activePath, { change: 'auth', runId: 'run-1' })
    expect(readPendingPublications(root)).toMatchObject({ kind: 'ok' })
    expect(await rollbackPendingPublication(root, publication)).toBe(false)
    await expect(readFile(join(root, activePath), 'utf8')).rejects.toThrow()
    expect(readPendingPublications(root)).toMatchObject({ kind: 'ok' })
    git('rm', '--cached', '--quiet', '--', activePath)
    await completePendingPublicationPath(root, activePath, { change: 'auth', runId: 'run-1' })
    expect(readPendingPublications(root)).toEqual({ kind: 'none' })
  })

  it('rolls back an approval moved into the archive and fails closed when the active directory vanishes', async () => {
    const root = await workspace()
    const activeDir = join(root, 'openspec/changes/auth')
    await mkdir(join(activeDir, 'reviews'), { recursive: true })
    await writeFile(join(root, activePath), '{"time":"t1"}\n', 'utf8')
    const archivedDir = join(root, 'openspec/changes/archive/2026-12-19-auth')
    await mkdir(join(root, 'openspec/changes/archive'), { recursive: true })
    await rename(activeDir, archivedDir)
    expect(
      await rollbackPendingPublication(root, {
        change: 'auth',
        runId: 'run-1',
        approvalTime: 't1',
        paths: [{ path: activePath }],
      }),
    ).toBe(true)
    await expect(
      readFile(join(archivedDir, 'reviews/0123456789abcdef.json'), 'utf8'),
    ).rejects.toThrow()

    // A replaced approval is restored at its moved archive location.
    const restoredDir = join(root, 'openspec/changes/archive/2026-12-20-auth')
    await mkdir(join(restoredDir, 'reviews'), { recursive: true })
    await writeFile(
      join(restoredDir, 'reviews/0123456789abcdef.json'),
      '{"time":"t2","attempt":true}\n',
      'utf8',
    )
    expect(
      await rollbackPendingPublication(root, {
        change: 'auth',
        runId: 'run-2',
        approvalTime: 't2',
        paths: [{ path: activePath, prior: '{"prior":true}\n' }],
      }),
    ).toBe(true)
    expect(await readFile(join(restoredDir, 'reviews/0123456789abcdef.json'), 'utf8')).toBe(
      '{"prior":true}\n',
    )

    // A vanished active directory with no matching archive confirms nothing.
    const vanished = await workspace()
    expect(
      await rollbackPendingPublication(vanished, {
        change: 'auth',
        runId: 'run-3',
        paths: [{ path: activePath }],
      }),
    ).toBe(false)
  })

  it('retains rollback data when Git cannot verify the index and recovers after Git returns', async () => {
    const root = await workspace()
    const reviews = join(root, 'openspec', 'changes', 'auth', 'reviews')
    await mkdir(reviews, { recursive: true })
    await writeFile(join(root, activePath), '{"verdict":"PASS","time":"t1"}\n', 'utf8')
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    git('init')
    git('config', 'user.name', 'test')
    git('config', 'user.email', 'test@example.test')
    git('add', '--', activePath)
    const publication = {
      change: 'auth',
      runId: 'run-git-failure',
      approvalTime: 't1',
      paths: [{ path: activePath }],
    }
    await beginPendingPublication(root, publication)
    await rename(join(root, '.git', 'HEAD'), join(root, '.git', 'HEAD.off'))
    expect(await rollbackPendingPublication(root, publication)).toBe(false)
    expect(readPendingPublications(root).kind).toBe('ok')
    await expect(readFile(join(root, activePath), 'utf8')).rejects.toThrow()
    await rename(join(root, '.git', 'HEAD.off'), join(root, '.git', 'HEAD'))
    // Git is readable again, and the unchanged index still owns the approval.
    expect(await rollbackPendingPublication(root, publication)).toBe(false)
    expect(readPendingPublications(root).kind).toBe('ok')
    git('rm', '--cached', '--quiet', '--', activePath)
    expect(await rollbackPendingPublication(root, publication)).toBe(true)
    await completePendingPublicationPath(root, activePath, {
      change: 'auth',
      runId: 'run-git-failure',
    })
    expect(readPendingPublications(root)).toEqual({ kind: 'none' })
    await expect(readFile(join(root, activePath), 'utf8')).rejects.toThrow()
  })
})
