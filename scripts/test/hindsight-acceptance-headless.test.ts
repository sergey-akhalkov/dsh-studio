import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import {
  configureAcceptanceChatProvider,
  headlessSessionSucceeded,
  parseHeadlessOutcome,
} from '../lib/hindsight-acceptance-headless.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-headless-'))
  tempDirs.push(directory)
  return directory
}

describe('Hindsight acceptance headless sessions', () => {
  it('selects the API-key chat provider while keeping existing profile entries', () => {
    const directory = tempDir()
    writeFileSync(
      join(directory, 'cordis.patch.yml'),
      stringify([{ id: 'ui-theme', config: { preference: 'dark' } }]),
      'utf8',
    )
    configureAcceptanceChatProvider(directory)
    configureAcceptanceChatProvider(directory)
    const patch = parse(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8')) as Array<{
      id: string
      name?: string
      config?: Record<string, unknown>
    }>
    expect(patch.filter((entry) => entry.id === 'ui-theme')).toHaveLength(1)
    expect(patch.filter((entry) => entry.id === 'llm-deepseek')).toHaveLength(1)
    expect(patch.find((entry) => entry.id === 'agent-default-model')?.config).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    })
  })

  it('accepts warning-only exit 1 only for a completed non-empty answer', () => {
    const succeeded = [
      JSON.stringify({ type: 'status', phase: 'turn_end', reason: { kind: 'completed' } }),
      JSON.stringify({ type: 'final', text: 'ok' }),
    ].join('\n')
    const failed = [
      JSON.stringify({ type: 'status', phase: 'turn_end', reason: { kind: 'error' } }),
      JSON.stringify({ type: 'final', text: '' }),
    ].join('\n')
    const completed = parseHeadlessOutcome(succeeded)
    expect(completed).toEqual({ text: 'ok', completed: true })
    expect(headlessSessionSucceeded({ exitCode: 1, timedOut: false, ...completed })).toBe(true)
    expect(headlessSessionSucceeded({ exitCode: 2, timedOut: false, ...completed })).toBe(false)
    expect(headlessSessionSucceeded({ exitCode: 1, timedOut: true, ...completed })).toBe(false)
    const error = parseHeadlessOutcome(failed)
    expect(error.completed).toBe(false)
    expect(headlessSessionSucceeded({ exitCode: 1, timedOut: false, ...error })).toBe(false)
    expect(
      headlessSessionSucceeded({ exitCode: 0, timedOut: false, text: '', completed: true }),
    ).toBe(false)
    expect(
      headlessSessionSucceeded({ exitCode: 0, timedOut: false, text: 'ok', completed: false }),
    ).toBe(true)
  })

  it('keeps plain-text stdout working', () => {
    expect(parseHeadlessOutcome('plain answer')).toEqual({ text: 'plain answer', completed: true })
  })
})
