import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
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

function validIdentity(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    nodeId: 'node-1',
    publicKey: 'public-key',
    privateKey: 'private-key',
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
})
