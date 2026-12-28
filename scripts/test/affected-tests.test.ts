import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isVersionOnlyChange, selectAffected } from '../affected-tests.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-affected-tests-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const write = async (path: string, text = '{}\n'): Promise<void> => {
    const file = join(root, path)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, text, 'utf8')
  }
  await write('package.json', JSON.stringify({ name: 'fixture', version: '1.0.0' }))
  await write(
    'packages/plugin-alpha/package.json',
    JSON.stringify({
      name: '@dsh-studio/plugin-alpha',
      version: '1.0.0',
      dependencies: { '@dsh-studio/plugin-beta': '1.0.0' },
    }),
  )
  await write(
    'packages/plugin-beta/package.json',
    JSON.stringify({ name: '@dsh-studio/plugin-beta', version: '1.0.0' }),
  )
  await mkdir(join(root, 'packages/plugin-alpha/test'), { recursive: true })
  await mkdir(join(root, 'packages/plugin-beta/test'), { recursive: true })
  await mkdir(join(root, 'scripts/test'), { recursive: true })
  await write('scripts/test/release-workflow.test.ts', 'export {}\n')
  return root
}

function files(entries: Readonly<Record<string, string>>): (path: string) => string | undefined {
  return (path) => entries[path]
}

describe('affected module selection', () => {
  it('ignores version-only manifests, the lockfile, and vendored copies', async () => {
    const root = await workspace()
    const changed = [
      'package.json',
      'packages/plugin-alpha/package.json',
      'pnpm-lock.yaml',
      'packages/setup/node_modules/@dsh-studio/plugin-alpha/package.json',
    ]
    const oldRoot = JSON.stringify({ name: 'fixture', version: '1.0.0' })
    const newRoot = JSON.stringify({ name: 'fixture', version: '1.1.0' })
    const oldAlpha = JSON.stringify({
      name: '@dsh-studio/plugin-alpha',
      version: '1.0.0',
      dependencies: { '@dsh-studio/plugin-beta': '1.0.0' },
    })
    const newAlpha = JSON.stringify({
      name: '@dsh-studio/plugin-alpha',
      version: '1.1.0',
      dependencies: { '@dsh-studio/plugin-beta': '1.1.0' },
    })
    const selection = selectAffected(
      root,
      changed,
      files({
        'package.json': oldRoot,
        'packages/plugin-alpha/package.json': oldAlpha,
        'pnpm-lock.yaml': 'specifier: 1.0.0\n',
      }),
      files({
        'package.json': newRoot,
        'packages/plugin-alpha/package.json': newAlpha,
        'pnpm-lock.yaml': 'specifier: 1.1.0\n',
        'packages/setup/node_modules/@dsh-studio/plugin-alpha/package.json': newAlpha,
      }),
    )
    expect(selection.full).toBe(false)
    expect(selection.setup).toBe(false)
    expect(selection.tests).toEqual([])
    expect(selection.ignored).toHaveLength(4)
  })

  it('selects only the changed plugin tests including reverse dependents', async () => {
    const root = await workspace()
    const reader = files({
      'packages/plugin-beta/package.json': JSON.stringify({
        name: '@dsh-studio/plugin-beta',
        version: '1.0.0',
      }),
    })
    const selection = selectAffected(
      root,
      ['packages/plugin-beta/src/host/index.ts'],
      reader,
      reader,
    )
    expect(selection.full).toBe(false)
    expect(selection.setup).toBe(false)
    expect(selection.packages).toEqual(['packages/plugin-alpha', 'packages/plugin-beta'])
    expect(selection.tests).toEqual(['packages/plugin-alpha/test', 'packages/plugin-beta/test'])
  })

  it('marks setup-affecting manifest changes and selects script and workflow tests', async () => {
    const root = await workspace()
    await mkdir(join(root, 'scripts/test'), { recursive: true })
    await writeFile(join(root, 'scripts/test/dogfood.test.ts'), 'export {}\n', 'utf8')
    const oldText = JSON.stringify({
      name: '@dsh-studio/plugin-beta',
      version: '1.0.0',
    })
    const newText = JSON.stringify({
      name: '@dsh-studio/plugin-beta',
      version: '1.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    })
    const selection = selectAffected(
      root,
      [
        'packages/plugin-beta/package.json',
        'packages/setup/defaults.yml',
        '.github/workflows/release.yml',
        'scripts/release-prepare.ts',
      ],
      files({
        'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
        'packages/plugin-beta/package.json': oldText,
      }),
      files({
        'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
        'packages/plugin-beta/package.json': newText,
        'packages/setup/defaults.yml': 'x\n',
        '.github/workflows/release.yml': 'x\n',
        'scripts/release-prepare.ts': 'x\n',
      }),
    )
    expect(selection.setup).toBe(true)
    expect(selection.tests).toEqual([
      'packages/plugin-alpha/test',
      'packages/plugin-beta/test',
      'scripts/test',
    ])
  })

  it('falls back to the full suite for shared root configuration and ignores release notes', async () => {
    const root = await workspace()
    const shared = selectAffected(
      root,
      ['tsconfig.check.json'],
      files({ 'tsconfig.check.json': '{}' }),
      files({ 'tsconfig.check.json': '{"compilerOptions":{}}' }),
    )
    expect(shared.full).toBe(true)
    expect(shared.setup).toBe(true)
    expect(shared.tests).toEqual([])
    const notes = selectAffected(
      root,
      ['release-notes/v2.0.0.md', 'AGENTS.md'],
      files({}),
      files({}),
    )
    expect(notes.full).toBe(false)
    expect(notes.tests).toEqual([])
    const snapshots = selectAffected(
      root,
      ['profiles/desktop.plugins.json', 'profiles/work.plugins.json'],
      files({}),
      files({}),
    )
    expect(snapshots.full).toBe(false)
    expect(snapshots.setup).toBe(false)
    expect(snapshots.tests).toEqual([])
    const scriptsOnly = selectAffected(
      root,
      ['package.json'],
      files({ 'package.json': '{"name":"fixture","version":"1.0.0","scripts":{"a":"x"}}' }),
      files({ 'package.json': '{"name":"fixture","version":"1.0.0","scripts":{"a":"x","b":"y"}}' }),
    )
    expect(scriptsOnly.full).toBe(false)
    expect(scriptsOnly.tests).toEqual(['scripts/test'])
  })

  it('recognizes a manifest change beyond version and pinned workspace specifiers', () => {
    expect(
      isVersionOnlyChange(
        'package.json',
        '{"version":"1.0.0","dependencies":{"x":"1.0.0"}}',
        '{"version":"1.1.0","dependencies":{"x":"1.1.0"}}',
        '1.0.0',
        '1.1.0',
      ),
    ).toBe(true)
    expect(
      isVersionOnlyChange(
        'package.json',
        '{"version":"1.0.0","dependencies":{"x":"1.0.0"}}',
        '{"version":"1.1.0","dependencies":{"x":"2.0.0"}}',
        '1.0.0',
        '1.1.0',
      ),
    ).toBe(false)
  })

  it('normalizes only the shared release version in the lockfile, not a node engine range', () => {
    expect(
      isVersionOnlyChange(
        'pnpm-lock.yaml',
        "    engines: {node: '>=10.0.0'}\n        specifier: 10.0.0\n",
        "    engines: {node: '>=10.0.0'}\n        specifier: 10.0.1\n",
        '10.0.0',
        '10.0.1',
      ),
    ).toBe(true)
  })
})
