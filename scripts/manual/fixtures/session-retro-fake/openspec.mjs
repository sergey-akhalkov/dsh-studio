/**
 * Fake `openspec` for the session-retro acceptance driver. The two callers ask
 * exactly one shape: `openspec list --json`. The fake reports the fixture
 * workspace's active change directories, which is what a real OpenSpec root
 * would list for that checkout; the script itself reads each change's
 * proposal.md and tasks.md from disk.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const names = []
try {
  for (const entry of readdirSync(join(process.cwd(), 'openspec', 'changes'), {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'archive') continue
    names.push(entry.name)
  }
} catch {
  process.stdout.write(`${JSON.stringify({ root: null, changes: [] })}\n`)
  process.exit(1)
}
names.sort()
process.stdout.write(
  `${JSON.stringify({
    root: { path: process.cwd() },
    changes: names.map((name) => ({ name })),
  })}\n`,
)
