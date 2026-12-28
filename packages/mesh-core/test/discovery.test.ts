import { createHmac, timingSafeEqual } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { describe, expect, it } from 'vitest'
import {
  type DiscoveredCandidate,
  type DiscoveredMember,
  type DiscoveryMemberAuthenticator,
  discoveryMemberProofInput,
  MAX_DISCOVERY_PACKET_BYTES,
  MeshDiscovery,
} from '../src/discovery.js'
import { generateNodeIdentity, type NodeCredential, TrustRegistry } from '../src/pairing.js'

const PROTOCOL = 'test-mesh-discovery'
const NOW = 1_700_000_000_000
const CANDIDATE_KEY = Buffer.alloc(44, 7).toString('base64')

function hmacAuthenticator(clusterId: string, key: Buffer): DiscoveryMemberAuthenticator {
  return {
    clusterId,
    sign: (input) => createHmac('sha256', key).update(input, 'utf8').digest('hex'),
    verify: (input, proof) => {
      const expected = Buffer.from(
        createHmac('sha256', key).update(input, 'utf8').digest('hex'),
        'utf8',
      )
      const actual = Buffer.from(proof, 'utf8')
      return expected.length === actual.length && timingSafeEqual(expected, actual)
    },
  }
}

function availablePacket(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      t: PROTOCOL,
      v: 1,
      kind: 'available',
      nodeId: 'laptop',
      label: 'Laptop',
      port: 43170,
      joinPort: 43172,
      publicKey: CANDIDATE_KEY,
      ts: NOW,
      ...overrides,
    }),
  )
}

interface MemberFields {
  readonly protocol: string
  readonly clusterId: string
  readonly nodeId: string
  readonly label: string
  readonly port: number
  readonly ts: number
}

function memberPacket(
  authenticator: DiscoveryMemberAuthenticator,
  overrides: Partial<MemberFields> = {},
): Buffer {
  const fields: MemberFields = {
    protocol: PROTOCOL,
    clusterId: authenticator.clusterId,
    nodeId: 'desk',
    label: 'Desk',
    port: 43170,
    ts: NOW,
    ...overrides,
  }
  return Buffer.from(
    JSON.stringify({
      t: fields.protocol,
      v: 1,
      kind: 'member',
      ...fields,
      proof: authenticator.sign(discoveryMemberProofInput(fields)),
    }),
  )
}

function memberListener(
  authenticator: DiscoveryMemberAuthenticator,
  callbacks: {
    readonly onCandidate?: (candidate: DiscoveredCandidate) => void
    readonly onMember?: (member: DiscoveredMember) => void
  } = {},
): MeshDiscovery {
  return new MeshDiscovery({
    role: 'member',
    protocol: PROTOCOL,
    nodeId: 'listener',
    label: 'Listener',
    port: 43170,
    discoveryPort: 45170,
    authenticator,
    now: () => NOW,
    targets: ['127.0.0.1'],
    targetPorts: [45170],
    ...callbacks,
  })
}

async function freeUdpPort(): Promise<number> {
  const socket = createSocket('udp4')
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => resolve())
  })
  const address = socket.address()
  const port = typeof address === 'object' ? address.port : 0
  await new Promise<void>((resolve) => socket.close(() => resolve()))
  return port
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const startedAt = Date.now()
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('condition timed out')
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
}

describe('MeshDiscovery', () => {
  it('reports valid candidate and member announcements with expected fields', () => {
    const authenticator = hmacAuthenticator('cluster-a', Buffer.from('member-key-a'))
    const candidates: DiscoveredCandidate[] = []
    const members: DiscoveredMember[] = []
    const listener = memberListener(authenticator, {
      onCandidate: (candidate) => candidates.push(candidate),
      onMember: (member) => members.push(member),
    })
    listener.handlePacket(availablePacket({ label: '  Laptop  ' }), { address: '192.168.1.20' })
    listener.handlePacket(memberPacket(authenticator, { label: 'Desk' }), {
      address: '192.168.1.10',
    })
    expect(candidates).toEqual([
      {
        nodeId: 'laptop',
        label: 'Laptop',
        host: '192.168.1.20',
        port: 43170,
        joinPort: 43172,
        publicKey: CANDIDATE_KEY,
        seenAt: NOW,
      },
    ])
    expect(members).toEqual([
      {
        nodeId: 'desk',
        label: 'Desk',
        host: '192.168.1.10',
        port: 43170,
      },
    ])
  })

  it('offers candidates without enrolling them in trust', () => {
    const authenticator = hmacAuthenticator('cluster-a', Buffer.from('member-key-a'))
    const candidates: DiscoveredCandidate[] = []
    const listener = memberListener(authenticator, {
      onCandidate: (candidate) => candidates.push(candidate),
    })
    const joiner = generateNodeIdentity('laptop')
    const registry = new TrustRegistry(generateNodeIdentity('trusted-pc'), { now: () => NOW })
    listener.handlePacket(availablePacket({ nodeId: joiner.nodeId, publicKey: joiner.publicKey }), {
      address: '192.168.1.20',
    })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.nodeId).toBe('laptop')
    expect(registry.snapshot()).toEqual({ trusted: [], revoked: [] })
    expect(registry.authorizeNode(joiner.nodeId, joiner.publicKey)).toBe(false)
    expect(registry.authorizeCredential(joiner.publicKey as unknown as NodeCredential)).toBe(false)
  })

  it('rejects forged, stale, malformed, oversized and self announcements', () => {
    const authenticator = hmacAuthenticator('cluster-a', Buffer.from('member-key-a'))
    const forger = hmacAuthenticator('cluster-a', Buffer.from('member-key-b'))
    const candidates: DiscoveredCandidate[] = []
    const members: DiscoveredMember[] = []
    const listener = memberListener(authenticator, {
      onCandidate: (candidate) => candidates.push(candidate),
      onMember: (member) => members.push(member),
    })
    // Forged member proof with the right clusterId.
    listener.handlePacket(memberPacket(forger), { address: '192.168.1.30' })
    // Tampered valid member announcement.
    const tampered = JSON.parse(memberPacket(authenticator).toString('utf8')) as Record<
      string,
      unknown
    >
    tampered.label = 'Tampered'
    listener.handlePacket(Buffer.from(JSON.stringify(tampered)), { address: '192.168.1.31' })
    // Stale member and candidate announcements.
    listener.handlePacket(memberPacket(authenticator, { ts: NOW - 500_000 }), {
      address: '192.168.1.32',
    })
    listener.handlePacket(availablePacket({ ts: NOW - 500_000 }), { address: '192.168.1.33' })
    // Wrong clusterId with an otherwise valid proof.
    listener.handlePacket(
      memberPacket(hmacAuthenticator('cluster-b', Buffer.from('member-key-a'))),
      { address: '192.168.1.34' },
    )
    // Malformed, oversized, wrong protocol/version/kind, and self packets.
    listener.handlePacket(Buffer.from('{not json'), { address: '192.168.1.35' })
    listener.handlePacket(Buffer.alloc(MAX_DISCOVERY_PACKET_BYTES + 1, 1), {
      address: '192.168.1.36',
    })
    listener.handlePacket(availablePacket({ t: 'other-protocol' }), { address: '192.168.1.37' })
    listener.handlePacket(availablePacket({ v: 2 }), { address: '192.168.1.38' })
    listener.handlePacket(availablePacket({ kind: 'other' }), { address: '192.168.1.39' })
    listener.handlePacket(availablePacket({ nodeId: 'listener' }), { address: '192.168.1.40' })
    listener.handlePacket(availablePacket({ joinPort: 0 }), { address: '192.168.1.41' })
    listener.handlePacket(availablePacket({ publicKey: 'short' }), { address: '192.168.1.42' })
    listener.handlePacket(availablePacket({ port: 70000 }), { address: '192.168.1.43' })
    expect(candidates).toEqual([])
    expect(members).toEqual([])
  })

  it('stops, starts and restarts safely', async () => {
    const port = await freeUdpPort()
    const listener = new MeshDiscovery({
      role: 'available',
      protocol: PROTOCOL,
      nodeId: 'laptop',
      label: 'Laptop',
      port: 43170,
      discoveryPort: port,
      joinPort: 43172,
      publicKey: CANDIDATE_KEY,
      targets: ['127.0.0.1'],
      targetPorts: [port],
      announceIntervalMs: 60,
    })
    await listener.stop()
    expect(listener.isListening).toBe(false)
    await listener.start()
    expect(listener.isListening).toBe(true)
    await listener.start()
    expect(listener.isListening).toBe(true)
    await listener.stop()
    expect(listener.isListening).toBe(false)
    await listener.stop()
    expect(listener.isListening).toBe(false)
    await listener.start()
    expect(listener.isListening).toBe(true)
    await listener.stop()
    expect(listener.isListening).toBe(false)
  })

  it('discovers a candidate over loopback UDP', async () => {
    const memberPort = await freeUdpPort()
    const candidatePort = await freeUdpPort()
    const authenticator = hmacAuthenticator('cluster-a', Buffer.from('member-key-a'))
    const candidates: DiscoveredCandidate[] = []
    const member = new MeshDiscovery({
      role: 'member',
      protocol: PROTOCOL,
      nodeId: 'desk',
      label: 'Desk',
      port: 43170,
      discoveryPort: memberPort,
      authenticator,
      targets: ['127.0.0.1'],
      targetPorts: [candidatePort],
      announceIntervalMs: 50,
      onCandidate: (candidate) => candidates.push(candidate),
    })
    const candidate = new MeshDiscovery({
      role: 'available',
      protocol: PROTOCOL,
      nodeId: 'laptop',
      label: 'Laptop',
      port: 43170,
      discoveryPort: candidatePort,
      joinPort: 43172,
      publicKey: CANDIDATE_KEY,
      targets: ['127.0.0.1'],
      targetPorts: [memberPort],
      announceIntervalMs: 50,
    })
    try {
      await member.start()
      await candidate.start()
      await waitFor(() => candidates.length > 0)
      expect(candidates[0]).toMatchObject({
        nodeId: 'laptop',
        label: 'Laptop',
        host: '127.0.0.1',
        port: 43170,
        joinPort: 43172,
        publicKey: CANDIDATE_KEY,
      })
    } finally {
      await candidate.stop()
      await member.stop()
    }
  })

  it('publishes and scans a public join target over loopback without cluster secrets', async () => {
    const targetPort = await freeUdpPort()
    const scanPort = await freeUdpPort()
    const targets: import('../src/discovery.js').DiscoveredJoinTarget[] = []
    const scan = new MeshDiscovery({
      role: 'scan',
      protocol: PROTOCOL,
      nodeId: 'fresh',
      label: 'Fresh',
      port: 0,
      discoveryPort: scanPort,
      targets: ['127.0.0.1'],
      targetPorts: [scanPort],
      now: () => NOW,
      onJoinTarget: (target) => targets.push(target),
    })
    const trusted = new MeshDiscovery({
      role: 'join-target',
      protocol: PROTOCOL,
      nodeId: 'trusted',
      label: 'Trusted',
      port: 43170,
      discoveryPort: targetPort,
      joinPort: 43172,
      publicKey: CANDIDATE_KEY,
      targets: ['127.0.0.1'],
      targetPorts: [scanPort],
      announceIntervalMs: 50,
      now: () => NOW,
    })
    try {
      await scan.start()
      await trusted.start()
      await waitFor(() => targets.length > 0)
      expect(Object.keys(targets[0] ?? {}).sort()).toEqual([
        'host',
        'joinPort',
        'label',
        'nodeId',
        'port',
        'publicKey',
        'seenAt',
      ])
      expect(targets[0]).toMatchObject({
        nodeId: 'trusted',
        label: 'Trusted',
        host: '127.0.0.1',
        port: 43170,
        joinPort: 43172,
        publicKey: CANDIDATE_KEY,
      })
      expect(JSON.stringify(targets[0])).not.toMatch(/psk|clusterId|owner|secret/i)
    } finally {
      await trusted.stop()
      await scan.stop()
    }
  })
})
