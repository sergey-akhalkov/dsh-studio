import { createHash } from 'node:crypto'
import type { Dirent, Stats } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { parseDocument } from 'yaml'
import { isInside } from './fs-change.js'
import { MAX_FIELD_CHARS, redactReviewText, reviewTextTooLong } from './review-text.js'

/**
 * The OpenSpec spec/delta block parser shared with the archive transition, and
 * the expected integration conformance IDs derived from a change's delta specs.
 */

/** One requirement block: its name and its normalized complete text. */
export interface SpecBlock {
  readonly name: string
  readonly text: string
}

export interface ParsedSpec {
  readonly preamble: string
  readonly blocks: readonly SpecBlock[]
}

export function normalizeBlock(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

function stripLeadingBom(markdown: string): string {
  return markdown.replace(/^\uFEFF/u, '')
}

/** Split one spec file at its `### Requirement:` headings. */
export function parseSpec(markdown: string): ParsedSpec {
  const text = stripLeadingBom(markdown)
  const matches = [...text.matchAll(/^### Requirement:[ \t]*(.+?)[ \t]*$/gmu)]
  if (matches.length === 0) return { preamble: normalizeBlock(text), blocks: [] }
  const preamble = normalizeBlock(text.slice(0, matches[0]?.index ?? 0))
  const blocks: SpecBlock[] = []
  for (const [index, match] of matches.entries()) {
    const start = match.index ?? 0
    const end = matches[index + 1]?.index ?? text.length
    blocks.push({ name: (match[1] ?? '').trim(), text: normalizeBlock(text.slice(start, end)) })
  }
  return { preamble, blocks }
}

export type DeltaKind = 'ADDED' | 'MODIFIED' | 'REMOVED'

export function parseDelta(
  markdown: string,
  options: { readonly allowPreamble?: boolean } = {},
): Map<DeltaKind, SpecBlock[]> | undefined {
  const text = stripLeadingBom(markdown)
  const sections = [...text.matchAll(/^## (ADDED|MODIFIED|REMOVED) Requirements[ \t]*$/gmu)]
  const result = new Map<DeltaKind, SpecBlock[]>()
  for (const [index, section] of sections.entries()) {
    const kind = section[1] as DeltaKind
    const start = (section.index ?? 0) + section[0].length
    const end = sections[index + 1]?.index ?? text.length
    const parsed = parseSpec(text.slice(start, end))
    if (parsed.preamble !== '') {
      const orphanScenario = parsed.preamble
        .split(/\r?\n/u)
        .some((line) => ANY_SCENARIO_HEADING.test(line))
      if (options.allowPreamble !== true || orphanScenario) return undefined
    }
    result.set(kind, [...(result.get(kind) ?? []), ...parsed.blocks])
  }
  return sections.length === 0 ? undefined : result
}

/** One expected conformance row: a requirement or scenario in a delta spec. */
export interface ExpectedConformanceRow {
  readonly id: string
  readonly kind: 'requirement' | 'scenario'
  readonly capability: string
  readonly requirement: string
  readonly scenario?: string
}

export interface ExpectedConformance {
  readonly rows: readonly ExpectedConformanceRow[]
  readonly ids: readonly string[]
}

export type ExpectedConformanceResult =
  | { readonly ok: true; readonly expected: ExpectedConformance }
  | { readonly ok: false; readonly error: string }

/** A heading key: trimmed, whitespace-collapsed, case-folded. */
export function normalizeConformanceKey(heading: string): string {
  return redactedKey(heading).trim().replace(/\s+/gu, ' ').toLowerCase()
}

/** Redact sensitive heading values, keeping distinct original keys distinct. */
function redactedKey(text: string): string {
  const redacted = redactReviewText(text)
  if (redacted === text) return text
  const canonical = text.trim().replace(/\s+/gu, ' ').toLowerCase()
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 12)
  return `${redacted}~${hash}`
}

/** Preserve ordinary IDs while escaping the `::` separator inside components. */
function encodeConformanceComponent(value: string): string {
  return value.replace(/%/gu, '%25').replace(/:/gu, '%3a')
}

/** Whether a stored or returned ID is free of redaction-triggering text. */
export function isSafeConformanceId(id: string): boolean {
  return redactReviewText(id) === id
}

/** Stable requirement ID: capability path plus normalized requirement key. */
export function conformanceRequirementId(capability: string, requirement: string): string {
  return `${encodeConformanceComponent(redactedKey(capability))}::${encodeConformanceComponent(
    normalizeConformanceKey(requirement),
  )}`
}

/** Stable scenario ID: the requirement ID plus the normalized scenario key. */
export function conformanceScenarioId(
  capability: string,
  requirement: string,
  scenario: string,
): string {
  return `${conformanceRequirementId(capability, requirement)}::${encodeConformanceComponent(
    normalizeConformanceKey(scenario),
  )}`
}

const REQUIREMENT_HEADING = /^### Requirement:[ \t]*(.+?)[ \t]*$/u
const SCENARIO_HEADING = /^#### Scenario:[ \t]*(.+?)[ \t]*$/u
const ANY_REQUIREMENT_HEADING = /^###[ \t]+Requirement\b/u
const ANY_SCENARIO_HEADING = /^####[ \t]+Scenario\b/u
const DELTA_HEADING = /^## (ADDED|MODIFIED|REMOVED) Requirements[ \t]*$/gmu

function unparseableHeading(capability: string, line: string): string {
  return `spec "${capability}" has an unparseable heading: ${line.trim().slice(0, 120)}`
}

/** Validate the required heading syntax before extracting blocks. */
function headingError(capability: string, markdown: string): string | undefined {
  for (const line of markdown.split(/\r?\n/u)) {
    if (ANY_REQUIREMENT_HEADING.test(line)) {
      const match = REQUIREMENT_HEADING.exec(line)
      if (match === null || (match[1] ?? '').trim() === '') {
        return unparseableHeading(capability, line)
      }
    }
    if (ANY_SCENARIO_HEADING.test(line)) {
      const match = SCENARIO_HEADING.exec(line)
      if (match === null || (match[1] ?? '').trim() === '') {
        return unparseableHeading(capability, line)
      }
    }
  }
  return undefined
}

/**
 * Derive the expected requirement and scenario rows from one spec file. Both a
 * full main-spec markdown and a delta-spec markdown are accepted; only a
 * duplicate full ID or an unparseable required heading fails closed.
 */
export function deriveExpectedConformanceFromSpec(
  capability: string,
  markdown: string,
): ExpectedConformanceResult {
  const text = stripLeadingBom(markdown)
  const malformed = headingError(capability, text)
  if (malformed !== undefined) return { ok: false, error: malformed }
  const deltaSections = [...text.matchAll(DELTA_HEADING)]
  let blocks: readonly SpecBlock[]
  if (deltaSections.length > 0) {
    const parsed = parseDelta(text, { allowPreamble: true })
    if (parsed === undefined) {
      return {
        ok: false,
        error: `delta spec "${capability}" has content outside its requirement blocks`,
      }
    }
    blocks = [...parsed.values()].flat()
  } else {
    const parsed = parseSpec(text)
    if (parsed.preamble.split('\n').some((line) => ANY_SCENARIO_HEADING.test(line))) {
      return {
        ok: false,
        error: `spec "${capability}" has a scenario heading outside any requirement`,
      }
    }
    blocks = parsed.blocks
  }
  const rows: ExpectedConformanceRow[] = []
  const seen = new Set<string>()
  for (const block of blocks) {
    const requirement = normalizeConformanceKey(block.name)
    if (requirement === '') {
      return { ok: false, error: `spec "${capability}" has a requirement heading with no name` }
    }
    const requirementId = conformanceRequirementId(capability, block.name)
    if (seen.has(requirementId)) {
      return { ok: false, error: `duplicate conformance ID "${requirementId}"` }
    }
    seen.add(requirementId)
    rows.push({ id: requirementId, kind: 'requirement', capability, requirement })
    for (const line of block.text.split(/\r?\n/u)) {
      if (!ANY_SCENARIO_HEADING.test(line)) continue
      const match = SCENARIO_HEADING.exec(line)
      const scenarioName = (match?.[1] ?? '').trim()
      if (match === null || scenarioName === '') {
        return { ok: false, error: unparseableHeading(capability, line) }
      }
      const scenarioId = conformanceScenarioId(capability, block.name, scenarioName)
      if (seen.has(scenarioId)) {
        return { ok: false, error: `duplicate conformance ID "${scenarioId}"` }
      }
      seen.add(scenarioId)
      rows.push({
        id: scenarioId,
        kind: 'scenario',
        capability,
        requirement,
        scenario: normalizeConformanceKey(scenarioName),
      })
    }
  }
  return { ok: true, expected: { rows, ids: rows.map((row) => row.id) } }
}

/**
 * Whether the metadata text declares the boolean `skip_specs: true`. The YAML
 * document is parsed and resolved the way OpenSpec parses it: duplicate keys
 * (including a quoted or escaped spelling of the same key) are invalid metadata
 * and fail closed, quoted keys and aliases decode to the same field, and a
 * string `"true"` is not the boolean.
 */
export function declaresSkipSpecsText(text: string): boolean {
  try {
    const document = parseDocument(text)
    if (document.errors.length > 0) return false
    const value = document.toJS() as unknown
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).skip_specs === true
    )
  } catch {
    return false
  }
}

/**
 * Whether the change's `.openspec.yaml` declares `skip_specs: true`. The marker
 * only counts while the file resolves inside the change directory; a link out of
 * the workspace is not a declaration.
 */
export async function declaresSkipSpecs(changeDir: string): Promise<boolean> {
  try {
    const root = await realpath(changeDir)
    const target = await realpath(join(changeDir, '.openspec.yaml'))
    if (!isInside(root, target)) return false
    return declaresSkipSpecsText(await readFile(target, 'utf8'))
  } catch {
    return false
  }
}

/** Derive the expected set from every provided capability spec, in path order. */
export function deriveExpectedConformance(
  specs: readonly { readonly capability: string; readonly markdown: string }[],
): ExpectedConformanceResult {
  const rows: ExpectedConformanceRow[] = []
  const seen = new Set<string>()
  for (const spec of [...specs].sort((left, right) =>
    left.capability < right.capability ? -1 : left.capability > right.capability ? 1 : 0,
  )) {
    const derived = deriveExpectedConformanceFromSpec(spec.capability, spec.markdown)
    if (!derived.ok) return derived
    for (const row of derived.expected.rows) {
      if (seen.has(row.id)) return { ok: false, error: `duplicate conformance ID "${row.id}"` }
      seen.add(row.id)
      rows.push(row)
    }
  }
  return { ok: true, expected: { rows, ids: rows.map((row) => row.id) } }
}

/**
 * Read and derive the expected conformance rows from a change directory's
 * frozen delta specs. A spec-less change (skip_specs or no specs directory)
 * yields the empty set; an unreadable spec directory or file fails closed.
 */
export async function readExpectedConformance(
  changeDir: string,
  options: { readonly skipSpecs?: boolean } = {},
): Promise<ExpectedConformanceResult> {
  if (options.skipSpecs === true) return { ok: true, expected: { rows: [], ids: [] } }
  const specsDir = join(changeDir, 'specs')
  let info: Stats
  try {
    info = await lstat(specsDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, expected: { rows: [], ids: [] } }
    }
    return { ok: false, error: `the delta spec directory cannot be read: ${String(error)}` }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return { ok: false, error: 'the delta spec directory is not a readable directory' }
  }
  const specs: Array<{ capability: string; markdown: string }> = []
  const walk = async (directory: string, prefix: string): Promise<string | undefined> => {
    let entries: Dirent[]
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      return `the delta spec directory "${prefix === '' ? 'specs' : prefix}" cannot be read: ${String(error)}`
    }
    for (const entry of [...entries].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    )) {
      const path = join(directory, entry.name)
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isSymbolicLink()) {
        return `the delta spec path "${rel}" is a symbolic link and cannot be read`
      }
      if (entry.isDirectory()) {
        const failure = await walk(path, rel)
        if (failure !== undefined) return failure
        continue
      }
      if (!entry.isFile() || entry.name !== 'spec.md') continue
      let markdown: string
      try {
        markdown = await readFile(path, 'utf8')
      } catch (error) {
        return `the delta spec "${rel}" cannot be read: ${String(error)}`
      }
      const capability = relative(specsDir, path).split(sep).join('/').slice(0, -'/spec.md'.length)
      if (capability === '') return `the delta spec "${rel}" has no capability path`
      specs.push({ capability, markdown })
    }
    return undefined
  }
  const failure = await walk(specsDir, '')
  if (failure !== undefined) return { ok: false, error: failure }
  return deriveExpectedConformance(specs)
}

/**
 * One returned conformance row: the expected ID, its status, and non-empty
 * implementation plus test/check evidence.
 */
export interface ReviewConformanceRow {
  readonly id: string
  readonly status: 'met' | 'gap'
  readonly evidence: string
}

/** Shape check for one stored or returned conformance row. */
export function isConformanceRow(value: unknown): value is ReviewConformanceRow {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).id === 'string' &&
    ((value as Record<string, unknown>).id as string).trim() !== '' &&
    ((value as Record<string, unknown>).status === 'met' ||
      (value as Record<string, unknown>).status === 'gap') &&
    typeof (value as Record<string, unknown>).evidence === 'string' &&
    ((value as Record<string, unknown>).evidence as string).trim() !== ''
  )
}

/** Validate a conformance ledger list shape and unique IDs. */
export function conformanceRowsError(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'field "conformance" must be a list of conformance rows'
  const seen = new Set<string>()
  for (const [index, row] of value.entries()) {
    if (!isConformanceRow(row)) {
      return `conformance row #${String(index + 1)} must carry a non-empty id, status "met" or "gap", and non-empty evidence`
    }
    if (!isSafeConformanceId(row.id)) {
      return `conformance row #${String(index + 1)} id carries a sensitive value`
    }
    if (reviewTextTooLong(row.evidence)) {
      return `conformance row #${String(index + 1)} evidence is over the ${String(MAX_FIELD_CHARS)}-character review text bound`
    }
    if (seen.has(row.id)) return `conformance row repeats id "${row.id}"`
    seen.add(row.id)
  }
  return undefined
}

/**
 * Validate the ledger against its findings and verdict: every gap row links
 * exactly one finding through `conformanceId`, each `conformanceId` names a gap
 * row, and PASS carries neither a gap row nor a `spec-conformance` finding.
 */
export function conformanceLedgerError(
  value: unknown,
  findings: readonly { readonly class?: unknown; readonly conformanceId?: unknown }[],
  verdict: unknown,
): string | undefined {
  const rowsError = conformanceRowsError(value)
  if (rowsError !== undefined) return rowsError
  const rows = value as readonly ReviewConformanceRow[]
  const gapIds = new Set(rows.filter((row) => row.status === 'gap').map((row) => row.id))
  if (verdict === 'PASS') {
    if (gapIds.size > 0) {
      return 'verdict PASS cannot carry a conformance gap; report the gap as FINDINGS'
    }
    if (findings.some((finding) => finding.class === 'spec-conformance')) {
      return 'verdict PASS cannot carry a spec-conformance finding; report the conformance gap as FINDINGS'
    }
  }
  const linked = new Map<string, number>()
  for (const [index, finding] of findings.entries()) {
    const conformanceId = finding.conformanceId
    if (conformanceId === undefined) continue
    if (typeof conformanceId !== 'string' || conformanceId.trim() === '') {
      return `finding #${String(index + 1)}.conformanceId must be a non-empty string`
    }
    if (!gapIds.has(conformanceId)) {
      return `finding #${String(index + 1)}.conformanceId names "${conformanceId}", which is not a gap conformance row`
    }
    linked.set(conformanceId, (linked.get(conformanceId) ?? 0) + 1)
  }
  for (const id of gapIds) {
    const count = linked.get(id) ?? 0
    if (count !== 1) {
      return count === 0
        ? `the conformance gap "${id}" has no linked finding; add conformanceId "${id}" to exactly one finding`
        : `the conformance gap "${id}" is linked by ${String(count)} findings; link exactly one finding`
    }
  }
  return undefined
}

/**
 * The archive and reuse gate's ledger-only refusal for one integration PASS:
 * the ledger must exist, be well formed, be all `met`, and cover the current
 * expected IDs exactly. Currency is checked separately by the caller.
 */
export function integrationConformanceLedgerDetail(
  record: Readonly<Record<string, unknown>>,
  expected: ExpectedConformance,
): string | undefined {
  if (record.conformance === undefined) {
    return 'the current integration-review PASS predates the conformance ledger and needs a fresh integration review'
  }
  if (!Array.isArray(record.findings)) {
    return 'the integration-review PASS record is invalid (findings must be a list); run a fresh integration review'
  }
  const findings = record.findings.filter(
    (entry): entry is { readonly class?: unknown; readonly conformanceId?: unknown } =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  )
  const ledgerError = conformanceLedgerError(record.conformance, findings, record.verdict)
  if (ledgerError !== undefined) {
    return `the integration-review PASS conformance ledger is invalid (${ledgerError}); run a fresh integration review`
  }
  const rows = record.conformance as readonly ReviewConformanceRow[]
  const gaps = rows.filter((row) => row.status !== 'met').map((row) => row.id)
  if (gaps.length > 0) {
    return `the integration-review PASS conformance ledger has unresolved conformance gap(s): ${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? '…' : ''}; repair the gaps and run a fresh integration review`
  }
  const expectedIds = expected.ids
  const seen = new Set(rows.map((row) => row.id))
  const missing = expectedIds.filter((id) => !seen.has(id))
  const unknown = rows.map((row) => row.id).filter((id) => !expectedIds.includes(id))
  if (missing.length > 0 || unknown.length > 0) {
    const parts: string[] = []
    if (missing.length > 0) {
      parts.push(`missing ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`)
    }
    if (unknown.length > 0) {
      parts.push(`unknown ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''}`)
    }
    return `the integration-review PASS conformance ledger does not match the current expected IDs (${parts.join('; ')}); run a fresh integration review`
  }
  return undefined
}

/**
 * Validate an integration PASS's complete conformance ledger against the
 * change's current frozen delta specs. Used before any reuse or archive.
 */
export async function integrationConformanceRecordError(input: {
  readonly workspace: string
  readonly change: string
  readonly record: Readonly<Record<string, unknown>>
}): Promise<string | undefined> {
  const changeDir = join(input.workspace, 'openspec', 'changes', input.change)
  // Archived history keeps its records untouched; only active changes are checked.
  try {
    if (!(await stat(changeDir)).isDirectory()) return undefined
  } catch {
    return undefined
  }
  const skipSpecs = await declaresSkipSpecs(changeDir)
  const derived = await readExpectedConformance(changeDir, { skipSpecs })
  if (!derived.ok) {
    return `the delta specs' conformance IDs cannot be derived: ${derived.error}; fix the spec headings and run a fresh integration review`
  }
  if (input.record.verdict !== 'PASS') {
    return `the current integration verdict is ${String(input.record.verdict)}, not PASS`
  }
  return integrationConformanceLedgerDetail(input.record, derived.expected)
}
