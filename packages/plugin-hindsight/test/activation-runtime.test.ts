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
  it('verifies imported counts per bank and every promised section before readiness', async () => {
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
    const operations = new Map<string, string>()
    let sequence = 0
    const server = createServer((request, response) => {
      request.resume()
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'GET' && url.pathname === '/v1/default/banks') {
        if (url.searchParams.get('limit') === '1') {
          send(response, 200, { banks: [{ bank_id: 'existing' }] })
        } else {
          send(response, 200, { banks: [{ bank_id: 'bank-1' }, { bank_id: 'bank-2' }] })
        }
        return
      }
      if (
        request.method === 'POST' &&
        url.pathname === '/v1/default/banks/__dsh_hindsight_restore_anchor__/transfer/import'
      ) {
        sequence += 1
        const operationId = `op-${sequence}`
        const target = url.searchParams.get('target_bank_id') ?? ''
        operations.set(operationId, target)
        const body = Buffer.from(JSON.stringify({ operation_id: operationId }))
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(body)
        return
      }
      if (
        request.method === 'GET' &&
        url.pathname.startsWith('/v1/default/banks/__dsh_hindsight_restore_anchor__/operations/')
      ) {
        const operationId = url.pathname.split('/').at(-1) ?? ''
        const bankId = operations.get(operationId) ?? ''
        const metadata = metadataByBank.get(bankId) ?? {}
        const body = Buffer.from(JSON.stringify({ status: 'completed', result_metadata: metadata }))
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(body)
        return
      }
      if (
        request.method === 'GET' &&
        (url.pathname.endsWith('/config') || url.pathname.endsWith('/documents'))
      ) {
        const body = Buffer.from(JSON.stringify({ ok: true }))
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(body)
        return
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
    } finally {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
    }
  })
})
