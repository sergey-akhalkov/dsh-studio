/**
 * The change-intake mockup check under the strict capture contract.
 *
 * `openspec/changes/<name>/mockups/README.md` is the machine-readable record:
 * near its top it carries `mockup: mockups/<tracked copy>` and, optionally,
 * `source: <original path>`. The copy must be a regular non-empty file inside
 * the change's mockups directory, not README.md; when the original is readable
 * its SHA-256 must match.
 *
 * Citations are plain or inline-code paths, never Markdown links: fenced code,
 * link definitions, and all link syntax are stripped before the exact copy or
 * checklist path is looked for in proposal.md, design.md, tasks.md, and the
 * applicable Visual contract. The Visual contract is the delta spec's normally,
 * or design.md's under a top-level `skip_specs: true`.
 *
 * A change without a mockups/README.md records no mockup and passes.
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, posix, relative } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** One check result: the recorded path and the named problems. */
export interface DesignMockupResult {
  readonly recorded: string | null
  readonly problems: readonly string[]
}

const CHANGE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const MOCKUP_LINE = /^\s*mockup:\s*(.+?)\s*$/imu
const SOURCE_LINE = /^\s*source:\s*(.+?)\s*$/imu
const INLINE_CODE_SPAN = /`([^`\n]+)`/gu
const TASK_ITEM = /^\s*-\s*\[[ xX]\]\s*\d+\.\d+\s+(.+)$/u
const VISUAL_CONTRACT_REQUIREMENT = /^###\s+Requirement:\s*Visual contract\s*$/iu
const REQUIREMENT = /^###\s+Requirement:/u
const REQUIREMENTS_SECTION = /^##\s+(?:ADDED|MODIFIED|REMOVED)\s+Requirements/u
const VISUAL_CONTRACT_HEADING = /^(#{1,6})\s+.*\bvisual contract\b/iu
const CHECKLIST_ITEM = /^\s*(?:(?:[-*]|\d+\.)\s+\[[ xX]\]\s+\S|(?:[-*]|\d+\.)\s+(?!\[[ xX]\])\S)/u
const ENUMERATED_WIDTH =
  /((?:(?:\d{3,4})\s*(?:(?:,|\band\b|\bor\b|&|to|through|–|—|-)\s*)+)*\d{3,4})\s*px/giu
const PATH_RUN = /(?:\.{1,2}\/)?(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/gu
const FENCED_CODE = /^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$/gmu
const LINK_DEFINITION = /^\s{0,3}\[[^\]]+\]:.*$/gmu
const INLINE_LINK = /\[[^\]]*\]\([^)]*\)/gu
const INLINE_LINK_TARGET = /\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu
const HTML_COMMENT = /<!--[\s\S]*?-->/gu
const REFERENCE_LINK = /\[[^\]]*\]\[[^\]]*\]/gu
const BRACKET_LABEL = /\[[^\]]*\]/gu
const IMPLEMENTATION_WORD = /\b(?:implementation|implemented)\b/iu
const MEDIA_FILENAME =
  /(?:"[^"\n]*?\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)"|'[^'\n]*?\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)'|\b[A-Za-z0-9._-]+\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)\b)/giu

function normalizePath(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/')).replace(/^\.\//u, '')
}

function stripFragmentQuery(path: string): string {
  return path.split('#')[0]?.split('?')[0] ?? ''
}

/** Strip one matching pair of outer single or double quotes. */
function stripOuterQuotes(value: string): string {
  const trimmed = value.trim()
  const first = trimmed[0]
  if ((first === '"' || first === "'") && trimmed.at(-1) === first) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function readText(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, path), 'utf8')
  } catch {
    return undefined
  }
}

function readBytes(root: string, path: string): Buffer | undefined {
  try {
    return readFileSync(join(root, path))
  } catch {
    return undefined
  }
}

function isRegularFile(root: string, path: string): boolean {
  try {
    return statSync(join(root, path)).isFile()
  } catch {
    return false
  }
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

interface MachineValue {
  /** The one plain path or inline-code path, or null when the line is absent/empty. */
  readonly value: string | null
  /** True when the line carries a composite or link value instead of one path. */
  readonly invalid: boolean
}

/**
 * Read one machine line. It accepts exactly one plain path (which may contain
 * spaces) or exactly one inline-code path; a composite such as a link with an
 * inline-code label is refused.
 */
function machineValue(text: string, pattern: RegExp): MachineValue {
  const match = pattern.exec(text)
  if (match === null) return { value: null, invalid: false }
  const content = (match[1] ?? '').trim()
  if (content === '') return { value: null, invalid: false }
  const code = /^`([^`\n]+)`$/u.exec(content)
  if (code !== null) {
    const value = stripOuterQuotes(code[1] ?? '')
    return { value: value === '' ? null : value, invalid: false }
  }
  if (content.includes('`') || /[[\]]/u.test(content)) return { value: null, invalid: true }
  const value = stripOuterQuotes(content)
  return { value: value === '' ? null : value, invalid: false }
}

/** The delta spec's Visual contract requirement body, when declared. */
function visualContractRequirement(text: string): string | undefined {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((line) => VISUAL_CONTRACT_REQUIREMENT.test(line))
  if (start < 0) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (REQUIREMENT.test(line) || REQUIREMENTS_SECTION.test(line)) break
    body.push(line)
  }
  return body.join('\n')
}

/** A design.md Visual contract section body, ended by the next same-level heading. */
function visualContractSection(text: string): string | undefined {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((line) => VISUAL_CONTRACT_HEADING.test(line))
  if (start < 0) return undefined
  const heading = /^(#+)\s+/u.exec(lines[start] ?? '')
  const level = heading?.[1]?.length ?? 1
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    const next = /^(#+)\s+/u.exec(line)
    if (next !== null && (next[1]?.length ?? 0) <= level) break
    body.push(line)
  }
  return body.join('\n')
}

/** Widths named with a shared or repeated px unit, 3-4 digits. */
function requiredWidths(texts: readonly string[]): string[] {
  const widths = new Set<string>()
  for (const text of texts) {
    for (const line of text.split(/\r?\n/u)) {
      for (const match of line.matchAll(ENUMERATED_WIDTH)) {
        for (const width of (match[1] ?? '').matchAll(/\d{3,4}/gu)) widths.add(width[0] ?? '')
      }
    }
  }
  return [...widths].sort()
}

/** True only for a boolean top-level `skip_specs: true`, like the workflow engine. */
function declaresSkipSpecs(root: string, changeDir: string): boolean {
  const text = readText(root, `${changeDir}/.openspec.yaml`)
  if (text === undefined) return false
  try {
    const document: unknown = parseYaml(text)
    return (
      typeof document === 'object' &&
      document !== null &&
      !Array.isArray(document) &&
      (document as Record<string, unknown>).skip_specs === true
    )
  } catch {
    return false
  }
}

/**
 * Strip fenced code, link definition lines, and all Markdown link syntax
 * (labels and targets) so only plain or inline-code paths remain.
 */
function plainText(text: string): string {
  return text
    .replace(HTML_COMMENT, ' ')
    .replace(FENCED_CODE, ' ')
    .replace(LINK_DEFINITION, ' ')
    .replace(INLINE_LINK, ' ')
    .replace(REFERENCE_LINK, ' ')
    .replace(BRACKET_LABEL, ' ')
}

/** Inline Markdown link targets outside comments, code spans, fenced code, and definition lines. */
function inlineTargets(text: string): string[] {
  const body = text
    .replace(HTML_COMMENT, ' ')
    .replace(FENCED_CODE, ' ')
    .replace(LINK_DEFINITION, ' ')
    .replace(INLINE_CODE_SPAN, ' ')
  return [...body.matchAll(INLINE_LINK_TARGET)].map((match) =>
    normalizePath(stripFragmentQuery((match[1] ?? '').replace(/^<|>$/gu, '').trim())),
  )
}

/**
 * True when the document cites one of the allowed paths as a plain path, an
 * exact inline-code path (which may contain spaces), or the target of an inline
 * Markdown link resolved against the document directory. A link label, a code
 * span containing link syntax, and every reference-style definition are never
 * citations.
 */
function namesPath(text: string, allowed: readonly string[], documentPath = ''): boolean {
  const body = plainText(text)
  for (const match of body.matchAll(INLINE_CODE_SPAN)) {
    const value = normalizePath((match[1] ?? '').trim())
    if (allowed.includes(value)) return true
  }
  const documentDirectory = documentPath === '' ? '' : posix.dirname(normalizePath(documentPath))
  for (const target of inlineTargets(text)) {
    if (documentDirectory === '') {
      if (allowed.includes(target)) return true
      continue
    }
    const resolved = target.startsWith('openspec/')
      ? target
      : posix.normalize(posix.join(documentDirectory, target))
    if (allowed.includes(resolved)) return true
  }
  const prose = body.replace(INLINE_CODE_SPAN, ' ')
  for (const match of prose.matchAll(PATH_RUN)) {
    const token = normalizePath(match[0].replace(/[.,;:!?]+$/u, ''))
    if (allowed.includes(token)) return true
  }
  return false
}

/** Plain prose with links, inline code, and media filenames removed. */
function implementationProse(text: string): string {
  return plainText(text).replace(INLINE_CODE_SPAN, ' ').replace(MEDIA_FILENAME, ' ')
}

interface DraftRecord {
  /** True once the interface draft carries a `mockup:` line. */
  readonly declared: boolean
  /** The approved original path, or null for an explicit `mockup: none`. */
  readonly path: string | null
  /** A malformed mockup value that must fail; only an explicit `none` skips validation. */
  readonly error: string | null
}

function draftRecord(root: string, name: string): DraftRecord {
  const draftPath = `.dsh/workflows/drafts/${name}/interface.md`
  const text = readText(root, draftPath)
  if (text === undefined || MOCKUP_LINE.exec(text) === null) {
    return { declared: false, path: null, error: null }
  }
  const machine = machineValue(text, MOCKUP_LINE)
  if (machine.invalid || machine.value === null) {
    return {
      declared: true,
      path: null,
      error: `${draftPath} \`mockup:\` is malformed; use exactly one plain path, one inline-code path, or \`none\``,
    }
  }
  if (machine.value.toLowerCase() === 'none') {
    return { declared: true, path: null, error: null }
  }
  return { declared: true, path: normalizePath(machine.value), error: null }
}

/** Non-README files already present under the change's mockups directory. */
function orphanMockupFiles(root: string, changeDir: string): string[] {
  const directory = join(root, changeDir, 'mockups')
  if (!existsSync(directory)) return []
  return readdirSync(directory).filter(
    (entry) =>
      entry.toLowerCase() !== 'readme.md' && isRegularFile(root, `${changeDir}/mockups/${entry}`),
  )
}

/** The workspace-relative form of a recorded path, absolute paths included. */
function workspaceRelativePath(root: string, path: string): string {
  const normalized = normalizePath(path)
  if (normalized.startsWith('/') || /^[A-Za-z]:\//u.test(normalized)) {
    return normalizePath(relative(root, normalized))
  }
  return normalized
}

/** The README source names the same approved mockup as the draft path. */
function sameApprovedMockup(root: string, source: string, draftPath: string): boolean {
  return workspaceRelativePath(root, source) === workspaceRelativePath(root, draftPath)
}

/**
 * Check one recorded capture; the draft path (when present) is the approved
 * original, and the README supplies the machine lines and tracked copy.
 */
function checkCapture(
  root: string,
  name: string,
  readme: string | undefined,
  draftPath: string | null,
): DesignMockupResult {
  const changeDir = `openspec/changes/${name}`
  const readmePath = `${changeDir}/mockups/README.md`
  const problems: string[] = []

  if (readme === undefined) {
    problems.push(
      `missing ${readmePath}; add the \`mockup: mockups/<tracked copy file>\` and optional \`source:\` machine lines plus the checklist`,
    )
    if (draftPath !== null) {
      problems.push(
        `missing tracked mockup copy under ${changeDir}/mockups/ for the draft-approved ${draftPath}`,
      )
    }
    return { recorded: draftPath ?? readmePath, problems }
  }

  const copyMachine = machineValue(readme, MOCKUP_LINE)
  const sourceMachine = machineValue(readme, SOURCE_LINE)
  const copyValue = copyMachine.value
  const sourceValue = sourceMachine.value
  const copyRelative = copyValue === null ? null : normalizePath(copyValue)
  const copyPath =
    copyRelative !== null && /^mockups\/[^/]+$/u.test(copyRelative)
      ? `${changeDir}/${copyRelative}`
      : null
  const copyName = copyPath === null ? null : basename(copyPath)
  const source = sourceValue === null ? null : normalizePath(sourceValue)
  const approved = draftPath ?? source

  if (copyMachine.invalid) {
    problems.push(
      `${readmePath} \`mockup:\` must be exactly one plain path or one inline-code path; a link or composite value is not accepted`,
    )
  } else if (copyValue === null) {
    problems.push(`${readmePath} has no \`mockup: mockups/<tracked copy file>\` machine line`)
  } else if (
    copyPath === null ||
    (copyName?.toLowerCase() ?? '') === 'readme.md' ||
    copyRelative?.includes('..')
  ) {
    problems.push(
      `${readmePath} records ${copyValue}; \`mockup:\` must name one file under mockups/ and not README.md`,
    )
  }

  if (sourceMachine.invalid) {
    problems.push(
      `${readmePath} \`source:\` must be exactly one plain path or one inline-code path; a link or composite value is not accepted`,
    )
  }

  if (draftPath !== null && sourceValue !== null) {
    if (!sameApprovedMockup(root, sourceValue, draftPath)) {
      problems.push(
        `${readmePath} source ${sourceValue} does not identify the draft-approved ${draftPath}; the tracked copy is stale`,
      )
    }
  }

  const copyAllowed =
    copyName === null ? [] : [`mockups/${copyName}`, `${changeDir}/mockups/${copyName}`]
  if (copyPath !== null && copyAllowed.length > 0) {
    if (!existsSync(join(root, copyPath))) {
      problems.push(
        `missing mockup copy ${copyPath}; add the tracked copy recorded in ${readmePath}`,
      )
    } else if (!isRegularFile(root, copyPath)) {
      problems.push(
        `mockup copy ${copyPath} is not a regular file; copy the approved mockup content`,
      )
    } else {
      const bytes = readBytes(root, copyPath)
      if (bytes === undefined) {
        problems.push(
          `missing mockup copy ${copyPath}; add the tracked copy recorded in ${readmePath}`,
        )
      } else if (bytes.length === 0) {
        problems.push(`mockup copy ${copyPath} is empty; copy the approved mockup content`)
      } else if (approved !== null) {
        const original = readBytes(root, approved)
        if (original !== undefined && digest(original) !== digest(bytes)) {
          problems.push(
            `mockup copy ${copyPath} differs from ${approved}; refresh the tracked copy and its checklist`,
          )
        }
      }
    }
  }

  if (!readme.split(/\r?\n/u).some((line) => CHECKLIST_ITEM.test(line))) {
    problems.push(
      `${readmePath} has no checklist item; add at least one concrete comparison item for the mockup`,
    )
  }

  const checklistAllowed = ['mockups/README.md', readmePath]
  const allowed = [...copyAllowed, ...checklistAllowed]
  const cites = (text: string | undefined, documentPath: string): boolean =>
    text !== undefined && namesPath(text, allowed, documentPath)
  const copyLabel = copyAllowed[0] ?? 'mockups/<tracked file>'
  for (const artifact of ['proposal.md', 'design.md', 'tasks.md']) {
    const path = `${changeDir}/${artifact}`
    if (!cites(readText(root, path), path)) {
      problems.push(
        `${path} does not name ${copyLabel} or mockups/README.md as a plain path or exact inline link; link labels, reference definitions, fenced code, and HTML comments do not count`,
      )
    }
  }

  const contracts: Array<{ text: string; path: string }> = []
  if (declaresSkipSpecs(root, changeDir)) {
    const designPath = `${changeDir}/design.md`
    const designContract = visualContractSection(readText(root, designPath) ?? '')
    if (designContract === undefined || !cites(designContract, designPath)) {
      problems.push(
        `${designPath} has no Visual contract section naming ${copyLabel} or mockups/README.md as a plain path or exact inline link`,
      )
    } else {
      contracts.push({ text: designContract, path: designPath })
    }
  } else {
    const specDirectory = join(root, changeDir, 'specs')
    const specFiles = existsSync(specDirectory)
      ? readdirSync(specDirectory).map((entry) => `${changeDir}/specs/${entry}/spec.md`)
      : []
    for (const path of specFiles) {
      const contract = visualContractRequirement(readText(root, path) ?? '')
      if (contract !== undefined) contracts.push({ text: contract, path })
    }
    if (!contracts.some((contract) => cites(contract.text, contract.path))) {
      problems.push(
        `${changeDir}/specs/<capability>/spec.md has no Visual contract requirement naming ${copyLabel} or mockups/README.md as a plain path or exact inline link`,
      )
    }
  }

  const tasksPath = `${changeDir}/tasks.md`
  const tasks = readText(root, tasksPath) ?? ''
  const widths = requiredWidths([...contracts.map((contract) => contract.text), readme])
  const visualTask = tasks.split(/\r?\n/u).some((line) => {
    const task = TASK_ITEM.exec(line)
    if (task === null) return false
    const text = task[1] ?? ''
    // The implementation and the recorded copy must be the two objects of one
    // comparison construction, not independent words in the same line.
    const comparison =
      /\b(?:compare|verify)\b[^.]{0,80}\b(?:implementation|implemented)\b[^.]{0,80}\b(?:with|against|matches)\b/iu.exec(
        text,
      )
    if (comparison === null) return false
    const window = text.slice(comparison.index, comparison.index + 240)
    if (!IMPLEMENTATION_WORD.test(implementationProse(window))) return false
    if (!namesPath(window, copyAllowed, tasksPath)) return false
    return widths.every((width) => new RegExp(`(?:^|[^0-9])${width}(?![0-9])`, 'u').test(text))
  })
  if (!visualTask) {
    const widthText = widths.length === 0 ? 'the contract widths' : `${widths.join(', ')} px`
    problems.push(
      `${tasksPath} has no numbered visual verification task binding the implementation to ${copyLabel} with compare/with|against or verify/matches and ${widthText}`,
    )
  }

  return { recorded: copyPath ?? draftPath ?? readmePath, problems }
}

/**
 * Check one change's mockup capture.
 * @param root - repository root.
 * @param name - change name; must be kebab-case.
 * @returns the recorded path and every named problem with its remedy.
 */
export function checkDesignMockups(root: string, name: string): DesignMockupResult {
  if (!CHANGE_NAME.test(name)) throw new Error(`change name must be kebab-case: ${name}`)
  const changeDir = `openspec/changes/${name}`
  const readmePath = `${changeDir}/mockups/README.md`
  const draft = draftRecord(root, name)
  if (draft.error !== null) {
    return { recorded: `.dsh/workflows/drafts/${name}/interface.md`, problems: [draft.error] }
  }
  if (draft.declared && draft.path === null) return { recorded: null, problems: [] }
  const readme = readText(root, readmePath)
  if (draft.declared && draft.path !== null) return checkCapture(root, name, readme, draft.path)
  if (readme !== undefined) return checkCapture(root, name, readme, null)
  const orphans = orphanMockupFiles(root, changeDir)
  if (orphans.length === 0) return { recorded: null, problems: [] }
  return {
    recorded: `${changeDir}/mockups/${orphans[0] ?? ''}`,
    problems: [
      `missing ${readmePath}; add the checklist and the \`mockup: mockups/<tracked copy file>\` machine line`,
      `${readmePath} has no checklist item; add at least one concrete comparison item for the mockup`,
    ],
  }
}
