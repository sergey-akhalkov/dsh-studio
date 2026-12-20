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
  realpath,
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
import {
  clearWorktreeDigestCache,
  defaultGit,
  type GitRunner,
  worktreeDigest,
} from '../../src/host/git.ts'
import {
  clearPreparedReviewInputs,
  invalidatePreparedReviewInputs,
  prepareReviewInputs,
} from '../../src/host/review/preparation.ts'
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
import {
  clearReviewSnapshotCache,
  createReviewSnapshot,
  discardReviewSnapshot,
  reviewInputTree,
  reviewSnapshotCache,
  reviewSnapshotCacheStats,
  SNAPSHOT_CACHE_DIR,
  type SnapshotFallbackCategory,
  scopedReviewTree,
} from '../../src/host/review-snapshot.ts'

const fsReads = vi.hoisted(() => ({ paths: [] as string[] }))
const fsPromisesHooks = vi.hoisted(() => ({
  beforeLstat: undefined as ((path: string) => Promise<void> | undefined) | undefined,
}))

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

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const beforeLstat = fsPromisesHooks.beforeLstat
      if (beforeLstat !== undefined) await beforeLstat(String(args[0]))
      return actual.lstat(...args)
    },
  }
})

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  fsReads.paths.length = 0
  fsPromisesHooks.beforeLstat = undefined
  clearPreparedReviewInputs()
  clearReviewSnapshotCache()
  clearWorktreeDigestCache()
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

function holdFirstColdDiskCheck(cache: SnapshotCache, key: string): void {
  const finalDir = join(cache.snapshotsDir, key)
  const entries = (cache as unknown as { readonly entries: ReadonlyMap<string, unknown> }).entries
  let arrivals = 0
  let release: (() => void) | undefined
  // Keep the pre-reservation disk-check window open until a second opener arrives.
  fsPromisesHooks.beforeLstat = (path) => {
    if (path !== finalDir) return undefined
    arrivals += 1
    if (arrivals >= 2 || entries.has(key)) {
      release?.()
      release = undefined
      return undefined
    }
    return new Promise<void>((resolve) => {
      release = resolve
    })
  }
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
    expect(calls.filter((args) => args[0] === 'status')).toHaveLength(0)
    expect(calls.filter((args) => args[0] === 'ls-files')).toHaveLength(0)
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

  it('detects same-size/mtime-preserving edits to clean tracked and dirty files without trusted stat proof', async () => {
    const dir = await repository()
    await writeFile(join(dir, 'clean.txt'), 'aaaa')
    await writeFile(join(dir, 'dirty.txt'), 'base\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-q', '-m', 'base'])
    await writeFile(join(dir, 'dirty.txt'), 'bbbb')
    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    await utimes(join(dir, 'clean.txt'), fixedTime, fixedTime)
    await utimes(join(dir, 'dirty.txt'), fixedTime, fixedTime)

    const index = new WorktreeIndex(dir)
    await index.refresh()
    expect(index.trackedEntries.get('clean.txt')?.digest).toMatch(/^git-blob:/u)
    expect(index.dirtyEntries.get('dirty.txt')?.sha256).toBe(sha256('bbbb'))
    const before = index.canonicalDigest()

    // A clean tracked edit preserving size and mtime still changes ctime; the
    // stat hint only schedules a Git recheck, and Git identity remains authoritative.
    await writeFile(join(dir, 'clean.txt'), 'cccc')
    await utimes(join(dir, 'clean.txt'), fixedTime, fixedTime)
    await index.refresh()
    expect(index.dirtyEntries.get('clean.txt')?.sha256).toBe(sha256('cccc'))
    expect(index.canonicalDigest()).not.toBe(before)

    const afterClean = index.canonicalDigest()
    await writeFile(join(dir, 'dirty.txt'), 'dddd')
    await utimes(join(dir, 'dirty.txt'), fixedTime, fixedTime)
    await index.refresh()
    expect(index.dirtyEntries.get('dirty.txt')?.sha256).toBe(sha256('dddd'))
    expect(index.canonicalDigest()).not.toBe(afterClean)
  })

  it('detects new files in hidden non-ignored directories and ignores git-ignored ones on warm refresh', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), 'build/\n.dsh/\n')
    await writeFile(join(dir, 'tracked.txt'), 'tracked\n')
    await mkdir(join(dir, '.hidden', 'empty'), { recursive: true })
    await mkdir(join(dir, 'build'), { recursive: true })
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])

    const index = new WorktreeIndex(dir)
    await index.refresh()
    const before = index.canonicalDigest()
    await writeFile(join(dir, 'build', 'out.txt'), 'ignored\n')
    await index.refresh()
    expect(index.canonicalDigest()).toBe(before)
    await writeFile(join(dir, '.hidden', 'empty', 'note.txt'), 'hidden\n')
    await index.refresh()
    expect(index.untrackedEntries.get('.hidden/empty/note.txt')?.sha256).toBe(sha256('hidden\n'))
    expect(index.canonicalDigest()).not.toBe(before)
  })

  it('detects submodule content and HEAD changes on refresh', async () => {
    const origin = await repository()
    await writeFile(join(origin, 'inner.txt'), 'one\n')
    git(origin, ['add', '-A'])
    git(origin, ['commit', '-qm', 'sub'])
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'root.txt'), 'root\n')
    git(dir, ['-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'mod'])
    git(dir, ['commit', '-qm', 'base'])

    const index = new WorktreeIndex(dir)
    await index.refresh()
    expect(index.completeness).toBe(true)
    expect(index.trackedEntries.get('mod')).toMatchObject({ mode: '160000', type: 'gitlink' })
    const clean = index.canonicalDigest()

    const originalInner = await readFile(join(dir, 'mod', 'inner.txt'))
    await writeFile(join(dir, 'mod', 'inner.txt'), 'two\n')
    await index.refresh()
    expect(index.dirtyEntries.has('mod')).toBe(true)
    expect(index.canonicalDigest()).not.toBe(clean)

    await writeFile(join(dir, 'mod', 'inner.txt'), originalInner)
    await index.refresh()
    expect(index.canonicalDigest()).toBe(clean)

    git(join(dir, 'mod'), ['config', 'core.autocrlf', 'false'])
    await writeFile(join(dir, 'mod', 'inner.txt'), 'three\n')
    git(join(dir, 'mod'), ['add', '-A'])
    git(join(dir, 'mod'), [
      '-c',
      'user.name=sub-test',
      '-c',
      'user.email=sub@example.test',
      'commit',
      '-qm',
      'sub2',
    ])
    await index.refresh()
    expect(index.dirtyEntries.has('mod')).toBe(true)
    expect(index.canonicalDigest()).not.toBe(clean)
  })

  it('reconciles Git status before publishing index state when a file appears during the walk', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'existing.ts'), 'export const existing = 1\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])

    const racedPath = join(dir, 'src', 'raced.txt')
    let injected = false
    const runner: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (
        !injected &&
        args[0] === 'ls-files' &&
        args.includes('--ignored') &&
        args.includes('--directory')
      ) {
        injected = true
        await writeFile(racedPath, 'raced\n')
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const index = new WorktreeIndex(dir, runner)
    await index.refresh()
    expect(injected).toBe(true)
    expect(index.untrackedEntries.get('src/raced.txt')?.sha256).toBe(sha256('raced\n'))
    const digest = index.canonicalDigest()

    // The stored hints were captured after the raced file appeared; the warm
    // refresh must still see its entry instead of accepting stale metadata.
    await index.refresh()
    expect(index.untrackedEntries.get('src/raced.txt')?.sha256).toBe(sha256('raced\n'))
    expect(index.canonicalDigest()).toBe(digest)
  })

  it('retries the walk when a dirty or untracked file is rewritten between hashing and hint collection', async () => {
    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    for (const scenario of [
      { path: 'dirty.txt', tracked: true, initial: 'aaaa', replacement: 'bbbb' },
      { path: 'untracked.txt', tracked: false, initial: 'cccc', replacement: 'dddd' },
    ]) {
      const dir = await repository()
      await writeFile(join(dir, '.gitignore'), '.dsh/\n')
      await writeFile(join(dir, 'seed.txt'), 'seed\n')
      if (scenario.tracked) await writeFile(join(dir, scenario.path), 'base\n')
      git(dir, ['add', '-A'])
      git(dir, ['commit', '-qm', 'base'])
      const target = join(dir, scenario.path)
      await writeFile(target, scenario.initial)
      await utimes(target, fixedTime, fixedTime)

      let lstats = 0
      let rewritten = false
      fsPromisesHooks.beforeLstat = async (candidatePath) => {
        if (candidatePath !== target) return
        lstats += 1
        if (lstats === 2 && !rewritten) {
          rewritten = true
          await writeFile(target, scenario.replacement)
          await utimes(target, fixedTime, fixedTime)
        }
      }
      try {
        const index = new WorktreeIndex(dir)
        await index.refresh()
        expect(rewritten).toBe(true)
        expect(index.contentDigests.get(scenario.path)?.sha256).toBe(sha256(scenario.replacement))
        const digest = index.canonicalDigest()
        fsPromisesHooks.beforeLstat = undefined
        await index.refresh()
        expect(index.contentDigests.get(scenario.path)?.sha256).toBe(sha256(scenario.replacement))
        expect(index.canonicalDigest()).toBe(digest)
      } finally {
        fsPromisesHooks.beforeLstat = undefined
      }
    }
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

  it('single-flights concurrent cold opens before their disk check yields', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'cold\n' })
    const input = keyInput({ reviewScope: 'task:concurrent-cold' })
    let verifyCalls = 0
    let releaseVerify!: () => void
    const verifyGate = new Promise<void>((resolveGate) => {
      releaseVerify = resolveGate
    })
    const request: SnapshotOpenInput = {
      ...input,
      generation: 1,
      sources: [{ directory: src }],
      verify: async (captured) => {
        verifyCalls += 1
        await verifyGate
        return captured
      },
    }
    holdFirstColdDiskCheck(cache, snapshotKey(input))
    const [first, second] = await Promise.all([
      cache.open(input.reviewScope, request),
      cache.open(input.reviewScope, request),
    ])
    await vi.waitFor(() => expect(verifyCalls).toBe(1))
    expect(cache.stats).toMatchObject({ builds: 1, joins: 1, hits: 0 })
    releaseVerify()
    const [left, right] = await Promise.all([first.ready, second.ready])
    expect(right).toBe(left)
    expect(right.key).toBe(first.key)
    expect(cache.stats).toMatchObject({ builds: 1, joins: 1, hits: 0 })
    await Promise.all([first.release(), second.release()])
    expect(await readdir(join(cache.leasesDir, first.key)).catch(() => [])).toEqual([])
  })

  it('propagates a failed cold build to every joined consumer', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'a.txt': 'failure\n' })
    const input = keyInput({ reviewScope: 'task:cold-failure' })
    const failure = new SnapshotStaleError(snapshotKey(input), {
      generation: 9,
      headOid: input.headOid,
      verifiedInputsDigest: input.verifiedInputsDigest,
    })
    let verifyCalls = 0
    let failVerify!: () => void
    const verifyGate = new Promise<void>((resolveGate) => {
      failVerify = resolveGate
    })
    const request: SnapshotOpenInput = {
      ...input,
      generation: 9,
      sources: [{ directory: src }],
      verify: async () => {
        verifyCalls += 1
        await verifyGate
        throw failure
      },
    }
    holdFirstColdDiskCheck(cache, snapshotKey(input))
    const [first, second] = await Promise.all([
      cache.open(input.reviewScope, request),
      cache.open(input.reviewScope, request),
    ])
    await vi.waitFor(() => expect(verifyCalls).toBe(1))
    const firstError = first.ready.then(
      () => undefined,
      (error: unknown) => error,
    )
    const secondError = second.ready.then(
      () => undefined,
      (error: unknown) => error,
    )
    failVerify()
    expect(await firstError).toBe(failure)
    expect(await secondError).toBe(failure)
    expect(cache.stats).toMatchObject({ builds: 1, joins: 1, hits: 0, stale: 1 })
    expect(existsSync(join(cache.snapshotsDir, first.key))).toBe(false)
    expect(await readdir(join(cache.leasesDir, first.key)).catch(() => [])).toEqual([])
    await Promise.all([first.release(), second.release()])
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

  it('shares a base manifest, copies only changed additions and rejects tampering along the chain', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({
      'src/a.txt': 'alpha\n',
      'src/b.txt': 'beta\n',
      'bin/run.sh': '#!/bin/sh\n',
    })
    const baseInput = keyInput({ reviewScope: 'task:shared-base' })
    const base = await cache.create({
      ...baseInput,
      sources: [{ directory: src }],
      generation: 1,
    })
    expect(base.manifest.base).toBeUndefined()
    expect(cache.stats).toMatchObject({
      builds: 1,
      sharedBases: 0,
      filesCopied: 3,
      filesInherited: 0,
    })

    const changed = await sourceFiles({
      'src/a.txt': 'alpha-2\n',
      'src/b.txt': 'beta\n',
      'src/c.txt': 'gamma\n',
      'bin/run.sh': '#!/bin/sh\n',
    })
    const childInput = keyInput({
      reviewScope: 'task:shared-base',
      verifiedInputsDigest: 'e'.repeat(64),
      changeDigest: 'f'.repeat(64),
    })
    const child = await cache.create({
      ...childInput,
      sources: [{ directory: changed }],
      generation: 2,
    })
    expect(child.manifest.base?.key).toBe(base.key)
    expect(child.manifest.stored).toEqual(['src/a.txt', 'src/c.txt'])
    expect(child.manifest.files.map((file) => file.path)).toEqual([
      'bin/run.sh',
      'src/a.txt',
      'src/b.txt',
      'src/c.txt',
    ])
    // The child directory physically stores only the diff; unchanged files live in the base.
    expect(existsSync(join(child.directory, 'src', 'a.txt'))).toBe(true)
    expect(existsSync(join(child.directory, 'src', 'c.txt'))).toBe(true)
    expect(existsSync(join(child.directory, 'src', 'b.txt'))).toBe(false)
    expect(existsSync(join(child.directory, 'bin', 'run.sh'))).toBe(false)
    expect(existsSync(join(base.directory, 'src', 'c.txt'))).toBe(false)
    expect(cache.stats).toMatchObject({
      builds: 2,
      sharedBases: 1,
      filesCopied: 5,
      filesInherited: 2,
    })
    expect(await cache.verifyManifest(child.directory)).toEqual(child.manifest)

    const dest = await tempDir('wf-review-shared-dest-')
    await cache.materializeWritable(child, dest)
    expect(await readFile(join(dest, 'src', 'a.txt'), 'utf8')).toBe('alpha-2\n')
    expect(await readFile(join(dest, 'src', 'b.txt'), 'utf8')).toBe('beta\n')
    expect(await readFile(join(dest, 'src', 'c.txt'), 'utf8')).toBe('gamma\n')
    expect(await readFile(join(dest, 'bin', 'run.sh'), 'utf8')).toBe('#!/bin/sh\n')
    expect((await lstat(join(dest, 'src', 'b.txt'))).nlink).toBe(1)
    await writeFile(join(dest, 'src', 'b.txt'), 'reviewer edit\n')
    expect(await readFile(join(base.directory, 'src', 'b.txt'), 'utf8')).toBe('beta\n')
    expect(await readFile(join(child.directory, 'src', 'a.txt'), 'utf8')).toBe('alpha-2\n')
    await expect(cache.verifyManifest(child.directory, child.manifest)).resolves.toEqual(
      child.manifest,
    )
    await expect(
      cache.materializeWritable(child, join(base.directory, 'reviewer')),
    ).rejects.toThrow(SnapshotPathError)

    // A restarted cache verifies the whole parent chain before serving the child hit.
    const restarted = new SnapshotCache(cacheDir)
    const lease = await restarted.open(childInput.reviewScope, {
      ...childInput,
      sources: [{ directory: join(changed, 'does-not-exist') }],
      verify: () => {
        throw new Error('a shared-base cache hit must not rebuild')
      },
    })
    expect(await lease.ready).toEqual(child)
    expect(restarted.stats).toMatchObject({ builds: 0, hits: 1 })
    await lease.release()

    // Tampering the inherited base file or the local addition is rejected.
    await writeFile(join(base.directory, 'src', 'b.txt'), 'tampered\n')
    await expect(cache.verifyManifest(child.directory, child.manifest)).rejects.toThrow(
      SnapshotIntegrityError,
    )
    await expect(
      cache.materializeWritable(child, await tempDir('wf-review-shared-tamper-')),
    ).rejects.toThrow(SnapshotIntegrityError)
    await writeFile(join(base.directory, 'src', 'b.txt'), 'beta\n')
    await writeFile(join(child.directory, 'src', 'c.txt'), 'tampered\n')
    await expect(cache.verifyManifest(child.directory)).rejects.toThrow(SnapshotIntegrityError)
    await writeFile(join(child.directory, 'src', 'c.txt'), 'gamma\n')
    const storedManifestPath = join(child.directory, '.snapshot-manifest.json')
    const originalManifest = await readFile(storedManifestPath, 'utf8')
    const parsedManifest = JSON.parse(originalManifest) as {
      base: { key: string; manifestSha256: string }
    }
    parsedManifest.base.manifestSha256 = '0'.repeat(64)
    await writeFile(storedManifestPath, `${JSON.stringify(parsedManifest)}\n`)
    await expect(cache.verifyManifest(child.directory)).rejects.toThrow(SnapshotIntegrityError)
    await writeFile(storedManifestPath, originalManifest)

    // Evicting a base cascades to snapshots whose manifest depends on it.
    await restarted.evict(base.key)
    expect(existsSync(base.directory)).toBe(false)
    expect(existsSync(child.directory)).toBe(false)
  })

  it('publishes a manifest diff against a shared base without reading inherited sources', async () => {
    const cacheDir = await tempDir('wf-review-cache-')
    const cache = new SnapshotCache(cacheDir)
    const src = await sourceFiles({ 'src/a.txt': 'alpha\n', 'src/b.txt': 'beta\n' })
    const baseInput = keyInput({ reviewScope: 'task:publish-base' })
    const base = await cache.create({
      ...baseInput,
      sources: [{ directory: src }],
      generation: 1,
    })
    const changed = await sourceFiles({ 'src/a.txt': 'alpha-2\n' })
    const desired: SnapshotManifest = {
      version: 1,
      files: [
        {
          path: 'src/a.txt',
          size: 'alpha-2\n'.length,
          sha256: sha256('alpha-2\n'),
          mode: '100644',
          type: 'file',
        },
        {
          path: 'src/b.txt',
          size: 'beta\n'.length,
          sha256: sha256('beta\n'),
          mode: '100644',
          type: 'file',
        },
      ],
    }
    const input = keyInput({
      reviewScope: 'task:publish-base',
      verifiedInputsDigest: '1'.repeat(64),
      changeDigest: '2'.repeat(64),
    })
    const published = await cache.publish({
      ...input,
      manifest: desired,
      sourceDirectory: changed,
      generation: 2,
    })
    expect(published.manifest.base?.key).toBe(base.key)
    expect(published.manifest.stored).toEqual(['src/a.txt'])
    expect(existsSync(join(published.directory, 'src', 'b.txt'))).toBe(false)
    const dest = await tempDir('wf-review-publish-dest-')
    await cache.materializeWritable(published, dest)
    expect(await readFile(join(dest, 'src', 'a.txt'), 'utf8')).toBe('alpha-2\n')
    expect(await readFile(join(dest, 'src', 'b.txt'), 'utf8')).toBe('beta\n')
    expect(cache.stats).toMatchObject({ sharedBases: 1, filesCopied: 3, filesInherited: 1 })
  })
})

async function reviewPreparationRepository(): Promise<{
  readonly dir: string
  readonly changeDir: string
}> {
  const dir = await repository()
  await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\nignored.txt\nbuild/\n')
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
  await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 1\n')
  const changeDir = join(dir, 'openspec', 'changes', 'change-a')
  await mkdir(join(changeDir, 'assets'), { recursive: true })
  await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
  await writeFile(join(changeDir, 'design.md'), '# Design\n')
  await writeFile(join(changeDir, 'assets', 'diagram.txt'), 'diagram\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', 'base'])
  return { dir, changeDir }
}

describe('review snapshot cache integration', () => {
  it('reuses one immutable snapshot across concurrent reviews with independent copies', async () => {
    const { dir, changeDir } = await reviewPreparationRepository()
    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 2\n')
    clearReviewSnapshotCache()
    const signal = new AbortController().signal
    const reviewIds = [
      'review-cache-a',
      'review-cache-b',
      'review-cache-c',
      'review-cache-d',
      'review-cache-e',
    ]
    const snapshots = await Promise.all(
      reviewIds.map((reviewId) =>
        createReviewSnapshot(dir, { dir: changeDir }, reviewId, defaultGit, signal),
      ),
    )
    if (snapshots.some((snapshot) => snapshot === undefined)) {
      throw new Error('expected five concurrent review snapshots')
    }
    const [first, second] = snapshots as [
      NonNullable<(typeof snapshots)[number]>,
      NonNullable<(typeof snapshots)[number]>,
    ]
    expect(new Set(snapshots.map((snapshot) => snapshot?.worktree)).size).toBe(5)
    expect(await readFile(join(first.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(join(second.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(join(first.worktree, 'src', 'dirty.ts'), 'utf8')).toBe(
      'export const dirty = 2\n',
    )

    const stats = reviewSnapshotCacheStats(dir)
    expect(stats.builds).toBe(1)
    expect(stats.hits + stats.joins).toBe(4)
    const cacheSnapshots = join(dir, SNAPSHOT_CACHE_DIR, 'snapshots')
    expect(await readdir(cacheSnapshots)).toHaveLength(1)

    // Each reviewer owns an independent writable copy; no shared hardlinks.
    await writeFile(join(first.changeDir, 'tasks.md'), 'reviewer-a edit\n')
    expect(await readFile(join(second.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(join(changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect((await lstat(join(second.changeDir, 'tasks.md'))).nlink).toBe(1)
    expect((await lstat(join(changeDir, 'tasks.md'))).nlink).toBe(1)

    for (const reviewId of reviewIds) await discardReviewSnapshot(dir, reviewId, defaultGit)
  })

  it('serves cold, warm and restarted review preparations from the cache', async () => {
    const { dir, changeDir } = await reviewPreparationRepository()
    const signal = new AbortController().signal
    const cold = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-warm-cold',
      defaultGit,
      signal,
    )
    if (cold === undefined) throw new Error('expected the cold review snapshot')
    expect(reviewSnapshotCacheStats(dir)).toMatchObject({ builds: 1, hits: 0, joins: 0 })

    const warm = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-warm-hot',
      defaultGit,
      signal,
    )
    if (warm === undefined) throw new Error('expected the warm review snapshot')
    expect(reviewSnapshotCacheStats(dir)).toMatchObject({ builds: 1, hits: 1, joins: 0 })
    expect(await readFile(join(warm.changeDir, 'design.md'), 'utf8')).toBe('# Design\n')

    // A process restart drops only the in-memory registry; the on-disk manifest
    // is verified and reused without rebuilding the base snapshot.
    clearReviewSnapshotCache(dir)
    const restarted = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-warm-restart',
      defaultGit,
      signal,
    )
    if (restarted === undefined) throw new Error('expected the restarted review snapshot')
    expect(reviewSnapshotCacheStats(dir)).toMatchObject({ builds: 0, hits: 1, joins: 0 })
    expect(await readFile(join(restarted.changeDir, 'assets', 'diagram.txt'), 'utf8')).toBe(
      'diagram\n',
    )
    for (const key of ['review-warm-cold', 'review-warm-hot', 'review-warm-restart']) {
      await discardReviewSnapshot(dir, key, defaultGit)
    }
  })

  it('reuses a shared base for a changed change artifact and keeps review copies independent', async () => {
    const { dir, changeDir } = await reviewPreparationRepository()
    const signal = new AbortController().signal
    const first = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-shared-a',
      defaultGit,
      signal,
    )
    if (first === undefined) throw new Error('expected the base review snapshot')
    await writeFile(join(changeDir, 'design.md'), '# Design v2\n')
    const second = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-shared-b',
      defaultGit,
      signal,
    )
    if (second === undefined) throw new Error('expected the shared-base review snapshot')
    expect(reviewSnapshotCacheStats(dir)).toMatchObject({ builds: 2, sharedBases: 1 })
    expect(await readFile(join(first.changeDir, 'design.md'), 'utf8')).toBe('# Design\n')
    expect(await readFile(join(second.changeDir, 'design.md'), 'utf8')).toBe('# Design v2\n')
    expect(await readFile(join(second.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(join(second.changeDir, 'assets', 'diagram.txt'), 'utf8')).toBe(
      'diagram\n',
    )
    await writeFile(join(second.changeDir, 'tasks.md'), 'reviewer-b edit\n')
    expect(await readFile(join(first.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect((await lstat(join(second.changeDir, 'tasks.md'))).nlink).toBe(1)

    const snapshotsDir = join(dir, SNAPSHOT_CACHE_DIR, 'snapshots')
    const keys = await readdir(snapshotsDir)
    expect(keys).toHaveLength(2)
    let childKey: string | undefined
    let baseKey: string | undefined
    for (const key of keys) {
      const stored = JSON.parse(
        await readFile(join(snapshotsDir, key, '.snapshot-manifest.json'), 'utf8'),
      ) as { base?: { key: string }; stored?: string[] }
      if (stored.base !== undefined) {
        childKey = key
        baseKey = stored.base.key
        expect(stored.stored).toEqual(['design.md'])
      }
    }
    expect(childKey).toBeDefined()
    expect(baseKey).toBeDefined()
    const childEntries = await readdir(join(snapshotsDir, childKey as string), {
      recursive: true,
    })
    expect(childEntries.some((path) => path.includes('design.md'))).toBe(true)
    expect(childEntries.some((path) => path.includes('tasks.md'))).toBe(false)

    await discardReviewSnapshot(dir, 'review-shared-a', defaultGit)
    await discardReviewSnapshot(dir, 'review-shared-b', defaultGit)
  })

  it('rejects a tampered cache entry and rebuilds it from live inputs', async () => {
    const { dir, changeDir } = await reviewPreparationRepository()
    const signal = new AbortController().signal
    const first = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-tamper-a',
      defaultGit,
      signal,
    )
    if (first === undefined) throw new Error('expected the first review snapshot')
    const snapshotsDir = join(dir, SNAPSHOT_CACHE_DIR, 'snapshots')
    const cachedKeys = await readdir(snapshotsDir)
    expect(cachedKeys).toHaveLength(1)
    const cachedTasks = join(snapshotsDir, cachedKeys[0] as string, 'tasks.md')
    await writeFile(cachedTasks, 'tampered content\n')
    await expect(
      reviewSnapshotCache(dir).verifyManifest(join(snapshotsDir, cachedKeys[0] as string)),
    ).rejects.toThrow()

    const categories: SnapshotFallbackCategory[] = []
    const rejected = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-tamper-b',
      defaultGit,
      signal,
      undefined,
      (category) => {
        categories.push(category)
      },
    )
    expect(rejected).toBeUndefined()
    expect(categories).toEqual(['artifact-copy'])
    expect(existsSync(join(dir, '.dsh', 'workflows', 'snapshots', 'review-tamper-b'))).toBe(false)

    // The tampered entry was evicted, so a later preparation rebuilds cleanly.
    const recovered = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'review-tamper-c',
      defaultGit,
      signal,
    )
    if (recovered === undefined) throw new Error('expected the recovered review snapshot')
    expect(await readFile(join(recovered.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(await readFile(cachedTasks, 'utf8')).toBe('- [x] 1.1 Task\n')
    expect(reviewSnapshotCacheStats(dir).builds).toBe(2)
    expect(reviewSnapshotCacheStats(dir).evictions).toBe(1)
    await discardReviewSnapshot(dir, 'review-tamper-a', defaultGit)
    await discardReviewSnapshot(dir, 'review-tamper-c', defaultGit)
  })
})

describe('WorktreeIndex review preparation helper', () => {
  it('rehashes only invalidated inputs when edits preserve size and mtime', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\nignored.txt\nbuild/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    await writeFile(join(dir, 'src', 'dirty.ts'), 'base\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const dirtyPath = join(dir, 'src', 'dirty.ts')
    const untrackedPath = join(dir, 'src', 'untracked.txt')
    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    await writeFile(dirtyPath, 'aaaa')
    await writeFile(untrackedPath, 'bbbb')
    await utimes(dirtyPath, fixedTime, fixedTime)
    await utimes(untrackedPath, fixedTime, fixedTime)
    const dirtyBeforeStat = await stat(dirtyPath)
    const untrackedBeforeStat = await stat(untrackedPath)

    clearPreparedReviewInputs()
    fsReads.paths.length = 0
    const cold = await prepareReviewInputs(dir, defaultGit)
    expect(cold.completeness).toBe(true)
    expect(cold.changedPaths).toEqual(['src/dirty.ts', 'src/untracked.txt'])
    expect(cold.index.contentDigests.get('src/dirty.ts')?.sha256).toBe(sha256('aaaa'))
    expect(cold.index.contentDigests.get('src/untracked.txt')?.sha256).toBe(sha256('bbbb'))
    expect(fsReads.paths.some((path) => path.endsWith('dirty.ts'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('untracked.txt'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('clean.ts'))).toBe(false)

    fsReads.paths.length = 0
    const warm = await prepareReviewInputs(dir, defaultGit)
    expect(warm.verifiedInputsDigest).toBe(cold.verifiedInputsDigest)
    expect(fsReads.paths).toEqual([])

    // Same-size edit with restored mtime: only the invalidated entry rehashes.
    await writeFile(dirtyPath, 'cccc')
    await utimes(dirtyPath, fixedTime, fixedTime)
    const dirtyAfterStat = await stat(dirtyPath)
    expect(dirtyAfterStat.size).toBe(dirtyBeforeStat.size)
    expect(dirtyAfterStat.mtimeMs).toBe(dirtyBeforeStat.mtimeMs)
    invalidatePreparedReviewInputs(dir, ['src/dirty.ts'])
    fsReads.paths.length = 0
    const partial = await prepareReviewInputs(dir, defaultGit)
    expect(partial.index.contentDigests.get('src/dirty.ts')?.sha256).toBe(sha256('cccc'))
    expect(partial.index.contentDigests.get('src/untracked.txt')?.sha256).toBe(sha256('bbbb'))
    expect(partial.verifiedInputsDigest).not.toBe(warm.verifiedInputsDigest)
    expect(fsReads.paths.some((path) => path.endsWith('dirty.ts'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('untracked.txt'))).toBe(false)
    expect(fsReads.paths.some((path) => path.endsWith('clean.ts'))).toBe(false)

    await writeFile(untrackedPath, 'dddd')
    await utimes(untrackedPath, fixedTime, fixedTime)
    const untrackedAfterStat = await stat(untrackedPath)
    expect(untrackedAfterStat.size).toBe(untrackedBeforeStat.size)
    expect(untrackedAfterStat.mtimeMs).toBe(untrackedBeforeStat.mtimeMs)
    invalidatePreparedReviewInputs(dir, ['src/untracked.txt'])
    fsReads.paths.length = 0
    const updated = await prepareReviewInputs(dir, defaultGit)
    expect(updated.index.contentDigests.get('src/untracked.txt')?.sha256).toBe(sha256('dddd'))
    expect(fsReads.paths.some((path) => path.endsWith('untracked.txt'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('dirty.ts'))).toBe(false)
    expect(fsReads.paths.some((path) => path.endsWith('clean.ts'))).toBe(false)

    // Background full reconciliation rehashes dirty/untracked entries again.
    await writeFile(untrackedPath, 'eeee')
    await utimes(untrackedPath, fixedTime, fixedTime)
    fsReads.paths.length = 0
    const reconciled = await prepareReviewInputs(dir, defaultGit, { full: true })
    expect(reconciled.index.contentDigests.get('src/untracked.txt')?.sha256).toBe(sha256('eeee'))
    expect(fsReads.paths.some((path) => path.endsWith('dirty.ts'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('untracked.txt'))).toBe(true)
    expect(fsReads.paths.some((path) => path.endsWith('clean.ts'))).toBe(false)
  })

  it('reads only dirty/untracked entries and never rehashes clean tracked inputs', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    for (let index = 0; index < 24; index += 1) {
      await writeFile(
        join(dir, 'src', `clean-${String(index)}.ts`),
        `export const c${String(index)} = 1\n`,
      )
    }
    await writeFile(join(dir, 'dirty.txt'), 'base\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const dirtyPath = join(dir, 'dirty.txt')
    await writeFile(dirtyPath, 'changed-1\n')

    clearPreparedReviewInputs()
    fsReads.paths.length = 0
    const cold = await prepareReviewInputs(dir, defaultGit)
    expect(cold.completeness).toBe(true)
    expect(cold.index.trackedEntries.get('src/clean-0.ts')?.digest).toMatch(/^git-blob:/u)
    expect(cold.index.dirtyEntries.get('dirty.txt')?.sha256).toBe(sha256('changed-1\n'))
    expect(fsReads.paths.filter((path) => path.startsWith(dir))).toEqual([dirtyPath])

    fsReads.paths.length = 0
    const warm = await prepareReviewInputs(dir, defaultGit)
    expect(warm.verifiedInputsDigest).toBe(cold.verifiedInputsDigest)
    expect(fsReads.paths).toEqual([])

    await writeFile(dirtyPath, 'changed-2\n')
    invalidatePreparedReviewInputs(dir, ['dirty.txt'])
    fsReads.paths.length = 0
    const updated = await prepareReviewInputs(dir, defaultGit)
    expect(updated.verifiedInputsDigest).not.toBe(cold.verifiedInputsDigest)
    expect(fsReads.paths.filter((path) => path.startsWith(dir))).toEqual([dirtyPath])
    expect(fsReads.paths.some((path) => path.includes('clean-'))).toBe(false)
  })

  it('reuses Git identity on warm snapshot preparation without repeated status/ls-files walks', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, 'openspec', 'changes', 'one'), { recursive: true })
    await writeFile(join(dir, 'openspec', 'changes', 'one', 'tasks.md'), '- [ ] 1.1 Task\n')
    for (let index = 0; index < 20; index += 1) {
      await writeFile(
        join(dir, 'src', `clean-${String(index)}.ts`),
        `export const c${String(index)} = 1\n`,
      )
    }
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])

    const calls: string[][] = []
    const runner: GitRunner = (args, cwd, signal, env, stdin) => {
      calls.push([...args])
      return defaultGit(args, cwd, signal, env, stdin)
    }
    clearPreparedReviewInputs()
    const cold = await prepareReviewInputs(dir, runner)
    expect(cold.completeness).toBe(true)
    expect(calls.some((args) => args[0] === 'status')).toBe(true)
    expect(calls.some((args) => args[0] === 'ls-files')).toBe(true)

    calls.length = 0
    fsReads.paths.length = 0
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const warm = await prepareReviewInputs(dir, runner)
      expect(warm.verifiedInputsDigest).toBe(cold.verifiedInputsDigest)
    }
    expect(calls.some((args) => args[0] === 'status')).toBe(false)
    expect(calls.some((args) => args[0] === 'ls-files')).toBe(false)
    expect(fsReads.paths).toEqual([])

    calls.length = 0
    await prepareReviewInputs(dir, runner, { full: true })
    expect(calls.some((args) => args[0] === 'status')).toBe(true)
    expect(calls.some((args) => args[0] === 'ls-files')).toBe(true)
  })

  it('keeps canonical worktreeDigest compatibility across mixed review inputs', async () => {
    const dir = await repository()
    git(dir, ['config', 'core.symlinks', 'true'])
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\nignored.txt\nbuild/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 1\n')
    await writeFile(join(dir, 'src', 'gone.ts'), 'export const gone = 1\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const head = git(dir, ['rev-parse', 'HEAD']).trim()

    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 2\n')
    await writeFile(join(dir, 'src', 'staged.ts'), 'export const staged = 1\n')
    git(dir, ['add', 'src/staged.ts'])
    await writeFile(join(dir, 'src', 'staged.ts'), 'export const staged = 2\n')
    await rm(join(dir, 'src', 'gone.ts'))
    git(dir, ['mv', 'src/clean.ts', 'src/renamed.ts'])
    await writeFile(join(dir, 'src', 'new.txt'), 'untracked in src\n')
    await writeFile(join(dir, 'notes.txt'), 'untracked at root\n')
    await writeFile(join(dir, 'ignored.txt'), 'ignored\n')
    await mkdir(join(dir, 'build'), { recursive: true })
    await writeFile(join(dir, 'build', 'out.txt'), 'ignored build output\n')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'workflows', 'state.txt'), 'engine state\n')
    await mkdir(join(dir, '.tmp'), { recursive: true })
    await writeFile(join(dir, '.tmp', 'scratch.txt'), 'scratch\n')
    await symlink('dirty.ts', join(dir, 'src', 'link.txt'), 'file')

    const oracle = await legacyWorktreeDigest(dir, dir)
    expect(await worktreeDigest(dir, defaultGit)).toBe(oracle)
    clearPreparedReviewInputs()
    const prepared = await prepareReviewInputs(dir, defaultGit)
    expect(prepared.completeness).toBe(true)
    expect(prepared.headOid).toBe(head)
    expect(prepared.changedPaths).toEqual([
      'notes.txt',
      'src/clean.ts',
      'src/dirty.ts',
      'src/gone.ts',
      'src/link.txt',
      'src/new.txt',
      'src/renamed.ts',
      'src/staged.ts',
    ])
    expect(prepared.snapshotKeyInputs.verifiedInputsDigest).toBe(prepared.verifiedInputsDigest)
    expect(prepared.verifiedInputsDigest).toBe(prepared.index.canonicalDigest())

    // A same-size/mtime-preserving edit invalidates both the index and the
    // canonical digest cache, keeping both views on the new verified content.
    const untracked = join(dir, 'src', 'new.txt')
    const fixedTime = new Date(2020, 0, 1, 0, 0, 0, 0)
    await utimes(untracked, fixedTime, fixedTime)
    const beforeStat = await stat(untracked)
    const editedContent = 'ONLY 17 BYTES!!!\n'
    expect(Buffer.byteLength(editedContent)).toBe(beforeStat.size)
    await writeFile(untracked, editedContent)
    expect((await stat(untracked)).size).toBe(beforeStat.size)
    await utimes(untracked, fixedTime, fixedTime)
    expect((await stat(untracked)).mtimeMs).toBe(beforeStat.mtimeMs)
    invalidatePreparedReviewInputs(dir, ['src/new.txt'])
    const edited = await prepareReviewInputs(dir, defaultGit)
    expect(edited.verifiedInputsDigest).not.toBe(prepared.verifiedInputsDigest)
    expect(edited.index.untrackedEntries.get('src/new.txt')?.sha256).toBe(sha256(editedContent))
    const editedCanonical = await worktreeDigest(dir, defaultGit)
    expect(editedCanonical).not.toBe(oracle)
    expect(editedCanonical).toBe(await legacyWorktreeDigest(dir, dir))

    // Ignored and harness inputs never alter the canonical digest or index view.
    await writeFile(join(dir, 'ignored.txt'), 'ignored changed\n')
    await writeFile(join(dir, '.dsh', 'workflows', 'state.txt'), 'engine state changed\n')
    invalidatePreparedReviewInputs(dir, ['.dsh/workflows/state.txt'])
    const unchanged = await prepareReviewInputs(dir, defaultGit)
    expect(unchanged.verifiedInputsDigest).toBe(edited.verifiedInputsDigest)
    expect(unchanged.changedPaths).not.toContain('.dsh/workflows/state.txt')
    expect(await worktreeDigest(dir, defaultGit)).toBe(editedCanonical)
  })
})

interface RecordedGitCall {
  readonly args: readonly string[]
  readonly stdin: string
}

function recordingGit(): { readonly runGit: GitRunner; readonly calls: RecordedGitCall[] } {
  const calls: RecordedGitCall[] = []
  const runGit: GitRunner = (args, cwd, signal, env, stdin) => {
    calls.push({
      args: [...args],
      stdin: stdin === undefined ? '' : typeof stdin === 'string' ? stdin : stdin.toString('utf8'),
    })
    return defaultGit(args, cwd, signal, env, stdin)
  }
  return { runGit, calls }
}

/** The pre-fast-path input tree algorithm, used as the tree compatibility oracle. */
async function legacyInputTree(
  dir: string,
  relChange: string,
  ownedPrefix?: string,
): Promise<string> {
  const listed = (
    await defaultGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], dir)
  ).toString('utf8')
  const paths: string[] = []
  for (const path of listed.split('\0')) {
    if (path === '' || ignoredForDigest(path)) continue
    if (path === relChange || path.startsWith(`${relChange}/`)) continue
    if (ownedPrefix !== undefined && path !== ownedPrefix && !path.startsWith(`${ownedPrefix}/`)) {
      continue
    }
    try {
      await lstat(join(dir, path))
      paths.push(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }
  }
  const scratch = join(
    dir,
    '.dsh',
    'workflows',
    'scratch',
    `oracle-${String(process.pid)}-${String(Date.now())}-${Math.random().toString(16).slice(2)}.index`,
  )
  await mkdir(dirname(scratch), { recursive: true })
  try {
    if (paths.length > 0) {
      await defaultGit(
        ['update-index', '--add', '-z', '--stdin'],
        dir,
        undefined,
        { GIT_INDEX_FILE: scratch },
        `${paths.join('\0')}\0`,
      )
    }
    return (await defaultGit(['write-tree'], dir, undefined, { GIT_INDEX_FILE: scratch }))
      .toString('utf8')
      .trim()
  } finally {
    await unlink(scratch).catch(() => undefined)
  }
}

describe('indexed review snapshot input trees', () => {
  it('preserves dirty, staged, renamed, deleted, untracked, symlink and scoped inputs with canonical tree compatibility', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\nignored.txt\nbuild/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, 'openspec', 'changes', 'change-a', 'assets'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    await writeFile(join(dir, 'src', 'clean-2.ts'), 'export const clean2 = 1\n')
    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 1\n')
    await writeFile(join(dir, 'src', 'deleted.ts'), 'export const deleted = 1\n')
    await writeFile(join(dir, 'src', 'renamed.ts'), 'export const renamed = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(changeDir, 'design.md'), '# Design\n')
    await writeFile(join(changeDir, 'assets', 'diagram.txt'), 'diagram\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])

    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 2\n')
    await writeFile(join(dir, 'src', 'staged.ts'), 'export const staged = 1\n')
    git(dir, ['add', 'src/staged.ts'])
    await writeFile(join(dir, 'src', 'staged.ts'), 'export const staged = 2\n')
    await rm(join(dir, 'src', 'deleted.ts'))
    git(dir, ['mv', 'src/renamed.ts', 'src/renamed-after.ts'])
    await writeFile(join(dir, 'untracked.txt'), 'untracked\n')
    await symlink('dirty.ts', join(dir, 'src', 'link.ts'), 'file')
    await writeFile(join(dir, 'ignored.txt'), 'ignored\n')
    await mkdir(join(dir, 'build'), { recursive: true })
    await writeFile(join(dir, 'build', 'out.txt'), 'ignored build output\n')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'workflows', 'state.txt'), 'engine state\n')

    const statusBefore = git(dir, ['status', '--porcelain', '-z'])
    const relChange = 'openspec/changes/change-a'
    const oracle = await legacyInputTree(dir, relChange)
    const scopedOracle = await legacyInputTree(dir, relChange, 'src')
    clearPreparedReviewInputs()
    const recorder = recordingGit()
    const signal = new AbortController().signal
    const snapshot = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-mixed',
      recorder.runGit,
      signal,
    )
    if (snapshot === undefined) throw new Error('expected an indexed review snapshot')

    expect(snapshot.tree).toBe(oracle)
    expect(await reviewInputTree(dir, { dir: changeDir }, defaultGit, signal)).toBe(oracle)
    expect(await scopedReviewTree(dir, changeDir, ['src'], defaultGit, signal)).toBe(scopedOracle)
    expect(git(dir, ['status', '--porcelain', '-z'])).toBe(statusBefore)
    expect(await readFile(join(snapshot.worktree, 'src', 'dirty.ts'), 'utf8')).toBe(
      'export const dirty = 2\n',
    )
    expect(await readFile(join(snapshot.worktree, 'src', 'staged.ts'), 'utf8')).toBe(
      'export const staged = 2\n',
    )
    expect(await readFile(join(snapshot.worktree, 'src', 'renamed-after.ts'), 'utf8')).toBe(
      'export const renamed = 1\n',
    )
    expect(await readFile(join(snapshot.worktree, 'untracked.txt'), 'utf8')).toBe('untracked\n')
    expect(await readlink(join(snapshot.worktree, 'src', 'link.ts'))).toBe('dirty.ts')
    expect(await readFile(join(snapshot.changeDir, 'tasks.md'), 'utf8')).toBe('- [x] 1.1 Task\n')
    await expect(lstat(join(snapshot.worktree, 'src', 'deleted.ts'))).rejects.toThrow()
    await expect(lstat(join(snapshot.worktree, 'src', 'renamed.ts'))).rejects.toThrow()
    await expect(lstat(join(snapshot.worktree, 'ignored.txt'))).rejects.toThrow()
    await expect(lstat(join(snapshot.worktree, 'build', 'out.txt'))).rejects.toThrow()
    await expect(lstat(join(snapshot.worktree, '.dsh', 'workflows', 'state.txt'))).rejects.toThrow()

    const indexInfo = recorder.calls.find(
      (call) => call.args[0] === 'update-index' && call.args.includes('--index-info'),
    )
    expect(indexInfo?.stdin).toMatch(/100644 [0-9a-f]{40}\tsrc\/clean\.ts\0/u)
    expect(indexInfo?.stdin).toMatch(/100644 [0-9a-f]{40}\tsrc\/clean-2\.ts\0/u)
    const addCall = recorder.calls.find(
      (call) => call.args[0] === 'update-index' && call.args.includes('--stdin'),
    )
    expect(addCall).toBeDefined()
    const added = (addCall?.stdin ?? '').split('\0').filter(Boolean)
    expect(added).toEqual(
      expect.arrayContaining([
        'src/dirty.ts',
        'src/staged.ts',
        'src/renamed-after.ts',
        'untracked.txt',
        'src/link.ts',
      ]),
    )
    expect(added).not.toContain('src/clean.ts')
    expect(added).not.toContain('src/clean-2.ts')
    expect(added).not.toContain('src/deleted.ts')
    expect(added).not.toContain('src/renamed.ts')
    await discardReviewSnapshot(dir, 'indexed-mixed', defaultGit)
  })

  it('reuses warm indexed identities and rehashes only one changed file without copying a full snapshot base', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n.tmp/\nignored.txt\nbuild/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, 'openspec', 'changes', 'change-a', 'assets'), { recursive: true })
    for (let index = 0; index < 20; index += 1) {
      await writeFile(
        join(dir, 'src', `clean-${String(index)}.ts`),
        `export const c${String(index)} = 1\n`,
      )
    }
    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n')
    await writeFile(join(changeDir, 'design.md'), '# Design\n')
    await writeFile(join(changeDir, 'assets', 'diagram.txt'), 'diagram\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    await writeFile(join(dir, 'src', 'dirty.ts'), 'export const dirty = 2\n')
    await writeFile(join(dir, 'untracked.txt'), 'untracked\n')

    clearPreparedReviewInputs()
    clearReviewSnapshotCache(dir)
    const recorder = recordingGit()
    const signal = new AbortController().signal
    const cold = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-warm-cold',
      recorder.runGit,
      signal,
    )
    if (cold === undefined) throw new Error('expected the cold indexed snapshot')

    recorder.calls.length = 0
    fsReads.paths.length = 0
    const statsBeforeWarm = reviewSnapshotCacheStats(dir)
    const warm = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-warm-hot',
      recorder.runGit,
      signal,
    )
    if (warm === undefined) throw new Error('expected the warm indexed snapshot')
    expect(warm.tree).toBe(cold.tree)
    expect(recorder.calls.filter((call) => call.args[0] === 'status')).toEqual([])
    expect(recorder.calls.filter((call) => call.args[0] === 'ls-files')).toEqual([])
    expect(recorder.calls.filter((call) => call.args[0] === 'update-index')).toEqual([])
    expect(fsReads.paths.filter((path) => path.startsWith(join(dir, 'src')))).toEqual([])
    expect(reviewSnapshotCacheStats(dir).builds).toBe(statsBeforeWarm.builds)

    await writeFile(join(dir, 'src', 'clean-0.ts'), 'export const c0 = 2\n')
    const canonicalDir = await realpath(dir)
    recorder.calls.length = 0
    fsReads.paths.length = 0
    const statsBeforeChanged = reviewSnapshotCacheStats(dir)
    const changed = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-warm-one',
      recorder.runGit,
      signal,
    )
    if (changed === undefined) throw new Error('expected the one-file indexed snapshot')
    expect(changed.tree).not.toBe(warm.tree)
    expect(await readFile(join(changed.worktree, 'src', 'clean-0.ts'), 'utf8')).toBe(
      'export const c0 = 2\n',
    )
    expect(await readFile(join(changed.worktree, 'src', 'dirty.ts'), 'utf8')).toBe(
      'export const dirty = 2\n',
    )
    expect(await readFile(join(changed.worktree, 'untracked.txt'), 'utf8')).toBe('untracked\n')
    expect(
      recorder.calls.filter(
        (call) =>
          call.args[0] === 'ls-files' &&
          call.args.includes('--cached') &&
          call.args.includes('--others'),
      ),
    ).toEqual([])
    const indexInfo = recorder.calls.find(
      (call) => call.args[0] === 'update-index' && call.args.includes('--index-info'),
    )
    expect(indexInfo?.stdin).toMatch(/100644 [0-9a-f]{40}\tsrc\/clean-1\.ts\0/u)
    expect(indexInfo?.stdin).not.toContain('src/clean-0.ts')
    const addCalls = recorder.calls.filter(
      (call) => call.args[0] === 'update-index' && call.args.includes('--stdin'),
    )
    expect(addCalls).toHaveLength(1)
    const added = (addCalls[0]?.stdin ?? '').split('\0').filter(Boolean).sort()
    expect(added).toEqual(['src/clean-0.ts', 'src/dirty.ts', 'untracked.txt'])
    expect(fsReads.paths.filter((path) => path.startsWith(join(canonicalDir, 'src')))).toEqual([
      join(canonicalDir, 'src', 'clean-0.ts'),
    ])
    const statsAfterChanged = reviewSnapshotCacheStats(dir)
    expect(statsAfterChanged.builds - statsBeforeChanged.builds).toBe(1)
    expect(statsAfterChanged.sharedBases - statsBeforeChanged.sharedBases).toBe(1)
    expect(statsAfterChanged.filesCopied - statsBeforeChanged.filesCopied).toBe(0)
    expect(statsAfterChanged.filesInherited - statsBeforeChanged.filesInherited).toBe(3)
    for (const key of ['indexed-warm-cold', 'indexed-warm-hot', 'indexed-warm-one']) {
      await discardReviewSnapshot(dir, key, defaultGit)
    }
  })

  it('rejects a concurrent input change discovered while building the indexed tree', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])

    clearPreparedReviewInputs()
    let mutated = false
    const concurrent: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (!mutated && args[0] === 'write-tree') {
        mutated = true
        await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 2\n')
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const categories: SnapshotFallbackCategory[] = []
    const snapshot = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-concurrent',
      concurrent,
      new AbortController().signal,
      undefined,
      (category) => {
        categories.push(category)
      },
    )
    expect(snapshot).toBeUndefined()
    expect(mutated).toBe(true)
    expect(categories).toEqual(['tree'])
    expect(await readFile(join(dir, 'src', 'clean.ts'), 'utf8')).toBe('export const clean = 2\n')
    expect(existsSync(join(dir, '.dsh', 'workflows', 'snapshots', 'indexed-concurrent'))).toBe(
      false,
    )
    expect(
      existsSync(join(dir, '.dsh', 'workflows', 'snapshots', 'indexed-concurrent.lease')),
    ).toBe(false)
  })

  it('reconciles status on the indexed tree fast path when a file appears during the walk', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])

    clearPreparedReviewInputs()
    clearReviewSnapshotCache(dir)
    const racedPath = join(dir, 'src', 'raced.txt')
    let injected = false
    const runner: GitRunner = async (args, cwd, signal, env, stdin) => {
      if (
        !injected &&
        args[0] === 'ls-files' &&
        args.includes('--ignored') &&
        args.includes('--directory')
      ) {
        injected = true
        await writeFile(racedPath, 'raced\n')
      }
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const signal = new AbortController().signal
    const first = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-race-a',
      runner,
      signal,
    )
    if (first === undefined) throw new Error('expected the reconciled indexed snapshot')
    expect(injected).toBe(true)
    const oracle = await legacyInputTree(dir, 'openspec/changes/change-a')
    expect(first.tree).toBe(oracle)
    expect(await readFile(join(first.worktree, 'src', 'raced.txt'), 'utf8')).toBe('raced\n')

    // Repeated preparation must serve the reconciled tree, never a stale cached
    // tree that predates the new file.
    const second = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-race-b',
      runner,
      signal,
    )
    if (second === undefined) throw new Error('expected the repeated indexed snapshot')
    expect(second.tree).toBe(oracle)
    expect(await readFile(join(second.worktree, 'src', 'raced.txt'), 'utf8')).toBe('raced\n')
    expect(await reviewInputTree(dir, { dir: changeDir }, defaultGit, signal)).toBe(oracle)
    await discardReviewSnapshot(dir, 'indexed-race-a', defaultGit)
    await discardReviewSnapshot(dir, 'indexed-race-b', defaultGit)
  })

  it('never includes a gitignored file left on disk after git rm --cached', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    await writeFile(join(dir, 'secret.txt'), 'top secret\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    await mkdir(join(dir, '.git', 'info'), { recursive: true })
    await writeFile(join(dir, '.git', 'info', 'exclude'), 'secret.txt\n')
    git(dir, ['rm', '--cached', 'secret.txt'])
    expect(await readFile(join(dir, 'secret.txt'), 'utf8')).toBe('top secret\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n')

    clearPreparedReviewInputs()
    const snapshot = await createReviewSnapshot(
      dir,
      { dir: changeDir },
      'indexed-rm-cached-secret',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a snapshot without the ignored secret')
    expect(git(dir, ['ls-tree', '-r', '--name-only', snapshot.tree]).split(/\r?\n/u)).not.toContain(
      'secret.txt',
    )
    expect(
      (await readdir(snapshot.worktree, { recursive: true })).some((path) =>
        path.includes('secret.txt'),
      ),
    ).toBe(false)
    await expect(readFile(join(snapshot.worktree, 'secret.txt'))).rejects.toThrow()
    expect(await readFile(join(snapshot.worktree, 'src', 'clean.ts'), 'utf8')).toBe(
      'export const clean = 1\n',
    )
    expect(await readFile(join(dir, 'secret.txt'), 'utf8')).toBe('top secret\n')
    await discardReviewSnapshot(dir, 'indexed-rm-cached-secret', defaultGit)
  })

  it('invalidates the cached input tree when .git/info/exclude changes visibility', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const visible = join(dir, 'src', 'visible.txt')
    await writeFile(visible, 'visible\n')
    const exclude = join(dir, '.git', 'info', 'exclude')
    await writeFile(exclude, 'visible.txt\n')
    clearPreparedReviewInputs()
    const signal = new AbortController().signal
    const treePaths = (tree: string): string[] =>
      git(dir, ['ls-tree', '-r', '--name-only', tree]).split(/\r?\n/u).filter(Boolean)

    const hidden = await reviewInputTree(dir, { dir: changeDir }, defaultGit, signal)
    expect(treePaths(hidden)).toContain('src/clean.ts')
    expect(treePaths(hidden)).not.toContain('src/visible.txt')

    await writeFile(exclude, 'other.txt\n')
    const revealed = await reviewInputTree(dir, { dir: changeDir }, defaultGit, signal)
    expect(revealed).not.toBe(hidden)
    expect(treePaths(revealed)).toContain('src/visible.txt')

    await writeFile(exclude, 'visible.txt\n')
    const hiddenAgain = await reviewInputTree(dir, { dir: changeDir }, defaultGit, signal)
    expect(hiddenAgain).toBe(hidden)
    expect(treePaths(hiddenAgain)).not.toContain('src/visible.txt')
  })

  it('invalidates the cached tree from a linked worktree when the shared exclude file changes', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'clean.ts'), 'export const clean = 1\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    const linked = join(await tempDir('wf-review-linked-'), 'worktree')
    git(dir, ['worktree', 'add', '-q', '--detach', linked, 'HEAD'])
    const linkedChange = join(linked, 'openspec', 'changes', 'change-a')
    await writeFile(join(linked, 'src', 'visible.txt'), 'visible\n')
    const exclude = join(dir, '.git', 'info', 'exclude')
    await writeFile(exclude, 'other.txt\n')
    clearPreparedReviewInputs()
    const signal = new AbortController().signal
    const treePaths = (tree: string): string[] =>
      git(dir, ['ls-tree', '-r', '--name-only', tree]).split(/\r?\n/u).filter(Boolean)

    const visible = await reviewInputTree(linked, { dir: linkedChange }, defaultGit, signal)
    expect(treePaths(visible)).toContain('src/visible.txt')

    await writeFile(exclude, 'visible.txt\n')
    const hidden = await reviewInputTree(linked, { dir: linkedChange }, defaultGit, signal)
    expect(hidden).not.toBe(visible)
    expect(treePaths(hidden)).not.toContain('src/visible.txt')

    await writeFile(exclude, 'other.txt\n')
    const revealed = await reviewInputTree(linked, { dir: linkedChange }, defaultGit, signal)
    expect(revealed).toBe(visible)
    expect(treePaths(revealed)).toContain('src/visible.txt')
  })
})

function ignoredForDigest(path: string): boolean {
  return path
    .split('/')
    .some((segment) => ['.dsh', '.tmp', '.tmp-workspace'].includes(segment.toLowerCase()))
}

/** The pre-cache canonical worktree algorithm, used as the compatibility oracle. */
async function legacyWorktreeDigest(cwd: string, root: string): Promise<string | undefined> {
  const status = await defaultGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd)
  const tokens = status.toString('utf8').split('\0')
  const entries: Array<{ code: string; path: string }> = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token.length < 4) continue
    const code = token.slice(0, 2)
    entries.push({ code, path: token.slice(3) })
    if (code.startsWith('R') || code.startsWith('C')) index += 1
  }
  const visible = entries
    .filter((entry) => !ignoredForDigest(entry.path))
    .sort((left, right) => left.path.localeCompare(right.path))
  const parts: Array<string | Buffer> = ['worktree-v1']
  for (const entry of visible) {
    parts.push(`${entry.code} ${entry.path}`)
    if (entry.code === '??') {
      try {
        parts.push(await readFile(join(root, entry.path)))
      } catch {
        parts.push('[unreadable]')
      }
    }
  }
  try {
    parts.push(await defaultGit(['rev-parse', 'HEAD'], cwd))
  } catch {
    // Unborn HEAD has no committed tree.
  }
  try {
    parts.push(await defaultGit(['diff', '--binary', 'HEAD'], cwd))
  } catch {
    return undefined
  }
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex')
}
