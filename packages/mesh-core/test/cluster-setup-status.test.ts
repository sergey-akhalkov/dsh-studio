import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type ClusterSetupStatusWrite,
  clusterSetupStatusPath,
  readClusterSetupStatus,
  writeClusterSetupStatus,
} from '../src/cluster-setup-status.js'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cluster-setup-status-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function writeJson(dir: string, file: string, value: unknown): void {
  writeFileSync(join(dir, file), `${JSON.stringify(value)}\n`, 'utf8')
}

function validClusterConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    setupEnabled: true,
    clusterId: 'cluster-1',
    nodeId: 'node-1',
    rpId: 'dsh.local',
    origin: 'https://dsh.local',
    role: 'voter',
    ...overrides,
  }
}

function keyPair(): { readonly publicKey: string; readonly privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  }
}

const defaultKeys = keyPair()

function validIdentity(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    nodeId: 'node-1',
    publicKey: defaultKeys.publicKey,
    privateKey: defaultKeys.privateKey,
    ...overrides,
  }
}

describe('cluster setup status record', () => {
  it('uses the documented profile state path and writes an atomic versioned record', () => {
    const dir = tempDir()
    expect(clusterSetupStatusPath(dir)).toBe(join(dir, 'placement-setup.json'))
    writeClusterSetupStatus(dir, {
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      updatedAt: '2026-12-30T10:00:00.000Z',
    })
    const saved = JSON.parse(readFileSync(join(dir, 'placement-setup.json'), 'utf8')) as unknown
    expect(saved).toEqual({
      schema: 1,
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      updatedAt: '2026-12-30T10:00:00.000Z',
    })
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])

    writeClusterSetupStatus(dir, {
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'removal-1',
    })
    const removed = JSON.parse(readFileSync(join(dir, 'placement-setup.json'), 'utf8')) as {
      readonly status: string
      readonly removalId: string
      readonly updatedAt: string
    }
    expect(removed.status).toBe('unconfigured')
    expect(removed.removalId).toBe('removal-1')
    expect(Number.isNaN(Date.parse(removed.updatedAt))).toBe(false)
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('defaults previouslyConfigured for configured records and rejects invalid writes', () => {
    const dir = tempDir()
    writeClusterSetupStatus(dir, { status: 'configured', clusterId: 'cluster-1' })
    const saved = JSON.parse(readFileSync(join(dir, 'placement-setup.json'), 'utf8')) as {
      readonly previouslyConfigured: boolean
    }
    expect(saved.previouslyConfigured).toBe(true)
    expect(() =>
      writeClusterSetupStatus(dir, {
        status: 'configured',
        clusterId: '',
      }),
    ).toThrow()
    expect(() =>
      writeClusterSetupStatus(dir, {
        status: 'unconfigured',
        removalId: '',
      }),
    ).toThrow()
    const still = JSON.parse(readFileSync(join(dir, 'placement-setup.json'), 'utf8')) as {
      readonly status: string
      readonly clusterId: string
    }
    expect(still.status).toBe('configured')
    expect(still.clusterId).toBe('cluster-1')
  })

  it('reads a configured record only with matching valid cluster configuration and identity', () => {
    const dir = tempDir()
    writeJson(dir, 'cluster.json', validClusterConfig())
    writeJson(dir, 'identity.json', validIdentity())
    writeClusterSetupStatus(dir, {
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
    })
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
    })

    writeClusterSetupStatus(dir, {
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'other-cluster',
    })
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeClusterSetupStatus(dir, {
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
    })
    writeJson(dir, 'cluster.json', validClusterConfig({ setupEnabled: false }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeJson(dir, 'cluster.json', validClusterConfig({ nodeId: 'other-node' }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeJson(dir, 'cluster.json', validClusterConfig())
    writeJson(dir, 'identity.json', validIdentity({ publicKey: '' }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    const otherKeys = keyPair()
    writeJson(dir, 'identity.json', validIdentity({ publicKey: otherKeys.publicKey }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeJson(dir, 'identity.json', validIdentity({ privateKey: 'not a private key' }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    rmSync(join(dir, 'identity.json'))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeJson(dir, 'identity.json', validIdentity())
    writeFileSync(join(dir, 'cluster.json'), '{broken', 'utf8')
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
  })

  it('reads a removed record as unconfigured and rejects conflicting cluster state', () => {
    const dir = tempDir()
    writeClusterSetupStatus(dir, {
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'removal-1',
    })
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'removal-1',
    })

    writeJson(dir, 'cluster.json', validClusterConfig({ setupEnabled: false }))
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'removal-1',
    })

    writeJson(dir, 'cluster.json', validClusterConfig({ setupEnabled: true }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeFileSync(join(dir, 'cluster.json'), 'not json', 'utf8')
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
  })

  it('reports unknown for corrupt or schema-invalid status records', () => {
    const cases: readonly string[] = [
      'not json',
      JSON.stringify({
        schema: 2,
        status: 'unconfigured',
        previouslyConfigured: true,
        updatedAt: 'now',
      }),
      JSON.stringify({ schema: 1, status: 'other', previouslyConfigured: true, updatedAt: 'now' }),
      JSON.stringify({
        schema: 1,
        status: 'unconfigured',
        previouslyConfigured: 'yes',
        updatedAt: 'now',
      }),
      JSON.stringify({
        schema: 1,
        status: 'unconfigured',
        previouslyConfigured: true,
        clusterId: '',
        updatedAt: 'now',
      }),
      JSON.stringify({
        schema: 1,
        status: 'unconfigured',
        previouslyConfigured: true,
        removalId: '',
        updatedAt: 'now',
      }),
      JSON.stringify({ schema: 1, status: 'unconfigured', previouslyConfigured: true }),
      JSON.stringify({
        schema: 1,
        status: 'configured',
        previouslyConfigured: true,
        updatedAt: 'now',
      }),
    ]
    for (const content of cases) {
      const dir = tempDir()
      writeFileSync(clusterSetupStatusPath(dir), content, 'utf8')
      const status = readClusterSetupStatus(dir)
      expect(status.status).toBe('unknown')
      expect(typeof status.reason).toBe('string')
    }
  })

  it('derives fresh unconfigured without a record when cluster and identity state are absent', () => {
    const dir = tempDir()
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: false,
    })
    writeJson(dir, 'identity.json', validIdentity())
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: false,
    })
    expect(readdirSync(dir)).toEqual(['identity.json'])
  })

  it('derives configured from legacy cluster configuration and identity without creating a record', () => {
    const dir = tempDir()
    writeJson(dir, 'cluster.json', validClusterConfig())
    writeJson(dir, 'identity.json', validIdentity())
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'configured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
    })
    expect(readdirSync(dir).sort()).toEqual(['cluster.json', 'identity.json'])

    rmSync(join(dir, 'identity.json'))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
    writeJson(dir, 'identity.json', validIdentity({ schema: 2 }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
  })

  it('derives removed unconfigured from legacy disabled cluster configuration', () => {
    const dir = tempDir()
    writeJson(dir, 'cluster.json', validClusterConfig({ setupEnabled: false }))
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'legacy:cluster-1',
    })
    writeJson(dir, 'identity.json', validIdentity())
    expect(readClusterSetupStatus(dir)).toEqual({
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'legacy:cluster-1',
    })
    writeJson(dir, 'identity.json', validIdentity({ nodeId: 'other-node' }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
  })

  it('reports unknown for corrupt or inconsistent legacy and identity files', () => {
    const corruptDir = tempDir()
    writeFileSync(join(corruptDir, 'cluster.json'), '{oops', 'utf8')
    expect(readClusterSetupStatus(corruptDir)).toMatchObject({ status: 'unknown' })

    const invalidSchema = tempDir()
    writeJson(invalidSchema, 'cluster.json', validClusterConfig({ schema: 2 }))
    writeJson(invalidSchema, 'identity.json', validIdentity())
    expect(readClusterSetupStatus(invalidSchema)).toMatchObject({ status: 'unknown' })

    const missingClusterId = tempDir()
    writeJson(missingClusterId, 'cluster.json', validClusterConfig({ clusterId: '' }))
    expect(readClusterSetupStatus(missingClusterId)).toMatchObject({ status: 'unknown' })

    const corruptIdentity = tempDir()
    writeJson(corruptIdentity, 'identity.json', {
      schema: 1,
      nodeId: 'node-1',
      publicKey: '',
      privateKey: 'x',
    })
    expect(readClusterSetupStatus(corruptIdentity)).toMatchObject({ status: 'unknown' })

    const corruptIdentityJson = tempDir()
    writeFileSync(join(corruptIdentityJson, 'identity.json'), '{oops', 'utf8')
    expect(readClusterSetupStatus(corruptIdentityJson)).toMatchObject({ status: 'unknown' })
  })

  it('fails closed when the state directory path is unusable for the record', () => {
    const dir = tempDir()
    mkdirSync(clusterSetupStatusPath(dir))
    const status = readClusterSetupStatus(dir)
    expect(status.status).toBe('unknown')
    expect(typeof status.reason).toBe('string')
  })

  it('validates all required legacy cluster configuration fields', () => {
    const config = validClusterConfig()
    delete config['nodeId']
    const invalidConfigs: readonly Record<string, unknown>[] = [
      config,
      validClusterConfig({ nodeId: '' }),
      validClusterConfig({ nodeId: 'bad node' }),
      validClusterConfig({ clusterId: 'bad id!' }),
      validClusterConfig({ rpId: '' }),
      validClusterConfig({ origin: '   ' }),
      validClusterConfig({ role: 'leader' }),
      validClusterConfig({ label: 123 }),
    ]
    for (const cluster of invalidConfigs) {
      const dir = tempDir()
      writeJson(dir, 'cluster.json', cluster)
      writeJson(dir, 'identity.json', validIdentity())
      expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
    }
  })

  it('validates legacy identity schema and key pair consistency', () => {
    const otherKeys = keyPair()
    const invalidIdentities: readonly Record<string, unknown>[] = [
      validIdentity({ schema: 2 }),
      validIdentity({ nodeId: '' }),
      validIdentity({ publicKey: otherKeys.publicKey }),
      validIdentity({ publicKey: '' }),
      validIdentity({ privateKey: 'not a private key' }),
      validIdentity({ privateKey: otherKeys.privateKey }),
    ]
    for (const identity of invalidIdentities) {
      const dir = tempDir()
      writeJson(dir, 'cluster.json', validClusterConfig())
      writeJson(dir, 'identity.json', identity)
      expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })
    }
  })

  it('rejects contradictory removed and configured records against cluster and identity state', () => {
    const dir = tempDir()
    writeJson(dir, 'cluster.json', validClusterConfig({ setupEnabled: false }))
    writeJson(dir, 'identity.json', validIdentity())
    writeClusterSetupStatus(dir, { status: 'unconfigured', previouslyConfigured: false })
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeClusterSetupStatus(dir, {
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'other-cluster',
      removalId: 'removal-1',
    })
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    writeClusterSetupStatus(dir, {
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'removal-1',
    })
    writeJson(dir, 'identity.json', validIdentity({ nodeId: 'other-node' }))
    expect(readClusterSetupStatus(dir)).toMatchObject({ status: 'unknown' })

    const identityOnlyDir = tempDir()
    writeJson(identityOnlyDir, 'identity.json', validIdentity())
    writeClusterSetupStatus(identityOnlyDir, {
      status: 'unconfigured',
      previouslyConfigured: false,
    })
    expect(readClusterSetupStatus(identityOnlyDir)).toMatchObject({ status: 'unknown' })

    const rawCases: readonly Record<string, unknown>[] = [
      {
        schema: 1,
        status: 'configured',
        previouslyConfigured: false,
        clusterId: 'cluster-1',
        updatedAt: '2026-12-30T10:00:00.000Z',
      },
      {
        schema: 1,
        status: 'configured',
        previouslyConfigured: true,
        clusterId: 'cluster-1',
        removalId: 'removal-1',
        updatedAt: '2026-12-30T10:00:00.000Z',
      },
      {
        schema: 1,
        status: 'unconfigured',
        previouslyConfigured: false,
        clusterId: 'cluster-1',
        updatedAt: '2026-12-30T10:00:00.000Z',
      },
      {
        schema: 1,
        status: 'unconfigured',
        previouslyConfigured: false,
        removalId: 'removal-1',
        updatedAt: '2026-12-30T10:00:00.000Z',
      },
    ]
    for (const record of rawCases) {
      const rawDir = tempDir()
      writeJson(rawDir, 'cluster.json', validClusterConfig())
      writeJson(rawDir, 'identity.json', validIdentity())
      writeJson(rawDir, 'placement-setup.json', record)
      expect(readClusterSetupStatus(rawDir)).toMatchObject({ status: 'unknown' })
    }
  })

  it('rejects incomplete or contradictory status writes without replacing the record', () => {
    const dir = tempDir()
    writeClusterSetupStatus(dir, {
      status: 'unconfigured',
      previouslyConfigured: true,
      clusterId: 'cluster-1',
      removalId: 'removal-1',
      updatedAt: '2026-12-30T10:00:00.000Z',
    })
    const path = clusterSetupStatusPath(dir)
    const before = readFileSync(path, 'utf8')
    const invalidWrites: readonly ClusterSetupStatusWrite[] = [
      { status: 'configured' },
      { status: 'configured', clusterId: 'cluster-1', previouslyConfigured: false },
      { status: 'configured', clusterId: 'cluster-1', removalId: 'removal-2' },
      { status: 'configured', clusterId: '' },
      { status: 'unconfigured', previouslyConfigured: false, clusterId: 'cluster-1' },
      { status: 'unconfigured', previouslyConfigured: false, removalId: 'removal-2' },
      { status: 'unconfigured', previouslyConfigured: true, clusterId: '' },
      { status: 'configured', clusterId: 'cluster-1', updatedAt: '' },
    ]
    for (const value of invalidWrites) {
      expect(() => writeClusterSetupStatus(dir, value)).toThrow()
      expect(readFileSync(path, 'utf8')).toBe(before)
    }
  })
})
