import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type RequestOptions as HttpsRequestOptions, request as httpsRequest } from 'node:https'
import { join, resolve, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  MESH_PSK_CIPHERS,
  MESH_RPC_PATH,
  type MeshPeerEndpoint,
  type MeshTlsConfig,
  MeshTransport,
} from '../src/transport.js'

interface TestTls {
  readonly ca: Buffer
  readonly cert: Buffer
  readonly key: Buffer
}

interface Pki {
  readonly a: TestTls
  readonly b: TestTls
  readonly unknown: TestTls
}

let fixtureRoot = ''
let pki: Pki

function runOpenssl(args: readonly string[], cwd: string): void {
  try {
    execFileSync('openssl', args, { cwd, stdio: 'pipe', windowsHide: true })
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString('utf8') ?? ''
    throw new Error(`openssl ${args.join(' ')} failed: ${stderr}`)
  }
}

function makeCa(dir: string, name: string): void {
  runOpenssl(
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.crt`,
      '-days',
      '2',
      '-sha256',
      '-subj',
      `/CN=${name}`,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
    ],
    dir,
  )
}

function makeLeaf(dir: string, caName: string, name: string, commonName: string): void {
  runOpenssl(
    [
      'req',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.csr`,
      '-subj',
      `/CN=${commonName}`,
    ],
    dir,
  )
  runOpenssl(
    [
      'x509',
      '-req',
      '-in',
      `${name}.csr`,
      '-CA',
      `${caName}.crt`,
      '-CAkey',
      `${caName}.key`,
      '-CAserial',
      `${name}.srl`,
      '-CAcreateserial',
      '-out',
      `${name}.crt`,
      '-days',
      '2',
      '-sha256',
      '-extfile',
      'leaf.ext',
    ],
    dir,
  )
}

function generatePki(dir: string): Pki {
  writeFileSync(
    join(dir, 'leaf.ext'),
    [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth,clientAuth',
      '',
    ].join('\n'),
  )
  makeCa(dir, 'ca')
  makeLeaf(dir, 'ca', 'node-a', 'node-a')
  makeLeaf(dir, 'ca', 'node-b', 'node-b')
  makeLeaf(dir, 'ca', 'node-unknown', 'node-unknown')
  const read = (name: string): Buffer => readFileSync(join(dir, name))
  const config = (certName: string): TestTls => ({
    ca: read('ca.crt'),
    cert: read(`${certName}.crt`),
    key: read(`${certName}.key`),
  })
  return {
    a: config('node-a'),
    b: config('node-b'),
    unknown: config('node-unknown'),
  }
}

async function startTlsNode(
  nodeId: string,
  tls: MeshTlsConfig,
  peers: readonly MeshPeerEndpoint[] = [],
): Promise<MeshTransport> {
  const transport = new MeshTransport({
    nodeId,
    host: '127.0.0.1',
    port: 0,
    tls,
    peers,
    requestTimeoutMs: 1000,
  })
  await transport.start()
  return transport
}

async function startPskNode(
  nodeId: string,
  key: Buffer,
  peers: readonly MeshPeerEndpoint[] = [],
): Promise<MeshTransport> {
  const transport = new MeshTransport({
    nodeId,
    host: '127.0.0.1',
    port: 0,
    psk: { key, identity: nodeId },
    peers,
    requestTimeoutMs: 1000,
  })
  await transport.start()
  return transport
}

function peer(id: string, port: number): MeshPeerEndpoint {
  return { id, host: '127.0.0.1', port }
}

interface RawResponse {
  readonly status: number
  readonly text: string
}

function rawRequest(
  port: number,
  options: Record<string, unknown>,
  envelope: unknown,
): Promise<RawResponse> {
  const body = JSON.stringify(envelope)
  return new Promise<RawResponse>((resolvePromise, reject) => {
    const request = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        path: MESH_RPC_PATH,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          connection: 'close',
        },
        agent: false,
        ...options,
      } as unknown as HttpsRequestOptions,
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          clearTimeout(timer)
          resolvePromise({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        })
        response.on('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
      },
    )
    const timer = setTimeout(() => {
      request.destroy(new Error('raw request timed out'))
    }, 3000)
    request.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    request.end(body)
  })
}

function rawTlsRequest(
  port: number,
  tls: { ca: Buffer; cert?: Buffer; key?: Buffer; serverCn: string },
  envelope: unknown,
): Promise<RawResponse> {
  return rawRequest(
    port,
    {
      ca: tls.ca,
      ...(tls.cert === undefined ? {} : { cert: tls.cert }),
      ...(tls.key === undefined ? {} : { key: tls.key }),
      rejectUnauthorized: true,
      servername: tls.serverCn,
      checkServerIdentity: (_hostname: string, certificate: { subject?: { CN?: string } }) => {
        return certificate.subject?.CN === tls.serverCn
          ? undefined
          : new Error('unexpected server CN')
      },
    },
    envelope,
  )
}

function rawPskRequest(
  port: number,
  key: Buffer,
  identity: string,
  envelope: unknown,
): Promise<RawResponse> {
  return rawRequest(
    port,
    {
      ciphers: MESH_PSK_CIPHERS,
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      rejectUnauthorized: false,
      pskCallback: () => ({ psk: key, identity }),
    },
    envelope,
  )
}

beforeAll(() => {
  execFileSync('openssl', ['version'], { stdio: 'pipe', windowsHide: true })
  const base = resolve('.tmp')
  mkdirSync(base, { recursive: true })
  fixtureRoot = mkdtempSync(join(base, 'mesh-core-transport-'))
  pki = generatePki(fixtureRoot)
})

afterAll(() => {
  const base = resolve('.tmp')
  const target = resolve(fixtureRoot)
  if (target.startsWith(`${base}${sep}`)) rmSync(target, { recursive: true, force: true })
})

describe('MeshTransport mutual TLS peer authorization', () => {
  it('rejects unauthenticated and unknown peers before handlers run', async () => {
    const server = await startTlsNode('node-b', pki.b, [peer('node-a', 1)])
    let calls = 0
    server.register('echo', (params) => {
      calls += 1
      return params
    })
    try {
      await expect(
        rawTlsRequest(
          server.port,
          { ca: pki.a.ca, serverCn: 'node-b' },
          {
            from: 'node-a',
            method: 'echo',
            params: { n: 1 },
          },
        ),
      ).rejects.toThrow()

      const unknown = await rawTlsRequest(
        server.port,
        { ca: pki.a.ca, cert: pki.unknown.cert, key: pki.unknown.key, serverCn: 'node-b' },
        { from: 'node-unknown', method: 'echo', params: { n: 2 } },
      )
      expect(unknown.status).toBe(403)
      expect(JSON.parse(unknown.text)).toMatchObject({
        ok: false,
        error: { code: 'unauthenticated' },
      })
      expect(calls).toBe(0)
    } finally {
      await server.stop()
    }
  })

  it('rejects an envelope sender that differs from the TLS certificate identity', async () => {
    const server = await startTlsNode('node-b', pki.b, [peer('node-a', 1)])
    const state: string[] = []
    server.register('mutate', (params, from) => {
      state.push(`${from}:${String(params)}`)
      return { ok: true }
    })
    try {
      const spoofed = await rawTlsRequest(
        server.port,
        { ca: pki.a.ca, cert: pki.a.cert, key: pki.a.key, serverCn: 'node-b' },
        { from: 'node-b', method: 'mutate', params: 'spoofed' },
      )
      expect(spoofed.status).toBe(403)
      expect(JSON.parse(spoofed.text)).toMatchObject({
        ok: false,
        error: { code: 'peer-mismatch' },
      })
      expect(state).toEqual([])
    } finally {
      await server.stop()
    }
  })

  it('lets a paired authorized peer call a handler with its authenticated identity', async () => {
    const server = await startTlsNode('node-b', pki.b, [peer('node-a', 1)])
    server.register('echo', (params, from) => ({ params, from }))
    const client = await startTlsNode('node-a', pki.a, [peer('node-b', server.port)])
    try {
      await expect(client.request('node-b', 'echo', { n: 7 })).resolves.toEqual({
        params: { n: 7 },
        from: 'node-a',
      })
    } finally {
      await client.stop()
      await server.stop()
    }
  })
})

describe('MeshTransport PSK identity binding', () => {
  it('binds the envelope sender to the authenticated PSK identity', async () => {
    const key = Buffer.alloc(32, 9)
    const server = await startPskNode('node-b', key, [peer('node-a', 1)])
    const calls: { params: unknown; from: string }[] = []
    server.register('echo', (params, from) => {
      calls.push({ params, from })
      return { params, from }
    })
    const client = await startPskNode('node-a', key, [peer('node-b', server.port)])
    try {
      await expect(client.request('node-b', 'echo', { n: 1 })).resolves.toEqual({
        params: { n: 1 },
        from: 'node-a',
      })

      const spoofed = await rawPskRequest(server.port, key, 'node-a', {
        from: 'node-b',
        method: 'echo',
        params: { n: 2 },
      })
      expect(spoofed.status).toBe(403)
      expect(JSON.parse(spoofed.text)).toMatchObject({
        ok: false,
        error: { code: 'peer-mismatch' },
      })

      await expect(
        rawPskRequest(server.port, key, 'node-z', {
          from: 'node-z',
          method: 'echo',
          params: { n: 3 },
        }),
      ).rejects.toThrow()
      expect(calls).toEqual([{ params: { n: 1 }, from: 'node-a' }])
    } finally {
      await client.stop()
      await server.stop()
    }
  })
})
