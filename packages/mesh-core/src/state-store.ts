/** File-backed Raft state, legacy backup migration and verified restore. */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isRecord } from './guards.js'
import {
  RAFT_STATE_FORMAT,
  RAFT_STATE_VERSION,
  type RaftLegacyPersistedState,
  type RaftPersistedState,
  type RaftPersistedStateV2,
  type RaftStorage,
} from './raft.js'

export const LEGACY_BACKUP_FORMAT = 'dsh-mesh-raft-legacy-backup'
export const LEGACY_BACKUP_VERSION = 1

export interface LegacyRaftBackupEnvelope {
  readonly format: typeof LEGACY_BACKUP_FORMAT
  readonly version: typeof LEGACY_BACKUP_VERSION
  readonly sha256: string
  readonly state: RaftLegacyPersistedState
}

export function legacyBackupPath(statePath: string): string {
  return `${statePath}.pre-compaction-backup.json`
}

function isInteger(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

export function isLegacyRaftState(value: unknown): value is RaftLegacyPersistedState {
  return (
    isRecord(value) &&
    value.format === undefined &&
    isInteger(value.currentTerm) &&
    (value.votedFor === null || typeof value.votedFor === 'string') &&
    Array.isArray(value.log) &&
    isInteger(value.commitIndex)
  )
}

function legacyStateText(state: RaftLegacyPersistedState): string {
  return `${JSON.stringify(state, null, 2)}\n`
}

function legacyStateHash(state: RaftLegacyPersistedState): string {
  return createHash('sha256').update(legacyStateText(state)).digest('hex')
}

function isRetryableReplaceError(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

async function atomicWrite(path: string, text: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 })
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temp, path)
        break
      } catch (error) {
        if (attempt >= 4 || !isRetryableReplaceError(error)) throw error
        await new Promise<void>((resolve) => setTimeout(resolve, 25 * 2 ** attempt))
      }
    }
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

export function verifyLegacyBackup(value: unknown): RaftLegacyPersistedState {
  if (!isRecord(value)) throw new Error('Legacy Raft backup is corrupt')
  if (value.format !== LEGACY_BACKUP_FORMAT) {
    throw new Error('Legacy Raft backup format is unsupported')
  }
  if (value.version !== LEGACY_BACKUP_VERSION) {
    throw new Error('Legacy Raft backup version is unsupported')
  }
  if (!isLegacyRaftState(value.state)) throw new Error('Legacy Raft backup state is corrupt')
  if (value.sha256 !== legacyStateHash(value.state)) {
    throw new Error('Legacy Raft backup checksum does not match')
  }
  return value.state
}

export function readLegacyBackup(backupPath: string): RaftLegacyPersistedState {
  if (!existsSync(backupPath)) {
    throw new Error(`Legacy Raft backup was not found at ${backupPath}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(backupPath, 'utf8'))
  } catch {
    throw new Error('Legacy Raft backup is not valid JSON')
  }
  return verifyLegacyBackup(parsed)
}

export async function writeLegacyBackup(
  backupPath: string,
  state: RaftLegacyPersistedState,
): Promise<void> {
  const envelope: LegacyRaftBackupEnvelope = {
    format: LEGACY_BACKUP_FORMAT,
    version: LEGACY_BACKUP_VERSION,
    sha256: legacyStateHash(state),
    state,
  }
  await atomicWrite(backupPath, `${JSON.stringify(envelope, null, 2)}\n`)
  const verified = readLegacyBackup(backupPath)
  if (legacyStateHash(verified) !== envelope.sha256) {
    throw new Error('Legacy Raft backup failed post-write verification')
  }
}

export interface RestoreRaftStateOptions {
  readonly statePath: string
  readonly backupPath?: string
}

/** Verify the preserved legacy state and atomically restore it over the new format. */
export async function restoreRaftStateBackup(
  options: RestoreRaftStateOptions,
): Promise<{ readonly statePath: string; readonly backupPath: string }> {
  const backupPath = options.backupPath ?? legacyBackupPath(options.statePath)
  const state = readLegacyBackup(backupPath)
  await atomicWrite(options.statePath, legacyStateText(state))
  const restored: unknown = JSON.parse(readFileSync(options.statePath, 'utf8'))
  if (!isLegacyRaftState(restored) || legacyStateHash(restored) !== legacyStateHash(state)) {
    throw new Error('Restored Raft state failed verification')
  }
  return { statePath: options.statePath, backupPath }
}

export interface FileRaftStorageOptions {
  readonly path: string
  readonly backupPath?: string
}

/** File-backed storage that backs up a legacy state before its first v2 rewrite. */
export class FileRaftStorage<TState = unknown> implements RaftStorage<TState> {
  readonly path: string
  readonly backupPath: string

  constructor(options: FileRaftStorageOptions) {
    if (typeof options.path !== 'string' || options.path.trim() === '') {
      throw new Error('Raft state path is required')
    }
    this.path = options.path
    this.backupPath = options.backupPath ?? legacyBackupPath(options.path)
  }

  load(): RaftPersistedState<TState> | null {
    if (!existsSync(this.path)) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch {
      throw new Error('Raft state file is not valid JSON')
    }
    if (!isRecord(parsed)) throw new Error('Raft state file must contain an object')
    if (parsed.format !== undefined) {
      if (parsed.format !== RAFT_STATE_FORMAT || parsed.version !== RAFT_STATE_VERSION) {
        throw new Error('Raft state format or version is unsupported')
      }
      return parsed as unknown as RaftPersistedStateV2<TState>
    }
    if (parsed.version !== undefined) {
      throw new Error('Raft state version is unsupported without a known format')
    }
    if (!isLegacyRaftState(parsed)) throw new Error('Legacy Raft state is corrupt')
    return parsed
  }

  async save(state: RaftPersistedState<TState>): Promise<void> {
    if (
      !isRecord(state) ||
      state.format !== RAFT_STATE_FORMAT ||
      state.version !== RAFT_STATE_VERSION
    ) {
      throw new Error('FileRaftStorage only saves version 2 Raft state')
    }
    if (existsSync(this.path)) {
      let existing: unknown
      try {
        existing = JSON.parse(readFileSync(this.path, 'utf8'))
      } catch {
        throw new Error('Existing Raft state is corrupt; refusing to overwrite it')
      }
      if (isRecord(existing) && existing.format === undefined && isLegacyRaftState(existing)) {
        if (existsSync(this.backupPath)) {
          const backedUp = readLegacyBackup(this.backupPath)
          if (legacyStateHash(backedUp) !== legacyStateHash(existing)) {
            throw new Error('Existing legacy Raft backup does not match the current state')
          }
        } else {
          await writeLegacyBackup(this.backupPath, existing)
        }
      } else if (
        !isRecord(existing) ||
        existing.format !== RAFT_STATE_FORMAT ||
        existing.version !== RAFT_STATE_VERSION
      ) {
        throw new Error('Existing Raft state has an unsupported format; refusing to overwrite it')
      }
    }
    await atomicWrite(this.path, `${JSON.stringify(state, null, 2)}\n`)
  }
}
