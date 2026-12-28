import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:net'
import {
  canonicalOwnerProofMessage,
  type OwnerAuthorityConfig,
  type OwnerDeviceRegistration,
  type OwnerProofBinding,
} from '@dsh-studio/mesh-core'
import { afterEach, describe, expect, it } from 'vitest'
import {
  OwnerVerificationError,
  OwnerVerificationService,
  resolveOwnerOrigin,
} from '../../src/host/owner-verification.js'

const services: OwnerVerificationService[] = []

afterEach(async () => {
  for (const service of services.splice(0)) await service.stop()
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

type CborInput = number | string | Uint8Array | CborInput[] | Map<CborInput, CborInput>

function cborHeader(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length])
  if (length < 256) return Buffer.from([(major << 5) | 24, length])
  if (length < 65536) {
    const header = Buffer.alloc(3)
    header[0] = (major << 5) | 25
    header.writeUInt16BE(length, 1)
    return header
  }
  const header = Buffer.alloc(5)
  header[0] = (major << 5) | 26
  header.writeUInt32BE(length, 1)
  return header
}

function cborEncode(value: CborInput): Buffer {
  if (typeof value === 'number') {
    return value >= 0 ? cborHeader(0, value) : cborHeader(1, -1 - value)
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8')
    return Buffer.concat([cborHeader(3, bytes.length), bytes])
  }
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value)
    return Buffer.concat([cborHeader(2, bytes.length), bytes])
  }
  if (Array.isArray(value)) {
    return Buffer.concat([cborHeader(4, value.length), ...value.map(cborEncode)])
  }
  const entries = [...value.entries()]
  return Buffer.concat([
    cborHeader(5, entries.length),
    ...entries.flatMap(([key, item]) => [cborEncode(key), cborEncode(item)]),
  ])
}

function b64u(value: Uint8Array): string {
  return Buffer.from(value).toString('base64url')
}

function sha256(value: string | Uint8Array): Buffer {
  return createHash('sha256').update(value).digest()
}

function makeCredential(origin: string, rpId: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('test EC key is missing coordinates')
  }
  const cose = new Map<CborInput, CborInput>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, Buffer.from(jwk.x, 'base64url')],
    [-3, Buffer.from(jwk.y, 'base64url')],
  ])
  const credentialId = randomBytes(32)
  return { privateKey, cose, credentialId, origin, rpId }
}

async function startService(): Promise<{
  service: OwnerVerificationService
  config: OwnerAuthorityConfig
  origin: string
}> {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const service = new OwnerVerificationService({ origin, rpId: '127.0.0.1' })
  services.push(service)
  const status = await service.start()
  expect(status.state).toBe('running')
  return {
    service,
    origin,
    config: { clusterId: 'owner-test', rpId: '127.0.0.1', origin },
  }
}

function registrationResponse(
  pendingChallenge: string,
  credential: ReturnType<typeof makeCredential>,
): unknown {
  const rpIdHash = sha256(credential.rpId)
  const flags = Buffer.from([0x45])
  const count = Buffer.alloc(4)
  const aaguid = Buffer.alloc(16)
  const idLength = Buffer.alloc(2)
  idLength.writeUInt16BE(credential.credentialId.length)
  const authData = Buffer.concat([
    rpIdHash,
    flags,
    count,
    aaguid,
    idLength,
    credential.credentialId,
    cborEncode(credential.cose),
  ])
  const attestation = cborEncode(
    new Map<CborInput, CborInput>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authData],
    ]),
  )
  const clientData = Buffer.from(
    JSON.stringify({
      type: 'webauthn.create',
      challenge: pendingChallenge,
      origin: credential.origin,
    }),
  )
  return {
    id: b64u(credential.credentialId),
    rawId: b64u(credential.credentialId),
    type: 'public-key',
    response: {
      clientDataJSON: b64u(clientData),
      attestationObject: b64u(attestation),
    },
  }
}

function assertionResponse(
  pendingChallenge: string,
  credential: ReturnType<typeof makeCredential>,
): unknown {
  const clientData = Buffer.from(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: pendingChallenge,
      origin: credential.origin,
    }),
  )
  const authData = Buffer.concat([
    sha256(credential.rpId),
    Buffer.from([0x05]),
    Buffer.from([0, 0, 0, 1]),
  ])
  const signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), {
    key: credential.privateKey,
    dsaEncoding: 'der',
  })
  return {
    id: b64u(credential.credentialId),
    rawId: b64u(credential.credentialId),
    type: 'public-key',
    response: {
      clientDataJSON: b64u(clientData),
      authenticatorData: b64u(authData),
      signature: b64u(signature),
    },
  }
}

async function pageOptions(
  origin: string,
  requestId: string,
): Promise<{ challenge: string; kind: string }> {
  const response = await fetch(`${origin}/api/owner/request?id=${encodeURIComponent(requestId)}`)
  expect(response.status).toBe(200)
  const body = (await response.json()) as { options: { challenge: string; kind: string } }
  return body.options
}

const binding: OwnerProofBinding = {
  action: 'approval.answer',
  targetNode: 'pc-b',
  payloadHash: 'payload-hash',
  requestId: 'req-1',
  sessionId: 'session-1',
}

describe('plugin-owned loopback owner verification', () => {
  it('resolves only a fixed loopback origin and matching RP ID', () => {
    expect(resolveOwnerOrigin(undefined, undefined)).toEqual({
      origin: 'http://localhost:47823',
      rpId: 'localhost',
    })
    expect(() => resolveOwnerOrigin('https://example.com', 'example.com')).toThrow(
      OwnerVerificationError,
    )
    expect(() => resolveOwnerOrigin('http://localhost:47823', 'example.com')).toThrow(/RP ID/)
  })

  it('verifies registration and produces an assertion proof any voter can check', async () => {
    const { service, config, origin } = await startService()
    const credential = makeCredential(origin, config.rpId)
    const pending = service.beginRegistration({ label: 'Windows Hello' })
    const options = await pageOptions(origin, pending.requestId)
    const registration = service.completeRegistration(
      pending.requestId,
      registrationResponse(options.challenge, credential),
    )
    expect(registration).toMatchObject({
      rpId: config.rpId,
      origin,
      userVerified: true,
      label: 'Windows Hello',
    })
    expect(service.verifyRegistration(registration, config)).toBe(true)
    expect(service.getRequest(pending.requestId)?.state).toBe('completed')

    const assertion = service.beginAssertion({ device: registration, binding })
    const assertionOptions = await pageOptions(origin, assertion.requestId)
    const proof = service.completeAssertion(
      assertion.requestId,
      assertionResponse(assertionOptions.challenge, credential),
    )
    expect(proof).toMatchObject({ ...binding, userVerified: true })
    expect(service.verify(proof, canonicalOwnerProofMessage(proof), registration, config)).toBe(
      true,
    )
    expect(
      service.verify(
        { ...proof, payloadHash: 'another-payload' },
        canonicalOwnerProofMessage({ ...proof, payloadHash: 'another-payload' }),
        registration,
        config,
      ),
    ).toBe(false)
    expect(
      service.verify(
        proof,
        canonicalOwnerProofMessage({ ...proof, sessionId: 'other-session' }),
        registration,
        config,
      ),
    ).toBe(false)
  })

  it('rejects tampered assertions, wrong origin or RP ID, and replay of a closed ceremony', async () => {
    const { service, config, origin } = await startService()
    const credential = makeCredential(origin, config.rpId)
    const pending = service.beginRegistration()
    const options = await pageOptions(origin, pending.requestId)
    const registration: OwnerDeviceRegistration = service.completeRegistration(
      pending.requestId,
      registrationResponse(options.challenge, credential),
    )
    expect(() =>
      service.completeRegistration(
        pending.requestId,
        registrationResponse(options.challenge, credential),
      ),
    ).toThrow(/already closed/)

    const assertion = service.beginAssertion({ device: registration, binding })
    const assertionOptions = await pageOptions(origin, assertion.requestId)
    const response = assertionResponse(assertionOptions.challenge, credential) as {
      response: { signature: string }
    }
    const tampered = {
      ...response,
      response: {
        ...response.response,
        signature: b64u(randomBytes(64)),
      },
    }
    expect(() => service.completeAssertion(assertion.requestId, tampered)).toThrow(
      /assertion signature/,
    )

    expect(() =>
      service.beginAssertion({
        device: { ...registration, origin: 'http://localhost:1234' },
        binding,
      }),
    ).toThrow(/another origin/)
    expect(() =>
      service.beginAssertion({
        device: { ...registration, rpId: 'evil.local' },
        binding,
      }),
    ).toThrow(/another origin/)
  })

  it('serves the owner page and posts a registration over the fixed origin', async () => {
    const { service, config, origin } = await startService()
    const page = await fetch(`${origin}/`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Remote agents owner verification')

    const credential = makeCredential(origin, config.rpId)
    const pending = service.beginRegistration({ label: 'Hardware key' })
    expect(pending.url.startsWith(`${origin}/?request=`)).toBe(true)
    const options = await pageOptions(origin, pending.requestId)
    const crossOrigin = await fetch(`${origin}/api/owner/register?id=${pending.requestId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.local' },
      body: JSON.stringify({ response: registrationResponse(options.challenge, credential) }),
    })
    expect(crossOrigin.status).toBe(403)

    const result = await fetch(`${origin}/api/owner/register?id=${pending.requestId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ response: registrationResponse(options.challenge, credential) }),
    })
    expect(result.status).toBe(200)
    expect(service.getRequest(pending.requestId)?.state).toBe('completed')
  })

  it('reports a busy port and expired verification as explicit unavailable states', async () => {
    const first = await startService()
    const busy = new OwnerVerificationService({
      origin: first.origin,
      rpId: first.config.rpId,
    })
    services.push(busy)
    const busyStatus = await busy.start()
    expect(busyStatus).toMatchObject({
      state: 'unavailable',
      error: { code: 'busy-port' },
    })

    const port = await freePort()
    let now = 1_000
    const expiring = new OwnerVerificationService({
      origin: `http://127.0.0.1:${port}`,
      rpId: '127.0.0.1',
      requestTtlMs: 100,
      now: () => now,
    })
    services.push(expiring)
    expect((await expiring.start()).state).toBe('running')
    const pending = expiring.beginRegistration()
    now += 101
    expect(expiring.getRequest(pending.requestId)).toMatchObject({
      state: 'failed',
      error: { code: 'timed-out' },
    })
  })

  it('does not create an owner service without an owner UI', async () => {
    const service = new OwnerVerificationService({ hasOwnerUi: false })
    services.push(service)
    expect(service.currentStatus()).toMatchObject({
      state: 'unavailable',
      error: { code: 'owner-ui-unavailable' },
    })
    expect((await service.start()).state).toBe('unavailable')
    expect(() => service.beginRegistration()).toThrow(/owner UI/)
  })
})
