import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as core from '../src/index.js'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? sourceFiles(path) : entry.name.endsWith('.ts') ? [path] : []
  })
}

describe('mesh-core package', () => {
  it('loads directly without a Telegram dependency', () => {
    expect(core.MeshRpcError.prototype).toBeInstanceOf(Error)
    expect(core.isRecord({ ok: true })).toBe(true)
    expect(core.isPositiveInteger(1)).toBe(true)

    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      dsh?: unknown
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    expect(manifest.dsh).toBeUndefined()
    const dependencies = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ]
    expect(dependencies.some((name) => /telegram/i.test(name))).toBe(false)

    const specifiers = sourceFiles(join(packageDir, 'src')).flatMap((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /(?:from\s+|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g,
        ),
      ].map((match) => match[1] ?? ''),
    )
    expect(specifiers.filter((specifier) => /telegram/i.test(specifier))).toEqual([])
  })
})
