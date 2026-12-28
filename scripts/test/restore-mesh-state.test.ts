import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RAFT_STATE_FORMAT,
  RAFT_STATE_VERSION,
  type RaftPersistedStateV2,
} from '../../packages/mesh-core/src/raft.ts'
import { FileRaftStorage, legacyBackupPath } from '../../packages/mesh-core/src/state-store.ts'
import { rootDir } from '../lib/workspace.ts'

const roots: string[] = []

const LEGACY_STATE = {
  currentTerm: 1,
  votedFor: null,
  commitIndex: 3,
  log: [
    { index: 1, term: 1, command: 'a' },
    { index: 2, term: 1, command: 'b' },
    { index: 3, term: 1, command: 'c' },
  ],
}

const V2_STATE: RaftPersistedStateV2 = {
  format: RAFT_STATE_FORMAT,
  version: RAFT_STATE_VERSION,
  currentTerm: 1,
  votedFor: null,
  commitIndex: 0,
  snapshot: null,
  entries: [],
}

const WRAPPER = join(rootDir, 'scripts', 'restore-mesh-state.ts')
const INSTALLED_ENTRY = join(
  rootDir,
  'packages',
  'setup',
  'node_modules',
  '@dsh-studio',
  'mesh-core',
  'lib',
  'restore-cli.js',
)

function fixture(): { root: string; statePath: string; backupPath: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-restore-mesh-'))
  roots.push(root)
  const statePath = join(root, 'raft-node.json')
  writeFileSync(statePath, `${JSON.stringify(LEGACY_STATE, null, 2)}\n`, 'utf8')
  return { root, statePath, backupPath: legacyBackupPath(statePath) }
}

function run(script: string, args: readonly string[]): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
  })
}

function legacyReader(raw: unknown): { readonly log: readonly unknown[] } {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { log?: unknown }).log)) {
    throw new Error('legacy binary rejects state without a log array')
  }
  return raw as { readonly log: readonly unknown[] }
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('restore-mesh-state wrapper', () => {
  it('backups a legacy file, refuses it to an old reader, then restores via the installed entry point', async () => {
    const { statePath, backupPath } = fixture()
    const storage = new FileRaftStorage({ path: statePath })
    await storage.save(V2_STATE)
    expect(existsSync(backupPath)).toBe(true)
    const v2 = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>
    expect(v2.format).toBe('dsh-mesh-raft-state')
    expect(v2).not.toHaveProperty('log')
    expect(() => legacyReader(v2)).toThrow(/log array/)

    const result = run(INSTALLED_ENTRY, ['--state', statePath])
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const restored = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(restored).toEqual(LEGACY_STATE)
    expect(legacyReader(restored).log).toHaveLength(3)
  })

  it('restores an installed setup through the root repository wrapper', async () => {
    const { statePath, backupPath } = fixture()
    const storage = new FileRaftStorage({ path: statePath })
    await storage.save(V2_STATE)
    expect(existsSync(INSTALLED_ENTRY)).toBe(true)
    const result = run(WRAPPER, ['--state', statePath])
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain('restored legacy Raft state')
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(LEGACY_STATE)
    expect(existsSync(backupPath)).toBe(true)
  })

  it('refuses corrupt or version-mismatched backups without modifying the state', async () => {
    const { statePath, backupPath } = fixture()
    const storage = new FileRaftStorage({ path: statePath })
    await storage.save(V2_STATE)
    const before = readFileSync(statePath, 'utf8')

    const corrupt = JSON.parse(readFileSync(backupPath, 'utf8')) as {
      format: string
      version: number
      sha256: string
      state: unknown
    }
    writeFileSync(backupPath, `${JSON.stringify({ ...corrupt, sha256: '0'.repeat(64) })}\n`)
    const corruptResult = run(WRAPPER, ['--state', statePath])
    expect(corruptResult.status).toBe(1)
    expect(corruptResult.stderr).toContain('checksum')
    expect(readFileSync(statePath, 'utf8')).toBe(before)

    writeFileSync(backupPath, `${JSON.stringify({ ...corrupt, version: 2 })}\n`)
    const versionResult = run(WRAPPER, ['--state', statePath])
    expect(versionResult.status).toBe(1)
    expect(versionResult.stderr).toContain('version is unsupported')
    expect(readFileSync(statePath, 'utf8')).toBe(before)
  })

  it('refuses a missing backup without rewriting a versioned state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-restore-missing-'))
    roots.push(root)
    const statePath = join(root, 'raft-node.json')
    mkdirSync(root, { recursive: true })
    writeFileSync(statePath, `${JSON.stringify(V2_STATE, null, 2)}\n`, 'utf8')
    const before = readFileSync(statePath, 'utf8')
    const result = run(WRAPPER, ['--state', statePath])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('was not found')
    expect(readFileSync(statePath, 'utf8')).toBe(before)
  })
})
