import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CODEX_FORK_FILES, runCli, updateCodexFork } from '../update-codex-fork.ts'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(
  files: Readonly<Record<string, string>>,
): Promise<{ root: string; snapshot: () => Promise<Record<string, string>> }> {
  const root = await mkdtemp(join(tmpdir(), 'codex-fork-test-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text, 'utf8')
  }
  const snapshot = async (): Promise<Record<string, string>> => {
    const result: Record<string, string> = {}
    for (const path of [
      ...CODEX_FORK_FILES.map((file) => `packages/plugin-codex-subagent/${file}`),
      'packages/plugin-codex-subagent/NOTICE',
      'packages/plugin-dependencies/dependencies.yml',
    ]) {
      result[path] = await readFile(join(root, path), 'utf8')
    }
    return result
  }
  return { root, snapshot }
}

const BASE = ['line one', 'line two', 'line three', ''].join('\n')
const LOCAL = ['line one', 'local patch', 'line two', 'line three', ''].join('\n')
const UPSTREAM = ['line one', 'line two', 'line three', 'upstream feature', ''].join('\n')

function upstreamFiles(index: string): Record<string, string> {
  return Object.fromEntries(CODEX_FORK_FILES.map((path) => [path, index]))
}

function checkoutFiles(): Record<string, string> {
  return {
    'packages/plugin-codex-subagent/NOTICE':
      '# NOTICE\n\nprovider `@deepseek-ai/dsh-subagent-codex`, version\n`0.2.1-rc.3`, MIT.\n',
    'packages/plugin-dependencies/dependencies.yml':
      'version: 1\nrows:\n  - id: codex-fork\n    shape: fork\n    pinned: 0.2.1-rc.3\n  - id: openai-codex\n    pinned: 0.177.3\n',
    ...Object.fromEntries(
      CODEX_FORK_FILES.map((path) => [`packages/plugin-codex-subagent/${path}`, LOCAL]),
    ),
  }
}

describe('update-codex-fork', () => {
  it('three-way merges the fork files, updates NOTICE and inventory, and runs the fork tests', async () => {
    const { root, snapshot } = await fixture(checkoutFiles())
    let tested = ''
    const result = await updateCodexFork({
      root,
      current: '0.2.1-rc.3',
      target: '0.2.2',
      fetchPackage: async (version) =>
        version === '0.2.1-rc.3'
          ? Object.fromEntries(CODEX_FORK_FILES.map((path) => [path, BASE]))
          : Object.fromEntries(CODEX_FORK_FILES.map((path) => [path, UPSTREAM])),
      runTests: (directory) => {
        tested = directory
        return 0
      },
    })
    expect(result).toMatchObject({ ok: true })
    expect(tested).toBe(root)
    const after = await snapshot()
    expect(after['packages/plugin-codex-subagent/lib/index.js']).toContain('local patch')
    expect(after['packages/plugin-codex-subagent/lib/index.js']).toContain('upstream feature')
    expect(after['packages/plugin-codex-subagent/NOTICE']).toContain('`0.2.2`')
    expect(after['packages/plugin-dependencies/dependencies.yml']).toContain('pinned: 0.2.2')
    expect(result.changed).toContain('packages/plugin-dependencies/dependencies.yml')
  })

  it('leaves the tree byte-identical on a merge conflict or missing upstream file', async () => {
    const { root, snapshot } = await fixture(checkoutFiles())
    const before = await snapshot()
    const conflictingBase = ['line one', 'line two', 'line three', ''].join('\n')
    const conflictingLocal = ['line one', 'local two', 'line three', ''].join('\n')
    const conflictingTarget = ['line one', 'upstream two', 'line three', ''].join('\n')
    await writeFile(join(root, 'packages/plugin-codex-subagent/lib/index.js'), conflictingLocal)
    const localBefore = await snapshot()
    const conflict = await updateCodexFork({
      root,
      current: '0.2.1-rc.3',
      target: '0.2.2',
      fetchPackage: async (version) =>
        Object.fromEntries(
          CODEX_FORK_FILES.map((path) => [
            path,
            version === '0.2.1-rc.3' ? conflictingBase : conflictingTarget,
          ]),
        ),
      runTests: () => 0,
    })
    expect(conflict).toMatchObject({ ok: false })
    expect(String(conflict.reason)).toMatch(/conflicted/u)
    expect(await snapshot()).toEqual(localBefore)
    expect(localBefore).not.toEqual(before)
    const missing = await updateCodexFork({
      root,
      current: '0.2.1-rc.3',
      target: '0.2.2',
      fetchPackage: async () => ({ 'lib/index.js': BASE }),
      runTests: () => 0,
    })
    expect(missing).toMatchObject({ ok: false })
    expect(await snapshot()).toEqual(localBefore)
  })

  it('restores the tree and fails when the fork tests fail', async () => {
    const { root, snapshot } = await fixture(checkoutFiles())
    const before = await snapshot()
    const failed = await updateCodexFork({
      root,
      current: '0.2.1-rc.3',
      target: '0.2.2',
      fetchPackage: async (version) =>
        version === '0.2.1-rc.3' ? upstreamFiles(BASE) : upstreamFiles(UPSTREAM),
      runTests: () => 1,
    })
    expect(failed).toMatchObject({ ok: false, testExitCode: 1 })
    expect(await snapshot()).toEqual(before)
  })

  it('spawns the npm and pnpm CLI shims on every platform', () => {
    expect(runCli('npm', ['--version'], { encoding: 'utf8' })).toMatch(/^\d+\.\d+\.\d+/u)
    expect(runCli('pnpm', ['--version'], { encoding: 'utf8' })).toMatch(/^\d+\.\d+\.\d+/u)
  })
})
