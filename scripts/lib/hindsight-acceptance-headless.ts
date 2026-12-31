import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { parse, stringify } from 'yaml'

// The fresh acceptance profile keeps setup's account provider, which cannot authenticate
// with the API key supplied to the isolated run.
const CHAT_PROVIDER_PATCH = [
  {
    id: 'llm-deepseek',
    name: '@deepseek-ai/dsh-llm-deepseek-api-key',
    config: {
      models: [
        {
          id: 'deepseek-flash',
          name: 'DeepSeek-V4.1-Flash',
          contextWindow: 1048576,
          systemPromptUpdate: 'in-history',
          toolUpdate: 'addition-only',
          inputModalities: ['text', 'image'],
        },
      ],
    },
  },
  {
    id: 'agent-default-model',
    name: '@deepseek-ai/dsh-agent-default-model',
    config: {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'max',
    },
  },
]

export interface AcceptancePorts {
  readonly gatewayPort: number
  readonly hindsightPort: number
}

export function configureAcceptanceProfile(profileDir: string, ports: AcceptancePorts): void {
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const raw = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
  const parsed = raw.trim() === '' ? [] : (parse(raw) as unknown)
  const entries = Array.isArray(parsed) ? parsed : []
  const profileRows = [
    ...CHAT_PROVIDER_PATCH,
    {
      id: 'dsh-studio-hindsight',
      config: {
        autoStartRuntime: true,
        gatewayPort: ports.gatewayPort,
        hindsightPort: ports.hindsightPort,
      },
    },
  ]
  const replacedIds = new Set(profileRows.map((entry) => entry.id))
  const kept = entries.filter((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return true
    return !replacedIds.has(String((entry as { id?: unknown }).id))
  })
  writeFileSync(patchPath, stringify([...kept, ...profileRows]), 'utf8')
}

export interface HeadlessOutcome {
  readonly text: string
  readonly completed: boolean
}

export function parseHeadlessOutcome(stdout: string): HeadlessOutcome {
  let final = ''
  let sawJson = false
  let completedTurns = 0
  let lastTurnEndCompleted = false
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch {
      continue
    }
    sawJson = true
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
    const body = parsed as Record<string, unknown>
    if (body.type === 'final' && typeof body.text === 'string') final = body.text
    else if (typeof body.final === 'string') final = body.final
    if (body.type === 'status' && body.phase === 'turn_end') {
      const reason =
        typeof body.reason === 'object' && body.reason !== null && !Array.isArray(body.reason)
          ? (body.reason as Record<string, unknown>)
          : {}
      lastTurnEndCompleted = reason.kind === 'completed'
      if (lastTurnEndCompleted) completedTurns += 1
    }
  }
  if (!sawJson) return { text: stdout.trim(), completed: true }
  return { text: final, completed: completedTurns > 0 && lastTurnEndCompleted }
}

export function headlessSessionSucceeded(session: {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly text: string
  readonly completed: boolean
}): boolean {
  if (session.timedOut || session.text === '') return false
  if (session.exitCode === 0) return true
  // DSH exits 1 when optional profile rows fail to activate even though the turn completed.
  return session.exitCode === 1 && session.completed
}

export function parseHeadlessSessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
    const body = parsed as Record<string, unknown>
    if (body.type === 'session' && typeof body.sessionId === 'string') return body.sessionId
  }
  return undefined
}

export interface HeadlessTranscriptEvidence {
  readonly hasHindsightInjection: boolean
  readonly hindsightInjectedTexts: readonly string[]
  readonly hindsightToolNames: readonly string[]
  readonly hindsightResults: readonly string[]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function inspectHeadlessTranscript(raw: string): HeadlessTranscriptEvidence {
  const toolNames = new Set<string>()
  const callNames = new Map<string, string>()
  const results: string[] = []
  const injectedTexts: string[] = []
  let hasHindsightInjection = false
  for (const line of raw.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    for (const match of line.matchAll(/"name"\s*:\s*"(hindsight_[a-z0-9_]+)"/gu)) {
      if (match[1] !== undefined) toolNames.add(match[1])
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch {
      continue
    }
    const event = asRecord(parsed)
    if (event === undefined) continue
    if (event.type === 'user/message') {
      const data = asRecord(event.data)
      const content = data !== undefined && Array.isArray(data.content) ? data.content : []
      for (const part of content) {
        const item = asRecord(part)
        const text = item !== undefined && typeof item.text === 'string' ? item.text : undefined
        const source = data === undefined ? undefined : asRecord(data.source)
        const isHindsight =
          source?.kind === 'plugin:hindsight' ||
          (text !== undefined &&
            (text.includes('<hindsight_pages>') || text.includes('<hindsight_memory>')))
        if (isHindsight && text !== undefined) {
          hasHindsightInjection = true
          injectedTexts.push(text)
        }
      }
    }
    if (event.type === 'tool/call') {
      const data = asRecord(event.data)
      if (
        data !== undefined &&
        typeof data.name === 'string' &&
        data.name.startsWith('hindsight_')
      ) {
        toolNames.add(data.name)
        if (typeof data.callId === 'string') callNames.set(data.callId, data.name)
      }
    }
    if (event.type === 'tool/result') {
      const data = asRecord(event.data)
      const message = data === undefined ? undefined : asRecord(data.message)
      if (message === undefined || typeof message.toolCallId !== 'string') continue
      if (!callNames.get(message.toolCallId)?.startsWith('hindsight_')) continue
      const content = Array.isArray(message.content) ? message.content : []
      results.push(
        content
          .map((part) => {
            const item = asRecord(part)
            return item !== undefined && typeof item.text === 'string' ? item.text : ''
          })
          .join(''),
      )
    }
  }
  return {
    hasHindsightInjection,
    hindsightInjectedTexts: injectedTexts,
    hindsightToolNames: [...toolNames].sort(),
    hindsightResults: results,
  }
}

export function readHeadlessSessionEvidence(
  dshHome: string,
  sessionId: string,
): HeadlessTranscriptEvidence | undefined {
  const sessionsRoot = join(dshHome, 'sessions')
  if (!existsSync(sessionsRoot)) return undefined
  for (const entry of readdirSync(sessionsRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name !== 'session.v4.jsonl.zstd') continue
    const parent = entry.parentPath
    const directoryName = sessionId.startsWith('session-') ? sessionId : `session-${sessionId}`
    if (basename(parent) !== directoryName) continue
    const raw = zstdDecompressSync(readFileSync(join(parent, entry.name))).toString('utf8')
    return inspectHeadlessTranscript(raw)
  }
  return undefined
}
