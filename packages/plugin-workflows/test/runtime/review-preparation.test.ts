import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultGit, type GitRunner } from '../../src/host/git.ts'
import {
  SNAPSHOT_FORMAT_VERSION,
  SnapshotCache,
  SnapshotCancelledError,
  type SnapshotCreateInput,
  SnapshotIntegrityError,
  type SnapshotKeyInput,
  type SnapshotManifest,
  type SnapshotOpenInput,
  SnapshotPathError,
  type SnapshotPublishInput,
  SnapshotStaleError,
  type SnapshotVerification,
  type SnapshotVerifier,
  snapshotKey,
} from '../../src/host/review/snapshot-cache.ts'
import { WorktreeIndex } from '../../src/host/review/worktree-index.ts'

const fsReads = vi.hoisted(() => ({ paths: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      fsReads.paths.push(String(args[0]))
      return actual.createReadStream(...args)
    },
  }
})

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  fsReads.paths.length = 0
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined)
  }
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  return dir
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' })
}

async function repository(): Promise<string> {
  const dir = await tempDir('wf-review-index-')
  git(dir, ['init', '-q'])
  git(dir, ['config', 'core.autocrlf', 'false'])
  git(dir, ['config', 'core.symlinks', 'true'])
  git(dir, ['config', 'user.name', 'review-prep-test'])
  git(dir, ['config', 'user.email', 'review-prep@example.test'])
  return dir
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function keyInput(overrides: Partial<SnapshotKeyInput> = {}): SnapshotKeyInput {
  return {
    repositoryIdentity: 'repository-1',
    worktreeIdentity: 'worktree-1',
    reviewScope: 'task:unit-1',
    headOid: 'a'.repeat(40),
    verifiedInputsDigest: 'b'.repeat(64),
    changeDigest: 'c'.repeat(64),
    snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION,
    ...overrides,
  }
}

async function sourceFiles(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await tempDir('wf-review-source-')
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(dir, path)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, content)
  }
  return dir
}

describe('WorktreeIndex', () => {
  it('indexes clean, dirty, untracked, renamed and symlink inputs incrementally', async () => {
    const dir = await repository()
    await writeFile(join(dir, 'clean.txt'), 'clean\n')
    await writeFile(join(dir, 'dirty.txt'), 'base-content\n')
    await writeFile(join(dir, 'rename-me.txt'), 'rename\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-q', '-m', 'base'])
    const head = git(dir, ['rev-parse', 'HEAD']).trim()

    await writeFile(join(dir, 'dirty.txt'), 'dirty-content\n')
    await writeFile(join(dir, 'untracked.txt'), 'untracked\n')
    git(dir, ['mv', 'rename-me.txt', 'renamed.txt'])
    await symlink('clean.txt', join(dir, 'target-link.txt'), 'file')

    const calls: string[][] = []
    const runner: GitRunner = (args, cwd, signal, env, stdin) => {
      calls.push([...args])
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const index = new WorktreeIndex(dir, runner)
    await index.refresh()

    expect(index.completeness).toBe(true)
    expect(index.headOid).toBe(head)
    expect(index.repositoryIdentity.length).toBeGreaterThan(0)
    expect(index.worktreeIdentity.length).toBeGreaterThan(0)
    expect(index.indexRevision).toMatch(/^[0-9a-f]{64}$/u)
    expect(index.trackedEntries.get('clean.txt')?.digest).toMatch(/^git-blob:/u)
    expect(index.dirtyEntries.get('dirty.txt')).toMatchObject({
      status: ' M',
      mode: '100644',
      type: 'file',
      size: 'dirty-content\n'.length,
      sha256: sha256('dirty-content\n'),
    })
    expect(index.dirtyEntries.get('renamed.txt')).toMatchObject({
      status: 'R ',
      originalPath: 'rename-me.txt',
    })
    expect(index.trackedEntries.has('renamed.txt')).toBe(true)
    expect(index.untrackedEntries.get('untracked.txt')?.sha256).toBe(sha256('untracked\n'))
    const link = index.untrackedEntries.get('target-link.txt')
    expect(link).toMatchObject({
      type: 'symlink',
      mode: '120000',
      size: Buffer.byteLength('clean.txt'),
      sha256: sha256('clean.txt'),
    })
    expect(index.contentDigests.get('target-link.txt')?.type).toBe('symlink')

    const snapshotInputs = index.snapshotKeyInputs()
    expect(snapshotInputs).toEqual({
      repositoryIdentity: index.repositoryIdentity,
      worktreeIdentity: index.worktreeIdentity,
      headOid: head,
      verifiedInputsDigest: index.canonicalDigest(),
      completeness: true,
    })

    calls.length = 0
    fsReads.paths.length = 0
    const digestBefore = index.canonicalDigest()
    await index.refresh()
    expect(calls.filter((args) => args[0] === 'status')).toHaveLength(1)
    expect(calls.filter((args) => args[0] === 'rev-parse' && args[1] === 'HEAD')).toHaveLength(1)
    expect(index.canonicalDigest()).toBe(digestBefore)
    expect(
      fsReads.paths.filter((path) => path.endsWith('dirty.txt') || path.endsWith('untracked.txt')),
    ).toHaveLength(0)

    fsReads.paths.length = 0
    await index.refresh({ full: true })
    expect(fsReads.paths.some((path) => path.endsWith('dirty.txt'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('untracked.txt'))).toBe(true)

    await unlink(join(dir, 'target-link.txt'))
    await symlink('dirty.txt', join(dir, 'target-link.txt'), 'file')
    index.invalidate(['target-link.txt'])
    await index.refresh()
    expect(index.untrackedEntries.get('target-link.txt')?.sha256).toBe(sha256('dirty.txt'))
    expect(index.completeness).toBe(true)
  })

  it('verifies invalidated and full-refreshed content instead of trusting stat data', async () => {
    const dir = await repository()
    await writeFile(join(dir, 'committed.txt'), 'base\n')
    await writeFile(join(dir, 'dirty.txt'), 'aaaa')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-q', '-m', 'base'])
    await writeFile(join(dir, 'dirty.txt'), 'bbbb')

    const index = new WorktreeIndex(dir)
    await index.refresh()
    const first = index.contentDigests.get('dirty.txt')
    expect(first?.sha256).toBe(sha256('bbbb'))
    expect(first?.digest).not.toBe(first?.sha256)
    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    await utimes(join(dir, 'dirty.txt'), fixedTime, fixedTime)
    const original = await stat(join(dir, 'dirty.txt'))

    await writeFile(join(dir, 'dirty.txt'), 'cccc')
    await utimes(join(dir, 'dirty.txt'), fixedTime, fixedTime)
    const restatted = await stat(join(dir, 'dirty.txt'))
    expect(restatted.size).toBe(original.size)
    expect(restatted.mtimeMs).toBe(original.mtimeMs)

    const generation = index.generation
    index.invalidate(['dirty.txt'])
    expect(index.generation).toBe(generation + 1)
    await index.refresh()
    const second = index.contentDigests.get('dirty.txt')
    expect(second?.sha256).toBe(sha256('cccc'))
    expect(second?.size).toBe(4)

    await writeFile(join(dir, 'dirty.txt'), 'dddd')
    await utimes(join(dir, 'dirty.txt'), fixedTime, fixedTime)
    await index.refresh({ full: true })
    const third = index.contentDigests.get('dirty.txt')
    expect(third?.sha256).toBe(sha256('dddd'))
    expect(index.generation).toBe(generation + 1)

    index.invalidate([join(dir, 'dirty.txt')])
    expect(index.generation).toBe(generation + 2)
  })

  it('marks completeness false when Git fails or the index is uncertain', async () => {
    const dir = await repository()
    await writeFile(join(dir, 'a.txt'), 'a\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-q', '-m', 'base'])

    const failing: GitRunner = async () => {
      throw new Error('git unavailable')
    }
    const unavailable = new WorktreeIndex(dir, failing)
    await unavailable.refresh()
    expect(unavailable.completeness).toBe(false)
    expect(unavailable.headOid).toBeUndefined()
    expect(unavailable.snapshotKeyInputs().completeness).toBe(false)

    const unmerged: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'status') return Buffer.from('UU conflicted.txt\0')
      if (args[0] === 'ls-files') {
        return Buffer.from(`100644 ${'a'.repeat(40)} 1\tconflicted.txt\0`)
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const uncertain = new WorktreeIndex(dir, unmerged)
    await uncertain.refresh()
    expect(uncertain.completeness).toBe(false)
  })
})

describe('SnapshotCache', () => {
  it('changes the snapshot key when any declared input changes', () => {
    const base = keyInput()
    const baseKey = snapshotKey(base)
    expect(baseKey).toMatch(/^[0-9a-f]{64}$/u)

    const changes: Array<Partial<SnapshotKeyInput>> = [
      { repositoryIdentity: 'repository-2' },
      { worktreeIdentity: 'worktree-2' },
      { reviewScope: 'task:unit-2' },
      { headOid: 'd'.repeat(40) },
      { verifiedInputsDigest: 'e'.repeat(64) },
      { changeDigest: 'f'.repeat(64) },
      { snapshotFormatVersion: SNAPSHOT_FORMAT_VERSION + 1 },
    ]
    for (const change of changes) {
      expect(snapshotKey({ ...base, ...change })).not.toBe(baseKey)
    }
    expect(snapshotKey({ ...base })).toBe(baseKey)
  })

  it('publishes from directories and manifests, reuses exact hits and cleans leases', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'src/a.txt': 'alpha\n', 'docs/b.txt': 'beta\n' })
    const input = keyInput()
    let verifyCalls = 0
    const verify: SnapshotVerifier = (captured) => {
      verifyCalls += 1
      return captured
    }
    const snapshot = await cache.create({
      ...input,
      sources: [{ directory: src }],
      generation: 3,
      verify,
    })

    expect(snapshot.key).toBe(snapshotKey(input))
    expect(snapshot.scopeIdentity).toBe(input.reviewScope)
    expect(snapshot.directory).toBe(join(cache.snapshotsDir, snapshot.key))
    expect(snapshot.manifest.version).toBe(1)
    expect(snapshot.manifest.files.map((file) => file.path)).toEqual(['docs/b.txt', 'src/a.txt'])
    expect(snapshot.manifest.files.find((file) => file.path === 'src/a.txt')).toEqual({
      path: 'src/a.txt',
      size: 6,
      sha256: sha256('alpha\n'),
      mode: '100644',
      type: 'file',
    })
    expect(verifyCalls).toBe(1)
    await expect(cache.verifyManifest(snapshot.directory, snapshot.manifest)).resolves.toEqual(
      snapshot.manifest,
    )
    expect(await readFile(join(snapshot.directory, 'src/a.txt'), 'utf8')).toBe('alpha\n')
    expect(cache.stats).toMatchObject({ builds: 1, hits: 0, joins: 0 })
    expect(await readdir(join(cache.leasesDir, snapshot.key)).catch(() => [])).toEqual([])

    const fresh = new SnapshotCache({ cacheDir })
    const lease = await fresh.open('consumer-scope', {
      ...input,
      generation: 999,
      sources: [{ directory: join(src, 'does-not-exist') }],
      verify: () => {
        throw new Error('a cache hit must not rebuild or verify inputs')
      },
    })
    expect(lease.key).toBe(snapshot.key)
    expect(lease.scopeIdentity).toBe(input.reviewScope)
    const hit = await lease.ready
    expect(hit.directory).toBe(snapshot.directory)
    expect(fresh.stats).toMatchObject({ builds: 0, hits: 1 })
    await lease.release()
    expect(await readdir(join(fresh.leasesDir, snapshot.key)).catch(() => [])).toEqual([])

    const memoryLease = await cache.open(input.reviewScope, {
      ...input,
      sources: [{ directory: src }],
    })
    expect(await memoryLease.snapshot).toEqual(snapshot)
    expect(cache.stats.hits).toBe(1)
    await memoryLease.release()

    const publishSource = await sourceFiles({ 'pkg/file.txt': 'published\n' })
    const publishManifest: SnapshotManifest = {
      version: 1,
      files: [
        {
          path: 'pkg/file.txt',
          size: 10,
          sha256: sha256('published\n'),
          mode: '100755',
          type: 'file',
        },
      ],
    }
    const publishInput = keyInput({
      reviewScope: 'task:unit-2',
      changeDigest: 'd'.repeat(64),
    })
    let publishVerify = 0
    const published = await cache.publish({
      ...publishInput,
      manifest: publishManifest,
      sourceDirectory: publishSource,
      generation: 2,
      verify: (captured) => {
        publishVerify += 1
        return captured
      },
    })
    expect(published.key).toBe(snapshotKey(publishInput))
    expect(published.manifest.files).toEqual(publishManifest.files)
    expect(await readFile(join(published.directory, 'pkg/file.txt'), 'utf8')).toBe('published\n')
    expect(publishVerify).toBe(1)
    await expect(cache.verifyManifest(published.directory)).resolves.toEqual(publishManifest)
    await cache.evict(published)
    expect(existsSync(published.directory)).toBe(false)
    expect(cache.stats.evictions).toBe(1)
  })

  it('single-flights concurrent opens into one build and reuses the ready snapshot', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'one\n' })
    const input = keyInput()
    let verifyCalls = 0
    let openGate!: () => void
    const gate = new Promise<void>((resolveGate) => {
      openGate = resolveGate
    })
    const request: SnapshotOpenInput = {
      ...input,
      generation: 5,
      sources: [{ directory: src }],
      verify: async (captured) => {
        verifyCalls += 1
        await gate
        return captured
      },
    }
    const first = await cache.open(input.reviewScope, request)
    const second = await cache.open(input.reviewScope, request)
    expect(second.key).toBe(first.key)
    expect(cache.stats).toMatchObject({ builds: 1, joins: 1, hits: 0 })
    await vi.waitFor(() => expect(verifyCalls).toBe(1))
    openGate()
    const [left, right] = await Promise.all([first.ready, second.ready])
    expect(right).toBe(left)
    expect(cache.stats.builds).toBe(1)
    await first.release()
    await second.release()
    expect(await readdir(join(cache.leasesDir, first.key)).catch(() => [])).toEqual([])

    const third = await cache.open(input.reviewScope, request)
    expect(cache.stats.hits).toBe(1)
    expect(await third.ready).toBe(left)
    await third.release()
  })

  it('keeps shared preparation for other consumers and cancels/reclaims on last release', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'shared\n' })
    const input = keyInput()
    let verifyCalls = 0
    let openGate!: () => void
    const gate = new Promise<void>((resolveGate) => {
      openGate = resolveGate
    })
    const request: SnapshotOpenInput = {
      ...input,
      generation: 7,
      sources: [{ directory: src }],
      verify: async (captured) => {
        verifyCalls += 1
        await gate
        return captured
      },
    }
    const first = await cache.open(input.reviewScope, request)
    const second = await cache.open(input.reviewScope, request)
    await vi.waitFor(() => expect(verifyCalls).toBe(1))
    const firstOutcome = first.ready.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await first.cancel()
    expect(await firstOutcome).toBeInstanceOf(SnapshotCancelledError)
    await expect(first.ready).rejects.toBeInstanceOf(SnapshotCancelledError)

    let secondSettled = false
    const secondOutcome = second.ready.then(
      (snapshot) => {
        secondSettled = true
        return snapshot
      },
      (error: unknown) => {
        secondSettled = true
        throw error
      },
    )
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20))
    expect(secondSettled).toBe(false)
    openGate()
    const shared = await secondOutcome
    expect(shared.key).toBe(first.key)
    expect(cache.stats).toMatchObject({ builds: 1, joins: 1, cancels: 0 })
    await second.release()
    expect(await readdir(join(cache.leasesDir, first.key)).catch(() => [])).toEqual([])

    const secondInput = keyInput({ reviewScope: 'task:unit-2' })
    let reachedVerify!: () => void
    const atVerify = new Promise<void>((resolveReached) => {
      reachedVerify = resolveReached
    })
    const cancellable: SnapshotOpenInput = {
      ...secondInput,
      generation: 8,
      sources: [{ directory: src }],
      verify: async (_captured, signal) => {
        reachedVerify()
        await new Promise<void>((_resolve, reject) => {
          if (signal.aborted) {
            reject(new SnapshotCancelledError())
            return
          }
          signal.addEventListener('abort', () => reject(new SnapshotCancelledError()), {
            once: true,
          })
        })
        return true
      },
    }
    const pending = await cache.open(secondInput.reviewScope, cancellable)
    await atVerify
    const pendingOutcome = pending.ready.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    const releasing = pending.release()
    expect(await pendingOutcome).toBeInstanceOf(SnapshotCancelledError)
    await releasing
    expect(existsSync(join(cache.snapshotsDir, pending.key))).toBe(false)
    expect(await readdir(cache.stagingDir)).toEqual([])
    expect(await readdir(join(cache.leasesDir, pending.key)).catch(() => [])).toEqual([])
    expect(cache.stats.cancels).toBe(1)
  })

  it('rejects tampered manifests and traversal without publishing bad inputs', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'original\n' })
    const input = keyInput()
    const snapshot = await cache.create({
      ...input,
      sources: [{ directory: src }],
      generation: 1,
    })
    await writeFile(join(snapshot.directory, 'a.txt'), 'tampered\n')
    await expect(cache.verifyManifest(snapshot.directory, snapshot.manifest)).rejects.toThrow(
      SnapshotIntegrityError,
    )
    const reopened = new SnapshotCache(cacheDir)
    await expect(
      reopened.open(input.reviewScope, { ...input, sources: [{ directory: src }] }),
    ).rejects.toThrow(SnapshotIntegrityError)
    const traversalManifest: SnapshotManifest = {
      version: 1,
      files: [
        {
          path: '../escape.txt',
          size: 1,
          sha256: sha256('x'),
          mode: '100644',
          type: 'file',
        },
      ],
    }
    await expect(cache.verifyManifest(snapshot.directory, traversalManifest)).rejects.toThrow(
      SnapshotPathError,
    )
    await expect(
      cache.materializeWritable(
        { ...snapshot, manifest: traversalManifest },
        await tempDir('wf-review-dest-'),
      ),
    ).rejects.toThrow(SnapshotPathError)

    const publishSource = await sourceFiles({ 'x.txt': 'actual\n' })
    const publishInput = keyInput({ reviewScope: 'task:publish-tamper' })
    const badManifest: SnapshotManifest = {
      version: 1,
      files: [
        {
          path: 'x.txt',
          size: 'actual\n'.length,
          sha256: sha256('different\n'),
          mode: '100644',
          type: 'file',
        },
      ],
    }
    const badPublish: SnapshotPublishInput = {
      ...publishInput,
      manifest: badManifest,
      sourceDirectory: publishSource,
      generation: 1,
    }
    await expect(cache.publish(badPublish)).rejects.toThrow(SnapshotIntegrityError)
    expect(existsSync(join(cache.snapshotsDir, snapshotKey(publishInput)))).toBe(false)
    expect(await readdir(cache.stagingDir)).toEqual([])
  })

  it('does not publish on generation/head/digest drift and retries with a fresh key', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'content\n' })
    const drift = [
      (captured: SnapshotVerification): SnapshotVerification => ({
        ...captured,
        generation: captured.generation + 1,
      }),
      (captured: SnapshotVerification): SnapshotVerification => ({
        ...captured,
        headOid: 'f'.repeat(40),
      }),
      (captured: SnapshotVerification): SnapshotVerification => ({
        ...captured,
        verifiedInputsDigest: 'e'.repeat(64),
      }),
    ]
    for (const [index, drifted] of drift.entries()) {
      const input = keyInput({ reviewScope: `task:stale-${String(index)}` })
      const request: SnapshotCreateInput = {
        ...input,
        sources: [{ directory: src }],
        generation: 3,
        verify: (captured) => drifted(captured),
      }
      await expect(cache.create(request)).rejects.toThrow(SnapshotStaleError)
      const key = snapshotKey(input)
      expect(existsSync(join(cache.snapshotsDir, key))).toBe(false)
      expect(await readdir(cache.stagingDir)).toEqual([])
      expect(await readdir(join(cache.leasesDir, key)).catch(() => [])).toEqual([])
    }

    const freshInput = keyInput({
      reviewScope: 'task:fresh',
      headOid: 'f'.repeat(40),
      verifiedInputsDigest: 'e'.repeat(64),
    })
    let verified = 0
    const fresh = await cache.create({
      ...freshInput,
      sources: [{ directory: src }],
      generation: 4,
      verify: (captured) => {
        verified += 1
        return captured
      },
    })
    expect(verified).toBe(1)
    expect(fresh.key).toBe(snapshotKey(freshInput))
    expect(existsSync(fresh.directory)).toBe(true)
    expect(cache.stats.stale).toBe(3)
  })

  it('materializes an independent writable copy preserving modes and symlinks', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'original\n', 'script.sh': '#!/bin/sh\necho ok\n' })
    await symlink('a.txt', join(src, 'z-link.txt'), 'file')
    const input = keyInput({ reviewScope: 'task:writable' })
    const snapshot = await cache.create({
      ...input,
      sources: [
        {
          files: [
            { source: join(src, 'a.txt'), path: 'a.txt' },
            { source: join(src, 'script.sh'), path: 'bin/script.sh', mode: '100755' },
            { source: join(src, 'z-link.txt'), path: 'z-link.txt' },
          ],
        },
      ],
      generation: 1,
    })
    const dest = await tempDir('wf-review-dest-')
    await cache.materializeWritable(snapshot, dest)
    expect(await readFile(join(dest, 'a.txt'), 'utf8')).toBe('original\n')
    expect(await readFile(join(dest, 'bin/script.sh'), 'utf8')).toBe('#!/bin/sh\necho ok\n')
    expect(await readlink(join(dest, 'z-link.txt'))).toBe('a.txt')
    expect(await readFile(join(dest, 'z-link.txt'), 'utf8')).toBe('original\n')

    await writeFile(join(dest, 'a.txt'), 'reviewer changed\n')
    expect(await readFile(join(snapshot.directory, 'a.txt'), 'utf8')).toBe('original\n')
    await expect(cache.verifyManifest(snapshot.directory, snapshot.manifest)).resolves.toEqual(
      snapshot.manifest,
    )
    expect(snapshot.manifest.files.find((file) => file.path === 'bin/script.sh')?.mode).toBe(
      '100755',
    )
    if (process.platform !== 'win32') {
      expect((await lstat(join(dest, 'bin/script.sh'))).mode & 0o111).not.toBe(0)
    }
    await expect(
      cache.materializeWritable(snapshot, join(snapshot.directory, 'reviewer')),
    ).rejects.toThrow(SnapshotPathError)
  })
})
