/**
 * The deterministic shell command parser for the two OpenSpec actions the
 * workflow gates enforce. It accepts only the three documented invocation
 * forms and a single validated change name; a compound command, extra token,
 * shell control character, or unparseable name is not matched. The archive gate
 * and the file watcher are the backstop for a bypass, not this parser.
 */

import { posix, win32 } from 'node:path'
import { NAME_CAPTURE } from './definitions.js'
import { globMatches, segmentGlobMatches } from './evaluate.js'

export type OpenspecIntent =
  | { readonly kind: 'create-change'; readonly name: string }
  | { readonly kind: 'archive'; readonly change: string }

/** A change name as the interpolation and draft path rules require it. */
export const CHANGE_NAME = /^[a-z0-9][a-z0-9-]*$/u

/** Shell control characters that make a compound or redirected command. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: a newline or control byte is a compound command
const CONTROL = /[\u0000-\u001f`;&|><]/u

/** Whether the command carries a shell control, quote escape, or substitution. */
function isCompound(trimmed: string): boolean {
  return (
    trimmed === '' ||
    CONTROL.test(trimmed) ||
    trimmed.includes(String.fromCharCode(92)) ||
    trimmed.includes('$')
  )
}

/** Strip one allowed invocation prefix. */
function stripPrefix(command: string): string | undefined {
  const match = /^(?:(?:rtk\s+)|(?:pnpm\s+exec\s+))?(openspec\s+.*)$/u.exec(command)
  if (match === null) return undefined
  return match[1]
}

/** Remove one symmetric quote pair, or fail when the token is not quoted. */
function unquote(token: string): string | undefined {
  if (token.length < 2) return undefined
  const first = token[0]
  if (first !== '"' && first !== "'") return undefined
  if (token.at(-1) !== first) return undefined
  const inner = token.slice(1, -1)
  if (inner.includes(first) || /["']/u.test(inner)) return undefined
  return inner
}

/** A non-empty validated change name token. */
function nameOf(token: string | undefined): string | undefined {
  if (token === undefined) return undefined
  const unquoted = unquote(token)
  const name = unquoted ?? token
  return CHANGE_NAME.test(name) ? name : undefined
}

/**
 * Parse one shell command. Returns undefined for anything that is not exactly
 * one documented, unquoted-name `openspec new change` or `openspec archive`.
 */
export function parseOpenspecCommand(command: string): OpenspecIntent | undefined {
  const trimmed = command.trim()
  if (isCompound(trimmed)) return undefined
  const rest = stripPrefix(trimmed)
  if (rest === undefined) return undefined
  const tokens = rest.split(/\s+/u)
  if (tokens[0] !== 'openspec') return undefined
  if (tokens[1] === 'new' && tokens[2] === 'change' && tokens.length === 4) {
    const name = nameOf(tokens[3])
    return name === undefined ? undefined : { kind: 'create-change', name }
  }
  if (tokens[1] === 'archive' && tokens.length >= 3) {
    const operands: string[] = []
    for (let index = 2; index < tokens.length; index += 1) {
      const token = tokens[index] ?? ''
      if (token === '--store' || token === '-s') {
        index += 1
        continue
      }
      if (token.startsWith('-')) continue
      operands.push(token)
    }
    if (operands.length !== 1) return undefined
    const rawName = operands[0]
    const change = nameOf(
      process.platform === 'win32' && rawName !== undefined ? rawName.toLowerCase() : rawName,
    )
    return change === undefined ? undefined : { kind: 'archive', change }
  }
  return undefined
}

export interface ArchiveIntent {
  readonly kind: 'archive'
  readonly change: string
  readonly form: 'openspec' | 'mv' | 'Move-Item' | 'git'
  /** A move of more than one change; the host refuses it rather than authorizing each. */
  readonly multipleSources?: true
}

/* ------------------------------------------------------------------ */
/* content-agnostic trigger matching                                   */
/* ------------------------------------------------------------------ */

/**
 * Normalize one command for a `match.command` template: trim, collapse
 * whitespace, and strip one documented `rtk` or `pnpm exec` invocation prefix.
 * A compound command, a shell control, a backslash, or a substitution returns
 * undefined and never matches; the archive gate re-parses its own exceptions.
 */
export function normalizeCommand(command: string): string | undefined {
  // A horizontal tab separates shell tokens exactly like a space; a newline or
  // another control character still makes the command compound.
  const trimmed = command.replaceAll('\t', ' ').trim()
  if (isCompound(trimmed)) return undefined
  const withoutPrefix = trimmed.replace(/^(?:(?:rtk)|(?:pnpm\s+exec))\s+/u, '')
  return withoutPrefix.replace(/\s+/gu, ' ').trim()
}

/** One template match: the captured name when the template declares a capture. */
export interface TriggerCapture {
  readonly capture?: string
}

/**
 * Match one normalized command against a `match.command` template. A template
 * with `{name}` matches its literal prefix and suffix and captures one
 * unquoted, validated change name; a template without a capture is compared
 * literally and behaves as before.
 */
export function matchCommandTemplate(
  template: string,
  command: string,
): TriggerCapture | undefined {
  const normalized = normalizeCommand(command)
  if (normalized === undefined) return undefined
  const collapsed = template.replace(/\s+/gu, ' ').trim()
  const at = collapsed.indexOf(NAME_CAPTURE)
  if (at < 0) return normalized === collapsed ? {} : undefined
  // Keep the literal separators: a capture is one complete token between them,
  // so `openspec new changeauth` cannot match `openspec new change {name}`.
  const prefix = collapsed.slice(0, at)
  const suffix = collapsed.slice(at + NAME_CAPTURE.length)
  if (!normalized.startsWith(prefix) || !normalized.endsWith(suffix)) return undefined
  if (normalized.length < prefix.length + suffix.length) return undefined
  const middle = normalized.slice(prefix.length, normalized.length - suffix.length)
  const name = nameOf(middle)
  return name === undefined ? undefined : { capture: name }
}

/**
 * Match one workspace path against a `match.path` glob. The single `{name}`
 * segment captures one validated change name; every other segment keeps the
 * existing glob syntax.
 */
export function matchPathTemplate(pattern: string, path: string): TriggerCapture | undefined {
  if (!pattern.includes(NAME_CAPTURE)) {
    return globMatches(pattern, path) ? {} : undefined
  }
  const patternSegments = pattern.split('/')
  const pathSegments = path.split('/')
  let capture: string | undefined
  const walk = (patternIndex: number, pathIndex: number): boolean => {
    if (patternIndex === patternSegments.length) return pathIndex === pathSegments.length
    const segment = patternSegments[patternIndex]
    if (segment === '**') {
      for (let index = pathIndex; index <= pathSegments.length; index += 1) {
        if (walk(patternIndex + 1, index)) return true
      }
      return false
    }
    if (pathIndex >= pathSegments.length) return false
    const value = pathSegments[pathIndex] ?? ''
    if (segment === NAME_CAPTURE) {
      if (capture !== undefined || !CHANGE_NAME.test(value)) return false
      const previous = capture
      capture = value
      if (walk(patternIndex + 1, pathIndex + 1)) return true
      capture = previous
      return false
    }
    return segmentGlobMatches(segment ?? '', value) && walk(patternIndex + 1, pathIndex + 1)
  }
  return walk(0, 0) ? (capture === undefined ? {} : { capture }) : undefined
}

/** The archive directory a move must target. */
export const ARCHIVE_DIR = 'openspec/changes/archive'

function unquotedPath(token: string | undefined): string | undefined {
  if (token === undefined) return undefined
  const withoutQuotes = token.replace(/^['"]|['"]$/gu, '').replaceAll('\\', '/')
  const absolute = withoutQuotes.startsWith('/')
  const parts = withoutQuotes.split('/').filter((part) => part !== '' && part !== '.')
  return `${absolute ? '/' : ''}${parts.join('/')}`
}

function pathKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

function changeUnderChanges(path: string): string | undefined {
  const match = /^openspec\/changes\/([^/]+)$/u.exec(pathKey(path))
  const name = match?.[1]
  return name !== undefined && CHANGE_NAME.test(name) ? name : undefined
}

function targetsArchive(destination: string): boolean {
  const key = pathKey(destination)
  if (key === ARCHIVE_DIR) return true
  return new RegExp(`^${ARCHIVE_DIR}/[^/]+$`, 'u').test(key)
}

function normalizeAbsolute(path: string): string {
  const resolved = /^[A-Za-z]:\//u.test(path)
    ? win32.normalize(path).replaceAll('\\', '/')
    : posix.normalize(path)
  return resolved.startsWith('./') ? resolved.slice(2) : resolved
}

function workspaceRelative(
  path: string,
  workspace: string | undefined,
  base: string | undefined,
): string | undefined {
  if (workspace === undefined) return path
  const normalized = path.replaceAll('\\', '/')
  const root = normalizeAbsolute(workspace.replaceAll('\\', '/').replace(/\/+$/u, ''))
  const baseRoot = normalizeAbsolute((base ?? workspace).replaceAll('\\', '/').replace(/\/+$/u, ''))
  const absolute = normalizeAbsolute(
    /^[A-Za-z]:\//u.test(normalized) || normalized.startsWith('/')
      ? normalized
      : `${baseRoot}/${normalized}`,
  )
  const fold = (value: string): string =>
    process.platform === 'win32' ? value.toLowerCase() : value
  if (fold(absolute) === fold(root)) return ''
  if (fold(absolute).startsWith(`${fold(root)}/`)) return absolute.slice(root.length + 1)
  return undefined
}

function archiveMove(
  source: string | undefined,
  destination: string | undefined,
  form: ArchiveIntent['form'],
  workspace?: string,
  base?: string,
): ArchiveIntent | undefined {
  const relativeSource =
    source === undefined ? undefined : workspaceRelative(source, workspace, base)
  const relativeDestination =
    destination === undefined ? undefined : workspaceRelative(destination, workspace, base)
  const name = relativeSource === undefined ? undefined : changeUnderChanges(relativeSource)
  if (
    name === undefined ||
    relativeDestination === undefined ||
    !targetsArchive(relativeDestination)
  ) {
    return undefined
  }
  return { kind: 'archive', change: name, form }
}

/**
 * Parse an archive action: the documented `openspec archive <name>` form, or a
 * move of `openspec/changes/<name>` into `openspec/changes/archive/` through
 * `mv`, PowerShell `Move-Item`, or `git mv`. A compound command, another
 * destination, or an unparseable name is not an archive.
 */
function tokenize(command: string, lenient = false): string[] | undefined {
  const tokens: string[] = []
  let current = ''
  let started = false
  let quote: string | undefined
  let comment = false
  for (const char of command) {
    if (comment) {
      if (char === '\n' || char === '\r') comment = false
      else continue
    }
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else current += char
      continue
    }
    if (char === '#' && !started) {
      comment = true
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/u.test(char)) {
      if (started) {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (quote !== undefined && !lenient) return undefined
  if (started) tokens.push(current)
  return tokens
}

function parameter(token: string): { name: string; inline?: string } {
  const lower = token.toLowerCase()
  if (!lower.startsWith('-')) return { name: lower }
  const colon = lower.indexOf(':')
  const equals = lower.indexOf('=')
  const index = colon >= 0 ? colon : equals
  if (index < 0) return { name: lower }
  return { name: lower.slice(0, index), inline: token.slice(index + 1) }
}

function parseMoveOperands(
  tokens: readonly string[],
  start: number,
  workspace: string | undefined,
  base: string | undefined,
  form: 'mv' | 'git' | 'Move-Item',
): ArchiveIntent | undefined {
  const switches = new Set([
    '-f',
    '--force',
    '-v',
    '--verbose',
    '-verbose',
    '-n',
    '--no-clobber',
    '-i',
    '--interactive',
    '-u',
    '--update',
    '-k',
    '--keep-going',
    '-force',
    '-whatif',
    '-confirm',
    '-passthru',
    '-debug',
  ])
  const valueParameters = new Set([
    '-ea',
    '-erroraction',
    '-wa',
    '-infa',
    '-ev',
    '-wv',
    '-ov',
    '-ob',
    '-pv',
    '-include',
    '-exclude',
    '-filter',
    '-pssession',
    '-certificate',
    '-credential',
    '-throttlelimit',
    '-fromsession',
    '-tosession',
    '-warningaction',
    '-informationaction',
    '-errorvariable',
    '-warningvariable',
    '-outvariable',
    '-outbuffer',
    '-pipelinevariable',
  ])
  const destinationNames = new Set(['-t', '--target-directory', '-destination', '-dest', '-target'])
  const sourceNames = new Set(['-literalpath', '-lp', '-path', '-pspath'])
  const positional: string[] = []
  let source: string | undefined
  let destination: string | undefined
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token === '--') continue
    const { name, inline } = parameter(token)
    if (destinationNames.has(name)) {
      destination = inline ?? tokens[index + 1]
      if (destination === undefined) return undefined
      if (inline === undefined) index += 1
      continue
    }
    if (sourceNames.has(name)) {
      source = inline ?? tokens[index + 1]
      if (source === undefined) return undefined
      if (inline === undefined) index += 1
      continue
    }
    if (valueParameters.has(name)) {
      if (inline === undefined) {
        if (tokens[index + 1] === undefined) return undefined
        index += 1
      }
      continue
    }
    if (name.startsWith('-')) {
      if (switches.has(name)) continue
      return undefined
    }
    positional.push(token)
  }
  if (destination === undefined) destination = positional.pop()
  if (source === undefined) source = positional.shift()
  const sources = [
    ...(source === undefined ? [] : source.includes(',') ? source.split(',') : [source]),
    ...positional,
  ].filter((entry): entry is string => entry !== undefined && entry !== '')
  if (sources.length === 0 || destination === undefined) return undefined
  if (sources.length > 1) {
    const relativeDestination = workspaceRelative(unquotedPath(destination) ?? '', workspace, base)
    return relativeDestination !== undefined && targetsArchive(relativeDestination)
      ? { kind: 'archive', change: '', form, multipleSources: true }
      : undefined
  }
  return archiveMove(unquotedPath(sources[0]), unquotedPath(destination), form, workspace, base)
}

export function parseArchiveCommand(
  command: string,
  workspace?: string,
  workdir?: string,
): ArchiveIntent | undefined {
  const moveWorkspace = workdir ?? workspace
  const trimmed = command.trim()
  // Moves carry Windows paths, so a backslash is data here; control characters are not.
  if (trimmed === '' || CONTROL.test(trimmed)) return undefined
  const openspec = parseOpenspecCommand(trimmed)
  if (openspec?.kind === 'archive') {
    return { kind: 'archive', change: openspec.change, form: 'openspec' }
  }
  const tokens = tokenize(trimmed)
  if (tokens === undefined) return undefined
  const commandName = (tokens[0] ?? '').toLowerCase()
  const mvIndex =
    commandName === 'git' && (tokens[1] ?? '').toLowerCase() === 'mv'
      ? 2
      : commandName === 'mv'
        ? 1
        : 0
  if (mvIndex > 0) {
    return parseMoveOperands(
      tokens,
      mvIndex,
      workspace,
      moveWorkspace,
      mvIndex === 2 ? 'git' : 'mv',
    )
  }
  if (/^move-item$/iu.test(tokens[0] ?? '')) {
    return parseMoveOperands(tokens, 1, workspace, moveWorkspace, 'Move-Item')
  }
  return undefined
}

/** The OpenSpec 1.15.0 top-level commands that never archive a change. */
const NON_ARCHIVE_SUBCOMMANDS = new Set([
  'new',
  'validate',
  'status',
  'show',
  'list',
  'instructions',
  'context',
  'view',
  'schemas',
  'templates',
  'doctor',
  'change',
  'spec',
  'config',
  'schema',
  'store',
  'workset',
  'init',
  'update',
  'install',
  'feedback',
  'completion',
  'help',
  'version',
])

/**
 * Whether one readable command is an `openspec` invocation of a known
 * non-archive subcommand, so a change name or an artifact id in its argument is
 * data. A compound command, a shell control, an escape, a substitution, or a
 * parenthesized subexpression is not readable and keeps the fail-closed scan; a
 * quoted or flagged `archive` subcommand is not in the set.
 */
export function isNonArchiveOpenSpecCommand(command: string): boolean {
  const trimmed = command.trim()
  if (isCompound(trimmed)) return false
  // `isCompound` keeps a parenthesized or array subexpression, which a shell
  // evaluates before the call.
  if (/[()]/u.test(trimmed)) return false
  const tokens = tokenize(trimmed)
  if (tokens === undefined) return false
  let index = 0
  if ((tokens[0] ?? '').toLowerCase() === 'rtk') index = 1
  else if (
    (tokens[0] ?? '').toLowerCase() === 'pnpm' &&
    (tokens[1] ?? '').toLowerCase() === 'exec'
  ) {
    index = 2
  }
  if ((tokens[index] ?? '').toLowerCase() !== 'openspec') return false
  return NON_ARCHIVE_SUBCOMMANDS.has((tokens[index + 1] ?? '').toLowerCase())
}

/* ------------------------------------------------------------------ */
/* managed change merges                                               */
/* ------------------------------------------------------------------ */

/** What one `git merge` means for a managed change integration. */
export type ManagedMergeKind = 'lane-assembly' | 'base-update' | 'change-merge'

export type MergeCommandIntent =
  | {
      readonly kind: 'managed-merge'
      readonly merge: ManagedMergeKind
      readonly source: string
      readonly noFf: boolean
    }
  | { readonly kind: 'merge-control'; readonly action: 'abort' | 'continue' }
  /** A merge-shaped command whose operation cannot be classified safely. */
  | { readonly kind: 'merge-unsafe'; readonly detail: string }

/** The known refs one managed merge classification compares against. */
export interface MergeCommandContext {
  /** The change branch the managed merge runs on. */
  readonly branch?: string
  /** The target base reference the change merges into. */
  readonly base?: string
}

/** A bounded, validated Git reference token; never a path, revision expression, or flag. */
function safeMergeRef(token: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(token)) return false
  if (token.includes('..') || token.includes('//')) return false
  if (token.endsWith('/') || token.endsWith('.') || token.endsWith('.lock')) return false
  return true
}

/** The ref a short branch form may also be written as. */
function sameRef(source: string, wanted: string | undefined): boolean {
  if (wanted === undefined) return false
  return source === wanted || source === `refs/heads/${wanted}` || source === `heads/${wanted}`
}

const GIT_GLOBAL_VALUE_OPTIONS = new Set([
  '-c',
  '-C',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--attr-source',
  '--super-prefix',
])

const GIT_WORKSPACE_OPTIONS = new Set([
  '-c',
  '-C',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--attr-source',
  '--super-prefix',
])

const GIT_GLOBAL_FLAGS = new Set([
  '-p',
  '--paginate',
  '-P',
  '--no-pager',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
  '--no-lazy-fetch',
  '--no-advice',
  '--version',
  '-v',
  '--help',
  '-h',
  '--html-path',
  '--man-path',
  '--info-path',
  '--exec-path',
])

/** Find the Git subcommand after its global options, and whether a workspace option appeared. */
function gitSubcommandOf(
  tokens: readonly string[],
): { readonly index: number; readonly workspaceOption: boolean } | undefined {
  let index = 1
  let workspaceOption = false
  while (index < tokens.length) {
    const token = tokens[index] ?? ''
    if (!token.startsWith('-')) return { index, workspaceOption }
    if (token === '--') return { index: index + 1, workspaceOption }
    const equals = token.startsWith('--') ? token.indexOf('=') : -1
    const name = equals > 0 ? token.slice(0, equals) : token
    if (GIT_GLOBAL_VALUE_OPTIONS.has(name)) {
      if (GIT_WORKSPACE_OPTIONS.has(name)) workspaceOption = true
      if (equals < 0) index += 1
      index += 1
      continue
    }
    if (GIT_GLOBAL_FLAGS.has(name) || token.startsWith('-')) {
      if (name === '--exec-path' && equals < 0) {
        const value = tokens[index + 1]
        if (value !== undefined && !value.startsWith('-')) index += 1
      }
      index += 1
      continue
    }
    break
  }
  return undefined
}

/** Split shell command boundaries outside quotes, keeping quote-aware token data. */
function splitShellCommands(
  command: string,
): { readonly segments: string[]; readonly compound: boolean } | undefined {
  const segments: string[] = []
  let current = ''
  let quote: string | undefined
  let compound = false
  let comment = false
  for (const char of command) {
    if (comment) {
      if (char === '\n' || char === '\r') {
        comment = false
        compound = true
        if (current.trim() !== '') segments.push(current)
        current = ''
      }
      continue
    }
    if (quote !== undefined) {
      current += char
      if (char === quote) quote = undefined
      continue
    }
    if (char === '#' && (current === '' || /\s$/u.test(current))) {
      comment = true
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === ';' || char === '&' || char === '|' || char === '\n' || char === '\r') {
      compound = true
      if (current.trim() !== '') segments.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (quote !== undefined) return undefined
  if (current.trim() !== '') segments.push(current)
  return { segments, compound }
}

/** Whether one shell segment invokes `git merge` (including after global options). */
function isGitMergeSegment(segment: string): boolean {
  const tokens = tokenize(segment.trim(), true)
  if (tokens === undefined) return false
  const name = (tokens[0] ?? '').toLowerCase().replace(/\.exe$/u, '')
  if (name !== 'git') return false
  const subcommand = gitSubcommandOf(tokens)
  return subcommand !== undefined && (tokens[subcommand.index] ?? '').toLowerCase() === 'merge'
}

function parseMergeArguments(
  tokens: readonly string[],
  start: number,
  context: MergeCommandContext,
): MergeCommandIntent {
  let source: string | undefined
  let noFf = false
  let control: 'abort' | 'continue' | undefined
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token === '--abort' || token === '--continue') {
      if (tokens.length !== start + 1) {
        return { kind: 'merge-unsafe', detail: `"${token}" must stand alone` }
      }
      control = token === '--abort' ? 'abort' : 'continue'
      continue
    }
    if (token === '--no-ff') {
      noFf = true
      continue
    }
    if (
      token === '--no-edit' ||
      token === '--edit' ||
      token === '--no-verify' ||
      token === '--ff'
    ) {
      continue
    }
    if (token === '-m' || token === '--message') {
      // The message is one quoted token; an unquoted multi-word message is
      // decomposed by the tokenizer and reads as extra refs, which is refused.
      if (tokens[index + 1] === undefined) {
        return { kind: 'merge-unsafe', detail: 'the merge message is missing' }
      }
      index += 1
      continue
    }
    if (token.startsWith('-')) {
      return {
        kind: 'merge-unsafe',
        detail: `the merge option "${token}" is not a plain managed merge`,
      }
    }
    if (source !== undefined) {
      return { kind: 'merge-unsafe', detail: 'the merge names more than one source' }
    }
    source = token
  }
  if (control !== undefined) return { kind: 'merge-control', action: control }
  if (source === undefined) {
    return { kind: 'merge-unsafe', detail: 'the merge names no source reference' }
  }
  if (!safeMergeRef(source)) {
    return {
      kind: 'merge-unsafe',
      detail: `the merge source "${source}" is not a bounded reference`,
    }
  }
  if (sameRef(source, context.branch)) {
    return { kind: 'managed-merge', merge: 'change-merge', source, noFf }
  }
  if (
    sameRef(source, context.base) ||
    (context.base !== undefined && source === `origin/${context.base}`)
  ) {
    return { kind: 'managed-merge', merge: 'base-update', source, noFf }
  }
  if (/^lane\//u.test(source)) {
    return { kind: 'managed-merge', merge: 'lane-assembly', source, noFf }
  }
  return {
    kind: 'merge-unsafe',
    detail: `the merge source "${source}" is neither the change branch, the base, nor a lane branch`,
  }
}

/**
 * Recognize one bounded `git merge` command for a managed change integration.
 * The result distinguishes the lane assembly into the change branch, the base
 * update of that branch, and the final change-to-target merge. A merge-shaped
 * command whose source or options cannot be classified safely is `merge-unsafe`
 * so the caller can refuse it before execution; anything that is not a merge of
 * one known ref is left untouched.
 */
export function parseMergeCommand(
  command: string,
  context: MergeCommandContext = {},
): MergeCommandIntent | undefined {
  const trimmed = command.trim()
  if (trimmed === '') return undefined
  const split = splitShellCommands(trimmed)
  if (split === undefined) {
    // The quote structure is unreadable: refuse a recognizable git merge start
    // rather than letting the shell execute it unwatched.
    const rough = trimmed.split(/[;&|\n\r]+/u).some((segment) => isGitMergeSegment(segment))
    return rough
      ? {
          kind: 'merge-unsafe',
          detail: 'the merge command quotes or shell syntax cannot be parsed safely',
        }
      : undefined
  }
  // A compound command can hide a second mutation; any git merge in one is
  // refused before a shell can execute it.
  if (split.compound) {
    return split.segments.some(isGitMergeSegment)
      ? { kind: 'merge-unsafe', detail: 'the command is compound or carries a shell control' }
      : undefined
  }
  const tokens = tokenize(trimmed)
  if (tokens === undefined) {
    const lenient = tokenize(trimmed, true) ?? []
    const roughName = (lenient[0] ?? '').toLowerCase().replace(/\.exe$/u, '')
    const rough = gitSubcommandOf(lenient)
    return roughName === 'git' &&
      rough !== undefined &&
      (lenient[rough.index] ?? '').toLowerCase() === 'merge'
      ? {
          kind: 'merge-unsafe',
          detail: 'the merge command quotes or shell syntax cannot be parsed safely',
        }
      : undefined
  }
  const name = (tokens[0] ?? '').toLowerCase().replace(/\.exe$/u, '')
  if (name !== 'git') return undefined
  const subcommand = gitSubcommandOf(tokens)
  if (subcommand === undefined || (tokens[subcommand.index] ?? '').toLowerCase() !== 'merge') {
    return undefined
  }
  if (subcommand.workspaceOption) {
    return {
      kind: 'merge-unsafe',
      detail: 'a merge behind a Git directory or work-tree option cannot be verified',
    }
  }
  return parseMergeArguments(tokens, subcommand.index + 1, context)
}
