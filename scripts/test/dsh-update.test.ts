import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyDshUpdate, type DshUpdateTarget } from '../lib/dsh-update.ts'

const roots: string[] = []

const TARGET: DshUpdateTarget = {
  dshVersion: '0.4.0',
  enginesDsh: '>=0.4.0',
  cordisVersion: '4.3.0',
  cordisRange: '~4.3.0',
  nodeRange: '>=24.22.3 <25',
}

function write(root: string, relativePath: string, text: string): void {
  const file = join(root, relativePath)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-update-'))
  roots.push(root)
  write(
    root,
    'package.json',
    `${JSON.stringify(
      {
        name: 'fixture',
        engines: { node: '>=24.18.0 <25' },
        devDependencies: {
          '@deepseek-ai/cordis': '4.2.1',
          '@deepseek-ai/dsh-error': '0.3.0-rc.5',
          '@deepseek-ai/dsh-plugin-market-index': '0.3.0-rc.5',
        },
      },
      null,
      2,
    )}\n`,
  )
  write(
    root,
    'dsh.json',
    [
      '{',
      '  "runtime": "0.3.0-rc.5",',
      '  "enginesDsh": ">=0.3.0-rc.5",',
      '  "installBundles": {',
      '    "registry": ["@deepseek-ai/dsh-subagent-codex"]',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  write(root, 'install.ps1', "$DshEngineRange = '>=0.3.0-rc.5'\n")
  write(
    root,
    'packages/plugin-one/package.json',
    `${JSON.stringify(
      {
        name: '@dsh-studio/plugin-one',
        engines: { dsh: '>=0.3.0-rc.5' },
        peerDependencies: {
          '@deepseek-ai/cordis': '~4.2.1',
          '@deepseek-ai/dsh-tools': '0.3.0-rc.5',
        },
        dependencies: { '@deepseek-ai/dsh-brand': '0.3.0-rc.5' },
        devDependencies: {
          '@deepseek-ai/cordis': '4.2.1',
          '@deepseek-ai/dsh-tools': '0.3.0-rc.5',
        },
      },
      null,
      2,
    )}\n`,
  )
  write(
    root,
    'packages/plugin-dependencies/dependencies.yml',
    [
      'rows:',
      '  - id: dsh-engine',
      '    range: ">=0.3.0-rc.5"',
      '    covers:',
      '      "@deepseek-ai/dsh-brand": 0.3.0-rc.5',
      '      "@deepseek-ai/dsh-sdk-protocol": 0.3.0-rc.5',
      '  - id: node',
      '    range: ">=24.18.0 <25"',
      '  - id: other',
      '    range: ">=1.0.0 <2"',
      '',
    ].join('\n'),
  )
  write(
    root,
    'packages/mesh-core/package.json',
    `${JSON.stringify(
      {
        name: '@dsh-studio/mesh-core',
        version: '1.0.0',
        engines: { dsh: '>=0.3.0-rc.5' },
      },
      null,
      2,
    )}\n`,
  )
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('applyDshUpdate', () => {
  it('writes the suite version, open engine floor, Cordis range, and Node floor into every owner', () => {
    const root = fixture()
    expect(applyDshUpdate(root, TARGET)).toEqual([
      'dsh.json',
      'install.ps1',
      'package.json',
      'packages/mesh-core/package.json',
      'packages/plugin-dependencies/dependencies.yml',
      'packages/plugin-one/package.json',
    ])
    const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    expect(rootManifest.engines.node).toBe('>=24.22.3 <25')
    expect(rootManifest.devDependencies).toMatchObject({
      '@deepseek-ai/cordis': '4.3.0',
      '@deepseek-ai/dsh-error': '0.4.0',
      '@deepseek-ai/dsh-plugin-market-index': '0.4.0',
    })
    const dsh = JSON.parse(readFileSync(join(root, 'dsh.json'), 'utf8'))
    expect(dsh).toMatchObject({ runtime: '0.4.0', enginesDsh: '>=0.4.0' })
    expect(readFileSync(join(root, 'dsh.json'), 'utf8')).toContain(
      '"registry": ["@deepseek-ai/dsh-subagent-codex"]',
    )
    expect(readFileSync(join(root, 'install.ps1'), 'utf8')).toContain("$DshEngineRange = '>=0.4.0'")
    const plugin = JSON.parse(readFileSync(join(root, 'packages/plugin-one/package.json'), 'utf8'))
    expect(plugin.engines.dsh).toBe('>=0.4.0')
    expect(plugin.peerDependencies).toMatchObject({
      '@deepseek-ai/cordis': '~4.3.0',
      '@deepseek-ai/dsh-tools': '0.4.0',
    })
    expect(plugin.dependencies['@deepseek-ai/dsh-brand']).toBe('0.4.0')
    expect(plugin.devDependencies).toMatchObject({
      '@deepseek-ai/cordis': '4.3.0',
      '@deepseek-ai/dsh-tools': '0.4.0',
    })
    const meshCore = JSON.parse(readFileSync(join(root, 'packages/mesh-core/package.json'), 'utf8'))
    expect(meshCore.engines.dsh).toBe('>=0.4.0')
    const inventory = readFileSync(
      join(root, 'packages/plugin-dependencies/dependencies.yml'),
      'utf8',
    )
    expect(inventory).toContain('    range: ">=0.4.0"')
    expect(inventory).toContain('      "@deepseek-ai/dsh-brand": 0.4.0')
    expect(inventory).toContain('      "@deepseek-ai/dsh-sdk-protocol": 0.4.0')
    expect(inventory).toContain('    range: ">=24.22.3 <25"')
    expect(inventory).toContain('    range: ">=1.0.0 <2"')
  })

  it('is a no-op after the pins already match', () => {
    const root = fixture()
    applyDshUpdate(root, TARGET)
    expect(applyDshUpdate(root, TARGET)).toEqual([])
  })
})
