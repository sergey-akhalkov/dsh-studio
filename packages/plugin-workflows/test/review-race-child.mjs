import { appendFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const [, , workspace, key, marker] = process.argv
if (workspace === undefined || key === undefined || marker === undefined) {
  throw new Error('usage: node review-race-child.mjs <workspace> <keyHex> <marker>')
}
const { acquireFileLock } = await import('../lib/admission-lock.js')
const { HostAuth } = await import('../lib/host-auth.js')
const runs = await import('../lib/runs.js')
const auth = HostAuth.fromKey(Buffer.from(key, 'hex'))
const release = await acquireFileLock(workspace, 'admission', { timeoutMs: 5_000, pollMs: 5 })
try {
  const listing = await runs.listAuthenticatedRunsReporting(workspace, auth)
  if (!listing.complete) throw new Error('incomplete history')
  const existing = listing.runs.find((run) => run.definition.id === 'task-review')
  if (existing !== undefined) {
    console.log(JSON.stringify({ created: false, runId: existing.id }))
  } else {
    const run = runs.createRun({
      definition: { id: 'task-review', name: 'Task review', version: 1 },
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId: 'task-1' },
      steps: ['review', 'complete-review'],
      now: 1_700_000_000_000,
    })
    await runs.writeRun(workspace, run, auth)
    await appendFile(join(workspace, 'activations.log'), `${marker}\n`)
    const files = (await readdir(runs.runsDirectory(workspace))).filter((name) =>
      name.endsWith('.json'),
    )
    console.log(JSON.stringify({ created: true, runId: run.id, files: files.length }))
  }
} finally {
  await release()
}
