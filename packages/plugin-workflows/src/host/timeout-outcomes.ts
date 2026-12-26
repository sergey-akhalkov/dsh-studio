import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HostAuth } from './host-auth.js'

const TIMEOUT_OUTCOME_DOMAIN = 'workflows/timeout-outcome/v1'

/** A still-applicable obligation frozen by an actually expired close preparation. */
export interface TimeoutObligation {
  readonly workspace: string
  readonly session: string
  readonly turn: number
  readonly definition: { readonly id: string; readonly name: string; readonly version: number }
  readonly steps: readonly string[]
  readonly dedupeKey: string
  readonly context: Readonly<Record<string, unknown>>
  readonly capturedAt: number
}

interface StoredTimeoutOutcome {
  readonly v: 1
  readonly obligation: TimeoutObligation
  readonly signature: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function outcomeDirectory(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'timeout-outcomes')
}

function outcomeFile(workspace: string, dedupeKey: string): string {
  const name = createHash('sha256').update(dedupeKey).digest('hex').slice(0, 32)
  return join(outcomeDirectory(workspace), `${name}.json`)
}

function parseObligation(value: unknown): TimeoutObligation | undefined {
  if (!isRecord(value)) return undefined
  const definition = value.definition
  if (
    typeof value.workspace !== 'string' ||
    value.workspace === '' ||
    typeof value.session !== 'string' ||
    value.session === '' ||
    typeof value.turn !== 'number' ||
    !Number.isSafeInteger(value.turn) ||
    !isRecord(definition) ||
    typeof definition.id !== 'string' ||
    typeof definition.name !== 'string' ||
    typeof definition.version !== 'number' ||
    !Array.isArray(value.steps) ||
    !value.steps.every((step): step is string => typeof step === 'string') ||
    typeof value.dedupeKey !== 'string' ||
    value.dedupeKey === '' ||
    !isRecord(value.context) ||
    typeof value.capturedAt !== 'number' ||
    !Number.isFinite(value.capturedAt)
  ) {
    return undefined
  }
  return {
    workspace: value.workspace,
    session: value.session,
    turn: value.turn,
    definition: {
      id: definition.id,
      name: definition.name,
      version: definition.version,
    },
    steps: value.steps,
    dedupeKey: value.dedupeKey,
    context: value.context,
    capturedAt: value.capturedAt,
  }
}

/** Persist one finalized timeout outcome in a host-authenticated file independent of run files. */
export async function persistTimeoutOutcome(
  workspace: string,
  obligation: TimeoutObligation,
  auth: HostAuth,
): Promise<boolean> {
  try {
    const directory = outcomeDirectory(workspace)
    await mkdir(directory, { recursive: true })
    const file = outcomeFile(workspace, obligation.dedupeKey)
    const temporary = `${file}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
    const stored: StoredTimeoutOutcome = {
      v: 1,
      obligation,
      signature: auth.sign(TIMEOUT_OUTCOME_DOMAIN, obligation),
    }
    await writeFile(temporary, `${JSON.stringify(stored)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, file)
    return true
  } catch {
    return false
  }
}

async function readStoredOutcome(
  file: string,
  auth: HostAuth,
): Promise<TimeoutObligation | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (
      !isRecord(parsed) ||
      parsed.v !== 1 ||
      typeof parsed.signature !== 'string' ||
      !auth.verify(TIMEOUT_OUTCOME_DOMAIN, parsed.obligation, parsed.signature)
    ) {
      return undefined
    }
    return parseObligation(parsed.obligation)
  } catch {
    return undefined
  }
}

/** Load and verify all durable timeout outcomes for one workspace. */
export async function listTimeoutOutcomes(
  workspace: string,
  auth: HostAuth,
): Promise<TimeoutObligation[]> {
  let entries: string[]
  try {
    entries = await readdir(outcomeDirectory(workspace))
  } catch {
    return []
  }
  const outcomes: TimeoutObligation[] = []
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue
    const obligation = await readStoredOutcome(join(outcomeDirectory(workspace), entry), auth)
    if (obligation !== undefined) outcomes.push(obligation)
  }
  return outcomes
}

/** Remove a durable queued outcome after its authenticated historical write is confirmed. */
export async function removeTimeoutOutcome(
  workspace: string,
  obligation: TimeoutObligation,
): Promise<void> {
  await unlink(outcomeFile(workspace, obligation.dedupeKey)).catch(() => undefined)
}
