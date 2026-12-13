import fsp, { readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

/**
 * A separate Node process for the cross-process run-store regression: one
 * process publishes a verified listing, the parent then replaces a run file
 * with different signed content of the same size and mtime, and this process
 * must read the new history instead of trusting the published listing.
 *
 * Usage: node runs-cache-child.mjs <prepare|read|read-counted> <workspace> <key> [mtimeMs]
 */

const [, , command, workspace, key, mtimeArgument] = process.argv
if (command === undefined || workspace === undefined || key === undefined) {
  throw new Error(
    'usage: runs-cache-child.mjs <prepare|read|read-counted> <workspace> <key> [mtimeMs]',
  )
}

// The read counter must wrap the module's own binding, so it is installed
// before the run store is imported; `syncBuiltinESMExports` republishes it.
let reads = 0
if (command === 'read-counted') {
  const original = fsp.readFile
  fsp.readFile = (...args) => {
    reads += 1
    return original(...args)
  }
  syncBuiltinESMExports()
}

const { HostAuth } = await import('../lib/host-auth.js')
const { createRun, listAuthenticatedRunsReporting, runPath, setRunStatus, settleStep, writeRun } =
  await import('../lib/runs.js')

const auth = HostAuth.fromKey(key)

function completedIntake(name, id, at) {
  let run = createRun({
    definition: 'change-intake',
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace,
    context: { name },
    steps: ['requirements', 'approval'],
    now: at,
    id,
  })
  run = settleStep(run, 'requirements', 'done', { at: at + 1 })
  run = settleStep(run, 'approval', 'done', { at: at + 2 })
  return setRunStatus(run, 'completed', at + 3)
}

if (command === 'prepare') {
  // Both records share every field but the change name, so their signed files
  // have exactly the same byte length after the replacement.
  const at = 1_700_000_000_000
  const id = 'run-cache-00000001'
  const replacement = completedIntake('two', id, at)
  await writeRun(workspace, replacement, auth)
  const bytes = await readFile(runPath(workspace, id))
  await writeFile(join(workspace, 'replacement.json'), bytes)
  await writeRun(workspace, completedIntake('one', id, at), auth)
  const target = runPath(workspace, id)
  // A whole-millisecond timestamp can be restored exactly by the parent, so
  // the replacement keeps the file identity the revision used to trust.
  const mtime = new Date(Number(mtimeArgument ?? '1700000000123'))
  await utimes(target, mtime, mtime)
  const info = await stat(target)
  console.log(
    JSON.stringify({
      id,
      size: info.size,
      mtimeMs: info.mtimeMs,
      replacementSize: bytes.length,
    }),
  )
} else if (command === 'read' || command === 'read-counted') {
  const read = async () => {
    let verifications = 0
    const listing = await listAuthenticatedRunsReporting(workspace, auth, {
      onFullVerification: () => {
        verifications += 1
      },
    })
    return {
      names: listing.runs.map((run) => `${run.id}:${String(run.context.name)}`).sort(),
      complete: listing.complete,
      verifications,
      ...(command === 'read-counted' ? { reads } : {}),
    }
  }
  if (command === 'read') console.log(JSON.stringify({ first: await read(), second: await read() }))
  else console.log(JSON.stringify(await read()))
} else {
  throw new Error(`unknown command "${command}"`)
}
