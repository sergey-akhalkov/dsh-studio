import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export type BindingState = 'bound' | 'paused-by-plugin' | 'removing' | 'deleting' | 'absent'

/** Durable ownership record for the one task this plugin installation manages. */
export interface Binding {
  readonly version: 1
  readonly taskId: string
  readonly templateVersion: number
  readonly lastAppliedPrompt: string
  /** True only when the plugin created or previously updated this exact prompt. */
  readonly promptOwned: boolean
  readonly state: BindingState
  /** Present while `removing`: the plugin paused an active task and should resume it on reattach. */
  readonly removalPaused?: boolean
}

const STATES: ReadonlySet<string> = new Set([
  'bound',
  'paused-by-plugin',
  'removing',
  'deleting',
  'absent',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseBinding(value: unknown, file: string): Binding {
  if (!isRecord(value)) throw new Error(`weekly-git-cleanup: invalid binding in ${file}`)
  if (
    value.version !== 1 ||
    typeof value.taskId !== 'string' ||
    value.taskId.trim() === '' ||
    typeof value.templateVersion !== 'number' ||
    !Number.isInteger(value.templateVersion) ||
    value.templateVersion < 1 ||
    typeof value.lastAppliedPrompt !== 'string' ||
    value.lastAppliedPrompt.trim() === '' ||
    typeof value.promptOwned !== 'boolean' ||
    typeof value.state !== 'string' ||
    !STATES.has(value.state) ||
    (value.removalPaused !== undefined && typeof value.removalPaused !== 'boolean')
  ) {
    throw new Error(`weekly-git-cleanup: invalid binding in ${file}`)
  }
  return {
    version: 1,
    taskId: value.taskId,
    templateVersion: value.templateVersion,
    lastAppliedPrompt: value.lastAppliedPrompt,
    promptOwned: value.promptOwned,
    state: value.state as BindingState,
    ...(value.removalPaused === undefined ? {} : { removalPaused: value.removalPaused }),
  }
}

/** Read the binding; a missing file means this installation has no binding yet. */
export function readBinding(file: string): Binding | undefined {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`weekly-git-cleanup: invalid binding JSON in ${file}`)
  }
  return parseBinding(parsed, file)
}

/** Atomically replace the binding so a crash never leaves partial JSON. */
export function writeBinding(file: string, binding: Binding): void {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(binding, null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** Remove a binding after its task was deleted or found already gone. */
export function clearBinding(file: string): void {
  rmSync(file, { force: true })
}

/** Machine-local root for bindings; tests and throwaway runs can override it. */
export function defaultStateRoot(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const override = env.DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT?.trim()
  return override !== undefined && override !== ''
    ? resolve(override)
    : join(home, '.dsh-setup', 'weekly-git-cleanup')
}

/** Stable identity of the Host Schedule store this binding belongs to. */
export function scopeIdFor(
  input: {
    readonly profileDir?: string
    readonly env?: NodeJS.ProcessEnv
    readonly home?: string
    readonly platform?: NodeJS.Platform
  } = {},
): string {
  const env = input.env ?? process.env
  const home = input.home ?? homedir()
  const platform = input.platform ?? process.platform
  const profileDir = input.profileDir?.trim()
  let source: string
  if (profileDir !== undefined && profileDir !== '') {
    source = `profile:${resolve(profileDir)}`
  } else {
    const dshHome = env.DSH_HOME?.trim() || join(home, '.dsh')
    const profile = env.DSH_PROFILE?.trim() || 'default'
    source = `home:${resolve(dshHome)}\0profile:${profile}`
  }
  if (platform === 'win32') source = source.toLowerCase()
  return createHash('sha256').update(source).digest('hex').slice(0, 24)
}

/** Absolute binding file for one Host scope under the machine-local state root. */
export function bindingFilePath(root: string, scopeId: string): string {
  return join(root, `${scopeId}.json`)
}

const LOCKS_KEY = Symbol.for('dsh-studio.weekly-git-cleanup.locks.v1')

function scopeLocks(): Map<string, Promise<void>> {
  const store = globalThis as unknown as Record<symbol, Map<string, Promise<void>> | undefined>
  let locks = store[LOCKS_KEY]
  if (locks === undefined) {
    locks = new Map()
    store[LOCKS_KEY] = locks
  }
  return locks
}

/**
 * Serialize reconciliation and lifecycle changes for one binding file inside
 * this Host process. The registry is process-global so HMR module eviction
 * cannot create a second lock table for the same scope.
 */
export async function withScopeLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const locks = scopeLocks()
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(task)
  const settled = run.then(
    () => undefined,
    () => undefined,
  )
  locks.set(key, settled)
  try {
    return await run
  } finally {
    if (locks.get(key) === settled) locks.delete(key)
  }
}
