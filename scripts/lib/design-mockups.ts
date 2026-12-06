/**
 * The change-intake mockup check: a change that recorded an owner-approved
 * mockup must carry its copy, a README checklist with at least one item,
 * citations of that exact mockup in the planning artifacts and the delta
 * spec's Visual contract, and a numbered visual verification task naming the
 * contract's widths. A change without a mockup passes without a copy. Pure
 * filesystem reading; the CLI entry point prints the problems.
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
const VISUAL_CONTRACT = /^###\s+Requirement:\s*Visual contract\s*$/iu
const REQUIREMENT = /^###\s+Requirement:/u
const REQUIREMENTS_SECTION = /^##\s+(?:ADDED|MODIFIED|REMOVED)\s+Requirements/u
const CHECKLIST_ITEM = /^\s*(?:[-*]|\d+\.)\s+\S/u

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

/** The Visual contract requirement body, when the spec declares one. */
function visualContract(text: string): string | undefined {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => VISUAL_CONTRACT.test(line))
  if (start < 0) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (REQUIREMENT.test(line) || REQUIREMENTS_SECTION.test(line)) break
    body.push(line)
  }
  return body.join('\n')
}

/** The required widths, taken from the change's own contract or checklist. */
function requiredWidths(contract: readonly string[], checklist: string): string[] {
  const widths = new Set<string>()
  for (const line of [...contract, checklist].join('\n').split('\n')) {
    if (!/\d{3}\s*px/iu.test(line)) continue
    for (const match of line.matchAll(/\b(\d{3})\b/gu)) widths.add(match[1] ?? '')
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
  const references = [recorded, copyPath, `mockups/${copyName}`, 'mockups/README.md']
  const cites = (text: string | undefined): boolean =>
    text !== undefined && references.some((reference) => text.includes(reference))

  if (!existsSync(join(root, copyPath))) {
    problems.push(`missing mockup copy ${copyPath}; copy ${recorded} into ${changeDir}/mockups/`)
  }
  const readmePath = `${changeDir}/mockups/README.md`
  const readme = readText(root, readmePath)
  if (readme === undefined) {
    problems.push(`missing ${readmePath}; write the 1:1 comparison checklist for the mockup`)
  } else if (!readme.split('\n').some((line) => CHECKLIST_ITEM.test(line))) {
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

  const specDirectory = join(root, changeDir, 'specs')
  const specFiles = existsSync(specDirectory)
    ? readdirSync(specDirectory).map((entry) => `${changeDir}/specs/${entry}/spec.md`)
    : []
  const contracts = specFiles
    .map((path) => visualContract(readText(root, path) ?? ''))
    .filter((contract): contract is string => contract !== undefined)
  if (!contracts.some((contract) => cites(contract))) {
    problems.push(
      `${changeDir}/specs/<capability>/spec.md has no Visual contract requirement citing ${copyPath} or ${readmePath}; add the cited requirement`,
    )
  }

  const tasks = readText(root, `${changeDir}/tasks.md`) ?? ''
  const widths = requiredWidths(contracts, readme ?? '')
  const visualTask = tasks.split('\n').some((line) => {
    const task = TASK_ITEM.exec(line)
    if (task === null) return false
    const text = task[1] ?? ''
    const compares =
      /\bcompare\b/iu.test(text) &&
      /\bimplementation\b/iu.test(text) &&
      /\bmockups?\b/iu.test(text) &&
      cites(text)
    if (!compares) return false
    return widths.every((width) => new RegExp(`\\b${width}\\b`, 'u').test(text))
  })
  if (!visualTask) {
    const widthText = widths.length === 0 ? 'the contract widths' : `${widths.join(', ')} px`
    problems.push(
      `${changeDir}/tasks.md has no numbered visual verification task; add one comparing the implementation with the mockup at ${widthText} against ${readmePath}`,
    )
  }
  return { recorded, problems }
}
