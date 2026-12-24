import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withStateLock, writeJsonFile } from './state.js'

/**
 * Durable daily-release state and bounded per-run reports.
 *
 * The state is the automation's own memory of one release attempt: its
 * baseline, planned head, intended version, prepared commit, expected issues,
 * current phase, workflow reference, and escalation reference. It lives under
 * the git-ignored `.dsh/backlog/release/` directory of the automation checkout
 * and never carries authentication material. Every update re-reads the record
 * under one state lock and replaces it atomically; a corrupted record fails
 * closed instead of being overwritten.
 */

/** Repository-relative path of the one release state record. */
export const RELEASE_STATE_PATH = '.dsh/backlog/release/state.json'

/** Repository-relative directory of the bounded per-run reports. */
export const RELEASE_REPORTS_DIR = '.dsh/backlog/release/reports'

/** The normal progression plus the terminal and interrupted outcomes. */
export const RELEASE_PHASES = [
  'planned',
  'prepared',
  'push_pending',
  'ci_pending',
  'published',
  'closing_issues',
  'completed',
  'no_changes',
  'deferred',
  'blocked',
  'failed',
] as const

export type ReleasePhase = (typeof RELEASE_PHASES)[number]

export interface ReleaseStateBaseline {
  readonly tag: string
  readonly commit: string
  readonly version: string
}

export interface ReleaseWorkflowRun {
  readonly id?: number | string
  readonly url?: string
  readonly name?: string
  readonly status?: string
  readonly conclusion?: string | null
  readonly createdAt?: string
}

export interface ReleaseEscalation {
  readonly marker: string
  readonly issue?: number
  readonly url?: string
  readonly pending?: boolean
  /** The substantive signature the existing incident last showed. */
  readonly lastSubstantive?: string
  readonly updatedAt?: string
}

export interface ReleaseTimestamps {
  readonly createdAt: string
  readonly updatedAt: string
  /** When the current phase began; the two-hour pending threshold reads this. */
  readonly phaseChangedAt: string
  readonly preparedAt?: string
  readonly pushedAt?: string
}

export interface ReleaseState {
  readonly schemaVersion: 1
  readonly repository: string
  /** The scheduled occurrence (the daily UTC date) this release belongs to. */
  readonly occurrence: string
  readonly runId: string
  readonly baseline?: ReleaseStateBaseline
  readonly head: string
  readonly version: string
  readonly expectedIssues: readonly number[]
  readonly preparedCommit?: string
  readonly preparedTree?: string
  readonly phase: ReleasePhase
  readonly workflowRun?: ReleaseWorkflowRun
  readonly escalation?: ReleaseEscalation
  readonly timestamps: ReleaseTimestamps
  readonly lastErrorStage?: string
  readonly lastError?: string
}

/** Bounded, sanitized snapshot of one run, written under the reports directory. */
export type ReleaseReport = Readonly<Record<string, unknown>>

const SECRET_KEY = /token|authorization|private.?key|secret|password|credential/iu
const REDACTED = '[REDACTED]'
const SENSITIVE_HEADER_SOURCE =
  '(?:(?:proxy[-_]?)?authorization|(?:[A-Za-z0-9]+[-_])*(?:token|secret|password|credential|api[-_]?key|private[-_]?key|cookie))'
const SENSITIVE_HEADER_NAME = new RegExp(`^${SENSITIVE_HEADER_SOURCE}$`, 'iu')
const MAX_STRING = 4000
const MAX_ARRAY = 100
const MAX_KEYS = 100
// A report name adds "-publish" or "-status" to the up-to-128-character run id.
const REPORT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,135}$/u
/** The longest run id whose derived state, lock, and report names stay bounded. */
export const RELEASE_RUN_ID_MAX_LENGTH = 128
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

/**
 * Validate a trimmed run id and the report name derived from it for one action.
 * Returns the reason it is unusable, or undefined when both are valid.
 */
export function releaseRunIdProblem(
  runId: string,
  action: 'prepare' | 'publish' | 'status',
): string | undefined {
  if (runId === '') return 'the run id is empty'
  if (runId.length > RELEASE_RUN_ID_MAX_LENGTH || !RUN_ID.test(runId)) {
    return `the run id "${runId}" must be 1-${String(RELEASE_RUN_ID_MAX_LENGTH)} letters, digits, ".", "_", or "-" starting with a letter or digit`
  }
  const suffix = action === 'prepare' ? '' : `-${action}`
  if (!REPORT_NAME.test(`${runId}${suffix}`)) {
    return `the run id "${runId}" does not produce a usable ${action} report name`
  }
  return undefined
}

const JSON_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
}

function decodeJsonEscapes(text: string): string {
  return text.replace(
    /\\(["\\/bfnrt])/gu,
    (_match, escaped: string) => JSON_ESCAPES[escaped] ?? escaped,
  )
}

function addSecretCandidate(raw: string, add: (secret: string) => void): void {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === REDACTED) return
  add(trimmed)
  const scheme = /^(?:bearer|basic|token)\s+(.+)$/isu.exec(trimmed)
  if (scheme !== null) {
    const credential = (scheme[1] ?? '').trim()
    if (credential !== '' && credential !== REDACTED) add(credential)
  }
}

/** Read a quoted, bracketed, or bare header value and return the position after it. */
function collectHeaderValue(
  text: string,
  start: number,
  add: (raw: string) => void,
): number | undefined {
  let index = start
  while (index < text.length && /\s/u.test(text.charAt(index))) index += 1
  const first = text.charAt(index)
  if (first === '"' || first === "'") {
    const quote = first
    let cursor = index + 1
    let value = ''
    while (cursor < text.length) {
      const char = text.charAt(cursor)
      if (char === '\\' && cursor + 1 < text.length) {
        value += text.charAt(cursor + 1)
        cursor += 2
        continue
      }
      if (char === quote) {
        add(value)
        return cursor + 1
      }
      value += char
      cursor += 1
    }
    return undefined
  }
  if (first === '[') {
    let depth = 0
    for (let cursor = index; cursor < text.length; cursor += 1) {
      const char = text.charAt(cursor)
      if (char === '[') depth += 1
      else if (char === ']') {
        depth -= 1
        if (depth === 0) {
          const inner = text.slice(index + 1, cursor)
          let matched = false
          for (const match of inner.matchAll(/(["'])((?:\\.|(?!\1)[\s\S])*?)\1/gu)) {
            matched = true
            add((match[2] ?? '').replace(/\\(.)/gu, '$1'))
          }
          if (!matched) {
            for (const part of inner.split(',')) {
              const item = part.trim()
              if (item !== '') add(item)
            }
          }
          return cursor + 1
        }
      }
    }
    return undefined
  }
  if (first === '{') return undefined
  const match = /^(?:(?:bearer|basic|token)\s+)?[^\s,;'"`\\}[\]@]+/iu.exec(text.slice(index))
  if (match === null) return undefined
  add(match[0])
  return index + match[0].length
}

function collectHeaderSecrets(text: string, add: (secret: string) => void): void {
  const addValue = (raw: string): void => {
    addSecretCandidate(raw, add)
  }
  const keyValue = new RegExp(
    `(?<![A-Za-z0-9_-])["']?(${SENSITIVE_HEADER_SOURCE})["']?(?![A-Za-z0-9_-])\\s*[:=]\\s*`,
    'giu',
  )
  for (const match of text.matchAll(keyValue)) {
    collectHeaderValue(text, (match.index ?? 0) + match[0].length, addValue)
  }
  const pair = new RegExp(
    `(?<![A-Za-z0-9_-])["']?name["']?(?![A-Za-z0-9_-])\\s*[:=]\\s*["']?(${SENSITIVE_HEADER_SOURCE})(?![A-Za-z0-9_-])["']?\\s*[,;]\\s*["']?value["']?(?![A-Za-z0-9_-])\\s*[:=]\\s*`,
    'giu',
  )
  for (const match of text.matchAll(pair)) {
    collectHeaderValue(text, (match.index ?? 0) + match[0].length, addValue)
  }
  const valueKey = /(?<![A-Za-z0-9_-])["']?value["']?(?![A-Za-z0-9_-])\s*[:=]\s*/giu
  const nameAfterValue = new RegExp(
    `^\\s*[,;]?\\s*["']?name["']?(?![A-Za-z0-9_-])\\s*[:=]\\s*["']?${SENSITIVE_HEADER_SOURCE}(?![A-Za-z0-9_-])["']?`,
    'iu',
  )
  for (const match of text.matchAll(valueKey)) {
    const values: string[] = []
    const end = collectHeaderValue(text, (match.index ?? 0) + match[0].length, (raw) => {
      values.push(raw)
    })
    if (end === undefined || values.length === 0) continue
    if (!nameAfterValue.test(text.slice(end, end + 240))) continue
    for (const value of values) addValue(value)
  }
  const tuple = new RegExp(`["'](${SENSITIVE_HEADER_SOURCE})(?![A-Za-z0-9_-])["']\\s*,\\s*`, 'giu')
  for (const match of text.matchAll(tuple)) {
    const values: string[] = []
    const end = collectHeaderValue(text, (match.index ?? 0) + match[0].length, (raw) => {
      values.push(raw)
    })
    if (end === undefined || values.length === 0) continue
    // `"Authorization", "value": ...` is an object property pair, not a header tuple.
    if (text.slice(end).trimStart().startsWith(':')) continue
    for (const value of values) addValue(value)
  }
}

interface JsonSpan {
  readonly start: number
  readonly end: number
}

function balancedJsonSpans(text: string): JsonSpan[] {
  const opens: number[] = []
  const spans: JsonSpan[] = []
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index)
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{' || char === '[') {
      opens.push(index)
      continue
    }
    if (char !== '}' && char !== ']') continue
    const open = opens.pop()
    if (open === undefined) continue
    const expected = text.charAt(open) === '{' ? '}' : ']'
    if (char !== expected) {
      opens.length = 0
      continue
    }
    spans.push({ start: open, end: index + 1 })
  }
  return spans
}

/** Serialized JSON diagnostics follow the same header rules as structured objects. */
function collectSerializedSecrets(text: string, secrets: Set<string>): void {
  const collect = (candidate: string): boolean => {
    try {
      collectStructuredSecrets(JSON.parse(candidate), secrets)
      return true
    } catch {
      return false
    }
  }
  const trimmed = text.trim()
  if (trimmed !== '' && collect(trimmed)) return
  const spans = balancedJsonSpans(text).sort(
    (left, right) => right.end - right.start - (left.end - left.start),
  )
  const covered: JsonSpan[] = []
  for (const span of spans) {
    if (covered.some((range) => span.start >= range.start && span.end <= range.end)) continue
    if (collect(text.slice(span.start, span.end))) covered.push(span)
  }
  // Quoted JSON strings can carry re-escaped objects inside diagnostic prose.
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"/gu)) {
    collect(match[0])
  }
}

function collectSecretsFromText(text: string, secrets: Set<string>): void {
  const add = (secret: string): void => {
    secrets.add(secret)
  }
  let variant = text
  for (let depth = 0; depth < 4; depth += 1) {
    collectHeaderSecrets(variant, add)
    collectSerializedSecrets(variant, secrets)
    const decoded = decodeJsonEscapes(variant)
    if (decoded === variant) break
    variant = decoded
  }
}

function collectSensitiveEntrySecrets(entry: unknown, secrets: Set<string>): void {
  const add = (secret: string): void => {
    secrets.add(secret)
  }
  if (typeof entry === 'string') {
    addSecretCandidate(entry, add)
    collectSecretsFromText(entry, secrets)
    return
  }
  if (Array.isArray(entry)) {
    for (const item of entry.slice(0, MAX_ARRAY)) {
      if (typeof item === 'string') addSecretCandidate(item, add)
      else collectStructuredSecrets(item, secrets, 1)
    }
    return
  }
  collectStructuredSecrets(entry, secrets, 1)
}

/** Gather credentials from structured fields so echoes elsewhere in the record are scrubbed too. */
function collectStructuredSecrets(value: unknown, secrets: Set<string>, depth = 0): void {
  if (typeof value === 'string') {
    collectSecretsFromText(value, secrets)
    return
  }
  if (depth >= 4 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY)
    if (
      items.length === 2 &&
      typeof items[0] === 'string' &&
      SENSITIVE_HEADER_NAME.test(items[0])
    ) {
      collectSensitiveEntrySecrets(items[1], secrets)
      return
    }
    for (const item of items) collectStructuredSecrets(item, secrets, depth + 1)
    return
  }
  if (!isRecord(value)) return
  const headerPair = typeof value.name === 'string' && SENSITIVE_HEADER_NAME.test(value.name)
  for (const [key, entry] of Object.entries(value).slice(0, MAX_KEYS)) {
    if (headerPair && key === 'value') {
      collectSensitiveEntrySecrets(entry, secrets)
      continue
    }
    if (SENSITIVE_HEADER_NAME.test(key) || SECRET_KEY.test(key)) {
      collectSensitiveEntrySecrets(entry, secrets)
      continue
    }
    collectStructuredSecrets(entry, secrets, depth + 1)
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function applyReleaseRedaction(text: string, secrets: ReadonlySet<string>): string {
  const replacements = new Set<string>()
  const addReplacement = (value: string): void => {
    if (value !== '' && value !== REDACTED) replacements.add(value)
  }
  for (const secret of secrets) {
    let encoded = secret
    for (let level = 0; level < 3; level += 1) {
      addReplacement(encoded)
      const next = JSON.stringify(encoded).slice(1, -1)
      if (next === encoded) break
      encoded = next
    }
    if (secret.includes('/')) addReplacement(secret.replace(/\//gu, '\\/'))
  }
  let result = text
  for (const replacement of [...replacements].sort((left, right) => right.length - left.length)) {
    if (replacement.length < 4) {
      const pattern = new RegExp(
        `(?<![A-Za-z0-9_])${escapeRegExp(replacement)}(?![A-Za-z0-9_])`,
        'gu',
      )
      result = result.replace(pattern, REDACTED)
    } else {
      result = result.split(replacement).join(REDACTED)
    }
  }
  return result
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu,
      '[REDACTED PRIVATE KEY]',
    )
    .replace(
      // JSON header arrays (including escaped copies) carry the value after the
      // opening bracket, so consume the whole array instead of stopping at `[`.
      /\b(authorization|proxy-authorization)((?:\\*["']?\s*[:=]\s*\\*["']?)\s*)\\*\[[^[\]]*\\*\]/giu,
      '$1$2[REDACTED]',
    )
    .replace(
      /\b(authorization|proxy-authorization)(\\*["']?\s*[:=]\s*\\*["']?)\s*(?:(?:bearer|basic|token)\s+)?[^\s,;'"`\\}]+/giu,
      '$1$2[REDACTED]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gu, 'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/gu, '[REDACTED]')
    .replace(
      /\b(access_token|installation_token|token|api[_-]?key|password|secret)(\\*["']?\s*[:=]\s*\\*["']?)[^\s,;'"`\\}]+/giu,
      '$1$2[REDACTED]',
    )
    .replace(/(https?:\/\/)[^/\s:@]+:[^@\s]+@/giu, '$1[REDACTED]@')
    .replace(/\bx-access-token:[^@\s]+@/giu, 'x-access-token:[REDACTED]@')
}

function redactWithKnownSecrets(text: string, known: ReadonlySet<string>): string {
  const secrets = new Set(known)
  collectSecretsFromText(text, secrets)
  return applyReleaseRedaction(text, secrets)
}

/** Remove authentication material from diagnostic strings before persisting them. */
export function redactReleaseSecrets(text: string): string {
  return redactWithKnownSecrets(text, new Set())
}

function sanitizeState(state: ReleaseState): ReleaseState {
  const secrets = new Set<string>()
  collectStructuredSecrets(state, secrets)
  const redact = (text: string): string => redactWithKnownSecrets(text, secrets)
  return {
    ...state,
    ...(state.lastErrorStage === undefined ? {} : { lastErrorStage: redact(state.lastErrorStage) }),
    ...(state.lastError === undefined ? {} : { lastError: redact(state.lastError) }),
    ...(state.workflowRun === undefined
      ? {}
      : {
          workflowRun: {
            ...state.workflowRun,
            ...(state.workflowRun.url === undefined ? {} : { url: redact(state.workflowRun.url) }),
            ...(state.workflowRun.name === undefined
              ? {}
              : { name: redact(state.workflowRun.name) }),
          },
        }),
    ...(state.escalation === undefined
      ? {}
      : {
          escalation: {
            ...state.escalation,
            marker: redact(state.escalation.marker),
            ...(state.escalation.url === undefined ? {} : { url: redact(state.escalation.url) }),
            ...(state.escalation.lastSubstantive === undefined
              ? {}
              : { lastSubstantive: redact(state.escalation.lastSubstantive) }),
          },
        }),
  }
}

function fail(message: string): never {
  throw new Error(`backlog release state: ${message}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function releaseDirectory(root: string): string {
  return join(root, '.dsh', 'backlog', 'release')
}

export function releaseStateFile(root: string): string {
  return join(root, ...RELEASE_STATE_PATH.split('/'))
}

export function releaseReportsDirectory(root: string): string {
  return join(root, ...RELEASE_REPORTS_DIR.split('/'))
}

export function releaseReportFile(root: string, runId: string): string {
  if (!REPORT_NAME.test(runId)) fail(`"${runId}" is not a usable report name`)
  return join(releaseReportsDirectory(root), `${runId}.json`)
}

function nonEmptyString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${what} must be a non-empty string`)
  return value
}

function isoTime(value: unknown, what: string): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    fail(`${what} must be an ISO date`)
  }
  return value
}

function validateState(raw: unknown, file: string): ReleaseState {
  if (!isRecord(raw)) fail(`the state "${file}" is not a JSON object`)
  if (raw.schemaVersion !== 1) fail(`the state "${file}" has an unknown schema version`)
  const repository = typeof raw.repository === 'string' ? raw.repository : ''
  const occurrence = nonEmptyString(raw.occurrence, 'occurrence')
  const runId = nonEmptyString(raw.runId, 'runId')
  if (!RUN_ID.test(runId)) fail(`the state "${file}" carries an unusable runId`)
  const head = typeof raw.head === 'string' && /^[0-9a-f]{40}$/u.test(raw.head) ? raw.head : ''
  if (head === '') fail(`the state "${file}" carries no valid head commit`)
  if (typeof raw.version !== 'string') fail(`the state "${file}" carries no version`)
  if (typeof raw.phase !== 'string' || !(RELEASE_PHASES as readonly string[]).includes(raw.phase)) {
    fail(`the state "${file}" carries an unknown phase`)
  }
  if (
    !Array.isArray(raw.expectedIssues) ||
    raw.expectedIssues.some(
      (issue) => typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue <= 0,
    )
  ) {
    fail(`the state "${file}" carries an invalid expected issue set`)
  }
  if (!isRecord(raw.timestamps)) fail(`the state "${file}" carries no timestamps`)
  const timestamps: ReleaseTimestamps = {
    createdAt: isoTime(raw.timestamps.createdAt, 'timestamps.createdAt'),
    updatedAt: isoTime(raw.timestamps.updatedAt, 'timestamps.updatedAt'),
    phaseChangedAt: isoTime(raw.timestamps.phaseChangedAt, 'timestamps.phaseChangedAt'),
    ...(raw.timestamps.preparedAt === undefined
      ? {}
      : { preparedAt: isoTime(raw.timestamps.preparedAt, 'timestamps.preparedAt') }),
    ...(raw.timestamps.pushedAt === undefined
      ? {}
      : { pushedAt: isoTime(raw.timestamps.pushedAt, 'timestamps.pushedAt') }),
  }
  let baseline: ReleaseStateBaseline | undefined
  if (raw.baseline !== undefined) {
    if (!isRecord(raw.baseline)) fail(`the state "${file}" carries an invalid baseline`)
    baseline = {
      tag: nonEmptyString(raw.baseline.tag, 'baseline.tag'),
      commit: nonEmptyString(raw.baseline.commit, 'baseline.commit'),
      version: nonEmptyString(raw.baseline.version, 'baseline.version'),
    }
  }
  const state: ReleaseState = {
    schemaVersion: 1,
    repository,
    occurrence,
    runId,
    ...(baseline === undefined ? {} : { baseline }),
    head,
    version: raw.version,
    expectedIssues: raw.expectedIssues as number[],
    phase: raw.phase as ReleasePhase,
    timestamps,
    ...(typeof raw.preparedCommit === 'string' ? { preparedCommit: raw.preparedCommit } : {}),
    ...(typeof raw.preparedTree === 'string' ? { preparedTree: raw.preparedTree } : {}),
    ...(isRecord(raw.workflowRun)
      ? {
          workflowRun: {
            ...(typeof raw.workflowRun.id === 'number' || typeof raw.workflowRun.id === 'string'
              ? { id: raw.workflowRun.id }
              : {}),
            ...(typeof raw.workflowRun.url === 'string' ? { url: raw.workflowRun.url } : {}),
            ...(typeof raw.workflowRun.name === 'string' ? { name: raw.workflowRun.name } : {}),
            ...(typeof raw.workflowRun.status === 'string'
              ? { status: raw.workflowRun.status }
              : {}),
            ...(typeof raw.workflowRun.conclusion === 'string' ||
            raw.workflowRun.conclusion === null
              ? { conclusion: raw.workflowRun.conclusion }
              : {}),
            ...(typeof raw.workflowRun.createdAt === 'string'
              ? { createdAt: raw.workflowRun.createdAt }
              : {}),
          },
        }
      : {}),
    ...(isRecord(raw.escalation)
      ? {
          escalation: {
            marker: nonEmptyString(raw.escalation.marker, 'escalation.marker'),
            ...(typeof raw.escalation.issue === 'number' ? { issue: raw.escalation.issue } : {}),
            ...(typeof raw.escalation.url === 'string' ? { url: raw.escalation.url } : {}),
            ...(typeof raw.escalation.pending === 'boolean'
              ? { pending: raw.escalation.pending }
              : {}),
            ...(typeof raw.escalation.lastSubstantive === 'string'
              ? { lastSubstantive: raw.escalation.lastSubstantive }
              : {}),
            ...(typeof raw.escalation.updatedAt === 'string'
              ? { updatedAt: raw.escalation.updatedAt }
              : {}),
          },
        }
      : {}),
    ...(typeof raw.lastErrorStage === 'string' ? { lastErrorStage: raw.lastErrorStage } : {}),
    ...(typeof raw.lastError === 'string' ? { lastError: raw.lastError } : {}),
  }
  return state
}

/**
 * Read the persisted release state. Absent is `undefined`; unreadable JSON or a
 * malformed record throws so no caller overwrites a corrupt record silently.
 */
export async function readReleaseState(root: string): Promise<ReleaseState | undefined> {
  const file = releaseStateFile(root)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail(`the state "${file}" is not valid JSON; inspect or repair it before retrying`)
  }
  return validateState(parsed, file)
}

/**
 * Apply one update under an exclusive state lock, re-reading the record first.
 * A mutator returning `undefined` leaves the record untouched; the returned
 * value is the current record after the update.
 */
export async function updateReleaseState(
  root: string,
  mutator: (
    current: ReleaseState | undefined,
  ) => ReleaseState | undefined | Promise<ReleaseState | undefined>,
): Promise<ReleaseState | undefined> {
  const file = releaseStateFile(root)
  return withStateLock(file, async () => {
    const current = await readReleaseState(root)
    const next = await mutator(current)
    if (next === undefined) return current
    const clean = sanitizeState(next)
    validateState(clean, file)
    await writeJsonFile(file, clean)
    return clean
  })
}

function bounded(value: unknown, secrets: ReadonlySet<string>, depth = 0): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return redactWithKnownSecrets(value, secrets).slice(0, MAX_STRING)
  if (depth >= 4) return undefined
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY)
    if (
      items.length === 2 &&
      typeof items[0] === 'string' &&
      SENSITIVE_HEADER_NAME.test(items[0])
    ) {
      return [redactWithKnownSecrets(items[0], secrets), REDACTED]
    }
    return items.map((entry) => bounded(entry, secrets, depth + 1))
  }
  if (isRecord(value)) {
    const headerPair = typeof value.name === 'string' && SENSITIVE_HEADER_NAME.test(value.name)
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value).slice(0, MAX_KEYS)) {
      if (SECRET_KEY.test(key)) continue
      if (headerPair && key === 'value') {
        result[key] = REDACTED
        continue
      }
      const clean = bounded(entry, secrets, depth + 1)
      if (clean !== undefined) result[key] = clean
    }
    return result
  }
  return undefined
}

/** Write one bounded, sanitized report atomically under the reports directory. */
export async function writeReleaseReport(
  root: string,
  runId: string,
  report: ReleaseReport,
): Promise<void> {
  const secrets = new Set<string>()
  collectStructuredSecrets(report, secrets)
  const clean = bounded(report, secrets)
  await writeJsonFile(releaseReportFile(root, runId), isRecord(clean) ? clean : {})
}

/** A fresh state for one planned release occurrence. */
export function initialReleaseState(input: {
  readonly repository: string
  readonly occurrence: string
  readonly runId: string
  readonly baseline?: ReleaseStateBaseline
  readonly head: string
  readonly version: string
  readonly expectedIssues: readonly number[]
  readonly phase: ReleasePhase
  readonly now: number
  readonly lastErrorStage?: string
  readonly lastError?: string
}): ReleaseState {
  const at = new Date(input.now).toISOString()
  return {
    schemaVersion: 1,
    repository: input.repository,
    occurrence: input.occurrence,
    runId: input.runId,
    ...(input.baseline === undefined ? {} : { baseline: input.baseline }),
    head: input.head,
    version: input.version,
    expectedIssues: [...new Set(input.expectedIssues)].sort((left, right) => left - right),
    phase: input.phase,
    timestamps: { createdAt: at, updatedAt: at, phaseChangedAt: at },
    ...(input.lastErrorStage === undefined ? {} : { lastErrorStage: input.lastErrorStage }),
    ...(input.lastError === undefined ? {} : { lastError: input.lastError }),
  }
}

/** The UTC day of a scheduled occurrence. */
export function occurrenceOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** Unused local helper guards the directory name constant from dead-code drift. */
export function releaseDirectoryOf(root: string): string {
  return releaseDirectory(root)
}
