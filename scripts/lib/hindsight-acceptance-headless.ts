import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
