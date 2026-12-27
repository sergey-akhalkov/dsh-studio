type FlagKind = 'bool' | 'value'

interface ShortFlagSpec {
  readonly long: string
  readonly kind: FlagKind
}

export interface ParsedTodArgs {
  readonly positionals: readonly string[]
  readonly leadingPositionals: readonly string[]
  readonly bools: ReadonlyMap<string, boolean>
  readonly values: ReadonlyMap<string, readonly string[]>
  readonly ambiguous: boolean
  readonly sawFlag: boolean
}

// Boolean flags of the installed Cobra commands. Unknown flags make the call
// ambiguous instead of being guessed as boolean or value-taking.
const LONG_BOOL = new Set([
  'help',
  'local',
  'confidential',
  'for-write',
  'for-code-review',
  'auto-merge',
  'abort',
  'continue',
  'downstack',
  'upstack',
  'no-descriptions',
  'draft',
])

// Value-taking flags across tod 4.6.1 and the commands documented on main.
const LONG_VALUE = new Set([
  'working-dir',
  'parent',
  'user',
  'branch',
  'count',
  'offset',
  'query',
  'project',
  'artifact',
  'param',
  'tag',
  'attach',
  'file',
  'note',
  'note-file',
  'summary',
  'summary-file',
  'from-line',
  'to-line',
  'on-file',
  'description',
  'description-file',
  'field',
  'iteration',
  'own-estimated-time',
  'comment',
  'comment-file',
  'assignee',
  'merge-strategy',
  'reviewer',
  'source-branch',
  'source-project',
  'target-branch',
  'target-project',
  'add-reviewer',
  'remove-reviewer',
  'auto-merge-commit-message',
  'title',
  'commit-message',
  'update-number',
  'since-update',
  'until-update',
  'action',
  'comment-id',
  'reply-id',
])

const SHORTS: Readonly<Record<string, ShortFlagSpec>> = {
  h: { long: 'help', kind: 'bool' },
  p: { long: 'param', kind: 'value' },
}

function longFlagKind(name: string): FlagKind | undefined {
  if (LONG_BOOL.has(name)) return 'bool'
  if (LONG_VALUE.has(name)) return 'value'
  return undefined
}

function boolValue(raw: string): boolean | undefined {
  const value = raw.toLowerCase()
  if (value === 'true' || value === '1' || value === 't') return true
  if (value === 'false' || value === '0' || value === 'f') return false
  return undefined
}

/**
 * Parse tod-like argv conservatively. Known flags follow pflag semantics
 * (repeated boolean/value flags: last wins; repeated values are retained for
 * inspection), short groups are traversed until a value-taking shorthand, and
 * unknown flag shapes mark the result ambiguous instead of guessing.
 */
export function parseTodArgs(args: readonly string[]): ParsedTodArgs {
  const positionals: string[] = []
  const leadingPositionals: string[] = []
  const bools = new Map<string, boolean>()
  const values = new Map<string, string[]>()
  let ambiguous = false
  let sawFlag = false

  const recordValue = (name: string, value: string): void => {
    const list = values.get(name)
    if (list === undefined) values.set(name, [value])
    else list.push(value)
  }

  let index = 0
  while (index < args.length) {
    const arg = args[index] as string
    if (arg === '--') {
      sawFlag = true
      positionals.push(...args.slice(index + 1))
      break
    }
    if (arg === '-' || !arg.startsWith('-')) {
      positionals.push(arg)
      if (!sawFlag) leadingPositionals.push(arg)
      index += 1
      continue
    }
    sawFlag = true
    if (arg.startsWith('--')) {
      const body = arg.slice(2)
      const equals = body.indexOf('=')
      const name = equals === -1 ? body : body.slice(0, equals)
      const inline = equals === -1 ? undefined : body.slice(equals + 1)
      const kind = longFlagKind(name)
      if (kind === undefined) {
        ambiguous = true
        index += 1
        continue
      }
      if (kind === 'bool') {
        if (inline === undefined) bools.set(name, true)
        else {
          const parsed = boolValue(inline)
          if (parsed === undefined) ambiguous = true
          else bools.set(name, parsed)
        }
        index += 1
        continue
      }
      if (inline !== undefined) {
        recordValue(name, inline)
        index += 1
        continue
      }
      const next = args[index + 1]
      if (next === undefined) {
        ambiguous = true
        index += 1
        continue
      }
      recordValue(name, next)
      index += 2
      continue
    }

    const chars = arg.slice(1)
    let consumedNext = false
    let offset = 0
    while (offset < chars.length) {
      const letter = chars[offset] as string
      const spec = SHORTS[letter]
      if (spec === undefined) {
        ambiguous = true
        break
      }
      if (spec.kind === 'bool') {
        bools.set(spec.long, true)
        offset += 1
        continue
      }
      let value = chars.slice(offset + 1)
      if (value.startsWith('=')) {
        ambiguous = true
        value = value.slice(1)
      }
      if (value === '') {
        const next = args[index + 1]
        if (next === undefined) {
          ambiguous = true
          break
        }
        value = next
        consumedNext = true
      }
      recordValue(spec.long, value)
      break
    }
    index += consumedNext ? 2 : 1
  }

  return {
    positionals,
    leadingPositionals,
    bools,
    values,
    ambiguous,
    sawFlag,
  }
}

export function flagBool(parsed: ParsedTodArgs, name: string): boolean {
  return parsed.bools.get(name) === true
}

export function flagValues(parsed: ParsedTodArgs, name: string): readonly string[] {
  return parsed.values.get(name) ?? []
}

export function lastFlagValue(parsed: ParsedTodArgs, name: string): string | undefined {
  const list = flagValues(parsed, name)
  return list.length === 0 ? undefined : list[list.length - 1]
}
