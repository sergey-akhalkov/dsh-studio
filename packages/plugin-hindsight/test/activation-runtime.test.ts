import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type ExpectedComposition, HostHindsightActivationRuntime } from '../lib/index.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-runtime-adapter-'))
  tempDirs.push(directory)
  return directory
}

function send(response: import('node:http').ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(Buffer.from(JSON.stringify(body)))
}

describe('Host Hindsight activation runtime', () => {
  it('verifies anchor retention, per-bank counts, configuration and both history sections', async () => {
    const metadataByBank = new Map<string, Record<string, unknown>>([
      [
        'bank-1',
        {
          documents_imported: 2,
          facts_imported: 1,
          observations_imported: 0,
          mental_models_imported: 0,
          knowledge_pages_imported: 0,
          directives_imported: 0,
          attachments_imported: 0,
          operations_imported: 0,
          history_rows_imported: 5,
        },
      ],
      [
        'bank-2',
        {
          documents_imported: 1,
          facts_imported: 3,
          observations_imported: 2,
          mental_models_imported: 1,
          knowledge_pages_imported: 2,
          directives_imported: 1,
          attachments_imported: 1,
          operations_imported: 4,
        },
      ],
    ])
    const banks = new Set(['existing'])
    const configs = new Map<string, Record<string, unknown>>([
      [
        'bank-1',
        {
          name: 'Bank One',
          mission: 'Remember',
          disposition: { skepticism: 4, literalism: 2, empathy: 5 },
        },
      ],
      ['bank-2', { name: 'Bank Two' }],
    ])
    const auditByBank = new Map<string, Array<Record<string, unknown>>>([
      ['bank-1', [{ id: 'audit-1' }, { id: 'audit-2' }]],
    ])
    const llmByBank = new Map<string, Array<Record<string, unknown>>>([
      ['bank-1', [{ id: 'llm-1' }]],
    ])
    const operations = new Map<string, string>()
    let sequence = 0
    const server = createServer((request, response) => {
      request.resume()
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const parts = url.pathname.split('/').filter((part) => part !== '')
      if (request.method === 'GET' && url.pathname === '/v1/default/banks') {
        const all = [...banks].map((bankId) => ({
          bank_id: bankId,
          ...(configs.get(bankId) ?? {}),
        }))
        const limit = Number(url.searchParams.get('limit') ?? '100') || 100
        const offset = Number(url.searchParams.get('offset') ?? '0') || 0
        send(response, 200, {
          banks: all.slice(offset, offset + limit),
          total: all.length,
          limit,
          offset,
        })
        return
      }
      if (
        parts[0] === 'v1' &&
        parts[1] === 'default' &&
        parts[2] === 'banks' &&
        parts[3] !== undefined
      ) {
        const bankId = decodeURIComponent(parts[3])
        if (request.method === 'PUT' && parts.length === 4) {
          if (bankId.startsWith('_')) {
            send(response, 400, { detail: 'Bank id must not start with _' })
          } else if (banks.has(bankId)) {
            send(response, 409, { detail: 'already exists' })
          } else {
            banks.add(bankId)
            send(response, 200, { bank_id: bankId })
          }
          return
        }
        if (request.method === 'DELETE' && parts.length === 4) {
          banks.delete(bankId)
          send(response, 200, { deleted: true })
          return
        }
        if (request.method === 'POST' && parts[4] === 'transfer' && parts[5] === 'import') {
          if (!banks.has(bankId)) {
            send(response, 404, { detail: 'bank not found' })
            return
          }
          const target = url.searchParams.get('target_bank_id') ?? ''
          banks.add(target)
          sequence += 1
          const operationId = `op-${sequence}`
          operations.set(operationId, target)
          send(response, 200, { operation_id: operationId })
          return
        }
        if (request.method === 'GET' && parts[4] === 'operations' && parts[5] !== undefined) {
          const bankIdForOperation = operations.get(decodeURIComponent(parts[5])) ?? ''
          send(response, 200, {
            status: 'completed',
            result_metadata: metadataByBank.get(bankIdForOperation) ?? {},
          })
          return
        }
        if (request.method === 'GET' && parts[4] === 'config' && parts.length === 5) {
          const config = configs.get(bankId) ?? {}
          send(response, 200, { config, overrides: config })
          return
        }
        if (request.method === 'GET' && parts[4] === 'documents') {
          send(response, 200, { items: [] })
          return
        }
        if (request.method === 'GET' && parts[4] === 'audit-logs') {
          const items = auditByBank.get(bankId) ?? []
          const limit = Number(url.searchParams.get('limit') ?? '100') || 100
          const offset = Number(url.searchParams.get('offset') ?? '0') || 0
          send(response, 200, {
            bank_id: bankId,
            total: items.length,
            limit,
            offset,
            items: items.slice(offset, offset + limit),
          })
          return
        }
        if (request.method === 'GET' && parts[4] === 'llm-requests') {
          const items = llmByBank.get(bankId) ?? []
          const limit = Number(url.searchParams.get('limit') ?? '100') || 100
          const offset = Number(url.searchParams.get('offset') ?? '0') || 0
          send(response, 200, {
            bank_id: bankId,
            total: items.length,
            limit,
            offset,
            items: items.slice(offset, offset + limit),
          })
          return
        }
      }
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(Buffer.from('{"detail":"not found"}'))
    })
    await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const root = tempDir()
      const runtime = new HostHindsightActivationRuntime({
        rootDir: root,
        stateDir: join(root, 'state'),
        port,
        apiUrl: `http://127.0.0.1:${port}`,
      })
      await runtime.importBank({ bankId: 'bank-1', archive: new Uint8Array([1, 2, 3]) })
      await runtime.importBank({ bankId: 'bank-2', archive: new Uint8Array([4, 5, 6]) })
      await runtime.finishRestore()
      expect(banks.has('dsh-hindsight-restore-anchor')).toBe(false)
      const expected: ExpectedComposition = {
        inertOperations: 0,
        banks: [
          {
            bankId: 'bank-1',
            documents: 2,
            facts: 1,
            observations: 0,
            mentalModels: 0,
            knowledgePages: 0,
            directives: 0,
            attachments: 0,
            finishedOperations: 0,
            includesHistory: true,
            configuration: { name: 'Bank One', mission: 'Remember' },
            profile: {
              name: 'Bank One',
              mission: 'Remember',
              disposition: { skepticism: 4, literalism: 2, empathy: 5 },
            },
            history: {
              auditLogCount: 2,
              llmRequestCount: 1,
              auditLogIds: ['audit-1', 'audit-2'],
              llmRequestIds: ['llm-1'],
            },
          },
          {
            bankId: 'bank-2',
            documents: 1,
            facts: 3,
            observations: 2,
            mentalModels: 1,
            knowledgePages: 2,
            directives: 1,
            attachments: 1,
            finishedOperations: 4,
            includesHistory: false,
            configuration: { name: 'Bank Two' },
            history: {
              auditLogCount: 0,
              llmRequestCount: 0,
              auditLogIds: [],
              llmRequestIds: [],
            },
          },
        ],
      }
      const bank1 = expected.banks[0]
      const bank2 = expected.banks[1]
      if (bank1 === undefined || bank2 === undefined) throw new Error('fixture banks are missing')
      expect(await runtime.verifyComposition(expected)).toEqual({ ok: true })
      const wrongCount = await runtime.verifyComposition({
        ...expected,
        banks: [bank1, { ...bank2, facts: 9 }],
      })
      expect(wrongCount.ok).toBe(false)
      expect(wrongCount.errors?.join('\n')).toContain(
        'bank bank-2 facts count does not match the verified generation',
      )
      const missingHistory = await runtime.verifyComposition({
        ...expected,
        banks: [bank1, { ...bank2, includesHistory: true }],
      })
      expect(missingHistory.ok).toBe(false)
      expect(missingHistory.errors?.join('\n')).toContain(
        'bank bank-2 history import could not be verified',
      )
      const savedConfig = configs.get('bank-1') ?? {}
      configs.set('bank-1', {})
      const lostConfig = await runtime.verifyComposition(expected)
      expect(lostConfig.ok).toBe(false)
      expect(lostConfig.errors?.join('\n')).toContain(
        'bank bank-1 configuration field name does not match',
      )
      configs.set('bank-1', savedConfig)
      const savedAudit = auditByBank.get('bank-1') ?? []
      auditByBank.set('bank-1', [])
      const lostAudit = await runtime.verifyComposition(expected)
      expect(lostAudit.ok).toBe(false)
      expect(lostAudit.errors?.join('\n')).toContain(
        'bank bank-1 audit log count does not match the verified generation',
      )
      auditByBank.set('bank-1', savedAudit)
      expect(await runtime.verifyComposition(expected)).toEqual({ ok: true })

      const largeAudit = Array.from({ length: 10_001 }, (_, index) => ({
        id: `audit-${index}`,
      }))
      auditByBank.set('bank-1', largeAudit)
      for (let index = 3; index <= 101; index += 1) banks.add(`bank-${index}`)
      ;(
        runtime as unknown as {
          importMetadataByBank: Map<string, Record<string, unknown>>
        }
      ).importMetadataByBank.set('bank-101', {})
      const bank101 = {
        bankId: 'bank-101',
        documents: 0,
        facts: 0,
        observations: 0,
        mentalModels: 0,
        knowledgePages: 0,
        directives: 0,
        attachments: 0,
        finishedOperations: 0,
        includesHistory: false,
        configuration: {},
        history: {
          auditLogCount: 0,
          llmRequestCount: 0,
          auditLogIds: [],
          llmRequestIds: [],
        },
      }
      const large = {
        inertOperations: 0,
        banks: [
          {
            ...bank1,
            history: {
              ...bank1.history,
              auditLogCount: largeAudit.length,
              auditLogIds: largeAudit.map((entry) => entry.id),
            },
          },
          bank2,
          bank101,
        ],
      }
      expect(await runtime.verifyComposition(large)).toEqual({ ok: true })
    } finally {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
    }
  })
})
