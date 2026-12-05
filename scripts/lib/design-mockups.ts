/**
 * The change-intake mockup check: a change that recorded an owner-approved
 * mockup must carry its copy, a 1:1 README checklist, citations in the planning
 * artifacts, and a visual verification task. A change without a mockup passes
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
  if (!existsSync(join(root, copyPath))) {
    problems.push(`missing mockup copy ${copyPath}; copy ${recorded} into ${changeDir}/mockups/`)
  }
  if (!existsSync(join(root, changeDir, 'mockups', 'README.md'))) {
    problems.push(
      `missing ${changeDir}/mockups/README.md; write the 1:1 comparison checklist for the mockup`,
    )
  }
  for (const artifact of ['proposal.md', 'design.md', 'tasks.md']) {
    const text = readText(root, `${changeDir}/${artifact}`)
    if (text === undefined || !text.includes('mockups/')) {
      problems.push(
        `${changeDir}/${artifact} does not cite mockups/; add the tracked mockup reference`,
      )
    }
  }
  const specDirectory = join(root, changeDir, 'specs')
  const specFiles = existsSync(specDirectory)
    ? readdirSync(specDirectory).map((entry) => `${changeDir}/specs/${entry}/spec.md`)
    : []
  const cited = specFiles.some((path) => readText(root, path)?.includes('mockups/') === true)
  if (!cited) {
    problems.push(
      `the delta spec does not cite mockups/ in its Visual contract; add the reference under ${changeDir}/specs/<capability>/spec.md`,
    )
  }
  const tasks = readText(root, `${changeDir}/tasks.md`) ?? ''
  const visualTask = tasks
    .split('\n')
    .some(
      (line) => line.includes('mockups/README.md') && line.includes('430') && line.includes('700'),
    )
  if (!visualTask) {
    problems.push(
      `${changeDir}/tasks.md has no visual verification task; add one comparing the implementation at 430, 500, and 700 px against mockups/README.md`,
    )
  }
  return { recorded, problems }
}
