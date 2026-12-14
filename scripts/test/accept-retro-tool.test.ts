import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))

describe('manual session-retro acceptance harness', () => {
  it('drives the bundled session_retro_publish tool instead of a repository-local script', () => {
    const harness = readFileSync(
      join(root, 'scripts', 'manual', 'accept-session-retro.mjs'),
      'utf8',
    )
    const runner = readFileSync(
      join(root, 'scripts', 'manual', 'fixtures', 'session-retro-fake', 'run-tool.mjs'),
      'utf8',
    )
    expect(harness).not.toContain('scripts/session-retro.ts')
    expect(harness).not.toContain("'lib', 'publisher.js'")
    expect(harness).toContain("join(fakeTools, 'run-tool.mjs')")
    expect(runner).toContain('buildPublishTool')
    expect(runner).toContain("action === 'publish'")
    // The runner fails closed before touching a checkout when the action is unknown.
    const refused = spawnSync(
      process.execPath,
      [
        join(root, 'scripts', 'manual', 'fixtures', 'session-retro-fake', 'run-tool.mjs'),
        'recover',
      ],
      {
        encoding: 'utf8',
      },
    )
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain('action must be preflight, inventory, or publish')
  })
})
