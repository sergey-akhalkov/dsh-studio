import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import {
  configureAcceptanceProfile,
  headlessSessionSucceeded,
  inspectHeadlessTranscript,
  parseHeadlessOutcome,
  parseHeadlessSessionId,
  readHeadlessSessionEvidence,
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
  it('configures the API-key chat provider and isolated Hindsight ports', () => {
    const directory = tempDir()
    writeFileSync(
      join(directory, 'cordis.patch.yml'),
      stringify([{ id: 'ui-theme', config: { preference: 'dark' } }]),
      'utf8',
    )
    configureAcceptanceProfile(directory, { gatewayPort: 45110, hindsightPort: 45111 })
    configureAcceptanceProfile(directory, { gatewayPort: 45210, hindsightPort: 45211 })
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
    expect(patch.filter((entry) => entry.id === 'dsh-studio-hindsight')).toHaveLength(1)
    expect(patch.find((entry) => entry.id === 'dsh-studio-hindsight')?.config).toEqual({
      autoStartRuntime: true,
      gatewayPort: 45210,
      hindsightPort: 45211,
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

  it('reads the session id and separates Hindsight evidence in a transcript', () => {
    expect(
      parseHeadlessSessionId(
        `${JSON.stringify({ type: 'session', sessionId: 'session-abc' })}\n${JSON.stringify({ type: 'final', text: 'ok' })}`,
      ),
    ).toBe('session-abc')
    const transcript = [
      JSON.stringify({
        type: 'request/header',
        data: { tools: [{ name: 'hindsight_reflect' }] },
      }),
      JSON.stringify({
        type: 'user/message',
        data: {
          content: [{ type: 'text', text: '<hindsight_memory>memory-token</hindsight_memory>' }],
          source: { kind: 'plugin:hindsight', form: 'recall' },
        },
      }),
      JSON.stringify({
        type: 'tool/call',
        data: { callId: 'call-1', name: 'hindsight_reflect' },
      }),
      JSON.stringify({
        type: 'tool/result',
        data: {
          message: {
            toolCallId: 'call-1',
            content: [{ type: 'text', text: 'token-from-memory' }],
          },
        },
      }),
      JSON.stringify({ type: 'tool/call', data: { callId: 'call-2', name: 'read' } }),
      JSON.stringify({
        type: 'tool/result',
        data: {
          message: { toolCallId: 'call-2', content: [{ type: 'text', text: 'token-from-disk' }] },
        },
      }),
    ].join('\n')
    const evidence = inspectHeadlessTranscript(transcript)
    expect(evidence.hasHindsightInjection).toBe(true)
    expect(evidence.hindsightInjectedTexts).toEqual([
      '<hindsight_memory>memory-token</hindsight_memory>',
    ])
    expect(evidence.hindsightToolNames).toEqual(['hindsight_reflect'])
    expect(evidence.hindsightResults).toEqual(['token-from-memory'])
  })

  it('reads a compressed transcript from the session directory named by the emitted id', () => {
    const directory = tempDir()
    const transcriptDirectory = join(directory, 'sessions', 'encoded-project', 'session-abc')
    mkdirSync(transcriptDirectory, { recursive: true })
    const raw = JSON.stringify({
      type: 'tool/call',
      data: { callId: 'call-1', name: 'hindsight_reflect' },
    })
    writeFileSync(
      join(transcriptDirectory, 'session.v4.jsonl.zstd'),
      zstdCompressSync(Buffer.from(raw, 'utf8')),
    )
    expect(readHeadlessSessionEvidence(directory, 'session-abc')?.hindsightToolNames).toEqual([
      'hindsight_reflect',
    ])
    expect(readHeadlessSessionEvidence(directory, 'abc')?.hindsightToolNames).toEqual([
      'hindsight_reflect',
    ])
  })
})
