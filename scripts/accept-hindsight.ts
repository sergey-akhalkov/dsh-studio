/**
 * Release-blocking real Windows Hindsight acceptance.
 *
 * usage:
 *   node scripts/accept-hindsight.ts --live --dsh-home <fresh-temp-home>
 *     --profile acceptance --test-remote <owner-supplied-private-test-repo>
 *     --cluster-pcs <owner-supplied-test-pcs> --report <path>
 *
 * The run is side-effect free without --live and refuses unsafe homes before
 * any file is created. Reports contain only sanitized evidence; credentials and
 * synthetic sentinels never enter command lines, logs, or the report.
 */

import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import { homedir, release, tmpdir, type } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  HindsightOwnerApprovalPort,
  HindsightSettingsV1,
  OperationHistoryArtifact,
  WebhookCredentialStoreLike,
} from '../packages/plugin-hindsight/lib/index.js'
import {
  isValidHindsightBranch,
  parseHindsightRemoteUrl,
} from '../packages/plugin-hindsight/src/host/settings-rules.ts'
import { cliSpawnLine, installedCliPath, resolveDshCli } from './lib/cli.ts'
import {
  isHindsightOwnerCeremonyEvidence,
  REQUIRED_LIVE_CHECKS,
} from './lib/hindsight-acceptance-contract.ts'
import { DshCredentialFileStore } from './lib/hindsight-acceptance-credentials.ts'
import {
  type FailoverNodeControl,
  type FailoverNodeSnapshot,
  runTwoVoterFailover,
} from './lib/hindsight-acceptance-failover.ts'
import {
  type AcceptancePorts,
  configureAcceptanceProfile,
  type HeadlessTranscriptEvidence,
  headlessSessionSucceeded,
  parseHeadlessOutcome,
  parseHeadlessSessionId,
  readHeadlessSessionEvidence,
} from './lib/hindsight-acceptance-headless.ts'
import {
  type AcceptanceNodeHandle,
  type AcceptanceNodeStatus,
  startAcceptanceNode,
} from './lib/hindsight-acceptance-node.ts'
import {
  deriveOperatorKey,
  OPERATOR_KEY_ENV,
  type OperatorChannel,
  OperatorController,
  openMeshOperatorChannel,
  parseAcceptancePeerSpec,
} from './lib/hindsight-acceptance-operator.ts'
import {
  createAcceptanceOwnerVerification,
  OwnerCeremonyBlockedError,
  registerAcceptanceOwnerDevice,
} from './lib/hindsight-acceptance-owner.ts'
import { readDshVersions, rootDir } from './lib/workspace.ts'

type PluginLib = typeof import('../packages/plugin-hindsight/lib/index.js')
type GenerationBuild = ReturnType<PluginLib['buildGeneration']>
type GenerationManifest = GenerationBuild['manifest']

const DEFAULT_REPORT =
  'openspec/changes/rework-hindsight-cluster-memory/reviews/acceptance/hindsight-windows.json'
const DEFAULT_PROVIDER = 'deepseek'
const DEFAULT_MODEL = 'deepseek-chat'
const DEFAULT_BRANCH = 'main'
const SESSION_TIMEOUT_MS = 6 * 60_000
// Cold uv extraction on Windows has exceeded 20 minutes on the acceptance PC.
const RUNTIME_TIMEOUT_MS = 45 * 60_000
const INSTALL_TIMEOUT_MS = 20 * 60_000
const BUILD_TIMEOUT_MS = 10 * 60_000

const USAGE = `usage: node scripts/accept-hindsight.ts --live --dsh-home <fresh-temp-home> --profile acceptance --test-remote <owner-supplied-private-test-repo> --cluster-pcs <owner-supplied-test-pcs> [--report <path>] [--branch <name>] [--llm-provider <name>] [--llm-model <name>]

Options:
  --live                   Required. Run the real Windows acceptance (never faked).
  --dsh-home <path>        Fresh empty or creatable directory under the OS temp dir.
                           Never the real ~/.dsh, ~/.hindsight, or ~/.pg0.
  --profile <name>         Throwaway custom profile to create (never desktop/web/headless).
  --test-remote <url>      Owner-supplied private Git test repository (strict URL form).
  --cluster-pcs <list>     First entry is this PC's node id; each additional owner test PC
                           is <node-id>=<host>:<port> for scripts/accept-hindsight-peer.ts.
  --report <path>          Sanitized report path (default: ${DEFAULT_REPORT}).
  --branch <name>          Test remote branch (default: ${DEFAULT_BRANCH}).
  --llm-provider <name>    Hindsight LLM provider (default: ${DEFAULT_PROVIDER}).
  --llm-model <name>       Hindsight LLM model (default: ${DEFAULT_MODEL}).
  -h, --help               Show this help and exit.

The real LLM key is discovered from HINDSIGHT_API_LLM_API_KEY / DEEPSEEK_API_KEY
or the fresh throwaway DSH credential store and is passed only through child
process environments. For two-voter failover, set ${OPERATOR_KEY_ENV} to the
same >=32-character secret in this process and on each peer agent; it is never
printed or reported. A private HTTPS test remote can supply its Git access token
to the two-voter cluster through HINDSIGHT_ACCEPT_GIT_TOKEN; otherwise the host
Git credential helper or SSH key must allow the remote operations. Exit codes:
0 pass, 1 blocked/failed, 2 usage error.`

export interface CliOptions {
  readonly help: boolean
  readonly live: boolean
  readonly dshHome?: string
  readonly profile?: string
  readonly testRemote?: string
  readonly clusterPcsRaw?: string
  readonly report: string
  readonly branch: string
  readonly llmProvider: string
  readonly llmModel: string
}

type CheckStatus = 'passed' | 'failed' | 'blocked'

export interface CheckRecord {
  readonly id: string
  readonly area: string
  readonly required: boolean
  readonly status: CheckStatus
  readonly reason?: string
  readonly details?: Record<string, unknown>
}

export interface TimelineEntry {
  readonly at: string
  readonly phase: string
  readonly event: string
  readonly status: 'passed' | 'failed' | 'blocked' | 'info'
  readonly detail?: string
}

export interface GenerationSummary {
  readonly label: string
  readonly generationId: string
  readonly parentId: string | null
  readonly commit?: string
  readonly contentHash: string
  readonly logicalClock: number
  readonly writerNodeId: string
  readonly checksumCount: number
  readonly checksumsDigest: string
  readonly operationHistoryCount: number
  readonly operationHistoryChecksum: string
  readonly operationHistoryStatusCounts: Record<string, number>
  readonly banks: readonly {
    readonly bankId: string
    readonly counts: Record<string, unknown>
    readonly fileCount: number
    readonly webhookCount: number
  }[]
  readonly published: boolean
}

export interface RestoreSummary {
  readonly label: string
  readonly generationId?: string
  readonly source: 'remote' | 'local' | 'unknown'
  readonly status: 'ready' | 'blocked'
  readonly blockCode?: string
  readonly historyEntries: number
  readonly operationHistoryStatusCounts: Record<string, number>
  readonly webhookStatuses: readonly string[]
  readonly queueRows: Record<string, number>
  readonly countsVerified: boolean
  readonly embeddingsVerified: boolean
  readonly checksumsVerified: boolean
}

export interface AcceptanceReport {
  schemaVersion: 1
  kind: 'hindsight-windows-acceptance'
  startedAt: string
  finishedAt: string
  durationMs: number
  result: 'pass' | 'failed' | 'blocked'
  commit: { head: string | null; branch: string | null; dirty: boolean | null }
  os: { platform: string; type: string; release: string; arch: string }
  invocation: {
    live: boolean
    profile: string | null
    branch: string
    llmProvider: string
    llmModel: string
    testRemoteKind: string | null
    clusterPcCount: number
    report: string
    dshHome: 'fresh-temp' | 'unset' | 'unsafe'
  }
  llmKeySource?: string
  runtime?: Record<string, unknown>
  generations: GenerationSummary[]
  restores: RestoreSummary[]
  operationHistory: {
    statusCounts: Record<string, number>
    entries: number
    artifactChecksum?: string
  }
  merge?: Record<string, unknown>
  failover: {
    pcCount: number
    timeline: TimelineEntry[]
    status: CheckStatus | 'pending'
    reason?: string
  }
  timeline: TimelineEntry[]
  checks: CheckRecord[]
  summary: { passed: number; failed: number; blocked: number; total: number }
  limitations: string[]
}

class Redactor {
  private readonly values = new Set<string>()

  add(value: string | null | undefined): void {
    if (typeof value === 'string' && value.trim() !== '') this.values.add(value)
  }

  redact(text: string): string {
    let output = text
    for (const value of [...this.values].sort((left, right) => right.length - left.length)) {
      if (value === '') continue
      output = output.split(value).join('[REDACTED]')
    }
    return output
  }

  hasSecret(text: string): boolean {
    for (const value of this.values) if (value !== '' && text.includes(value)) return true
    return false
  }
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

function nowIso(): string {
  return new Date().toISOString()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sanitizeText(redactor: Redactor, text: string, maxLength = 400): string {
  let output = redactor.redact(text)
  output = output.replace(/[A-Za-z]:[\\/][^\s"'`,;)\]]*/gu, '<path>')
  output = output.replace(/\s+/gu, ' ').trim()
  return output.length > maxLength ? `${output.slice(0, maxLength - 3)}...` : output
}

function parseCli(argv: readonly string[]): CliOptions | { error: string } {
  const values = new Map<string, string>()
  let live = false
  let help = false
  const valueFlags = new Set([
    '--dsh-home',
    '--profile',
    '--test-remote',
    '--cluster-pcs',
    '--report',
    '--branch',
    '--llm-provider',
    '--llm-model',
  ])
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? ''
    if (raw === '--help' || raw === '-h') {
      help = true
      continue
    }
    if (raw === '--live') {
      if (live) return { error: '--live was provided more than once' }
      live = true
      continue
    }
    let flag = raw
    let inline: string | undefined
    const equals = raw.indexOf('=')
    if (raw.startsWith('--') && equals > 2) {
      flag = raw.slice(0, equals)
      inline = raw.slice(equals + 1)
    }
    if (!valueFlags.has(flag) && flag !== '--live') {
      return { error: 'unknown argument' }
    }
    if (flag === '--live') return { error: '--live does not take a value' }
    if (values.has(flag)) return { error: `${flag} was provided more than once` }
    const value = inline ?? argv[index + 1]
    if (inline === undefined) index += 1
    if (value === undefined || value === '' || (inline === undefined && value.startsWith('--'))) {
      return { error: `${flag} needs a value` }
    }
    values.set(flag, value)
  }
  if (help) {
    return {
      help: true,
      live,
      report: values.get('--report') ?? DEFAULT_REPORT,
      branch: values.get('--branch') ?? DEFAULT_BRANCH,
      llmProvider: values.get('--llm-provider') ?? DEFAULT_PROVIDER,
      llmModel: values.get('--llm-model') ?? DEFAULT_MODEL,
      ...(values.has('--dsh-home') ? { dshHome: values.get('--dsh-home') } : {}),
      ...(values.has('--profile') ? { profile: values.get('--profile') } : {}),
      ...(values.has('--test-remote') ? { testRemote: values.get('--test-remote') } : {}),
      ...(values.has('--cluster-pcs') ? { clusterPcsRaw: values.get('--cluster-pcs') } : {}),
    }
  }
  return {
    help: false,
    live,
    report: values.get('--report') ?? DEFAULT_REPORT,
    branch: values.get('--branch') ?? DEFAULT_BRANCH,
    llmProvider: values.get('--llm-provider') ?? DEFAULT_PROVIDER,
    llmModel: values.get('--llm-model') ?? DEFAULT_MODEL,
    ...(values.has('--dsh-home') ? { dshHome: values.get('--dsh-home') } : {}),
    ...(values.has('--profile') ? { profile: values.get('--profile') } : {}),
    ...(values.has('--test-remote') ? { testRemote: values.get('--test-remote') } : {}),
    ...(values.has('--cluster-pcs') ? { clusterPcsRaw: values.get('--cluster-pcs') } : {}),
  }
}

function canonicalPath(input: string): string {
  let current = resolve(input)
  const suffix: string[] = []
  for (;;) {
    if (existsSync(current)) break
    const parent = dirname(current)
    if (parent === current) break
    suffix.unshift(basename(current))
    current = parent
  }
  let base = current
  try {
    base = realpathSync.native(current)
  } catch {
    base = resolve(current)
  }
  return resolve(base, ...suffix)
}

function comparablePath(input: string): string {
  const normalized = canonicalPath(input).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isWithinPath(child: string, parent: string): boolean {
  const rel = relative(comparablePath(parent), comparablePath(child))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function samePath(left: string, right: string): boolean {
  return comparablePath(left) === comparablePath(right)
}

function pathInsideOrEqual(child: string, parent: string): boolean {
  return samePath(child, parent) || isWithinPath(child, parent)
}

function gitInfo(): AcceptanceReport['commit'] {
  const run = (args: string[]): string | null => {
    const result = spawnSync('git', args, { cwd: rootDir, encoding: 'utf8' })
    return result.status === 0 ? result.stdout.trim() : null
  }
  const head = run(['rev-parse', 'HEAD'])
  const branch = run(['branch', '--show-current'])
  // Untracked scratch dirs (.agents worktrees, .tmp outputs) are not part of the candidate tree.
  const status = run(['status', '--porcelain', '--untracked-files=no'])
  return {
    head,
    branch: branch === null || branch === '' ? null : branch,
    dirty: status === null ? null : status !== '',
  }
}

function tempFileLogPathSafe(candidate: string): boolean {
  const temp = canonicalPath(tmpdir())
  return isWithinPath(candidate, temp)
}

interface ResolvedPaths {
  readonly ownedRoot: string
  readonly childTmp: string
  readonly logs: string
  readonly restoreMatchHome: string
  readonly restoreMissingHome: string
  readonly restoreIdempotentHome: string
}

interface PreflightResult {
  readonly options: CliOptions
  readonly reportPath: string
  readonly reportDisplay: string
  readonly redactor: Redactor
  readonly checks: Map<string, CheckRecord>
  readonly timeline: TimelineEntry[]
  readonly home?: { readonly path: string; readonly existed: boolean }
  readonly llmKey?: string
  readonly llmKeySource?: string
  readonly remote?: string
  readonly remoteKind?: string
  readonly clusterPcs: readonly string[]
  readonly profile?: string
  readonly enginesDsh: string
  readonly cli?: ReturnType<typeof resolveDshCli>
}

function recordCheck(
  checks: Map<string, CheckRecord>,
  timer: Map<string, number>,
  id: string,
  area: string,
  status: CheckStatus,
  reason?: string,
  details?: Record<string, unknown>,
): void {
  const started = timer.get(id)
  const record: CheckRecord = {
    id,
    area,
    required: true,
    status,
    ...(reason === undefined ? {} : { reason }),
    ...(details === undefined ? {} : { details }),
  }
  checks.set(id, record)
  void started
}

function addTimeline(
  timeline: TimelineEntry[],
  redactor: Redactor,
  phase: string,
  event: string,
  status: TimelineEntry['status'],
  detail?: string,
): void {
  timeline.push({
    at: nowIso(),
    phase,
    event,
    status,
    ...(detail === undefined ? {} : { detail: sanitizeText(redactor, detail, 240) }),
  })
}

class BlockedError extends Error {
  readonly blocked = true
}

class LiveAbort extends Error {
  readonly checkId: string
  readonly status: CheckStatus
  constructor(checkId: string, status: CheckStatus, reason: string) {
    super(reason)
    this.name = 'LiveAbort'
    this.checkId = checkId
    this.status = status
  }
}

function reasonFromError(redactor: Redactor, error: unknown): string {
  return sanitizeText(redactor, errorMessage(error), 500)
}

function profileProblem(profile: string | undefined): string | undefined {
  if (profile === undefined || profile.trim() === '') return '--profile is required'
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(profile)) {
    return 'profile must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}'
  }
  const reserved = new Set([
    'desktop',
    'web',
    'headless',
    'tui',
    'acp',
    'sdk',
    'sdk-preset',
    'sdk-minimal',
    'cua-mcp',
  ])
  if (reserved.has(profile.toLowerCase())) {
    return `profile "${profile}" is a shipped/reserved profile; use a throwaway custom profile`
  }
  return undefined
}

function validateDshHome(
  raw: string | undefined,
  env: NodeJS.ProcessEnv,
): { ok: true; path: string; existed: boolean } | { ok: false; reason: string } {
  if (raw === undefined || raw.trim() === '') return { ok: false, reason: '--dsh-home is required' }
  const target = canonicalPath(raw)
  const tempReal = canonicalPath(tmpdir())
  const home = canonicalPath(homedir())
  const protectedPaths = [
    join(home, '.dsh'),
    join(home, '.hindsight'),
    join(home, '.pg0'),
    ...(env.DSH_HOME !== undefined && env.DSH_HOME.trim() !== '' ? [env.DSH_HOME] : []),
    ...(env.HINDSIGHT_HOME !== undefined && env.HINDSIGHT_HOME.trim() !== ''
      ? [env.HINDSIGHT_HOME]
      : []),
  ]
  if (!isWithinPath(target, tempReal)) {
    return { ok: false, reason: 'dsh-home must resolve strictly inside the OS temp directory' }
  }
  for (const protectedPath of protectedPaths) {
    const protectedCanonical = canonicalPath(protectedPath)
    if (pathInsideOrEqual(target, protectedCanonical) || isWithinPath(protectedCanonical, target)) {
      return { ok: false, reason: 'dsh-home overlaps a real Harness/Hindsight/PG home path' }
    }
  }
  if (existsSync(target)) {
    let stats: ReturnType<typeof statSync>
    try {
      stats = statSync(target)
    } catch {
      return { ok: false, reason: 'dsh-home could not be inspected' }
    }
    if (!stats.isDirectory()) return { ok: false, reason: 'dsh-home exists and is not a directory' }
    let entries: string[]
    try {
      entries = readdirSync(target)
    } catch {
      return { ok: false, reason: 'dsh-home could not be read' }
    }
    if (entries.length > 0) return { ok: false, reason: 'dsh-home must be fresh/empty' }
    return { ok: true, path: target, existed: true }
  }
  const nearestParent = canonicalPath(dirname(target))
  if (!isWithinPath(nearestParent, tempReal) && !samePath(nearestParent, tempReal)) {
    return { ok: false, reason: 'dsh-home parent must be inside the OS temp directory' }
  }
  return { ok: true, path: target, existed: false }
}

function discoverLlmKey(
  env: NodeJS.ProcessEnv,
  dshHome: string | undefined,
): { key?: string; source?: string; reason?: string } {
  const names = ['HINDSIGHT_API_LLM_API_KEY', 'DEEPSEEK_API_KEY', 'HINDSIGHT_LLM_API_KEY']
  for (const name of names) {
    const value = env[name]
    if (typeof value === 'string' && value.trim() !== '') {
      if (/[\r\n\0]/u.test(value)) return { reason: `${name} contains invalid control characters` }
      return { key: value.trim(), source: `env:${name}` }
    }
  }
  if (dshHome !== undefined) {
    const file = join(dshHome, '.credentials.yaml')
    if (existsSync(file)) {
      try {
        const document = parseYaml(readFileSync(file, 'utf8')) as unknown
        if (typeof document === 'object' && document !== null && !Array.isArray(document)) {
          const refs = (document as { refs?: unknown }).refs
          if (typeof refs === 'object' && refs !== null && !Array.isArray(refs)) {
            const refRecord = refs as Record<string, unknown>
            for (const name of ['HINDSIGHT_API_LLM_API_KEY', 'DEEPSEEK_API_KEY']) {
              const value = refRecord[name]
              if (typeof value === 'string' && value.trim() !== '') {
                if (/[\r\n\0]/u.test(value)) {
                  return { reason: `credential store reference ${name} is invalid` }
                }
                return {
                  key: value.trim(),
                  source: `fresh-dsh-credential-store:${name}`,
                }
              }
            }
          }
        }
      } catch {
        return { reason: 'fresh DSH credential store could not be parsed' }
      }
    }
  }
  return {
    reason:
      'no real LLM key found in HINDSIGHT_API_LLM_API_KEY, DEEPSEEK_API_KEY, HINDSIGHT_LLM_API_KEY, or the fresh DSH credential store',
  }
}

function parseClusterPcs(raw: string | undefined): { pcs?: string[]; reason?: string } {
  if (raw === undefined || raw.trim() === '') return { reason: '--cluster-pcs is required' }
  const parts = raw
    .split(/[\s,]+/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  const unique: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    if (part.length > 255 || parseAcceptancePeerSpec(part) === undefined) {
      return { reason: 'cluster-pcs contains an invalid PC identifier or operator endpoint' }
    }
    const key = part.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(part)
  }
  if (unique.length < 2) return { reason: 'at least two distinct owner test PCs are required' }
  const specs = unique.map((entry) => parseAcceptancePeerSpec(entry))
  if (specs[0]?.host !== undefined || specs[0]?.port !== undefined) {
    return { reason: 'the first --cluster-pcs entry must be this PC node id without an endpoint' }
  }
  if (specs.slice(1).some((spec) => spec?.host === undefined || spec.port === undefined)) {
    return {
      reason:
        'each additional --cluster-pcs entry must be <node-id>=<host>:<port> for the peer operator agent',
    }
  }
  return { pcs: unique }
}

function commandAvailable(command: string): boolean {
  if (command === '') return false
  if (existsSync(command)) return true
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return probe.status === 0
}

function runPreflight(options: CliOptions, redactor: Redactor): PreflightResult {
  const checks = new Map<string, CheckRecord>()
  const timeline: TimelineEntry[] = []
  const timer = new Map<string, number>()
  const set = (
    id: string,
    area: string,
    status: CheckStatus,
    reason?: string,
    details?: Record<string, unknown>,
  ): void => recordCheck(checks, timer, id, area, status, reason, details)

  set(
    'platform-win32',
    'preflight',
    process.platform === 'win32' ? 'passed' : 'blocked',
    process.platform === 'win32'
      ? undefined
      : `real Windows acceptance requires win32, got ${process.platform}`,
  )
  set(
    'live-mode',
    'preflight',
    options.live ? 'passed' : 'blocked',
    options.live
      ? undefined
      : '--live is required; acceptance never claims pass without a live run',
  )

  const profileError = profileProblem(options.profile)
  set('profile-valid', 'preflight', profileError === undefined ? 'passed' : 'blocked', profileError)
  set(
    'branch-valid',
    'preflight',
    isValidHindsightBranch(options.branch) ? 'passed' : 'blocked',
    isValidHindsightBranch(options.branch) ? undefined : '--branch is not a valid Git branch name',
  )

  const homeResult = validateDshHome(options.dshHome, process.env)
  if (homeResult.ok) {
    redactor.add(homeResult.path)
    process.stdout.write('accept-hindsight: dsh-home (fresh temp home) validated\n')
    set('dsh-home-safety', 'preflight', 'passed', undefined, {
      location: 'os-temp',
      existed: homeResult.existed,
      fresh: true,
    })
  } else {
    set('dsh-home-safety', 'preflight', 'blocked', homeResult.reason)
  }

  const llm = discoverLlmKey(process.env, homeResult.ok ? homeResult.path : undefined)
  if (llm.key !== undefined) {
    redactor.add(llm.key)
    set('llm-key', 'preflight', 'passed', undefined, { source: llm.source })
  } else {
    set('llm-key', 'preflight', 'blocked', llm.reason ?? 'real LLM key is missing')
  }

  let remote: string | undefined
  let remoteKind: string | undefined
  if (options.testRemote === undefined || options.testRemote === '') {
    set('test-remote-format', 'preflight', 'blocked', '--test-remote is required')
  } else {
    const parsed = parseHindsightRemoteUrl(options.testRemote)
    if (!parsed.ok) {
      set('test-remote-format', 'preflight', 'blocked', `test remote rejected: ${parsed.reason}`)
    } else {
      remote = parsed.value
      remoteKind = remote.startsWith('https://')
        ? 'https'
        : remote.startsWith('ssh://')
          ? 'ssh'
          : 'scp'
      redactor.add(remote)
      set('test-remote-format', 'preflight', 'passed', undefined, { kind: remoteKind })
    }
  }

  const pcs = parseClusterPcs(options.clusterPcsRaw)
  if (pcs.pcs === undefined) {
    set('cluster-pcs', 'preflight', 'blocked', pcs.reason)
  } else {
    for (const pc of pcs.pcs) redactor.add(pc)
    set('cluster-pcs', 'preflight', 'passed', undefined, { count: pcs.pcs.length })
  }

  let cli: ReturnType<typeof resolveDshCli> | undefined
  const cliProblem = (() => {
    const override = process.env.DSH_CLI?.trim()
    if (override !== undefined && override !== '') {
      const first = override.split(/\s+/u)[0]?.replace(/^"|"$/gu, '') ?? ''
      return commandAvailable(first)
        ? undefined
        : 'DSH_CLI does not resolve to an available Harness CLI command'
    }
    const localAppData = process.env.LOCALAPPDATA
    const installed =
      localAppData === undefined || localAppData === '' ? undefined : installedCliPath(localAppData)
    return installed !== undefined && existsSync(installed)
      ? undefined
      : 'DeepSeek Harness CLI was not found; install Desktop Harness or set DSH_CLI'
  })()
  let enginesDsh = '>=0.4.0-rc.1'
  try {
    enginesDsh = readDshVersions().enginesDsh
  } catch {
    // Keep the documented floor when dsh.json cannot be read; the installer validates it later.
  }
  if (cliProblem === undefined) {
    try {
      // Resolution without side effects: prefer env override or installed CLI; dlx is deferred to live.
      const override = process.env.DSH_CLI?.trim()
      const localAppData = process.env.LOCALAPPDATA
      const installed =
        localAppData === undefined || localAppData === ''
          ? undefined
          : installedCliPath(localAppData)
      if (override !== undefined && override !== '') {
        cli = {
          commandLine: override,
          executable: override,
          source: 'override',
        }
      } else if (installed !== undefined) {
        cli = { commandLine: installed, executable: installed, source: 'installed' }
      }
    } catch {
      cli = undefined
    }
    set('dsh-cli', 'preflight', 'passed', undefined, { source: cli?.source ?? 'deferred' })
  } else {
    set('dsh-cli', 'preflight', 'blocked', cliProblem)
  }

  const gitProbe = spawnSync('git', ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  set(
    'git-available',
    'preflight',
    gitProbe.status === 0 ? 'passed' : 'blocked',
    gitProbe.status === 0 ? undefined : 'git executable is not available on PATH',
  )

  const reportAbs = canonicalPath(resolve(process.cwd(), options.report))
  const reportDisplay = isWithinPath(reportAbs, rootDir)
    ? relative(rootDir, reportAbs).replaceAll('\\', '/')
    : '<os-temp-or-external>'

  return {
    options,
    reportPath: reportAbs,
    reportDisplay,
    redactor,
    checks,
    timeline,
    ...(homeResult.ok ? { home: { path: homeResult.path, existed: homeResult.existed } } : {}),
    ...(llm.key === undefined ? {} : { llmKey: llm.key }),
    ...(llm.source === undefined ? {} : { llmKeySource: llm.source }),
    ...(remote === undefined ? {} : { remote }),
    ...(remoteKind === undefined ? {} : { remoteKind }),
    clusterPcs: pcs.pcs ?? [],
    ...(options.profile === undefined ? {} : { profile: options.profile }),
    enginesDsh,
    ...(cli === undefined ? {} : { cli }),
  }
}

function writeReport(report: AcceptanceReport, path: string, redactor: Redactor): void {
  // Belt-and-braces: no registered credential/sentinel may survive in the report.
  const serialized = redactor.redact(JSON.stringify(report, null, 2))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${serialized}\n`, 'utf8')
}

function summarize(checks: readonly CheckRecord[]): AcceptanceReport['summary'] {
  let passed = 0
  let failed = 0
  let blocked = 0
  for (const check of checks) {
    if (check.status === 'passed') passed += 1
    else if (check.status === 'failed') failed += 1
    else blocked += 1
  }
  return { passed, failed, blocked, total: checks.length }
}

function buildReport(
  startedAt: string,
  pre: PreflightResult,
  live: Partial<AcceptanceReport>,
  finalizeMissingReason?: string,
): AcceptanceReport {
  const checks = new Map(pre.checks)
  if (live.checks !== undefined) {
    for (const check of live.checks) checks.set(check.id, check)
  }
  if (finalizeMissingReason !== undefined) {
    for (const [id, area] of REQUIRED_LIVE_CHECKS) {
      if (checks.has(id)) continue
      checks.set(id, {
        id,
        area,
        required: true,
        status: 'blocked',
        reason: finalizeMissingReason,
      })
    }
  }
  const checkList = [...checks.values()]
  const failed = checkList.some((check) => check.status === 'failed')
  const blocked = checkList.some((check) => check.status === 'blocked')
  const result: AcceptanceReport['result'] = failed ? 'failed' : blocked ? 'blocked' : 'pass'
  const base = live.operationHistory ?? {
    statusCounts: {},
    entries: 0,
  }
  const report: AcceptanceReport = {
    schemaVersion: 1,
    kind: 'hindsight-windows-acceptance',
    startedAt,
    finishedAt: nowIso(),
    durationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
    result,
    commit: gitInfo(),
    os: {
      platform: process.platform,
      type: type(),
      release: release(),
      arch: process.arch,
    },
    invocation: {
      live: pre.options.live,
      profile: pre.options.profile ?? null,
      branch: pre.options.branch,
      llmProvider: pre.options.llmProvider,
      llmModel: pre.options.llmModel,
      testRemoteKind: pre.remoteKind ?? null,
      clusterPcCount: pre.clusterPcs.length,
      report: pre.reportDisplay,
      dshHome:
        pre.home === undefined
          ? pre.options.dshHome === undefined
            ? 'unset'
            : 'unsafe'
          : 'fresh-temp',
    },
    ...(pre.llmKeySource === undefined ? {} : { llmKeySource: pre.llmKeySource }),
    ...(live.runtime === undefined ? {} : { runtime: live.runtime }),
    generations: live.generations ?? [],
    restores: live.restores ?? [],
    operationHistory: base,
    ...(live.merge === undefined ? {} : { merge: live.merge }),
    failover: live.failover ?? {
      pcCount: pre.clusterPcs.length,
      timeline: [],
      status: 'pending' as const,
    },
    timeline: [...pre.timeline, ...(live.timeline ?? [])],
    checks: checkList,
    summary: summarize(checkList),
    limitations: [
      'settings-owner-flow requires an interactive owner WebAuthn registration and approval ceremony in Microsoft Edge; an automated run without the owner completing it stays blocked. It drives the production Settings routes/workflow and OwnerApprovalBroker against an isolated temporary cluster settings port; replicated Raft settings and secret delivery are exercised by two-voter-failover-return.',
      'two-voter-failover-return requires exactly two --cluster-pcs entries with a peer operator endpoint (<local-id>,<peer-id>=<host>:<port>), a clean candidate checkout at the same commit on the peer PC, owner-started scripts/accept-hindsight-peer.ts, and an interactive owner WebAuthn ceremony. In-process capability controllers are never acceptance evidence.',
      ...(live.limitations ?? []),
    ],
  }
  return report
}

function printSummary(report: AcceptanceReport, reportPath: string): void {
  process.stdout.write(
    `accept-hindsight: result=${report.result} checks=${String(report.summary.passed)} passed, ${String(report.summary.failed)} failed, ${String(report.summary.blocked)} blocked\n`,
  )
  for (const check of report.checks) {
    if (check.status === 'passed') continue
    process.stdout.write(
      `accept-hindsight: ${check.status.toUpperCase()} ${check.id}${check.reason === undefined ? '' : `: ${check.reason}`}\n`,
    )
  }
  process.stdout.write(`accept-hindsight: report written: ${reportPath}\n`)
}

interface ProcResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

function runCommandLine(
  line: string,
  options: {
    readonly cwd?: string
    readonly env?: NodeJS.ProcessEnv
    readonly timeoutMs?: number
    readonly input?: string
  } = {},
): ProcResult {
  const result = spawnSync(line, {
    shell: true,
    cwd: options.cwd ?? rootDir,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
    ...(options.input === undefined ? {} : { input: options.input }),
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    timedOut:
      result.error !== undefined && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT',
  }
}

function runExecutable(
  executable: string,
  args: readonly string[],
  options: {
    readonly cwd?: string
    readonly env?: NodeJS.ProcessEnv
    readonly timeoutMs?: number
    readonly input?: string
  } = {},
): ProcResult {
  const result = spawnSync(executable, [...args], {
    cwd: options.cwd ?? rootDir,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
    ...(options.input === undefined ? {} : { input: options.input }),
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    timedOut:
      result.error !== undefined && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT',
  }
}

function commandFailure(redactor: Redactor, label: string, result: ProcResult, max = 300): string {
  const detail = sanitizeText(
    redactor,
    `${result.stderr}\n${result.stdout}`.trim().split(/\r?\n/u).slice(-4).join(' | '),
    max,
  )
  return `${label} exited ${String(result.status)}${result.timedOut ? ' (timed out)' : ''}${detail === '' ? '' : `: ${detail}`}`
}

function requireZero(redactor: Redactor, label: string, result: ProcResult): ProcResult {
  if (result.status === 0) return result
  throw new Error(commandFailure(redactor, label, result))
}

function buildFilteredEnv(
  pre: PreflightResult,
  paths: ResolvedPaths,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/^HINDSIGHT_/iu.test(key)) continue
    const upper = key.toUpperCase()
    if (upper === 'DSH_HOME' || upper === 'DSH_PROFILE') continue
    env[key] = value
  }
  const provider = pre.options.llmProvider
  const base: NodeJS.ProcessEnv = {
    DSH_HOME: pre.home?.path ?? '',
    HINDSIGHT_API_LLM_API_KEY: pre.llmKey ?? '',
    HINDSIGHT_API_LLM_PROVIDER: provider,
    HINDSIGHT_API_LLM_MODEL: pre.options.llmModel,
    HINDSIGHT_CONFIG: join(paths.childTmp, 'legacy-hindsight-config.json'),
    HINDSIGHT_LOG_FILE: join(paths.logs, 'hindsight-plugin.log'),
    HINDSIGHT_DIAG_FILE: join(paths.logs, 'hindsight-diag.jsonl'),
    HINDSIGHT_LOG_LEVEL: 'error',
    HINDSIGHT_DISABLE_UPDATE_CHECK: '1',
    HINDSIGHT_AUTO_UPDATE: '0',
    HINDSIGHT_EMBED_AUTO_UPDATE: '0',
    HINDSIGHT_API_WEBHOOK_ALLOWED_HOSTS: '127.0.0.1',
    HINDSIGHT_API_ENABLE_FILE_UPLOAD_API: 'true',
    HINDSIGHT_BANK_ID: 'acceptance-memory',
    HINDSIGHT_DYNAMIC_BANK_ID: '0',
    TEMP: paths.childTmp,
    TMP: paths.childTmp,
  }
  Object.assign(env, base, overrides)
  if (provider.toLowerCase() === 'deepseek' && (env.DEEPSEEK_API_KEY ?? '') === '') {
    env.DEEPSEEK_API_KEY = pre.llmKey
  }
  return env
}

function buildServerEnv(pre: PreflightResult, paths: ResolvedPaths): NodeJS.ProcessEnv {
  return buildFilteredEnv(pre, paths, {
    HINDSIGHT_API_LLM_PROVIDER: pre.options.llmProvider,
    HINDSIGHT_API_LLM_MODEL: pre.options.llmModel,
  })
}

interface RuntimeManifestLike {
  readonly schemaVersion: 1
  readonly generation: string
  readonly embed: string
  readonly api: string
  readonly python: string
  readonly uv: string
  readonly createdAt: string
  readonly checksums: Record<string, string>
}

interface StagedRuntimeInfo {
  readonly directory: string
  readonly manifest: RuntimeManifestLike
  readonly manifestSha256: string
}

function readStagedRuntime(runtimeRoot: string): StagedRuntimeInfo | undefined {
  const runtimesDir = join(runtimeRoot, 'runtimes')
  if (!existsSync(runtimesDir)) return undefined
  let generation: string | undefined
  const pointer = join(runtimeRoot, 'runtime-current.json')
  if (existsSync(pointer)) {
    try {
      const parsed = JSON.parse(readFileSync(pointer, 'utf8')) as { generation?: unknown }
      if (typeof parsed.generation === 'string' && parsed.generation !== '') {
        generation = parsed.generation
      }
    } catch {
      generation = undefined
    }
  }
  const candidates =
    generation === undefined ? readdirSync(runtimesDir).sort().reverse() : [generation]
  for (const candidate of candidates) {
    const directory = join(runtimesDir, candidate)
    const manifestPath = join(directory, 'manifest.json')
    if (!existsSync(manifestPath)) continue
    try {
      const bytes = readFileSync(manifestPath)
      const manifest = JSON.parse(bytes.toString('utf8')) as RuntimeManifestLike
      if (
        manifest.schemaVersion === 1 &&
        typeof manifest.generation === 'string' &&
        typeof manifest.embed === 'string' &&
        typeof manifest.api === 'string' &&
        typeof manifest.python === 'string' &&
        typeof manifest.uv === 'string' &&
        typeof manifest.checksums === 'object' &&
        manifest.checksums !== null
      ) {
        return { directory, manifest, manifestSha256: sha256(bytes) }
      }
    } catch {
      // Try the next candidate generation.
    }
  }
  return undefined
}

function runtimeSummary(info: StagedRuntimeInfo): Record<string, unknown> {
  return {
    generation: info.manifest.generation,
    embed: info.manifest.embed,
    api: info.manifest.api,
    python: info.manifest.python,
    uv: info.manifest.uv,
    createdAt: info.manifest.createdAt,
    manifestSha256: info.manifestSha256,
    checksumEntries: Object.keys(info.manifest.checksums).length,
  }
}

interface HttpResult {
  readonly ok: boolean
  readonly status: number
  readonly json: unknown
  readonly text: string
}

async function httpRequest(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<HttpResult> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let json: unknown
  try {
    json = text.trim() === '' ? undefined : (JSON.parse(text) as unknown)
  } catch {
    json = undefined
  }
  return { ok: response.ok, status: response.status, json, text }
}

function recordValue(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return (value as Record<string, unknown>)[key]
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function healthyHindsightHealth(value: unknown): boolean {
  const health = record(value)
  const status = typeof health.status === 'string' ? health.status.toLowerCase() : undefined
  const healthFlag =
    health.healthy === true || status === 'healthy' || status === 'ok' || status === 'ready'
  const database = health.database
  const connected =
    database === 'connected' ||
    health.database_connected === true ||
    (typeof database === 'object' &&
      database !== null &&
      (database as { connected?: unknown }).connected === true)
  return healthFlag && connected
}

function parseVersionText(result: HttpResult): string | undefined {
  if (!result.ok) return undefined
  const json = record(result.json)
  for (const key of ['version', 'api_version', 'apiVersion']) {
    if (typeof json[key] === 'string' && json[key] !== '') return json[key] as string
  }
  const trimmed = result.text.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, 120)
}

async function probeHindsight(baseUrl: string): Promise<{
  healthy: boolean
  version?: string
  healthStatus?: string
}> {
  try {
    const version = await httpRequest(`${baseUrl}/version`, {}, 2_000)
    const parsedVersion = parseVersionText(version)
    const health = await httpRequest(`${baseUrl}/health`, {}, 2_000)
    if (parsedVersion === undefined || !healthyHindsightHealth(health.json)) {
      return { healthy: false }
    }
    return { healthy: true, version: parsedVersion, healthStatus: 'healthy' }
  } catch {
    return { healthy: false }
  }
}

async function waitForAsync(
  condition: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 500,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      if (await condition()) return true
    } catch {
      // Retry until the deadline.
    }
    if (Date.now() >= deadline) return false
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, intervalMs))
  }
}

function freePort(): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer()
    server.once('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close((error) => {
        if (error !== undefined) rejectPromise(error)
        else resolvePromise(port)
      })
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function edgeExecutable(): string | undefined {
  const candidates = [
    process.env['ProgramFiles(x86)'] === undefined
      ? undefined
      : join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles === undefined
      ? undefined
      : join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA === undefined
      ? undefined
      : join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]
  return candidates.find(
    (candidate): candidate is string => candidate !== undefined && existsSync(candidate),
  )
}

let ownerBrowserProfile: string | undefined
let ownerBrowserStarted = false

async function navigateOwnerBrowser(url: string): Promise<void> {
  const profile = ownerBrowserProfile
  if (profile === undefined) throw new Error('owner browser was not started')
  const portFile = join(profile, 'DevToolsActivePort')
  let page: { readonly webSocketDebuggerUrl?: string } | undefined
  let port = 0
  for (let attempt = 0; attempt < 60 && page === undefined; attempt += 1) {
    if (port === 0 && existsSync(portFile)) {
      const first = readFileSync(portFile, 'utf8').split(/\r?\n/u)[0] ?? ''
      const parsed = Number(first)
      if (Number.isInteger(parsed) && parsed > 0) port = parsed
    }
    if (port > 0) {
      try {
        const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`)
        const targets = (await response.json()) as Array<{
          type?: string
          webSocketDebuggerUrl?: string
        }>
        page = targets.find(
          (target) => target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string',
        )
      } catch {
        // The debugging endpoint may not be listening yet.
      }
    }
    if (page === undefined) await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
  }
  if (page?.webSocketDebuggerUrl === undefined) {
    throw new Error('owner browser page is unavailable')
  }
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const socket = new WebSocket(page.webSocketDebuggerUrl ?? '')
    let nextId = 0
    let done = false
    const pending = new Map<number, { resolve: () => void; reject: (error: Error) => void }>()
    const timer = setTimeout(() => {
      settle(new Error('owner browser navigation timed out'))
    }, 10_000)
    const settle = (error?: Error): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const waiter of pending.values()) {
        if (error === undefined) waiter.resolve()
        else waiter.reject(error)
      }
      pending.clear()
      try {
        socket.close()
      } catch {
        // The browser socket may already be closed.
      }
      if (error === undefined) resolvePromise()
      else rejectPromise(error)
    }
    const send = (method: string, params: Record<string, unknown> = {}): Promise<void> =>
      new Promise((resolve, reject) => {
        const id = ++nextId
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify({ id, method, params }))
      })
    socket.onopen = () => {
      void (async () => {
        try {
          await send('Page.bringToFront')
          await send('Page.navigate', { url })
          settle()
        } catch (error) {
          settle(error instanceof Error ? error : new Error(String(error)))
        }
      })()
    }
    socket.onerror = () => settle(new Error('owner browser connection failed'))
    socket.onclose = () => {
      if (pending.size > 0) settle(new Error('owner browser connection closed'))
    }
    socket.onmessage = (event: MessageEvent) => {
      try {
        const body = JSON.parse(String(event.data)) as {
          id?: number
          error?: { message?: string }
        }
        if (typeof body.id !== 'number') return
        const waiter = pending.get(body.id)
        if (waiter === undefined) return
        pending.delete(body.id)
        if (body.error !== undefined) waiter.reject(new Error(body.error.message ?? 'CDP error'))
        else waiter.resolve()
      } catch {
        // Ignore events that are not JSON-RPC responses.
      }
    }
  })
}

/**
 * Interactive owner ceremonies cannot be synthesized: print the one-time URL,
 * open Microsoft Edge once, and reuse its tab for every subsequent WebAuthn prompt.
 */
function openOwnerCeremonyPage(url: string, prompt: string): void {
  process.stdout.write(
    `accept-hindsight: OWNER ACTION REQUIRED - ${prompt}\naccept-hindsight: complete the WebAuthn prompt in Microsoft Edge at ${url}\n`,
  )
  const edge = edgeExecutable()
  if (edge === undefined) {
    process.stdout.write(
      'accept-hindsight: Microsoft Edge was not found; open the printed URL manually.\n',
    )
    return
  }
  try {
    if (!ownerBrowserStarted) {
      ownerBrowserStarted = true
      ownerBrowserProfile = mkdtempSync(join(tmpdir(), 'dsh-acceptance-owner-edge-'))
      const child = spawn(
        edge,
        [
          '--remote-debugging-port=0',
          `--user-data-dir=${ownerBrowserProfile}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-sync',
          '--disable-features=msImplicitSignin,msEdgeSignInEnforcement',
          '--new-window',
          url,
        ],
        { detached: true, stdio: 'ignore', windowsHide: false },
      )
      child.once('error', () => {
        process.stdout.write(
          'accept-hindsight: Microsoft Edge could not be launched; open the printed URL manually.\n',
        )
      })
      child.unref()
      return
    }
    void navigateOwnerBrowser(url).catch(() => {
      try {
        const child = spawn(edge, [url], { detached: true, stdio: 'ignore', windowsHide: false })
        child.once('error', () => undefined)
        child.unref()
      } catch {
        // The printed URL remains available for manual navigation.
      }
    })
  } catch {
    process.stdout.write(
      'accept-hindsight: Microsoft Edge could not be launched; open the printed URL manually.\n',
    )
  }
}

function localAddressToward(host: string): Promise<string> {
  if (host === '127.0.0.1' || host === 'localhost') return Promise.resolve('127.0.0.1')
  const normalized = host.replace(/^\[|\]$/gu, '')
  if (normalized === '::1') return Promise.resolve('::1')
  return new Promise((resolvePromise) => {
    const socket = createSocket(normalized.includes(':') ? 'udp6' : 'udp4')
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (value: string): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // The probe socket may already be closed.
      }
      resolvePromise(value)
    }
    timer = setTimeout(() => done('127.0.0.1'), 3000)
    timer.unref?.()
    socket.once('error', () => done('127.0.0.1'))
    try {
      socket.connect(9, normalized, () => {
        const address = socket.address()
        done(
          typeof address === 'object' && address !== null && typeof address.address === 'string'
            ? address.address
            : '127.0.0.1',
        )
      })
    } catch {
      done('127.0.0.1')
    }
  })
}

function failoverSnapshotFromStatus(status: AcceptanceNodeStatus): FailoverNodeSnapshot {
  return {
    nodeId: status.nodeId,
    running: true,
    cluster: {
      configured: status.cluster.configured,
      nodeId: status.cluster.nodeId,
      clusterId: status.cluster.clusterId,
      fingerprint: status.cluster.fingerprint,
      voters: [...status.cluster.voters],
      leaderId: status.cluster.leaderId,
      activeLeader: status.cluster.activeLeader,
      quorum: status.cluster.quorum,
      raftRole: status.cluster.raftRole,
      currentWriter: status.cluster.currentWriter,
      ownerConfigured: status.cluster.ownerConfigured,
      owners: status.cluster.owners,
    },
    hindsight: {
      state: status.hindsight.state,
      ready: status.hindsight.ready,
      health: status.hindsight.health,
      policy: status.hindsight.policy,
      ...(status.hindsight.writer === undefined ? {} : { writer: status.hindsight.writer }),
      settingsInitialized: status.hindsight.settingsInitialized,
      mirrorCommit: status.hindsight.mirrorCommit,
      mirrorInSync: status.hindsight.mirrorInSync,
      ...(status.hindsight.lastCompleteRemoteGeneration === undefined
        ? {}
        : {
            lastCompleteRemoteGeneration: status.hindsight.lastCompleteRemoteGeneration,
          }),
    },
    localServing: {
      healthy: status.probe.localHindsightHealthy && status.probe.gatewayHealthy,
      recallMatched: status.probe.localRecallMatched && status.probe.gatewayHealthy,
    },
  }
}

function stoppedFailoverSnapshot(nodeId: string): FailoverNodeSnapshot {
  return {
    nodeId,
    running: false,
    cluster: {
      configured: true,
      nodeId,
      clusterId: null,
      fingerprint: null,
      voters: [],
      leaderId: null,
      activeLeader: false,
      quorum: 0,
      raftRole: null,
      currentWriter: null,
      ownerConfigured: false,
      owners: {},
    },
    hindsight: {
      state: 'stopped',
      ready: false,
      health: 'stopped',
      policy: 'cluster',
      settingsInitialized: false,
      mirrorCommit: null,
      mirrorInSync: false,
    },
    localServing: {
      healthy: false,
      recallMatched: false,
    },
  }
}

function canConnect(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ host, port })
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      resolvePromise(value)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

function portListenerPid(port: number): number | undefined {
  const netstat = runExecutable('netstat', ['-ano', '-p', 'tcp'], { timeoutMs: 10_000 })
  if (netstat.status !== 0) return undefined
  for (const line of netstat.stdout.split(/\r?\n/u)) {
    const parts = line.trim().split(/\s+/u)
    if (parts.length < 5) continue
    if (parts[0]?.toUpperCase() !== 'TCP') continue
    if (!parts[1]?.endsWith(`:${String(port)}`)) continue
    if (parts[3]?.toUpperCase() !== 'LISTENING') continue
    const pid = Number(parts[4])
    if (Number.isInteger(pid) && pid > 0) return pid
  }
  return undefined
}

function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

interface HostProcess {
  readonly child: ChildProcess
  readonly pid: number | undefined
  readonly exited: Promise<number | null>
  readonly output: string[]
  readonly stdout: string[]
  readonly stderr: string[]
  exitCode(): number | null
  closeInput(): void
  stop(): Promise<void>
}

function spawnHostProcess(
  pre: PreflightResult,
  paths: ResolvedPaths,
  cli: ReturnType<typeof resolveDshCli>,
  args: readonly string[],
  options: { readonly keepStdinOpen: boolean; readonly env?: NodeJS.ProcessEnv },
): HostProcess {
  const env = options.env ?? buildFilteredEnv(pre, paths)
  const line = cliSpawnLine(cli, args)
  const child = spawn(line, {
    shell: true,
    cwd: rootDir,
    env,
    windowsHide: true,
    stdio: [options.keepStdinOpen ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  const output: string[] = []
  const stdout: string[] = []
  const stderr: string[] = []
  const capture = (target: string[], chunk: Buffer): void => {
    const text = chunk.toString('utf8')
    output.push(text)
    target.push(text)
    if (output.length > 200) output.splice(0, output.length - 200)
  }
  child.stdout?.on('data', (chunk: Buffer) => capture(stdout, chunk))
  child.stderr?.on('data', (chunk: Buffer) => capture(stderr, chunk))
  let exitCode: number | null | undefined
  const exited = new Promise<number | null>((resolvePromise) => {
    child.once('exit', (code) => {
      exitCode = code
      resolvePromise(code)
    })
    child.once('error', () => {
      exitCode = -1
      resolvePromise(-1)
    })
  })
  const proc: HostProcess = {
    child,
    pid: child.pid,
    exited,
    output,
    stdout,
    stderr,
    exitCode: () => (exitCode === undefined ? null : exitCode),
    closeInput: () => {
      try {
        child.stdin?.end()
      } catch {
        // Input already closed.
      }
    },
    stop: async () => {
      if (exitCode !== undefined) return
      try {
        child.stdin?.end()
      } catch {
        // Best effort graceful close.
      }
      const exitedGracefully = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolvePromise) => setTimeout(() => resolvePromise(false), 3_000)),
      ])
      if (exitedGracefully) return
      const pid = proc.pid ?? child.pid
      if (pid !== undefined) killTree(pid)
      await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolvePromise) => setTimeout(() => resolvePromise(false), 5_000)),
      ])
    },
  }
  return proc
}

function hostOutputTail(pre: PreflightResult, proc: HostProcess): string {
  const text = proc.output.join('').trim()
  if (text === '') return ''
  return sanitizeText(pre.redactor, text.split(/\r?\n/u).slice(-6).join(' | '), 500)
}

async function waitForStandaloneRuntime(
  pre: PreflightResult,
  proc: HostProcess,
  ports: AcceptancePorts,
  timeoutMs = RUNTIME_TIMEOUT_MS,
): Promise<{ staged: StagedRuntimeInfo; health: { version?: string; healthStatus?: string } }> {
  const runtimeRoot = join(pre.home?.path ?? '', 'hindsight', 'runtime')
  const deadline = Date.now() + timeoutMs
  let staged: StagedRuntimeInfo | undefined
  let lastProgress = Date.now()
  while (Date.now() < deadline) {
    if (proc.exitCode() !== null) {
      const tail = hostOutputTail(pre, proc)
      throw new Error(
        `Harness process exited before Hindsight became ready (${String(proc.exitCode())})${tail === '' ? '' : `: ${tail}`}`,
      )
    }
    if (staged === undefined) staged = readStagedRuntime(runtimeRoot)
    if (staged !== undefined) {
      const health = await probeHindsight(`http://127.0.0.1:${String(ports.hindsightPort)}`)
      if (health.healthy) {
        await waitForAsync(async () => canConnect('127.0.0.1', ports.gatewayPort), 10_000, 200)
        return {
          staged,
          health: { version: health.version, healthStatus: health.healthStatus },
        }
      }
    }
    if (Date.now() - lastProgress > 60_000) {
      process.stdout.write(
        'accept-hindsight: waiting for the managed Hindsight runtime to become ready\n',
      )
      lastProgress = Date.now()
    }
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 1_000))
  }
  const tail = hostOutputTail(pre, proc)
  throw new Error(
    `managed Hindsight runtime did not become ready within ${String(timeoutMs)} ms${tail === '' ? '' : `: ${tail}`}`,
  )
}

function hashDirectory(directory: string): string {
  const hash = createHash('sha256')
  const walk = (path: string, prefix: string): void => {
    if (!existsSync(path)) return
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const childPath = join(path, entry.name)
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        hash.update(`d:${rel}\0`)
        walk(childPath, rel)
      } else if (entry.isFile()) {
        hash.update(`f:${rel}\0`)
        hash.update(readFileSync(childPath))
        hash.update('\0')
      }
    }
  }
  walk(directory, '')
  return hash.digest('hex')
}

function listFilesRecursive(directory: string, prefix = ''): string[] {
  if (!existsSync(directory)) return []
  const result: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    const full = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...listFilesRecursive(full, rel))
    else if (entry.isFile()) result.push(rel)
  }
  return result.sort()
}

function findSentinelInDirectory(
  directory: string,
  sentinels: readonly string[],
  excludeFiles: ReadonlySet<string> = new Set(),
): string | undefined {
  if (!existsSync(directory)) return undefined
  for (const relativePath of listFilesRecursive(directory)) {
    if (excludeFiles.has(relativePath)) continue
    const bytes = readFileSync(join(directory, ...relativePath.split('/')))
    for (const sentinel of sentinels) {
      if (sentinel !== '' && bytes.includes(Buffer.from(sentinel, 'utf8'))) {
        return relativePath
      }
    }
  }
  return undefined
}

function findSentinelInGitObjects(repoDir: string, sentinels: readonly string[]): boolean {
  if (!existsSync(repoDir)) return false
  const result = spawnSync(
    'git',
    ['--git-dir', repoDir, 'cat-file', '--batch-all-objects', '--batch'],
    { encoding: null, maxBuffer: 256 * 1024 * 1024 },
  )
  if (result.status !== 0) {
    throw new Error('git object scan failed')
  }
  const bytes = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? [])
  for (const sentinel of sentinels) {
    if (sentinel !== '' && bytes.includes(Buffer.from(sentinel, 'utf8'))) return true
  }
  return false
}

class HindsightClient {
  readonly baseUrl: string

  constructor(port: number) {
    this.baseUrl = `http://127.0.0.1:${String(port)}`
  }

  private async request(
    method: string,
    path: string,
    options: {
      readonly json?: unknown
      readonly form?: FormData
      readonly timeoutMs?: number
    } = {},
  ): Promise<HttpResult> {
    const headers: Record<string, string> = { accept: 'application/json' }
    let body: BodyInit | undefined
    if (options.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(options.json)
    } else if (options.form !== undefined) {
      body = options.form
    }
    return await httpRequest(
      `${this.baseUrl}${path}`,
      { method, headers, ...(body === undefined ? {} : { body }) },
      options.timeoutMs ?? 60_000,
    )
  }

  private ensure(result: HttpResult, what: string): HttpResult {
    if (!result.ok) {
      const detail = sanitizeText(new Redactor(), String(recordValue(result.json, 'detail') ?? ''))
      throw new Error(
        `${what} answered HTTP ${String(result.status)}${detail === '' ? '' : `: ${detail}`}`,
      )
    }
    return result
  }

  async versionAndHealth(): Promise<{ version?: string; healthy: boolean }> {
    const probe = await probeHindsight(this.baseUrl)
    return { version: probe.version, healthy: probe.healthy }
  }

  async listBanks(): Promise<string[]> {
    const ids: string[] = []
    for (let offset = 0, pages = 0; pages < 100; pages += 1) {
      const result = this.ensure(
        await this.request('GET', `/v1/default/banks?limit=100&offset=${String(offset)}`),
        'bank list',
      )
      const banks = Array.isArray(recordValue(result.json, 'banks'))
        ? (recordValue(result.json, 'banks') as unknown[])
        : []
      const pageIds = banks
        .map((entry) => {
          const bankId = recordValue(entry, 'bank_id')
          return typeof bankId === 'string' ? bankId : undefined
        })
        .filter((id): id is string => id !== undefined)
      ids.push(...pageIds)
      const total = recordValue(result.json, 'total')
      if (pageIds.length === 0 || (typeof total === 'number' && ids.length >= total)) break
      offset += pageIds.length
    }
    return [...new Set(ids)]
  }

  async createBank(bankId: string, body: Record<string, unknown>): Promise<void> {
    const result = await this.request('PUT', `/v1/default/banks/${encodeURIComponent(bankId)}`, {
      json: body,
    })
    if (!result.ok && result.status !== 409) {
      this.ensure(result, `create bank ${bankId}`)
    }
  }

  async getBankConfig(bankId: string): Promise<Record<string, unknown>> {
    const result = await this.request(
      'GET',
      `/v1/default/banks/${encodeURIComponent(bankId)}/config`,
    )
    return this.ensure(result, `bank config ${bankId}`).json as Record<string, unknown>
  }

  async retain(
    bankId: string,
    items: readonly Record<string, unknown>[],
    asyncMode = false,
    timeoutMs = 180_000,
  ): Promise<Record<string, unknown>> {
    const result = await this.request(
      'POST',
      `/v1/default/banks/${encodeURIComponent(bankId)}/memories`,
      { json: { items, async: asyncMode }, timeoutMs },
    )
    return this.ensure(result, `retain in bank ${bankId}`).json as Record<string, unknown>
  }

  async recall(
    bankId: string,
    query: string,
    timeoutMs = 60_000,
  ): Promise<Record<string, unknown>[]> {
    const result = await this.request(
      'POST',
      `/v1/default/banks/${encodeURIComponent(bankId)}/memories/recall`,
      { json: { query }, timeoutMs },
    )
    const body = this.ensure(result, `recall in bank ${bankId}`).json
    const results = recordValue(body, 'results')
    return Array.isArray(results)
      ? results.filter(
          (entry): entry is Record<string, unknown> =>
            typeof entry === 'object' && entry !== null && !Array.isArray(entry),
        )
      : []
  }

  async recallText(bankId: string, query: string): Promise<string[]> {
    const results = await this.recall(bankId, query)
    return results
      .map((entry) => {
        const text = entry.text
        return typeof text === 'string' ? text : ''
      })
      .filter((text) => text !== '')
  }

  async listDocuments(bankId: string): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = []
    for (let offset = 0, pages = 0; pages < 100; pages += 1) {
      const result = await this.request(
        'GET',
        `/v1/default/banks/${encodeURIComponent(bankId)}/documents?limit=100&offset=${String(offset)}`,
      )
      if (!result.ok) break
      const page = recordValue(result.json, 'items')
      const list = Array.isArray(page) ? page : []
      for (const item of list) {
        if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
          items.push(item as Record<string, unknown>)
        }
      }
      const total = recordValue(result.json, 'total')
      if (list.length === 0 || (typeof total === 'number' && items.length >= total)) break
      offset += list.length
    }
    return items
  }

  async deleteDocument(bankId: string, documentId: string): Promise<void> {
    const result = await this.request(
      'DELETE',
      `/v1/default/banks/${encodeURIComponent(bankId)}/documents/${encodeURIComponent(documentId)}`,
    )
    if (!result.ok && result.status !== 404) this.ensure(result, `delete document ${documentId}`)
  }

  async createDirective(
    bankId: string,
    input: { readonly name: string; readonly content: string },
  ): Promise<void> {
    const result = await this.request(
      'POST',
      `/v1/default/banks/${encodeURIComponent(bankId)}/directives`,
      { json: { ...input, is_active: true, priority: 0 } },
    )
    this.ensure(result, `create directive in bank ${bankId}`)
  }

  async createPage(
    bankId: string,
    input: { readonly name: string; readonly sourceQuery: string },
  ): Promise<Record<string, unknown>> {
    const result = await this.request(
      'POST',
      `/v1/default/banks/${encodeURIComponent(bankId)}/pages`,
      { json: { name: input.name, source_query: input.sourceQuery }, timeoutMs: 120_000 },
    )
    return this.ensure(result, `create page in bank ${bankId}`).json as Record<string, unknown>
  }

  async listPageTree(bankId: string): Promise<unknown> {
    const result = await this.request(
      'GET',
      `/v1/default/banks/${encodeURIComponent(bankId)}/pages/tree`,
    )
    return this.ensure(result, `page tree in bank ${bankId}`).json
  }

  async uploadAttachment(
    bankId: string,
    fileName: string,
    bytes: Uint8Array,
    documentId: string,
  ): Promise<void> {
    const form = new FormData()
    form.append(
      'files',
      new Blob([bytes as unknown as BlobPart], { type: 'text/markdown' }),
      fileName,
    )
    form.append(
      'request',
      JSON.stringify({
        files_metadata: [{ document_id: documentId, context: 'acceptance attachment' }],
      }),
    )
    const result = await this.request(
      'POST',
      `/v1/default/banks/${encodeURIComponent(bankId)}/files/retain`,
      { form, timeoutMs: 120_000 },
    )
    const body = this.ensure(result, `attachment upload in bank ${bankId}`).json
    const operationIds = recordValue(body, 'operation_ids')
    if (Array.isArray(operationIds)) {
      for (const operationId of operationIds) {
        if (typeof operationId !== 'string') continue
        const completed = await waitForAsync(
          async () => {
            const status = await this.request(
              'GET',
              `/v1/default/banks/${encodeURIComponent(bankId)}/operations/${encodeURIComponent(operationId)}`,
            )
            if (!status.ok) return false
            const value = recordValue(status.json, 'status')
            if (value === 'failed' || value === 'cancelled') {
              throw new Error(`attachment operation was ${String(value)}`)
            }
            return value === 'completed'
          },
          120_000,
          500,
        )
        if (!completed) throw new Error('attachment retain operation timed out')
      }
    }
  }

  async listWebhooks(bankId: string): Promise<Record<string, unknown>[]> {
    const result = await this.request(
      'GET',
      `/v1/default/banks/${encodeURIComponent(bankId)}/webhooks`,
    )
    const body = this.ensure(result, `webhook list in bank ${bankId}`).json
    const items = recordValue(body, 'items')
    const legacy = recordValue(body, 'webhooks')
    const list = Array.isArray(items)
      ? items
      : Array.isArray(legacy)
        ? legacy
        : Array.isArray(body)
          ? body
          : []
    return list.filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry),
    )
  }

  async createWebhook(
    bankId: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = await this.request(
      'POST',
      `/v1/default/banks/${encodeURIComponent(bankId)}/webhooks`,
      { json: input },
    )
    return this.ensure(result, `create webhook in bank ${bankId}`).json as Record<string, unknown>
  }

  async updateWebhook(
    bankId: string,
    webhookId: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = await this.request(
      'PATCH',
      `/v1/default/banks/${encodeURIComponent(bankId)}/webhooks/${encodeURIComponent(webhookId)}`,
      { json: input },
    )
    return this.ensure(result, `update webhook ${webhookId}`).json as Record<string, unknown>
  }

  async deleteWebhook(bankId: string, webhookId: string): Promise<void> {
    const result = await this.request(
      'DELETE',
      `/v1/default/banks/${encodeURIComponent(bankId)}/webhooks/${encodeURIComponent(webhookId)}`,
    )
    this.ensure(result, `delete webhook ${webhookId}`)
  }

  async listOperations(
    bankId: string,
    query: Record<string, string>,
  ): Promise<Record<string, unknown>[]> {
    const params = new URLSearchParams(query)
    const result = await this.request(
      'GET',
      `/v1/default/banks/${encodeURIComponent(bankId)}/operations?${params.toString()}`,
    )
    if (!result.ok) return []
    const items = recordValue(result.json, 'operations')
    return Array.isArray(items)
      ? items.filter(
          (entry): entry is Record<string, unknown> =>
            typeof entry === 'object' && entry !== null && !Array.isArray(entry),
        )
      : []
  }
}

interface SinkRequest {
  readonly method: string
  readonly path: string
  readonly headers: Record<string, string>
  readonly body: Buffer
}

class WebhookSink {
  private server: Server | undefined
  private readonly pendingResponses: ServerResponse[] = []
  readonly requests: SinkRequest[] = []
  mode: 'ok' | 'hang' | 'fail' = 'ok'
  port = 0

  async start(): Promise<number> {
    this.server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const body = Buffer.concat(chunks)
        const headers: Record<string, string> = {}
        for (const [key, value] of Object.entries(request.headers)) {
          if (typeof value === 'string') headers[key.toLowerCase()] = value
          else if (Array.isArray(value)) headers[key.toLowerCase()] = value.join(',')
        }
        this.requests.push({
          method: request.method ?? '',
          path: request.url ?? '',
          headers,
          body,
        })
        if (this.mode === 'hang') {
          this.pendingResponses.push(response)
          return
        }
        if (this.mode === 'fail') {
          response.writeHead(500, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ ok: false }))
          return
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.server?.once('error', rejectPromise)
      this.server?.listen(0, '127.0.0.1', () => resolvePromise())
    })
    const address = this.server.address()
    this.port = typeof address === 'object' && address !== null ? address.port : 0
    return this.port
  }

  releaseHanging(): void {
    for (const response of this.pendingResponses.splice(0)) {
      try {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ ok: true }))
      } catch {
        // The client may already have disconnected.
      }
    }
  }

  async close(): Promise<void> {
    for (const response of this.pendingResponses.splice(0)) {
      try {
        response.destroy()
      } catch {
        // Already closed.
      }
    }
    if (this.server === undefined) return
    await new Promise<void>((resolvePromise) => {
      this.server?.close(() => resolvePromise())
    })
    this.server = undefined
  }
}

interface LiveState {
  runtime?: Record<string, unknown>
  readonly generations: GenerationSummary[]
  readonly restores: RestoreSummary[]
  operationHistory: AcceptanceReport['operationHistory']
  merge?: Record<string, unknown>
  readonly failover: AcceptanceReport['failover']
  readonly limitations: string[]
}

interface LiveHarness {
  readonly pre: PreflightResult
  readonly paths: ResolvedPaths
  cli: ReturnType<typeof resolveDshCli>
  plugin: PluginLib
  readonly redactor: Redactor
  readonly state: LiveState
  readonly liveChecks: Map<string, CheckRecord>
  readonly timeline: TimelineEntry[]
  readonly detailsById: Map<string, Record<string, unknown>>
  readonly cleanups: Array<() => Promise<void> | void>
  step<T>(id: string, area: string, fn: () => Promise<T>): Promise<T>
  setDetails(id: string, details: Record<string, unknown>): void
  timelineEvent(
    phase: string,
    event: string,
    status: TimelineEntry['status'],
    detail?: string,
  ): void
}

function cleanNonSecretEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/^(?:HINDSIGHT_|DEEPSEEK_|OPENAI_|DSH_HOME$|DSH_PROFILE$)/iu.test(key)) continue
    env[key] = value
  }
  return { ...env, ...extra }
}

async function runHeadlessTask(
  pre: PreflightResult,
  paths: ResolvedPaths,
  cli: ReturnType<typeof resolveDshCli>,
  profile: string,
  task: string,
  options: { readonly ports?: AcceptancePorts; readonly bankId?: string } = {},
): Promise<{
  exitCode: number | null
  timedOut: boolean
  text: string
  completed: boolean
  sessionId?: string
  raw: HostProcess
}> {
  const waitForMemory = options.ports !== undefined && options.bankId !== undefined
  const proc = spawnHostProcess(
    pre,
    paths,
    cli,
    ['--profile', profile, '--json', ...(waitForMemory ? ['-'] : [task])],
    {
      keepStdinOpen: waitForMemory,
    },
  )
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    if (proc.pid !== undefined) killTree(proc.pid)
  }, SESSION_TIMEOUT_MS)
  if (waitForMemory && options.ports !== undefined && options.bankId !== undefined) {
    const ports = options.ports
    const bankId = options.bankId
    const ready = await waitForAsync(
      async () => {
        if (proc.exitCode() !== null) return true
        if (!(await probeHindsight(`http://127.0.0.1:${String(ports.hindsightPort)}`)).healthy) {
          return false
        }
        const response = await httpRequest(
          `http://127.0.0.1:${String(ports.gatewayPort)}/v1/default/banks/${encodeURIComponent(bankId)}/documents?limit=1`,
          {},
          2_000,
        ).catch(() => ({ status: 0 }))
        return response.status === 200
      },
      240_000,
      500,
    )
    if (!ready) {
      timedOut = true
      if (proc.pid !== undefined) killTree(proc.pid)
    } else if (proc.exitCode() === null) {
      proc.child.stdin?.write(`${task}\n`)
      proc.closeInput()
    }
  }
  const exitCode = await proc.exited
  clearTimeout(timer)
  const stdout = proc.stdout.join('')
  const outcome = parseHeadlessOutcome(stdout)
  const sessionId = parseHeadlessSessionId(stdout)
  return {
    exitCode,
    timedOut,
    ...outcome,
    ...(sessionId === undefined ? {} : { sessionId }),
    raw: proc,
  }
}

function listeningAddresses(port: number): string[] {
  const netstat = runExecutable('netstat', ['-ano', '-p', 'tcp'], { timeoutMs: 10_000 })
  if (netstat.status !== 0) return []
  const addresses: string[] = []
  for (const line of netstat.stdout.split(/\r?\n/u)) {
    const parts = line.trim().split(/\s+/u)
    if (parts.length < 5 || parts[0]?.toUpperCase() !== 'TCP') continue
    const local = parts[1] ?? ''
    if (!local.endsWith(`:${String(port)}`)) continue
    if (parts[3]?.toUpperCase() !== 'LISTENING') continue
    addresses.push(local.slice(0, local.lastIndexOf(':')))
  }
  return [...new Set(addresses)]
}

function isLoopbackAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '[::1]' || address === '::1'
}

function parseOperationHistoryStatusCounts(artifact: unknown): Record<string, number> {
  const counts: Record<string, number> = {}
  const entries = recordValue(artifact, 'entries')
  if (!Array.isArray(entries)) return counts
  for (const entry of entries) {
    const status = recordValue(entry, 'status')
    if (typeof status === 'string') counts[status] = (counts[status] ?? 0) + 1
  }
  return counts
}

function summarizeArtifact(raw: unknown): {
  entries: number
  statusCounts: Record<string, number>
  checksum: string
  artifact: Record<string, unknown>
} {
  const artifact = record(raw)
  const entries = Array.isArray(artifact.entries) ? artifact.entries : []
  return {
    entries: entries.length,
    statusCounts: parseOperationHistoryStatusCounts(artifact),
    checksum: sha256(JSON.stringify(artifact)),
    artifact,
  }
}

function generationSummaryFromBuild(
  label: string,
  build: {
    readonly manifest: {
      readonly snapshot: {
        readonly generationId: string
        readonly parentId: string | null
        readonly contentHash: string
        readonly logicalClock: number
        readonly writer: { readonly nodeId: string }
        readonly checksums: Readonly<Record<string, string>>
      }
      readonly banks: readonly {
        readonly bankId: string
        readonly folder: string
        readonly webhooks: readonly unknown[]
      }[]
      readonly operationHistory: { readonly checksum: string; readonly count: number }
    }
    readonly files: ReadonlyMap<string, Uint8Array>
  },
  commit: string | undefined,
  published: boolean,
): GenerationSummary {
  const banks = build.manifest.banks.map((bank) => {
    const prefix = `banks/${bank.folder}/`
    const bankManifestBytes = build.files.get(`${prefix}manifest.json`)
    let counts: Record<string, unknown> = {}
    if (bankManifestBytes !== undefined) {
      try {
        counts = record(JSON.parse(new TextDecoder().decode(bankManifestBytes)) as unknown)
      } catch {
        counts = {}
      }
    }
    const fileCount = [...build.files.keys()].filter((path) => path.startsWith(prefix)).length
    return {
      bankId: bank.bankId,
      counts: {
        documents: counts.document_count,
        facts: counts.fact_count,
        observations: counts.observation_count,
        mentalModels: counts.mental_model_count,
        knowledgePages: counts.knowledge_page_count,
        directives: counts.directive_count,
        attachments: counts.attachment_count,
        includesHistory: counts.includes_history,
      },
      fileCount,
      webhookCount: bank.webhooks.length,
    }
  })
  const historyBytes = build.files.get('operation-history.json')
  let statusCounts: Record<string, number> = {}
  if (historyBytes !== undefined) {
    try {
      statusCounts = parseOperationHistoryStatusCounts(
        JSON.parse(new TextDecoder().decode(historyBytes)) as unknown,
      )
    } catch {
      statusCounts = {}
    }
  }
  const checksumDigest = sha256(
    JSON.stringify(
      Object.entries(build.manifest.snapshot.checksums).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    ),
  )
  return {
    label,
    generationId: build.manifest.snapshot.generationId,
    parentId: build.manifest.snapshot.parentId,
    ...(commit === undefined ? {} : { commit }),
    contentHash: build.manifest.snapshot.contentHash,
    logicalClock: build.manifest.snapshot.logicalClock,
    writerNodeId: build.manifest.snapshot.writer.nodeId,
    checksumCount: Object.keys(build.manifest.snapshot.checksums).length,
    checksumsDigest: checksumDigest,
    operationHistoryCount: build.manifest.operationHistory.count,
    operationHistoryChecksum: build.manifest.operationHistory.checksum,
    operationHistoryStatusCounts: statusCounts,
    banks,
    published,
  }
}

async function runClusterPipeline(
  harness: LiveHarness,
  memoryToken: string,
  runtimeInfo: StagedRuntimeInfo,
): Promise<void> {
  const { pre, paths, redactor } = harness
  const plugin = harness.plugin
  if (!tempFileLogPathSafe(paths.logs)) {
    throw new BlockedError('plugin log directory escaped the OS temp directory')
  }
  const remote = pre.remote
  if (remote === undefined) throw new BlockedError('owner test remote was not resolved')
  const llmKey = pre.llmKey
  if (llmKey === undefined) throw new BlockedError('real LLM key was not resolved')
  const branch = pre.options.branch
  const bankId = 'acceptance-memory'
  const clusterId = 'acceptance-cluster'
  const nonce = randomBytes(8).toString('hex')

  const runtimeRoots: string[] = []
  const gitReposToScan: string[] = []
  const protectedCredentialFiles = new Set<string>()
  const buildFilesToScan: Array<ReadonlyMap<string, Uint8Array>> = []

  const sidecarStorePath = join(paths.ownedRoot, 'protected-sidecar', 'credentials.yaml')
  protectedCredentialFiles.add(canonicalPath(sidecarStorePath))
  const sidecarStore = new DshCredentialFileStore(sidecarStorePath)
  const sidecar = new plugin.WebhookDeliverySidecar(
    sidecarStore as unknown as WebhookCredentialStoreLike,
  )

  const sink = new WebhookSink()
  harness.cleanups.push(() => sink.close())
  const sinkPort = await sink.start()

  const oldSecret = `acceptance-wh-secret-old-${nonce}`
  const newSecret = `acceptance-wh-secret-new-${nonce}`
  const currentSecret = `acceptance-wh-secret-current-${nonce}`
  const oldAuth = `Bearer acceptance-wh-auth-old-${nonce}`
  const newAuth = `Bearer acceptance-wh-auth-new-${nonce}`
  const currentAuth = `Bearer acceptance-wh-auth-current-${nonce}`
  const oldUser = `acceptance-wh-user-old-${nonce}`
  const oldPass = `acceptance-wh-pass-old-${nonce}`
  const oldQuery = `acceptance-wh-query-old-${nonce}`
  const oldPath = `/acceptance-wh-old-${nonce}`
  const oldParam = `acceptance-wh-param-old-${nonce}`
  const newQuery = `acceptance-wh-query-new-${nonce}`
  const newPath = `/acceptance-wh-new-${nonce}`
  const newParam = `acceptance-wh-param-new-${nonce}`
  const currentUser = `acceptance-wh-user-current-${nonce}`
  const currentPass = `acceptance-wh-pass-current-${nonce}`
  const currentQuery = `acceptance-wh-query-current-${nonce}`
  const currentPath = `/acceptance-wh-current-${nonce}`
  const currentParam = `acceptance-wh-param-current-${nonce}`
  const makeWebhookUrl = (user: string, pass: string, path: string, query: string): string =>
    `http://${user}:${pass}@127.0.0.1:${String(sinkPort)}${path}?token=${query}`
  const makePlainWebhookUrl = (path: string, query: string): string =>
    `http://127.0.0.1:${String(sinkPort)}${path}?token=${query}`
  const oldUrl = makeWebhookUrl(oldUser, oldPass, oldPath, oldQuery)
  // Hindsight's aiohttp client rejects URL userinfo combined with an explicit
  // Authorization header, so live rotation exercises the header on a plain URL.
  const newUrl = makePlainWebhookUrl(newPath, newQuery)
  const currentUrl = makeWebhookUrl(currentUser, currentPass, currentPath, currentQuery)
  const sentinelValues = [
    oldSecret,
    newSecret,
    currentSecret,
    oldAuth,
    newAuth,
    currentAuth,
    oldUser,
    oldPass,
    oldQuery,
    oldPath,
    oldParam,
    newQuery,
    newPath,
    newParam,
    currentUser,
    currentPass,
    currentQuery,
    currentPath,
    currentParam,
    oldUrl,
    newUrl,
    currentUrl,
  ]
  for (const value of sentinelValues) redactor.add(value)

  const parseRecordArray = (bytes: Uint8Array | string | undefined): Record<string, unknown>[] => {
    if (bytes === undefined) return []
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return []
    }
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry),
    )
  }

  const containsSentinel = (bytes: Uint8Array | string, values: readonly string[]): boolean => {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)
    return values.some((value) => value !== '' && text.includes(value))
  }

  const hookMatches = (
    request: SinkRequest,
    path: string,
    query: string,
    auth: {
      readonly authorization?: string
      readonly header?: { readonly name: string; readonly value: string }
    },
    secret: string,
  ): boolean => {
    let parsed: URL
    try {
      parsed = new URL(request.path, 'http://127.0.0.1')
    } catch {
      return false
    }
    if (request.method.toUpperCase() !== 'POST') return false
    if (parsed.pathname !== path) return false
    if (parsed.searchParams.get('token') !== query) return false
    if (auth.authorization !== undefined && request.headers.authorization !== auth.authorization) {
      return false
    }
    if (auth.header !== undefined && request.headers[auth.header.name] !== auth.header.value) {
      return false
    }
    const signature =
      request.headers['x-hindsight-signature'] ?? request.headers['x-hub-signature-256']
    const expected = `sha256=${createHmac('sha256', secret).update(request.body).digest('hex')}`
    return typeof signature === 'string' && signature === expected
  }

  const documentMapFromEntries = (
    entries: ReadonlyMap<string, Uint8Array>,
  ): Map<string, Record<string, unknown>> => {
    const result = new Map<string, Record<string, unknown>>()
    for (const path of [...entries.keys()].sort()) {
      if (!path.startsWith('documents/') || !path.endsWith('.json')) continue
      const bytes = entries.get(path)
      if (bytes === undefined) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
      } catch {
        continue
      }
      const items = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of items) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
        const document = item as Record<string, unknown>
        if (typeof document.id === 'string' && document.id !== '') result.set(document.id, document)
      }
    }
    return result
  }

  const assertDocumentIds = (
    label: string,
    entries: ReadonlyMap<string, Uint8Array>,
    required: readonly string[],
    forbidden: readonly string[] = [],
  ): Map<string, Record<string, unknown>> => {
    const documents = documentMapFromEntries(entries)
    for (const id of required) {
      if (!documents.has(id))
        throw new Error(`${label} export did not contain expected document ${id}`)
    }
    for (const id of forbidden) {
      if (documents.has(id))
        throw new Error(`${label} export unexpectedly contained document ${id}`)
    }
    return documents
  }

  let mainClient: HindsightClient | undefined
  let rawExportEntries: ReadonlyMap<string, Uint8Array> | undefined
  let rawPendingCount = 0
  let rawProcessingCount = 0
  let finalManifest: GenerationManifest | undefined
  let expectedHistoryArtifact: OperationHistoryArtifact | undefined
  let currentWebhookId = ''
  let writerRepo = ''
  let mainRuntimeSupervisor: InstanceType<PluginLib['HindsightSupervisor']> | undefined

  const startClusterRuntime = async (
    root: string,
  ): Promise<{
    client: HindsightClient
    port: number
    supervisor: InstanceType<PluginLib['HindsightSupervisor']>
  }> => {
    runtimeRoots.push(root)
    const port = await freePort()
    const supervisor = new plugin.HindsightSupervisor({
      rootDir: root,
      mode: 'cluster',
      port,
      runtimeDirectory: runtimeInfo.directory,
      env: buildServerEnv(pre, paths),
      startupTimeoutMs: 120_000,
      startupPollIntervalMs: 500,
      healthIntervalMs: 0,
    })
    harness.cleanups.push(() => supervisor.stop())
    const status = await supervisor.start()
    if (status.state !== 'ready') {
      throw new Error(`Hindsight runtime did not start: ${status.reason ?? status.state}`)
    }
    return { client: new HindsightClient(port), port, supervisor }
  }

  await harness.step('webhook-delivery-rotate-delete', 'webhook', async () => {
    const runtime = await startClusterRuntime(join(paths.ownedRoot, 'hindsight-main'))
    const client = runtime.client
    mainClient = client
    mainRuntimeSupervisor = runtime.supervisor
    await client.createBank(bankId, {
      name: 'Acceptance cluster memory',
      mission: 'Durable acceptance memory for full generation and restore validation',
    })
    await client.retain(bankId, [
      {
        content: `The exact acceptance memory token is ${memoryToken}. Durable acceptance memory for merge checks.`,
        document_id: 'acceptance-memory-doc',
        context: 'acceptance full generation',
      },
    ])
    const initialRecall = await client.recallText(
      bankId,
      'What is the exact acceptance memory token?',
    )
    if (!initialRecall.some((text) => text.includes(memoryToken))) {
      throw new Error('initial real Hindsight retain/recall did not return the memory token')
    }
    await client.createDirective(bankId, {
      name: 'Acceptance directive',
      content: 'Keep the acceptance memory token verbatim.',
    })
    await client.createPage(bankId, {
      name: 'Acceptance page',
      sourceQuery: 'acceptance memory token',
    })
    await client.uploadAttachment(
      bankId,
      'acceptance-attachment.md',
      new TextEncoder().encode('Acceptance attachment content.'),
      'acceptance-attachment-doc',
    )

    sink.mode = 'ok'
    const createdOld = await client.createWebhook(bankId, {
      url: oldUrl,
      secret: oldSecret,
      event_types: ['retain.completed'],
      enabled: true,
      http_config: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { 'X-Acceptance-Header': oldAuth },
        params: { acceptance_param: oldParam },
      },
    })
    const oldWebhookId = typeof createdOld.id === 'string' ? createdOld.id : ''
    if (oldWebhookId === '') throw new Error('Hindsight webhook creation returned no webhook id')
    const firstList = await client.listWebhooks(bankId)
    if (!firstList.some((entry) => entry.id === oldWebhookId)) {
      throw new Error('created synthetic webhook was not listed by Hindsight')
    }
    const beforeOld = sink.requests.length
    await client.retain(bankId, [
      {
        content: `Acceptance webhook old delivery event ${nonce}`,
        document_id: 'acceptance-webhook-old-doc',
        context: 'acceptance webhook delivery',
      },
    ])
    const oldMatches = (request: SinkRequest): boolean =>
      hookMatches(
        request,
        oldPath,
        oldQuery,
        {
          authorization: `Basic ${Buffer.from(`${oldUser}:${oldPass}`).toString('base64')}`,
          header: { name: 'x-acceptance-header', value: oldAuth },
        },
        oldSecret,
      )
    const deliveredOld = await waitForAsync(
      async () => sink.requests.slice(beforeOld).some(oldMatches),
      90_000,
      500,
    )
    if (!deliveredOld) throw new Error('old webhook delivery did not reach the local sink')
    const oldRequest = sink.requests.slice(beforeOld).find(oldMatches)
    if (oldRequest === undefined) {
      throw new Error(
        'old webhook delivery did not carry the expected signature, header and URL values',
      )
    }

    await client.updateWebhook(bankId, oldWebhookId, {
      url: newUrl,
      secret: newSecret,
      event_types: ['retain.completed'],
      enabled: true,
      http_config: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: newAuth },
        params: { acceptance_param: newParam },
      },
    })
    const beforeNew = sink.requests.length
    await client.retain(bankId, [
      {
        content: `Acceptance webhook rotated delivery event ${nonce}`,
        document_id: 'acceptance-webhook-new-doc',
        context: 'acceptance webhook delivery',
      },
    ])
    const newMatches = (request: SinkRequest): boolean =>
      hookMatches(request, newPath, newQuery, { authorization: newAuth }, newSecret)
    const deliveredNew = await waitForAsync(
      async () => sink.requests.slice(beforeNew).some(newMatches),
      90_000,
      500,
    )
    if (!deliveredNew) throw new Error('rotated webhook delivery did not reach the local sink')
    const newRequest = sink.requests.slice(beforeNew).find(newMatches)
    if (newRequest === undefined) {
      throw new Error(
        'rotated webhook delivery did not carry the expected signature, header and URL values',
      )
    }

    sink.mode = 'hang'
    for (let index = 0; index < 3; index += 1) {
      await client.retain(bankId, [
        {
          content: `Acceptance webhook pending queue event ${String(index)} ${nonce}`,
          document_id: `acceptance-webhook-pending-${String(index)}`,
          context: 'acceptance pending webhook queue',
        },
      ])
    }
    await client.deleteWebhook(bankId, oldWebhookId)
    const afterDelete = await client.listWebhooks(bankId)
    if (afterDelete.some((entry) => entry.id === oldWebhookId)) {
      throw new Error('deleted synthetic webhook remained registered in Hindsight')
    }

    const createdCurrent = await client.createWebhook(bankId, {
      url: currentUrl,
      secret: currentSecret,
      event_types: ['retain.completed'],
      enabled: true,
      http_config: {
        method: 'POST',
        timeout_seconds: 30,
        headers: { Authorization: currentAuth },
        params: { acceptance_param: currentParam },
      },
    })
    currentWebhookId = typeof createdCurrent.id === 'string' ? createdCurrent.id : ''
    if (currentWebhookId === '') throw new Error('current webhook creation returned no webhook id')
    const afterCurrent = await client.listWebhooks(bankId)
    if (!afterCurrent.some((entry) => entry.id === currentWebhookId)) {
      throw new Error('current synthetic webhook was not listed by Hindsight')
    }

    harness.state.limitations.push(
      'Hindsight 1.4.1 webhook delivery rejects a URL with embedded userinfo combined with an explicit Authorization header (aiohttp ValueError); live delivery exercises URL userinfo with Basic authorization on the old webhook and an explicit Authorization header on the rotated webhook, while the current full-generation webhook carries both for sanitizer and sidecar coverage.',
    )
    harness.setDetails('webhook-delivery-rotate-delete', {
      oldDelivered: true,
      rotatedDelivered: true,
      signaturesVerified: true,
      authorizationHeadersVerified: true,
      urlUserinfoAndQueryVerified: true,
      combinedUserinfoAndAuthorizationDelivery: false,
      retiredWebhookDeleted: true,
      currentWebhookRegistered: true,
      sinkRequestCount: sink.requests.length,
    })
    harness.timelineEvent(
      'webhook',
      'real signed webhook delivery, rotation and deletion succeeded',
      'passed',
    )
  })

  await harness.step('pending-processing-webhook-ops', 'webhook', async () => {
    const client = mainClient
    if (client === undefined) throw new BlockedError('Hindsight runtime is unavailable')
    const transfer = new plugin.TransferClient({ apiUrl: client.baseUrl })
    let found:
      | {
          entries: ReadonlyMap<string, Uint8Array>
          pending: number
          processing: number
          credentialRows: number
        }
      | undefined
    let last = { pending: 0, processing: 0, credentialRows: 0 }
    const deadline = Date.now() + 90_000
    for (
      let attempt = 0;
      Date.now() < deadline && attempt < 6 && found === undefined;
      attempt += 1
    ) {
      const exported = await transfer.exportFullBank(bankId)
      const entries = plugin.unpackArchive(exported.zip)
      const opsBytes = entries.get('data/async_operations.json')
      const opsText = opsBytes === undefined ? '' : new TextDecoder().decode(opsBytes)
      const rows = parseRecordArray(opsBytes)
      let pending = 0
      let processing = 0
      let credentialRows = 0
      for (const row of rows) {
        if (row.operation_type !== 'webhook_delivery') continue
        if (row.status !== 'pending' && row.status !== 'processing') continue
        if (row.status === 'pending') pending += 1
        else processing += 1
        const payloadText = JSON.stringify(row.task_payload ?? null)
        if (
          [oldSecret, newSecret, oldAuth, newAuth, oldUrl, newUrl].some((value) =>
            payloadText.includes(value),
          )
        ) {
          credentialRows += 1
        }
      }
      const rawHasCredentials = [oldSecret, newSecret, oldAuth, newAuth, oldUrl, newUrl].some(
        (value) => opsText.includes(value),
      )
      last = { pending, processing, credentialRows }
      if (pending > 0 && processing > 0 && credentialRows > 0 && rawHasCredentials) {
        found = { entries, pending, processing, credentialRows }
        break
      }
      if (Date.now() + 3_000 < deadline) {
        try {
          await client.retain(bankId, [
            {
              content: `Acceptance webhook pending trigger ${String(attempt)} ${nonce}`,
              context: 'acceptance pending webhook queue',
            },
          ])
        } catch {
          // A later export attempt reports the final queue state honestly.
        }
        await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 3_000))
      }
    }
    if (found === undefined) {
      throw new Error(
        `raw full export did not contain both pending and processing credential-bearing webhook operations (pending=${String(last.pending)}, processing=${String(last.processing)}, credentialBearing=${String(last.credentialRows)})`,
      )
    }
    rawExportEntries = found.entries
    rawPendingCount = found.pending
    rawProcessingCount = found.processing
    harness.setDetails('pending-processing-webhook-ops', {
      pendingRows: found.pending,
      processingRows: found.processing,
      credentialBearingRows: found.credentialRows,
      rawArchiveCredentialBearing: true,
    })
    harness.timelineEvent(
      'webhook',
      'raw export contained pending and processing credential-bearing webhook rows',
      'passed',
    )
  })

  await harness.step('full-generation-publish', 'backup', async () => {
    if (rawExportEntries === undefined)
      throw new BlockedError('raw Hindsight export is unavailable')
    const sanitized = await plugin.sanitizeTransferBackup({
      entries: rawExportEntries,
      bankId,
      clusterId,
      sidecar,
    })
    const manifestWebhooks = sanitized.manifest.webhooks
    if (manifestWebhooks.length !== 1 || manifestWebhooks[0]?.id !== currentWebhookId) {
      throw new Error(
        'sanitized generation manifest does not carry only the current webhook metadata',
      )
    }
    if (containsSentinel(JSON.stringify(sanitized.manifest), sentinelValues)) {
      throw new Error('sanitized bank manifest contains a webhook sentinel')
    }
    if (sanitized.entries.has('webhooks.json')) {
      throw new Error('sanitized bank archive still contains a webhooks.json row')
    }
    for (const [path, expected] of Object.entries(sanitized.checksums)) {
      const bytes = sanitized.entries.get(path)
      if (bytes === undefined || sha256(bytes) !== expected) {
        throw new Error(`sanitized archive checksum mismatch at ${path}`)
      }
    }
    const artifact = plugin.parseOperationHistoryArtifact(sanitized.operationHistoryBytes)
    const artifactSummary = summarizeArtifact(artifact)
    if (artifactSummary.entries !== sanitized.manifest.operationHistory.count) {
      throw new Error('operation history artifact count does not match the bank manifest')
    }
    if (sha256(sanitized.operationHistoryBytes) !== sanitized.manifest.operationHistory.checksum) {
      throw new Error('operation history artifact checksum does not match the bank manifest')
    }
    if (containsSentinel(JSON.stringify(artifact), sentinelValues)) {
      throw new Error('operation history artifact contains a webhook sentinel')
    }
    if (
      (artifactSummary.statusCounts.pending ?? 0) < 1 ||
      (artifactSummary.statusCounts.processing ?? 0) < 1
    ) {
      throw new Error(
        'operation history artifact does not preserve pending and processing statuses',
      )
    }
    const rawOps = parseRecordArray(rawExportEntries.get('data/async_operations.json'))
    const rawLiveRows = rawOps.filter(
      (row) =>
        row.operation_type === 'webhook_delivery' &&
        (row.status === 'pending' || row.status === 'processing'),
    )
    if (rawLiveRows.length < rawPendingCount + rawProcessingCount) {
      throw new Error('raw export live webhook rows were lost before sanitization')
    }
    for (const raw of rawLiveRows) {
      const operationId = typeof raw.operation_id === 'string' ? raw.operation_id : ''
      const expected = artifact.entries.find((entry) => entry.operationId === operationId)
      if (expected === undefined)
        throw new Error('live operation is missing from operation-history.json')
      if (expected.status !== raw.status)
        throw new Error('live operation status changed in operation-history.json')
      const createdAt = typeof raw.created_at === 'string' ? raw.created_at : null
      const updatedAt = typeof raw.updated_at === 'string' ? raw.updated_at : null
      const completedAt = typeof raw.completed_at === 'string' ? raw.completed_at : null
      const retryCount = typeof raw.retry_count === 'number' ? raw.retry_count : 0
      if (
        expected.createdAt !== createdAt ||
        expected.updatedAt !== updatedAt ||
        expected.completedAt !== completedAt ||
        expected.attempts !== retryCount + 1
      ) {
        throw new Error('operation-history.json did not preserve original timestamps or attempts')
      }
      if (raw.task_payload !== undefined && raw.task_payload !== null) {
        const payloadText =
          typeof raw.task_payload === 'string' ? raw.task_payload : JSON.stringify(raw.task_payload)
        let payloadRecord: Record<string, unknown> = {}
        try {
          const parsedPayload = JSON.parse(payloadText) as unknown
          if (
            typeof parsedPayload === 'object' &&
            parsedPayload !== null &&
            !Array.isArray(parsedPayload)
          ) {
            payloadRecord = parsedPayload as Record<string, unknown>
          }
        } catch {
          payloadRecord = {}
        }
        if (
          typeof payloadRecord.webhook_id === 'string' &&
          expected.webhookId !== payloadRecord.webhook_id
        ) {
          throw new Error('operation-history.json did not preserve the original webhook id')
        }
        if (
          typeof payloadRecord.event_id === 'string' &&
          expected.eventId !== payloadRecord.event_id
        ) {
          throw new Error('operation-history.json did not preserve the original event id')
        }
      }
      if (containsSentinel(JSON.stringify(expected.summary), sentinelValues)) {
        throw new Error('operation-history.json summary contains a webhook sentinel')
      }
    }
    for (const finished of rawOps) {
      if (finished.status === 'pending' || finished.status === 'processing') continue
      if (artifact.entries.some((entry) => entry.operationId === finished.operation_id)) {
        throw new Error(
          'a finished operation was incorrectly duplicated into operation-history.json',
        )
      }
    }
    const sanitizedOps = parseRecordArray(sanitized.entries.get('data/async_operations.json'))
    for (const row of sanitizedOps) {
      if (row.status === 'pending' || row.status === 'processing') {
        throw new Error('sanitized Hindsight archive still contains a live operation row')
      }
      if (row.task_payload !== undefined && row.task_payload !== null) {
        throw new Error('sanitized Hindsight archive retains a task payload')
      }
    }
    if (containsSentinel(JSON.stringify(sanitizedOps), sentinelValues)) {
      throw new Error('sanitized Hindsight operation history contains a webhook sentinel')
    }

    const build = plugin.buildGeneration({
      banks: [{ bankId, sanitized }],
      writerNodeId: 'acceptance-writer',
      writerGeneration: 1,
      mutationCount: 1,
      createdAt: nowIso(),
    })
    const registry = (await sidecar.readPayload()).redactionRegistry
    const validated = plugin.validateGenerationForPublication(build.files, {
      sentinels: registry,
    })
    if (validated.snapshot.generationId !== build.manifest.snapshot.generationId) {
      throw new Error('pre-publish validation returned a different generation id')
    }
    writerRepo = join(paths.ownedRoot, 'export', 'writer.git')
    const exportState = join(paths.ownedRoot, 'export', 'state')
    gitReposToScan.push(writerRepo)
    const publisher = new plugin.GenerationPublisher({
      repoDir: writerRepo,
      stateDir: exportState,
      remote,
      branch,
      readSentinels: async () => (await sidecar.readPayload()).redactionRegistry,
    })
    const published = await publisher.publish(build)
    if (published.status !== 'published' || published.commit === undefined) {
      throw new Error(
        `full generation publication did not publish: ${published.status}${published.reason === undefined ? '' : ` (${published.reason})`}`,
      )
    }
    const commit = published.commit
    const publishedManifest = published.manifest ?? build.manifest
    const readback = await plugin.readGenerationAtCommit(writerRepo, commit)
    if (
      readback.manifest.snapshot.generationId !== publishedManifest.snapshot.generationId ||
      readback.manifest.snapshot.contentHash !== publishedManifest.snapshot.contentHash ||
      readback.manifest.operationHistory.checksum !== publishedManifest.operationHistory.checksum ||
      readback.files.size !== build.files.size
    ) {
      throw new Error('published Git generation readback does not match the built generation')
    }
    const commits = await plugin.listGenerationCommits(writerRepo, `refs/heads/${branch}`)
    if (commits[0] !== commit) {
      throw new Error('published generation is not the remote branch head')
    }
    finalManifest = publishedManifest
    expectedHistoryArtifact = artifact
    buildFilesToScan.push(build.files)
    rawExportEntries = undefined
    const summary = generationSummaryFromBuild(
      'full-generation',
      { ...build, manifest: publishedManifest },
      commit,
      true,
    )
    harness.state.generations.push(summary)
    harness.state.operationHistory = {
      statusCounts: artifactSummary.statusCounts,
      entries: artifactSummary.entries,
      artifactChecksum: publishedManifest.operationHistory.checksum,
    }
    harness.setDetails('full-generation-publish', {
      generationId: publishedManifest.snapshot.generationId,
      commit,
      parentId: publishedManifest.snapshot.parentId,
      contentHash: publishedManifest.snapshot.contentHash,
      logicalClock: publishedManifest.snapshot.logicalClock,
      writerNodeId: publishedManifest.snapshot.writer.nodeId,
      checksumCount: summary.checksumCount,
      checksumsDigest: summary.checksumsDigest,
      operationHistoryEntries: artifactSummary.entries,
      operationHistoryStatusCounts: artifactSummary.statusCounts,
      operationHistoryChecksum: publishedManifest.operationHistory.checksum,
      banks: summary.banks,
      published: true,
      sanitizedArchiveLiveRows: 0,
      sanitizedFinishedOperations: sanitizedOps.length,
      manifestWebhookCount: manifestWebhooks.length,
    })
    harness.timelineEvent(
      'backup',
      'complete sanitized full generation published to the owner test remote',
      'passed',
    )
  })

  const restoreHome = async (
    label: string,
    homeDir: string,
  ): Promise<{
    result: Awaited<ReturnType<InstanceType<PluginLib['HindsightActivationService']>['activate']>>
    runtime: InstanceType<PluginLib['HostHindsightActivationRuntime']>
    activation: InstanceType<PluginLib['HindsightActivationService']>
    port: number
    stateDir: string
  }> => {
    mkdirSync(homeDir, { recursive: true })
    const runtimeRoot = join(homeDir, `${label}-runtime`)
    runtimeRoots.push(runtimeRoot)
    const stateDir = join(homeDir, `${label}-state`)
    const mirrorRepo = join(homeDir, `${label}-mirror.git`)
    gitReposToScan.push(mirrorRepo)
    const port = await freePort()
    const runtime = new plugin.HostHindsightActivationRuntime({
      rootDir: runtimeRoot,
      stateDir,
      port,
      runtimeDirectory: runtimeInfo.directory,
      env: buildServerEnv(pre, paths),
    })
    harness.cleanups.push(() => runtime.close())
    const credentialPath = join(homeDir, `${label}-credentials.yaml`)
    protectedCredentialFiles.add(canonicalPath(credentialPath))
    const credentialStore = new DshCredentialFileStore(credentialPath)
    let restoreSidecar: InstanceType<PluginLib['WebhookDeliverySidecar']>
    if (label === 'missing') {
      restoreSidecar = new plugin.WebhookDeliverySidecar(
        credentialStore as unknown as WebhookCredentialStoreLike,
      )
    } else {
      const payload = JSON.parse(JSON.stringify(await sidecar.readPayload())) as Record<
        string,
        unknown
      >
      await credentialStore.modifyRecord(plugin.WEBHOOK_DELIVERY_RECORD_KEY, async () => ({
        kind: 'grant',
        payload,
      }))
      restoreSidecar = new plugin.WebhookDeliverySidecar(
        credentialStore as unknown as WebhookCredentialStoreLike,
      )
    }
    const activation = new plugin.HindsightActivationService({
      clusterId,
      nodeId: `acceptance-${label}`,
      writerGeneration: 1,
      stateDir,
      mirror: new plugin.FollowerMirror({ repoDir: mirrorRepo, remote, branch }),
      runtime,
      sidecar: restoreSidecar,
      webhookApi: plugin.createHttpHindsightWebhookApi(runtime.apiUrl),
      mergeApi: plugin.createHttpDocumentMergeApi(runtime.apiUrl),
      requiredReadiness: () => ({
        llm: llmKey !== undefined,
        git: true,
        repository: true,
        runtime: true,
      }),
      log: () => undefined,
    })
    const result = await activation.activate()
    return { result, runtime, activation, port, stateDir }
  }

  const inspectRestored = async (
    label: string,
    restored: Awaited<ReturnType<typeof restoreHome>>,
    sidecarMode: 'matching' | 'missing',
    sinkBaseline: number,
    expectedManifest: GenerationManifest,
    expectedArtifact: OperationHistoryArtifact,
  ): Promise<RestoreSummary> => {
    const { result, port, stateDir } = restored
    if (result.status !== 'ready') {
      throw new Error(
        `restore ${label} was blocked (${result.code ?? 'unknown'}): ${result.reason ?? 'no reason'}`,
      )
    }
    if (result.source !== 'remote') {
      throw new Error(`restore ${label} did not restore the published remote generation`)
    }
    if (result.generationId !== expectedManifest.snapshot.generationId) {
      throw new Error(`restore ${label} activated a different generation`)
    }
    if (result.historyEntries !== expectedArtifact.entries.length) {
      throw new Error(
        `restore ${label} loaded ${String(result.historyEntries)} history entries, expected ${String(expectedArtifact.entries.length)}`,
      )
    }
    const client = new HindsightClient(port)
    const banks = await client.listBanks()
    if (!banks.includes(bankId)) throw new Error(`restore ${label} did not restore bank ${bankId}`)
    const recalled = await client.recallText(bankId, 'What is the exact acceptance memory token?')
    if (!recalled.some((text) => text.includes(memoryToken))) {
      throw new Error(`restore ${label} did not rebuild embeddings that recall the memory token`)
    }
    const config = await client.getBankConfig(bankId)
    if (Object.keys(config).length === 0) {
      throw new Error(`restore ${label} did not restore bank configuration`)
    }
    const documents = await client.listDocuments(bankId)
    if (documents.length === 0) throw new Error(`restore ${label} restored no documents`)
    const pageTree = await client.listPageTree(bankId)
    if (JSON.stringify(pageTree).length <= 2) {
      throw new Error(`restore ${label} restored no knowledge pages`)
    }
    const transfer = new plugin.TransferClient({ apiUrl: client.baseUrl })
    const exported = await transfer.exportFullBank(bankId)
    const entries = plugin.unpackArchive(exported.zip)
    const opsBytes = entries.get('data/async_operations.json')
    const opsText = opsBytes === undefined ? '' : new TextDecoder().decode(opsBytes)
    const ops = parseRecordArray(opsBytes)
    const liveOps = ops.filter(
      (row) =>
        (row.status === 'pending' || row.status === 'processing') &&
        !(row.operation_type === 'export_bank' && row.operation_id === exported.operationId),
    )
    if (liveOps.length > 0) {
      throw new Error(
        `restore ${label} restored ${String(liveOps.length)} live Hindsight operation rows`,
      )
    }
    const finishedWebhookOps = ops.filter(
      (row) =>
        row.operation_type === 'webhook_delivery' &&
        row.status !== 'pending' &&
        row.status !== 'processing',
    )
    if (finishedWebhookOps.length === 0) {
      throw new Error(`restore ${label} lost finished webhook operation history in Hindsight`)
    }
    for (const row of finishedWebhookOps) {
      if (row.task_payload !== undefined && row.task_payload !== null) {
        throw new Error(`restore ${label} preserved a credential-bearing task payload in Hindsight`)
      }
    }
    if (containsSentinel(opsText, sentinelValues)) {
      throw new Error(`restore ${label} restored webhook operation history with a sentinel present`)
    }
    const stored = new plugin.OperationHistoryStore(stateDir).list()
    if (stored.length !== expectedArtifact.entries.length) {
      throw new Error(
        `restore ${label} durable history store has ${String(stored.length)} entries, expected ${String(expectedArtifact.entries.length)}`,
      )
    }
    for (const expected of expectedArtifact.entries) {
      const actual = stored.find((entry) => entry.operationId === expected.operationId)
      if (actual === undefined) {
        throw new Error(`restore ${label} durable history store is missing an original operation`)
      }
      if (
        actual.status !== expected.status ||
        actual.taskType !== expected.taskType ||
        actual.createdAt !== expected.createdAt ||
        actual.updatedAt !== expected.updatedAt ||
        actual.completedAt !== expected.completedAt ||
        actual.attempts !== expected.attempts ||
        actual.webhookId !== expected.webhookId ||
        actual.eventId !== expected.eventId ||
        JSON.stringify(actual.summary) !== JSON.stringify(expected.summary)
      ) {
        throw new Error(
          `restore ${label} durable history did not preserve the original status, ids, timestamps, attempts and summary`,
        )
      }
    }
    if (containsSentinel(JSON.stringify(stored), sentinelValues)) {
      throw new Error(`restore ${label} durable history store contains a webhook sentinel`)
    }
    const webhooks = await client.listWebhooks(bankId)
    const statuses = result.webhooks.map((entry) => entry.status)
    const expectedWebhook = expectedManifest.banks
      .flatMap((bank) => bank.webhooks)
      .find((webhook) => webhook.bankId === bankId)
    if (expectedWebhook === undefined) {
      throw new Error(`restore ${label} expected manifest has no webhook metadata`)
    }
    const diagnostic = result.webhooks.find(
      (entry) => entry.bankId === bankId && entry.webhookId === expectedWebhook.id,
    )
    if (sidecarMode === 'matching') {
      if (
        diagnostic === undefined ||
        diagnostic.status !== 'attached' ||
        diagnostic.apiWebhookId === undefined
      ) {
        throw new Error(`restore ${label} did not attach the matching protected webhook`)
      }
      if (webhooks.length !== 1) {
        throw new Error(
          `restore ${label} registered ${String(webhooks.length)} webhooks instead of one`,
        )
      }
      const liveWebhook = webhooks[0]
      if (liveWebhook === undefined || liveWebhook.id !== diagnostic.apiWebhookId) {
        throw new Error(`restore ${label} webhook id does not match the attached webhook`)
      }
      if (liveWebhook.url !== currentUrl || liveWebhook.enabled !== true) {
        throw new Error(
          `restore ${label} webhook did not restore its original URL and enabled state`,
        )
      }
      const eventTypes = liveWebhook.event_types
      if (!Array.isArray(eventTypes) || !eventTypes.includes('retain.completed')) {
        throw new Error(`restore ${label} webhook did not restore its event types`)
      }
      const httpConfig = record(liveWebhook.http_config)
      const headers = record(httpConfig.headers)
      if (headers.Authorization !== currentAuth) {
        throw new Error(
          `restore ${label} webhook did not restore its original authorization header`,
        )
      }
    } else {
      if (diagnostic === undefined || diagnostic.status !== 'missing-reference') {
        throw new Error(`restore ${label} did not report the missing protected webhook reference`)
      }
      if (webhooks.length !== 0) {
        throw new Error(`restore ${label} registered a webhook without matching protected sidecar`)
      }
    }
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 4_000))
    if (
      sink.requests
        .slice(sinkBaseline)
        .some((request) =>
          hookMatches(
            request,
            currentPath,
            currentQuery,
            { authorization: currentAuth },
            currentSecret,
          ),
        )
    ) {
      throw new Error(`restore ${label} started a delivery attempt for historical operations`)
    }
    const pendingCount = ops.filter((row) => row.status === 'pending').length
    const processingCount = ops.filter((row) => row.status === 'processing').length
    const statusCounts: Record<string, number> = {}
    for (const entry of stored) statusCounts[entry.status] = (statusCounts[entry.status] ?? 0) + 1
    return {
      label,
      ...(result.generationId === undefined ? {} : { generationId: result.generationId }),
      source: result.source ?? 'unknown',
      status: 'ready',
      historyEntries: result.historyEntries,
      operationHistoryStatusCounts: statusCounts,
      webhookStatuses: statuses,
      queueRows: { pending: pendingCount, processing: processingCount },
      countsVerified: true,
      embeddingsVerified: true,
      checksumsVerified: true,
    }
  }

  await harness.step('restore-matching-sidecar', 'restore', async () => {
    if (finalManifest === undefined || expectedHistoryArtifact === undefined) {
      throw new BlockedError('published full generation is unavailable')
    }
    const baseline = sink.requests.length
    const restored = await restoreHome('matching', paths.restoreMatchHome)
    try {
      const summary = await inspectRestored(
        'matching',
        restored,
        'matching',
        baseline,
        finalManifest,
        expectedHistoryArtifact,
      )
      harness.state.restores.push(summary)
      harness.setDetails('restore-matching-sidecar', {
        ...summary,
        matchingWebhookAttached: true,
        historicalDeliveryStarted: false,
        countsVerified: true,
        embeddingsVerified: true,
        checksumsVerified: true,
      })
      harness.timelineEvent(
        'restore',
        'restore with matching protected sidecar reattached webhook without replay',
        'passed',
      )
    } finally {
      await restored.runtime.close()
    }
  })

  await harness.step('restore-missing-sidecar', 'restore', async () => {
    if (finalManifest === undefined || expectedHistoryArtifact === undefined) {
      throw new BlockedError('published full generation is unavailable')
    }
    const baseline = sink.requests.length
    const restored = await restoreHome('missing', paths.restoreMissingHome)
    try {
      const summary = await inspectRestored(
        'missing',
        restored,
        'missing',
        baseline,
        finalManifest,
        expectedHistoryArtifact,
      )
      harness.state.restores.push(summary)
      harness.setDetails('restore-missing-sidecar', {
        ...summary,
        webhookDisabledWithoutSidecar: true,
        deliveryAttempted: false,
        countsVerified: true,
        embeddingsVerified: true,
        checksumsVerified: true,
      })
      harness.timelineEvent(
        'restore',
        'restore without sidecar left webhook disabled with no delivery attempt',
        'passed',
      )
    } finally {
      await restored.runtime.close()
    }
  })

  await harness.step('restore-restart-idempotent', 'restore', async () => {
    if (
      finalManifest === undefined ||
      expectedHistoryArtifact === undefined ||
      mainClient === undefined
    ) {
      throw new BlockedError('published full generation is unavailable')
    }
    const baseline = sink.requests.length
    const restarted = await restoreHome('restart', paths.restoreMatchHome)
    try {
      const restartSummary = await inspectRestored(
        'restart',
        restarted,
        'matching',
        baseline,
        finalManifest,
        expectedHistoryArtifact,
      )
      harness.state.restores.push(restartSummary)
      const restoredClient = new HindsightClient(restarted.port)
      const transfer = new plugin.TransferClient({ apiUrl: restoredClient.baseUrl })
      const exported = await transfer.exportFullBank(bankId)
      const entries = new Map(plugin.unpackArchive(exported.zip))
      const expectedOperationIds = new Set(
        expectedHistoryArtifact.entries.map((entry) => entry.operationId),
      )
      const secondOpsBytes = entries.get('data/async_operations.json')
      if (secondOpsBytes !== undefined) {
        const secondOps = parseRecordArray(secondOpsBytes).filter(
          (row) =>
            !(
              row.operation_type === 'export_bank' &&
              typeof row.operation_id === 'string' &&
              !expectedOperationIds.has(row.operation_id)
            ),
        )
        entries.set(
          'data/async_operations.json',
          new TextEncoder().encode(JSON.stringify(secondOps)),
        )
      }
      const sanitized = await plugin.sanitizeTransferBackup({
        entries,
        bankId,
        clusterId,
        sidecar,
        existingOperationHistory: expectedHistoryArtifact,
      })
      const secondBuild = plugin.buildGeneration({
        banks: [{ bankId, sanitized }],
        writerNodeId: 'acceptance-writer',
        writerGeneration: 2,
        parent: finalManifest.snapshot,
        mutationCount: 2,
        createdAt: nowIso(),
        existingOperationHistory: expectedHistoryArtifact,
      })
      const registry = (await sidecar.readPayload()).redactionRegistry
      plugin.validateGenerationForPublication(secondBuild.files, { sentinels: registry })
      const secondIds = secondBuild.operationHistory.entries
        .map((entry) => `${entry.operationId}:${entry.status}`)
        .sort()
        .join(',')
      const expectedIds = expectedHistoryArtifact.entries
        .map((entry) => `${entry.operationId}:${entry.status}`)
        .sort()
        .join(',')
      if (secondIds !== expectedIds) {
        throw new Error('second export/restore history entries drifted or duplicated')
      }
      if (secondBuild.manifest.operationHistory.count !== expectedHistoryArtifact.entries.length) {
        throw new Error('second generation history artifact count does not match the original')
      }
      if (
        [...secondBuild.files.values()].some((bytes) => containsSentinel(bytes, sentinelValues))
      ) {
        throw new Error('second generated archive contains a webhook sentinel')
      }
      const secondWriterRepo = join(paths.restoreMatchHome, 'second-writer.git')
      const secondStateDir = join(paths.restoreMatchHome, 'second-publish-state')
      gitReposToScan.push(secondWriterRepo)
      const secondPublisher = new plugin.GenerationPublisher({
        repoDir: secondWriterRepo,
        stateDir: secondStateDir,
        remote,
        branch,
        readSentinels: async () => (await sidecar.readPayload()).redactionRegistry,
      })
      const secondPublished = await secondPublisher.publish(secondBuild)
      if (secondPublished.status !== 'published' || secondPublished.commit === undefined) {
        throw new Error(
          `second generation publication did not publish: ${secondPublished.status}${secondPublished.reason === undefined ? '' : ` (${secondPublished.reason})`}`,
        )
      }
      const secondSummary = generationSummaryFromBuild(
        'second-export',
        secondBuild,
        secondPublished.commit,
        true,
      )
      harness.state.generations.push(secondSummary)
      buildFilesToScan.push(secondBuild.files)
      const idempotentBaseline = sink.requests.length
      const idempotent = await restoreHome('idempotent', paths.restoreIdempotentHome)
      try {
        const idempotentSummary = await inspectRestored(
          'idempotent',
          idempotent,
          'matching',
          idempotentBaseline,
          secondBuild.manifest,
          expectedHistoryArtifact,
        )
        harness.state.restores.push(idempotentSummary)
        harness.setDetails('restore-restart-idempotent', {
          restartHistoryEntries: restartSummary.historyEntries,
          secondExportGenerationId: secondBuild.manifest.snapshot.generationId,
          secondExportCommit: secondPublished.commit,
          secondExportHistoryStatusCounts: secondSummary.operationHistoryStatusCounts,
          idempotentHistoryEntries: idempotentSummary.historyEntries,
          duplicateHistoryEntries: 0,
          historicalDeliveryStarted: false,
          countsVerified: true,
          embeddingsVerified: true,
          checksumsVerified: true,
        })
        harness.timelineEvent(
          'restore',
          'process restart and repeated export/restore preserved history without duplicates',
          'passed',
        )
      } finally {
        await idempotent.runtime.close()
      }
    } finally {
      await restarted.runtime.close()
    }
  })

  await harness.step('conflict-merge', 'merge', async () => {
    const client = mainClient
    if (client === undefined) throw new BlockedError('Hindsight runtime is unavailable')
    const ancestorBank = 'merge-ancestor'
    const winnerBank = 'merge-winner'
    const loserBank = 'merge-loser'
    for (const id of [ancestorBank, winnerBank, loserBank]) {
      await client.createBank(id, {
        name: `Acceptance ${id}`,
        mission: 'Acceptance unique-document conflict merge bank',
      })
    }
    const retainDocs = async (
      bank: string,
      docs: ReadonlyArray<{ readonly id: string; readonly content: string }>,
    ): Promise<void> => {
      await client.retain(
        bank,
        docs.map((doc) => ({
          content: doc.content,
          document_id: doc.id,
          context: 'acceptance conflict merge',
        })),
      )
    }
    await retainDocs(ancestorBank, [
      { id: 'doc-shared', content: `ancestor shared memory ${nonce}` },
      { id: 'doc-deleted-by-winner', content: `ancestor deleted memory ${nonce}` },
    ])
    await retainDocs(winnerBank, [
      { id: 'doc-shared', content: `winner shared memory ${nonce}` },
      { id: 'doc-winner', content: `winner unique memory ${nonce}` },
    ])
    await retainDocs(loserBank, [
      { id: 'doc-new', content: `loser new unique memory ${nonce}` },
      { id: 'doc-shared', content: `loser conflicting memory ${nonce}` },
      { id: 'doc-winner', content: `loser copy of winner memory ${nonce}` },
      { id: 'doc-deleted-by-winner', content: `loser stale deleted memory ${nonce}` },
    ])
    const transfer = new plugin.TransferClient({ apiUrl: client.baseUrl })
    const exportEntries = async (bank: string): Promise<ReadonlyMap<string, Uint8Array>> =>
      plugin.unpackArchive((await transfer.exportFullBank(bank)).zip)
    const ancestorEntries = await exportEntries(ancestorBank)
    const winnerEntries = await exportEntries(winnerBank)
    const loserEntries = new Map(await exportEntries(loserBank))
    assertDocumentIds('ancestor', ancestorEntries, ['doc-shared', 'doc-deleted-by-winner'])
    const winnerBefore = assertDocumentIds(
      'winner',
      winnerEntries,
      ['doc-shared', 'doc-winner'],
      ['doc-deleted-by-winner', 'doc-new', 'doc-loser-deleted'],
    )
    assertDocumentIds('loser', loserEntries, [
      'doc-new',
      'doc-shared',
      'doc-winner',
      'doc-deleted-by-winner',
    ])
    const encoder = new TextEncoder()
    let deletedIndex = 0
    while (loserEntries.has(`documents/${String(deletedIndex).padStart(6, '0')}.json`)) {
      deletedIndex += 1
    }
    loserEntries.set(
      `documents/${String(deletedIndex).padStart(6, '0')}.json`,
      encoder.encode(
        JSON.stringify({
          id: 'doc-loser-deleted',
          original_text: `loser deleted memory ${nonce}`,
          deleted: true,
        }),
      ),
    )
    const loserMarker = `acceptance-loser-only-${nonce}`
    loserEntries.set(
      'knowledge_pages.json',
      encoder.encode(
        JSON.stringify([{ id: 'loser-page', name: loserMarker, content: loserMarker }]),
      ),
    )
    loserEntries.set(
      'mental_models.json',
      encoder.encode(JSON.stringify([{ id: 'loser-model', name: loserMarker }])),
    )
    loserEntries.set(
      'banks.json',
      encoder.encode(
        JSON.stringify([
          { bank_id: winnerBank, name: loserMarker, config: { marker: loserMarker } },
        ]),
      ),
    )
    const mergeQuarantine = join(paths.ownedRoot, 'merge-quarantine')
    const mergeResult = await plugin.reconcileConflictMerge({
      bankId: winnerBank,
      loser: loserEntries,
      winner: winnerEntries,
      commonAncestor: ancestorEntries,
      api: plugin.createHttpDocumentMergeApi(client.baseUrl),
      quarantineDir: mergeQuarantine,
      generationId: 'acceptance-merge',
      log: (line) => harness.timelineEvent('merge', 'conflict merge report', 'info', line),
    })
    if (mergeResult.status !== 'merged') {
      throw new Error(
        `conflict merge did not merge: ${mergeResult.status}${mergeResult.error === undefined ? '' : ` (${mergeResult.error})`}`,
      )
    }
    if (
      mergeResult.documentIds.length !== 1 ||
      mergeResult.documentIds[0] !== 'doc-new' ||
      mergeResult.importedDocuments < 1 ||
      mergeResult.manualQueueRequired !== false
    ) {
      throw new Error('conflict merge did not import exactly the provably new losing document')
    }
    if (
      mergeResult.skipped.inCommonAncestor !== 2 ||
      mergeResult.skipped.inWinner !== 1 ||
      mergeResult.skipped.deleted !== 1 ||
      mergeResult.skipped.invalid !== 0
    ) {
      throw new Error('conflict merge skip counts do not match winner conflict and deletion rules')
    }
    if (mergeResult.retainedLoserArchive === undefined) {
      throw new Error('conflict merge did not retain the sanitized losing archive')
    }
    const retainedLoserPath = mergeResult.retainedLoserArchive
    if (!existsSync(retainedLoserPath)) throw new Error('retained losing archive is missing')
    const retainedEntries = plugin.unpackArchive(readFileSync(retainedLoserPath))
    if (retainedEntries.has('webhooks.json')) {
      throw new Error('retained losing archive contains webhook rows')
    }
    for (const bytes of retainedEntries.values()) {
      if (containsSentinel(bytes, sentinelValues)) {
        throw new Error('retained losing archive contains a webhook sentinel')
      }
    }
    const winnerAfterEntries = await exportEntries(winnerBank)
    const winnerAfter = assertDocumentIds(
      'winner after merge',
      winnerAfterEntries,
      ['doc-shared', 'doc-winner', 'doc-new'],
      ['doc-deleted-by-winner', 'doc-loser-deleted'],
    )
    const sharedBefore = winnerBefore.get('doc-shared')
    const sharedAfter = winnerAfter.get('doc-shared')
    if (
      sharedBefore === undefined ||
      sharedAfter === undefined ||
      JSON.stringify(sharedBefore) !== JSON.stringify(sharedAfter)
    ) {
      throw new Error('conflict merge changed the winner conflicting document')
    }
    for (const bytes of winnerAfterEntries.values()) {
      if (containsSentinel(bytes, sentinelValues)) {
        throw new Error('winner archive after merge contains a webhook sentinel')
      }
      if (new TextDecoder().decode(bytes).includes(loserMarker)) {
        throw new Error('conflict merge imported loser-only pages, models or configuration')
      }
    }
    const winnerRecall = await client.recallText(winnerBank, 'winner unique memory')
    if (winnerRecall.length === 0) {
      throw new Error('winner bank stopped serving memory after conflict merge')
    }
    harness.state.merge = {
      status: mergeResult.status,
      documentIds: [...mergeResult.documentIds],
      skipped: { ...mergeResult.skipped },
      importedDocuments: mergeResult.importedDocuments,
      loserArchiveRetained: true,
      winnerConflictPreserved: true,
      winnerDeletionNotResurrected: true,
      loserMarkersNotImported: true,
      manualQueueRequired: false,
      servingAfterMerge: true,
    }
    harness.setDetails('conflict-merge', {
      status: mergeResult.status,
      documentIds: [...mergeResult.documentIds],
      skipped: { ...mergeResult.skipped },
      importedDocuments: mergeResult.importedDocuments,
      loserArchiveRetained: true,
      winnerConflictPreserved: true,
      winnerDeletionNotResurrected: true,
      loserMarkersNotImported: true,
      manualQueueRequired: false,
      servingAfterMerge: true,
    })
    harness.timelineEvent(
      'merge',
      'unique-document merge kept winner rules and retained the sanitized loser archive',
      'passed',
    )
  })

  await harness.step('settings-owner-flow', 'settings', async () => {
    const settingsRoot = join(paths.ownedRoot, 'settings-flow')
    const settingsRuntimeRoot = join(settingsRoot, 'hindsight-runtime')
    runtimeRoots.push(settingsRuntimeRoot)
    const settingsStateDir = join(settingsRoot, 'cluster-state')
    const settingsMirrorRepo = join(settingsRoot, 'mirror.git')
    gitReposToScan.push(settingsMirrorRepo)
    const settingsWriterRepo = join(settingsRoot, 'writer.git')
    gitReposToScan.push(settingsWriterRepo)
    const settingsSidecarPath = join(settingsRoot, 'settings-sidecar-credentials.yaml')
    protectedCredentialFiles.add(canonicalPath(settingsSidecarPath))
    const settingsSidecarStore = new DshCredentialFileStore(settingsSidecarPath)
    const currentProtectedPayload = JSON.parse(
      JSON.stringify(await sidecar.readPayload()),
    ) as Record<string, unknown>
    await settingsSidecarStore.modifyRecord(plugin.WEBHOOK_DELIVERY_RECORD_KEY, async () => ({
      kind: 'grant',
      payload: currentProtectedPayload,
    }))
    const settingsSidecar = new plugin.WebhookDeliverySidecar(
      settingsSidecarStore as unknown as WebhookCredentialStoreLike,
    )
    const settingsPort = await freePort()
    const settingsRuntime = new plugin.HostHindsightActivationRuntime({
      rootDir: settingsRuntimeRoot,
      stateDir: settingsStateDir,
      port: settingsPort,
      runtimeDirectory: runtimeInfo.directory,
      env: buildServerEnv(pre, paths),
    })
    harness.cleanups.push(() => settingsRuntime.close())
    const workflowCredentialPath = join(settingsRoot, 'workflow-credentials.yaml')
    protectedCredentialFiles.add(canonicalPath(workflowCredentialPath))
    const workflowCredentialStore = new DshCredentialFileStore(workflowCredentialPath)
    const settingsMirror = new plugin.FollowerMirror({
      repoDir: settingsMirrorRepo,
      remote,
      branch,
    })
    const settingsPublisher = new plugin.GenerationPublisher({
      repoDir: settingsWriterRepo,
      stateDir: join(settingsRoot, 'publish-state'),
      remote,
      branch,
      readSentinels: async () => (await settingsSidecar.readPayload()).redactionRegistry,
    })
    const logs: string[] = []
    const bootstrapService = new plugin.HindsightBootstrapService({
      clusterId,
      nodeId: 'acceptance-node',
      writerGeneration: 1,
      stateDir: settingsStateDir,
      mirror: settingsMirror,
      runtime: settingsRuntime,
      sidecar: settingsSidecar,
      publisher: settingsPublisher,
      webhookApi: plugin.createHttpHindsightWebhookApi(settingsRuntime.apiUrl),
      authorized: () => true,
      trigger: 'owner-explicit',
      requiredReadiness: () => ({
        llm: llmKey !== undefined,
        git: true,
        repository: true,
        runtime: true,
      }),
      log: (line) => {
        logs.push(redactor.redact(line))
      },
    })
    let clusterRevision = 0
    let clusterEntry:
      | {
          namespace: string
          schemaVersion: number
          value: unknown
          revision: number
          updatedAt: number
          updatedBy: string
          proofId: string
        }
      | undefined
    const clusterPort = {
      status: () => ({
        configured: true,
        clusterId,
        nodeId: 'acceptance-node',
      }),
      getPluginSettings: <T = unknown>(namespace: string) => {
        if (clusterEntry === undefined || clusterEntry.namespace !== namespace) return undefined
        return clusterEntry as unknown as {
          namespace: string
          schemaVersion: number
          value: T
          revision: number
          updatedAt: number
          updatedBy: string
          proofId: string
        }
      },
      setPluginSettings: async (input: {
        readonly namespace: string
        readonly schemaVersion: number
        readonly value: unknown
        readonly expectedRevision: number
        readonly proof: unknown
      }) => {
        if (input.expectedRevision !== clusterRevision) {
          throw Object.assign(new Error('settings revision conflict'), { code: 'conflict' })
        }
        clusterRevision += 1
        clusterEntry = {
          namespace: input.namespace,
          schemaVersion: input.schemaVersion,
          value: input.value,
          revision: clusterRevision,
          updatedAt: Date.now(),
          updatedBy: 'acceptance-node',
          proofId: `proof-${String(clusterRevision)}`,
        }
        return clusterEntry
      },
    }
    const settingsStore = new plugin.HindsightSettingsStore({
      statePath: join(settingsRoot, 'settings.json'),
      cluster: clusterPort,
      ownerCheck: (input) => input.proof !== undefined && input.proof !== null,
    })
    const credentialsPort = {
      status: async (kind: 'llm' | 'git') => {
        if (kind === 'llm') {
          return {
            configured: workflowCredentialStore.getRef('HINDSIGHT_API_LLM_API_KEY') !== undefined,
            writable: true,
          }
        }
        return {
          configured:
            (await workflowCredentialStore.readRecord('dsh-studio-hindsight/git-access-token')) !==
            undefined,
          writable: true,
        }
      },
      write: async (kind: 'llm' | 'git', value: string) => {
        if (kind === 'llm') {
          workflowCredentialStore.setRef('HINDSIGHT_API_LLM_API_KEY', value)
          return
        }
        await workflowCredentialStore.modifyRecord(
          'dsh-studio-hindsight/git-access-token',
          async () => ({ kind: 'api-key', key: value }),
        )
      },
    }
    let statusSnapshot: {
      state: 'first-run' | 'ready'
      ready: boolean
      health: 'healthy' | 'unavailable'
      writer?: {
        readonly nodeId: string
        readonly generation: number
        readonly ownershipMode: 'normal'
      }
    } = { state: 'first-run', ready: false, health: 'unavailable' }
    const ownerVerificationModule = (await import(
      pathToFileURL(
        join(rootDir, 'packages', 'plugin-remote-agents', 'lib', 'owner-verification.js'),
      ).href
    )) as {
      OwnerVerificationService: new (options: {
        readonly origin?: string
        readonly rpId?: string
        readonly requestTtlMs?: number
      }) => {
        readonly origin: string
        readonly rpId: string
        start(): Promise<{ state: string; error?: { message?: string } }>
        stop(): Promise<void>
        beginRegistration(input?: { readonly label?: string }): {
          readonly requestId: string
          readonly url: string
          readonly expiresAt: number
        }
        getRequest(requestId: string):
          | {
              readonly state: 'pending' | 'completed' | 'failed'
              readonly registration?: {
                readonly credentialId: string
                readonly publicKey: string
                readonly rpId: string
                readonly origin: string
                readonly userVerified: boolean
                readonly label?: string
              }
              readonly error?: { readonly code?: string; readonly message?: string }
            }
          | undefined
      }
    }
    const ownerApprovalModule = (await import(
      pathToFileURL(
        join(rootDir, 'packages', 'plugin-remote-agents', 'lib', 'owner-approval-broker.js'),
      ).href
    )) as {
      OwnerApprovalBroker: new (options: {
        readonly verification: unknown
        readonly owners: () => {
          readonly clusterId?: string
          readonly owners: readonly {
            readonly credentialId: string
            readonly publicKey: string
            readonly rpId: string
            readonly origin: string
            readonly label?: string
            readonly addedAt: number
          }[]
        }
        readonly openBrowser?: (url: string, requestId: string) => void
        readonly ttlMs?: number
      }) => HindsightOwnerApprovalPort
    }
    const ownerVerificationPort = await freePort()
    const verification = new ownerVerificationModule.OwnerVerificationService({
      origin: `http://localhost:${String(ownerVerificationPort)}`,
      rpId: 'localhost',
      requestTtlMs: 180_000,
    })
    const verificationStatus = await verification.start()
    if (verificationStatus.state !== 'running') {
      throw new BlockedError(
        `owner WebAuthn verification service could not start: ${verificationStatus.error?.message ?? verificationStatus.state}`,
      )
    }
    harness.cleanups.push(() => verification.stop())
    const registrationHandle = verification.beginRegistration({ label: 'acceptance-owner' })
    openOwnerCeremonyPage(
      registrationHandle.url,
      'enroll this PC as the acceptance owner authenticator',
    )
    let ownerDevice:
      | {
          readonly credentialId: string
          readonly publicKey: string
          readonly rpId: string
          readonly origin: string
          readonly label: string
          readonly addedAt: number
        }
      | undefined
    while (ownerDevice === undefined) {
      const view = verification.getRequest(registrationHandle.requestId)
      if (view?.state === 'failed') {
        throw new BlockedError(
          `owner WebAuthn registration failed: ${view.error?.message ?? view.error?.code ?? 'unknown error'}`,
        )
      }
      if (view?.state === 'completed') {
        const registration = view.registration
        if (
          registration === undefined ||
          registration.userVerified !== true ||
          registration.rpId !== verification.rpId ||
          registration.origin !== verification.origin
        ) {
          throw new Error(
            'owner WebAuthn registration returned incomplete or unverified device evidence',
          )
        }
        ownerDevice = {
          credentialId: registration.credentialId,
          publicKey: registration.publicKey,
          rpId: registration.rpId,
          origin: registration.origin,
          label: registration.label ?? 'acceptance-owner',
          addedAt: Date.now(),
        }
        break
      }
      if (Date.now() >= registrationHandle.expiresAt) {
        throw new BlockedError(
          'owner WebAuthn registration ceremony was not completed before expiry',
        )
      }
      await sleep(500)
    }
    if (ownerDevice === undefined) {
      throw new Error('owner WebAuthn registration produced no device')
    }
    const ownerDeviceRecord = ownerDevice
    const broker = new ownerApprovalModule.OwnerApprovalBroker({
      verification,
      owners: () => ({ clusterId, owners: [ownerDeviceRecord] }),
      ttlMs: 180_000,
    })
    let initializeCalls = 0
    let bootstrapResult:
      | Awaited<ReturnType<InstanceType<PluginLib['HindsightBootstrapService']>['bootstrap']>>
      | undefined
    const workflow = new plugin.HindsightSettingsWorkflow({
      authority: { standalone: false, isOwner: () => true },
      targetNodeId: 'acceptance-node',
      clusterId,
      settingsStore,
      credentials: credentialsPort,
      ownerApprovals: broker,
      statusSource: { status: () => statusSnapshot, verifyRepository: async () => ({ ok: true }) },
      initializeMemory: async () => {
        initializeCalls += 1
        const result = await bootstrapService.bootstrap()
        bootstrapResult = result
        return result
      },
      log: (line) => {
        logs.push(redactor.redact(line))
      },
    })
    harness.state.limitations.push(
      'settings-owner-flow uses the production Hindsight Settings routes and workflow, OwnerApprovalBroker and OwnerVerificationService in-process with an isolated temporary credential file and in-memory cluster settings port; real Remote Agents Raft settings replication, secret delivery and owner trust are exercised by two-voter-failover-return, and the DSH credential store is represented by the same file-backed acceptance adapter.',
    )
    try {
      const settingsRoutes = new plugin.HindsightSettingsRoutes({
        workflow,
        log: (line) => {
          logs.push(redactor.redact(line))
        },
      })
      const ownerApprovalOperations: string[] = []
      const credentialModes: string[] = []
      let assertionsApproved = 0
      const routeBody = async (
        method: string,
        url: string,
        body?: Record<string, unknown>,
      ): Promise<Record<string, unknown>> => {
        const response = await settingsRoutes.handle({
          method,
          url,
          ...(body === undefined ? {} : { body }),
          authenticated: true,
          sameOrigin: true,
        })
        const parsed = record(response.body)
        if (response.status !== 200 || parsed.ok !== true) {
          const error = record(parsed.error)
          throw new Error(
            `settings route ${method} ${url.split('?')[0] ?? url} returned ${String(response.status)}${typeof error.code === 'string' ? ` (${error.code})` : ''}`,
          )
        }
        return parsed
      }
      const waitForOwnerApproval = async (
        requestId: string,
        action: string,
        expiresAt: number,
      ): Promise<void> => {
        for (;;) {
          const status = await routeBody(
            'GET',
            `${plugin.HINDSIGHT_ROUTES.ownerStatus}?requestId=${encodeURIComponent(requestId)}`,
          )
          if (status.state === 'approved') {
            assertionsApproved += 1
            return
          }
          if (status.state !== 'pending') {
            const error = record(status.error)
            throw new BlockedError(
              `owner WebAuthn ceremony for ${action} ended as ${String(status.state)}${typeof error.message === 'string' ? `: ${error.message}` : ''}`,
            )
          }
          if (Date.now() >= expiresAt) {
            throw new BlockedError(
              `owner WebAuthn ceremony for ${action} was not completed before expiry`,
            )
          }
          await sleep(500)
        }
      }
      const beginOwnerApproval = async (
        input: Record<string, unknown>,
        prompt: string,
      ): Promise<{
        readonly requestId: string
        readonly operation: unknown
      }> => {
        const handle = await routeBody('POST', plugin.HINDSIGHT_ROUTES.ownerBegin, input)
        const requestId = handle.requestId
        const action = handle.action
        const expiresAt = handle.expiresAt
        const url = handle.url
        if (
          typeof requestId !== 'string' ||
          typeof action !== 'string' ||
          typeof expiresAt !== 'number' ||
          typeof url !== 'string'
        ) {
          throw new Error('owner approval route returned an incomplete approval handle')
        }
        ownerApprovalOperations.push(action)
        openOwnerCeremonyPage(url, prompt)
        await waitForOwnerApproval(requestId, action, expiresAt)
        return { requestId, operation: handle.operation }
      }
      const firstStatus = await workflow.getStatus()
      if (
        firstStatus.state !== 'first-run' ||
        firstStatus.policy !== 'cluster' ||
        firstStatus.ready !== false ||
        firstStatus.readOnly !== false ||
        firstStatus.settingsInitialized !== false
      ) {
        throw new Error(
          'Settings first-run status is not the initial owner-confirmed cluster state',
        )
      }
      const baseSettings = settingsStore.get().settings
      const initialSettings: HindsightSettingsV1 = {
        ...baseSettings,
        remote: { url: remote, branch },
        backup: { scheduleMinutes: 15 },
      }
      const invalidToken = `acceptance-invalid-${nonce}`
      redactor.add(invalidToken)
      const invalidUrl = `https://owner:${invalidToken}@example.com/repo.git?token=${invalidToken}`
      const invalidVerify = await settingsRoutes.handle({
        method: 'POST',
        url: plugin.HINDSIGHT_ROUTES.verifyRepository,
        body: { url: invalidUrl, branch },
        authenticated: true,
        sameOrigin: true,
      })
      if (
        invalidVerify.status !== 400 ||
        record(record(invalidVerify.body).error).code !== 'invalid-request'
      ) {
        throw new Error('Settings validation accepted a credential-bearing remote URL')
      }
      const invalidOwnerRequests = ownerApprovalOperations.length
      const invalidBegin = await settingsRoutes.handle({
        method: 'POST',
        url: plugin.HINDSIGHT_ROUTES.ownerBegin,
        body: {
          operation: 'initialize',
          settings: { ...initialSettings, remote: { url: invalidUrl, branch } },
          expectedRevision: 0,
        },
        authenticated: true,
        sameOrigin: true,
      })
      if (
        invalidBegin.status !== 400 ||
        record(record(invalidBegin.body).error).code !== 'invalid-request' ||
        ownerApprovalOperations.length !== invalidOwnerRequests
      ) {
        throw new Error('invalid Settings input reached the owner approval broker')
      }
      const initHandle = await beginOwnerApproval(
        {
          operation: 'initialize',
          settings: initialSettings,
          expectedRevision: 0,
        },
        'initialize Hindsight cluster memory',
      )
      if (initHandle.operation !== 'initialize') {
        throw new Error('Settings initialize approval has the wrong operation')
      }
      const initResult = await routeBody('POST', plugin.HINDSIGHT_ROUTES.initialize, {
        requestId: initHandle.requestId,
      })
      if (
        initResult.status !== 'ready' ||
        initResult.restored !== true ||
        initializeCalls !== 1 ||
        bootstrapResult?.status !== 'ready' ||
        bootstrapResult.restored !== true
      ) {
        throw new Error('owner-confirmed Settings initialization did not complete a real restore')
      }
      await settingsRuntime.close()
      statusSnapshot = {
        state: 'ready',
        ready: true,
        health: 'healthy',
        writer: { nodeId: 'acceptance-node', generation: 1, ownershipMode: 'normal' },
      }
      const readyStatus = await workflow.getStatus()
      if (
        readyStatus.state !== 'ready' ||
        readyStatus.ready !== true ||
        readyStatus.settingsRevision !== 1 ||
        readyStatus.settings.remote.url !== remote ||
        readyStatus.settings.remote.branch !== branch ||
        readyStatus.settings.backup.scheduleMinutes !== 15
      ) {
        throw new Error('Settings status did not reflect the owner-confirmed initialization')
      }
      const gitToken = `acceptance-git-token-${nonce}`
      redactor.add(gitToken)
      const llmHandle = await beginOwnerApproval(
        {
          operation: 'credential.write',
          credentialKind: 'llm',
          credentialMode: 'set',
          revision: 1,
        },
        'save the Hindsight LLM API key',
      )
      credentialModes.push('set')
      const llmSaved = await routeBody('POST', plugin.HINDSIGHT_ROUTES.credentials, {
        requestId: llmHandle.requestId,
        kind: 'llm',
        value: llmKey,
      })
      if (llmSaved.status !== 'saved') {
        throw new Error('owner-confirmed LLM credential write failed')
      }
      if (workflowCredentialStore.getRef('HINDSIGHT_API_LLM_API_KEY') !== llmKey) {
        throw new Error('LLM credential was not stored in the protected credential store')
      }
      const gitHandle = await beginOwnerApproval(
        {
          operation: 'credential.write',
          credentialKind: 'git',
          credentialMode: 'set',
          revision: 1,
        },
        'save the Hindsight Git access token',
      )
      credentialModes.push('set')
      const gitSaved = await routeBody('POST', plugin.HINDSIGHT_ROUTES.credentials, {
        requestId: gitHandle.requestId,
        kind: 'git',
        value: gitToken,
      })
      if (gitSaved.status !== 'saved') {
        throw new Error('owner-confirmed Git credential write failed')
      }
      const gitRecord = await workflowCredentialStore.readRecord(
        'dsh-studio-hindsight/git-access-token',
      )
      if (gitRecord === undefined || gitRecord.key !== gitToken) {
        throw new Error('Git credential was not stored in the protected credential store')
      }
      const replaceHandle = await beginOwnerApproval(
        {
          operation: 'credential.write',
          credentialKind: 'llm',
          credentialMode: 'replace',
          revision: 1,
        },
        'replace the Hindsight LLM API key',
      )
      credentialModes.push('replace')
      const replaced = await routeBody('POST', plugin.HINDSIGHT_ROUTES.credentials, {
        requestId: replaceHandle.requestId,
        kind: 'llm',
        value: llmKey,
      })
      if (replaced.status !== 'saved') {
        throw new Error('owner-confirmed LLM credential replacement failed')
      }
      const credentialStatus = await workflow.getCredentialStatus()
      if (!credentialStatus.llm.configured || !credentialStatus.git.configured) {
        throw new Error('Settings credential status does not report the stored credentials')
      }
      const updatedSettings: HindsightSettingsV1 = {
        ...initialSettings,
        backup: { scheduleMinutes: 60 },
      }
      const saveHandle = await beginOwnerApproval(
        {
          operation: 'settings.save',
          settings: updatedSettings,
          expectedRevision: 1,
        },
        'save the Hindsight backup schedule',
      )
      const saved = await routeBody('POST', plugin.HINDSIGHT_ROUTES.settings, {
        requestId: saveHandle.requestId,
      })
      if (saved.status !== 'saved' || saved.revision !== 2) {
        throw new Error(
          'owner-confirmed Settings reconfiguration was not saved at the next revision',
        )
      }
      const reconfigured = await workflow.getStatus()
      if (
        reconfigured.settings.backup.scheduleMinutes !== 60 ||
        reconfigured.settingsRevision !== 2 ||
        reconfigured.ready !== true
      ) {
        throw new Error('Settings status did not reflect the confirmed reconfiguration')
      }
      const staleBegin = await settingsRoutes.handle({
        method: 'POST',
        url: plugin.HINDSIGHT_ROUTES.ownerBegin,
        body: {
          operation: 'settings.save',
          settings: initialSettings,
          expectedRevision: 1,
        },
        authenticated: true,
        sameOrigin: true,
      })
      if (staleBegin.status !== 409 || record(record(staleBegin.body).error).code !== 'conflict') {
        throw new Error('Settings accepted a stale expected revision')
      }
      const statusText = JSON.stringify(await workflow.getStatus())
      const logText = logs.join('\n')
      for (const value of [llmKey, gitToken, invalidToken, ...sentinelValues]) {
        if (value !== '' && (statusText.includes(value) || logText.includes(value))) {
          throw new Error('Settings status or log contains a credential or webhook sentinel')
        }
      }
      const ownerCeremony = {
        kind: 'interactive-webauthn' as const,
        registration: 'completed' as const,
        verification: 'owner-approval-broker' as const,
        assertionsApproved,
        operations: [...new Set(ownerApprovalOperations)],
      }
      if (!isHindsightOwnerCeremonyEvidence(ownerCeremony)) {
        throw new Error(
          'owner WebAuthn ceremony evidence does not cover the required approval operations',
        )
      }
      harness.setDetails('settings-owner-flow', {
        firstRun: true,
        policy: 'cluster',
        ownerApprovalOperations,
        credentialModes,
        ownerCeremony,
        initialized: true,
        restored: true,
        credentialsConfigured: { llm: true, git: true },
        reconfigured: true,
        settingsRevision: 2,
        staleRevisionRejected: true,
        invalidRemoteRejected: true,
        secretsAbsentFromStatusAndLogs: true,
        bootstrapGenerationId: bootstrapResult?.generationId ?? '',
      })
      harness.timelineEvent(
        'settings',
        'owner-confirmed Settings first-run, credentials and reconfiguration succeeded',
        'passed',
      )
    } finally {
      await settingsRuntime.close()
      await verification.stop()
    }
  })

  await harness.step('two-voter-failover-return', 'failover', async () => {
    if (mainRuntimeSupervisor !== undefined) {
      await mainRuntimeSupervisor.stop()
      mainRuntimeSupervisor = undefined
      await waitForAsync(async () => !(await canConnect('127.0.0.1', 5434)), 10_000, 250)
    }
    const specs = pre.clusterPcs.map((entry) => parseAcceptancePeerSpec(entry))
    if (specs.some((spec) => spec === undefined) || specs.length !== 2) {
      throw new BlockedError(
        'two-voter failover requires exactly two --cluster-pcs entries: <local-id>,<peer-id>=<host>:<port>',
      )
    }
    const localSpec = specs[0]
    const peerSpec = specs[1]
    if (localSpec === undefined || peerSpec === undefined) {
      throw new BlockedError('two distinct cluster PCs are required')
    }
    if (peerSpec.host === undefined || peerSpec.port === undefined) {
      throw new BlockedError(
        'the second --cluster-pcs entry needs an authenticated peer operator endpoint',
      )
    }
    const localId = localSpec.id
    const peerId = peerSpec.id
    const peerHost = peerSpec.host
    const peerPort = peerSpec.port
    const operatorKey = deriveOperatorKey(process.env[OPERATOR_KEY_ENV])
    if (operatorKey === undefined) {
      throw new BlockedError(
        `two-voter failover requires ${OPERATOR_KEY_ENV} (at least 32 characters) shared with the peer operator agent`,
      )
    }
    const localGit = gitInfo()
    if (localGit.head === null || localGit.dirty !== false) {
      throw new BlockedError('two-voter failover requires a clean committed candidate checkout')
    }
    const expectedCommit = localGit.head
    const baseChannel = await openMeshOperatorChannel({
      repoRoot: rootDir,
      key: operatorKey,
      peers: [{ id: peerId, host: peerHost, port: peerPort }],
      requestTimeoutMs: 30_000,
    })
    let remoteRequests = 0
    const countingChannel: OperatorChannel = {
      request: async <T = unknown>(
        nodeId: string,
        method: string,
        params?: unknown,
        timeoutMs?: number,
      ): Promise<T> => {
        remoteRequests += 1
        return await baseChannel.request<T>(nodeId, method, params, timeoutMs)
      },
      close: async () => await baseChannel.close(),
    }
    const operator = new OperatorController(countingChannel)
    harness.cleanups.push(async () => {
      try {
        await operator.stop(peerId)
      } catch {
        // The peer may not be prepared or reachable after a failed run.
      }
      await operator.dispose().catch(() => undefined)
    })
    const peerInfo = await operator.describe<{
      readonly nodeId: string
      readonly repoHead: string | null
      readonly repoDirty: boolean | null
      readonly clusterPort?: number
    }>(peerId)
    if (
      peerInfo.nodeId !== peerId ||
      peerInfo.repoHead !== expectedCommit ||
      peerInfo.repoDirty !== false ||
      typeof peerInfo.clusterPort !== 'number'
    ) {
      throw new BlockedError(
        'peer operator agent is not running the same clean candidate commit or did not advertise a cluster port',
      )
    }
    const peerClusterPort = peerInfo.clusterPort
    const ownerPort = await freePort()
    const ownerOrigin = `http://localhost:${String(ownerPort)}`
    const rpId = 'localhost'
    const verification = await createAcceptanceOwnerVerification({
      repoRoot: rootDir,
      origin: ownerOrigin,
      rpId,
      requestTtlMs: 180_000,
    })
    const verificationStatus = await verification.start()
    if (verificationStatus.state !== 'running') {
      throw new BlockedError(
        `owner WebAuthn verification service could not start: ${verificationStatus.error?.message ?? verificationStatus.state}`,
      )
    }
    harness.cleanups.push(() => verification.stop())
    let ownerRegistration: Awaited<ReturnType<typeof registerAcceptanceOwnerDevice>>
    try {
      ownerRegistration = await registerAcceptanceOwnerDevice({
        verification,
        label: 'acceptance-owner',
        openPage: openOwnerCeremonyPage,
      })
    } catch (error) {
      if (error instanceof OwnerCeremonyBlockedError) throw new BlockedError(error.message)
      throw error
    }
    const clusterId = `acceptance-two-voter-${nonce}`
    const networkPsk = randomBytes(32).toString('base64')
    const localClusterPort = await freePort()
    const localHost = await localAddressToward(peerHost)
    const localListenHost = localHost === '127.0.0.1' || localHost === '::1' ? localHost : '0.0.0.0'
    const absenceTimeoutMs = 45_000
    const twoVoterRoot = join(paths.ownedRoot, 'two-voter')
    const nodeAStateDir = join(twoVoterRoot, 'node-a-cluster')
    const nodeADataDir = join(twoVoterRoot, 'node-a-hindsight')
    const nodeACredentialFile = join(twoVoterRoot, 'node-a-credentials.yaml')
    protectedCredentialFiles.add(canonicalPath(nodeACredentialFile))
    mkdirSync(nodeADataDir, { recursive: true })
    const sourceRuntimeRoot =
      pre.home === undefined ? undefined : join(pre.home.path, 'hindsight', 'runtime')
    if (
      sourceRuntimeRoot !== undefined &&
      existsSync(sourceRuntimeRoot) &&
      !existsSync(join(nodeADataDir, 'runtime'))
    ) {
      try {
        cpSync(sourceRuntimeRoot, join(nodeADataDir, 'runtime'), { recursive: true })
      } catch {
        // The controller can stage its own runtime when the copy is unavailable.
      }
    }
    const [nodeAGatewayPort, nodeAHindsightPort] = await Promise.all([freePort(), freePort()])
    const memoryToken = `two-voter-memory-${randomBytes(8).toString('hex')}`
    redactor.add(memoryToken)
    const failoverProbe = {
      bankId: 'coding-agent',
      query: 'What is the two-voter acceptance memory token?',
      expectedText: memoryToken,
    }
    let nodeA: AcceptanceNodeHandle | undefined
    const launchNodeA = async (electionTimeoutMs: number): Promise<AcceptanceNodeHandle> => {
      const handle = await startAcceptanceNode({
        repoRoot: rootDir,
        nodeId: localId,
        clusterId,
        voters: [localId, peerId],
        network: {
          listenHost: localListenHost,
          listenPort: localClusterPort,
          pskKeyBase64: networkPsk,
          peers: [{ id: peerId, host: peerHost, port: peerClusterPort }],
          requestTimeoutMs: 5000,
        },
        stateDir: nodeAStateDir,
        dataDir: nodeADataDir,
        gatewayPort: nodeAGatewayPort,
        hindsightPort: nodeAHindsightPort,
        rpId,
        origin: ownerOrigin,
        ownerBootstrap: ownerRegistration,
        hasOwnerUi: true,
        ownerBroker: true,
        verification,
        credentialFile: nodeACredentialFile,
        absenceTimeoutMs,
        raft: {
          heartbeatIntervalMs: 2000,
          electionTimeoutMs,
          leaseDurationMs: 30000,
          handoffDelayMs: 0,
          rpcTimeoutMs: 30000,
        },
        probe: failoverProbe,
      })
      nodeA = handle
      return handle
    }
    const localControl: FailoverNodeControl = {
      nodeId: localId,
      async prepare() {
        if (nodeA === undefined) await launchNodeA(60000)
        if (nodeA === undefined) throw new Error('local voter did not start')
        return failoverSnapshotFromStatus(await nodeA.status())
      },
      async stop() {
        const handle = nodeA
        nodeA = undefined
        if (handle !== undefined) await handle.stop()
      },
      async start() {
        if (nodeA !== undefined) return failoverSnapshotFromStatus(await nodeA.status())
        const handle = await launchNodeA(120000)
        return failoverSnapshotFromStatus(await handle.status())
      },
      async snapshot() {
        if (nodeA === undefined) return stoppedFailoverSnapshot(localId)
        return failoverSnapshotFromStatus(await nodeA.status())
      },
    }
    harness.cleanups.push(async () => {
      const handle = nodeA
      nodeA = undefined
      if (handle !== undefined) await handle.stop().catch(() => undefined)
    })
    type PeerStatus =
      | AcceptanceNodeStatus
      | { readonly nodeId: string; readonly running?: false; readonly disposed?: boolean }
    const mapPeerStatus = (status: PeerStatus): FailoverNodeSnapshot =>
      'cluster' in status
        ? failoverSnapshotFromStatus(status)
        : stoppedFailoverSnapshot(status.nodeId)
    const peerConfig = {
      expectedCommit,
      nodeId: peerId,
      clusterId,
      voters: [localId, peerId],
      network: {
        listenHost: '0.0.0.0',
        listenPort: peerClusterPort,
        pskKeyBase64: networkPsk,
        peers: [{ id: localId, host: localHost, port: localClusterPort }],
        requestTimeoutMs: 5000,
      },
      rpId,
      origin: ownerOrigin,
      absenceTimeoutMs,
      raft: {
        heartbeatIntervalMs: 2000,
        electionTimeoutMs: 60000,
        leaseDurationMs: 30000,
        handoffDelayMs: 0,
        rpcTimeoutMs: 30000,
      },
      probe: failoverProbe,
    }
    const peerControl: FailoverNodeControl = {
      nodeId: peerId,
      async prepare() {
        return mapPeerStatus(await operator.prepare<PeerStatus>(peerId, peerConfig))
      },
      async stop() {
        await operator.stop<unknown>(peerId)
      },
      async start() {
        return mapPeerStatus(await operator.start<PeerStatus>(peerId))
      },
      async snapshot() {
        return mapPeerStatus(await operator.status<PeerStatus>(peerId))
      },
    }
    await localControl.prepare()
    await peerControl.prepare()
    const initialLeader = await waitForAsync(
      async () => {
        const [a, b] = await Promise.all([localControl.snapshot(), peerControl.snapshot()])
        return (
          a.cluster.configured &&
          a.cluster.activeLeader &&
          a.cluster.leaderId === localId &&
          a.cluster.quorum >= 2 &&
          a.cluster.currentWriter === localId &&
          b.cluster.configured &&
          b.cluster.leaderId === localId
        )
      },
      120_000,
      250,
    )
    if (!initialLeader) throw new Error('two-voter cluster did not elect the initial writer')
    const nodeAHandle = nodeA
    if (nodeAHandle === undefined) throw new Error('local voter is not running')
    const workflow = nodeAHandle.controller.workflow as unknown as InstanceType<
      PluginLib['HindsightSettingsWorkflow']
    >
    const routes = new plugin.HindsightSettingsRoutes({
      workflow,
      log: (line) => {
        void redactor.redact(line)
      },
    })
    const routeBody = async (
      method: string,
      url: string,
      body?: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const response = await routes.handle({
        method,
        url,
        ...(body === undefined ? {} : { body }),
        authenticated: true,
        sameOrigin: true,
      })
      const parsed = record(response.body)
      if (response.status !== 200 || parsed.ok !== true) {
        const error = record(parsed.error)
        throw new Error(
          `two-voter Hindsight setup route ${method} ${url.split('?')[0] ?? url} returned ${String(response.status)}${typeof error.code === 'string' ? ` (${error.code})` : ''}`,
        )
      }
      return parsed
    }
    const approveOwner = async (
      input: Record<string, unknown>,
      prompt: string,
    ): Promise<Record<string, unknown>> => {
      const handle = await routeBody('POST', plugin.HINDSIGHT_ROUTES.ownerBegin, input)
      const requestId = handle.requestId
      const url = handle.url
      const expiresAt = handle.expiresAt
      if (
        typeof requestId !== 'string' ||
        typeof url !== 'string' ||
        typeof expiresAt !== 'number'
      ) {
        throw new Error('two-voter owner approval route returned an incomplete handle')
      }
      openOwnerCeremonyPage(url, prompt)
      for (;;) {
        const status = await routeBody(
          'GET',
          `${plugin.HINDSIGHT_ROUTES.ownerStatus}?requestId=${encodeURIComponent(requestId)}`,
        )
        if (status.state === 'approved') return handle
        if (status.state !== 'pending') {
          const error = record(status.error)
          throw new BlockedError(
            `owner WebAuthn approval for ${prompt} ended as ${String(status.state)}${typeof error.message === 'string' ? `: ${error.message}` : ''}`,
          )
        }
        if (Date.now() >= expiresAt) {
          throw new BlockedError(
            `owner WebAuthn approval for ${prompt} was not completed before expiry`,
          )
        }
        await sleep(500)
      }
    }
    const firstStatus = await nodeAHandle.controller.workflow.getStatus()
    const baseSettings = record(firstStatus.settings) as unknown as HindsightSettingsV1
    const failoverBranch = `acceptance-two-voter-${nonce}`
    const initialSettings: HindsightSettingsV1 = {
      ...baseSettings,
      remote: { url: remote, branch: failoverBranch },
      backup: { scheduleMinutes: 15 },
    }
    const gitToken =
      process.env.HINDSIGHT_ACCEPT_GIT_TOKEN?.trim() || `acceptance-git-token-${nonce}`
    redactor.add(gitToken)
    const llmHandle = await approveOwner(
      { operation: 'credential.write', credentialKind: 'llm', credentialMode: 'set', revision: 0 },
      'save the Hindsight LLM API key for the two-voter cluster',
    )
    const llmSaved = await routeBody('POST', plugin.HINDSIGHT_ROUTES.credentials, {
      requestId: String(llmHandle.requestId),
      kind: 'llm',
      value: llmKey,
    })
    if (llmSaved.status !== 'saved') throw new Error('two-voter LLM credential write failed')
    const gitHandle = await approveOwner(
      { operation: 'credential.write', credentialKind: 'git', credentialMode: 'set', revision: 0 },
      'save the Hindsight Git access token for the two-voter cluster',
    )
    const gitSaved = await routeBody('POST', plugin.HINDSIGHT_ROUTES.credentials, {
      requestId: String(gitHandle.requestId),
      kind: 'git',
      value: gitToken,
    })
    if (gitSaved.status !== 'saved') throw new Error('two-voter Git credential write failed')
    const initHandle = await approveOwner(
      { operation: 'initialize', settings: initialSettings, expectedRevision: 0 },
      'initialize Hindsight cluster memory for the two-voter cluster',
    )
    const initResult = await routeBody('POST', plugin.HINDSIGHT_ROUTES.initialize, {
      requestId: String(initHandle.requestId),
    })
    if (initResult.status !== 'ready') {
      throw new Error('owner-confirmed two-voter cluster initialization did not succeed')
    }
    const writerReady = await waitForAsync(
      async () => {
        const a = await localControl.snapshot()
        return (
          a.hindsight.ready &&
          a.hindsight.health === 'healthy' &&
          a.localServing.healthy &&
          a.hindsight.writer?.nodeId === localId
        )
      },
      300_000,
      1000,
    )
    if (!writerReady) {
      throw new Error('two-voter initial writer did not become healthy after initialization')
    }
    const localClient = new HindsightClient(nodeAHindsightPort)
    await localClient.retain('coding-agent', [
      {
        content: `The two-voter acceptance memory token is ${memoryToken}. Keep it verbatim.`,
        document_id: 'two-voter-token',
        context: 'acceptance two-voter failover',
      },
    ])
    const recalledBeforeBackup = await waitForAsync(
      async () => {
        const texts = await localClient.recallText('coding-agent', failoverProbe.query)
        return texts.some((text) => text.includes(memoryToken))
      },
      180_000,
      1000,
    )
    if (!recalledBeforeBackup) {
      throw new Error('two-voter writer did not recall its retained token before publication')
    }
    const beforeBackupCommit =
      (await nodeAHandle.status()).hindsight.lastCompleteRemoteGeneration?.commit ?? null
    const backup = await workflow.runRecovery('backup-local')
    if (backup.ok !== true) {
      throw new Error(
        `two-voter local backup did not publish: ${backup.message ?? backup.code ?? 'unknown'}`,
      )
    }
    const backupPublished = await waitForAsync(
      async () => {
        const a = await localControl.snapshot()
        const commit = a.hindsight.lastCompleteRemoteGeneration?.commit ?? a.hindsight.mirrorCommit
        return a.hindsight.mirrorInSync && commit !== null && commit !== beforeBackupCommit
      },
      180_000,
      1000,
    )
    if (!backupPublished) {
      throw new Error('two-voter backup did not publish a new complete generation')
    }
    const peerSynced = await waitForAsync(
      async () => {
        const status = await operator.status<PeerStatus>(peerId)
        return (
          'cluster' in status &&
          status.hindsight.settingsInitialized &&
          status.hindsight.credentials.llm &&
          status.hindsight.credentials.git &&
          status.hindsight.writer?.nodeId === localId &&
          status.cluster.currentWriter === localId &&
          status.hindsight.mirrorInSync &&
          status.hindsight.mirrorCommit !== null
        )
      },
      180_000,
      1000,
    )
    if (!peerSynced) {
      throw new Error('second voter did not inherit settings, credentials and writer ownership')
    }
    const evidence = await runTwoVoterFailover({
      writer: localControl,
      peer: peerControl,
      absenceTimeoutMs,
      takeoverTimeoutMs: 15 * 60_000,
      returnTimeoutMs: 10 * 60_000,
      pollIntervalMs: 500,
      remoteRequests: () => remoteRequests,
      record: (event) => {
        harness.timelineEvent('failover', event.event, event.status, event.detail)
      },
    })
    const failoverState = harness.state.failover
    failoverState.status = 'passed'
    failoverState.timeline.push(
      ...evidence.timeline.map((entry) => ({
        at: entry.at,
        phase: 'failover',
        event: entry.event,
        status: entry.status as TimelineEntry['status'],
        ...(entry.detail === undefined ? {} : { detail: entry.detail }),
      })),
    )
    harness.state.limitations.push(
      'two-voter-failover-return runs two candidate processes with production RemoteAgentsHostRuntime (PSK mesh and Raft) and HindsightHostController on the local PC and the owner-started peer agent, which must already have the same clean candidate commit checked out; the DSH desktop UI is not part of this check, and the quorum-absence timeout is configured to 45 seconds for acceptance instead of the default five minutes.',
    )
    harness.setDetails('two-voter-failover-return', {
      pcCount: 2,
      implementation:
        'RemoteAgentsHostRuntime+MeshTransport+CapabilityFailoverController+HindsightHostController',
      transitions: evidence.timeline.map((entry) => entry.event),
      restoreBeforeServingVerified: true,
      yieldingVerified: true,
      crossPcRemovalAutomated: true,
      failoverEvidence: evidence,
    })
    harness.timelineEvent(
      'failover',
      'two-voter writer removal, emergency restore-before-serving and returning-node yield verified across real peer processes',
      'passed',
    )
  })

  await harness.step('sentinel-absence', 'sanitization', async () => {
    const excludedRuntimeRoots = runtimeRoots.map((root) => canonicalPath(root))
    const excludedFiles = new Set([...protectedCredentialFiles].map((file) => canonicalPath(file)))
    const isExcluded = (target: string): boolean => {
      const canon = canonicalPath(target)
      if (excludedFiles.has(canon)) return true
      return excludedRuntimeRoots.some((root) => pathInsideOrEqual(canon, root))
    }
    let scannedFiles = 0
    const scanFileBytes = (target: string, label: string): void => {
      if (!existsSync(target) || isExcluded(target)) return
      const bytes = readFileSync(target)
      scannedFiles += 1
      if (containsSentinel(bytes, sentinelValues)) {
        throw new Error(`webhook sentinel found in ${label}`)
      }
      if (target.toLowerCase().endsWith('.zip')) {
        try {
          const entries = plugin.unpackArchive(bytes)
          for (const [entryPath, entryBytes] of entries) {
            if (containsSentinel(entryBytes, sentinelValues)) {
              throw new Error(`webhook sentinel found in ${label} archive entry ${entryPath}`)
            }
          }
        } catch (error) {
          if (error instanceof Error && error.message.includes('webhook sentinel found'))
            throw error
          // Raw bytes were already scanned; an unrelated non-generation archive cannot hide a decoded hit here.
        }
      }
    }
    const scanDirectory = (directory: string, label: string): void => {
      if (!existsSync(directory)) return
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const target = join(directory, entry.name)
        if (entry.isDirectory()) {
          if (isExcluded(target)) continue
          scanDirectory(target, label)
        } else if (entry.isFile()) {
          scanFileBytes(target, label)
        }
      }
    }
    scanDirectory(paths.ownedRoot, 'state, mirror, archive, quarantine or log artifact')
    if (findSentinelInDirectory(paths.logs, sentinelValues) !== undefined) {
      throw new Error('webhook sentinel found in plugin logs')
    }
    scanDirectory(paths.logs, 'log artifact')
    scanDirectory(paths.childTmp, 'child temp artifact')
    for (const buildFiles of buildFilesToScan) {
      for (const [path, bytes] of buildFiles) {
        if (containsSentinel(bytes, sentinelValues)) {
          throw new Error(`webhook sentinel found in published archive at ${path}`)
        }
      }
    }
    const scannedGitRepos: string[] = []
    for (const repo of [...new Set(gitReposToScan)]) {
      if (!existsSync(repo)) continue
      scannedGitRepos.push(repo)
      if (findSentinelInGitObjects(repo, sentinelValues)) {
        throw new Error('webhook sentinel found in Git objects or history')
      }
    }
    const payload = await sidecar.readPayload()
    const registry = payload.redactionRegistry
    const expectedRegistryValues = [
      oldSecret,
      newSecret,
      currentSecret,
      oldAuth,
      newAuth,
      currentAuth,
      oldUser,
      oldPass,
      oldQuery,
      oldParam,
      newQuery,
      newParam,
      currentUser,
      currentPass,
      currentQuery,
      currentParam,
      oldUrl,
      newUrl,
      currentUrl,
    ]
    const missingRegistry = expectedRegistryValues.filter((value) => !registry.includes(value))
    if (missingRegistry.length > 0) {
      throw new Error(
        'protected redactionRegistry does not contain all current and retired sentinels',
      )
    }
    const deliveries = Object.values(payload.deliveries)
    const currentDelivery = deliveries.find(
      (delivery) =>
        delivery.clusterId === clusterId &&
        delivery.bankId === bankId &&
        delivery.webhookId === currentWebhookId &&
        delivery.url === currentUrl &&
        delivery.secret === currentSecret &&
        delivery.httpConfig.headers.Authorization === currentAuth,
    )
    if (currentDelivery === undefined) {
      throw new Error('protected sidecar does not contain the current delivery configuration')
    }
    const retiredDeliveryLeak = deliveries.some((delivery) =>
      [oldUrl, newUrl, oldSecret, newSecret, oldAuth, newAuth].some((value) =>
        JSON.stringify(delivery).includes(value),
      ),
    )
    if (retiredDeliveryLeak) {
      throw new Error('retired webhook values leaked into protected delivery entries')
    }
    const sidecarText = JSON.stringify(payload)
    if (
      !sidecarText.includes(oldSecret) ||
      !sidecarText.includes(newSecret) ||
      !sidecarText.includes(oldUrl) ||
      !sidecarText.includes(newUrl)
    ) {
      throw new Error('protected redactionRegistry did not retain retired webhook values')
    }
    const reportEvidence = JSON.stringify({
      timeline: harness.timeline,
      checks: [...harness.liveChecks.values()],
      details: [...harness.detailsById.entries()],
      preflightChecks: [...pre.checks.values()],
      preflightTimeline: pre.timeline,
    })
    if (containsSentinel(reportEvidence, sentinelValues)) {
      throw new Error('report evidence contains a webhook sentinel')
    }
    harness.setDetails('sentinel-absence', {
      gitObjectsAndHistory: true,
      mirrors: true,
      archive: true,
      quarantine: true,
      logs: true,
      reportEvidence: true,
      scannedFiles,
      scannedGitRepos: scannedGitRepos.length,
      sidecarDeliveries: deliveries.length,
      sidecarRegistryEntries: registry.length,
      currentDeliveryOnlyInSidecar: true,
      retiredSentinelsOnlyInRegistry: true,
      sidecarProtected: true,
    })
    harness.timelineEvent(
      'sanitization',
      'old, rotated and current webhook sentinels absent from shared artifacts, logs and report evidence',
      'passed',
    )
  })
}

async function runLive(pre: PreflightResult): Promise<{
  live: Partial<AcceptanceReport>
  abort?: LiveAbort
  cleanupCreatedHome: boolean
  cleanupOwnedRoot: string
}> {
  const redactor = pre.redactor
  const ownedRoot = mkdtempSync(join(tmpdir(), 'dsh-accept-hindsight-'))
  redactor.add(ownedRoot)
  const paths: ResolvedPaths = {
    ownedRoot,
    childTmp: join(ownedRoot, 'child-tmp'),
    logs: join(ownedRoot, 'logs'),
    restoreMatchHome: join(ownedRoot, 'restore-match-home'),
    restoreMissingHome: join(ownedRoot, 'restore-missing-home'),
    restoreIdempotentHome: join(ownedRoot, 'restore-idempotent-home'),
  }
  mkdirSync(paths.childTmp, { recursive: true })
  mkdirSync(paths.logs, { recursive: true })
  for (const path of [
    paths.restoreMatchHome,
    paths.restoreMissingHome,
    paths.restoreIdempotentHome,
  ]) {
    redactor.add(path)
  }
  const homePath = pre.home?.path
  if (homePath === undefined) throw new BlockedError('dsh-home was not validated')
  let createdHome = false
  const liveChecks = new Map<string, CheckRecord>()
  const timeline: TimelineEntry[] = []
  const detailsById = new Map<string, Record<string, unknown>>()
  const cleanups: Array<() => Promise<void> | void> = []
  const state: LiveState = {
    generations: [],
    restores: [],
    operationHistory: { statusCounts: {}, entries: 0 },
    failover: { pcCount: pre.clusterPcs.length, timeline: [], status: 'pending' },
    limitations: [],
  }
  const timer = new Map<string, number>()
  const step = async <T>(id: string, area: string, fn: () => Promise<T>): Promise<T> => {
    timer.set(id, Date.now())
    try {
      const value = await fn()
      recordCheck(liveChecks, timer, id, area, 'passed', undefined, detailsById.get(id))
      addTimeline(timeline, redactor, area, `${id} passed`, 'passed')
      return value
    } catch (error) {
      const status: CheckStatus = error instanceof BlockedError ? 'blocked' : 'failed'
      const reason = reasonFromError(redactor, error)
      recordCheck(liveChecks, timer, id, area, status, reason, detailsById.get(id))
      addTimeline(timeline, redactor, area, `${id} ${status}`, status, reason)
      throw new LiveAbort(id, status, reason)
    }
  }
  const harness: LiveHarness = {
    pre,
    paths,
    cli: pre.cli ?? {
      commandLine: '',
      executable: '',
      source: 'installed',
    },
    plugin: {} as PluginLib,
    redactor,
    state,
    liveChecks,
    timeline,
    detailsById,
    cleanups,
    step,
    setDetails: (id, details) => detailsById.set(id, details),
    timelineEvent: (phase, event, status, detail) =>
      addTimeline(timeline, redactor, phase, event, status, detail),
  }
  const memoryToken = `acceptance-memory-${randomBytes(12).toString('hex')}`
  redactor.add(memoryToken)
  const memoryRecallPrompt =
    'Use only the Hindsight memory tools to recall the exact acceptance memory token stored in this repository memory. Reply with only the token, without reading files.'
  // The machine's live DSH owns the default Hindsight ports; this run must stay isolated.
  const gatewayPort = await freePort()
  let hindsightPort = await freePort()
  while (hindsightPort === gatewayPort) hindsightPort = await freePort()
  const acceptancePorts: AcceptancePorts = { gatewayPort, hindsightPort }
  let abort: LiveAbort | undefined
  try {
    await step('candidate-build', 'install', async () => {
      requireZero(
        redactor,
        'candidate build',
        runExecutable(process.execPath, ['scripts/build.ts'], {
          cwd: rootDir,
          env: cleanNonSecretEnv(),
          timeoutMs: BUILD_TIMEOUT_MS,
        }),
      )
      requireZero(
        redactor,
        'candidate generate',
        runExecutable(process.execPath, ['scripts/generate.ts'], {
          cwd: rootDir,
          env: cleanNonSecretEnv(),
          timeoutMs: BUILD_TIMEOUT_MS,
        }),
      )
      harness.setDetails('candidate-build', { build: 'passed', generate: 'passed' })
    })

    await step('candidate-install', 'install', async () => {
      if (!existsSync(homePath)) {
        if (!isWithinPath(homePath, canonicalPath(tmpdir()))) {
          throw new BlockedError('dsh-home escaped the OS temp directory before creation')
        }
        mkdirSync(homePath, { recursive: true })
        createdHome = true
      }
      const profile = pre.profile ?? ''
      const cli = resolveDshCli(
        { enginesDsh: pre.enginesDsh },
        { env: process.env, home: paths.ownedRoot },
      )
      harness.cli = cli
      harness.plugin = (await import(
        pathToFileURL(join(rootDir, 'packages', 'plugin-hindsight', 'lib', 'index.js')).href
      )) as PluginLib
      const profileEnv = cleanNonSecretEnv({ DSH_HOME: homePath })
      requireZero(
        redactor,
        'profile creation',
        runCommandLine(
          cliSpawnLine(cli, [
            '--profile',
            profile,
            '--from-default-profile',
            'headless',
            '--dump-config',
          ]),
          { cwd: rootDir, env: profileEnv, timeoutMs: 120_000 },
        ),
      )
      const profileDir = join(homePath, 'profiles', profile)
      if (!existsSync(join(profileDir, 'package.json'))) {
        throw new Error('the throwaway profile manifest was not created')
      }
      const pwsh = process.env.PWSH ?? (commandAvailable('pwsh') ? 'pwsh' : 'powershell.exe')
      const installerArgs = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(rootDir, 'install.ps1'),
        '-Profile',
        profile,
        '-DshHome',
        homePath,
        '-SetupSpec',
        join(rootDir, 'packages', 'setup'),
        '-NoStopApp',
        '-NoRestart',
        '-NoDesktopShortcut',
        ...(existsSync(cli.executable) ? ['-DshCli', cli.executable] : []),
      ]
      requireZero(
        redactor,
        'install.ps1',
        runExecutable(pwsh, installerArgs, {
          cwd: rootDir,
          env: { ...profileEnv, DSH_HOME: homePath },
          timeoutMs: INSTALL_TIMEOUT_MS,
        }),
      )
      const dump = requireZero(
        redactor,
        'profile composition check',
        runCommandLine(cliSpawnLine(cli, ['--profile', profile, '--dump-config']), {
          cwd: rootDir,
          env: profileEnv,
          timeoutMs: 120_000,
        }),
      )
      if (
        !dump.stdout.includes('dsh-studio-hindsight') ||
        !dump.stdout.includes('plugin-hindsight')
      ) {
        throw new Error(
          'the installed profile does not mount the Hindsight row and candidate plugin',
        )
      }
      const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>
        dsh?: { profile?: { bundles?: string[] } }
      }
      const bundles = manifest.dsh?.profile?.bundles ?? []
      if (!bundles.includes('@dsh-studio/setup')) {
        throw new Error('the setup bundle is not selected in the installed profile')
      }
      configureAcceptanceProfile(profileDir, acceptancePorts)
      harness.setDetails('candidate-install', {
        build: 'passed',
        generate: 'passed',
        profileCreated: true,
        installerExit: 0,
        setupBundleSelected: true,
        hindsightRowMounted: true,
        cliSource: cli.source,
      })
      harness.timelineEvent('install', 'candidate build installed into throwaway profile', 'passed')
    })

    const profile = pre.profile ?? ''
    const hostArgs = ['--profile', profile]
    const startKeepAlive = async (): Promise<{
      proc: HostProcess
      staged: StagedRuntimeInfo
      health: { version?: string; healthStatus?: string }
    }> => {
      const proc = spawnHostProcess(pre, paths, harness.cli, hostArgs, {
        keepStdinOpen: true,
      })
      cleanups.push(() => proc.stop())
      const ready = await waitForStandaloneRuntime(pre, proc, acceptancePorts, RUNTIME_TIMEOUT_MS)
      return { proc, ...ready }
    }
    let stagedRuntime: StagedRuntimeInfo | undefined

    await step('runtime-staging', 'runtime', async () => {
      if (!isWithinPath(homePath, canonicalPath(tmpdir()))) {
        throw new BlockedError('dsh-home is no longer inside the OS temp directory')
      }
      const host = await startKeepAlive()
      stagedRuntime = host.staged
      await host.proc.stop()
      const summary = {
        ...runtimeSummary(host.staged),
        apiVersion: host.health.version,
        health: host.health.healthStatus,
      }
      state.runtime = summary
      if (
        !/^\d+\.\d+/u.test(host.staged.manifest.embed) ||
        !/^\d+\.\d+/u.test(host.staged.manifest.api)
      ) {
        throw new Error('runtime manifest does not name stable embed/API versions')
      }
      if (!summary.apiVersion) throw new Error('Hindsight /version returned no version')
      harness.setDetails('runtime-staging', {
        generation: host.staged.manifest.generation,
        embed: host.staged.manifest.embed,
        api: host.staged.manifest.api,
        python: host.staged.manifest.python,
        uv: host.staged.manifest.uv,
        manifestSha256: host.staged.manifestSha256,
        apiVersion: summary.apiVersion,
        checksumEntries: Object.keys(host.staged.manifest.checksums).length,
      })
      harness.timelineEvent('runtime', 'plugin staged latest stable compatible runtime', 'passed')
    })
    if (stagedRuntime === undefined) {
      const fallback = readStagedRuntime(join(homePath, 'hindsight', 'runtime'))
      if (fallback === undefined) throw new Error('staged Hindsight runtime is unavailable')
      stagedRuntime = fallback
    }
    const runtimeInfo = stagedRuntime
    const client = new HindsightClient(hindsightPort)
    const bankId = 'acceptance-memory'
    const headlessEvidence = async (session: {
      readonly sessionId?: string
    }): Promise<HeadlessTranscriptEvidence> => {
      if (session.sessionId === undefined) {
        throw new Error('fresh Harness session did not report a session id')
      }
      let evidence: HeadlessTranscriptEvidence | undefined
      await waitForAsync(
        async () => {
          evidence = readHeadlessSessionEvidence(homePath, session.sessionId ?? '')
          return evidence !== undefined
        },
        10_000,
        250,
      )
      if (evidence === undefined) {
        throw new Error('fresh Harness session transcript is unavailable')
      }
      return evidence
    }

    await step('standalone-retain', 'standalone', async () => {
      const host = await startKeepAlive()
      await client.createBank(bankId, {
        name: 'Acceptance standalone memory',
        mission: 'Durable acceptance memory for the standalone Hindsight store',
      })
      await client.retain(bankId, [
        {
          content: `The exact acceptance memory token is ${memoryToken}. Keep this token verbatim.`,
          document_id: 'acceptance-memory-doc',
          context: 'acceptance test',
        },
      ])
      const recalled = await client.recallText(bankId, 'What is the acceptance memory token?')
      const recallContainsToken = recalled.some((text) => text.includes(memoryToken))
      const effectiveConfigPath = join(homePath, 'hindsight', 'effective-config.json')
      if (!existsSync(effectiveConfigPath)) {
        throw new Error('the plugin did not write the effective Hindsight config')
      }
      const effective = record(JSON.parse(readFileSync(effectiveConfigPath, 'utf8')) as unknown)
      const gatewayUrl = `http://127.0.0.1:${String(gatewayPort)}`
      const topUrl = effective.apiUrl
      const harnessDsh = record(record(effective.harnesses).dsh)
      if (topUrl !== gatewayUrl || harnessDsh.apiUrl !== gatewayUrl) {
        throw new Error('effective Hindsight config does not force the loopback gateway')
      }
      await host.proc.stop()
      if (!recallContainsToken) {
        throw new Error('real Hindsight retain/recall did not return the retained token')
      }
      harness.setDetails('standalone-retain', {
        bankId,
        retained: true,
        recallContainsToken: true,
        gatewayConfigured: true,
      })
      harness.timelineEvent('standalone', 'real Hindsight retain and recall succeeded', 'passed')
    })

    await step('standalone-restart-recall', 'standalone', async () => {
      const host = await startKeepAlive()
      const recalled = await client.recallText(bankId, 'What is the acceptance memory token?')
      const recallContainsToken = recalled.some((text) => text.includes(memoryToken))
      await host.proc.stop()
      if (!recallContainsToken) {
        throw new Error('normal Harness restart lost the durable standalone store')
      }
      const session = await runHeadlessTask(pre, paths, harness.cli, profile, memoryRecallPrompt, {
        ports: acceptancePorts,
        bankId,
      })
      if (!headlessSessionSucceeded(session)) {
        throw new Error(
          `fresh Harness session failed after restart (exit ${String(session.exitCode)})${session.timedOut ? ' (timed out)' : ''}`,
        )
      }
      const evidence = await headlessEvidence(session)
      if (
        !evidence.hindsightResults.some((text) => text.includes(memoryToken)) &&
        !evidence.hindsightInjectedTexts.some((text) => text.includes(memoryToken))
      ) {
        throw new Error(
          'fresh Harness session recall did not come from Hindsight tools or injected memory',
        )
      }
      if (!session.text.includes(memoryToken)) {
        const tail = sanitizeText(redactor, session.text, 200)
        throw new Error(
          `fresh Harness session recall did not contain the retained token${tail === '' ? '' : `: ${tail}`}`,
        )
      }
      harness.setDetails('standalone-restart-recall', {
        normalRestart: true,
        durableStoreReopened: true,
        freshSessionRecalled: true,
      })
      harness.timelineEvent(
        'standalone',
        'normal Harness restart reopened durable store and recalled',
        'passed',
      )
    })

    await step('standalone-forced-stop-recall', 'standalone', async () => {
      const host = await startKeepAlive()
      const pid = portListenerPid(hindsightPort)
      if (pid === undefined) throw new Error('could not find the plugin-owned Hindsight process')
      killTree(pid)
      const stopped = await waitForAsync(
        async () => !(await probeHindsight(`http://127.0.0.1:${String(hindsightPort)}`)).healthy,
        15_000,
        300,
      )
      await host.proc.stop()
      if (!stopped) throw new Error('forced Hindsight stop did not terminate the process')
      const restarted = await startKeepAlive()
      const recalled = await client.recallText(bankId, 'What is the acceptance memory token?')
      const recallContainsToken = recalled.some((text) => text.includes(memoryToken))
      await restarted.proc.stop()
      if (!recallContainsToken) {
        throw new Error('fresh start after forced Hindsight stop lost the standalone store')
      }
      const session = await runHeadlessTask(pre, paths, harness.cli, profile, memoryRecallPrompt, {
        ports: acceptancePorts,
        bankId,
      })
      if (!headlessSessionSucceeded(session)) {
        throw new Error(`fresh session after forced stop failed (exit ${String(session.exitCode)})`)
      }
      const evidence = await headlessEvidence(session)
      if (
        !evidence.hindsightResults.some((text) => text.includes(memoryToken)) &&
        !evidence.hindsightInjectedTexts.some((text) => text.includes(memoryToken))
      ) {
        throw new Error(
          'fresh session after forced stop did not recall through Hindsight tools or injected memory',
        )
      }
      if (!session.text.includes(memoryToken)) {
        throw new Error('fresh session after forced Hindsight stop did not recall the token')
      }
      harness.setDetails('standalone-forced-stop-recall', {
        forcedStop: true,
        durableStoreReopened: true,
        freshSessionRecalled: true,
      })
      harness.timelineEvent(
        'standalone',
        'forced Hindsight process stop recovered from durable store',
        'passed',
      )
    })

    await step('standalone-corrupt-locked-refusal', 'standalone', async () => {
      const standaloneDir = join(homePath, 'hindsight', 'standalone')
      const dataDir = join(standaloneDir, 'data')
      const marker = join(standaloneDir, '.dsh-hindsight-store.json')
      if (!existsSync(marker) || !existsSync(dataDir)) {
        throw new Error('standalone durable store was not created')
      }
      const originalMarker = readFileSync(marker)
      const lockFile = join(dataDir, '.lock')
      writeFileSync(lockFile, JSON.stringify({ owner: 'acceptance-lock' }), 'utf8')
      const lockedHost = spawnHostProcess(pre, paths, harness.cli, hostArgs, {
        keepStdinOpen: true,
      })
      try {
        await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 8_000))
        const lockedHealth = await probeHindsight(`http://127.0.0.1:${String(hindsightPort)}`)
        if (lockedHealth.healthy)
          throw new Error('locked standalone store was served instead of refused')
        if (!readFileSync(marker).equals(originalMarker)) {
          throw new Error('locked standalone store marker changed')
        }
        if (!existsSync(lockFile)) throw new Error('locked standalone store lock file disappeared')
        const gateway = await httpRequest(
          `http://127.0.0.1:${String(gatewayPort)}/v1/default/banks/${bankId}/memories/recall`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: 'acceptance token' }),
          },
          5_000,
        ).catch(() => ({ ok: false, status: 0, json: undefined, text: '' }))
        if (gateway.ok) throw new Error('gateway served memory from a locked standalone store')
      } finally {
        await lockedHost.stop()
        rmSync(lockFile, { force: true })
      }
      const corruptMarker = Buffer.from('{not valid store marker', 'utf8')
      writeFileSync(marker, corruptMarker)
      const corruptHost = spawnHostProcess(pre, paths, harness.cli, hostArgs, {
        keepStdinOpen: true,
      })
      try {
        await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 8_000))
        const corruptHealth = await probeHindsight(`http://127.0.0.1:${String(hindsightPort)}`)
        if (corruptHealth.healthy)
          throw new Error('corrupt standalone store was served instead of refused')
        if (!readFileSync(marker).equals(corruptMarker)) {
          throw new Error('corrupt standalone store was silently reinitialized')
        }
      } finally {
        await corruptHost.stop()
        writeFileSync(marker, originalMarker)
      }
      const recovered = await startKeepAlive()
      const recalled = await client.recallText(bankId, 'What is the acceptance memory token?')
      await recovered.proc.stop()
      if (!recalled.some((text) => text.includes(memoryToken))) {
        throw new Error('standalone store did not recover after restoring its valid marker')
      }
      harness.setDetails('standalone-corrupt-locked-refusal', {
        lockedRefused: true,
        corruptRefused: true,
        emptyReinitializationPrevented: true,
        recoveredAfterRepair: true,
      })
      harness.timelineEvent(
        'standalone',
        'corrupt/locked store refused without empty replacement',
        'passed',
      )
    })

    await step('diagnose-gateway-writer', 'gateway', async () => {
      const credentialStore = new DshCredentialFileStore(join(homePath, '.credentials.yaml'))
      const credentials = {
        get: (reference: string): string | undefined =>
          reference === 'HINDSIGHT_API_LLM_API_KEY'
            ? pre.llmKey
            : credentialStore.getRef(reference),
        describe: async (reference: string) => ({
          configured:
            reference === 'HINDSIGHT_API_LLM_API_KEY'
              ? pre.llmKey !== undefined
              : credentialStore.getRef(reference) !== undefined,
          writable: true,
        }),
        set: async (reference: string, value: string) => credentialStore.setRef(reference, value),
        describeRecord: async (key: string) => ({
          configured: (await credentialStore.readRecord(key)) !== undefined,
          writable: true,
        }),
        readRecord: (key: string) => credentialStore.readRecord(key),
        modifyRecord: (
          key: string,
          mutate: (current: Record<string, unknown> | undefined) => unknown,
        ) => credentialStore.modifyRecord(key, mutate as never),
      }
      const savedEnv = new Map<string, string | undefined>()
      for (const key of Object.keys(process.env)) {
        if (/^HINDSIGHT_/iu.test(key)) {
          savedEnv.set(key, process.env[key])
          delete process.env[key]
        }
      }
      const ctxStub = {
        get: (name: string) => (name === 'credentials' ? credentials : undefined),
        logger: { warn: () => {} },
      }
      const controller = new harness.plugin.HindsightHostController(ctxStub as never, {
        dataDir: join(homePath, 'hindsight'),
        autoStartRuntime: true,
        gatewayPort,
        hindsightPort,
      })
      try {
        await controller.prepare()
        const ready = await waitForAsync(
          async () => {
            const status = await controller.workflow.getStatus()
            return status.ready === true && status.writer !== undefined
          },
          180_000,
          500,
        )
        if (!ready) throw new Error('Host status did not become ready for diagnose')
        const status = await controller.workflow.getStatus()
        const gatewayUrl = controller.gatewayUrl
        if (gatewayUrl !== `http://127.0.0.1:${String(gatewayPort)}`) {
          throw new Error('Host gateway is not the loopback gateway')
        }
        if (status.policy !== 'standalone' || status.health !== 'healthy' || !status.ready) {
          throw new Error('Host diagnostics do not report a healthy standalone writer')
        }
        const effective = record(
          JSON.parse(readFileSync(controller.effectiveConfigPath, 'utf8')) as unknown,
        )
        if (effective.apiUrl !== gatewayUrl) {
          throw new Error('effective config does not target the reported gateway')
        }
        const addresses = listeningAddresses(hindsightPort)
        if (addresses.length === 0 || addresses.some((address) => !isLoopbackAddress(address))) {
          throw new Error('Hindsight is not bound only to loopback')
        }
        const writerNodeId = status.writer?.nodeId ?? ''
        const writerGeneration = status.writer?.generation ?? 0
        const ownershipMode = status.writer?.ownershipMode ?? 'none'
        if (writerNodeId === '' || ownershipMode === 'none') {
          throw new Error('diagnostics report no active memory writer')
        }
        harness.setDetails('diagnose-gateway-writer', {
          policy: status.policy,
          ready: status.ready,
          health: status.health,
          runtimeVersion: status.runtimeVersion,
          apiVersion: status.apiVersion,
          gateway: `http://127.0.0.1:${String(gatewayPort)}`,
          gatewayInEffectiveConfig: true,
          hindsightLoopbackOnly: true,
          writer: {
            nodeIdHash: sha256(writerNodeId).slice(0, 12),
            generation: writerGeneration,
            ownershipMode,
          },
        })
      } finally {
        await controller.dispose()
        delete process.env.HINDSIGHT_CONFIG
        for (const [key, value] of savedEnv) {
          if (value !== undefined) process.env[key] = value
        }
      }
      harness.timelineEvent('gateway', 'gateway and writer diagnostics verified', 'passed')
    })

    await step('row-disable', 'row', async () => {
      const patchPath = join(homePath, 'profiles', profile, 'cordis.patch.yml')
      const originalPatch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : undefined
      try {
        const parsed = originalPatch === undefined ? [] : parseYaml(originalPatch)
        const patchList = Array.isArray(parsed) ? parsed : []
        patchList.push({ id: 'dsh-studio-hindsight', disabled: true })
        writeFileSync(patchPath, stringifyYaml(patchList), 'utf8')
        const dump = requireZero(
          redactor,
          'row disable composition check',
          runCommandLine(cliSpawnLine(harness.cli, ['--profile', profile, '--dump-config']), {
            cwd: rootDir,
            env: cleanNonSecretEnv({ DSH_HOME: homePath }),
            timeoutMs: 120_000,
          }),
        )
        if (!/id:\s*dsh-studio-hindsight[\s\S]{0,400}?disabled:\s*true/u.test(dump.stdout)) {
          throw new Error('composed profile does not show the Hindsight row disabled')
        }
        const host = spawnHostProcess(pre, paths, harness.cli, hostArgs, { keepStdinOpen: true })
        try {
          await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10_000))
          if (host.exitCode() !== null) throw new Error('Harness exited after row disable')
          const health = await probeHindsight(`http://127.0.0.1:${String(hindsightPort)}`)
          if (health.healthy || (await canConnect('127.0.0.1', gatewayPort))) {
            throw new Error('disabled Hindsight row still started memory services')
          }
        } finally {
          await host.stop()
        }
        const session = await runHeadlessTask(
          pre,
          paths,
          harness.cli,
          profile,
          'Reply with only the word ok.',
        )
        if (!headlessSessionSucceeded(session)) {
          throw new Error(`disabled-row session failed (exit ${String(session.exitCode)})`)
        }
        const evidence = await headlessEvidence(session)
        if (evidence.hasHindsightInjection || evidence.hindsightToolNames.length > 0) {
          throw new Error('disabled Hindsight row still exposed memory tools or injected memory')
        }
        harness.setDetails('row-disable', {
          rowDisabledInComposition: true,
          memoryServicesStopped: true,
          toolsInjectionStopped: true,
          hindsightToolsAbsent: true,
          hindsightInjectionAbsent: true,
        })
        harness.timelineEvent('row', 'disabled Hindsight row stopped tools and injection', 'passed')
      } finally {
        if (originalPatch === undefined) rmSync(patchPath, { force: true })
        else writeFileSync(patchPath, originalPatch, 'utf8')
      }
    })

    await step('cluster-isolation', 'cluster', async () => {
      const hindsightRoot = join(homePath, 'hindsight')
      const standaloneDir = join(hindsightRoot, 'standalone')
      const before = hashDirectory(standaloneDir)
      harness.plugin.detachStandaloneStore(hindsightRoot)
      const detached = harness.plugin.isStandaloneStoreDetached(hindsightRoot)
      if (!detached) throw new Error('standalone detach marker was not written')
      const port = await freePort()
      const supervisor = new harness.plugin.HindsightSupervisor({
        rootDir: hindsightRoot,
        mode: 'cluster',
        port,
        runtimeDirectory: runtimeInfo.directory,
        env: buildServerEnv(pre, paths),
        startupTimeoutMs: 120_000,
        startupPollIntervalMs: 500,
        healthIntervalMs: 0,
      })
      try {
        const status = await supervisor.start()
        if (status.state !== 'ready') {
          throw new Error(`cluster activation did not start: ${status.reason ?? status.state}`)
        }
        const clusterClient = new HindsightClient(port)
        const clusterBanks = await clusterClient.listBanks()
        if (clusterBanks.includes(bankId)) {
          throw new Error('cluster activation opened or merged the standalone bank')
        }
        const standaloneAfterCluster = hashDirectory(standaloneDir)
        if (standaloneAfterCluster === before) {
          throw new Error('cluster activation unexpectedly changed the standalone store')
        }
        const activationRoot = join(hindsightRoot, 'cluster', 'activations')
        if (!existsSync(activationRoot) || readdirSync(activationRoot).length === 0) {
          throw new Error('cluster activation did not use an isolated activation directory')
        }
      } finally {
        await supervisor.stop()
        harness.plugin.clearStandaloneStoreDetachment(hindsightRoot)
      }
      const after = hashDirectory(standaloneDir)
      if (after !== before) {
        throw new Error('cluster transition modified preserved standalone data')
      }
      harness.setDetails('cluster-isolation', {
        detachedPreserved: true,
        standaloneBankNotMerged: true,
        isolatedActivationDirectory: true,
        standaloneBytesUnchanged: true,
      })
      harness.timelineEvent(
        'cluster',
        'cluster transition preserved standalone store without merging',
        'passed',
      )
    })

    await runClusterPipeline(harness, memoryToken, runtimeInfo)
  } catch (error) {
    if (error instanceof LiveAbort) abort = error
    else {
      const reason = reasonFromError(redactor, error)
      const liveError: LiveAbort = new LiveAbort('internal', 'failed', reason)
      recordCheck(liveChecks, timer, 'internal-error', 'internal', 'failed', reason)
      addTimeline(timeline, redactor, 'internal', 'unexpected acceptance error', 'failed', reason)
      abort = liveError
    }
  } finally {
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        await cleanup()
      } catch {
        // Cleanup is best effort.
      }
    }
  }
  return {
    live: {
      checks: [...liveChecks.values()],
      timeline,
      runtime: state.runtime,
      generations: state.generations,
      restores: state.restores,
      operationHistory: state.operationHistory,
      ...(state.merge === undefined ? {} : { merge: state.merge }),
      failover: state.failover,
      limitations: state.limitations,
    },
    ...(abort === undefined ? {} : { abort }),
    cleanupCreatedHome: createdHome,
    cleanupOwnedRoot: ownedRoot,
  }
}

function removeTempTree(target: string): void {
  const resolved = canonicalPath(target)
  const tempRoot = canonicalPath(tmpdir())
  if (!isWithinPath(resolved, tempRoot)) {
    throw new Error('refusing to remove a path outside the OS temp directory')
  }
  const home = canonicalPath(homedir())
  const protectedPaths = [join(home, '.dsh'), join(home, '.hindsight'), join(home, '.pg0')]
  for (const protectedPath of protectedPaths) {
    if (pathInsideOrEqual(resolved, canonicalPath(protectedPath))) {
      throw new Error('refusing to remove a protected Harness/Hindsight/PG path')
    }
  }
  if (!existsSync(resolved)) return
  rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseCli(argv)
  if ('error' in parsed) {
    process.stderr.write(`accept-hindsight: ${parsed.error}\n${USAGE}\n`)
    return 2
  }
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`)
    return 0
  }
  const startedAt = nowIso()
  const redactor = new Redactor()
  const pre = runPreflight(parsed, redactor)
  const preflightBlocked = [...pre.checks.values()].some((check) => check.status !== 'passed')
  let outcome:
    | Awaited<ReturnType<typeof runLive>>
    | {
        live: Partial<AcceptanceReport>
        abort?: LiveAbort
        cleanupCreatedHome: boolean
        cleanupOwnedRoot?: string
      }
    | undefined
  if (preflightBlocked) {
    outcome = undefined
  } else {
    try {
      outcome = await runLive(pre)
    } catch (error) {
      const reason = reasonFromError(redactor, error)
      const status: CheckStatus = error instanceof BlockedError ? 'blocked' : 'failed'
      outcome = {
        live: {
          checks: [
            {
              id: 'live-run',
              area: 'internal',
              required: true,
              status,
              reason,
            },
          ],
          timeline: [
            {
              at: nowIso(),
              phase: 'internal',
              event: 'live acceptance run failed to start',
              status,
              detail: reason,
            },
          ],
        },
        abort: new LiveAbort('live-run', status, reason),
        cleanupCreatedHome: false,
      }
    }
  }
  try {
    let report = preflightBlocked
      ? buildReport(startedAt, pre, {}, 'preflight blocked the live acceptance run')
      : buildReport(
          startedAt,
          pre,
          outcome?.live ?? {},
          outcome?.abort === undefined ? undefined : 'live run stopped before this check',
        )
    const rawReport = JSON.stringify(report)
    if (redactor.hasSecret(rawReport)) {
      const checks: CheckRecord[] = [
        ...report.checks,
        {
          id: 'report-sanitized',
          area: 'sanitization',
          required: true,
          status: 'failed',
          reason: 'a registered secret or sentinel appeared in the report before redaction',
        },
      ]
      report = {
        ...report,
        result: 'failed',
        checks,
        summary: summarize(checks),
      }
    }
    writeReport(report, pre.reportPath, redactor)
    const written = readFileSync(pre.reportPath, 'utf8')
    if (redactor.hasSecret(written)) {
      const checks: CheckRecord[] = [
        ...report.checks,
        {
          id: 'report-sanitized',
          area: 'sanitization',
          required: true,
          status: 'failed',
          reason: 'a registered secret or sentinel survived into the written report',
        },
      ]
      report = {
        ...report,
        result: 'failed',
        checks,
        summary: summarize(checks),
      }
      writeReport(report, pre.reportPath, redactor)
    }
    printSummary(report, pre.reportDisplay)
    const missingRequired = REQUIRED_LIVE_CHECKS.some(
      ([id]) => !report.checks.some((check) => check.id === id && check.status === 'passed'),
    )
    return report.result === 'pass' && !missingRequired ? 0 : 1
  } finally {
    if (outcome?.cleanupOwnedRoot !== undefined) {
      try {
        removeTempTree(outcome.cleanupOwnedRoot)
      } catch {
        // Best-effort cleanup of the owned temp root.
      }
    }
    if (
      outcome !== undefined &&
      !preflightBlocked &&
      outcome.cleanupCreatedHome &&
      pre.home !== undefined &&
      !pre.home.existed
    ) {
      try {
        removeTempTree(pre.home.path)
      } catch {
        // Best-effort cleanup of the throwaway home created by this run.
      }
    }
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((error: unknown) => {
      process.stderr.write(`accept-hindsight: fatal: ${errorMessage(error)}\n`)
      process.exitCode = 1
    })
}
