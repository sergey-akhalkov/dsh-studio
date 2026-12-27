import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseDefaults } from '../lib/generate.ts'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

describe('retired OpenSpec guidance defaults', () => {
  const defaults = parseDefaults(
    readFileSync(join(repoRoot, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  )

  it('ships no retired delegation row or OpenSpec skill mount', () => {
    const codex = defaults.find((entry) => entry.id === 'dsh-studio-codex-subagent')
    expect(codex).toBeUndefined()
    const workflows = defaults.find((entry) => entry.id === 'dsh-studio-workflows')
    expect(workflows).toBeUndefined()
    const observability = defaults.find((entry) => entry.id === 'dsh-studio-observability')
    const rows = observability?.config?.rows as
      | Array<{ id: string; mounted?: Record<string, string> }>
      | undefined
    expect(rows?.find((row) => row.id === 'workflows')).toBeUndefined()
    expect(rows?.find((row) => row.id === 'openspec')).toBeUndefined()
  })
})
