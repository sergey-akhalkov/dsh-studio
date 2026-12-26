import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const sourceDir = join(packageDir, 'src', 'host')
const sources = readdirSync(sourceDir)
  .filter((name) => name.endsWith('.ts'))
  .map((name) => readFileSync(join(sourceDir, name), 'utf8'))
  .join('\n')
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  bin?: unknown
  scripts?: unknown
}

describe('rtk plugin execution boundary', () => {
  it('compresses results after dispatch without rewriting or blocking approved commands', () => {
    expect(sources).toMatch(/tools\/post-execute/u)
    expect(sources).not.toMatch(/tools\/pre-execute|tools\/execute|ctx\.shell/u)
    expect(sources).not.toMatch(/kind:\s*'block'/u)
    expect(sources).toMatch(/RTK_DISABLED/u)
  })

  it('does not depend on an rtk npm package or ship an executable', () => {
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    }
    expect(Object.keys(dependencies).filter((name) => name.startsWith('rtk'))).toEqual([])
    expect(manifest.bin).toBeUndefined()
    expect(manifest.scripts).toBeUndefined()
  })

  it('has no runtime DSH imports in built modules', () => {
    const builtPath = join(packageDir, 'lib')
    if (!existsSync(builtPath)) throw new Error('run `pnpm build` before this test')
    for (const name of readdirSync(builtPath).filter((name) => name.endsWith('.js'))) {
      const built = readFileSync(join(builtPath, name), 'utf8')
      expect(built).not.toMatch(/from ['"]@deepseek-ai\//u)
    }
  })
})
