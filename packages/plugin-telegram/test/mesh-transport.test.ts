import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { join, resolve, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createMeshRaftTransport,
  MESH_RPC_PATH,
  type MeshPeerEndpoint,
  MeshRpcError,
  type MeshTlsConfig,
  MeshTransport,
  type RaftRpcTarget,
  registerRaftHandlers,
} from '../src/host/mesh/raft-transport.js'

interface TestTls {
  readonly ca: Buffer
  readonly cert: Buffer
  readonly key: Buffer
}

interface Pki {
  readonly a: TestTls
  readonly b: TestTls
  readonly c: TestTls
  readonly unknown: TestTls
  readonly rogueA: TestTls
  readonly wrongCaA: TestTls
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
  makeCa(dir, 'rogue-ca')
  makeLeaf(dir, 'ca', 'node-a', 'node-a')
  makeLeaf(dir, 'ca', 'node-b', 'node-b')
  makeLeaf(dir, 'ca', 'node-c', 'node-c')
  makeLeaf(dir, 'ca', 'node-unknown', 'node-unknown')
  makeLeaf(dir, 'rogue-ca', 'rogue-node-a', 'node-a')
  const read = (name: string): Buffer => readFileSync(join(dir, name))
  const config = (caName: string, certName: string, keyName = certName): TestTls => ({
    ca: read(`${caName}.crt`),
    cert: read(`${certName}.crt`),
    key: read(`${keyName}.key`),
  })
  return {
    a: config('ca', 'node-a'),
    b: config('ca', 'node-b'),
    c: config('ca', 'node-c'),
    unknown: config('ca', 'node-unknown'),
    // Trusted chain of the server, but the client certificate is signed by another CA.
    rogueA: config('ca', 'rogue-node-a'),
    // Valid client identity, but configured not to trust the server's CA.
    wrongCaA: config('rogue-ca', 'node-a'),
  }
}

interface NodeOptions {
  readonly peers?: readonly MeshPeerEndpoint[]
  readonly requestTimeoutMs?: number
  readonly maxBodyBytes?: number
  readonly maxResponseBytes?: number
}

async function startNode(
  nodeId: string,
  tls: MeshTlsConfig,
  options: NodeOptions = {},
): Promise<MeshTransport> {
  const transport = new MeshTransport({
    nodeId,
    host: '127.0.0.1',
    port: 0,
    tls,
    peers: options.peers ?? [],
    requestTimeoutMs: options.requestTimeoutMs ?? 1000,
    maxBodyBytes: options.maxBodyBytes,
    maxResponseBytes: options.maxResponseBytes,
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

function rawHttps(
  port: number,
  tls: { ca: Buffer; cert?: Buffer; key?: Buffer; serverCn: string },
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
        ca: tls.ca,
        ...(tls.cert === undefined ? {} : { cert: tls.cert }),
        ...(tls.key === undefined ? {} : { key: tls.key }),
        rejectUnauthorized: true,
        servername: tls.serverCn,
        checkServerIdentity: (_hostname, certificate) => {
          const subject = certificate.subject as { CN?: string } | undefined
          return subject?.CN === tls.serverCn ? undefined : new Error('unexpected server CN')
        },
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          connection: 'close',
        },
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () =>
          resolvePromise({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        )
        response.on('error', reject)
      },
    )
    request.on('error', reject)
    request.end(body)
  })
}

beforeAll(() => {
  execFileSync('openssl', ['version'], { stdio: 'pipe', windowsHide: true })
  const base = resolve('.tmp')
  mkdirSync(base, { recursive: true })
  fixtureRoot = mkdtempSync(join(base, 'mesh-transport-'))
  pki = generatePki(fixtureRoot)
})

afterAll(() => {
  const base = resolve('.tmp')
  const target = resolve(fixtureRoot)
  if (target.startsWith(`${base}${sep}`)) rmSync(target, { recursive: true, force: true })
})

describe('MeshTransport mutual TLS JSON RPC', () => {
  it('completes trusted mTLS RPCs, propagates safe errors and serves the Raft adapter', async () => {
    const server = await startNode('node-b', pki.b, { peers: [peer('node-a', 1)] })
    const client = await startNode('node-a', pki.a, { peers: [peer('node-b', server.port)] })
    try {
      const calls: { params: unknown; from: string }[] = []
      server.register('echo', (params, from) => {
        calls.push({ params, from })
        return { echoed: params, from }
      })
      server.register('deny', () => {
        throw new MeshRpcError('conflict', 'already there', 409)
      })
      server.register('crash', () => {
        throw new Error('internal details must not leak')
      })

      await expect(client.request('node-b', 'echo', { n: 1 })).resolves.toEqual({
        echoed: { n: 1 },
        from: 'node-a',
      })
      expect(calls).toEqual([{ params: { n: 1 }, from: 'node-a' }])
      await expect(client.request('node-b', 'deny')).rejects.toMatchObject({
        code: 'conflict',
        status: 409,
        message: 'already there',
      })
      await expect(client.request('node-b', 'crash')).rejects.toMatchObject({
        code: 'internal',
        status: 500,
      })
      await expect(client.request('node-b', 'missing')).rejects.toMatchObject({
        code: 'method-not-found',
        status: 404,
      })
      await expect(client.request('node-z', 'echo')).rejects.toMatchObject({ code: 'unknown-peer' })

      const raftRequests: unknown[] = []
      const raft: RaftRpcTarget = {
        handleRequestVote: async (request) => {
          raftRequests.push(request)
          return { term: request.term, voteGranted: true }
        },
        handleAppendEntries: async (request) => {
          raftRequests.push(request)
          return {
            term: request.term,
            success: true,
            matchIndex: request.prevLogIndex + request.entries.length,
          }
        },
      }
      registerRaftHandlers(server, raft)
      const raftTransport = createMeshRaftTransport(client, { timeoutMs: 500 })
      const voteRequest = { term: 3, candidateId: 'node-a', lastLogIndex: 7, lastLogTerm: 2 }
      await expect(raftTransport.requestVote('node-b', voteRequest)).resolves.toEqual({
        term: 3,
        voteGranted: true,
      })
      const appendRequest = {
        term: 3,
        leaderId: 'node-a',
        prevLogIndex: 7,
        prevLogTerm: 2,
        entries: [{ index: 8, term: 3, command: { op: 'x' } }],
        leaderCommit: 7,
      }
      await expect(raftTransport.appendEntries('node-b', appendRequest)).resolves.toEqual({
        term: 3,
        success: true,
        matchIndex: 8,
      })
      expect(raftRequests).toEqual([voteRequest, appendRequest])
    } finally {
      await client.stop()
      await server.stop()
    }
  })

  it('rejects untrusted, missing and wrong-CA client certificates at the TLS boundary', async () => {
    const server = await startNode('node-b', pki.b, { peers: [peer('node-a', 1)] })
    let calls = 0
    server.register('echo', (params) => {
      calls += 1
      return params
    })
    try {
      const rogue = await startNode('node-a', pki.rogueA, { peers: [peer('node-b', server.port)] })
      await expect(rogue.request('node-b', 'echo', { n: 1 })).rejects.toMatchObject({
        code: 'transport',
      })
      await rogue.stop()

      const wrongCa = await startNode('node-a', pki.wrongCaA, {
        peers: [peer('node-b', server.port)],
      })
      await expect(wrongCa.request('node-b', 'echo', { n: 2 })).rejects.toMatchObject({
        code: 'transport',
      })
      await wrongCa.stop()

      await expect(
        rawHttps(
          server.port,
          { ca: pki.a.ca, serverCn: 'node-b' },
          {
            from: 'node-a',
            method: 'echo',
            params: { n: 3 },
          },
        ),
      ).rejects.toThrow()
      expect(calls).toBe(0)

      const trusted = await startNode('node-a', pki.a, { peers: [peer('node-b', server.port)] })
      await expect(trusted.request('node-b', 'echo', { n: 4 })).resolves.toEqual({ n: 4 })
      expect(calls).toBe(1)
      await trusted.stop()
    } finally {
      await server.stop()
    }
  })

  it('pins the certificate CN for inbound peer claims and outbound peers', async () => {
    const server = await startNode('node-b', pki.b, { peers: [peer('node-a', 1)] })
    let calls = 0
    server.register('echo', (params) => {
      calls += 1
      return params
    })
    try {
      // Trusted CA and certificate, but this CN is not in the configured peer list.
      const unknown = await rawHttps(
        server.port,
        { ca: pki.a.ca, cert: pki.unknown.cert, key: pki.unknown.key, serverCn: 'node-b' },
        { from: 'node-unknown', method: 'echo', params: {} },
      )
      expect(unknown.status).toBe(403)
      expect(JSON.parse(unknown.text)).toMatchObject({
        ok: false,
        error: { code: 'unauthenticated' },
      })

      // Authenticated CN is node-a, but the body claims to be node-b.
      const spoofed = await rawHttps(
        server.port,
        { ca: pki.a.ca, cert: pki.a.cert, key: pki.a.key, serverCn: 'node-b' },
        { from: 'node-b', method: 'echo', params: {} },
      )
      expect(spoofed.status).toBe(403)
      expect(JSON.parse(spoofed.text)).toMatchObject({
        ok: false,
        error: { code: 'peer-mismatch' },
      })
      expect(calls).toBe(0)

      // Correct CN and body pass, confirming the raw client setup itself is valid.
      const accepted = await rawHttps(
        server.port,
        { ca: pki.a.ca, cert: pki.a.cert, key: pki.a.key, serverCn: 'node-b' },
        { from: 'node-a', method: 'echo', params: { ok: true } },
      )
      expect(accepted.status).toBe(200)
      expect(JSON.parse(accepted.text)).toEqual({ ok: true, result: { ok: true } })
      expect(calls).toBe(1)
    } finally {
      await server.stop()
    }

    // The client must reject a server whose certificate CN differs from the configured peer id.
    const impostor = await startNode('node-c', pki.c, { peers: [peer('node-a', 1)] })
    let impostorCalls = 0
    impostor.register('echo', () => {
      impostorCalls += 1
      return { ok: true }
    })
    try {
      const client = await startNode('node-a', pki.a, { peers: [peer('node-b', impostor.port)] })
      await expect(client.request('node-b', 'echo', {})).rejects.toMatchObject({
        code: 'transport',
      })
      expect(impostorCalls).toBe(0)
      await client.stop()
    } finally {
      await impostor.stop()
    }
  })

  it('bounds inbound request bodies and inbound response bodies', async () => {
    const server = await startNode('node-b', pki.b, {
      peers: [peer('node-a', 1)],
      maxBodyBytes: 512,
      maxResponseBytes: 4096,
    })
    let calls = 0
    server.register('echo', (params) => {
      calls += 1
      return { echoed: params }
    })
    server.register('big', () => ({ data: 'y'.repeat(2000) }))
    const client = await startNode('node-a', pki.a, {
      peers: [peer('node-b', server.port)],
      maxBodyBytes: 4096,
      maxResponseBytes: 256,
    })
    try {
      await expect(
        client.request('node-b', 'echo', { data: 'x'.repeat(2048) }),
      ).rejects.toMatchObject({
        code: 'payload-too-large',
        status: 413,
      })
      expect(calls).toBe(0)
      await expect(client.request('node-b', 'echo', { ok: true })).resolves.toEqual({
        echoed: { ok: true },
      })
      expect(calls).toBe(1)
      await expect(client.request('node-b', 'big')).rejects.toMatchObject({
        code: 'response-too-large',
      })
    } finally {
      await client.stop()
      await server.stop()
    }
  })

  it('enforces deadlines, AbortSignal cancellation and stop cancellation', async () => {
    const server = await startNode('node-b', pki.b, {
      peers: [peer('node-a', 1)],
      requestTimeoutMs: 5000,
    })
    const makeGate = () => {
      let entered!: () => void
      let release!: () => void
      const started = new Promise<void>((resolvePromise) => {
        entered = resolvePromise
      })
      const gate = new Promise<void>((resolvePromise) => {
        release = resolvePromise
      })
      return { started, entered, gate, release }
    }
    const timeoutGate = makeGate()
    const abortGate = makeGate()
    const stopGate = makeGate()
    server.register('hang-timeout', async () => {
      timeoutGate.entered()
      await timeoutGate.gate
      return { done: true }
    })
    server.register('hang-abort', async () => {
      abortGate.entered()
      await abortGate.gate
      return { done: true }
    })
    server.register('hang-stop', async () => {
      stopGate.entered()
      await stopGate.gate
      return { done: true }
    })
    let echoCalls = 0
    server.register('echo', () => {
      echoCalls += 1
      return { ok: true }
    })
    const client = await startNode('node-a', pki.a, {
      peers: [peer('node-b', server.port)],
      requestTimeoutMs: 5000,
    })
    try {
      const timedOut = client.request('node-b', 'hang-timeout', null, { timeoutMs: 80 })
      const timedOutOutcome = timedOut.then(
        () => undefined,
        (error: unknown) => error,
      )
      await timeoutGate.started
      const timeoutError = await timedOutOutcome
      expect(timeoutError).toBeInstanceOf(MeshRpcError)
      expect(timeoutError).toMatchObject({ code: 'timeout' })
      timeoutGate.release()

      const controller = new AbortController()
      const aborted = client.request('node-b', 'hang-abort', null, {
        signal: controller.signal,
        timeoutMs: 5000,
      })
      const abortedOutcome = aborted.then(
        () => undefined,
        (error: unknown) => error,
      )
      await abortGate.started
      controller.abort()
      expect(await abortedOutcome).toMatchObject({ code: 'aborted' })
      abortGate.release()

      await expect(
        client.request('node-b', 'echo', null, { signal: AbortSignal.abort(), timeoutMs: 1000 }),
      ).rejects.toMatchObject({ code: 'aborted' })
      expect(echoCalls).toBe(0)

      const stopped = client.request('node-b', 'hang-stop', null, { timeoutMs: 5000 })
      const stoppedOutcome = stopped.then(
        () => undefined,
        (error: unknown) => error,
      )
      await stopGate.started
      await client.stop()
      expect(await stoppedOutcome).toMatchObject({ code: 'stopped' })
      expect(client.isListening).toBe(false)
      await expect(client.request('node-b', 'echo')).rejects.toMatchObject({ code: 'stopped' })
      stopGate.release()
    } finally {
      timeoutGate.release()
      abortGate.release()
      stopGate.release()
      await client.stop()
      await server.stop()
    }
  })
})

describe('MeshTransport token-derived PSK RPC', () => {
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
      requestTimeoutMs: 800,
    })
    await transport.start()
    return transport
  }

  it('authenticates peers, binds identities and accepts dynamic roster changes', async () => {
    const key = Buffer.alloc(32, 9)
    const server = await startPskNode('node-b', key, [peer('node-a', 1)])
    const client = await startPskNode('node-a', key)
    const unknown = await startPskNode('node-z', key, [peer('node-b', server.port)])
    const wrongKey = await startPskNode('node-a', Buffer.alloc(32, 4), [
      peer('node-b', server.port),
    ])
    try {
      server.register('echo', (params, from) => ({ params, from }))
      client.upsertPeer(peer('node-b', server.port))
      await expect(client.request('node-b', 'echo', { n: 1 })).resolves.toEqual({
        params: { n: 1 },
        from: 'node-a',
      })

      await expect(unknown.request('node-b', 'echo')).rejects.toMatchObject({
        code: 'transport',
      })
      await expect(wrongKey.request('node-b', 'echo')).rejects.toMatchObject({
        code: 'transport',
      })

      client.removePeer('node-b')
      await expect(client.request('node-b', 'echo')).rejects.toMatchObject({ code: 'unknown-peer' })
      client.upsertPeer(peer('node-b', server.port))
      await expect(client.request('node-b', 'echo')).resolves.toMatchObject({ from: 'node-a' })

      server.removePeer('node-a')
      await expect(client.request('node-b', 'echo')).rejects.toMatchObject({ code: 'transport' })
      server.upsertPeer(peer('node-a', 1))
      await expect(client.request('node-b', 'echo')).resolves.toMatchObject({ from: 'node-a' })
    } finally {
      await client.stop()
      await unknown.stop()
      await wrongKey.stop()
      await server.stop()
    }
  })
})
