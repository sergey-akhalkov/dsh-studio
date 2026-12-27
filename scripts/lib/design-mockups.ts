/**
 * The change-intake mockup check under the strict capture contract.
 *
 * `openspec/changes/<name>/mockups/README.md` is the machine-readable record:
 * near its top it carries `mockup: mockups/<tracked copy>` and, optionally,
 * `source: <original path>`. The copy must be a regular non-empty file inside
 * the change's mockups directory, not README.md; when the original is readable
 * its SHA-256 must match.
 *
 * Citations are plain paths or exact inline-code spans, never Markdown links:
 * HTML comments, fenced and indented code, link definitions, and link syntax
 * are masked before the exact copy or checklist path is looked for in
 * proposal.md, design.md, tasks.md, and the applicable Visual contract. The
 * Visual contract is the delta spec's normally, or design.md's under a
 * top-level `skip_specs: true`.
 *
 * A change without a mockups/README.md records no mockup and passes.
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** One check result: the recorded path and the named problems. */
export interface DesignMockupResult {
  readonly recorded: string | null
  readonly problems: readonly string[]
}

const CHANGE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const MOCKUP_LINE = /^\s*mockup:\s*(.+?)\s*$/imu
const SOURCE_LINE = /^\s*source:\s*(.+?)\s*$/imu
const TASK_ITEM = /^\s*-\s*\[[ xX]\]\s*\d+\.\d+\s+(.+)$/u
const VISUAL_CONTRACT_REQUIREMENT = /^###\s+Requirement:\s*Visual contract\s*$/iu
const REQUIREMENT = /^###\s+Requirement:/u
const REQUIREMENTS_SECTION = /^##\s+(?:ADDED|MODIFIED|REMOVED)\s+Requirements/u
const VISUAL_CONTRACT_HEADING = /^(#{1,6})\s+.*\bvisual contract\b/iu
const CHECKLIST_ITEM = /^\s*(?:(?:[-*]|\d+\.)\s+\[[ xX]\]\s+\S|(?:[-*]|\d+\.)\s+(?!\[[ xX]\])\S)/u
const ENUMERATED_WIDTH =
  /((?:(?:\d{3,4})\s*(?:(?:,|\band\b|\bor\b|&|to|through|–|—|-)\s*)+)*\d{3,4})\s*px/giu
const PATH_RUN = /(?:\.{1,2}\/)?(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/gu
const COMPARE_IMPLEMENTATION =
  /\bcompare\s+(?:the\s+)?(?:implementation|implemented(?:\s+[\p{L}][\p{L}\p{N}_-]*){0,4})\s+(?:with|against)\b/iu
const VERIFY_IMPLEMENTATION_MATCHES =
  /\bverify\s+(?:that\s+)?(?:the\s+)?(?:implementation|implemented(?:\s+[\p{L}][\p{L}\p{N}_-]*){0,4})\s+matches\b/iu
const IMPLEMENTATION_WORD = /\b(?:implementation|implemented)\b/iu
const MEDIA_FILENAME =
  /(?:"[^"\n]*?\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)"|'[^'\n]*?\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)'|\b[A-Za-z0-9._-]+\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)\b)/giu

function normalizePath(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/')).replace(/^\.\//u, '')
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
  if (content.includes('`') || /\]\s*[([\]]/u.test(content) || /^\[.*\]$/u.test(content)) {
    return { value: null, invalid: true }
  }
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

function maskNonNewlines(segment: string): string {
  return segment.replace(/[^\n]/gu, ' ')
}

/**
 * Mask HTML comments, fenced (3+ backticks or tildes, closed by the same
 * character at equal or greater length, unclosed to EOF) and indented code,
 * and reference definition lines before any citation is looked for.
 */
function maskBlocks(text: string): string {
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? []
  const out: string[] = []
  let fence: { char: string; length: number } | null = null
  let inComment = false
  for (const rawLine of lines) {
    const newline = rawLine.endsWith('\n') ? '\n' : ''
    const line = newline === '' ? rawLine : rawLine.slice(0, -1)
    if (fence !== null) {
      out.push(maskNonNewlines(line) + newline)
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/u.exec(line)
      if (
        closing !== null &&
        closing[1]?.[0] === fence.char &&
        (closing[1]?.length ?? 0) >= fence.length
      ) {
        fence = null
      }
      continue
    }
    if (!inComment) {
      const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line)
      if (opening !== null) {
        const marker = opening[1] ?? ''
        fence = { char: marker[0] ?? '`', length: marker.length }
        out.push(maskNonNewlines(line) + newline)
        continue
      }
      if (/^(?: {4}|\t)/u.test(line)) {
        out.push(maskNonNewlines(line) + newline)
        continue
      }
    }
    let maskedLine = ''
    let index = 0
    while (index < line.length) {
      if (inComment) {
        const close = line.indexOf('-->', index)
        if (close === -1) {
          maskedLine += maskNonNewlines(line.slice(index))
          index = line.length
        } else {
          maskedLine += maskNonNewlines(line.slice(index, close + 3))
          index = close + 3
          inComment = false
        }
      } else {
        const open = line.indexOf('<!--', index)
        if (open === -1) {
          maskedLine += line.slice(index)
          index = line.length
        } else {
          maskedLine += line.slice(index, open)
          maskedLine += maskNonNewlines(line.slice(open, open + 4))
          index = open + 4
          inComment = true
        }
      }
    }
    out.push(maskedLine + newline)
  }
  return out.join('').replace(/^[ \t]{0,3}\[[^\]\n]+\]:[^\n]*$/gmu, (line) => maskNonNewlines(line))
}

function findClosingBackticks(text: string, start: number, length: number): number {
  let index = start
  while (index < text.length) {
    if (text[index] === '`') {
      let end = index
      while (end < text.length && text[end] === '`') end++
      if (end - index === length) return index
      index = end
    } else {
      index++
    }
  }
  return -1
}

function findLabelEnd(text: string, open: number): number {
  let depth = 0
  let index = open
  while (index < text.length) {
    const ch = text[index]
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '`') {
      let runEnd = index
      while (runEnd < text.length && text[runEnd] === '`') runEnd++
      const close = findClosingBackticks(text, runEnd, runEnd - index)
      index = close === -1 ? runEnd : close + (runEnd - index)
      continue
    }
    if (ch === '[') depth++
    if (ch === ']') {
      depth--
      if (depth === 0) return index
    }
    index++
  }
  return -1
}

function findParenEnd(text: string, open: number): number {
  let depth = 0
  let index = open
  while (index < text.length) {
    const ch = text[index]
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '<') {
      const end = text.indexOf('>', index + 1)
      if (end !== -1) {
        index = end + 1
        continue
      }
    }
    if (ch === '"' || ch === "'") {
      let end = index + 1
      while (end < text.length && text[end] !== ch && text[end] !== '\n') {
        if (text[end] === '\\') end++
        end++
      }
      if (end < text.length && text[end] === ch) {
        index = end + 1
        continue
      }
    }
    if (ch === '(') depth++
    if (ch === ')') {
      depth--
      if (depth === 0) return index
    }
    index++
  }
  return -1
}

interface CitationScan {
  readonly inlineCode: readonly string[]
  readonly prose: string
}

/**
 * Split Markdown into exact inline-code span contents and ordinary prose.
 * Links (inline, reference, and bracket labels) are masked whole, including
 * code spans inside their labels and their destinations/titles; code spans
 * consume link syntax inside them as literal content.
 */
function scanCitations(text: string): CitationScan {
  const masked = maskBlocks(text)
  const inlineCode: string[] = []
  let prose = ''
  let index = 0
  while (index < masked.length) {
    const ch = masked[index]
    if (ch === '`') {
      let runEnd = index
      while (runEnd < masked.length && masked[runEnd] === '`') runEnd++
      const length = runEnd - index
      const close = findClosingBackticks(masked, runEnd, length)
      if (close === -1) {
        prose += masked.slice(index, runEnd)
        index = runEnd
        continue
      }
      inlineCode.push(masked.slice(runEnd, close))
      prose += ' '
      index = close + length
      continue
    }
    if (ch === '[') {
      const labelEnd = findLabelEnd(masked, index)
      if (labelEnd === -1) {
        prose += ch
        index++
        continue
      }
      let after = labelEnd + 1
      while (after < masked.length && (masked[after] === ' ' || masked[after] === '\t')) after++
      if (masked[after] === '(') {
        const parenEnd = findParenEnd(masked, after)
        const end = parenEnd === -1 ? masked.length : parenEnd + 1
        prose += maskNonNewlines(masked.slice(index, end))
        index = end
        continue
      }
      if (masked[after] === '[') {
        let endRef = after + 1
        while (endRef < masked.length) {
          if (masked[endRef] === '\\') {
            endRef += 2
            continue
          }
          if (masked[endRef] === ']') break
          endRef++
        }
        const end = endRef < masked.length ? endRef + 1 : masked.length
        prose += maskNonNewlines(masked.slice(index, end))
        index = end
        continue
      }
      prose += maskNonNewlines(masked.slice(index, labelEnd + 1))
      index = labelEnd + 1
      continue
    }
    prose += ch
    index++
  }
  return { inlineCode, prose }
}

/**
 * True when the document cites one of the allowed paths as a plain path or an
 * exact inline-code span (which may contain spaces or brackets).
 */
function namesPath(text: string, allowed: readonly string[]): boolean {
  const { inlineCode, prose } = scanCitations(text)
  for (const code of inlineCode) {
    if (allowed.includes(normalizePath(code.trim()))) return true
  }
  for (const match of prose.matchAll(PATH_RUN)) {
    const token = normalizePath(match[0].replace(/[.,;:!?]+$/u, ''))
    if (allowed.includes(token)) return true
  }
  return false
}

/** Plain prose with links, inline code, and media filenames removed. */
function implementationProse(text: string): string {
  return scanCitations(text).prose.replace(MEDIA_FILENAME, ' ')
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
  const draftPath = `.dsh/issue-triage/drafts/${name}/interface.md`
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
  const canonical = workspaceRelativePath(root, machine.value)
  if (canonical === null) {
    return {
      declared: true,
      path: null,
      error: `${draftPath} \`mockup:\` ${machine.value} is outside the workspace; record a path inside the repository`,
    }
  }
  return { declared: true, path: canonical, error: null }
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

/** The canonical workspace-relative POSIX path, or null when it leaves the workspace. */
function workspaceRelativePath(root: string, recorded: string): string | null {
  const target = resolve(root, recorded.replaceAll('\\', '/'))
  const rel = relative(root, target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return normalizePath(rel)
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
  const source = sourceValue === null ? null : workspaceRelativePath(root, sourceValue)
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
  if (sourceValue !== null && source === null) {
    problems.push(
      `${readmePath} \`source:\` ${sourceValue} is outside the workspace; record a path inside the repository`,
    )
  }

  if (draftPath !== null && sourceValue !== null && source !== null && source !== draftPath) {
    problems.push(
      `${readmePath} source ${sourceValue} does not identify the draft-approved ${draftPath}; the tracked copy is stale`,
    )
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
  const cites = (text: string | undefined): boolean =>
    text !== undefined && namesPath(text, allowed)
  const copyLabel = copyAllowed[0] ?? 'mockups/<tracked file>'
  for (const artifact of ['proposal.md', 'design.md', 'tasks.md']) {
    const path = `${changeDir}/${artifact}`
    if (!cites(readText(root, path))) {
      problems.push(
        `${path} does not name ${copyLabel} or mockups/README.md as a plain path or exact inline-code span (put names with spaces or brackets in inline code); Markdown links, link labels, reference definitions, fenced code, and HTML comments do not count`,
      )
    }
  }

  const contracts: Array<{ text: string; path: string }> = []
  if (declaresSkipSpecs(root, changeDir)) {
    const designPath = `${changeDir}/design.md`
    const designContract = visualContractSection(readText(root, designPath) ?? '')
    if (designContract === undefined || !cites(designContract)) {
      problems.push(
        `${designPath} has no Visual contract section naming ${copyLabel} or mockups/README.md as a plain path or exact inline-code span (put names with spaces or brackets in inline code)`,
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
    if (!contracts.some((contract) => cites(contract.text))) {
      problems.push(
        `${changeDir}/specs/<capability>/spec.md has no Visual contract requirement naming ${copyLabel} or mockups/README.md as a plain path or exact inline-code span (put names with spaces or brackets in inline code)`,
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
    const comparison = COMPARE_IMPLEMENTATION.exec(text) ?? VERIFY_IMPLEMENTATION_MATCHES.exec(text)
    if (comparison === null) return false
    const window = text.slice(comparison.index, comparison.index + 240)
    if (!IMPLEMENTATION_WORD.test(implementationProse(window))) return false
    if (!namesPath(window, copyAllowed)) return false
    return widths.every((width) => new RegExp(`(?:^|[^0-9])${width}(?![0-9])`, 'u').test(window))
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
    return { recorded: `.dsh/issue-triage/drafts/${name}/interface.md`, problems: [draft.error] }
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
