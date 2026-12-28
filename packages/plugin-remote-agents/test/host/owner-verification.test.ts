import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:net'
import { runInNewContext } from 'node:vm'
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
  overrides: {
    readonly flags?: number
    readonly challenge?: string
    readonly origin?: string
    readonly rpId?: string
    readonly cose?: CborInput
  } = {},
): unknown {
  const rpIdHash = sha256(overrides.rpId ?? credential.rpId)
  const flags = Buffer.from([overrides.flags ?? 0x45])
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
    cborEncode(overrides.cose ?? credential.cose),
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
      challenge: overrides.challenge ?? pendingChallenge,
      origin: overrides.origin ?? credential.origin,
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
  overrides: {
    readonly flags?: number
    readonly challenge?: string
    readonly origin?: string
    readonly rpId?: string
  } = {},
): unknown {
  const clientData = Buffer.from(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: overrides.challenge ?? pendingChallenge,
      origin: overrides.origin ?? credential.origin,
    }),
  )
  const authData = Buffer.concat([
    sha256(overrides.rpId ?? credential.rpId),
    Buffer.from([overrides.flags ?? 0x05]),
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
    const device = { ...registration, addedAt: 1 }
    expect(service.verify(proof, canonicalOwnerProofMessage(proof), device, config)).toBe(true)
    expect(
      service.verify(
        { ...proof, payloadHash: 'another-payload' },
        canonicalOwnerProofMessage({ ...proof, payloadHash: 'another-payload' }),
        device,
        config,
      ),
    ).toBe(false)
    expect(
      service.verify(
        proof,
        canonicalOwnerProofMessage({ ...proof, sessionId: 'other-session' }),
        device,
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

  it('rejects wrong UP/UV flags, challenge, origin, RP hash and unsupported COSE keys', async () => {
    const { service, config, origin } = await startService()
    const credential = makeCredential(origin, config.rpId)
    const badRegistrations: readonly [string, (challenge: string) => unknown][] = [
      [
        'user verification',
        (challenge) => registrationResponse(challenge, credential, { flags: 0x01 }),
      ],
      [
        'user presence',
        (challenge) => registrationResponse(challenge, credential, { flags: 0x04 }),
      ],
      [
        'challenge',
        (challenge) => registrationResponse(challenge, credential, { challenge: 'wrong' }),
      ],
      [
        'origin',
        (challenge) => registrationResponse(challenge, credential, { origin: 'http://evil.local' }),
      ],
      [
        'RP ID hash',
        (challenge) => registrationResponse(challenge, credential, { rpId: 'evil.local' }),
      ],
      [
        'credential key',
        (challenge) =>
          registrationResponse(challenge, credential, {
            cose: new Map<CborInput, CborInput>([
              [1, 4],
              [3, -7],
            ]),
          }),
      ],
    ]
    for (const [pattern, make] of badRegistrations) {
      const pending = service.beginRegistration()
      const options = await pageOptions(origin, pending.requestId)
      expect(() =>
        service.completeRegistration(pending.requestId, make(options.challenge)),
      ).toThrow(new RegExp(pattern, 'i'))
      expect(service.getRequest(pending.requestId)).toMatchObject({ state: 'failed' })
    }

    const registrationRequest = service.beginRegistration()
    const registrationOptions = await pageOptions(origin, registrationRequest.requestId)
    const registration = service.completeRegistration(
      registrationRequest.requestId,
      registrationResponse(registrationOptions.challenge, credential),
    )
    const badAssertions: readonly [string, (challenge: string) => unknown][] = [
      [
        'user verification',
        (challenge) => assertionResponse(challenge, credential, { flags: 0x01 }),
      ],
      ['user presence', (challenge) => assertionResponse(challenge, credential, { flags: 0x04 })],
      [
        'challenge',
        (challenge) => assertionResponse(challenge, credential, { challenge: 'wrong' }),
      ],
      [
        'origin',
        (challenge) => assertionResponse(challenge, credential, { origin: 'http://evil.local' }),
      ],
      [
        'RP ID hash',
        (challenge) => assertionResponse(challenge, credential, { rpId: 'evil.local' }),
      ],
    ]
    for (const [pattern, make] of badAssertions) {
      const assertion = service.beginAssertion({ device: registration, binding })
      const options = await pageOptions(origin, assertion.requestId)
      expect(() => service.completeAssertion(assertion.requestId, make(options.challenge))).toThrow(
        new RegExp(pattern, 'i'),
      )
      expect(service.getRequest(assertion.requestId)).toMatchObject({ state: 'failed' })
    }
  })

  it('reports browser cancellation and missing-browser failures and shows owner context', async () => {
    const { service, origin } = await startService()
    const credential = makeCredential(origin, '127.0.0.1')
    const registrationRequest = service.beginRegistration()
    const registrationOptions = await pageOptions(origin, registrationRequest.requestId)
    const registration = service.completeRegistration(
      registrationRequest.requestId,
      registrationResponse(registrationOptions.challenge, credential),
    )
    const assertion = service.beginAssertion({
      device: registration,
      binding,
      context: {
        title: 'Approve shell approval from pc-b',
        detail: 'shell — Run full test suite',
        action: 'Approve',
        targetNode: 'pc-b',
      },
    })
    const response = await fetch(
      `${origin}/api/owner/request?id=${encodeURIComponent(assertion.requestId)}`,
    )
    const body = (await response.json()) as {
      options: { context: { title: string; detail?: string; action?: string; targetNode?: string } }
    }
    expect(body.options.context).toMatchObject({
      title: 'Approve shell approval from pc-b',
      detail: 'shell — Run full test suite',
      action: 'Approve',
      targetNode: 'pc-b',
    })
    const failed = service.failRequest(assertion.requestId, 'cancelled', 'owner cancelled')
    expect(failed).toMatchObject({
      state: 'failed',
      error: { code: 'cancelled', message: 'owner cancelled' },
    })

    const another = service.beginRegistration()
    const httpFail = await fetch(
      `${origin}/api/owner/fail?id=${encodeURIComponent(another.requestId)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ code: 'missing-browser', message: 'no system browser' }),
      },
    )
    expect(httpFail.status).toBe(200)
    expect(service.getRequest(another.requestId)).toMatchObject({
      state: 'failed',
      error: { code: 'missing-browser' },
    })
  })

  it('runs the served owner page against a strict WebAuthn boundary and completes an assertion', async () => {
    const { service, origin, config } = await startService()
    const credential = makeCredential(origin, config.rpId)
    const registrationRequest = service.beginRegistration()
    const registrationOptions = await pageOptions(origin, registrationRequest.requestId)
    const registration = service.completeRegistration(
      registrationRequest.requestId,
      registrationResponse(registrationOptions.challenge, credential),
    )
    const assertion = service.beginAssertion({
      device: registration,
      binding,
      context: {
        title: 'Approve shell approval from pc-b',
        action: 'Approve',
        targetNode: 'pc-b',
        sessionId: 'session-9',
        interactionId: 'interaction-42',
        requestId: 'request-42',
        question: `Which rollout branch? ${'detail '.repeat(100)}`,
        answer: 'feature-branch',
      },
    })

    const page = await fetch(`${origin}/`)
    const html = await page.text()
    const match = /<script>([\s\S]*?)<\/script>/u.exec(html)
    if (match?.[1] === undefined) throw new Error('owner page script not found')
    const script = match[1]
    const elements: Record<string, Record<string, unknown>> = {
      copy: { textContent: '' },
      context: { textContent: '' },
      run: { disabled: true, hidden: false, onclick: undefined },
      status: { textContent: '' },
    }
    const bytes = (value: string): Uint8Array => Buffer.from(value, 'base64url')
    let sawBinaryCredentialId = false
    const navigator = {
      credentials: {
        async create() {
          throw new Error('registration is not expected in this test')
        },
        async get({ publicKey }: { publicKey: Record<string, unknown> }) {
          const allow = publicKey.allowCredentials as readonly { id: unknown }[]
          const first = allow[0]?.id
          sawBinaryCredentialId = first instanceof Uint8Array
          const challenge = Buffer.from(publicKey.challenge as Uint8Array).toString('base64url')
          const raw = assertionResponse(challenge, credential) as {
            id: string
            rawId: string
            type: string
            response: { clientDataJSON: string; authenticatorData: string; signature: string }
          }
          return {
            id: raw.id,
            rawId: bytes(raw.rawId),
            type: 'public-key',
            response: {
              clientDataJSON: bytes(raw.response.clientDataJSON),
              authenticatorData: bytes(raw.response.authenticatorData),
              signature: bytes(raw.response.signature),
            },
          }
        },
      },
    }
    const fakeFetch = (input: string, init?: RequestInit): Promise<Response> =>
      fetch(input.startsWith('http') ? input : `${origin}${input}`, init)
    runInNewContext(script, {
      document: { getElementById: (id: string) => elements[id] },
      location: { search: `?request=${encodeURIComponent(assertion.requestId)}` },
      URLSearchParams,
      navigator,
      Uint8Array,
      fetch: fakeFetch,
      btoa,
      atob,
      console,
    })
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (elements.run?.disabled === false) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(elements.run?.disabled).toBe(false)
    expect(String(elements.copy?.textContent)).toContain('Approve shell approval from pc-b')
    expect(String(elements.copy?.textContent)).toContain('Approve on pc-b')
    const contextText = String(elements.context?.textContent)
    expect(contextText).toContain('Session: session-9')
    expect(contextText).toContain('Interaction: interaction-42')
    expect(contextText).toContain('Request: request-42')
    expect(contextText).toContain('detail '.repeat(100))
    expect(contextText).toContain('Answer: feature-branch')
    const run = elements.run
    if (run === undefined) throw new Error('owner page run button is missing')
    await (run.onclick as () => Promise<void>)()
    const view = service.getRequest(assertion.requestId)
    expect(view).toMatchObject({ state: 'completed' })
    expect(sawBinaryCredentialId).toBe(true)
    expect(String(elements.status?.textContent)).toContain('verified')
    if (view?.proof === undefined) throw new Error('expected owner proof from served page')
    expect(
      service.verify(
        view.proof as never,
        canonicalOwnerProofMessage(view.proof as never),
        { ...registration, addedAt: 1 },
        config,
      ),
    ).toBe(true)
  })

  it('reports unavailable WebAuthn and authenticator cancellation from the served page', async () => {
    const { service, origin, config } = await startService()
    const html = await (await fetch(`${origin}/`)).text()
    const match = /<script>([\s\S]*?)<\/script>/u.exec(html)
    if (match?.[1] === undefined) throw new Error('owner page script not found')
    const script = match[1]

    const runPage = async (
      requestId: string,
      navigator: Record<string, unknown>,
    ): Promise<Record<string, Record<string, unknown>>> => {
      const elements: Record<string, Record<string, unknown>> = {
        copy: { textContent: '' },
        context: { textContent: '' },
        run: { disabled: true, hidden: false, onclick: undefined },
        status: { textContent: '' },
      }
      const fakeFetch = (input: string, init?: RequestInit): Promise<Response> =>
        fetch(input.startsWith('http') ? input : `${origin}${input}`, init)
      runInNewContext(script, {
        document: { getElementById: (id: string) => elements[id] },
        location: { search: `?request=${encodeURIComponent(requestId)}` },
        URLSearchParams,
        navigator,
        Uint8Array,
        fetch: fakeFetch,
        btoa,
        atob,
        console,
      })
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (elements.run?.disabled === false) break
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(elements.run?.disabled).toBe(false)
      const runButton = elements.run
      if (runButton === undefined) throw new Error('owner page run button is missing')
      await (runButton.onclick as () => Promise<void>)()
      return elements
    }

    const unsupportedRequest = service.beginRegistration()
    const unsupportedElements = await runPage(unsupportedRequest.requestId, {})
    expect(String(unsupportedElements.status?.textContent)).toMatch(/WebAuthn is not available/i)
    expect(service.getRequest(unsupportedRequest.requestId)).toMatchObject({
      state: 'failed',
      error: { code: 'unsupported-authenticator' },
    })

    const credential = makeCredential(origin, config.rpId)
    const registrationRequest = service.beginRegistration()
    const registrationOptions = await pageOptions(origin, registrationRequest.requestId)
    const registration = service.completeRegistration(
      registrationRequest.requestId,
      registrationResponse(registrationOptions.challenge, credential),
    )
    const assertion = service.beginAssertion({ device: registration, binding })
    const cancelledElements = await runPage(assertion.requestId, {
      credentials: {
        async create() {
          throw new Error('registration is not expected in this test')
        },
        async get() {
          throw Object.assign(new Error('user cancelled'), { name: 'NotAllowedError' })
        },
      },
    })
    expect(String(cancelledElements.status?.textContent)).toContain('user cancelled')
    expect(service.getRequest(assertion.requestId)).toMatchObject({
      state: 'failed',
      error: { code: 'cancelled' },
    })
  })
})
