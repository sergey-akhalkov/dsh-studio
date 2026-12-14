#!/usr/bin/env node
/**
 * Drives the bundled `session_retro_publish` Host tool from the manual
 * session-retro acceptance harness. The harness launches this runner instead
 * of a repository-local publisher script.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildPublishTool } from '../../../../packages/plugin-session-retro/lib/index.js'
import { processCommand } from '../../../../packages/plugin-session-retro/lib/publisher.js'

const argv = process.argv.slice(2)
const action = argv[0]
if (action !== 'preflight' && action !== 'inventory' && action !== 'publish') {
  process.stderr.write('session-retro: action must be preflight, inventory, or publish\n')
  process.exit(2)
}
const root = process.cwd()
const tool = buildPublishTool({
  resolveRoot: () => root,
  command: processCommand(root),
  now: () => Date.now(),
  token: () => Promise.resolve('ghs_acceptance_installation'),
})

try {
  if (action === 'publish') {
    const planFlag = argv.indexOf('--plan')
    const planPath = planFlag === -1 ? undefined : argv[planFlag + 1]
    if (planPath === undefined) {
      process.stderr.write('session-retro: "publish" needs --plan <file>\n')
      process.exit(2)
    }
    const plan = readFileSync(resolve(root, planPath), 'utf8')
    const result = await tool.execute({ action: 'publish', root, plan }, {})
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } else {
    const result = await tool.execute({ action, root }, {})
    process.stdout.write(`${JSON.stringify(result)}\n`)
  }
} catch (error) {
  process.stderr.write(`session-retro: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
