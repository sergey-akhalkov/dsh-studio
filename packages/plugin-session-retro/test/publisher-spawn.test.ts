import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Capture the real launcher options: this is the boundary where a retro write
// could otherwise inherit the owner's `gh` login.
const spawned = vi.hoisted(
  () =>
    [] as Array<{
      command: string
      args: string[]
      options?: { env?: NodeJS.ProcessEnv }
    }>,
)

vi.mock('node:child_process', () => ({
  spawnSync: (command: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
    spawned.push({ command, args: [...args], ...(options === undefined ? {} : { options }) })
    const line = args.join(' ')
    const labels = JSON.stringify([
      { name: 'retro' },
      { name: 'retro:repeat' },
      { name: 'retro:hot' },
    ])
    const stdout = line.includes('repo view')
      ? '{"nameWithOwner":"owner/name"}'
      : line.includes('label list')
        ? labels
        : line.includes('openspec')
          ? '{"root":{"path":"openspec"}}'
          : ''
    return { status: 0, stdout, stderr: '' }
  },
}))

const { main } = await import('../src/host/publisher.ts')
const { installationTokenEnv } = await import('../src/host/app-token.ts')

const NOW = Date.parse('2026-12-08T12:00:00.000Z')
const TOKEN = 'ghs_retro_installation'
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  spawned.length = 0
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'session-retro-spawn-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

describe('session-retro child environment', () => {
  it('launches every gh and openspec child with the installation token', async () => {
    const root = await tempRoot()
    const out: string[] = []
    const code = main(['preflight', '--json'], {
      root,
      now: NOW,
      env: installationTokenEnv(TOKEN),
      out: (line) => out.push(line),
      err: () => undefined,
    })
    expect(code).toBe(0)
    expect(spawned.length).toBeGreaterThan(0)
    for (const call of spawned) {
      expect(call.options?.env?.GH_TOKEN, call.command).toBe(TOKEN)
      expect(call.options?.env?.GITHUB_TOKEN, call.command).toBe(TOKEN)
    }
  })

  it('leaves the direct CLI on the caller environment when no token is passed', async () => {
    const root = await tempRoot()
    const code = main(['preflight', '--json'], {
      root,
      now: NOW,
      out: () => undefined,
      err: () => undefined,
    })
    expect(code).toBe(0)
    // The Host tool always passes env; a direct CLI run documents that it uses
    // the caller's environment and is therefore not the automation path.
    expect(spawned.every((call) => call.options?.env === undefined)).toBe(true)
  })
})
