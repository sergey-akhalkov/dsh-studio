import { describe, expect, it } from 'vitest'
import {
  deriveOperatorKey,
  OPERATOR_METHODS,
  OperatorController,
  openMeshOperatorChannel,
  openMeshOperatorServer,
  parseAcceptancePeerSpec,
} from '../lib/hindsight-acceptance-operator.ts'

describe('Hindsight acceptance operator channel', () => {
  it('parses local identifiers and remote operator endpoints', () => {
    expect(parseAcceptancePeerSpec('pc-a')).toEqual({ id: 'pc-a' })
    expect(parseAcceptancePeerSpec('pc-b=192.168.1.11:47901')).toEqual({
      id: 'pc-b',
      host: '192.168.1.11',
      port: 47901,
    })
    expect(parseAcceptancePeerSpec('pc-c=[fd00::1]:47902')).toEqual({
      id: 'pc-c',
      host: 'fd00::1',
      port: 47902,
    })
    for (const invalid of [
      '',
      'bad id',
      'pc-a=host',
      'pc-a=host:0',
      'pc-a=host:70000',
      'a=b=c',
      'pc-a=host:12:34',
    ]) {
      expect(parseAcceptancePeerSpec(invalid), invalid).toBeUndefined()
    }
  })

  it('derives a key only from an operator secret with enough entropy', () => {
    expect(deriveOperatorKey(undefined)).toBeUndefined()
    expect(deriveOperatorKey('short')).toBeUndefined()
    const first = deriveOperatorKey('k'.repeat(32))
    const second = deriveOperatorKey('k'.repeat(32))
    expect(first?.length).toBe(32)
    expect(first?.equals(second as Buffer)).toBe(true)
    expect(first?.equals(deriveOperatorKey('m'.repeat(32)) as Buffer)).toBe(false)
  })

  it('maps controller operations to operator RPC methods over a fake channel', async () => {
    const calls: Array<{
      peerId: string
      method: string
      params: unknown
      timeoutMs: number | undefined
    }> = []
    let closed = false
    const controller = new OperatorController({
      request: async <T>(
        peerId: string,
        method: string,
        params?: unknown,
        timeoutMs?: number,
      ): Promise<T> => {
        calls.push({ peerId, method, params, timeoutMs })
        return { method } as T
      },
      close: async () => {
        closed = true
      },
    })
    await controller.describe('pc-b')
    await controller.prepare('pc-b', { nodeId: 'pc-b' })
    await controller.start('pc-b')
    await controller.stop('pc-b')
    await controller.status('pc-b')
    await controller.dispose()
    expect(calls.map((call) => call.method)).toEqual([
      OPERATOR_METHODS.describe,
      OPERATOR_METHODS.prepare,
      OPERATOR_METHODS.start,
      OPERATOR_METHODS.stop,
      OPERATOR_METHODS.status,
    ])
    expect(calls.every((call) => call.peerId === 'pc-b')).toBe(true)
    expect(calls[1]?.params).toEqual({ nodeId: 'pc-b' })
    expect(closed).toBe(true)
  })

  it('authenticates the operator channel with the shared PSK over the real mesh transport', async () => {
    const repoRoot = process.cwd()
    const key = deriveOperatorKey('operator-test-secret-'.padEnd(48, 'x')) as Buffer
    const wrongKey = deriveOperatorKey('another-operator-secret-'.padEnd(48, 'y')) as Buffer
    const server = await openMeshOperatorServer({
      repoRoot,
      nodeId: 'pc-b',
      host: '127.0.0.1',
      port: 0,
      key,
      onRequest: async (method, params) => ({ method, params }),
    })
    const client = await openMeshOperatorChannel({
      repoRoot,
      key,
      peers: [{ id: 'pc-b', host: '127.0.0.1', port: server.port }],
    })
    const outsider = await openMeshOperatorChannel({
      repoRoot,
      key: wrongKey,
      peers: [{ id: 'pc-b', host: '127.0.0.1', port: server.port }],
    })
    try {
      const controller = new OperatorController(client)
      await expect(controller.describe('pc-b')).resolves.toMatchObject({
        method: OPERATOR_METHODS.describe,
      })
      await expect(controller.prepare('pc-b', { nodeId: 'pc-b' })).resolves.toMatchObject({
        method: OPERATOR_METHODS.prepare,
        params: { nodeId: 'pc-b' },
      })
      await expect(outsider.request('pc-b', OPERATOR_METHODS.describe, {})).rejects.toBeTruthy()
    } finally {
      await outsider.close()
      await client.close()
      await server.close()
    }
  })
})
