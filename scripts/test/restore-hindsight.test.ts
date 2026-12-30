import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { rootDir } from '../lib/workspace.ts'

/**
 * The restore script is exercised as a real process against a fixture export
 * tree; `pwsh` availability is the same prerequisite the other PowerShell
 * checks have.
 */

const SCRIPT = join(rootDir, 'restore-hindsight.ps1')
const PWSH = process.env.PWSH ?? 'pwsh'
const hasPwsh =
  spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
    stdio: 'ignore',
  }).status === 0

/** Whether an executable is on PATH, without running it. */
function onPath(command: string): boolean {
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  return (process.env.PATH ?? '')
    .split(delimiter)
    .some((directory) => extensions.some((ext) => existsSync(join(directory, command + ext))))
}

/** Running the real runtime would start the owner's daemon; never do that from a test. */
const hasHindsightEmbed = onPath('hindsight-embed')
const hasHindsightAdmin = onPath('hindsight-admin')

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hindsight-restore-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (!dir.startsWith(tmpdir())) throw new Error(`refusing to remove ${dir}`)
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    } catch {
      // Windows keeps read-only Git object files briefly; %TEMP% may clean up.
    }
  }
})

function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export interface FixtureOptions {
  includeHistory?: boolean
  operations?: Array<Record<string, unknown>>
  operationCount?: number
}

export interface FixtureBank {
  bankId: string
  folder: string
  counts: {
    documents: number
    facts: number
    observations: number
    mental_models: number
    knowledge_pages: number
  }
}

/** Write one bank folder and its metadata exactly as the exporter does. */
function writeBank(
  root: string,
  folder: string,
  bankId: string,
  options: FixtureOptions,
): FixtureBank {
  const dir = join(root, 'banks', folder)
  mkdirSync(join(dir, 'documents'), { recursive: true })
  const counts = {
    documents: 1,
    facts: 2,
    observations: 0,
    mental_models: 0,
    knowledge_pages: 1,
  }
  const manifest = {
    schema_version: 1,
    source_bank_id: bankId,
    exported_at: '2026-10-29T12:00:00Z',
    archive_type: 'bank',
    document_count: counts.documents,
    fact_count: counts.facts,
    observation_count: counts.observations,
    mental_model_count: counts.mental_models,
    knowledge_page_count: counts.knowledge_pages,
    directive_count: 0,
    webhook_count: 0,
    includes_history: options.includeHistory === true,
    attachment_count: 0,
    ...(options.operations !== undefined
      ? { operation_count: options.operationCount ?? options.operations.length }
      : {}),
  }
  const files: Record<string, string> = {
    'manifest.json': JSON.stringify(manifest),
    'documents/000000.json': JSON.stringify({
      id: 'doc-1',
      chunks: [{ chunk_index: 0, chunk_text: `memory for ${bankId}` }],
      facts: [],
    }),
    'observations.json': '[]',
    'mental_models.json': '[]',
    'knowledge_pages.json': JSON.stringify([{ id: 'page-1', kind: 'page', name: 'Repo' }]),
  }
  if (options.includeHistory === true) {
    files['history/audit_log.json'] = '[]'
  }
  if (options.operations !== undefined) {
    files['data/async_operations.json'] = JSON.stringify(options.operations)
  }
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(dir, ...path.split('/'))
    mkdirSync(join(absolute, '..'), { recursive: true })
    writeFileSync(absolute, content)
  }
  const checksums: Record<string, string> = {}
  for (const [path, content] of Object.entries(files)) checksums[path] = sha256(content)
  const metadata = {
    schema_version: 1,
    bank_id: bankId,
    exported_at: '2026-10-29T12:00:00Z',
    operation_id: 'op-fixture',
    archive_schema_version: 1,
    archive_type: 'bank',
    counts,
    includes_history: options.includeHistory === true,
    includes_attachments: false,
    checksums,
  }
  writeFileSync(join(dir, 'export.json'), JSON.stringify(metadata, null, 2))
  return { bankId, folder, counts }
}

/** Write the repository index and return the export root. */
function writeFixture(
  root: string,
  banks: Array<{ folder: string; bankId: string }>,
  options: FixtureOptions = {},
): FixtureBank[] {
  const fixtures = banks.map((bank) => writeBank(root, bank.folder, bank.bankId, options))
  writeFileSync(
    join(root, 'index.json'),
    JSON.stringify(
      {
        schema_version: 1,
        updated_at: '2026-10-29T12:00:00Z',
        content_hash: 'fixture',
        banks: fixtures.map((bank) => ({
          bank_id: bank.bankId,
          folder: bank.folder,
          exported_at: '2026-10-29T12:00:00Z',
          operation_id: 'op-fixture',
          documents: bank.counts.documents,
          facts: bank.counts.facts,
          metadata_sha256: 'fixture',
        })),
      },
      null,
      2,
    ),
  )
  return fixtures
}

interface GenerationFixture {
  bankId: string
  folder: string
}

/** Write one complete sanitized generation with history, attachments and inert operation history. */
function writeGeneration(
  root: string,
  options: { finishedOperations?: number } = {},
): GenerationFixture {
  const bankId = 'coding-agent::legacy'
  const folder = 'coding-agent%3A%3Alegacy-12345678'
  const dir = join(root, 'banks', folder)
  mkdirSync(join(dir, 'documents'), { recursive: true })
  const finishedOperations = options.finishedOperations ?? 0
  const finishedRows = Array.from({ length: finishedOperations }, (_, index) => ({
    operation_id: `finished-${index + 1}`,
    bank_id: bankId,
    operation_type: 'retain',
    status: 'completed',
    created_at: '2026-12-30T11:30:00Z',
    updated_at: '2026-12-30T11:31:00Z',
    completed_at: '2026-12-30T11:31:00Z',
  }))
  const manifest = {
    schema_version: 1,
    source_bank_id: bankId,
    exported_at: '2026-12-30T12:00:00Z',
    archive_type: 'bank',
    document_count: 1,
    fact_count: 2,
    observation_count: 0,
    mental_model_count: 1,
    knowledge_page_count: 1,
    directive_count: 1,
    webhook_count: 0,
    attachment_count: 1,
    operation_count: finishedOperations,
    includes_history: true,
    scope: { data: true, bank_config: true, history: true },
  }
  const files: Record<string, string | Buffer> = {
    'manifest.json': JSON.stringify(manifest),
    'documents/000000.json': JSON.stringify({ id: 'doc-1', original_text: 'full memory' }),
    'observations.json': '[]',
    'mental_models.json': JSON.stringify([{ id: 'model-1' }]),
    'mental_model_history.json': '[]',
    'knowledge_pages.json': JSON.stringify([{ id: 'page-1', name: 'Repo' }]),
    'directives.json': JSON.stringify([{ id: 'directive-1', content: 'keep' }]),
    'banks.json': JSON.stringify([{ bank_id: bankId }]),
    'attachments.json': JSON.stringify([{ bank_id: bankId, entry: 'blobs/000000.bin' }]),
    'blobs/000000.bin': Buffer.from([0, 1, 2, 3, 255]),
    'history/audit_log.json': JSON.stringify([{ action: 'retain' }]),
    'history/llm_requests.json': JSON.stringify([{ safe: true }]),
    'data/async_operations.json': JSON.stringify(finishedRows),
  }
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(dir, ...path.split('/'))
    mkdirSync(join(absolute, '..'), { recursive: true })
    writeFileSync(absolute, content)
  }
  const operationHistory = `${JSON.stringify(
    {
      schemaVersion: 1,
      entries: [
        {
          operationId: 'op-pending',
          bankId,
          taskType: 'webhook_delivery',
          status: 'pending',
          createdAt: '2026-12-30T11:00:00Z',
          updatedAt: '2026-12-30T11:01:00Z',
          completedAt: null,
          attempts: 1,
          webhookId: 'wh-1',
          eventId: 'evt-1',
          summary: { safe: true },
        },
      ],
    },
    null,
    2,
  )}\n`
  writeFileSync(join(root, 'operation-history.json'), operationHistory)
  const checksums: Record<string, string> = {}
  for (const [path, content] of Object.entries(files)) {
    checksums[`banks/${folder}/${path}`] = sha256(content)
  }
  checksums['operation-history.json'] = sha256(operationHistory)
  const generation = {
    schemaVersion: 1,
    snapshot: {
      schemaVersion: 1,
      generationId: 'snap-fixture',
      parentId: null,
      ancestorIds: [],
      contentHash: 'fixture-content',
      checksums,
      banks: [{ bankId, exportedAt: '2026-12-30T12:00:00Z' }],
      writer: { nodeId: 'pc-1', generation: 0 },
      logicalClock: 1,
      createdAt: '2026-12-30T12:00:00Z',
    },
    banks: [{ bankId, folder, webhooks: [] }],
    operationHistory: {
      schemaVersion: 1,
      file: 'operation-history.json',
      checksum: sha256(operationHistory),
      count: 1,
    },
  }
  writeFileSync(join(root, 'generation.json'), JSON.stringify(generation, null, 2))
  return { bankId, folder }
}

/** Rewrite operation history and keep both generation checksums consistent. */
function rewriteOperationHistory(root: string, artifact: unknown, count?: number): void {
  const content = `${JSON.stringify(artifact, null, 2)}\n`
  writeFileSync(join(root, 'operation-history.json'), content)
  const generation = JSON.parse(readFileSync(join(root, 'generation.json'), 'utf8')) as {
    snapshot: { checksums: Record<string, string> }
    operationHistory: { checksum: string; count: number }
  }
  const entries = (artifact as { entries?: unknown }).entries
  generation.operationHistory.checksum = sha256(content)
  generation.operationHistory.count = Array.isArray(entries)
    ? entries.length
    : (count ?? generation.operationHistory.count)
  generation.snapshot.checksums['operation-history.json'] = sha256(content)
  writeFileSync(join(root, 'generation.json'), JSON.stringify(generation, null, 2))
}

interface ScriptResult {
  code: number | null
  stdout: string
  stderr: string
}

function runScriptWith(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
): Promise<ScriptResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', script, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += String(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function runScript(args: string[], env: NodeJS.ProcessEnv = {}): Promise<ScriptResult> {
  return runScriptWith(SCRIPT, args, env)
}

/** A stand-in `hindsight-admin` that records its arguments and succeeds. */
function adminStub(windows: boolean, log: string): string {
  return windows
    ? `@echo %* >> "${log}"\r\n@exit /b 0\r\n`
    : `#!/bin/sh\necho "$@" >> "${log}"\nexit 0\n`
}

interface RecordedRequest {
  method: string
  path: string
  query: URLSearchParams
  body: Buffer
}

interface FakeApi {
  url: string
  banks: Set<string>
  requests: RecordedRequest[]
  close(): Promise<void>
}

const DEFAULT_IMPORT_COUNTS = {
  documents_imported: 1,
  facts_imported: 2,
  observations_imported: 0,
  mental_models_imported: 0,
  knowledge_pages_imported: 1,
  directives_imported: 0,
  attachments_imported: 0,
  operations_imported: 0,
  history_rows_imported: 0,
}

/** A stand-in for the documented Hindsight REST surface used by the restore path. */
async function startFakeApi(
  options: {
    banks?: string[]
    counts?: Record<string, number>
    healthy?: boolean
    pageSize?: number
    history?: { audit?: unknown[]; llm?: unknown[] }
  } = {},
): Promise<FakeApi> {
  const banks = new Set(options.banks ?? [])
  const historyRows = {
    audit: options.history?.audit ?? [{ id: 'audit-1' }],
    llm: options.history?.llm ?? [{ id: 'llm-1' }],
  }
  const requests: RecordedRequest[] = []
  const operations = new Map<string, { counts: Record<string, number> }>()
  const pageSize = options.pageSize ?? 100
  let sequence = 0
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = Buffer.concat(chunks)
      const method = request.method ?? 'GET'
      requests.push({ method, path: url.pathname, query: url.searchParams, body })
      const segments = url.pathname.split('/').filter((segment) => segment !== '')
      const send = (status: number, payload: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(payload))
      }

      if (method === 'GET' && url.pathname === '/health') {
        send(200, {
          status: options.healthy === false ? 'unhealthy' : 'healthy',
          database: 'connected',
        })
        return
      }
      if (method === 'GET' && segments.length === 3 && segments[2] === 'banks') {
        const offset = Number(url.searchParams.get('offset') ?? '0')
        const ids = [...banks].sort()
        send(200, {
          banks: ids.slice(offset, offset + pageSize).map((bank_id) => ({ bank_id })),
          total: ids.length,
          limit: pageSize,
          offset,
        })
        return
      }
      if (segments[0] === 'v1' && segments[2] === 'banks' && segments[3] !== undefined) {
        const bank = decodeURIComponent(segments[3] ?? '')
        if (method === 'GET' && (segments[4] === 'audit-logs' || segments[4] === 'llm-requests')) {
          const rows = segments[4] === 'audit-logs' ? historyRows.audit : historyRows.llm
          const offset = Number(url.searchParams.get('offset') ?? '0')
          const limit = Number(url.searchParams.get('limit') ?? '100')
          send(200, {
            items: rows.slice(offset, offset + limit),
            total: rows.length,
            limit,
            offset,
          })
          return
        }
        if (method === 'PUT' && segments.length === 4) {
          banks.add(bank)
          send(200, { bank_id: bank, name: bank, disposition: {}, mission: '' })
          return
        }
        if (method === 'DELETE' && segments.length === 4) {
          banks.delete(bank)
          send(200, {})
          return
        }
        if (method === 'POST' && segments[4] === 'transfer' && segments[5] === 'import') {
          sequence += 1
          const operationId = `op-${sequence}`
          operations.set(operationId, {
            counts: { ...DEFAULT_IMPORT_COUNTS, ...options.counts },
          })
          send(202, { operation_id: operationId, status: 'pending' })
          return
        }
        if (method === 'GET' && segments[4] === 'operations' && segments[5] !== undefined) {
          const operation = operations.get(decodeURIComponent(segments[5] ?? ''))
          send(200, {
            operation_id: segments[5],
            status: 'completed',
            result_metadata: operation?.counts ?? DEFAULT_IMPORT_COUNTS,
            error_message: null,
          })
          return
        }
      }
      send(404, { detail: `no route for ${method} ${url.pathname}` })
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    banks,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

function importRequest(api: FakeApi): RecordedRequest | undefined {
  return api.requests.find((request) => request.path.endsWith('/transfer/import'))
}

describe.skipIf(!hasPwsh)('restore-hindsight.ps1', () => {
  it('rebuilds each archive, inspects it, and changes no bank in dry-run mode', async () => {
    const root = tempDir()
    writeFixture(root, [
      { folder: 'bank-one', bankId: 'coding-agent::one' },
      { folder: 'bank-two', bankId: 'coding-agent::two' },
    ])
    const before = readFileSync(join(root, 'banks', 'bank-one', 'export.json'), 'utf8')
    const archives = join(tempDir(), 'rebuilt')
    // A recording endpoint proves a dry run sends nothing at all.
    const requests: string[] = []
    const server: Server = createServer((request, response) => {
      requests.push(`${request.method ?? 'GET'} ${request.url ?? '/'}`)
      response.writeHead(500)
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    try {
      const port = (server.address() as AddressInfo).port
      const result = await runScript([
        '-From',
        root,
        '-DryRun',
        '-ArchiveOut',
        archives,
        '-ApiUrl',
        `http://127.0.0.1:${port}`,
      ])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain(
        "would restore bank 'coding-agent::one' into 'coding-agent::one'",
      )
      expect(result.stdout).toContain(
        "would restore bank 'coding-agent::two' into 'coding-agent::two'",
      )
      expect(result.stdout).toMatch(/1 documents, 2 facts/)
      expect(result.stdout).toContain('done')
      expect(requests).toHaveLength(0)

      // The rebuilt archive is a real ZIP with the stored entries and bytes.
      const entry = join(rootDir, 'packages/plugin-hindsight/lib/index.js')
      const { unpackArchive } = (await import(pathToFileURL(entry).href)) as {
        unpackArchive: (zip: Uint8Array) => Map<string, Uint8Array>
      }
      const zip = new Uint8Array(readFileSync(join(archives, 'bank-one.zip')))
      const entries = unpackArchive(zip)
      expect([...entries.keys()].sort()).toEqual([
        'documents/000000.json',
        'knowledge_pages.json',
        'manifest.json',
        'mental_models.json',
        'observations.json',
      ])
      expect(entries.has('export.json')).toBe(false)
      const document = new TextDecoder().decode(entries.get('documents/000000.json'))
      expect(document).toBe(
        readFileSync(join(root, 'banks', 'bank-one', 'documents', '000000.json'), 'utf8'),
      )
      // The script writes nothing into the export tree it reads.
      expect(readFileSync(join(root, 'banks', 'bank-one', 'export.json'), 'utf8')).toBe(before)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('reports a checksum mismatch and exits non-zero', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    writeFileSync(join(root, 'banks', 'bank-one', 'documents', '000000.json'), '{"tampered":true}')
    const result = await runScript(['-From', root, '-DryRun'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('checksum mismatch for documents/000000.json')
  })

  it('validates a full generation archive with history, attachments and inert operation history', async () => {
    const root = tempDir()
    const fixture = writeGeneration(root)
    const archives = join(tempDir(), 'rebuilt')
    const requests: string[] = []
    const server: Server = createServer((request, response) => {
      requests.push(`${request.method ?? 'GET'} ${request.url ?? '/'}`)
      response.writeHead(500)
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    try {
      const port = (server.address() as AddressInfo).port
      const result = await runScript([
        '-From',
        root,
        '-DryRun',
        '-ArchiveOut',
        archives,
        '-ApiUrl',
        `http://127.0.0.1:${port}`,
      ])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain(`would restore bank '${fixture.bankId}'`)
      expect(result.stdout).toContain('1 attachments')
      expect(result.stdout).toContain('operation-history.json')
      expect(result.stdout).toContain('1 inert operation-history entries')
      expect(requests).toHaveLength(0)
      const entry = join(rootDir, 'packages/plugin-hindsight/lib/index.js')
      const { unpackArchive } = (await import(pathToFileURL(entry).href)) as {
        unpackArchive: (zip: Uint8Array) => Map<string, Uint8Array>
      }
      const entries = unpackArchive(
        new Uint8Array(readFileSync(join(archives, `${fixture.folder}.zip`))),
      )
      const names = [...entries.keys()].sort()
      expect(names).toContain('manifest.json')
      expect(names).toContain('history/audit_log.json')
      expect(names).toContain('history/llm_requests.json')
      expect(names).toContain('attachments.json')
      expect(names).toContain('blobs/000000.bin')
      expect(names).toContain('directives.json')
      expect(names).not.toContain('generation.json')
      expect(names).not.toContain('operation-history.json')
      expect(names).not.toContain('export.json')
      expect([...(entries.get('blobs/000000.bin') ?? [])]).toEqual([0, 1, 2, 3, 255])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('restores a full generation with history and attachments through the API', async () => {
    const root = tempDir()
    const fixture = writeGeneration(root)
    const api = await startFakeApi({
      banks: [],
      counts: { attachments_imported: 1, directives_imported: 1, mental_models_imported: 1 },
    })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain(`restored bank '${fixture.bankId}'`)
      const submit = importRequest(api)
      expect(submit?.query.get('include_history')).toBe('true')
      const body = submit?.body ?? Buffer.alloc(0)
      expect(body.includes(Buffer.from('history/audit_log.json'))).toBe(true)
      expect(body.includes(Buffer.from('attachments.json'))).toBe(true)
      expect(body.includes(Buffer.from('blobs/000000.bin'))).toBe(true)
      expect(body.includes(Buffer.from('operation-history.json'))).toBe(false)
    } finally {
      await api.close()
    }
  })

  it('rejects a restore when archived finished operations were not imported', async () => {
    const root = tempDir()
    writeGeneration(root, { finishedOperations: 1 })
    const api = await startFakeApi({
      banks: [],
      counts: {
        attachments_imported: 1,
        directives_imported: 1,
        mental_models_imported: 1,
        operations_imported: 0,
      },
    })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code).toBe(3)
      expect(result.stderr).toContain('imported counts differ from the manifest')
      expect(result.stderr).toContain('operations: expected 1, imported 0')
    } finally {
      await api.close()
    }
  })

  it('rejects a restore when archived history rows are missing after import', async () => {
    const root = tempDir()
    writeGeneration(root)
    const api = await startFakeApi({
      banks: [],
      counts: {
        attachments_imported: 1,
        directives_imported: 1,
        mental_models_imported: 1,
      },
      history: { audit: [], llm: [{ id: 'llm-1' }] },
    })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code).toBe(3)
      expect(result.stderr).toContain('imported history counts differ from the archive')
      expect(result.stderr).toContain('audit log: expected 1, imported 0')
    } finally {
      await api.close()
    }
  })

  it('restores a full generation from a private remote clone ignoring git metadata', async () => {
    const root = tempDir()
    const bare = join(root, 'remote.git')
    execFileSync('git', ['init', '--bare', '--initial-branch=main', bare], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const seed = join(root, 'seed')
    execFileSync('git', ['clone', bare, seed], { stdio: ['ignore', 'pipe', 'pipe'] })
    const fixture = writeGeneration(seed)
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Seed',
      GIT_AUTHOR_EMAIL: 'seed@localhost',
      GIT_COMMITTER_NAME: 'Seed',
      GIT_COMMITTER_EMAIL: 'seed@localhost',
      GIT_TERMINAL_PROMPT: '0',
    }
    execFileSync('git', ['add', '--all'], {
      cwd: seed,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync('git', ['commit', '--message', 'full generation'], {
      cwd: seed,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync('git', ['push', 'origin', 'HEAD'], {
      cwd: seed,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    rmSync(seed, { recursive: true, force: true })
    const api = await startFakeApi({
      banks: [],
      counts: { attachments_imported: 1, directives_imported: 1, mental_models_imported: 1 },
    })
    try {
      const result = await runScript(['-Repo', bare, '-ApiUrl', api.url])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain(`restored bank '${fixture.bankId}'`)
      expect(importRequest(api)?.query.get('include_history')).toBe('true')
    } finally {
      await api.close()
    }
  })

  it('rejects a generation whose metadata disagrees with its bank manifest', async () => {
    const root = tempDir()
    writeGeneration(root)
    const generation = JSON.parse(readFileSync(join(root, 'generation.json'), 'utf8')) as {
      banks: Array<{ bankId: string }>
    }
    if (generation.banks[0] !== undefined) generation.banks[0].bankId = 'coding-agent::other'
    writeFileSync(join(root, 'generation.json'), JSON.stringify(generation, null, 2))
    const result = await runScript(['-From', root, '-DryRun'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('generation metadata mismatch')
    expect(result.stderr).toContain('coding-agent::other')
  })

  it('rejects a tampered operation-history artifact before importing', async () => {
    const root = tempDir()
    writeGeneration(root)
    const generation = JSON.parse(readFileSync(join(root, 'generation.json'), 'utf8')) as {
      operationHistory: { checksum: string }
    }
    generation.operationHistory.checksum = '0'.repeat(64)
    writeFileSync(join(root, 'generation.json'), JSON.stringify(generation, null, 2))
    const result = await runScript(['-From', root, '-DryRun'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('operation-history.json checksum mismatch')
  })

  it('rejects malformed operation-history entries before contacting Hindsight', async () => {
    const validEntry = {
      operationId: 'op-pending',
      bankId: 'coding-agent::legacy',
      taskType: 'webhook_delivery',
      status: 'pending',
      createdAt: null,
      updatedAt: null,
      completedAt: null,
      attempts: 1,
      webhookId: null,
      eventId: null,
      summary: {},
    }
    const cases: Array<{
      name: string
      artifact: unknown
      message: string
      count?: number
    }> = [
      {
        name: 'null entry',
        artifact: { schemaVersion: 1, entries: [null] },
        message: 'operation-history.json contains an invalid inert entry',
      },
      {
        name: 'object entries',
        artifact: { schemaVersion: 1, entries: {} },
        message: 'operation-history.json has an unsupported schema',
        count: 1,
      },
      {
        name: 'completed status',
        artifact: { schemaVersion: 1, entries: [{ ...validEntry, status: 'completed' }] },
        message: 'operation-history.json contains an invalid inert entry',
      },
      {
        name: 'zero attempts',
        artifact: { schemaVersion: 1, entries: [{ ...validEntry, attempts: 0 }] },
        message: 'operation-history.json contains an invalid inert entry',
      },
      {
        name: 'missing summary object',
        artifact: { schemaVersion: 1, entries: [{ ...validEntry, summary: null }] },
        message: 'operation-history.json contains an invalid inert entry',
      },
      {
        name: 'uppercase status value',
        artifact: { schemaVersion: 1, entries: [{ ...validEntry, status: 'PENDING' }] },
        message: 'operation-history.json contains an invalid inert entry',
      },
      {
        name: 'wrong-case schema key',
        artifact: { SchemaVersion: 1, entries: [] },
        message: 'operation-history.json has an unsupported schema',
      },
      {
        name: 'wrong-case entries key',
        artifact: { schemaVersion: 1, Entries: [validEntry] },
        message: 'operation-history.json has an unsupported schema',
      },
    ]
    for (const key of [
      'operationId',
      'taskType',
      'bankId',
      'createdAt',
      'updatedAt',
      'completedAt',
      'attempts',
      'webhookId',
      'eventId',
      'summary',
      'status',
    ]) {
      const renamed: Record<string, unknown> = { ...validEntry }
      const value = renamed[key]
      delete renamed[key]
      renamed[key.charAt(0).toUpperCase() + key.slice(1)] = value
      cases.push({
        name: `wrong-case ${key} key`,
        artifact: { schemaVersion: 1, entries: [renamed] },
        message: 'operation-history.json contains an invalid inert entry',
      })
    }
    for (const testCase of cases) {
      const root = tempDir()
      writeGeneration(root)
      rewriteOperationHistory(root, testCase.artifact, testCase.count)
      const result = await runScript(['-From', root, '-ApiUrl', 'http://127.0.0.1:9'])
      expect(result.code, testCase.name).toBe(1)
      expect(result.stderr, testCase.name).toContain(testCase.message)
    }
  })

  it('rejects a stored file that no checksum covers', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    writeFileSync(
      join(root, 'banks', 'bank-one', 'documents', '000001.json'),
      JSON.stringify({ id: 'doc-2' }),
    )
    const result = await runScript(['-From', root, '-DryRun'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('file(s) without a checksum in export.json')
  })

  it('rejects a bank id that the tree does not contain', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const result = await runScript(['-From', root, '-Bank', 'missing-bank', '-DryRun'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('bank(s) not found in the export tree: missing-bank')
  })

  it('restores an absent bank and verifies the imported counts', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const api = await startFakeApi({ banks: [] })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain("restored bank 'coding-agent::one' -> 'coding-agent::one'")
      const submit = importRequest(api)
      expect(submit).toBeDefined()
      expect(submit?.method).toBe('POST')
      expect(submit?.query.get('mode')).toBe('restore')
      expect(submit?.query.get('target_bank_id')).toBe('coding-agent::one')
      // The multipart body carries a real ZIP under the documented `file` field.
      const body = submit?.body ?? Buffer.alloc(0)
      expect(/name="?file"?/u.test(body.toString('latin1'))).toBe(true)
      expect(body.includes(Buffer.from('PK\x03\x04', 'latin1'))).toBe(true)
      // The operation bank is temporary and leaves no bank behind.
      const created = api.requests.filter(
        (request) => request.method === 'PUT' && request.path.startsWith('/v1/default/banks/'),
      )
      expect(created).toHaveLength(1)
      expect(created[0]?.path).toMatch(/^\/v1\/default\/banks\/hindsight-restore-[0-9a-f]{8}$/)
      expect(api.banks.size).toBe(0)
      const deleted = api.requests.filter((request) => request.method === 'DELETE')
      expect(deleted).toHaveLength(1)
    } finally {
      await api.close()
    }
  })

  it('restores a mixed legacy archive with finished and pending operations', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }], {
      operations: [
        {
          operation_id: 'op-completed',
          bank_id: 'coding-agent::one',
          operation_type: 'retain',
          status: 'completed',
          created_at: '2026-10-29T12:00:00Z',
        },
        {
          operation_id: 'op-pending',
          bank_id: 'coding-agent::one',
          operation_type: 'retain',
          status: 'pending',
          created_at: '2026-10-29T12:00:00Z',
        },
      ],
      operationCount: 2,
    })
    const api = await startFakeApi({
      banks: [],
      counts: { operations_imported: 1 },
    })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain("restored bank 'coding-agent::one' -> 'coding-agent::one'")
      expect(importRequest(api)).toBeDefined()
    } finally {
      await api.close()
    }
  })

  it('refuses to restore over an existing bank and names the merge option', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const api = await startFakeApi({ banks: ['coding-agent::one'] })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code).toBe(2)
      expect(result.stderr).toContain("target bank 'coding-agent::one' already exists")
      expect(result.stderr).toContain('-Mode merge')
      expect(importRequest(api)).toBeUndefined()
    } finally {
      await api.close()
    }
  })

  it('restores one bank under a new id with history and skips the count check', async () => {
    const root = tempDir()
    writeFixture(root, [
      { folder: 'bank-one', bankId: 'coding-agent::one' },
      { folder: 'bank-two', bankId: 'coding-agent::two' },
    ])
    // A mismatched count would fail verification; -SkipVerify must ignore it.
    const api = await startFakeApi({ banks: [], counts: { documents_imported: 9 } })
    try {
      const result = await runScript([
        '-From',
        root,
        '-ApiUrl',
        api.url,
        '-Bank',
        'coding-agent::one',
        '-TargetBank',
        'coding-agent::one-restored',
        '-IncludeHistory',
        '-SkipVerify',
      ])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain(
        "restored bank 'coding-agent::one' -> 'coding-agent::one-restored'",
      )
      expect(result.stdout).not.toContain('coding-agent::two')
      const imports = api.requests.filter((request) => request.path.endsWith('/transfer/import'))
      expect(imports).toHaveLength(1)
      expect(imports[0]?.query.get('mode')).toBe('restore')
      expect(imports[0]?.query.get('target_bank_id')).toBe('coding-agent::one-restored')
      expect(imports[0]?.query.get('include_history')).toBe('true')
    } finally {
      await api.close()
    }
  })

  it('paginates the bank listing when the existing target is past the first page', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const filler = Array.from({ length: 100 }, (_, index) => `filler-${index}`)
    const api = await startFakeApi({ banks: [...filler, 'coding-agent::one'], pageSize: 100 })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code).toBe(2)
      expect(result.stderr).toContain("target bank 'coding-agent::one' already exists")
      const listings = api.requests.filter(
        (request) => request.method === 'GET' && request.path === '/v1/default/banks',
      )
      expect(listings.map((request) => request.query.get('offset'))).toEqual(['0', '100'])
      expect(importRequest(api)).toBeUndefined()
    } finally {
      await api.close()
    }
  })

  it('exits non-zero when imported counts differ from the manifest', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const api = await startFakeApi({ banks: [], counts: { documents_imported: 2 } })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url])
      expect(result.code).toBe(3)
      expect(result.stderr).toContain('imported counts differ from the manifest')
      expect(result.stderr).toContain('documents: expected 1, imported 2')
    } finally {
      await api.close()
    }
  })

  it('merges documents into an existing bank without a temporary bank', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const api = await startFakeApi({ banks: ['coding-agent::one'] })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url, '-Mode', 'merge'])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain("merged bank 'coding-agent::one': 1 documents imported")
      const submit = importRequest(api)
      expect(submit?.query.get('mode')).toBe('merge')
      expect(submit?.query.get('target_bank_id')).toBeNull()
      expect(api.requests.some((request) => request.method === 'PUT')).toBe(false)
      expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false)
    } finally {
      await api.close()
    }
  })

  it('refuses a merge into a bank that does not exist', async () => {
    const root = tempDir()
    writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const api = await startFakeApi({ banks: [] })
    try {
      const result = await runScript(['-From', root, '-ApiUrl', api.url, '-Mode', 'merge'])
      expect(result.code).toBe(1)
      expect(result.stderr).toContain("merge target 'coding-agent::one' does not exist")
      expect(importRequest(api)).toBeUndefined()
    } finally {
      await api.close()
    }
  })

  it('restores from a bare private remote when the local copy is gone', async () => {
    const root = tempDir()
    const bare = join(root, 'remote.git')
    execFileSync('git', ['init', '--bare', '--initial-branch=main', bare], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const seed = join(root, 'seed')
    execFileSync('git', ['clone', bare, seed], { stdio: ['ignore', 'pipe', 'pipe'] })
    writeFixture(seed, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Seed',
      GIT_AUTHOR_EMAIL: 'seed@localhost',
      GIT_COMMITTER_NAME: 'Seed',
      GIT_COMMITTER_EMAIL: 'seed@localhost',
      GIT_TERMINAL_PROMPT: '0',
    }
    execFileSync('git', ['add', '--all'], {
      cwd: seed,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync('git', ['commit', '--message', 'export'], {
      cwd: seed,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync('git', ['push', 'origin', 'HEAD'], {
      cwd: seed,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    // The local copy is gone; only the private remote remains.
    rmSync(seed, { recursive: true, force: true })

    const scratch = (): string[] =>
      readdirSync(tmpdir())
        .filter(
          (name) =>
            name.startsWith('hindsight-restore-') &&
            /^hindsight-restore-(?:[0-9a-f]{8}|[0-9a-f]{32}\.zip)$/u.test(name),
        )
        .sort()
    const before = new Set(scratch())
    const api = await startFakeApi({ banks: [] })
    try {
      const result = await runScript(['-Repo', bare, '-ApiUrl', api.url])
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain("restored bank 'coding-agent::one'")
      expect(importRequest(api)?.query.get('target_bank_id')).toBe('coding-agent::one')
      // The temporary clone and archive are cleaned up.
      expect(scratch().filter((name) => !before.has(name))).toEqual([])
    } finally {
      await api.close()
    }
  })

  it.skipIf(hasHindsightEmbed)(
    'falls back to hindsight-admin import-bank when the daemon is down',
    async () => {
      const root = tempDir()
      writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
      const stubDir = tempDir()
      const log = join(stubDir, 'admin.log')
      const windows = process.platform === 'win32'
      const stub = join(stubDir, windows ? 'hindsight-admin.cmd' : 'hindsight-admin')
      writeFileSync(stub, adminStub(windows, log))
      const closed = createServer()
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', () => resolve()))
      const port = (closed.address() as AddressInfo).port
      await new Promise<void>((resolve) => closed.close(() => resolve()))

      const result = await runScript(['-From', root, '-ApiUrl', `http://127.0.0.1:${port}`], {
        PATH: `${stubDir}${delimiter}${process.env.PATH ?? ''}`,
      })
      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain('falling back to hindsight-admin import-bank')
      const invocation = readFileSync(log, 'utf8')
      expect(invocation).toContain('import-bank')
      expect(invocation).toContain('--archive')
      expect(invocation).toContain('--target-bank')
      expect(invocation).toContain('coding-agent::one')
    },
  )

  it.skipIf(hasHindsightEmbed || hasHindsightAdmin)(
    'prints an offline command that still has its archive after exit',
    async () => {
      const root = tempDir()
      writeFixture(root, [{ folder: 'bank-one', bankId: 'coding-agent::one' }])
      const closed = createServer()
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', () => resolve()))
      const port = (closed.address() as AddressInfo).port
      await new Promise<void>((resolve) => closed.close(() => resolve()))
      const result = await runScript(['-From', root, '-ApiUrl', `http://127.0.0.1:${port}`])
      expect(result.code).toBe(4)
      expect(result.stderr).toContain('hindsight-admin is not installed')
      const kept = /--archive "([^"]+\.zip)"/u.exec(result.stderr)?.[1]
      expect(kept).toBeDefined()
      const archive = kept ?? ''
      try {
        expect(existsSync(archive), 'the printed archive must survive the exit').toBe(true)
        expect(readFileSync(archive).subarray(0, 2).toString('latin1')).toBe('PK')
      } finally {
        if (archive !== '') rmSync(archive, { force: true })
      }
    },
  )
})
