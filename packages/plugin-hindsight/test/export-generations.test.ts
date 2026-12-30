import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildGeneration,
  FollowerMirror,
  GENERATION_MANIFEST_FILE,
  type GenerationBuild,
  GenerationError,
  GenerationPublisher,
  listGenerationCommits,
  type OperationHistoryArtifact,
  readGenerationAtCommit,
  sanitizeTransferBackup,
  unpackArchive,
  validateGenerationForPublication,
  type WebhookCredentialRecord,
  type WebhookCredentialStoreLike,
  WebhookDeliverySidecar,
} from '../lib/index.js'

const encoder = new TextEncoder()
const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-generations-'))
  tempDirs.push(directory)
  return directory
}

class MemoryCredentialStore implements WebhookCredentialStoreLike {
  readonly records = new Map<string, WebhookCredentialRecord>()

  async readRecord(key: string): Promise<WebhookCredentialRecord | undefined> {
    const record = this.records.get(key)
    return record === undefined
      ? undefined
      : (JSON.parse(JSON.stringify(record)) as WebhookCredentialRecord)
  }

  async modifyRecord(
    key: string,
    mutate: (
      current: WebhookCredentialRecord | undefined,
    ) => Promise<WebhookCredentialRecord | undefined>,
  ): Promise<WebhookCredentialRecord | undefined> {
    const current = await this.readRecord(key)
    const next = await mutate(current)
    if (next === undefined) {
      this.records.delete(key)
      return undefined
    }
    const stored = JSON.parse(JSON.stringify(next)) as WebhookCredentialRecord
    this.records.set(key, stored)
    return JSON.parse(JSON.stringify(stored)) as WebhookCredentialRecord
  }
}

const SECRET_A = 'sentinel-generation-secret-a'
const SECRET_B = 'sentinel-generation-secret-b'
const URL_A =
  'https://owner:sentinel-generation-password@hooks.example.test/hook?token=sentinel-generation-query'
const URL_B = 'https://hooks.example.test/hook?token=sentinel-generation-query-b'
const AUTH_A = 'Bearer sentinel-generation-auth-a'

function git(args: string[], cwd?: string, env?: NodeJS.ProcessEnv) {
  const result = spawnSync('git', args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function gitOk(args: string[], cwd?: string): string {
  const result = git(args, cwd)
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function initRemote(path: string): void {
  mkdirSync(path, { recursive: true })
  gitOk(['init', '--bare', path])
}

function allGitBytes(repoDir: string): Buffer {
  const result = spawnSync(
    'git',
    ['--git-dir', repoDir, 'cat-file', '--batch-all-objects', '--batch'],
    { encoding: null },
  )
  if (result.status !== 0) throw new Error(String(result.stderr))
  return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? [])
}

function archive(options: {
  document: string
  exportedAt?: string
  webhook?: Record<string, unknown>
  operations?: Record<string, unknown>[]
}) {
  const manifest = {
    schema_version: 1,
    source_bank_id: 'bank-1',
    exported_at: options.exportedAt ?? '2026-12-30T10:00:00Z',
    archive_type: 'bank',
    document_count: 1,
    fact_count: 0,
    observation_count: 0,
    mental_model_count: 0,
    knowledge_page_count: 0,
    directive_count: 0,
    webhook_count: options.webhook === undefined ? 0 : 1,
    attachment_count: 0,
    operation_count: options.operations?.length ?? 0,
    includes_history: true,
    scope: { data: true, bank_config: true, history: true },
  }
  return new Map<string, Uint8Array>([
    ['manifest.json', encoder.encode(JSON.stringify(manifest))],
    [
      'documents/000000.json',
      encoder.encode(JSON.stringify({ id: 'doc-1', original_text: options.document })),
    ],
    ['banks.json', encoder.encode(JSON.stringify([{ bank_id: 'bank-1' }]))],
    ...(options.webhook === undefined
      ? []
      : [
          ['webhooks.json', encoder.encode(JSON.stringify([options.webhook]))] as [
            string,
            Uint8Array,
          ],
        ]),
    ['data/async_operations.json', encoder.encode(JSON.stringify(options.operations ?? []))],
  ])
}

function hookRow(secret: string, url: string, headers: Record<string, string> = {}) {
  return {
    id: 'wh-1',
    bank_id: 'bank-1',
    url,
    secret,
    event_types: ['retain.completed'],
    enabled: true,
    http_config: { method: 'POST', timeout_seconds: 30, headers, params: {} },
    created_at: '2026-12-30T09:00:00Z',
    updated_at: '2026-12-30T09:05:00Z',
  }
}

function opRow(status: string, id: string, overrides: Record<string, unknown> = {}) {
  return {
    operation_id: id,
    bank_id: 'bank-1',
    operation_type: 'webhook_delivery',
    status,
    created_at: '2026-12-30T09:10:00Z',
    updated_at: '2026-12-30T09:11:00Z',
    completed_at: null,
    error_message: `retrying ${SECRET_A}`,
    result_metadata: { last_response_body: 'kept' },
    worker_id: null,
    claimed_at: null,
    retry_count: 1,
    task_payload: {
      type: 'webhook_delivery',
      operation_id: id,
      event_id: 'evt-1',
      bank_id: 'bank-1',
      url: URL_A,
      secret: SECRET_A,
      event_type: 'retain.completed',
      payload: JSON.stringify({ event: 'retain.completed' }),
      webhook_id: 'wh-1',
      http_config: { headers: { Authorization: AUTH_A }, params: {} },
    },
    next_retry_at: null,
    serialization_key: null,
    ...overrides,
  }
}

function makeBuild(options: {
  document: string
  exportedAt?: string
  webhook?: Record<string, unknown>
  operations?: Record<string, unknown>[]
  store: MemoryCredentialStore
  sidecar: WebhookDeliverySidecar
  parent?: GenerationBuild['snapshot']
  mutationCount?: number
  writer?: string
  writerGeneration?: number
  existingHistory?: OperationHistoryArtifact
  createdAt?: string
}): Promise<GenerationBuild> {
  return (async () => {
    const sanitized = await sanitizeTransferBackup({
      entries: archive(options),
      bankId: 'bank-1',
      clusterId: 'home',
      sidecar: options.sidecar,
      ...(options.existingHistory === undefined
        ? {}
        : { existingOperationHistory: options.existingHistory }),
    })
    return buildGeneration({
      banks: [{ bankId: 'bank-1', sanitized }],
      writerNodeId: options.writer ?? 'pc-1',
      writerGeneration: options.writerGeneration ?? 1,
      ...(options.parent === undefined ? {} : { parent: options.parent }),
      ...(options.mutationCount === undefined ? {} : { mutationCount: options.mutationCount }),
      ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
      ...(options.existingHistory === undefined
        ? {}
        : { existingOperationHistory: options.existingHistory }),
    })
  })()
}

function makePublisher(
  root: string,
  remote: string,
  options: {
    state?: string
    repo?: string
    branch?: string
    readSentinels?: () => Promise<readonly string[]>
    maxConflictRetries?: number
  } = {},
) {
  return new GenerationPublisher({
    repoDir: options.repo ?? join(root, 'writer.git'),
    stateDir: options.state ?? join(root, 'state'),
    remote,
    branch: options.branch ?? 'main',
    maxConflictRetries: options.maxConflictRetries ?? 3,
    ...(options.readSentinels === undefined ? {} : { readSentinels: options.readSentinels }),
  })
}

function sentinels(store: MemoryCredentialStore): string[] {
  const record = store.records.get('dsh-studio-hindsight/webhook-delivery')
  return (record?.payload as { redactionRegistry?: string[] } | undefined)?.redactionRegistry ?? []
}

describe('immutable generation publication and mirrors', () => {
  it('publishes complete generations, retains previous history and keeps current and retired sentinels out of Git', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const publisher = makePublisher(root, remote, { readSentinels: async () => sentinels(store) })

    const first = await makeBuild({
      document: 'first memory',
      webhook: hookRow(SECRET_A, URL_A, { Authorization: AUTH_A }),
      operations: [opRow('pending', 'op-pending'), opRow('completed', 'op-finished')],
      store,
      sidecar,
      createdAt: '2026-12-30T10:00:00Z',
    })
    const published1 = await publisher.publish(first)
    expect(published1.status).toBe('published')
    expect(published1.commit).toBeDefined()
    expect(published1.queuePath && existsSync(published1.queuePath)).toBe(false)
    const remoteHead1 = gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])
    expect(remoteHead1).toBe(published1.commit)

    const second = await makeBuild({
      document: 'second memory',
      webhook: hookRow(SECRET_B, URL_B),
      operations: [opRow('processing', 'op-processing')],
      store,
      sidecar,
      parent: first.snapshot,
      mutationCount: 2,
      existingHistory: first.operationHistory,
      createdAt: '2026-12-30T10:05:00Z',
    })
    const published2 = await publisher.publish(second)
    expect(published2.status).toBe('published')
    expect(published2.manifest?.snapshot.parentId).toBe(first.snapshot.generationId)
    expect(gitOk(['--git-dir', remote, 'rev-parse', `${published2.commit}^`])).toBe(
      published1.commit,
    )

    const deleted = await makeBuild({
      document: 'third memory',
      webhook: undefined,
      operations: [
        opRow('completed', 'op-retired', { error_message: `old ${SECRET_A} new ${SECRET_B}` }),
      ],
      store,
      sidecar,
      parent: second.snapshot,
      mutationCount: 3,
      existingHistory: second.operationHistory,
      createdAt: '2026-12-30T10:10:00Z',
    })
    const published3 = await publisher.publish(deleted)
    expect(published3.status).toBe('published')
    expect(published3.manifest?.snapshot.parentId).toBe(second.snapshot.generationId)

    const log = await listGenerationCommits(join(root, 'writer.git'), 'refs/heads/main')
    expect(log[0]).toBe(published3.commit)
    expect(log).toContain(published2.commit)
    expect(log).toContain(published1.commit)
    const current = await readGenerationAtCommit(join(root, 'writer.git'), published3.commit ?? '')
    expect(current.files.has(GENERATION_MANIFEST_FILE)).toBe(true)
    const artifact = JSON.parse(
      new TextDecoder().decode(current.files.get('operation-history.json')),
    ) as OperationHistoryArtifact
    expect(artifact.entries.map((entry) => entry.status).sort()).toEqual(['pending', 'processing'])
    const opsPath = [...current.files.keys()].find((path) =>
      path.endsWith('/data/async_operations.json'),
    )
    if (opsPath === undefined) throw new Error('missing sanitized operations file')
    const ops = JSON.parse(new TextDecoder().decode(current.files.get(opsPath))) as Array<
      Record<string, unknown>
    >
    expect(ops.every((row) => row.status !== 'pending' && row.status !== 'processing')).toBe(true)

    const firstArchived = await readGenerationAtCommit(
      join(root, 'writer.git'),
      published1.commit ?? '',
    )
    expect(firstArchived.manifest.snapshot.generationId).toBe(first.snapshot.generationId)
    const allBytes = allGitBytes(remote).toString('utf8')
    const retained = join(root, 'state', 'retained')
    const retainedBytes = readdirSync(retained)
      .flatMap((dir) => {
        const entries: Buffer[] = []
        const walk = (path: string): void => {
          for (const item of readdirSync(path, { withFileTypes: true })) {
            const full = join(path, item.name)
            if (item.isDirectory()) walk(full)
            else entries.push(readFileSync(full))
          }
        }
        walk(join(retained, dir))
        return entries
      })
      .map((bytes) => bytes.toString('utf8'))
      .join('\n')
    for (const sentinel of [
      SECRET_A,
      SECRET_B,
      URL_A,
      URL_B,
      AUTH_A,
      'sentinel-generation-password',
      'sentinel-generation-query',
      'sentinel-generation-query-b',
    ]) {
      expect(allBytes).not.toContain(sentinel)
      expect(retainedBytes).not.toContain(sentinel)
    }
    expect(allBytes).not.toContain('redactionRegistry')
    expect(allBytes).not.toContain('webhooks.json')
    expect(publisher.listRetained()).toHaveLength(3)
  })

  it('ignores volatile export timestamps when deciding snapshot freshness', async () => {
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const first = await makeBuild({
      document: 'unchanged memory',
      exportedAt: '2026-12-30T10:00:00Z',
      store,
      sidecar,
    })
    const reexport = await makeBuild({
      document: 'unchanged memory',
      exportedAt: '2026-12-30T10:30:00Z',
      store,
      sidecar,
    })
    expect(reexport.contentHash).toBe(first.contentHash)
    expect(reexport.snapshot.contentHash).toBe(first.snapshot.contentHash)
    expect(reexport.snapshot.logicalClock).toBe(first.snapshot.logicalClock)
    expect(reexport.snapshot.generationId).toBe(first.snapshot.generationId)
    expect(reexport.snapshot.checksums).not.toEqual(first.snapshot.checksums)

    const changed = await makeBuild({
      document: 'changed memory',
      exportedAt: '2026-12-30T10:30:00Z',
      parent: first.snapshot,
      store,
      sidecar,
    })
    expect(changed.contentHash).not.toBe(first.contentHash)
    expect(changed.snapshot.logicalClock).toBeGreaterThan(first.snapshot.logicalClock)
  })

  it('retains queued generations through a remote outage and retries independently of a new export', async () => {
    const root = tempDir()
    const remote = join(root, 'remote-later.git')
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const generation = await makeBuild({
      document: 'outage memory',
      webhook: hookRow(SECRET_A, URL_A),
      store,
      sidecar,
    })
    const publisher = makePublisher(root, remote)
    const deferred = await publisher.publish(generation)
    expect(deferred.status).toBe('deferred')
    expect(deferred.queuePath && existsSync(deferred.queuePath)).toBe(true)
    expect(existsSync(join(deferred.queuePath ?? '', GENERATION_MANIFEST_FILE))).toBe(true)
    const queueText = readdirSync(deferred.queuePath ?? '', { recursive: true })
      .map((name) => String(name))
      .join('\n')
    expect(queueText).toContain(GENERATION_MANIFEST_FILE)

    initRemote(remote)
    const retried = await publisher.retryPending()
    expect(retried).toHaveLength(1)
    expect(retried[0]?.status).toBe('published')
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(retried[0]?.commit)
  })

  it('fences queued publication after writer ownership changes', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const generation = await makeBuild({ document: 'fenced memory', store, sidecar })
    const publisher = new GenerationPublisher({
      repoDir: join(root, 'writer.git'),
      stateDir: join(root, 'state'),
      remote,
      branch: 'main',
      assertWriter: () => {
        throw new Error('ownership lost')
      },
    })
    const deferred = await publisher.publish(generation)
    expect(deferred.status).toBe('deferred')
    expect(deferred.reason).toContain('ownership lost')
    expect(deferred.commit).toBeUndefined()
    expect(deferred.queuePath && existsSync(deferred.queuePath)).toBe(true)
    expect(git(['--git-dir', remote, 'rev-parse', '--verify', 'refs/heads/main']).code).not.toBe(0)
  })

  it('rechecks writer ownership after the remote-head lookup immediately before push', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const generation = await makeBuild({ document: 'late fence memory', store, sidecar })
    let checks = 0
    const publisher = new GenerationPublisher({
      repoDir: join(root, 'writer.git'),
      stateDir: join(root, 'state'),
      remote,
      branch: 'main',
      assertWriter: () => {
        checks += 1
        if (checks >= 2) throw new Error('ownership lost during ls-remote')
      },
    })
    const deferred = await publisher.publish(generation)
    expect(checks).toBe(2)
    expect(deferred.status).toBe('deferred')
    expect(deferred.reason).toContain('ownership lost during ls-remote')
    expect(git(['--git-dir', remote, 'rev-parse', '--verify', 'refs/heads/main']).code).not.toBe(0)
  })

  it('catches up a read-only follower mirror without publishing', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const writer = makePublisher(root, remote)
    const first = await makeBuild({ document: 'mirror one', store, sidecar })
    const published1 = await writer.publish(first)
    const follower = new FollowerMirror({
      repoDir: join(root, 'follower.git'),
      remote,
      branch: 'main',
    })
    const sync1 = await follower.sync()
    expect(sync1.updated).toBe(true)
    expect(sync1.commit).toBe(published1.commit)
    const second = await makeBuild({
      document: 'mirror two',
      store,
      sidecar,
      parent: first.snapshot,
      mutationCount: 2,
    })
    const published2 = await writer.publish(second)
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(published2.commit)
    const sync2 = await follower.sync()
    expect(sync2.updated).toBe(true)
    expect(sync2.commit).toBe(published2.commit)
    const current = await follower.readCurrent()
    expect(current?.manifest.snapshot.generationId).toBe(second.snapshot.generationId)
    expect(current?.files.has('operation-history.json')).toBe(true)
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(published2.commit)
  })

  it('publishes a winning local generation as a full-snapshot descendant of the current remote head', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const publisher = makePublisher(root, remote)
    const remoteGen = await makeBuild({
      document: 'remote older',
      store,
      sidecar,
      createdAt: '2026-12-30T10:00:00Z',
    })
    const remotePublished = await publisher.publish(remoteGen)
    expect(remotePublished.status).toBe('published')

    const localStore = new MemoryCredentialStore()
    const localSidecar = new WebhookDeliverySidecar(localStore)
    const local = await makeBuild({
      document: 'local winner',
      webhook: hookRow(SECRET_A, URL_A),
      store: localStore,
      sidecar: localSidecar,
      parent: remoteGen.snapshot,
      mutationCount: 9,
      createdAt: '2026-12-30T10:01:00Z',
    })
    const localPublisher = makePublisher(join(root, 'local'), remote, {
      readSentinels: async () => sentinels(localStore),
    })
    const published = await localPublisher.publish(local)
    expect(published.status).toBe('published')
    const commitParent = gitOk(['--git-dir', remote, 'rev-parse', `${published.commit}^`])
    expect(commitParent).toBe(remotePublished.commit)
    const stored = await readGenerationAtCommit(
      join(root, 'local', 'writer.git'),
      published.commit ?? '',
    )
    expect(stored.manifest.snapshot.parentId).toBe(remoteGen.snapshot.generationId)
    expect(stored.manifest.snapshot.contentHash).toBe(local.snapshot.contentHash)
    expect(stored.manifest.snapshot.logicalClock).toBe(local.snapshot.logicalClock)
  })

  it('quarantines a local loser when the remote generation is fresher', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const remoteStore = new MemoryCredentialStore()
    const remoteSidecar = new WebhookDeliverySidecar(remoteStore)
    const remotePublisher = makePublisher(join(root, 'remote-writer'), remote)
    const remoteGen = await makeBuild({
      document: 'remote winner',
      store: remoteStore,
      sidecar: remoteSidecar,
      mutationCount: 12,
    })
    const remotePublished = await remotePublisher.publish(remoteGen)
    expect(remotePublished.status).toBe('published')

    const localStore = new MemoryCredentialStore()
    const localSidecar = new WebhookDeliverySidecar(localStore)
    const localGen = await makeBuild({
      document: 'local loser',
      webhook: hookRow(SECRET_A, URL_A, { Authorization: AUTH_A }),
      store: localStore,
      sidecar: localSidecar,
      writer: 'pc-2',
      mutationCount: 3,
    })
    const localPublisher = makePublisher(join(root, 'local'), remote, {
      readSentinels: async () => sentinels(localStore),
    })
    const result = await localPublisher.publish(localGen)
    expect(result.status).toBe('remote-winner')
    expect(result.quarantinePath).toBeDefined()
    expect(existsSync(result.quarantinePath ?? '')).toBe(true)
    expect(gitOk(['--git-dir', remote, 'rev-parse', 'refs/heads/main'])).toBe(
      remotePublished.commit,
    )
    const record = JSON.parse(
      readFileSync(join(result.quarantinePath ?? '', 'comparison.json'), 'utf8'),
    ) as {
      winner: { generationId: string }
      loser: { generationId: string }
      comparison: { winner: string }
    }
    expect(record).toMatchObject({
      winner: { generationId: remoteGen.snapshot.generationId },
      loser: { generationId: localGen.snapshot.generationId },
    })
    const archiveBytes = readFileSync(join(result.quarantinePath ?? '', 'generation.zip'))
    const archivedEntries = unpackArchive(new Uint8Array(archiveBytes))
    const archivedText = [...archivedEntries.values()]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join('\n')
    for (const sentinel of [
      SECRET_A,
      URL_A,
      AUTH_A,
      'sentinel-generation-password',
      'sentinel-generation-query',
    ]) {
      expect(archivedText).not.toContain(sentinel)
    }
    expect(result.queuePath && existsSync(result.queuePath)).toBe(false)
  })

  it('re-fetches and re-compares when the remote moves before a rejected push, then publishes a descendant without force', async () => {
    const root = tempDir()
    const remote = join(root, 'remote.git')
    initRemote(remote)
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const publisher = makePublisher(root, remote)
    const base = await makeBuild({ document: 'base', store, sidecar, mutationCount: 1 })
    const basePublished = await publisher.publish(base)
    expect(basePublished.status).toBe('published')

    // Prepare a separate root generation object on a staging branch so the hook can move main to it.
    const movedStore = new MemoryCredentialStore()
    const movedSidecar = new WebhookDeliverySidecar(movedStore)
    const moved = await makeBuild({
      document: 'moved remote',
      store: movedStore,
      sidecar: movedSidecar,
      writer: 'pc-remote',
      mutationCount: 2,
    })
    const stagingPublisher = makePublisher(join(root, 'mover'), remote, {
      branch: 'staging',
    })
    const stagingPublished = await stagingPublisher.publish(moved)
    expect(stagingPublished.status).toBe('published')
    const movedCommit = stagingPublished.commit ?? ''

    const localStore = new MemoryCredentialStore()
    const localSidecar = new WebhookDeliverySidecar(localStore)
    const local = await makeBuild({
      document: 'local wins after move',
      webhook: hookRow(SECRET_B, URL_B),
      store: localStore,
      sidecar: localSidecar,
      parent: base.snapshot,
      mutationCount: 8,
    })
    const localPublisher = makePublisher(join(root, 'local'), remote, {
      readSentinels: async () => sentinels(localStore),
    })
    await localPublisher.stage(local)

    const flag = join(root, 'hook-fired').replaceAll('\\', '/')
    const hookLog = join(root, 'hook.log').replaceAll('\\', '/')
    const hook = join(remote, 'hooks', 'pre-receive')
    mkdirSync(join(remote, 'hooks'), { recursive: true })
    writeFileSync(
      hook,
      `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_QUARANTINE_PATH\nif [ ! -f "${flag}" ]; then\n  touch "${flag}"\n  git --git-dir="${remote.replaceAll('\\', '/')}" update-ref refs/heads/main ${movedCommit} 2>>"${hookLog}"\n  echo "simulated remote head move" >&2\n  exit 1\nfi\nexit 0\n`,
      'utf8',
    )
    chmodSync(hook, 0o755)
    const result = await localPublisher.retryPending()
    expect(result).toHaveLength(1)
    expect(result[0]?.attempts).toBe(2)
    expect(result[0]?.status).toBe('published')
    expect(gitOk(['--git-dir', remote, 'rev-parse', `${result[0]?.commit}^`])).toBe(movedCommit)
    const stored = await readGenerationAtCommit(
      join(root, 'local', 'writer.git'),
      result[0]?.commit ?? '',
    )
    expect(stored.manifest.snapshot.parentId).toBe(moved.snapshot.generationId)
    expect(stored.manifest.snapshot.contentHash).toBe(local.snapshot.contentHash)
    expect(existsSync(flag)).toBe(true)
  })

  it('fails closed before publication for webhook rows, live rows, missing/corrupt history, and sentinel hits', async () => {
    const root = tempDir()
    const store = new MemoryCredentialStore()
    const sidecar = new WebhookDeliverySidecar(store)
    const generation = await makeBuild({
      document: 'guard memory',
      webhook: hookRow(SECRET_A, URL_A),
      store,
      sidecar,
    })
    const copy = (): Map<string, Uint8Array> => new Map(generation.files)
    expect(
      validateGenerationForPublication(generation.files, { sentinels: [SECRET_A] }),
    ).toMatchObject({
      schemaVersion: 1,
    })

    const withWebhookRows = copy()
    withWebhookRows.set('banks/webhooks.json', encoder.encode('[]'))
    expect(() => validateGenerationForPublication(withWebhookRows)).toThrowError(
      expect.objectContaining({ code: 'webhook-row-present' }),
    )

    const withLiveRow = copy()
    const opsPath = [...withLiveRow.keys()].find((path) =>
      path.endsWith('/data/async_operations.json'),
    )
    if (opsPath === undefined) throw new Error('missing async operations path')
    withLiveRow.set(
      opsPath,
      encoder.encode(
        JSON.stringify([{ operation_id: 'x', status: 'pending', operation_type: 'retain' }]),
      ),
    )
    expect(() => validateGenerationForPublication(withLiveRow)).toThrowError(
      expect.objectContaining({ code: 'live-operation-row' }),
    )

    const missingHistory = copy()
    missingHistory.delete('operation-history.json')
    expect(() => validateGenerationForPublication(missingHistory)).toThrowError(
      expect.objectContaining({ code: 'missing-history-artifact' }),
    )

    const corruptHistory = copy()
    corruptHistory.set(
      'operation-history.json',
      encoder.encode(JSON.stringify({ schemaVersion: 1, entries: [] })),
    )
    expect(() => validateGenerationForPublication(corruptHistory)).toThrowError(
      expect.objectContaining({ code: 'history-checksum-mismatch' }),
    )

    const sentinel = copy()
    const docPath = [...sentinel.keys()].find((path) => path.endsWith('/documents/000000.json'))
    if (docPath === undefined) throw new Error('missing document path')
    sentinel.set(docPath, encoder.encode(JSON.stringify({ text: `hit ${SECRET_A}` })))
    expect(() =>
      validateGenerationForPublication(sentinel, { sentinels: [SECRET_A] }),
    ).toThrowError(expect.objectContaining({ code: 'sentinel-hit' }))

    const tampered = new Map(generation.files)
    const tamperedDoc = [...tampered.keys()].find((path) => path.endsWith('/documents/000000.json'))
    if (tamperedDoc === undefined) throw new Error('missing tampered document path')
    tampered.set(tamperedDoc, encoder.encode(JSON.stringify({ text: `hit ${SECRET_A}` })))
    const publisher = makePublisher(join(root, 'guard'), join(root, 'remote.git'), {
      readSentinels: async () => [SECRET_A],
    })
    await expect(publisher.publish({ ...generation, files: tampered })).rejects.toBeInstanceOf(
      GenerationError,
    )
    expect(existsSync(join(root, 'remote.git'))).toBe(false)
  })
})
