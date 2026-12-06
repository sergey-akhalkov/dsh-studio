/**
 * The change-intake mockup check: a change that recorded an owner-approved
 * mockup must carry its tracked copy, a README checklist with at least one
 * item, citations of that exact mockup in the planning artifacts and a Visual
 * contract, and a numbered visual verification task naming the contract's
 * widths. The tracked `mockups/README.md` is the authoritative record of the
 * copy; the interface draft is only an optional fallback. When the change
 * records a top-level `skip_specs: true`, the Visual contract may live in
 * design.md instead of a delta spec. A change without a mockup passes without
 * a copy. Pure filesystem reading; the CLI entry point prints the problems.
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, posix } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** One check result: the recorded path and the named problems. */
export interface DesignMockupResult {
  readonly recorded: string | null
  readonly problems: readonly string[]
}

interface RecordedMockup {
  /** The original mockup path recorded by the README (or the draft fallback). */
  readonly source: string | null
  /** The tracked copy under the change's mockups directory, root-relative. */
  readonly copy: string | null
}

const CHANGE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const MOCKUP_LINE = /^\s*mockup:\s*(.+?)\s*$/imu
const TASK_ITEM = /^\s*-\s*\[[ xX]\]\s*\d+\.\d+\s+(.+)$/u
const VISUAL_CONTRACT_REQUIREMENT = /^###\s+Requirement:\s*Visual contract\s*$/iu
const REQUIREMENT = /^###\s+Requirement:/u
const REQUIREMENTS_SECTION = /^##\s+(?:ADDED|MODIFIED|REMOVED)\s+Requirements/u
const VISUAL_CONTRACT_HEADING = /^(#{1,6})\s+.*\bvisual contract\b/iu
// A plain list item or a task item with non-empty text; an empty `- [ ]` is not a checklist.
const CHECKLIST_ITEM = /^\s*(?:(?:[-*]|\d+\.)\s+\[[ xX]\]\s+\S|(?:[-*]|\d+\.)\s+(?!\[[ xX]\])\S)/u
// One or more 3-4 digit widths sharing a final `px`, with a plain enumeration.
const ENUMERATED_WIDTH =
  /((?:(?:\d{3,4})\s*(?:(?:,|\band\b|\bor\b|&|to|through|–|—|-)\s*)+)*\d{3,4})\s*px/giu
// A path token continues through these characters, so `previous-` never matches a suffix.
const PATH_TOKEN = /[A-Za-z0-9._/-]/u
const PATH_SUFFIX = /[A-Za-z0-9_/-]/u
// A path run keeps the whole suffix, so `review.html.bak`/`.html.png` never matches `review.html`.
const PATH_RUN = /(?:\.{1,2}\/)?(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/gu
const MOCKUP_EXTENSION = /\.(?:html?|png|jpe?g|webp|svg)$/iu
const MOCKUP_TOKEN = /[`"']?([A-Za-z0-9._/-]+\.(?:html?|png|jpe?g|webp|svg))[`"']?/giu
const RUNNING_INTERFACE =
  /\b(?:live|implemented|implementation|rendered|running|dev host|in the app|on screen)\b/iu
// The explicit tracked-copy record: an inline-code span, a link target, or the rest of the line.
const COPY_LABEL = /^\s*(?:tracked\s+copy|tracked\s+file|copy)\s*:\s*(.+?)\s*$/imu
const SOURCE_LABEL = /^\s*source\s*:\s*(.+?)\s*$/imu
const INLINE_CODE = /`([^`\n]+)`/gu
// A Markdown link: only the target inside the parentheses is a citation.
const MARKDOWN_LINK = /\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu
// Reference-style links: full and collapsed forms; a shortcut form resolves by its label.
const REFERENCE_DEFINITION = /^\s{0,3}\[([^\]]+)\]:\s*(<[^>]+>|\S+)(?:\s+.*)?$/gmu
const REFERENCE_FULL = /\[([^\]]*)\]\[([^\]]*)\]/gu
const REFERENCE_SHORTCUT = /\[([^\]]+)\]/gu
const BARE_MEDIA = /\b[A-Za-z0-9._-]+\.(?:html?|png|jpe?g|webp|gif|svg|mp4|mov|webm|pdf)\b/giu
const GENERIC_PATH = /[A-Za-z0-9._/-]+\.[A-Za-z0-9]+/u

function normalizePath(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/')).replace(/^\.\//u, '')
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

function mockupCopies(root: string, name: string): string[] {
  const directory = join(root, 'openspec', 'changes', name, 'mockups')
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((entry) => MOCKUP_EXTENSION.test(entry))
    .sort()
}

/** The tracked copy for a recorded source, preferring the same basename. */
function inferCopy(root: string, name: string, source: string | null): string | null {
  const changeDir = `openspec/changes/${name}`
  const copies = mockupCopies(root, name)
  if (source !== null) {
    const sourceName = basename(normalizePath(source))
    if (copies.includes(sourceName)) return `${changeDir}/mockups/${sourceName}`
  }
  return copies.length === 1 ? `${changeDir}/mockups/${copies[0] ?? ''}` : null
}

/** Mockup file paths in the README, in reading order. */
function mockupTokens(text: string): string[] {
  return [...text.matchAll(MOCKUP_TOKEN)]
    .map((match) => match[1] ?? '')
    .filter((token) => token !== '')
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

/** The first Markdown target, inline-code span, or bare path a field value carries. */
function fieldPath(value: string): string | null {
  const link = [...value.matchAll(MARKDOWN_LINK)][0]?.[1]
  if (link !== undefined) {
    return normalizePath(stripFragmentQuery(link.replace(/^<|>$/gu, '').trim()))
  }
  const code = [...value.matchAll(INLINE_CODE)][0]?.[1]?.trim()
  if (code !== undefined && code !== '') {
    return normalizePath(stripFragmentQuery(stripOuterQuotes(code)))
  }
  const token = GENERIC_PATH.exec(value)?.[0]
  return token === undefined ? null : normalizePath(token)
}

/** An explicit tracked-copy value: any extension, spaces kept, verified by the caller. */
function explicitCopyPath(value: string, changeDir: string): string | null {
  // A Markdown link's target wins over its inline-code label.
  const link = [...value.matchAll(MARKDOWN_LINK)][0]?.[1]
  const code = [...value.matchAll(INLINE_CODE)][0]?.[1]?.trim()
  const raw = link?.replace(/^<|>$/gu, '').trim() ?? code ?? value.trim()
  const cleaned = stripFragmentQuery(stripOuterQuotes(raw))
  if (cleaned === '') return null
  const normalized = normalizePath(cleaned)
  if (normalized.startsWith(`${changeDir}/mockups/`)) return normalized
  if (normalized.startsWith('mockups/')) return `${changeDir}/${normalized}`
  if (!normalized.includes('/')) return `${changeDir}/mockups/${normalized}`
  return normalized
}

/** An inferred copy from inline code: known extension and an existing tracked file. */
function inferredCopyPath(
  value: string,
  changeDir: string,
  copies: readonly string[],
): string | null {
  const normalized = normalizePath(value.trim())
  if (!MOCKUP_EXTENSION.test(normalized)) return null
  if (normalized.startsWith(`${changeDir}/mockups/`)) return normalized
  if (normalized.startsWith('mockups/')) return `${changeDir}/${normalized}`
  if (!normalized.includes('/')) {
    return copies.includes(normalized) ? `${changeDir}/mockups/${normalized}` : null
  }
  return null
}

function fromReadme(root: string, name: string, readme: string): RecordedMockup {
  const changeDir = `openspec/changes/${name}`
  const copies = mockupCopies(root, name)
  const sourceField = SOURCE_LABEL.exec(readme)?.[1]
  const copyField = COPY_LABEL.exec(readme)?.[1]
  const source = sourceField === undefined ? null : fieldPath(sourceField)
  let copy = copyField === undefined ? null : explicitCopyPath(copyField, changeDir)
  const copyDeclared = copyField !== undefined
  if (!copyDeclared && copy === null) {
    // The current change names its bare tracked file in the Verification line.
    for (const match of readme.matchAll(INLINE_CODE)) {
      const candidate = inferredCopyPath(match[1] ?? '', changeDir, copies)
      if (candidate !== null) {
        copy = candidate
        break
      }
    }
  }
  let detectedSource = source
  if (detectedSource === null) {
    const copyName = copy === null ? null : basename(copy)
    detectedSource =
      mockupTokens(readme).find(
        (token) =>
          copy === null ||
          (normalizePath(token) !== copy &&
            (copyName === null ||
              (normalizePath(token) !== copyName &&
                normalizePath(token) !== `mockups/${copyName}`))),
      ) ?? null
  }
  if (!copyDeclared && copy === null) copy = inferCopy(root, name, detectedSource)
  return { source: detectedSource, copy }
}

interface DraftMockup {
  /** True once the draft carries a `mockup:` line. */
  readonly declared: boolean
  /** The approved original path, or null for an explicit `mockup: none`. */
  readonly source: string | null
}

function draftRecord(draft: string | undefined): DraftMockup | null {
  if (draft === undefined) return null
  const match = MOCKUP_LINE.exec(draft)
  if (match === null) return { declared: false, source: null }
  const value = (match[1] ?? '').trim()
  if (value === '' || value.toLowerCase() === 'none') return { declared: true, source: null }
  return { declared: true, source: value }
}

/**
 * Resolve the recorded mockup. A draft `mockup:` path is the approved original
 * and the README supplies the tracked copy; without a draft (a fresh clone) the
 * README record stands alone. An unrecorded mockups directory still reports the
 * missing checklist instead of silently passing.
 */
function recordedMockup(root: string, name: string): RecordedMockup | null {
  const changeDir = `openspec/changes/${name}`
  const readme = readText(root, `${changeDir}/mockups/README.md`)
  const readmeRecord = readme === undefined ? null : fromReadme(root, name, readme)
  const draft = draftRecord(readText(root, `.dsh/workflows/drafts/${name}/interface.md`))
  if (draft?.declared === true) {
    // An explicit `mockup: none` retires any older copy from an earlier approval.
    if (draft.source === null) return null
    const copy = readmeRecord?.copy ?? inferCopy(root, name, draft.source)
    return { source: draft.source, copy }
  }
  if (readmeRecord !== null) return readmeRecord
  if (draft?.source !== null && draft?.source !== undefined) {
    return { source: draft.source, copy: inferCopy(root, name, draft.source) }
  }
  const copies = mockupCopies(root, name)
  return copies.length === 0
    ? null
    : { source: null, copy: `${changeDir}/mockups/${copies[0] ?? ''}` }
}

/**
 * A citation needs the exact reference with a path-token boundary, so a
 * longer file name such as `previous-review.html` never satisfies it.
 */
function hasReference(text: string, reference: string): boolean {
  let index = text.indexOf(reference)
  while (index >= 0) {
    const before = index === 0 ? '' : (text[index - 1] ?? '')
    const after = text[index + reference.length] ?? ''
    // A trailing sentence period is punctuation, but `.html.bak` extends the token.
    const extension = after === '.' && /[A-Za-z0-9]/u.test(text[index + reference.length + 1] ?? '')
    if (!PATH_TOKEN.test(before) && !PATH_SUFFIX.test(after) && !extension) return true
    index = text.indexOf(reference, index + 1)
  }
  return false
}

/** The target of every inline Markdown link; the visible label is never a citation. */
function markdownTargets(text: string): string[] {
  return [...text.matchAll(MARKDOWN_LINK)].map((match) =>
    (match[1] ?? '').replace(/^<|>$/gu, '').trim(),
  )
}

/** Resolve the document's reference definitions by id (case-insensitive). */
function referenceDefinitions(text: string): Map<string, string> {
  const definitions = new Map<string, string>()
  for (const match of text.matchAll(REFERENCE_DEFINITION)) {
    const id = (match[1] ?? '').trim().toLowerCase()
    const target = (match[2] ?? '').replace(/^<|>$/gu, '').trim()
    if (id !== '' && target !== '') definitions.set(id, target)
  }
  return definitions
}

/** Resolve reference usages (full, collapsed, shortcut) to their definitions. */
function referenceUsageTargets(text: string, definitions: ReadonlyMap<string, string>): string[] {
  const targets: string[] = []
  const body = text.replace(MARKDOWN_LINK, ' ').replace(REFERENCE_DEFINITION, ' ')
  const afterFull = body.replace(REFERENCE_FULL, (_whole, label: string, id: string) => {
    const key = (id.trim() === '' ? label.trim() : id.trim()).toLowerCase()
    const target = definitions.get(key)
    if (target !== undefined) targets.push(target)
    return ' '
  })
  afterFull.replace(REFERENCE_SHORTCUT, (whole, label: string) => {
    const target = definitions.get(label.trim().toLowerCase())
    if (target !== undefined) targets.push(target)
    return target === undefined ? whole : ' '
  })
  return targets
}

/** Drop inline links, reference usages, and definition lines before plain tokenization. */
function withoutLinks(text: string, definitions: ReadonlyMap<string, string>): string {
  const body = text.replace(MARKDOWN_LINK, ' ').replace(REFERENCE_DEFINITION, ' ')
  const afterFull = body.replace(REFERENCE_FULL, ' ')
  // A shortcut bracket is a reference only when its label has a definition.
  return afterFull.replace(REFERENCE_SHORTCUT, (whole, label: string) =>
    definitions.has(label.trim().toLowerCase()) ? ' ' : whole,
  )
}

/** Drop link targets but keep their descriptive text for interface detection. */
function interfacePhrase(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(REFERENCE_FULL, (_whole, label: string) => label)
    .replace(REFERENCE_DEFINITION, ' ')
    .replace(INLINE_CODE, ' ')
    .replace(PATH_RUN, ' ')
    .replace(BARE_MEDIA, ' ')
    .replace(/https?:\/\/\S+/gu, ' ')
}

/** Resolve one whole path token in one document against its own directory. */
function pathMatches(
  token: string,
  documentDirectory: string,
  targets: readonly string[],
): boolean {
  const path = stripFragmentQuery(token).replace(/[.,;:!?]+$/u, '')
  const normalized = normalizePath(path)
  // Keep the whole suffix: `review.html.bak`/`.html.png` stays one token.
  if (!/[A-Za-z0-9._-]+\.[A-Za-z0-9]+$/u.test(normalized)) return false
  if (targets.includes(normalized)) return true
  const resolved = posix.normalize(posix.join(documentDirectory, normalized))
  return targets.includes(resolved)
}

/** Resolve the link targets, reference targets, and plain path tokens. */
function cites(
  text: string | undefined,
  documentPath: string,
  targets: readonly string[],
  definitions?: ReadonlyMap<string, string>,
): boolean {
  if (text === undefined) return false
  const documentDirectory = posix.dirname(normalizePath(documentPath))
  const resolved = definitions ?? referenceDefinitions(text)
  for (const target of [...markdownTargets(text), ...referenceUsageTargets(text, resolved)]) {
    if (pathMatches(target, documentDirectory, targets)) return true
  }
  // A label or reference usage is not a citation: only targets and the paths
  // outside links count.
  const plain = withoutLinks(text, resolved)
  for (const match of plain.matchAll(PATH_RUN)) {
    if (pathMatches(match[0], documentDirectory, targets)) return true
  }
  return targets.some((target) => hasReference(plain, target))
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

/** The required widths, taken from the change's own contract or checklist. */
function requiredWidths(contract: readonly string[], checklist: string): string[] {
  const widths = new Set<string>()
  for (const line of [...contract, checklist].join('\n').split(/\r?\n/u)) {
    for (const match of line.matchAll(ENUMERATED_WIDTH)) {
      for (const width of (match[1] ?? '').matchAll(/\d{3,4}/gu)) widths.add(width[0] ?? '')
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
 * Check one change's mockup capture.
 * @param root - repository root.
 * @param name - change name; must be kebab-case.
 * @returns the recorded path and every named problem with its remedy.
 */
export function checkDesignMockups(root: string, name: string): DesignMockupResult {
  if (!CHANGE_NAME.test(name)) throw new Error(`change name must be kebab-case: ${name}`)
  const record = recordedMockup(root, name)
  if (record === null) return { recorded: null, problems: [] }

  const problems: string[] = []
  const changeDir = `openspec/changes/${name}`
  const readmePath = `${changeDir}/mockups/README.md`
  const copy = record.copy
  const copyName = copy === null ? null : basename(copy)
  const mockupTargets = [
    ...(record.source === null ? [] : [normalizePath(record.source)]),
    ...(copy === null ? [] : [normalizePath(copy)]),
  ]
  if (copyName !== null) {
    mockupTargets.push(`${changeDir}/mockups/${copyName}`, `mockups/${copyName}`)
  }
  const readmeTargets = [readmePath, 'mockups/README.md']
  const allTargets = [...mockupTargets, ...readmeTargets]
  const citesAll = (
    text: string | undefined,
    documentPath: string,
    definitions?: ReadonlyMap<string, string>,
  ): boolean => cites(text, documentPath, allTargets, definitions)
  const citesMockup = (
    text: string,
    documentPath: string,
    definitions?: ReadonlyMap<string, string>,
  ): boolean => cites(text, documentPath, mockupTargets, definitions)

  const normalizedCopy = copy === null ? null : normalizePath(copy)
  const copyInside = normalizedCopy?.startsWith(`${changeDir}/mockups/`) === true
  const copyIsReadme = (copyName?.toLowerCase() ?? '') === 'readme.md'
  const copySameAsSource =
    normalizedCopy !== null &&
    record.source !== null &&
    normalizePath(record.source) === normalizedCopy
  if (copy === null) {
    problems.push(
      `missing mockup copy in ${changeDir}/mockups/; record the tracked copy in ${readmePath} and copy ${record.source ?? 'the approved mockup'} into ${changeDir}/mockups/`,
    )
  } else if (!copyInside || copyIsReadme || copySameAsSource) {
    problems.push(
      `mockup copy ${copy} must be a distinct regular file inside ${changeDir}/mockups/ (not README.md and not the source path)`,
    )
  } else if (!existsSync(join(root, normalizedCopy))) {
    problems.push(`missing mockup copy ${copy}; copy ${record.source ?? 'the mockup'} into ${copy}`)
  } else if (!isRegularFile(root, normalizedCopy)) {
    problems.push(`mockup copy ${copy} is not a regular file; copy the approved mockup content`)
  } else {
    const bytes = readBytes(root, normalizedCopy)
    if (bytes === undefined) {
      problems.push(
        `missing mockup copy ${copy}; copy ${record.source ?? 'the mockup'} into ${copy}`,
      )
    } else if (bytes.length === 0) {
      problems.push(`mockup copy ${copy} is empty; copy the approved mockup content`)
    } else if (record.source !== null) {
      const original = readBytes(root, normalizePath(record.source))
      if (original !== undefined && digest(original) !== digest(bytes)) {
        problems.push(
          `mockup copy ${copy} differs from ${record.source}; refresh the tracked copy and its checklist`,
        )
      }
    }
  }

  const readme = readText(root, readmePath)
  if (readme === undefined) {
    problems.push(`missing ${readmePath}; write the 1:1 comparison checklist for the mockup`)
  } else if (!readme.split(/\r?\n/u).some((line) => CHECKLIST_ITEM.test(line))) {
    problems.push(
      `${readmePath} has no checklist item; add at least one concrete comparison item for the mockup`,
    )
  }

  for (const artifact of ['proposal.md', 'design.md', 'tasks.md']) {
    if (!citesAll(readText(root, `${changeDir}/${artifact}`), `${changeDir}/${artifact}`)) {
      problems.push(
        `${changeDir}/${artifact} does not cite ${copy ?? readmePath} or ${readmePath}; add the tracked mockup reference`,
      )
    }
  }

  const skipSpecs = declaresSkipSpecs(root, changeDir)
  const contracts: Array<{
    text: string
    path: string
    definitions: ReadonlyMap<string, string>
  }> = []
  if (skipSpecs) {
    const designPath = `${changeDir}/design.md`
    const designText = readText(root, designPath) ?? ''
    const designContract = visualContractSection(designText)
    const definitions = referenceDefinitions(designText)
    if (designContract === undefined || !citesAll(designContract, designPath, definitions)) {
      problems.push(
        `${designPath} has no Visual contract section citing ${copy ?? readmePath} or ${readmePath}; add the cited section because the change records skip_specs: true`,
      )
    } else {
      contracts.push({ text: designContract, path: designPath, definitions })
    }
  } else {
    const specDirectory = join(root, changeDir, 'specs')
    const specFiles = existsSync(specDirectory)
      ? readdirSync(specDirectory).map((entry) => `${changeDir}/specs/${entry}/spec.md`)
      : []
    for (const path of specFiles) {
      const specText = readText(root, path) ?? ''
      const contract = visualContractRequirement(specText)
      if (contract !== undefined) {
        contracts.push({ text: contract, path, definitions: referenceDefinitions(specText) })
      }
    }
    if (
      !contracts.some((contract) => citesAll(contract.text, contract.path, contract.definitions))
    ) {
      problems.push(
        `${changeDir}/specs/<capability>/spec.md has no Visual contract requirement citing ${copy ?? readmePath} or ${readmePath}; add the cited requirement`,
      )
    }
  }

  const tasksPath = `${changeDir}/tasks.md`
  const tasks = readText(root, tasksPath) ?? ''
  const taskDefinitions = referenceDefinitions(tasks)
  const widths = requiredWidths(
    contracts.map((contract) => contract.text),
    readme ?? '',
  )
  const visualTask = tasks.split(/\r?\n/u).some((line) => {
    const task = TASK_ITEM.exec(line)
    if (task === null) return false
    const text = task[1] ?? ''
    const boundToMockup = citesMockup(text, tasksPath, taskDefinitions)
    // Paths, URLs, filenames, and inline-code spans are handled objects, not
    // the running interface; a link's descriptive label still counts.
    const phrase = interfacePhrase(text)
    const implemented = RUNNING_INTERFACE.test(phrase)
    const comparesWith = /\bcompare\b/iu.test(text) && /\b(?:with|against)\b/iu.test(text)
    const verifiesMatch = /\bverify\b/iu.test(text) && /\bmatches?\b/iu.test(text)
    const matchesMockup = /\bmatches?\b/iu.test(text) && /\bmockups?\b/iu.test(text)
    const compares =
      implemented && boundToMockup && (comparesWith || verifiesMatch || matchesMockup)
    if (!compares) return false
    return widths.every((width) => new RegExp(`(?:^|[^0-9])${width}(?![0-9])`, 'u').test(text))
  })
  if (!visualTask) {
    const widthText = widths.length === 0 ? 'the contract widths' : `${widths.join(', ')} px`
    problems.push(
      `${tasksPath} has no numbered visual verification task; add one comparing the implemented interface with ${copy ?? `the mockup at ${widthText}`} at ${widthText} against ${readmePath}`,
    )
  }
  return { recorded: record.source ?? copy ?? readmePath, problems }
}
