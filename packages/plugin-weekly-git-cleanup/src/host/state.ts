import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export type BindingState = 'bound' | 'paused-by-plugin' | 'deleting' | 'absent'

/** Durable ownership record for the one task this plugin installation manages. */
export interface Binding {
  readonly version: 1
  readonly taskId: string
  readonly templateVersion: number
  readonly lastAppliedPrompt: string
  readonly state: BindingState
}

const STATES: ReadonlySet<string> = new Set(['bound', 'paused-by-plugin', 'deleting', 'absent'])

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
    typeof value.state !== 'string' ||
    !STATES.has(value.state)
  ) {
    throw new Error(`weekly-git-cleanup: invalid binding in ${file}`)
  }
  return {
    version: 1,
    taskId: value.taskId,
    templateVersion: value.templateVersion,
    lastAppliedPrompt: value.lastAppliedPrompt,
    state: value.state as BindingState,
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
  const override = env.DSH_SETUP_WEEKLY_CLEANUP_STATE_ROOT?.trim()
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
