import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import { HARD_CAPTURE_BYTES, MAX_TIMEOUT_MS, type ResolvedGhConfig } from './config.js'
import type { HelpCatalog } from './help.js'
import {
  assessCommand,
  type CommandAssessment,
  type HardBlock,
  hardBlockForArgv,
} from './policy.js'
import { type GhResolver, validateHostname, validateRepoContext } from './resolver.js'
import type { ExecutableInfo } from './types.js'
import { GhError } from './types.js'

export interface GhRunArgs {
  argv: string[]
  cwd?: string
  hostname?: string
  repo?: string
  timeoutMs?: number
  maxOutputBytes?: number
}

const RUN_KEYS = new Set(['argv', 'cwd', 'hostname', 'repo', 'timeoutMs', 'maxOutputBytes'])

function assertNoContextConflict(parsed: GhRunArgs): void {
  const { argv, hostname, repo } = parsed
  if (
    hostname !== undefined &&
    argv.some((arg) => arg === '--hostname' || arg.startsWith('--hostname='))
  )
    throw new GhError(
      'hostname option conflicts with an explicit --hostname in argv',
      'GH_INVALID_ARGUMENT',
    )
  if (
    repo !== undefined &&
    argv.some(
      (arg) =>
        arg === '--repo' ||
        arg.startsWith('--repo=') ||
        arg === '-R' ||
        (arg.startsWith('-R') && arg.length > 2 && !arg.startsWith('--')),
    )
  )
    throw new GhError(
      'repo option conflicts with an explicit --repo/-R in argv',
      'GH_INVALID_ARGUMENT',
    )
  if (repo !== undefined && hostname !== undefined) {
    const parts = repo.split('/')
    if (parts.length === 3 && parts[0] !== hostname)
      throw new GhError(
        'repo host and hostname option select different GitHub hosts',
        'GH_INVALID_ARGUMENT',
      )
  }
}

/** Validate model-facing gh_run parameters and bounded overrides. */
export function parseGhRunArgs(raw: unknown, config: ResolvedGhConfig): GhRunArgs {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new GhError('gh_run arguments must be an object', 'GH_INVALID_ARGUMENT')
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record))
    if (!RUN_KEYS.has(key))
      throw new GhError(`gh_run received unknown option "${key}"`, 'GH_INVALID_ARGUMENT')
  if (!Array.isArray(record.argv) || record.argv.length === 0)
    throw new GhError('gh_run requires a non-empty argv string array', 'GH_INVALID_ARGUMENT')
  const argv = record.argv.map((value) => {
    if (typeof value !== 'string')
      throw new GhError('gh_run argv must contain only strings', 'GH_INVALID_ARGUMENT')
    if (value.includes('\0'))
      throw new GhError('gh_run argv must not contain NUL bytes', 'GH_INVALID_ARGUMENT')
    return value
  })
  if (argv[0]?.length === 0)
    throw new GhError('gh_run command name must not be empty', 'GH_INVALID_ARGUMENT')
  const result: GhRunArgs = { argv }
  if (record.cwd !== undefined) {
    if (typeof record.cwd !== 'string' || record.cwd.length === 0 || record.cwd.includes('\0'))
      throw new GhError(
        'gh_run cwd must be a non-empty path without NUL bytes',
        'GH_INVALID_ARGUMENT',
      )
    result.cwd = record.cwd
  }
  if (record.hostname !== undefined) {
    if (typeof record.hostname !== 'string')
      throw new GhError('gh_run hostname must be a string', 'GH_INVALID_ARGUMENT')
    result.hostname = validateHostname(record.hostname)
  }
  if (record.repo !== undefined) {
    if (typeof record.repo !== 'string')
      throw new GhError('gh_run repo must be a string', 'GH_INVALID_ARGUMENT')
    result.repo = validateRepoContext(record.repo)
  }
  for (const [name, maximum] of [
    ['timeoutMs', MAX_TIMEOUT_MS],
    ['maxOutputBytes', HARD_CAPTURE_BYTES],
  ] as const) {
    const value = record[name]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maximum)
      throw new GhError(
        `gh_run ${name} must be a positive integer no greater than ${maximum}`,
        'GH_INVALID_ARGUMENT',
      )
    result[name] = value
  }
  void config
  assertNoContextConflict(result)
  return result
}

function blockedDecision(block: HardBlock): PreToolDecision {
  return {
    kind: 'deny',
    reason: block.reason,
    info: { name: 'GhError', code: 'GH_BLOCKED' },
  }
}

function writeDenial(assessment: CommandAssessment): PreToolDecision {
  return {
    kind: 'deny',
    reason: `writePolicy "deny" permits only conservatively classified reads; this ${assessment.kind} operation is refused.`,
    info: { name: 'GhError', code: 'GH_BLOCKED' },
  }
}

/**
 * Wires gh_run's policy into DSH's policy pipeline. Pre-execute asks for
 * mutations/unclassified operations under `ask`; the monotonic guard repeats
 * hard blocks and fails closed if policy verification did not run.
 */
export class GhRunPolicy {
  readonly #resolver: GhResolver
  readonly #help: HelpCatalog
  readonly #config: ResolvedGhConfig
  readonly #assessments = new WeakMap<object, CommandAssessment>()

  constructor(resolver: GhResolver, help: HelpCatalog, config: ResolvedGhConfig) {
    this.#resolver = resolver
    this.#help = help
    this.#config = config
  }

  /** Select the executable and classify one validated gh_run call. */
  async assess(
    exec: ToolExecution,
    parsed: GhRunArgs,
  ): Promise<{
    executable: ExecutableInfo
    assessment: CommandAssessment
  }> {
    const executable = await this.#resolver.select()
    const first = parsed.argv[0] as string
    const bare = first.startsWith('-') || first === 'help'
    const builtins = bare ? new Set(['help']) : await this.#help.builtins(exec, executable)
    return { executable, assessment: assessCommand(parsed.argv, builtins) }
  }

  async preExecute(
    exec: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> {
    if (exec.name !== 'gh_run') return next()
    let parsed: GhRunArgs
    try {
      parsed = parseGhRunArgs(exec.arguments, this.#config)
    } catch {
      return next()
    }
    const { assessment } = await this.assess(exec, parsed)
    this.#assessments.set(exec, assessment)
    if (assessment.block !== undefined) return blockedDecision(assessment.block)
    if (this.#config.writePolicy === 'deny' && assessment.kind !== 'read')
      return writeDenial(assessment)
    const decision = await next()
    if (decision.kind !== 'allow') return decision
    if (this.#config.writePolicy === 'ask' && assessment.kind !== 'read') {
      return {
        kind: 'ask',
        reason: `gh_run requests a ${assessment.kind} GitHub CLI operation; writePolicy is "ask".`,
        displayReason: { en: 'Allow this GitHub CLI operation?' },
      }
    }
    return decision
  }

  /** Monotonic guard: block hard exclusions, deny-policy writes, and unverified calls. */
  guard(
    exec: Readonly<ToolExecution>,
  ): { reason: string; info?: { name: string; code: string } } | undefined {
    if (exec.name !== 'gh_run') return undefined
    let parsed: GhRunArgs
    try {
      parsed = parseGhRunArgs(exec.arguments, this.#config)
    } catch {
      return undefined
    }
    const staticBlock = hardBlockForArgv(parsed.argv)
    if (staticBlock !== undefined)
      return { reason: staticBlock.reason, info: { name: 'GhError', code: 'GH_BLOCKED' } }
    const assessment = this.#assessments.get(exec)
    if (assessment === undefined)
      return {
        reason: 'GitHub CLI policy could not verify this gh_run call; refusing to execute it.',
        info: { name: 'GhError', code: 'GH_BLOCKED' },
      }
    if (assessment.block !== undefined)
      return { reason: assessment.block.reason, info: { name: 'GhError', code: 'GH_BLOCKED' } }
    if (this.#config.writePolicy === 'deny' && assessment.kind !== 'read')
      return {
        reason: `writePolicy "deny" permits only conservatively classified reads; this ${assessment.kind} operation is refused.`,
        info: { name: 'GhError', code: 'GH_BLOCKED' },
      }
    return undefined
  }
}
