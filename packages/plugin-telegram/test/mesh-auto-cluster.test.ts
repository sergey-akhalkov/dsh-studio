import { createSocket } from 'node:dgram'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type AutoClusterState,
  clusterIdOf,
  type DiscoveredCandidate,
  deriveMeshPsk,
  type EnrollmentPayload,
  loadAutoClusterState,
  MeshDiscovery,
  pickAdvertiseHost,
  saveAutoClusterState,
  sendEnrollment,
  startEnrollmentServer,
} from '../src/host/mesh/auto-cluster.js'

async function freeUdpPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const socket = createSocket('udp4')
    socket.once('error', reject)
    socket.bind(0, '0.0.0.0', () => {
      const port = socket.address().port
      socket.close(() => resolve(port))
    })
  })
}

const cleanup: string[] = []
afterEach(() => {
  for (const directory of cleanup.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function payload(nodeId = 'laptop'): EnrollmentPayload {
  return {
    schema: 1,
    token: '123456:TEST-TOKEN',
    ownerId: 7,
    chatId: -1001,
    nodeId,
    label: 'Laptop',
    meshPort: 43170,
    seed: {
      voters: ['desk'],
      endpoints: { desk: { host: '127.0.0.1', port: 43170 } },
    },
  }
}

describe('Telegram mesh auto cluster bootstrap', () => {
  it('derives a stable token key and persists/enrolls credentials', async () => {
    expect(deriveMeshPsk('token-a')).toEqual(deriveMeshPsk('token-a'))
    expect(deriveMeshPsk('token-a')).not.toEqual(deriveMeshPsk('token-b'))
    expect(clusterIdOf(deriveMeshPsk('token-a'))).not.toEqual(clusterIdOf(deriveMeshPsk('token-b')))

    const directory = mkdtempSync(join(tmpdir(), 'dsh-mesh-auto-'))
    cleanup.push(directory)
    const path = join(directory, 'state.json')
    const state: AutoClusterState = {
      ...payload(),
      meshPort: 43170,
      seed: payload().seed,
    }
    saveAutoClusterState(path, state)
    expect(loadAutoClusterState(path)).toEqual(state)
    const previousHost = process.env.DSH_TELEGRAM_MESH_ADVERTISE_HOST
    process.env.DSH_TELEGRAM_MESH_ADVERTISE_HOST = '192.168.50.171'
    try {
      expect(pickAdvertiseHost()).toBe('192.168.50.171')
    } finally {
      if (previousHost === undefined) delete process.env.DSH_TELEGRAM_MESH_ADVERTISE_HOST
      else process.env.DSH_TELEGRAM_MESH_ADVERTISE_HOST = previousHost
    }
  })

  it('encrypts enrollment, validates the selected node and rejects tampering', async () => {
    const received: EnrollmentPayload[] = []
    const server = await startEnrollmentServer({
      nodeId: 'laptop',
      joinPort: 0,
      host: '127.0.0.1',
      label: 'Laptop',
      onEnroll: (value) => {
        received.push(value)
      },
    })
    try {
      const options = {
        host: '127.0.0.1',
        joinPort: server.port,
        candidatePublicKey: server.publicKey,
        payload: payload(),
      }
      await expect(sendEnrollment(options)).resolves.toBeUndefined()
      expect(received).toEqual([payload()])
      await expect(
        sendEnrollment({ ...options, payload: payload('desktop-other') }),
      ).rejects.toThrow('rejected')
      await expect(
        sendEnrollment({ ...options, candidatePublicKey: Buffer.alloc(44).toString('base64') }),
      ).rejects.toThrow('cannot encrypt')
      expect(received).toEqual([payload()])
    } finally {
      await server.stop()
    }
  })

  it('discovers joinable PCs and accepts only token-authenticated members', async () => {
    const memberPort = await freeUdpPort()
    const candidatePort = await freeUdpPort()
    const psk = deriveMeshPsk('shared-token')
    const candidates: DiscoveredCandidate[] = []
    const members: string[] = []
    const member = new MeshDiscovery({
      role: 'member',
      nodeId: 'desk',
      label: 'Desk',
      port: 43170,
      discoveryPort: memberPort,
      psk,
      targets: ['127.0.0.1'],
      targetPorts: [candidatePort],
      announceIntervalMs: 60,
      onCandidate: (candidate) => candidates.push(candidate),
      onMember: (value) => members.push(value.nodeId),
    })
    const candidate = new MeshDiscovery({
      role: 'available',
      nodeId: 'laptop',
      label: 'Laptop',
      port: 43170,
      discoveryPort: candidatePort,
      joinPort: 43172,
      publicKey: Buffer.alloc(44, 3).toString('base64'),
      targets: ['127.0.0.1'],
      targetPorts: [memberPort],
      announceIntervalMs: 60,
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
      })
    } finally {
      await candidate.stop()
      await member.stop()
    }
    expect(members).toEqual([])
  })
})

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const startedAt = Date.now()
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('condition timed out')
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
}
