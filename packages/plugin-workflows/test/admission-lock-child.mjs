import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const [, , workspace, id] = process.argv
if (workspace === undefined || id === undefined) {
  throw new Error('usage: node admission-lock-child.mjs <workspace> <id>')
}
const { acquireFileLock } = await import('../lib/admission-lock.js')
const release = await acquireFileLock(workspace, 'race', { timeoutMs: 5_000, pollMs: 5 })
const acquiredAt = Date.now()
await new Promise((resolve) => setTimeout(resolve, 40))
let count = 0
try {
  count = Number(await readFile(join(workspace, 'count'), 'utf8'))
} catch {
  count = 0
}
await writeFile(join(workspace, 'count'), String(count + 1))
await new Promise((resolve) => setTimeout(resolve, 10))
const releasedAt = Date.now()
await release()
console.log(JSON.stringify({ id, acquiredAt, releasedAt }))
