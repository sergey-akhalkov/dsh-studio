import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

describe('release entrypoints', () => {
  it('load under native Node without a TypeScript transform', () => {
    for (const entry of ['scripts/release-recover.ts', 'scripts/check-automated-release.ts']) {
      const url = pathToFileURL(resolve(root, entry)).href
      const run = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`],
        { cwd: root, encoding: 'utf8' },
      )
      expect(run.status, `${entry}\n${run.stderr}`).toBe(0)
    }
  })
})
