import { pathToFileURL } from 'node:url'
import { describePlan, previousTag, releaseWindow } from './lib/release-window.ts'

/**
 * The machine-readable release window: the archived proposals and completed issues between a
 * lower revision and the release head. The Host planner runs this in the automation checkout,
 * so every consumer reads the one calculation without importing repository source.
 */

const USAGE = 'usage: release-window [--from <rev>] [--to <rev>] [--json]'

interface Options {
  from?: string
  to?: string
  json: boolean
}

export interface MainOptions {
  root?: string
  out?: (line: string) => void
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseOptions(argv: readonly string[]): Options | { error: string } {
  const options: Options = { json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === undefined) break
    if (flag === '--json') {
      options.json = true
      continue
    }
    if (flag !== '--from' && flag !== '--to') {
      return { error: `unknown argument: ${flag}\n${USAGE}` }
    }
    const value = argv[index + 1]
    if (value === undefined || value.trim() === '' || value.startsWith('--')) {
      return { error: `${flag} needs a value\n${USAGE}` }
    }
    options[flag.slice(2) as 'from' | 'to'] = value
    index += 1
  }
  return options
}

export function main(argv: readonly string[], options: MainOptions = {}): number {
  const out = options.out ?? console.log
  const root = options.root ?? process.cwd()
  const parsed = parseOptions(argv)
  if ('error' in parsed) {
    console.error(parsed.error)
    return 1
  }
  const to = parsed.to ?? 'HEAD'
  try {
    const from = parsed.from ?? previousTag(root, to)
    const window = releaseWindow(root, from, to)
    if (parsed.json) {
      out(JSON.stringify(window, null, 2))
    } else {
      out(`release window ${from}..${to}`)
      for (const line of describePlan(window.issues)) out(line)
    }
  } catch (error) {
    console.error(message(error))
    return 1
  }
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
