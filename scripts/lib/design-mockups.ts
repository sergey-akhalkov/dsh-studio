/**
 * The change-intake mockup check: a change that recorded an owner-approved
 * mockup must carry its copy, a README checklist with at least one item,
 * citations of that exact mockup in the planning artifacts and a Visual
 * contract, and a numbered visual verification task naming the contract's
 * widths. When the change records `skip_specs: true`, the Visual contract may
 * live in design.md instead of a delta spec. A change without a mockup passes
 * without a copy. Pure filesystem reading; the CLI entry point prints the
 * problems.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** One check result: the recorded path and the named problems. */
export interface DesignMockupResult {
  readonly recorded: string | null
  readonly problems: readonly string[]
}

const CHANGE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const MOCKUP_LINE = /^\s*mockup:\s*(.+?)\s*$/imu
const TASK_ITEM = /^\s*-\s*\[[ xX]\]\s*\d+\.\d+\s+(.+)$/u
const VISUAL_CONTRACT_REQUIREMENT = /^###\s+Requirement:\s*Visual contract\s*$/iu
const REQUIREMENT = /^###\s+Requirement:/u
const REQUIREMENTS_SECTION = /^##\s+(?:ADDED|MODIFIED|REMOVED)\s+Requirements/u
const VISUAL_CONTRACT_HEADING = /^(#{1,6})\s+.*\bvisual contract\b/iu
const SKIP_SPECS = /^\s*skip_specs:\s*true\s*$/imu
// A plain list item or a task item with non-empty text; an empty `- [ ]` is not a checklist.
const CHECKLIST_ITEM = /^\s*(?:(?:[-*]|\d+\.)\s+\[[ xX]\]\s+\S|(?:[-*]|\d+\.)\s+(?!\[[ xX]\])\S)/u
// One or more 3-4 digit widths sharing a final `px`, with a plain enumeration.
const ENUMERATED_WIDTH =
  /((?:(?:\d{3,4})\s*(?:(?:,|\band\b|\bor\b|&|to|through|–|—|-)\s*)+)*\d{3,4})\s*px/giu
const COMPARISON_VERB =
  /\b(?:compare|compares|verify|verifies|check|checks|match|matches|matching)\b/iu
// A path token continues through these characters, so `previous-` never matches a suffix.
const PATH_TOKEN = /[A-Za-z0-9._/-]/u
const PATH_SUFFIX = /[A-Za-z0-9_/-]/u

function readText(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, path), 'utf8')
  } catch {
    return undefined
  }
}

function fileNameOf(path: string): string {
  return basename(path.replaceAll('\\', '/'))
}

function firstMockupCopy(root: string, name: string): string | undefined {
  const directory = join(root, 'openspec', 'changes', name, 'mockups')
  if (!existsSync(directory)) return undefined
  return readdirSync(directory)
    .filter((entry) => entry.toLowerCase().endsWith('.html'))
    .sort()[0]
}

/**
 * Read the recorded mockup from the interface draft, falling back to a copy
 * already present in the change directory when no draft is available.
 */
function recordedMockup(root: string, name: string): string | null {
  const draft = readText(root, `.dsh/workflows/drafts/${name}/interface.md`)
  const match = draft === undefined ? null : MOCKUP_LINE.exec(draft)
  if (match !== null) {
    const value = (match[1] ?? '').trim()
    if (value === '' || value.toLowerCase() === 'none') return null
    return value
  }
  const copy = firstMockupCopy(root, name)
  return copy === undefined ? null : `openspec/changes/${name}/mockups/${copy}`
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

/**
 * Check one change's mockup capture.
 * @param root - repository root.
 * @param name - change name; must be kebab-case.
 * @returns the recorded path and every named problem with its remedy.
 */
export function checkDesignMockups(root: string, name: string): DesignMockupResult {
  if (!CHANGE_NAME.test(name)) throw new Error(`change name must be kebab-case: ${name}`)
  const recorded = recordedMockup(root, name)
  if (recorded === null) return { recorded: null, problems: [] }

  const problems: string[] = []
  const changeDir = `openspec/changes/${name}`
  const copyName = fileNameOf(recorded)
  const copyPath = `${changeDir}/mockups/${copyName}`
  const readmePath = `${changeDir}/mockups/README.md`
  const references = [recorded, copyPath, `mockups/${copyName}`, readmePath, 'mockups/README.md']
  const cites = (text: string | undefined): boolean =>
    text !== undefined && references.some((reference) => hasReference(text, reference))

  if (!existsSync(join(root, copyPath))) {
    problems.push(`missing mockup copy ${copyPath}; copy ${recorded} into ${changeDir}/mockups/`)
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
    if (!cites(readText(root, `${changeDir}/${artifact}`))) {
      problems.push(
        `${changeDir}/${artifact} does not cite ${copyPath} or ${readmePath}; add the tracked mockup reference`,
      )
    }
  }

  const skipSpecs = SKIP_SPECS.test(readText(root, `${changeDir}/.openspec.yaml`) ?? '')
  const contracts: string[] = []
  if (skipSpecs) {
    const designContract = visualContractSection(readText(root, `${changeDir}/design.md`) ?? '')
    if (designContract === undefined || !cites(designContract)) {
      problems.push(
        `${changeDir}/design.md has no Visual contract section citing ${copyPath} or ${readmePath}; add the cited section because the change records skip_specs: true`,
      )
    } else {
      contracts.push(designContract)
    }
  } else {
    const specDirectory = join(root, changeDir, 'specs')
    const specFiles = existsSync(specDirectory)
      ? readdirSync(specDirectory).map((entry) => `${changeDir}/specs/${entry}/spec.md`)
      : []
    for (const path of specFiles) {
      const contract = visualContractRequirement(readText(root, path) ?? '')
      if (contract !== undefined) contracts.push(contract)
    }
    if (!contracts.some((contract) => cites(contract))) {
      problems.push(
        `${changeDir}/specs/<capability>/spec.md has no Visual contract requirement citing ${copyPath} or ${readmePath}; add the cited requirement`,
      )
    }
  }

  const tasks = readText(root, `${changeDir}/tasks.md`) ?? ''
  const widths = requiredWidths(contracts, readme ?? '')
  const visualTask = tasks.split(/\r?\n/u).some((line) => {
    const task = TASK_ITEM.exec(line)
    if (task === null) return false
    const text = task[1] ?? ''
    const compares =
      COMPARISON_VERB.test(text) &&
      /\bimplementation\b/iu.test(text) &&
      /\bmockups?\b/iu.test(text) &&
      cites(text)
    if (!compares) return false
    return widths.every((width) => new RegExp(`(?:^|[^0-9])${width}(?![0-9])`, 'u').test(text))
  })
  if (!visualTask) {
    const widthText = widths.length === 0 ? 'the contract widths' : `${widths.join(', ')} px`
    problems.push(
      `${changeDir}/tasks.md has no numbered visual verification task; add one comparing the implementation with the mockup at ${widthText} against ${readmePath}`,
    )
  }
  return { recorded, problems }
}
