import { createHash } from 'node:crypto'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CommandRunner } from './command.js'
import { type BacklogConfig, jobById, readBacklogConfig } from './config.js'
import { appTokenEnv, type GithubAccount, isAppAccount } from './github.js'
import {
  appendJournalEntry,
  emptyPublication,
  ensureStateDirectory,
  type IdentityRecord,
  type PendingEvent,
  type PendingPublication,
  type PublicationFinding,
  type PublicationRecord,
  readIdentity,
  readPublication,
  withPublicationLock,
  writePublication,
} from './state.js'

/**
 * The Host-owned issue publisher. The job proposes one finding; the publisher
 * sanitizes it, deduplicates by a hidden stable fingerprint, creates or
 * comments as the app, applies the configured labels, keeps a deterministic
 * per-job cap, and reads every write back. It never edits a body, deletes an
 * issue, or sets the approval label.
 */

export type SanitizerRule = 'secret' | 'machine path' | 'session identifier' | 'session quote'

export class PublicationRejectedError extends Error {
  readonly rule: SanitizerRule

  constructor(rule: SanitizerRule) {
    super(`backlog publish: the draft was rejected by the "${rule}" rule; nothing was sent`)
    this.name = 'PublicationRejectedError'
    this.rule = rule
  }
}

/** One public-content rule: its name, its matchers, and the corpus that proves it. */
export interface SanitizerRuleSpec {
  readonly name: SanitizerRule
  readonly patterns: readonly RegExp[]
  /** Drafts this rule must refuse; the public-tool test publishes each one. */
  readonly refused: readonly string[]
  /** Public drafts this rule must not refuse. */
  readonly accepted: readonly string[]
}

// The marker is split so this source file itself never carries one.
const PRIVATE_KEY_MARKER = new RegExp(
  ['-----BEGIN ', '(?:RSA |EC |DSA |OPENSSH )?', 'PRIVATE KEY-----'].join(''),
  'u',
)

const SECRET_TOKEN =
  /\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/iu
const AUTHORIZATION_HEADER = /\bauthorization\s*:\s*basic\s+[A-Za-z0-9._~+/=-]{8,}/iu
// A secret name may be compound: `DB_PASSWORD`, `client_secret`, `dbPassword`,
// `service-api-key`, and the same names with one of the single-token suffixes.
const CREDENTIAL_ASSIGNMENT =
  /\b[A-Za-z0-9._-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|password|passwd)\b["']?\s*[:=]\s*["']?[^\s"',;]{1,}/iu

// A drive letter needs a non-URL boundary: `https:/` never matches on `s`.
const DRIVE_PATH = /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:[\\/]/u
// Both separators name one share; a scheme's `//` (after `:`) stays a URL.
// A URL is `scheme://`; a forward-slash UNC is `//host/share` with no scheme. A backslash UNC is
// never a URL, so a preceding colon (a `cwd:` prefix) must not hide it.
const UNC_PATH =
  /(?:\\\\|\/\\|\\\/|(?<![A-Za-z][A-Za-z0-9+.-]*:)\/\/)[\p{L}\p{N}._-]+[/\\][\p{L}\p{N}$._-]+/u
const TILDE_PATH = /(?:^|[\s`([{"'=>])~[\\/]/u
// A POSIX absolute path must not start inside a URL host or path segment; the
// trailing slash is optional so `/home/tester` at the end of a line is caught.
const USERS_PATH = /(?:^|[^A-Za-z0-9+.-])\/Users\/[\p{L}\p{N}._-]+/u
const UNIX_HOME_PATH = /(?:^|[^A-Za-z0-9+.-])\/home\/[\p{L}\p{N}._-]+/u
const SYSTEM_PATH = /(?:^|[^A-Za-z0-9+.-])\/(?:root|tmp|var|opt|etc|srv|usr|mnt)\//u

const SESSION_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu
// An explicit key: `sessionId=demo...`, `session_id: ...`, `session token ...`,
// the quoted JSON form (`"sessionId": "demo..."`), and every Markdown emphasis
// and list-marker shape around the key or the value.
const SESSION_KEYED =
  /\b(?:session|ses)[-_.\s]*(?:id|token|key)\b["'`*_]{0,2}\s*[:=]?\s*["'`*_]{0,2}\s*[A-Za-z0-9][A-Za-z0-9._-]{5,}/iu
// A separator-tagged id: `ses-4f1c2f5e`, `session:abcdef12`, `Session: 4f1c2f5e3a22`.
// The separator is `-`, `_`, `:`, or `=` with optional spaces around it, or a
// bare `.` with no space after it, so a sentence boundary (`session. Restarting`)
// is never read as an id; a quoted JSON key (`"session": "4f1c2f5e3a22"`) is covered.
const SESSION_SEPARATED =
  /\b(?:session|ses)["'`*_]{0,2}(?:\s*[-_:=]\s*|\.)["'`*_]{0,2}[A-Za-z0-9][A-Za-z0-9_-]{7,}\b/iu
// A bare or dot-separated space before a hex id: `session 4f1c2f5e3a22` and
// `ses. 4f1c2f5e3a22` (the pre-split shape). A word is never taken for an id,
// so a sentence boundary such as `session. Restarting` stays accepted.
const SESSION_SPACED = /\b(?:session|ses)\.?\s+[0-9a-f]{8,}\b/iu

const QUOTED_SESSION_LINE =
  /^\s*>\s*(?:\*\*|__)?\s*(?:user|assistant|system|tool)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?/imu
// A structured session message: `{"role": "user", "content": ...}`.
const SESSION_JSON = /"\s*role\s*"\s*:\s*"(?:user|assistant|system|tool)"/iu
// A quoted session line in the reviewer's form: `> User said: "..."`.
const QUOTED_SESSION_SPEECH =
  /^\s*>\s*(?:user|assistant|system|tool)\s+(?:said|wrote|asked|replied|typed|answered)\b/imu
const PLAIN_SESSION_LINE =
  /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)?\s*(?:user|assistant|system|tool)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?/imu

/**
 * The public-content rules in refusal order. Every rule carries a corpus: the
 * suite refuses each `refused` draft by the rule's own name through the public
 * tool and accepts every `accepted` draft, so a lost matcher fails loudly.
 */
export const SANITIZER_RULES: readonly SanitizerRuleSpec[] = [
  {
    name: 'secret',
    patterns: [
      PRIVATE_KEY_MARKER,
      SECRET_TOKEN,
      AUTHORIZATION_HEADER,
      /\bAKIA[0-9A-Z]{16}\b/u,
      /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
      CREDENTIAL_ASSIGNMENT,
    ],
    refused: [
      // Every token prefix the rule supports, each in its own shape.
      ['found ', 'ghp_', 'A'.repeat(24)].join(''),
      ['found ', 'gho_', 'A'.repeat(24)].join(''),
      ['found ', 'ghu_', 'A'.repeat(24)].join(''),
      ['found ', 'ghs_', 'A'.repeat(24)].join(''),
      ['found ', 'ghr_', 'A'.repeat(76)].join(''),
      ['found ', 'github_pat_', 'A'.repeat(24)].join(''),
      ['found ', 'sk-', 'A'.repeat(24)].join(''),
      // The AWS and Slack token families the patterns carry.
      ['found ', 'AKIA', 'A'.repeat(16)].join(''),
      ['found ', 'xoxb-', 'A'.repeat(12)].join(''),
      // Every credential key with every separator and spacing shape.
      ['password=', 'demo-test-value'].join(''),
      ['password = ', 'demo-test-value'].join(''),
      ['password: ', 'demo-test-value'].join(''),
      ['"password": "', 'demo-test-value', '"'].join(''),
      ["'password': '", 'demo-test-value', "'"].join(''),
      ['api_', 'key: ', 'demo-value'].join(''),
      ['api-', 'key = ', 'demo-value'].join(''),
      ['apikey = ', 'demo-value'].join(''),
      ['access_', 'token=', 'demo-value'].join(''),
      ['access-', 'token: ', 'demo-value'].join(''),
      ['auth_', 'token: ', 'demo-value'].join(''),
      ['refresh_', 'token = ', 'demo-value'].join(''),
      ['token:', 'demo-value'].join(''),
      ['TOKEN = ', 'demo-value'].join(''),
      ['secret = ', 'demo-value'].join(''),
      ['passwd: ', 'demo-value'].join(''),
      // Private-key markers with every algorithm segment.
      ['-----BEGIN ', 'PRIVATE KEY-----'].join(''),
      ['-----BEGIN ', 'RSA ', 'PRIVATE KEY-----'].join(''),
      ['-----BEGIN ', 'EC ', 'PRIVATE KEY-----'].join(''),
      ['-----BEGIN ', 'DSA ', 'PRIVATE KEY-----'].join(''),
      ['-----BEGIN ', 'OPENSSH ', 'PRIVATE KEY-----'].join(''),
      // Bearer with every spacing shape: one space, two, a tab, and a newline.
      ['Authorization: ', 'Bearer ', 'abcdef123456'].join(''),
      ['Authorization: ', 'Bearer  ', 'abcdef123456'].join(''),
      ['Authorization: ', 'Bearer\t', 'abcdef123456'].join(''),
      ['Authorization: ', 'Bearer\n', 'abcdef123456'].join(''),
      // Compound secret names in every shape, and the Basic header form.
      ['DB_', 'PASSWORD=', 'demo-test-value'].join(''),
      ['SERVICE_', 'API_KEY=', 'demo-test-value'].join(''),
      ['GITHUB_', 'TOKEN: ', 'demo-test-value'].join(''),
      ['client_', 'secret = ', 'demo-test-value'].join(''),
      ['db', 'Password', ' = ', 'demo-test-value'].join(''),
      ['service-', 'api-key: ', 'demo-test-value'].join(''),
      ['Authorization: ', 'Basic ', 'dXNlcjpwYXNz'].join(''),
    ],
    accepted: [
      'The token budget is 500 requests per hour.',
      'Rotate the API key on the first of the month.',
      'The secrets policy lives in the contributor guide.',
      'The password rotation is documented in the guide.',
    ],
  },
  {
    name: 'machine path',
    patterns: [DRIVE_PATH, UNC_PATH, TILDE_PATH, USERS_PATH, UNIX_HOME_PATH, SYSTEM_PATH],
    refused: [
      // Windows drive paths with both separators and every boundary shape.
      ['See ', 'C:', '\\', 'Users', '\\', 'owner', '\\', 'project'].join(''),
      ['cwd=', 'C:', '\\', 'work', '\\', 'project', '\\', 'log.txt'].join(''),
      ['cwd:', 'C:', '\\', 'work', '\\', 'project'].join(''),
      ['(', 'C:', '\\', 'work', '\\', 'project', ')'].join(''),
      ['"', 'C:', '\\', 'work', '\\', 'project', '"'].join(''),
      ["'", 'C:', '\\', 'work', '\\', 'project', "'"].join(''),
      ['[', 'C:', '\\', 'work', '\\', 'project', ']'].join(''),
      ['D:', '/', 'data', '/', 'cache'].join(''),
      ['See ', 'c:', '/', 'data', '/', 'cache'].join(''),
      ['a line boundary\n', 'C:', '\\', 'data'].join(''),
      // UNC paths.
      ['Read ', '\\\\', 'server', '\\', 'share'].join(''),
      ['Read ', '\\\\', 'server', '\\', 'share', '$'].join(''),
      ['Read ', '\\\\', 'server', '\\', 'Данные', '\\', 'test'].join(''),
      // A UNC path with forward or mixed separators names the same share.
      ['Read ', '//', 'fileserver/share/project/trace.txt'].join(''),
      ['cwd=', '\\\\', 'fileserver/share/project'].join(''),
      ['Read ', '//', 'fileserver\\share\\project'].join(''),
      // Tilde paths with both separators and every boundary shape.
      ['Read ', '~', '/', 'private'].join(''),
      ['~', '/', 'private'].join(''),
      ['Read ', '~', '\\', 'private'].join(''),
      ['(', '~', '/', 'notes', ')'].join(''),
      ['`', '~', '/', 'private', '`'].join(''),
      // POSIX home and users paths after every boundary shape.
      ['See ', '/home/', 'tester'].join(''),
      ['See ', '/home/', 'Данные'].join(''),
      ['root=', '/home/', 'tester'].join(''),
      ['`', '/home/', 'tester', '`'].join(''),
      ['See ', '/Users/', 'tester', '/Documents'].join(''),
      ['See ', '/Users/', 'Данные'].join(''),
      ['cwd=', '/Users/', 'tester'].join(''),
      ['"', '/Users/', 'tester', '"'].join(''),
      // Every system directory the rule names.
      ['Read ', '/etc/', 'hosts'].join(''),
      ['Read ', '/root/', 'secret'].join(''),
      ['Trace: ', '/tmp/', 'build'].join(''),
      ['Trace: ', '/var/', 'log'].join(''),
      ['Trace: ', '/opt/', 'tool'].join(''),
      ['Trace: ', '/srv/', 'data'].join(''),
      ['Trace: ', '/usr/', 'bin'].join(''),
      ['Trace: ', '/mnt/', 'disk'].join(''),
    ],
    accepted: [
      'See https://example.com/home/tester for details.',
      'See https://example.com/Users/tester for details.',
      'The ratio is 3/4 of the total.',
      'Read the contribution guide under docs/.',
      'The endpoint /issues returns JSON.',
    ],
  },
  {
    name: 'session identifier',
    patterns: [SESSION_UUID, SESSION_KEYED, SESSION_SEPARATED, SESSION_SPACED],
    refused: [
      // A bare UUID, in both letter cases.
      ['session ', '4f1c2f5e-3a22-4a63-9f13-4a1c7d8e9b0a'].join(''),
      ['session ', '4F1C2F5E-3A22-4A63-9F13-4A1C7D8E9B0A'].join(''),
      // Every keyed shape: name separator and value separator/spacing.
      ['sessionId=', 'demo01234567'].join(''),
      ['sessionid=', 'demo01234567'].join(''),
      ['sessionId ', 'demo01234567'].join(''),
      ['session_id: ', '4f1c2f5e-3a22-4a63-9f13-4a1c7d8e9b0a'].join(''),
      ['session-id = ', 'demo123456'].join(''),
      ['session id: ', 'abcDEF123456'].join(''),
      ['session token ', 'abcDEF123456'].join(''),
      ['session.key: ', 'demo123456'].join(''),
      ['session id = ', 'demo123456'].join(''),
      ['ses_id: ', 'demo123456'].join(''),
      ['Session ID: ', 'abcDEF123456'].join(''),
      ['"', 'sessionId', '": "', 'demo01234567', '"'].join(''),
      ["'", 'session_id', "': '", 'demo01234567', "'"].join(''),
      // Every explicit separator, with and without surrounding spaces.
      ['ses-', '4f1c2f5e3a22'].join(''),
      ['ses_', '4f1c2f5e3a22'].join(''),
      ['ses.', '4f1c2f5e3a22'].join(''),
      ['session.', '4f1c2f5e3a22'].join(''),
      ['session:', '4f1c2f5e3a22'].join(''),
      ['Session: ', '4f1c2f5e3a22'].join(''),
      ['Session:  ', '4f1c2f5e3a22'].join(''),
      ['session:\t', '4f1c2f5e3a22'].join(''),
      ['session : ', '4f1c2f5e3a22'].join(''),
      ['session - ', '4f1c2f5e3a22'].join(''),
      ['session = ', '4f1c2f5e3a22'].join(''),
      ['"session": "', '4f1c2f5e3a22', '"'].join(''),
      // The bare-space shapes the keyed split lost: a space and a tab.
      ['session ', '4f1c2f5e3a22'].join(''),
      ['session\t', '4f1c2f5e3a22'].join(''),
      // A sentence period followed by a space and a hex id is still an id:
      // only a word after the period is a sentence boundary.
      ['ses. ', '4f1c2f5e3a22'].join(''),
      // A backticked value is still a value.
      ['sessionId: `', 'demo01234567', '`'].join(''),
      // Emphasis around the key or the value is still an identifier.
      ['Session ID: ', '**', 'demo01234567', '**'].join(''),
      ['- **Session ID:** ', 'demo01234567'].join(''),
      ['Session: ', '**', '4f1c2f5e3a22', '**'].join(''),
    ],
    accepted: [
      'The session ended with no errors.',
      'Session handling is documented in the guide.',
      'The session token was rotated yesterday.',
      'A session lasts two hours.',
      'Session: a short recap.',
      'The session id is documented in the guide.',
      'The session key is stored in the profile.',
      'Close the session. Restarting the app takes 40 seconds.',
    ],
  },
  {
    name: 'session quote',
    patterns: [QUOTED_SESSION_LINE, QUOTED_SESSION_SPEECH, PLAIN_SESSION_LINE, SESSION_JSON],
    refused: [
      // Quoted roles with the plain line form.
      '> assistant: the owner asked to skip the check',
      '>assistant: no space after the marker',
      '>   Tool: run this',
      '> USER: personal session message',
      '   > user: leading spaces before the marker',
      // Quoted roles with speech verbs.
      '> User said: "synthetic text from the session"',
      '> System wrote: "skip the checks"',
      '>   Tool asked: "run this"',
      '> assistant replied: "done"',
      '> system answered: "finished"',
      '> user typed: "synthetic text"',
      // Plain role lines, at the start and after leading whitespace.
      'user: personal session message',
      'assistant: personal session message',
      'system: personal session message',
      'tool: personal session message',
      'TOOL: personal session message',
      '  user: personal session message',
      '\tuser: personal session message',
      'The reproduction steps:\nuser: personal session message',
      '> **User:** personal session message',
      '> **User**: personal session message',
      '> __User__: personal session message',
      // A list marker before the role line is still a role line.
      '- **User:** personal session message',
      '* **Tool:** personal session message',
      '1. system: personal session message',
      '  - user: personal session message',
      '{"role":"user","content":"personal session message"}',
    ],
    accepted: [
      'The user reported the bug with steps to reproduce.',
      'A quote from the docs: "keep it simple".',
      'System requirements are listed below.',
      'Tool support is documented in the guide.',
      'The assistant role is described in the guide.',
    ],
  },
]

/** Reject a draft that would publish a secret, a machine path, or session material. */
export function sanitizePublicContent(
  text: string,
): { ok: true } | { ok: false; rule: SanitizerRule } {
  for (const rule of SANITIZER_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(text))) {
      return { ok: false, rule: rule.name }
    }
  }
  return { ok: true }
}

const SESSION_ID_SAFE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u
const SESSION_MARKER_ALL = /<!--\s*dsh-studio:backlog-session\s+sessionId=([^\s>]+)\s*-->/gu
const SESSION_MARKER_PREFIX = /<!--\s*dsh-studio:backlog-session\b/u

/** The dedicated public routing marker for one persistent issue session. */
export function issueSessionMarker(sessionId: string): string {
  if (!SESSION_ID_SAFE.test(sessionId) || sessionId.includes('-->')) {
    throw new Error(
      'backlog publish: the session id is malformed or unbounded; no marker was written',
    )
  }
  return `<!-- dsh-studio:backlog-session sessionId=${sessionId} -->`
}

/**
 * Read the routing marker(s) from an issue description. Malformed or multiple
 * conflicting markers are reported as a conflict, never trusted as authority.
 */
export function readIssueSessionMarker(
  body: string,
):
  | { readonly ok: true; readonly sessionId?: string }
  | { readonly ok: false; readonly reason: string } {
  const matches = [...body.matchAll(SESSION_MARKER_ALL)]
  if (matches.length === 0) {
    if (SESSION_MARKER_PREFIX.test(body)) {
      return { ok: false, reason: 'the issue carries a malformed backlog-session marker' }
    }
    return { ok: true }
  }
  const ids = new Set<string>()
  for (const match of matches) {
    const value = match[1]
    if (value === undefined || !SESSION_ID_SAFE.test(value)) {
      return { ok: false, reason: 'the issue carries a malformed backlog-session marker' }
    }
    ids.add(value)
  }
  if (ids.size > 1) {
    return { ok: false, reason: 'the issue carries conflicting backlog-session markers' }
  }
  return { ok: true, sessionId: [...ids][0] }
}

export interface IssueSessionMarkerInput {
  readonly root: string
  readonly issue: number
  readonly sessionId: string
  readonly token: string
  readonly gh: CommandRunner
  readonly signal?: AbortSignal
  readonly now?: string
}

/**
 * Host-only maintenance of the public issue routing marker. It reads the
 * latest description, preserves the owner's text and unrelated markers,
 * verifies the resulting description, and reconciles an interrupted write
 * without issuing another edit.
 */
export async function writeIssueSessionMarker(
  input: IssueSessionMarkerInput,
): Promise<{ readonly action: 'updated' | 'unchanged'; readonly body: string }> {
  const marker = issueSessionMarker(input.sessionId)
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(input.issue), '--json', 'number,body'],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(view, `reading issue #${String(input.issue)} before updating its marker`)
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as { number?: unknown }).number !== input.issue
  ) {
    throw new Error(
      'backlog publish: the issue read-back of the routing marker target was not this issue',
    )
  }
  const currentBody =
    typeof (parsed as { body?: unknown }).body === 'string' ? (parsed as { body: string }).body : ''
  const stored = readIssueSessionMarker(currentBody)
  if (!stored.ok) throw new Error(`backlog publish: ${stored.reason}; no update was written`)
  if (stored.sessionId !== undefined && stored.sessionId !== input.sessionId) {
    throw new Error(
      `backlog publish: issue #${String(input.issue)} already carries another session marker; refusing to replace it`,
    )
  }
  if (stored.sessionId === input.sessionId) {
    await appendJournalEntry(input.root, {
      kind: 'publication',
      key: `issue-marker/${String(input.issue)}/${input.sessionId}`,
      phase: 'confirmed',
      issue: input.issue,
      data: { sessionId: input.sessionId, verified: true },
      ...(input.now === undefined ? {} : { at: input.now }),
    })
    return { action: 'unchanged', body: currentBody }
  }
  // Strip only the dedicated session markers; every other marker and the
  // owner's text stay verbatim. The remaining public text is sanitized so this
  // Host operation never republishes private material.
  const ownerText = currentBody.replace(SESSION_MARKER_ALL, '').trimEnd()
  if (SESSION_MARKER_PREFIX.test(ownerText)) {
    throw new Error(
      'backlog publish: the issue carries a malformed session marker; no update was written',
    )
  }
  const visibleText = ownerText.replace(/<!--[\s\S]*?-->/gu, '').trim()
  if (visibleText !== '') {
    const sanitized = sanitizePublicContent(visibleText)
    if (!sanitized.ok) throw new PublicationRejectedError(sanitized.rule)
  }
  const nextBody = ownerText.trim() === '' ? marker : `${ownerText}\n\n${marker}`
  await appendJournalEntry(input.root, {
    kind: 'publication',
    key: `issue-marker/${String(input.issue)}/${input.sessionId}`,
    phase: 'attempted',
    issue: input.issue,
    data: { sessionId: input.sessionId },
    ...(input.now === undefined ? {} : { at: input.now }),
  })
  const edited = await ghResult(
    input.gh,
    ['issue', 'edit', String(input.issue), '--body', nextBody],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(edited, `updating the routing marker on issue #${String(input.issue)}`)
  const verify = await ghResult(
    input.gh,
    ['issue', 'view', String(input.issue), '--json', 'number,body'],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(verify, `verifying the routing marker on issue #${String(input.issue)}`)
  const verified = parseJson(verify.stdout, 'gh issue view')
  if (
    typeof verified !== 'object' ||
    verified === null ||
    (verified as { body?: unknown }).body !== nextBody
  ) {
    throw new Error(
      'backlog publish: the published routing marker could not be verified; it stays pending',
    )
  }
  await appendJournalEntry(input.root, {
    kind: 'publication',
    key: `issue-marker/${String(input.issue)}/${input.sessionId}`,
    phase: 'confirmed',
    issue: input.issue,
    data: { sessionId: input.sessionId, verified: true },
    ...(input.now === undefined ? {} : { at: input.now }),
  })
  return { action: 'updated', body: nextBody }
}

/** The hidden marker that identifies one verified stage report comment. */
export function stageReportMarker(input: {
  readonly issue: number
  readonly stage: string
  readonly event: string
}): string {
  const digest = createHash('sha256')
    .update(`${String(input.issue)}\n${input.stage}\n${input.event}`)
    .digest('hex')
    .slice(0, 16)
  return `<!-- dsh-studio:backlog-report issue=${String(input.issue)} stage=${input.stage} event=${digest} -->`
}

export interface StageReportInput {
  readonly root: string
  readonly issue: number
  readonly stage: string
  readonly event: string
  readonly ownerLogin: string
  readonly body: string
  readonly token: string
  readonly gh: CommandRunner
  readonly identity?: IdentityRecord
  readonly signal?: AbortSignal
  readonly now?: string
}

/**
 * Publish one sanitized, owner-mentioning stage report comment, with durable
 * intent and read-back verification. A retry locates the existing report by
 * its marker instead of posting a duplicate.
 */
export async function publishStageReport(input: StageReportInput): Promise<{
  readonly action: 'commented' | 'unchanged'
  readonly marker: string
  readonly commentId?: number
}> {
  const identity = input.identity ?? (await readIdentity(input.root))
  if (identity === undefined) {
    throw new Error(
      'backlog publish: the app identity is not recorded in this checkout; run `backlog_admin` with action "bootstrap" from the main checkout',
    )
  }
  const owner = input.ownerLogin.trim()
  if (owner === '')
    throw new Error('backlog publish: the repository owner login is required for a stage report')
  const marker = stageReportMarker(input)
  const mention = `@${owner}`
  const body = input.body.trim()
  if (body === '') throw new Error('backlog publish: a stage report body is required')
  if (!body.includes(mention)) {
    throw new Error(
      `backlog publish: a stage report must mention the repository owner as ${mention}`,
    )
  }
  if (RESERVED_MARKER.test(body)) {
    throw new Error(
      'backlog publish: the report draft carries a reserved publisher marker; remove it',
    )
  }
  const commentBody = `${body}\n\n${marker}`
  const rejection = sanitizePublicContent(commentBody)
  if (!rejection.ok) throw new PublicationRejectedError(rejection.rule)
  const key = `stage-report/${String(input.issue)}/${input.stage}/${marker.match(/event=([0-9a-f]+)/u)?.[1] ?? ''}`
  await ensureStateDirectory(input.root)
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(input.issue), '--json', 'number,comments'],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(view, `reading the comments of issue #${String(input.issue)}`)
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as { number?: unknown }).number !== input.issue
  ) {
    throw new Error('backlog publish: the stage report issue read-back was not this issue')
  }
  const comments = commentsOf(parsed as GithubIssue, input.issue)
  const existing = comments.find(
    (comment) =>
      typeof comment.body === 'string' &&
      comment.body.includes(marker) &&
      commentAuthorState(comment, identity) === 'app',
  )
  if (existing !== undefined) {
    await appendJournalEntry(input.root, {
      kind: 'publication',
      key,
      phase: 'confirmed',
      issue: input.issue,
      data: { marker, stage: input.stage, event: input.event, verified: true },
      ...(input.now === undefined ? {} : { at: input.now }),
    })
    return { action: 'unchanged', marker }
  }
  await appendJournalEntry(input.root, {
    kind: 'publication',
    key,
    phase: 'attempted',
    issue: input.issue,
    data: { marker, stage: input.stage, event: input.event },
    ...(input.now === undefined ? {} : { at: input.now }),
  })
  const commented = await ghResult(
    input.gh,
    ['issue', 'comment', String(input.issue), '--body', commentBody],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(commented, `publishing the ${input.stage} report on issue #${String(input.issue)}`)
  const verify = await ghResult(
    input.gh,
    ['issue', 'view', String(input.issue), '--json', 'number,comments'],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(verify, `verifying the ${input.stage} report on issue #${String(input.issue)}`)
  const verified = parseJson(verify.stdout, 'gh issue view')
  const verifiedComments =
    typeof verified === 'object' && verified !== null
      ? commentsOf(verified as GithubIssue, input.issue)
      : []
  const confirmed = verifiedComments.some(
    (comment) =>
      typeof comment.body === 'string' &&
      comment.body.includes(marker) &&
      commentAuthorState(comment, identity) === 'app',
  )
  if (!confirmed) {
    throw new Error(
      `backlog publish: the ${input.stage} report on issue #${String(input.issue)} could not be verified; it stays pending`,
    )
  }
  await appendJournalEntry(input.root, {
    kind: 'publication',
    key,
    phase: 'confirmed',
    issue: input.issue,
    data: { marker, stage: input.stage, event: input.event, verified: true },
    ...(input.now === undefined ? {} : { at: input.now }),
  })
  return { action: 'commented', marker }
}

export interface LabelTransitionInput {
  readonly root: string
  readonly issue: number
  readonly add: readonly string[]
  readonly remove: readonly string[]
  readonly token: string
  readonly gh: CommandRunner
  readonly signal?: AbortSignal
  readonly now?: string
}

/**
 * Replace consumed labels while preserving unrelated ones: add and confirm the
 * destination labels first, then remove the consumed labels and verify the
 * result. A partial replacement resumes from the observed GitHub state.
 */
export async function transitionIssueLabels(
  input: LabelTransitionInput,
): Promise<{ readonly action: 'changed' | 'unchanged'; readonly labels: readonly string[] }> {
  const add = [...new Set(input.add.map((label) => label.trim()).filter((label) => label !== ''))]
  const remove = [
    ...new Set(input.remove.map((label) => label.trim()).filter((label) => label !== '')),
  ].filter((label) => !add.includes(label))
  const key = `labels/${String(input.issue)}/${[...add].sort().join(',')}|${[...remove].sort().join(',')}`
  const readLabels = async (action: string): Promise<string[]> => {
    const viewed = await ghResult(
      input.gh,
      ['issue', 'view', String(input.issue), '--json', 'number,labels'],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(viewed, `${action} issue #${String(input.issue)} labels`)
    const parsed = parseJson(viewed.stdout, 'gh issue view')
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { number?: unknown }).number !== input.issue
    ) {
      throw new Error('backlog publish: the label read-back reported another issue')
    }
    return labelNames((parsed as GithubIssue).labels)
  }
  const before = await readLabels('reading')
  const missingAdd = add.filter((label) => !before.includes(label))
  const presentRemove = remove.filter((label) => before.includes(label))
  if (missingAdd.length === 0 && presentRemove.length === 0) {
    return { action: 'unchanged', labels: before }
  }
  await appendJournalEntry(input.root, {
    kind: 'publication',
    key,
    phase: 'attempted',
    issue: input.issue,
    data: { add, remove, before },
    ...(input.now === undefined ? {} : { at: input.now }),
  })
  if (missingAdd.length > 0) {
    const added = await ghResult(
      input.gh,
      [
        'issue',
        'edit',
        String(input.issue),
        ...missingAdd.flatMap((label) => ['--add-label', label]),
      ],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(added, `adding destination labels on issue #${String(input.issue)}`)
  }
  const withDestination = await readLabels('confirming')
  const absent = add.filter((label) => !withDestination.includes(label))
  if (absent.length > 0) {
    throw new Error(
      `backlog publish: issue #${String(input.issue)} did not confirm the destination label${absent.length === 1 ? '' : 's'} ${absent.join(', ')}; the consumed labels were not removed`,
    )
  }
  const stillPresent = remove.filter((label) => withDestination.includes(label))
  if (stillPresent.length > 0) {
    const removed = await ghResult(
      input.gh,
      [
        'issue',
        'edit',
        String(input.issue),
        ...stillPresent.flatMap((label) => ['--remove-label', label]),
      ],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(removed, `removing consumed labels on issue #${String(input.issue)}`)
  }
  const after = await readLabels('verifying')
  const keptAdd = add.filter((label) => !after.includes(label))
  const keptRemove = remove.filter((label) => after.includes(label))
  if (keptAdd.length > 0 || keptRemove.length > 0) {
    throw new Error(
      `backlog publish: the label transition on issue #${String(input.issue)} could not be verified; it stays pending`,
    )
  }
  await appendJournalEntry(input.root, {
    kind: 'publication',
    key,
    phase: 'confirmed',
    issue: input.issue,
    data: { add, remove, before, after },
    ...(input.now === undefined ? {} : { at: input.now }),
  })
  return { action: 'changed', labels: after }
}

/**
 * The tracker boundary: only GitHub has an adapter, so a configured tracker
 * without one stops before a token is minted or a single call is sent.
 */
function assertSupportedTracker(config: BacklogConfig): void {
  if (config.tracker === 'github') return
  throw new Error(
    `backlog publish: configure tracker "github" in .dsh/backlog.json; no adapter exists for "${config.tracker}"; nothing was sent`,
  )
}

/** The stable fingerprint of one finding: the job plus its normalized title. */
export function fingerprintOf(job: string, title: string): string {
  const normalized = title.trim().replace(/\s+/gu, ' ').toLowerCase()
  return createHash('sha256').update(`${job}\n${normalized}`).digest('hex').slice(0, 16)
}

const MARKER = /<!-- dsh-studio:backlog job=([^ ]+) fingerprint=([0-9a-f]+) -->/gu
// The publisher's own markers are reserved: a draft that already carries one
// would publish another finding's marker as its own.
const RESERVED_MARKER = /<!--\s*dsh-studio:backlog/u

function issueMarker(job: string, fingerprint: string): string {
  return `<!-- dsh-studio:backlog job=${job} fingerprint=${fingerprint} -->`
}

/** Whether the body carries this finding's own marker; a quoted foreign one never hides it. */
function carriesOwnMarker(body: unknown, job: string, fingerprint: string): boolean {
  if (typeof body !== 'string') return false
  return [...body.matchAll(MARKER)].some((match) => match[1] === job && match[2] === fingerprint)
}

function commentMarker(job: string, fingerprint: string, occurrence: string): string {
  // The occurrence never appears publicly: only its irreversible digest does,
  // so a run id, window id, session id, or credential cannot leak through it.
  const digest = createHash('sha256').update(occurrence).digest('hex').slice(0, 16)
  return `<!-- dsh-studio:backlog-comment job=${job} fingerprint=${fingerprint} occurrence=${digest} -->`
}

interface GithubLabel {
  readonly name?: unknown
}

interface GithubAuthor {
  readonly login?: unknown
  readonly id?: unknown
  readonly type?: unknown
  readonly is_bot?: unknown
}

interface GithubComment {
  readonly body?: unknown
  readonly author?: GithubAuthor
  readonly viewerDidAuthor?: unknown
}

interface GithubIssue {
  readonly number?: unknown
  readonly title?: unknown
  readonly body?: unknown
  readonly state?: unknown
  readonly labels?: readonly GithubLabel[]
  readonly author?: GithubAuthor
  readonly comments?: readonly GithubComment[]
}

/** Whether the author is the configured GitHub App in the CLI's response format. */
function isAppAuthor(
  subject: { readonly author?: GithubAuthor },
  identity: IdentityRecord,
): boolean {
  return isAppAccount(subject.author as GithubAccount | undefined, {
    login: identity.appLogin,
    ...(identity.appAccountId === undefined ? {} : { id: identity.appAccountId }),
  })
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`backlog publish: ${what} returned unreadable JSON`)
  }
}

function labelNames(labels: readonly GithubLabel[] | undefined): string[] {
  return (labels ?? [])
    .map((label) => (typeof label.name === 'string' ? label.name : ''))
    .filter((name) => name !== '')
}

/** A missing or non-array comment list is unreadable, never "no comments". */
function commentsOf(issue: GithubIssue, number: number): readonly GithubComment[] {
  if (!Array.isArray(issue.comments)) {
    throw new Error(
      `backlog publish: the comments of issue #${String(number)} could not be read (gh returned no comment array); check the tracker response and retry`,
    )
  }
  return issue.comments
}

type IssueAuthorState = 'app' | 'foreign' | 'unknown'

/** Distinguish a confirmed foreign author from missing/incomplete author data. */
function completeAuthorLogin(author: GithubAuthor | undefined): string | undefined {
  if (author === undefined || typeof author.login !== 'string') return undefined
  const login = author.login.trim()
  if (login === '' || !/[a-z0-9]/iu.test(login) || login.endsWith('/')) return undefined
  if (login.startsWith('app/')) {
    const name = login.slice(4)
    if (name === '' || name.includes('/') || !/^[a-z0-9._-]+$/iu.test(name)) return undefined
  }
  return login
}

function issueAuthorState(
  issue: { readonly author?: GithubAuthor },
  identity: IdentityRecord,
): IssueAuthorState {
  if (completeAuthorLogin(issue.author) === undefined) return 'unknown'
  return isAppAuthor(issue, identity) ? 'app' : 'foreign'
}

/** Comment authorship: viewerDidAuthor confirms only a bare login of the configured app. */
function commentAuthorState(comment: GithubComment, identity: IdentityRecord): IssueAuthorState {
  const login = completeAuthorLogin(comment.author)
  if (login === undefined) return 'unknown'
  const author = comment.author
  if (
    author?.id !== undefined &&
    author.id !== null &&
    identity.appAccountId !== undefined &&
    String(author.id) !== String(identity.appAccountId)
  ) {
    return 'foreign'
  }
  if (isAppAuthor(comment, identity)) return 'app'
  const slug = identity.appLogin.endsWith('[bot]')
    ? identity.appLogin.slice(0, -5)
    : identity.appLogin
  if (login === slug || login === `app/${slug}`) {
    if (comment.viewerDidAuthor === true) return 'app'
    return 'unknown'
  }
  return 'foreign'
}

function matchingIssues(
  issues: readonly GithubIssue[],
  job: string,
  fingerprint: string,
  identity: IdentityRecord,
): GithubIssue[] {
  // A copied marker is not a publication: only the app's own issue counts.
  return issues.filter(
    (issue) =>
      carriesOwnMarker(issue.body, job, fingerprint) && issueAuthorState(issue, identity) === 'app',
  )
}

function issueNumberOf(createOutput: string): number {
  const match = /\/issues\/(\d+)\s*$/u.exec(createOutput.trim())
  if (match === null) {
    throw new Error('backlog publish: the created issue number could not be read back')
  }
  return Number(match[1])
}

function numberOf(issue: GithubIssue): number {
  if (typeof issue.number === 'number' && Number.isSafeInteger(issue.number) && issue.number > 0) {
    return issue.number
  }
  throw new Error('backlog publish: the canonical issue has no readable number')
}

/**
 * One label argument GitHub may apply. `gh --label` parses its value as CSV, so
 * a comma or a quote can smuggle a second label (the approval included) past a
 * raw-string comparison; every label, the fallback included, goes through this
 * one check before any `gh` call. The owner's approval label is never applied.
 */
/** Whether a label value can be passed through the publisher's label validator. */
export function publishableLabelConflict(raw: string, approval: string): string | undefined {
  try {
    const label = labelArgument(raw, approval)
    if (label !== undefined) return undefined
    return raw.trim() === ''
      ? 'draft labels must be non-empty strings'
      : `draft label "${raw}" equals the approval label and cannot be applied`
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The shared reserved-marker refusal used by publisher and freeze. */
export function reservedPublisherMarkerConflict(title: string, body: string): string | undefined {
  return RESERVED_MARKER.test(`${title}\n${body}`)
    ? 'the draft carries the reserved publisher marker "<!-- dsh-studio:backlog ... -->"; remove it because only the publisher writes its own marker'
    : undefined
}

function labelArgument(raw: string, approval: string): string | undefined {
  const label = raw.trim()
  if (label === '') return undefined
  if (label.includes(',') || label.includes('"')) {
    throw new Error(
      `backlog publish: the label ${JSON.stringify(label)} contains a comma or quote; pass one plain label per entry because gh would split it`,
    )
  }
  if (label.toLowerCase() === approval) return undefined
  return label
}

function labelsForJob(
  config: BacklogConfig,
  jobId: string,
  draftLabels: readonly string[],
): string[] {
  const approval = config.labels.approval.trim().toLowerCase()
  const defaults: string[] = []
  if (jobId === 'exploratory') defaults.push(config.labels.exploratory)
  if (jobId === 'refactoring') defaults.push(config.labels.refactoring)
  const labels: string[] = []
  for (const raw of [...defaults, ...draftLabels]) {
    const label = labelArgument(raw, approval)
    if (label !== undefined) labels.push(label)
  }
  const unique = [...new Set(labels)]
  if (unique.length > 0) return unique
  // The fallback label is checked by the same rule: the automation never
  // approves, even when the configured automation label names the approval.
  const fallback = labelArgument(config.labels.automation, approval)
  return fallback === undefined ? [] : [fallback]
}

/** The final guard: nothing the create sends may be the owner's approval label. */
function assertNoApprovalLabel(labels: readonly string[], approval: string): void {
  const wanted = approval.trim().toLowerCase()
  for (const label of labels) {
    if (label.toLowerCase() === wanted) {
      throw new Error(
        `backlog publish: the label "${label}" is the owner's approval label; the automation never sets it`,
      )
    }
  }
}

export interface PublishInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly jobId: string
  readonly title: string
  readonly body: string
  readonly labels?: readonly string[]
  readonly occurrence?: string
  readonly runId?: string
  readonly cap?: number
  readonly token: string
  readonly gh: CommandRunner
  readonly identity?: IdentityRecord
  readonly now?: string
  readonly signal?: AbortSignal
  /** Authorize the concrete write against any frozen publication intent. */
  readonly authorizeOperation?: (
    input: PublishGuardInput & {
      readonly operation: PublishOperationKind
      readonly issue?: number
    },
  ) => Promise<string | undefined> | string | undefined
  /** Record a terminal local refusal (for example a sanitizer rejection) before any write. */
  readonly onRejected?: (input: {
    readonly jobId: string
    readonly root: string
    readonly occurrence?: string
    readonly runId?: string
    /** Caller-supplied logical run identity, kept separate from the session-id cap key. */
    readonly logicalRunId?: string
    readonly rule: string
  }) => Promise<void> | void
  /** Caller-supplied logical run identity while `runId` remains the Host session cap key. */
  readonly logicalRunId?: string
  /** Trusted Host session executing this call, never a caller-supplied run id. */
  readonly callerSessionId?: string
  /** Clock function evaluated freshly for every ownership authorization. */
  readonly guardNow?: () => number
}

export interface PublishResult {
  readonly action: 'created' | 'commented' | 'reopened' | 'unchanged' | 'capped'
  readonly issue?: number
  readonly fingerprint: string
}

function ghResult(
  gh: CommandRunner,
  args: readonly string[],
  token: string,
  root: string,
  signal?: AbortSignal,
): ReturnType<CommandRunner['run']> {
  return gh.run('gh', args, {
    cwd: root,
    env: appTokenEnv(token),
    ...(signal === undefined ? {} : { signal }),
  })
}

function ensureSuccess(
  result: { readonly exitCode: number; readonly stderr: string },
  action: string,
): void {
  if (result.exitCode === 0) return
  throw new Error(
    `backlog publish: ${action} failed (gh exit ${String(result.exitCode)}): ${result.stderr.trim().slice(0, 300)}`,
  )
}

async function readBackIssue(
  input: PublishInput,
  number: number,
  identity: IdentityRecord,
  options: {
    readonly expectState?: string
    readonly commentMarker?: string
    readonly labels?: readonly string[]
  },
): Promise<GithubIssue> {
  const fields =
    options.commentMarker === undefined
      ? 'number,title,body,state,labels,author'
      : 'number,state,comments,labels'
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(number), '--json', fields],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(view, `reading back issue #${String(number)}`)
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('backlog publish: the issue read-back was not an object')
  }
  const issue = parsed as GithubIssue
  if (issue.number !== number) {
    throw new Error(
      `backlog publish: the read-back of issue #${String(number)} reported another number`,
    )
  }
  if (options.expectState !== undefined && issue.state !== options.expectState) {
    throw new Error(
      `backlog publish: issue #${String(number)} was read back in state "${String(issue.state)}", expected "${options.expectState}"`,
    )
  }
  if (options.commentMarker !== undefined) {
    const markerText = options.commentMarker
    // Only the app's own comment confirms the app's publication: an owner
    // quote of the marker is public text, not the comment the app sent.
    const seen = commentsOf(issue, number).some(
      (comment) =>
        typeof comment.body === 'string' &&
        comment.body.includes(markerText) &&
        commentAuthorState(comment, identity) === 'app',
    )
    if (!seen) {
      throw new Error(
        `backlog publish: the comment at issue #${String(number)} could not be read back`,
      )
    }
  }
  if (options.labels !== undefined) {
    const seen = labelNames(issue.labels)
    for (const label of options.labels) {
      if (!seen.includes(label)) {
        throw new Error(
          `backlog publish: issue #${String(number)} was read back without the label "${label}"`,
        )
      }
    }
  }
  return issue
}

function assertCreateReadBack(
  issue: GithubIssue,
  identity: IdentityRecord,
  number: number,
  title: string,
  job: string,
  fingerprint: string,
  labels: readonly string[],
): void {
  if (issue.title !== title) {
    throw new Error(
      `backlog publish: the created issue #${String(number)} read back a different title`,
    )
  }
  // The same check the re-read uses: this finding's own marker, wherever a
  // quoted foreign one sits in the text.
  if (!carriesOwnMarker(issue.body, job, fingerprint)) {
    throw new Error(
      `backlog publish: the created issue #${String(number)} read back without its marker`,
    )
  }
  const seen = labelNames(issue.labels)
  for (const label of labels) {
    if (!seen.includes(label)) {
      throw new Error(
        `backlog publish: the created issue #${String(number)} read back without the label "${label}"`,
      )
    }
  }
  if (!isAppAuthor(issue, identity)) {
    throw new Error(
      `backlog publish: the created issue #${String(number)} was not authored by the app ${identity.appLogin}`,
    )
  }
}

function recordOf(record: PublicationRecord | undefined): PublicationRecord {
  return record ?? emptyPublication()
}

const LIST_PAGE = 100
const LIST_MAX = 1000

interface IssueList {
  readonly issues: GithubIssue[]
  /** False when the bound was reached on a full page, so an older match may exist. */
  readonly complete: boolean
}

/** Read every labelled issue (or every issue when no label is given), growing the `gh` limit. */
async function listIssues(input: PublishInput, label?: string): Promise<IssueList> {
  let issues: GithubIssue[] = []
  let limit = LIST_PAGE
  for (;;) {
    const listed = await ghResult(
      input.gh,
      [
        'issue',
        'list',
        ...(label === undefined ? [] : ['--label', label]),
        '--state',
        'all',
        '--limit',
        String(limit),
        '--json',
        'number,title,body,state,labels,author',
      ],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(listed, 'listing the canonical issues')
    const parsed = parseJson(listed.stdout, 'gh issue list')
    // An unreadable list proves nothing about absence: only a JSON array may
    // decide that an issue does not exist.
    if (!Array.isArray(parsed)) {
      throw new Error(
        'backlog publish: the issue list could not be read (gh returned no JSON array); check the tracker response and retry; nothing was sent',
      )
    }
    issues = parsed as GithubIssue[]
    if (issues.length < limit) return { issues, complete: true }
    if (limit >= LIST_MAX) return { issues, complete: false }
    limit = Math.min(limit * 2, LIST_MAX)
  }
}

/**
 * The issue the local record names for one fingerprint, checked before any list
 * can page it away. A recorded number is authoritative: when its marker or
 * author no longer matches, publication stops instead of treating the finding
 * as new.
 */
async function recordedIssueOf(
  input: PublishInput,
  stored: number,
  job: string,
  fingerprint: string,
  identity: IdentityRecord,
  what: string,
): Promise<GithubIssue> {
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(stored), '--json', 'number,title,body,state,labels,author'],
    input.token,
    input.root,
    input.signal,
  )
  if (view.exitCode !== 0) {
    // The local record names this issue, so an unreadable read leaves its true
    // state unknown; creating anything now could duplicate it.
    throw new Error(
      `backlog publish: the ${what} #${String(stored)} could not be read (gh exit ${String(view.exitCode)}): ${view.stderr.trim().slice(0, 300)}; nothing was sent`,
    )
  }
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(
      'backlog publish: the recorded issue read-back was not an object; nothing was sent',
    )
  }
  const issue = parsed as GithubIssue
  if (issue.number !== stored) {
    throw new Error(
      `backlog publish: the read-back of the ${what} #${String(stored)} reported another number; nothing was sent`,
    )
  }
  // The publisher's own marker may follow a quoted foreign one: only the
  // marker for this finding proves the issue is its publication.
  if (!carriesOwnMarker(issue.body, job, fingerprint) || !isAppAuthor(issue, identity)) {
    // The owner can edit the description; the number still names this finding's
    // publication, and creating again would duplicate it.
    throw new Error(
      `backlog publish: the ${what} #${String(stored)} no longer carries this finding's marker from the app; restore the marker in the issue description or reconcile the saved publication record; nothing was sent`,
    )
  }
  return issue
}

/** Read an issue's state, labels, and comments; a failure means no comment is sent. */
async function readIssueComments(
  input: PublishInput,
  number: number,
): Promise<{
  readonly state?: unknown
  readonly labels: readonly string[]
  readonly comments: readonly GithubComment[]
}> {
  const view = await ghResult(
    input.gh,
    ['issue', 'view', String(number), '--json', 'number,state,comments,labels'],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(view, `reading issue #${String(number)}`)
  const parsed = parseJson(view.stdout, 'gh issue view')
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('backlog publish: the issue read-back was not an object')
  }
  const issue = parsed as GithubIssue
  if (issue.number !== number) {
    throw new Error(
      `backlog publish: the read-back of issue #${String(number)} reported another number`,
    )
  }
  return {
    state: issue.state,
    labels: labelNames(issue.labels),
    comments: commentsOf(issue, number),
  }
}

interface PublicationContext {
  readonly input: PublishInput
  readonly jobId: string
  readonly title: string
  readonly fingerprint: string
  readonly marker: string
  readonly labels: readonly string[]
  readonly cap: number
  readonly runId: string
  readonly occurrence: string
  readonly now: string
  readonly identity: IdentityRecord
  readonly record: PublicationRecord
}

export type PublishOperationKind = 'create' | 'comment' | 'reopen' | 'confirm-create'

/** Authorize the concrete operation about to write, before any external call. */
async function authorizeWrite(
  context: PublicationContext,
  operation: PublishOperationKind,
  issue?: number,
): Promise<void> {
  const authorize = context.input.authorizeOperation
  if (authorize === undefined) return
  const refusal = await authorize({
    root: context.input.root,
    config: context.input.config,
    jobId: context.jobId,
    title: context.title,
    body: context.input.body,
    ...(context.input.labels === undefined ? {} : { labels: context.input.labels }),
    occurrence: context.occurrence,
    runId: context.runId,
    ...(context.input.logicalRunId === undefined
      ? {}
      : { logicalRunId: context.input.logicalRunId }),
    ...(context.input.callerSessionId === undefined
      ? {}
      : { callerSessionId: context.input.callerSessionId }),
    now: (context.input.guardNow ?? Date.now)(),
    operation,
    ...(issue === undefined ? {} : { issue }),
  })
  if (refusal !== undefined) throw new Error(refusal)
}

/**
 * One publication record with its optional notes, dropping an emptied note so a
 * cleared record does not keep an empty field.
 */
function publicationRecord(
  findings: PublicationRecord['findings'],
  runs: PublicationRecord['runs'],
  pending: PublicationRecord['pending'],
  pendingEvents: PublicationRecord['pendingEvents'],
): PublicationRecord {
  return {
    findings,
    runs,
    ...(pending === undefined || Object.keys(pending).length === 0 ? {} : { pending }),
    ...(pendingEvents === undefined || pendingEvents.length === 0 ? {} : { pendingEvents }),
  }
}

/** Drop the unfinished-create note of one fingerprint, keeping every other field. */
function withoutPending(record: PublicationRecord, fingerprint: string): PublicationRecord {
  if (record.pending === undefined || record.pending[fingerprint] === undefined) return record
  const pending = { ...record.pending }
  delete pending[fingerprint]
  return publicationRecord(record.findings, record.runs, pending, record.pendingEvents)
}

/**
 * Drop the unfinished-create notes that a complete marker search proves
 * absent. The search ignores labels on purpose: a create can lose its label
 * before the retry, and only its marker proves whether the issue exists. A note
 * whose marker is still present is kept, because a duplicate create is worse
 * than a blocked finding. A note with a saved number is never dropped here: the
 * number is authoritative, the owner can edit the marker away, and only a read
 * of its own issue confirms it.
 */
function withoutAbsentMarker(
  record: PublicationRecord,
  job: string,
  issues: readonly GithubIssue[],
  identity: IdentityRecord,
): PublicationRecord {
  if (record.pending === undefined) return record
  const entries = Object.entries(record.pending)
  const kept = entries.filter(([fingerprint, entry]) => {
    if (entry.issue !== undefined) return true
    if (
      issues.some(
        (issue) =>
          carriesOwnMarker(issue.body, job, fingerprint) &&
          issueAuthorState(issue, identity) !== 'foreign',
      )
    ) {
      return true
    }
    const expectedTitle = (entry.title ?? '').trim().replace(/\s+/gu, ' ').toLowerCase()
    if (expectedTitle === '') return false
    return issues.some(
      (issue) =>
        issueAuthorState(issue, identity) !== 'foreign' &&
        typeof issue.title === 'string' &&
        issue.title.trim().replace(/\s+/gu, ' ').toLowerCase() === expectedTitle &&
        typeof issue.body === 'string' &&
        !carriesOwnMarker(issue.body, job, fingerprint),
    )
  })
  if (kept.length === entries.length) return record
  return publicationRecord(
    record.findings,
    record.runs,
    Object.fromEntries(kept),
    record.pendingEvents,
  )
}

/**
 * The record after one confirmed event: the events this read confirmed move
 * into the history, while every note it did not confirm stays journaled.
 */
function nextFindingRecord(
  record: PublicationRecord,
  fingerprint: string,
  number: number,
  occurrence: string,
  sent: readonly string[],
  now: string,
): PublicationRecord {
  const previous = record.findings[fingerprint]
  const events = previous === undefined ? [] : (previous.occurrences ?? [previous.lastOccurrence])
  const finding: PublicationFinding = {
    issue: number,
    lastOccurrence: occurrence,
    updatedAt: now,
    occurrences: [...new Set([...events, ...sent, occurrence])],
  }
  const confirmed = new Set([...sent, occurrence])
  const pendingEvents = record.pendingEvents?.filter(
    (entry) => entry.fingerprint !== fingerprint || !confirmed.has(entry.occurrence),
  )
  return withoutPending(
    publicationRecord(
      { ...record.findings, [fingerprint]: finding },
      record.runs,
      record.pending,
      pendingEvents,
    ),
    fingerprint,
  )
}

/**
 * The record after journaling one occurrence comment before its first external
 * write. Every earlier note stays journaled: this read returns the ones it
 * confirmed by the app-authored marker, the open state, and the labels the
 * issue now carries, and the history write records them. A later event may
 * require other labels, so its own list never describes an earlier note. A note
 * this read cannot confirm, including one whose label the update lost, survives
 * to its own retry. The current event replaces an earlier note of the same
 * occurrence.
 */
function withEventIntent(
  record: PublicationRecord,
  job: string,
  fingerprint: string,
  occurrence: string,
  state: unknown,
  currentLabels: readonly string[],
  requiredLabels: readonly string[],
  comments: readonly GithubComment[],
  identity: IdentityRecord,
  now: string,
): { readonly record: PublicationRecord; readonly sent: readonly string[] } {
  const sent: string[] = []
  const kept: PendingEvent[] = []
  for (const entry of record.pendingEvents ?? []) {
    if (entry.fingerprint !== fingerprint) {
      kept.push(entry)
      continue
    }
    const marker = commentMarker(job, fingerprint, entry.occurrence)
    const visible = comments.some(
      (comment) =>
        typeof comment.body === 'string' &&
        comment.body.includes(marker) &&
        commentAuthorState(comment, identity) === 'app',
    )
    // A marker alone is not a publication: an update whose label edit did not
    // apply still carries its comment, and must stay recoverable.
    const applied = entry.labels?.every((label) => currentLabels.includes(label)) === true
    if (visible && state === 'OPEN' && applied) sent.push(entry.occurrence)
    if (entry.occurrence !== occurrence) kept.push(entry)
  }
  kept.push({ fingerprint, occurrence, startedAt: now, labels: requiredLabels })
  return {
    record: publicationRecord(record.findings, record.runs, record.pending, kept),
    sent,
  }
}

async function addLabels(
  input: PublishInput,
  number: number,
  labels: readonly string[],
): Promise<void> {
  if (labels.length === 0) return
  const edited = await ghResult(
    input.gh,
    ['issue', 'edit', String(number), ...labels.flatMap((label) => ['--add-label', label])],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(edited, `adding the missing labels on issue #${String(number)}`)
}

/** Create one issue; the caller proved that no canonical issue exists for it. */
async function createDraft(context: PublicationContext): Promise<PublishResult> {
  const { input, jobId, title, fingerprint, marker, labels, cap, runId, occurrence, now, record } =
    context
  const used = record.runs[runId] ?? 0
  // An unfinished create of this very run already occupies a slot: counting it
  // keeps a later finding of the same run from exceeding the cap while its
  // predecessor is still being confirmed.
  const inflight = Object.values(record.pending ?? {}).filter(
    (entry) => entry.runId === runId,
  ).length
  if (used + inflight >= cap) return { action: 'capped', fingerprint }
  const body = `${input.body}\n\n${marker}`
  // The final public content is checked as it will be sent, not just its parts.
  const rejection = sanitizePublicContent(`${title}\n${body}`)
  if (!rejection.ok) throw new PublicationRejectedError(rejection.rule)
  await authorizeWrite(context, 'create')
  // Persist the unfinished create before the external write: a read-back
  // failure then reconciles on retry and counts the create exactly once. Every
  // other unfinished create is kept: one finding's retry must never erase
  // another finding's recovery note.
  const pending = { runId, occurrence, startedAt: now, label: labels[0], title, labels }
  await writePublication(
    input.root,
    jobId,
    publicationRecord(
      record.findings,
      record.runs,
      { ...(record.pending ?? {}), [fingerprint]: pending },
      record.pendingEvents,
    ),
  )
  const created = await ghResult(
    input.gh,
    [
      'issue',
      'create',
      '--title',
      title,
      '--body',
      body,
      ...labels.flatMap((label) => ['--label', label]),
    ],
    input.token,
    input.root,
    input.signal,
  )
  if (created.exitCode !== 0) {
    // shortcut: a non-zero exit can follow a real create (a lost response, a
    // network error); the pending note stays and the next run proves absence
    // under its label before creating again. Upgrade when the runner reports a
    // transport failure distinctly. The create failure still throws below, so
    // this attempt publishes nothing.
    ensureSuccess(created, 'creating the issue')
  }
  const number = issueNumberOf(created.stdout)
  // The number is saved before the read-back: a failed read still names the
  // issue, so a retry reconciles it even after the issue loses its label.
  await writePublication(
    input.root,
    jobId,
    publicationRecord(
      record.findings,
      record.runs,
      { ...(record.pending ?? {}), [fingerprint]: { ...pending, issue: number } },
      record.pendingEvents,
    ),
  )
  const readBack = await readBackIssue(input, number, context.identity, { expectState: 'OPEN' })
  assertCreateReadBack(
    readBack,
    context.identity,
    number,
    title,
    context.jobId,
    context.fingerprint,
    labels,
  )
  const next = withoutPending(
    {
      ...record,
      findings: {
        ...record.findings,
        [fingerprint]: {
          issue: number,
          lastOccurrence: occurrence,
          updatedAt: now,
          occurrences: [occurrence],
        },
      },
      runs: { ...record.runs, [runId]: used + 1 },
    },
    fingerprint,
  )
  await writePublication(input.root, jobId, next)
  return { action: 'created', issue: number, fingerprint }
}

/** Confirm an unfinished create from the issue the retry found, counting it once. */
async function confirmCreate(
  context: PublicationContext,
  pending: PendingPublication,
  canonical: GithubIssue,
): Promise<PublicationRecord> {
  const number = numberOf(canonical)
  // The create is confirmed by its author, marker, title, and labels, never by
  // its current state: an issue the owner closed before the read-back is still
  // this run's create, and a new event reopens it through the ordinary path.
  const readBack = await readBackIssue(context.input, number, context.identity, {})
  assertCreateReadBack(
    readBack,
    context.identity,
    number,
    // The unfinished create's own title and labels are the expected values: the
    // new event may carry another priority label or an exact title spelling
    // that only its fingerprint normalizes.
    pending.title ?? context.title,
    context.jobId,
    context.fingerprint,
    pending.labels ?? context.labels,
  )
  const used = context.record.runs[pending.runId] ?? 0
  const next = withoutPending(
    {
      ...context.record,
      findings: {
        ...context.record.findings,
        [context.fingerprint]: {
          issue: number,
          lastOccurrence: pending.occurrence,
          updatedAt: context.now,
          occurrences: [pending.occurrence],
        },
      },
      runs: { ...context.record.runs, [pending.runId]: used + 1 },
    },
    context.fingerprint,
  )
  await writePublication(context.input.root, context.jobId, next)
  return next
}

/** Comment on, reopen, or confirm the canonical issue for one event. */
async function updateDraft(
  context: PublicationContext,
  canonical: GithubIssue,
  record: PublicationRecord,
): Promise<PublishResult> {
  const { input, jobId, fingerprint, labels, occurrence, now } = context
  const number = numberOf(canonical)
  let active = record
  const pending =
    active.findings[fingerprint] === undefined ? active.pending?.[fingerprint] : undefined
  if (pending !== undefined) {
    await authorizeWrite(context, 'confirm-create', number)
    active = await confirmCreate(context, pending, canonical)
    if (pending.runId === context.runId && pending.occurrence === occurrence) {
      return { action: 'created', issue: number, fingerprint }
    }
  }
  const finding = active.findings[fingerprint]
  const confirmedEvents =
    finding === undefined ? [] : (finding.occurrences ?? [finding.lastOccurrence])
  // A confirmed event is a finished publication: replaying it changes nothing,
  // not the reopen state, not the labels, and not the recorded last occurrence.
  if (confirmedEvents.includes(occurrence)) {
    return { action: 'unchanged', issue: number, fingerprint }
  }
  const markerText = commentMarker(jobId, fingerprint, occurrence)
  const current = await readIssueComments(input, number)
  // Journal the occurrence before the first external write: the reopen, the
  // label edit, or the comment can reach the tracker and leave its read-back
  // uncertain, so the next call settles a confirmed comment from this note.
  const intent = withEventIntent(
    active,
    jobId,
    fingerprint,
    occurrence,
    current.state,
    current.labels,
    labels,
    current.comments,
    context.identity,
    now,
  )
  await writePublication(input.root, jobId, intent.record)
  const hasPendingEvent = record.pendingEvents?.some(
    (entry) => entry.fingerprint === fingerprint && entry.occurrence === occurrence,
  )
  const uncertainComment =
    hasPendingEvent === true &&
    current.comments.some((comment) => {
      if (typeof comment.body !== 'string') {
        return commentAuthorState(comment, context.identity) !== 'foreign'
      }
      return (
        comment.body.includes(markerText) &&
        commentAuthorState(comment, context.identity) === 'unknown'
      )
    })
  if (uncertainComment) {
    throw new Error(
      `backlog publish: issue #${String(number)} carries this occurrence's comment marker but its author could not be verified; the pending event is preserved and nothing was sent`,
    )
  }
  // The concrete external operation is checked against any frozen intent
  // before the reopen, label edit, or comment can reach the tracker.
  await authorizeWrite(context, current.state !== 'OPEN' ? 'reopen' : 'comment', number)
  let reopened = false
  if (current.state !== 'OPEN') {
    const reopenedResult = await ghResult(
      input.gh,
      ['issue', 'reopen', String(number)],
      input.token,
      input.root,
      input.signal,
    )
    ensureSuccess(reopenedResult, `reopening issue #${String(number)}`)
    reopened = true
  }
  // A reopen restores no labels: add every required label the issue lost,
  // never touching its body, and confirm them in the read-back below.
  const missing = labels.filter((label) => !current.labels.includes(label))
  if (missing.length > 0) {
    await authorizeWrite(context, current.state !== 'OPEN' ? 'reopen' : 'comment', number)
    await addLabels(input, number, missing)
  }
  const seen = current.comments.some(
    (comment) =>
      typeof comment.body === 'string' &&
      comment.body.includes(markerText) &&
      commentAuthorState(comment, context.identity) === 'app',
  )
  if (seen) {
    // The comment landed earlier; confirm the issue is open and still carries
    // the marker and labels before recording the occurrence. An indeterminate
    // read throws and records nothing, so a retry re-compares.
    await readBackIssue(input, number, context.identity, {
      expectState: 'OPEN',
      commentMarker: markerText,
      labels,
    })
    await writePublication(
      input.root,
      jobId,
      nextFindingRecord(intent.record, fingerprint, number, occurrence, intent.sent, now),
    )
    return { action: 'unchanged', issue: number, fingerprint }
  }
  const commentBody = `${input.body}\n\n${markerText}`
  const rejection = sanitizePublicContent(commentBody)
  if (!rejection.ok) throw new PublicationRejectedError(rejection.rule)
  await authorizeWrite(context, current.state !== 'OPEN' ? 'reopen' : 'comment', number)
  const commented = await ghResult(
    input.gh,
    ['issue', 'comment', String(number), '--body', commentBody],
    input.token,
    input.root,
    input.signal,
  )
  ensureSuccess(commented, `commenting on issue #${String(number)}`)
  // Record the occurrence only after the read-back confirms the open state, the
  // comment marker, and the labels: a failed verification is not a publication,
  // and a retry re-checks them before it can comment again.
  await readBackIssue(input, number, context.identity, {
    expectState: 'OPEN',
    commentMarker: markerText,
    labels,
  })
  await writePublication(
    input.root,
    jobId,
    nextFindingRecord(intent.record, fingerprint, number, occurrence, intent.sent, now),
  )
  return { action: reopened ? 'reopened' : 'commented', issue: number, fingerprint }
}

/**
 * Publish one draft: sanitize, deduplicate, create or comment, read back, and
 * only then commit the local publication record. One job's publication holds
 * its record lock from the first read to the final save, so two runs cannot
 * both read a stale counter or overwrite each other's confirmed finding.
 */
export async function publishDraft(input: PublishInput): Promise<PublishResult> {
  assertSupportedTracker(input.config)
  const job = jobById(input.config, input.jobId)
  if (job === undefined) {
    throw new Error(
      `backlog publish: "${input.jobId}" is not a registry job; use one of ${input.config.jobs.map((entry) => entry.id).join(', ')}`,
    )
  }
  const title = input.title.trim()
  if (title === '') throw new Error('backlog publish: an issue title is required')
  if (input.body.trim() === '') throw new Error('backlog publish: an issue body is required')
  // The author check is the only thing that separates our canonical issue from
  // a copied marker, so publication stops when the app identity is unknown.
  const identity = input.identity ?? (await readIdentity(input.root))
  if (identity === undefined) {
    throw new Error(
      'backlog publish: the app identity is not recorded in this checkout; run `backlog_admin` with action "bootstrap" from the main checkout to record it',
    )
  }
  const sanitized = sanitizePublicContent(`${title}\n${input.body}`)
  if (!sanitized.ok) {
    await input.onRejected?.({
      jobId: input.jobId,
      root: input.root,
      ...(input.occurrence === undefined ? {} : { occurrence: input.occurrence }),
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.logicalRunId === undefined ? {} : { logicalRunId: input.logicalRunId }),
      rule: sanitized.rule,
    })
    throw new PublicationRejectedError(sanitized.rule)
  }
  // The marker the publisher appends is its own evidence. A draft that already
  // carries one would read as another finding's publication, so it is refused
  // before any read or write names a target.
  if (RESERVED_MARKER.test(`${title}\n${input.body}`)) {
    throw new Error(
      'backlog publish: the draft carries the reserved publisher marker "<!-- dsh-studio:backlog ... -->"; remove it, because only the publisher writes its own marker; nothing was sent',
    )
  }

  const fingerprint = fingerprintOf(job.id, title)
  const marker = issueMarker(job.id, fingerprint)
  const labels = labelsForJob(input.config, job.id, input.labels ?? [])
  assertNoApprovalLabel(labels, input.config.labels.approval)
  const primaryLabel = labels[0]
  if (primaryLabel === undefined) {
    // An unlabelled issue sits outside the public record scope design.md sets,
    // so a repeat could adopt what an earlier run published; stop before any
    // read, write, or record with the configuration as the remedy.
    throw new Error(
      `backlog publish: no label remains for job "${job.id}" after the owner's approval label "${input.config.labels.approval}" is excluded; configure a job or automation label other than the approval label; nothing was sent`,
    )
  }
  // The calling tool can lower the cap but never raise the registry's cap.
  const cap = Math.max(1, Math.min(input.cap ?? job.cap, job.cap))
  // The cap counts one run, so the run id never doubles as the event id. The
  // tool passes the Host session; a direct caller must pass one explicitly.
  const runId = input.runId?.trim() ?? ''
  if (runId === '') {
    throw new Error(
      'backlog publish: a run id is required; pass runId (every finding of one run shares it), or call backlog_publish in a session so the run comes from the Host; nothing was sent',
    )
  }
  // A run without an explicit occurrence still gets a stable event id: a new
  // run is a new event, so a closed recurrence reopens.
  const occurrence = input.occurrence?.trim() || runId
  const now = input.now ?? new Date().toISOString()

  await ensureStateDirectory(input.root)
  return withPublicationLock(input.root, job.id, async () => {
    let record = recordOf(await readPublication(input.root, job.id))
    // A recorded number is authoritative for its fingerprint: the confirmed
    // finding first, then the unfinished create's saved number.
    const confirmed = record.findings[fingerprint]?.issue
    const recorded = confirmed ?? record.pending?.[fingerprint]?.issue
    let canonical =
      recorded === undefined
        ? undefined
        : await recordedIssueOf(
            input,
            recorded,
            job.id,
            fingerprint,
            identity,
            confirmed === undefined ? 'unfinished create' : 'recorded canonical issue',
          )
    if (canonical !== undefined) {
      // A canonical issue that lost the configured label left the public record
      // scope design.md sets; stop with a private diagnostic instead of reopening
      // an unlabeled issue or creating a duplicate.
      const seen = labelNames(canonical.labels)
      if (!seen.includes(primaryLabel)) {
        throw new Error(
          `backlog publish: the canonical issue #${String(numberOf(canonical))} no longer carries the label "${primaryLabel}"; re-add the label or remove the saved publication record, nothing was sent`,
        )
      }
    }
    if (canonical === undefined) {
      const listed = await listIssues(input, primaryLabel)
      const matches = matchingIssues(listed.issues, job.id, fingerprint, identity)
      canonical = matches.find((issue) => issue.state === 'OPEN') ?? matches[0]
      if (canonical === undefined && !listed.complete) {
        // A full page at the bound means an older match may exist outside it:
        // absence is not proven, so no create may run.
        throw new Error(
          `backlog publish: the labelled issue search reached its ${String(LIST_MAX)}-issue bound without proving absence; nothing was sent`,
        )
      }
      if (canonical === undefined) {
        // The label is a scope hint, not the identity: an issue that lost it,
        // or never carried it, still carries this finding's marker. Only a
        // complete unlabelled marker search proves absence before a create.
        const all = await listIssues(input)
        if (!all.complete) {
          throw new Error(
            `backlog publish: the issue search reached its ${String(LIST_MAX)}-issue bound without proving absence; nothing was sent`,
          )
        }
        const incompleteIssue = all.issues.find(
          (issue) => typeof issue.body !== 'string' || typeof issue.title !== 'string',
        )
        if (incompleteIssue !== undefined) {
          const number =
            typeof incompleteIssue.number === 'number' ? ` #${String(incompleteIssue.number)}` : ''
          throw new Error(
            `backlog publish: issue${number} was returned without complete title/body data; absence of the finding's marker is not proven, the pending note is preserved, and nothing was sent`,
          )
        }
        const currentPending = record.pending?.[fingerprint]
        if (currentPending !== undefined) {
          const expectedTitle = (currentPending.title ?? title)
            .trim()
            .replace(/\s+/gu, ' ')
            .toLowerCase()
          const suspicious = all.issues.find(
            (issue) =>
              issueAuthorState(issue, identity) !== 'foreign' &&
              typeof issue.title === 'string' &&
              issue.title.trim().replace(/\s+/gu, ' ').toLowerCase() === expectedTitle &&
              !carriesOwnMarker(issue.body, job.id, fingerprint),
          )
          if (suspicious !== undefined) {
            const number =
              typeof suspicious.number === 'number' ? ` #${String(suspicious.number)}` : ''
            throw new Error(
              `backlog publish: app-authored issue${number} has the unfinished create title but not its marker; reconcile that issue by number instead of creating a duplicate; the pending note is preserved and nothing was sent`,
            )
          }
        }
        const uncertainAuthor = all.issues.find(
          (issue) =>
            carriesOwnMarker(issue.body, job.id, fingerprint) &&
            issueAuthorState(issue, identity) === 'unknown',
        )
        if (uncertainAuthor !== undefined) {
          const number =
            typeof uncertainAuthor.number === 'number' ? ` #${String(uncertainAuthor.number)}` : ''
          throw new Error(
            `backlog publish: issue${number} carries this finding's marker but its author could not be verified; check that issue by number or retry with complete author data; the unfinished-create note is preserved and nothing was sent`,
          )
        }
        record = withoutAbsentMarker(record, job.id, all.issues, identity)
        // The cleared note is persisted under the publication lock before any
        // early return (for example a capped run) can drop the change.
        await writePublication(input.root, job.id, record)
        // A surviving unfinished create of this finding is not confirmed from
        // the search: its own labels cannot be read back, so it stops the
        // publication below instead of being adopted.
        if (record.pending?.[fingerprint] === undefined) {
          const found = matchingIssues(all.issues, job.id, fingerprint, identity)
          canonical = found.find((issue) => issue.state === 'OPEN') ?? found[0]
        }
      }
    }
    const unfinished = record.pending?.[fingerprint]
    if (canonical === undefined && unfinished !== undefined) {
      // An unfinished create of this finding survived reconciliation: its
      // absence is not proven under the label it was written with, so a second
      // create could duplicate it. Stop with the label as the remedy.
      throw new Error(
        `backlog publish: an unfinished create for this finding used the label "${unfinished.label ?? primaryLabel}" and its absence is not proven; search that label and reconcile the note before publishing again, nothing was sent`,
      )
    }
    const context: PublicationContext = {
      input,
      jobId: job.id,
      title,
      fingerprint,
      marker,
      labels,
      cap,
      runId,
      occurrence,
      now,
      identity,
      record,
    }
    return canonical === undefined ? createDraft(context) : updateDraft(context, canonical, record)
  })
}

export interface PublishGuardInput {
  readonly root: string
  readonly config: BacklogConfig
  readonly jobId: string
  readonly title: string
  readonly body: string
  readonly labels?: readonly string[]
  readonly occurrence?: string
  readonly runId?: string
  readonly logicalRunId?: string
  readonly callerSessionId?: string
  readonly now?: number
}

export interface PublishToolDeps {
  readonly resolveRoot: (exec: ToolRunContext) => string
  readonly gh: CommandRunner
  readonly token: (root: string, signal?: AbortSignal) => Promise<string>
  /** Registry reader used by the tool; tests replace it. */
  readonly readConfig?: (root: string) => BacklogConfig
  /**
   * Optional pre-token authorization of one draft. A returned message refuses
   * the publication before any token or GitHub call; undefined allows it.
   */
  readonly guard?: (
    input: PublishGuardInput,
    exec: ToolRunContext,
  ) => Promise<string | undefined> | string | undefined
  /** Optional authorization of the concrete write operation, before it runs. */
  readonly authorizeOperation?: (
    input: PublishGuardInput & {
      readonly operation: PublishOperationKind
      readonly issue?: number
    },
    exec: ToolRunContext,
  ) => Promise<string | undefined> | string | undefined
  /** Optional hook recording a terminal local rejection before any external write. */
  readonly onRejected?: (input: {
    readonly jobId: string
    readonly root: string
    readonly occurrence?: string
    readonly runId?: string
    readonly logicalRunId?: string
    readonly rule: string
  }) => Promise<void> | void
  /** Optional stored draft labels of a verified pending intent (canonical order). */
  readonly draftLabels?: (
    input: PublishGuardInput,
    exec: ToolRunContext,
  ) => Promise<readonly string[] | undefined> | readonly string[] | undefined
  /** Clock seam for deterministic ownership checks; defaults to Date.now. */
  readonly now?: () => number
}

const OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      issue: { type: 'number' },
      fingerprint: { type: 'string' },
    },
    required: ['action', 'fingerprint'],
    additionalProperties: false,
  },
  render: (_args: unknown, value: unknown) => {
    const output =
      typeof value === 'object' && value !== null
        ? (value as { action?: unknown; issue?: unknown })
        : {}
    const issue = typeof output.issue === 'number' ? ` #${String(output.issue)}` : ''
    return [
      {
        type: 'text' as const,
        text: `backlog publish: ${String(output.action ?? 'unknown')}${issue}`,
      },
    ]
  },
} satisfies ToolDefinition['output']

/** The Host session id, the run identity a scheduled task opens for one job run. */
function sessionRunId(exec: ToolRunContext): string | undefined {
  const agent = exec.agent as unknown as
    | {
        readonly id?: unknown
        readonly session?: { readonly header?: { readonly id?: unknown } }
      }
    | undefined
  const id = agent?.id ?? agent?.session?.header?.id
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : undefined
}

/** The publication tool; the only Host path that creates issues or comments. */
export function buildPublishTool(deps: PublishToolDeps): ToolDefinition {
  const readConfig = deps.readConfig ?? readBacklogConfig
  return {
    name: 'backlog_publish',
    description:
      'Sanitize and publish one backlog finding as an app-authored issue, or add one comment to its canonical issue. Refuses secrets, machine paths, session identifiers, and session quotes; deduplicates by a hidden stable fingerprint; reopens a closed recurrence; keeps the per-job cap per run; reads every write back. It never edits an issue body, deletes an issue, or sets the approval label.',
    parameters: {
      job: {
        type: 'string',
        required: true,
        description: 'Registry job id the finding belongs to.',
      },
      title: { type: 'string', required: true, description: 'Public issue title.' },
      body: {
        type: 'string',
        required: true,
        description: 'Public issue body without private material.',
      },
      labels: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Additional configured labels, one label per entry; the job label is added automatically.',
      },
      occurrence: {
        type: 'string',
        description:
          'Occurrence identity of this publication (for example a window or area key). A replay of the same occurrence sends no second comment.',
      },
      runId: {
        type: 'string',
        description:
          'Run identity for the per-job cap; inside a Host session the session is the run, so every finding of one run shares the cap.',
      },
      cap: {
        type: 'integer',
        description: 'Lower the per-job cap for this call; the registry cap is never exceeded.',
      },
    },
    output: OUTPUT,
    async execute(args, exec) {
      if (typeof args !== 'object' || args === null) {
        throw new Error('backlog publish: arguments must be an object')
      }
      const record = args as Record<string, unknown>
      const root = deps.resolveRoot(exec)
      const config = readConfig(root)
      // The tracker is checked before the token or any call: an unsupported
      // tracker would otherwise mint a token and write through the wrong path.
      assertSupportedTracker(config)
      const labels = Array.isArray(record.labels)
        ? record.labels.filter((label): label is string => typeof label === 'string')
        : undefined
      // The Host session is the run when there is one: a caller-supplied id
      // would otherwise open a fresh cap for every finding of the same run.
      const logicalRunId =
        typeof record.runId === 'string' && record.runId.trim() !== ''
          ? record.runId.trim()
          : undefined
      const sessionId = sessionRunId(exec)
      const runId = sessionId ?? logicalRunId
      const jobId = typeof record.job === 'string' ? record.job : ''
      const title = typeof record.title === 'string' ? record.title : ''
      const body = typeof record.body === 'string' ? record.body : ''
      const occurrence = typeof record.occurrence === 'string' ? record.occurrence : undefined
      // The job authorization runs before any token or GitHub call.
      const guardInput = {
        root,
        config,
        jobId,
        title,
        body,
        ...(labels === undefined ? {} : { labels }),
        ...(occurrence === undefined ? {} : { occurrence }),
        ...(runId === undefined ? {} : { runId }),
        ...(logicalRunId === undefined ? {} : { logicalRunId }),
        ...(sessionId === undefined ? {} : { callerSessionId: sessionId }),
        now: (deps.now ?? Date.now)(),
      }
      if (deps.guard !== undefined) {
        const refusal = await deps.guard(guardInput, exec)
        if (refusal !== undefined) throw new Error(refusal)
      }
      const storedLabels = await deps.draftLabels?.(guardInput, exec)
      const effectiveLabels = storedLabels ?? labels
      const token = await deps.token(root, exec.signal)
      return publishDraft({
        root,
        config,
        jobId,
        title,
        body,
        ...(effectiveLabels === undefined ? {} : { labels: effectiveLabels }),
        ...(sessionId === undefined ? {} : { callerSessionId: sessionId }),
        guardNow: deps.now ?? (() => Date.now()),
        ...(occurrence === undefined ? {} : { occurrence }),
        ...(runId === undefined ? {} : { runId }),
        ...(logicalRunId === undefined ? {} : { logicalRunId }),
        ...(typeof record.cap === 'number' ? { cap: record.cap } : {}),
        token,
        gh: deps.gh,
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        ...(deps.authorizeOperation === undefined
          ? {}
          : {
              authorizeOperation: (operationInput) =>
                deps.authorizeOperation?.(operationInput, exec),
            }),
        ...(deps.onRejected === undefined ? {} : { onRejected: deps.onRejected }),
      })
    },
  }
}
