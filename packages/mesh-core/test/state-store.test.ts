import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  RAFT_STATE_FORMAT,
  RAFT_STATE_VERSION,
  type RaftLegacyPersistedState,
  type RaftPersistedStateV2,
} from '../src/raft.js'
import { parseRestoreArgs, RESTORE_USAGE, runRestoreCli } from '../src/restore.js'
import {
  FileRaftStorage,
  isLegacyRaftState,
  LEGACY_BACKUP_FORMAT,
  LEGACY_BACKUP_VERSION,
  type LegacyRaftBackupEnvelope,
  legacyBackupPath,
  readLegacyBackup,
  restoreRaftStateBackup,
  verifyLegacyBackup,
  writeLegacyBackup,
} from '../src/state-store.js'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
let fixtureRoot = ''

/** Pre-v2 Telegram Raft state file shape. */
const legacyState: RaftLegacyPersistedState = {
  currentTerm: 7,
  votedFor: 'node-a',
  log: [
    { index: 1, term: 1, command: { type: 'hub.binding', ownerId: 42, chatId: 99 } },
    { index: 2, term: 3, command: { type: 'hub.topic', topicId: 'topic-1' } },
    { index: 3, term: 7, command: { type: 'hub.outbox', payload: { text: 'hello' } } },
  ],
  commitIndex: 3,
}

function v2State(): RaftPersistedStateV2<{ readonly topics: readonly string[] }> {
  return {
    format: RAFT_STATE_FORMAT,
    version: RAFT_STATE_VERSION,
    currentTerm: 8,
    votedFor: 'node-b',
    commitIndex: 4,
    snapshot: {
      index: 2,
      term: 3,
      config: {
        voters: ['node-a', 'node-b'],
        endpoints: {
          'node-a': { host: '127.0.0.1', port: 7101 },
          'node-b': { host: '127.0.0.1', port: 7102 },
        },
      },
      state: { topics: ['topic-1'] },
    },
    entries: [
      { index: 3, term: 7, command: { type: 'hub.outbox', payload: { text: 'hello' } } },
      { index: 4, term: 8, command: { type: 'hub.interaction', id: 'i-1' } },
    ],
  }
}

beforeAll(() => {
  const base = resolve('.tmp')
  mkdirSync(base, { recursive: true })
  fixtureRoot = mkdtempSync(join(base, 'mesh-core-state-store-'))
})

afterAll(() => {
  const base = resolve('.tmp')
  const target = resolve(fixtureRoot)
  if (target.startsWith(`${base}${sep}`)) rmSync(target, { recursive: true, force: true })
})

function workDir(): string {
  return mkdtempSync(join(fixtureRoot, 'case-'))
}

function legacyText(state: RaftLegacyPersistedState = legacyState): string {
  return `${JSON.stringify(state, null, 2)}\n`
}

function writeLegacyFile(statePath: string, state: RaftLegacyPersistedState = legacyState): string {
  const text = legacyText(state)
  writeFileSync(statePath, text, 'utf8')
  return text
}

function tempFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith('.tmp'))
}

async function migratedState(): Promise<{
  readonly dir: string
  readonly statePath: string
  readonly backupPath: string
  readonly backupText: string
  readonly v2Text: string
}> {
  const dir = workDir()
  const statePath = join(dir, 'raft-node-a.json')
  writeLegacyFile(statePath)
  await new FileRaftStorage({ path: statePath }).save(v2State())
  const backupPath = legacyBackupPath(statePath)
  return {
    dir,
    statePath,
    backupPath,
    backupText: readFileSync(backupPath, 'utf8'),
    v2Text: readFileSync(statePath, 'utf8'),
  }
}

/** Mirrors the pre-v2 Telegram loader: no format branch, requires an array `log`. */
function oldBinaryLoads(text: string): unknown {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Persisted Raft state must be an object or null')
  }
  const loaded = parsed as { readonly currentTerm?: unknown; readonly log?: unknown }
  if (
    typeof loaded.currentTerm !== 'number' ||
    !Number.isSafeInteger(loaded.currentTerm) ||
    loaded.currentTerm < 0
  ) {
    throw new Error('Persisted Raft currentTerm is invalid')
  }
  if (!Array.isArray(loaded.log)) throw new Error('Persisted Raft log must be an array')
  return parsed
}

function captureIo(): {
  readonly stdout: string[]
  readonly stderr: string[]
  readonly io: {
    readonly stdout: (line: string) => void
    readonly stderr: (line: string) => void
  }
} {
  const stdout: string[] = []
  const stderr: string[] = []
  return {
    stdout,
    stderr,
    io: {
      stdout: (line: string) => {
        stdout.push(line)
      },
      stderr: (line: string) => {
        stderr.push(line)
      },
    },
  }
}

function matchesFilesPattern(file: string, pattern: string): boolean {
  const escapePattern = (part: string): string => part.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const source = pattern
    .split('**')
    .map((chunk) => chunk.split('*').map(escapePattern).join('[^/]*'))
    .join('.*')
  return new RegExp(`^${source}$`).test(file)
}

describe('FileRaftStorage legacy load', () => {
  it('loads a legacy Telegram-shaped state for compatible migration', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const storage = new FileRaftStorage({ path: statePath })
    expect(await storage.load()).toBeNull()
    expect(storage.backupPath).toBe(legacyBackupPath(statePath))
    expect(legacyBackupPath(statePath)).toBe(`${statePath}.pre-compaction-backup.json`)

    const text = writeLegacyFile(statePath)
    expect(await storage.load()).toEqual(legacyState)
    expect(isLegacyRaftState(legacyState)).toBe(true)
    expect(readFileSync(statePath, 'utf8')).toBe(text)
    expect(existsSync(storage.backupPath)).toBe(false)
  })

  it('rejects corrupt or unknown state formats without rewriting them', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const storage = new FileRaftStorage({ path: statePath })

    const cases: readonly (readonly [string, string])[] = [
      ['{"currentTerm":', 'Raft state file is not valid JSON'],
      ['[]', 'Raft state file must contain an object'],
      [
        JSON.stringify({ currentTerm: 1, votedFor: null, log: 'not-an-array', commitIndex: 0 }),
        'Legacy Raft state is corrupt',
      ],
      [
        JSON.stringify({ version: RAFT_STATE_VERSION, currentTerm: 1, votedFor: null, log: [] }),
        'Raft state version is unsupported without a known format',
      ],
      [
        JSON.stringify({ ...v2State(), version: RAFT_STATE_VERSION + 1 }),
        'Raft state format or version is unsupported',
      ],
    ]
    for (const [text, message] of cases) {
      writeFileSync(statePath, text, 'utf8')
      expect(() => storage.load()).toThrow(message)
      expect(readFileSync(statePath, 'utf8')).toBe(text)
    }
  })
})

describe('FileRaftStorage migration to v2', () => {
  it('writes a verified pre-compaction backup before replacing legacy state with v2', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const storage = new FileRaftStorage({ path: statePath })
    writeLegacyFile(statePath)
    const backupPath = legacyBackupPath(statePath)
    expect(existsSync(backupPath)).toBe(false)

    await storage.save(v2State())

    expect(existsSync(backupPath)).toBe(true)
    const rawBackup = JSON.parse(readFileSync(backupPath, 'utf8')) as LegacyRaftBackupEnvelope
    const expectedHash = createHash('sha256')
      .update(`${JSON.stringify(legacyState, null, 2)}\n`)
      .digest('hex')
    expect(rawBackup).toEqual({
      format: LEGACY_BACKUP_FORMAT,
      version: LEGACY_BACKUP_VERSION,
      sha256: expectedHash,
      state: legacyState,
    })
    expect(verifyLegacyBackup(rawBackup)).toEqual(legacyState)
    expect(readLegacyBackup(backupPath)).toEqual(legacyState)

    const saved = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>
    expect(saved).toEqual(v2State())
    expect(saved.format).toBe(RAFT_STATE_FORMAT)
    expect(saved.version).toBe(2)
    expect(Array.isArray(saved.entries)).toBe(true)
    expect('log' in saved).toBe(false)
    expect(tempFiles(dir)).toEqual([])
    expect(await storage.load()).toEqual(v2State())
    expect(readLegacyBackup(backupPath)).toEqual(legacyState)
  })

  it('does not replace legacy state when the backup cannot be written first', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const text = writeLegacyFile(statePath)
    const blocker = join(dir, 'blocked')
    writeFileSync(blocker, 'not a directory', 'utf8')
    const storage = new FileRaftStorage({
      path: statePath,
      backupPath: join(blocker, 'backup.json'),
    })

    await expect(storage.save(v2State())).rejects.toThrow()
    expect(readFileSync(statePath, 'utf8')).toBe(text)
    expect(await storage.load()).toEqual(legacyState)
  })

  it('refuses to overwrite a corrupt existing state file', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const storage = new FileRaftStorage({ path: statePath })
    const backupPath = legacyBackupPath(statePath)

    writeFileSync(statePath, '{"currentTerm":', 'utf8')
    await expect(storage.save(v2State())).rejects.toThrow(
      'Existing Raft state is corrupt; refusing to overwrite it',
    )
    expect(readFileSync(statePath, 'utf8')).toBe('{"currentTerm":')

    const corruptLegacy = JSON.stringify({
      currentTerm: 1,
      votedFor: null,
      log: 'not-an-array',
      commitIndex: 0,
    })
    writeFileSync(statePath, corruptLegacy, 'utf8')
    await expect(storage.save(v2State())).rejects.toThrow(
      'Existing Raft state has an unsupported format; refusing to overwrite it',
    )
    expect(readFileSync(statePath, 'utf8')).toBe(corruptLegacy)
    expect(existsSync(backupPath)).toBe(false)
  })

  it('refuses to overwrite legacy state when an existing backup is corrupt or mismatched', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const storage = new FileRaftStorage({ path: statePath })
    const backupPath = legacyBackupPath(statePath)
    const text = writeLegacyFile(statePath)

    await writeLegacyBackup(backupPath, { ...legacyState, currentTerm: 9 })
    const mismatchedBackup = readFileSync(backupPath, 'utf8')
    await expect(storage.save(v2State())).rejects.toThrow(
      'Existing legacy Raft backup does not match the current state',
    )
    expect(readFileSync(statePath, 'utf8')).toBe(text)
    expect(readFileSync(backupPath, 'utf8')).toBe(mismatchedBackup)

    writeFileSync(backupPath, '{not json', 'utf8')
    await expect(storage.save(v2State())).rejects.toThrow('Legacy Raft backup is not valid JSON')
    expect(readFileSync(statePath, 'utf8')).toBe(text)

    await writeLegacyBackup(backupPath, legacyState)
    await storage.save(v2State())
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(v2State())
    expect(readLegacyBackup(backupPath)).toEqual(legacyState)
  })

  it('reuses a matching backup when a restored legacy state is migrated again', async () => {
    const { statePath, backupPath, backupText } = await migratedState()
    await restoreRaftStateBackup({ statePath })
    expect(await new FileRaftStorage({ path: statePath }).load()).toEqual(legacyState)

    await new FileRaftStorage({ path: statePath }).save(v2State())
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(v2State())
    expect(readFileSync(backupPath, 'utf8')).toBe(backupText)
  })
})

describe('restoreRaftStateBackup', () => {
  it('verifies and atomically restores the legacy state over v2', async () => {
    const { dir, statePath, backupPath, backupText, v2Text } = await migratedState()
    expect(JSON.parse(v2Text)).toEqual(v2State())

    const result = await restoreRaftStateBackup({ statePath })
    expect(result).toEqual({ statePath, backupPath })
    const restoredText = readFileSync(statePath, 'utf8')
    expect(restoredText).toBe(legacyText())
    expect(JSON.parse(restoredText)).toEqual(legacyState)
    expect(readFileSync(backupPath, 'utf8')).toBe(backupText)
    expect(await new FileRaftStorage({ path: statePath }).load()).toEqual(legacyState)
    expect(oldBinaryLoads(restoredText)).toEqual(legacyState)
    expect(tempFiles(dir)).toEqual([])
  })

  it('restores from an explicit backup path', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const customBackup = join(dir, 'custom-backup.json')
    writeLegacyFile(statePath)
    const storage = new FileRaftStorage({ path: statePath, backupPath: customBackup })
    await storage.save(v2State())
    expect(existsSync(legacyBackupPath(statePath))).toBe(false)

    const result = await restoreRaftStateBackup({ statePath, backupPath: customBackup })
    expect(result).toEqual({ statePath, backupPath: customBackup })
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(legacyState)
  })

  it('refuses a missing backup without modifying the target state', async () => {
    const { statePath, backupPath, v2Text } = await migratedState()
    rmSync(backupPath)
    await expect(restoreRaftStateBackup({ statePath })).rejects.toThrow(
      `Legacy Raft backup was not found at ${backupPath}`,
    )
    expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
  })

  it('refuses a corrupt backup without modifying the target state', async () => {
    for (const [corrupt, message] of [
      ['{broken', 'Legacy Raft backup is not valid JSON'],
      ['[]', 'Legacy Raft backup is corrupt'],
    ] as const) {
      const { statePath, backupPath, v2Text } = await migratedState()
      writeFileSync(backupPath, corrupt, 'utf8')
      await expect(restoreRaftStateBackup({ statePath })).rejects.toThrow(message)
      expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
    }
  })

  it('refuses wrong format or version without modifying the target state', async () => {
    for (const [changes, message] of [
      [{ format: 'other-format' }, 'Legacy Raft backup format is unsupported'],
      [{ version: LEGACY_BACKUP_VERSION + 1 }, 'Legacy Raft backup version is unsupported'],
    ] as const) {
      const { statePath, backupPath, backupText, v2Text } = await migratedState()
      const envelope = JSON.parse(backupText) as Record<string, unknown>
      writeFileSync(backupPath, JSON.stringify({ ...envelope, ...changes }), 'utf8')
      await expect(restoreRaftStateBackup({ statePath })).rejects.toThrow(message)
      expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
    }
  })

  it('refuses a checksum mismatch or corrupt state without modifying the target state', async () => {
    const tampering = [
      [
        (envelope: LegacyRaftBackupEnvelope): unknown => ({
          ...envelope,
          state: { ...envelope.state, currentTerm: 9 },
        }),
        'Legacy Raft backup checksum does not match',
      ],
      [
        (envelope: LegacyRaftBackupEnvelope): unknown => ({
          ...envelope,
          state: { currentTerm: 1 },
        }),
        'Legacy Raft backup state is corrupt',
      ],
    ] as const
    for (const [tamper, message] of tampering) {
      const { statePath, backupPath, backupText, v2Text } = await migratedState()
      const envelope = JSON.parse(backupText) as LegacyRaftBackupEnvelope
      writeFileSync(backupPath, JSON.stringify(tamper(envelope)), 'utf8')
      await expect(restoreRaftStateBackup({ statePath })).rejects.toThrow(message)
      expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
    }
  })
})

describe('restore CLI', () => {
  it('parses --state, optional --backup, --help and a positional state path', () => {
    expect(parseRestoreArgs(['--state', 'state.json'])).toEqual({ statePath: 'state.json' })
    expect(parseRestoreArgs(['--state', 'state.json', '--backup', 'backup.json'])).toEqual({
      statePath: 'state.json',
      backupPath: 'backup.json',
    })
    expect(parseRestoreArgs(['--backup', 'backup.json', '--state', 'state.json'])).toEqual({
      statePath: 'state.json',
      backupPath: 'backup.json',
    })
    expect(parseRestoreArgs(['state.json'])).toEqual({ statePath: 'state.json' })
    expect(parseRestoreArgs(['--help'])).toEqual({ help: true })
    expect(parseRestoreArgs(['-h'])).toEqual({ help: true })
  })

  it('rejects missing and malformed arguments', () => {
    expect(() => parseRestoreArgs([])).toThrow('a Raft state path is required')
    expect(() => parseRestoreArgs(['--state'])).toThrow('--state requires a path')
    expect(() => parseRestoreArgs(['--state', '--backup', 'backup.json'])).toThrow(
      '--state requires a path',
    )
    expect(() => parseRestoreArgs(['--state', 'state.json', '--backup'])).toThrow(
      '--backup requires a path',
    )
    expect(() => parseRestoreArgs(['--backup'])).toThrow('--backup requires a path')
    expect(() => parseRestoreArgs(['--state', ''])).toThrow('a Raft state path is required')
    expect(() => parseRestoreArgs(['--state', 'state.json', '--unknown'])).toThrow(
      'unknown option: --unknown',
    )
    expect(() => parseRestoreArgs(['-x'])).toThrow('unknown option: -x')
    expect(() => parseRestoreArgs(['a.json', 'b.json'])).toThrow(
      'only one state path may be provided',
    )
  })

  it('restores via --state and reports the verified backup on stdout', async () => {
    const { statePath, backupPath, v2Text } = await migratedState()
    expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
    const out = captureIo()
    const code = await runRestoreCli(['--state', statePath], out.io)
    expect(code).toBe(0)
    expect(out.stdout).toEqual([`restored legacy Raft state from ${backupPath} to ${statePath}`])
    expect(out.stderr).toEqual([])
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(legacyState)
  })

  it('restores via an explicit --backup path', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    const customBackup = join(dir, 'custom-backup.json')
    writeLegacyFile(statePath)
    await new FileRaftStorage({ path: statePath, backupPath: customBackup }).save(v2State())
    const out = captureIo()
    const code = await runRestoreCli(['--state', statePath, '--backup', customBackup], out.io)
    expect(code).toBe(0)
    expect(out.stdout).toEqual([`restored legacy Raft state from ${customBackup} to ${statePath}`])
    expect(out.stderr).toEqual([])
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(legacyState)
  })

  it('prints usage for --help and returns zero', async () => {
    const out = captureIo()
    expect(await runRestoreCli(['--help'], out.io)).toBe(0)
    expect(RESTORE_USAGE).toBe(
      'usage: dsh-mesh-restore --state <raft-state.json> [--backup <legacy-backup.json>]',
    )
    expect(out.stdout).toEqual([RESTORE_USAGE])
    expect(out.stderr).toEqual([])
  })

  it('returns one with a stderr message for missing arguments and unknown flags', async () => {
    const missing = captureIo()
    expect(await runRestoreCli([], missing.io)).toBe(1)
    expect(missing.stdout).toEqual([])
    expect(missing.stderr).toEqual(['a Raft state path is required'])

    const unknown = captureIo()
    expect(await runRestoreCli(['--state', 'state.json', '--force'], unknown.io)).toBe(1)
    expect(unknown.stdout).toEqual([])
    expect(unknown.stderr).toEqual(['unknown option: --force'])
  })

  it('returns one and leaves v2 state untouched when the backup is invalid', async () => {
    const { statePath, backupPath, v2Text } = await migratedState()
    rmSync(backupPath)
    const out = captureIo()
    expect(await runRestoreCli(['--state', statePath], out.io)).toBe(1)
    expect(out.stdout).toEqual([])
    expect(out.stderr).toEqual([`Legacy Raft backup was not found at ${backupPath}`])
    expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
  })

  const cliPath = join(packageDir, 'lib', 'restore-cli.js')
  it.skipIf(!existsSync(cliPath))('runs the built restore entry point', async () => {
    const { statePath, backupPath } = await migratedState()
    const restored = spawnSync(process.execPath, [cliPath, '--state', statePath], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(restored.status).toBe(0)
    expect(restored.stdout.trim()).toBe(
      `restored legacy Raft state from ${backupPath} to ${statePath}`,
    )
    expect(restored.stderr).toBe('')
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(legacyState)

    const help = spawnSync(process.execPath, [cliPath, '--help'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(help.status).toBe(0)
    expect(help.stdout.trim()).toBe(RESTORE_USAGE)

    const missing = spawnSync(process.execPath, [cliPath], {
      encoding: 'utf8',
      windowsHide: true,
    })
    expect(missing.status).toBe(1)
    expect(missing.stderr.trim()).toBe('a Raft state path is required')
  })

  it.skipIf(!existsSync(cliPath))(
    'runs the built restore entry point through a package link',
    () => {
      const linkRoot = mkdtempSync(join(tmpdir(), 'mesh-core-link-'))
      try {
        const linkedPackage = join(linkRoot, 'mesh-core')
        symlinkSync(packageDir, linkedPackage, process.platform === 'win32' ? 'junction' : 'dir')
        const help = spawnSync(
          process.execPath,
          [join(linkedPackage, 'lib', 'restore-cli.js'), '--help'],
          { encoding: 'utf8', windowsHide: true },
        )
        expect(help.status).toBe(0)
        expect(help.stdout.trim()).toBe(RESTORE_USAGE)
        expect(help.stderr).toBe('')
      } finally {
        rmSync(linkRoot, { recursive: true, force: true })
      }
    },
  )
})

describe('mesh-core restore manifest', () => {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
    readonly bin?: Readonly<Record<string, string>>
    readonly exports?: Readonly<
      Record<string, { readonly types?: string; readonly default?: string }>
    >
    readonly files?: readonly string[]
  }

  it('declares the installed dsh-mesh-restore bin and ./restore export', () => {
    expect(manifest.bin?.['dsh-mesh-restore']).toBe('./lib/restore-cli.js')
    expect(manifest.exports?.['./restore']).toEqual({
      types: './lib/restore.d.ts',
      default: './lib/restore.js',
    })
  })

  it('publishes the compiled bin and export outputs through files patterns', () => {
    const files = manifest.files ?? []
    const required = [
      'lib/restore-cli.js',
      'lib/restore.js',
      'lib/restore.d.ts',
      'lib/state-store.js',
    ]
    for (const file of required) {
      expect(files.some((pattern) => matchesFilesPattern(file, pattern))).toBe(true)
    }
  })
})

describe('older binary fail-closed evidence', () => {
  it('v2 state has no top-level legacy log field and is rejected by the old reader', async () => {
    const dir = workDir()
    const statePath = join(dir, 'raft-node-a.json')
    writeLegacyFile(statePath)
    const storage = new FileRaftStorage({ path: statePath })
    await storage.save(v2State())
    const v2Text = readFileSync(statePath, 'utf8')
    const v2 = JSON.parse(v2Text) as Record<string, unknown>

    expect(v2.format).toBe(RAFT_STATE_FORMAT)
    expect(v2.version).toBe(2)
    expect(Array.isArray(v2.entries)).toBe(true)
    expect('log' in v2).toBe(false)
    expect(isLegacyRaftState(v2)).toBe(false)
    expect(() => oldBinaryLoads(v2Text)).toThrow('Persisted Raft log must be an array')
    expect(readFileSync(statePath, 'utf8')).toBe(v2Text)
  })

  it('refuses an unknown future format without rewriting it', async () => {
    const { statePath, v2Text } = await migratedState()
    const storage = new FileRaftStorage({ path: statePath })
    const futureText = `${JSON.stringify({ ...JSON.parse(v2Text), version: RAFT_STATE_VERSION + 1 }, null, 2)}\n`
    writeFileSync(statePath, futureText, 'utf8')

    expect(() => storage.load()).toThrow('Raft state format or version is unsupported')
    await expect(storage.save(v2State())).rejects.toThrow(
      'Existing Raft state has an unsupported format; refusing to overwrite it',
    )
    expect(readFileSync(statePath, 'utf8')).toBe(futureText)
  })
})
