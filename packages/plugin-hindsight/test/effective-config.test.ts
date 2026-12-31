import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildEffectiveHindsightConfig, writeEffectiveHindsightConfig } from '../lib/index.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-effective-'))
  tempDirs.push(directory)
  return directory
}

const GATEWAY = 'http://127.0.0.1:43110'

function legacyConfig(): Record<string, unknown> {
  return {
    serverMode: 'cloud',
    apiUrl: 'https://api.hindsight.vectorize.io',
    apiToken: 'synthetic-legacy-token',
    retainSessions: false,
    autoInject: 'pages',
    pages: { project: { name: 'Keep me' } },
    logLevel: 'debug',
    autoUpdate: true,
    harnesses: {
      dsh: {
        serverMode: 'cloud',
        apiUrl: 'http://127.0.0.1:8888',
        apiToken: 'synthetic-harness-token',
        retainSessions: true,
        autoReflect: false,
        paths: {
          'legacy-path': {
            serverMode: 'cloud',
            apiUrl: 'http://127.0.0.1:8888',
            apiToken: 'synthetic-path-token',
            retainTags: ['path-preference'],
          },
        },
        banks: {
          'legacy-bank': {
            apiUrl: 'http://127.0.0.1:8888',
            apiToken: 'synthetic-bank-token',
            retainContext: 'keep bank context',
          },
        },
      },
      other: { apiUrl: 'https://example.invalid/other-harness' },
    },
    paths: {
      '/repo/prefix': {
        serverMode: 'cloud',
        apiUrl: 'https://api.hindsight.vectorize.io',
        apiToken: 'synthetic-top-path-token',
        retainContext: 'path-context',
      },
    },
    banks: {
      'coding-agent::repo': {
        serverMode: 'daemon',
        apiUrl: 'http://127.0.0.1:9999',
        apiToken: 'synthetic-top-bank-token',
        retainSessions: false,
        pageRefreshEveryTurns: 3,
      },
    },
  }
}

describe('effective Hindsight config generation', () => {
  it('forces gateway connection fields at every layer while preserving non-connection preferences', () => {
    const effective = buildEffectiveHindsightConfig(legacyConfig(), GATEWAY)
    expect(effective).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      apiPort: 43110,
      daemonIdleTimeout: 0,
      autoUpdate: false,
      retainSessions: false,
      autoInject: 'pages',
      logLevel: 'debug',
    })
    expect(effective.pages).toEqual({ project: { name: 'Keep me' } })
    expect(effective.apiToken).toBeUndefined()
    expect(JSON.stringify(effective)).not.toContain('synthetic-')

    const harnesses = effective.harnesses as Record<string, Record<string, unknown>>
    expect(harnesses.dsh).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      apiPort: 43110,
      retainSessions: true,
      autoReflect: false,
      autoUpdate: false,
    })
    expect(harnesses.dsh?.apiToken).toBeUndefined()
    expect(harnesses.other).toEqual({ apiUrl: 'https://example.invalid/other-harness' })
    const dsh = harnesses.dsh ?? {}
    const dshPaths = (dsh.paths as Record<string, Record<string, unknown>>)['legacy-path']
    expect(dshPaths).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      retainTags: ['path-preference'],
    })
    expect(dshPaths?.apiToken).toBeUndefined()
    const dshBanks = (dsh.banks as Record<string, Record<string, unknown>>)['legacy-bank']
    expect(dshBanks).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      retainContext: 'keep bank context',
    })
    expect(dshBanks?.apiToken).toBeUndefined()

    const path = (effective.paths as Record<string, Record<string, unknown>>)['/repo/prefix']
    expect(path).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      retainContext: 'path-context',
    })
    expect(path?.apiToken).toBeUndefined()
    const bank = (effective.banks as Record<string, Record<string, unknown>>)['coding-agent::repo']
    expect(bank).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      retainSessions: false,
      pageRefreshEveryTurns: 3,
    })
    expect(bank?.apiToken).toBeUndefined()
    expect(JSON.stringify(effective)).not.toContain('127.0.0.1:8888')
    expect(JSON.stringify(effective)).not.toContain('127.0.0.1:9999')
  })

  it('writes the effective config before import and points HINDSIGHT_CONFIG at it', () => {
    const directory = tempDir()
    const sourcePath = join(directory, 'legacy', 'coding-agent.json')
    const outputPath = join(directory, 'runtime', 'effective-config.json')
    const env: NodeJS.ProcessEnv = { HINDSIGHT_CONFIG: sourcePath }
    const legacy = legacyConfig()
    mkdirSync(join(directory, 'legacy'), { recursive: true })
    writeFileSync(sourcePath, JSON.stringify(legacy, null, 2), { encoding: 'utf8', flag: 'w' })
    const result = writeEffectiveHindsightConfig({ gatewayUrl: GATEWAY, outputPath, env })
    expect(result.path).toBe(outputPath)
    expect(env.HINDSIGHT_CONFIG).toBe(outputPath)
    const imported = JSON.parse(readFileSync(env.HINDSIGHT_CONFIG ?? '', 'utf8')) as Record<
      string,
      unknown
    >
    expect(imported).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      retainSessions: false,
      autoInject: 'pages',
    })
    expect(JSON.stringify(imported)).not.toContain('synthetic-')
    expect(readFileSync(sourcePath, 'utf8')).toContain('synthetic-legacy-token')
  })

  it('creates the dsh harness gateway layer for an empty fresh config', () => {
    const effective = buildEffectiveHindsightConfig({}, GATEWAY)
    expect(effective).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      apiPort: 43110,
      daemonIdleTimeout: 0,
      autoUpdate: false,
    })
    expect((effective.harnesses as Record<string, Record<string, unknown>>).dsh).toMatchObject({
      serverMode: 'self-hosted',
      apiUrl: GATEWAY,
      apiPort: 43110,
      daemonIdleTimeout: 0,
      autoUpdate: false,
    })
  })

  it('rejects non-loopback or non-http gateway URLs', () => {
    expect(() => buildEffectiveHindsightConfig({}, 'https://127.0.0.1:43110')).toThrow()
    expect(() => buildEffectiveHindsightConfig({}, 'http://localhost:43110')).toThrow()
    expect(() => buildEffectiveHindsightConfig({}, 'http://192.168.1.5:43110')).toThrow()
    expect(() => buildEffectiveHindsightConfig({}, 'http://127.0.0.1:43110/path')).toThrow()
  })
})
