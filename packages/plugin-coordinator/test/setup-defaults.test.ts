import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { DEFAULT_CONFIG, resolveConfig } from '../src/host/config.ts'

/**
 * The setup ships the complete coordinator row: the six spec defaults apply
 * when the owner-defaults row is used, and a profile may replace the whole row
 * with its own values.
 */

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))

interface DefaultsEntry {
  readonly id: string
  readonly config?: Record<string, unknown>
}

describe('coordinator setup defaults', () => {
  const entries = parse(
    readFileSync(join(repositoryRoot, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  ) as DefaultsEntry[]
  const row = entries.find((entry) => entry.id === 'dsh-studio-coordinator')

  it('ships the complete owner-defaults row with all six spec values', () => {
    expect(row).toBeDefined()
    expect(row?.config).toEqual({
      quietPressurePercent: 60,
      immediatePressurePercent: 85,
      quietTurns: 40,
      idleMinutes: 120,
      consecutiveFailures: 2,
      answerMinutes: 30,
    })
    expect(resolveConfig(row?.config)).toEqual(DEFAULT_CONFIG)
  })

  it('applies a complete profile override including a different answer deadline', () => {
    const override = {
      quietPressurePercent: 50,
      immediatePressurePercent: 80,
      quietTurns: 20,
      idleMinutes: 60,
      consecutiveFailures: 3,
      answerMinutes: 5,
    }
    expect(resolveConfig(override)).toEqual(override)
    expect(resolveConfig(override).answerMinutes).toBe(5)
  })

  it('refuses an invalid threshold instead of silently defaulting it', () => {
    expect(() => resolveConfig({ quietPressurePercent: 101 })).toThrow('quietPressurePercent')
    expect(() => resolveConfig({ answerMinutes: 0 })).toThrow('answerMinutes')
    expect(() => resolveConfig('nope')).toThrow('must be an object')
  })
})
