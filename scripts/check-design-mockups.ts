import { pathToFileURL } from 'node:url'
import { checkDesignMockups } from './lib/design-mockups.ts'
import { rootDir } from './lib/workspace.ts'

/**
 * CLI: verify that a recorded design mockup was copied, checked against a
 * 1:1 checklist, cited, and given a visual verification task. A change that
 * records no mockup passes without a copy.
 * @param argv - command-line arguments after the script path.
 * @param root - repository root; tests point it at a fixture workspace.
 * @returns the process exit code.
 */
export function main(argv: readonly string[] = process.argv.slice(2), root = rootDir): number {
  const name = argv[0]
  if (name === undefined || name.trim() === '') {
    console.error('usage: pnpm design:mockups:check <change-name>')
    return 1
  }
  const result = checkDesignMockups(root, name.trim())
  if (result.recorded === null) {
    console.log(`design mockups: ${name} records no mockup; nothing to check`)
    return 0
  }
  if (result.problems.length > 0) {
    console.error(`design mockups: ${name} is missing its mockup capture:`)
    for (const problem of result.problems) console.error(`  ${problem}`)
    return 1
  }
  console.log(`design mockups: ${name} carries ${result.recorded} with its checklist and citations`)
  return 0
}

const invoked = process.argv[1]
if (invoked !== undefined && import.meta.url === pathToFileURL(invoked).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`design:mockups:check: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
