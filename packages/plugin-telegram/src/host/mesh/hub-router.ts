/** Pure Telegram routing and panel rendering for the elected mesh Hub. */
import { createHash } from 'node:crypto'
import { telegramMediaOf } from '../media.js'
import type { InlineKeyboard, TelegramCallbackQuery, TelegramMessage } from '../telegram-client.js'
import { renderInteractionCard } from './model.js'
import {
  type ConnectorMedia,
  type ConnectorStatus,
  type HubAction,
  type HubState,
  type MeshSessionRow,
  type StoredInteraction,
  topicKey,
} from './protocol.js'

const MARKER = /\[#([0-9a-f]{16})\.([0-9a-f]{6})\]/g

/** Deterministic short callback token for a Hub action. */
export function actionToken(action: HubAction): string {
  return createHash('sha256').update(JSON.stringify(action)).digest('hex').slice(0, 12)
}

/** Look up the interaction named by a callback marker. */
export function findInteraction(
  state: HubState,
  callRef: string,
): { readonly key: string; readonly interaction: StoredInteraction } | undefined {
  for (const [key, interaction] of Object.entries(state.interactions)) {
    if (interaction.callRef === callRef) return { key, interaction }
  }
  return undefined
}

/** Parse the trailing action marker from a quoted bot card. */
export function meshMarker(
  text: string | undefined,
): { callRef: string; copyId: string } | undefined {
  if (text === undefined) return undefined
  let last: { callRef: string; copyId: string } | undefined
  for (const match of text.matchAll(MARKER)) {
    if (match[1] !== undefined && match[2] !== undefined)
      last = { callRef: match[1], copyId: match[2] }
  }
  return last
}

/** Context supplying the identity checks of the Bound Hub. */
export interface MeshRoutingContext {
  readonly ownerId: number
  readonly chatId: number
  readonly boundChatId?: number
  readonly boundOwnerId?: number
  readonly botId?: number
  readonly botUsername?: string
  readonly state: HubState
}

function addresseeOk(addressee: string | undefined, botUsername: string | undefined): boolean {
  return (
    addressee === undefined ||
    (botUsername !== undefined && addressee.toLowerCase() === botUsername.toLowerCase())
  )
}

interface ParsedCommand {
  readonly command: string
  readonly args: readonly string[]
  readonly addressee?: string
}

/** Parse `/command args`; undefined for ordinary text. */
function parseCommand(text: string): ParsedCommand | undefined {
  const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:@([A-Za-z0-9_]+))?(?:\s+(.*))?$/.exec(text.trim())
  if (match === null || match[1] === undefined) return undefined
  const rest = match[3]?.trim() ?? ''
  return {
    command: match[1].toLowerCase(),
    args: rest === '' ? [] : rest.split(/\s+/),
    ...(match[2] === undefined ? {} : { addressee: match[2] }),
  }
}

/** One message action the Hub executes. */
export type HubMessageAction =
  | { readonly kind: 'ignore' }
  | { readonly kind: 'start' }
  | { readonly kind: 'machines' }
  | { readonly kind: 'sessions' }
  | { readonly kind: 'inbox'; readonly threadId?: number }
  | { readonly kind: 'new'; readonly idea: string; readonly targetNode?: string }
  | {
      readonly kind: 'stop'
      readonly nodeId: string
      readonly sessionId: string
      readonly threadId: number
    }
  | {
      readonly kind: 'verbosity'
      readonly nodeId: string
      readonly sessionId: string
      readonly threadId: number
      readonly verbose: boolean
    }
  | {
      readonly kind: 'prompt'
      readonly nodeId: string
      readonly sessionId: string
      readonly threadId: number
      readonly text: string
    }
  | {
      readonly kind: 'media'
      readonly nodeId: string
      readonly sessionId: string
      readonly threadId: number
      readonly media: ConnectorMedia
    }
  | {
      readonly kind: 'reply'
      readonly callRef: string
      readonly copyId: string
      readonly text: string
      readonly threadId: number
    }
  | { readonly kind: 'general-text'; readonly text: string }
  | {
      readonly kind: 'superseded'
      readonly nodeId: string
      readonly sessionId: string
      readonly threadId: number
      readonly authoritativeThreadId?: number
    }
  | { readonly kind: 'unsupported' }

function parseNew(
  text: string,
): { idea: string; targetNode?: string; addressee?: string } | undefined {
  const match = /^\/new(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (match === null) return undefined
  let rest = (match[2] ?? '').trim()
  let targetNode: string | undefined
  if (rest.startsWith('@')) {
    const addressed = /^@([A-Za-z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (addressed === null) return undefined
    targetNode = addressed[1]
    rest = (addressed[2] ?? '').trim()
  }
  return {
    idea: rest,
    ...(targetNode === undefined ? {} : { targetNode }),
    ...(match[1] === undefined ? {} : { addressee: match[1] }),
  }
}

/** Classify one Telegram message for the mesh Hub. */
export function classifyHubMessage(
  message: TelegramMessage,
  context: MeshRoutingContext,
): HubMessageAction {
  if (message.from?.id !== context.ownerId || message.chat.id !== context.chatId)
    return { kind: 'ignore' }
  const text = message.text
  const command = text === undefined ? undefined : parseCommand(text)
  if (command !== undefined && !addresseeOk(command.addressee, context.botUsername))
    return { kind: 'ignore' }
  const bound = context.boundChatId === context.chatId && context.boundOwnerId === context.ownerId
  if (command?.command === 'start') return { kind: 'start' }
  if (!bound) return { kind: 'ignore' }
  const threadId = message.message_thread_id
  if (threadId !== undefined) {
    const superseded = (context.state.supersededTopics ?? []).find(
      (item) => item.threadId === threadId,
    )
    if (superseded !== undefined) {
      const authoritative = context.state.topics[topicKey(superseded.nodeId, superseded.sessionId)]
      return {
        kind: 'superseded',
        nodeId: superseded.nodeId,
        sessionId: superseded.sessionId,
        threadId,
        ...(authoritative?.threadId === undefined
          ? {}
          : { authoritativeThreadId: authoritative.threadId }),
      }
    }
  }
  const topic =
    threadId === undefined
      ? undefined
      : Object.values(context.state.topics).find(
          (item) =>
            item.threadId === threadId &&
            item.state !== 'superseded' &&
            (item.state === undefined || item.state === 'active'),
        )
  if (text === undefined) {
    const media = telegramMediaOf(message)
    if (media === undefined) return { kind: 'unsupported' }
    if (threadId === undefined || topic === undefined) return { kind: 'unsupported' }
    return { kind: 'media', nodeId: topic.nodeId, sessionId: topic.sessionId, threadId, media }
  }
  const quoted = message.reply_to_message
  const quotedFromBot =
    quoted?.from !== undefined &&
    (context.botId === undefined
      ? quoted.from.id !== context.ownerId
      : quoted.from.id === context.botId)
  const marker =
    quoted !== undefined &&
    quotedFromBot &&
    quoted.chat?.id === message.chat.id &&
    quoted.message_thread_id === threadId
      ? meshMarker(quoted.text)
      : undefined
  if (marker !== undefined) {
    if (threadId === undefined) return { kind: 'ignore' }
    return { kind: 'reply', ...marker, text: text.trim(), threadId }
  }
  if (command?.command === 'machines') return { kind: 'machines' }
  if (command?.command === 'sessions') return { kind: 'sessions' }
  if (command?.command === 'inbox')
    return { kind: 'inbox', ...(threadId === undefined ? {} : { threadId }) }
  if (command?.command === 'stop') {
    if (threadId === undefined || topic === undefined) return { kind: 'ignore' }
    return { kind: 'stop', nodeId: topic.nodeId, sessionId: topic.sessionId, threadId }
  }
  if (command?.command === 'verbose' || command?.command === 'quiet') {
    if (threadId === undefined || topic === undefined) return { kind: 'ignore' }
    return {
      kind: 'verbosity',
      nodeId: topic.nodeId,
      sessionId: topic.sessionId,
      threadId,
      verbose: command.command === 'verbose',
    }
  }
  if (command?.command === 'new') {
    const parsed = parseNew(text)
    if (parsed === undefined) return { kind: 'ignore' }
    if (threadId !== undefined) return { kind: 'ignore' }
    return {
      kind: 'new',
      idea: parsed.idea,
      ...(parsed.targetNode === undefined ? {} : { targetNode: parsed.targetNode }),
    }
  }
  if (threadId === undefined) {
    if (command !== undefined) return { kind: 'ignore' }
    return { kind: 'general-text', text }
  }
  if (topic === undefined) return { kind: 'ignore' }
  return { kind: 'prompt', nodeId: topic.nodeId, sessionId: topic.sessionId, threadId, text }
}

/** Callback actions decoded without trusting any user-supplied id as authority. */
export type HubCallbackAction =
  | { readonly kind: 'act'; readonly token: string }
  | {
      readonly kind: 'page'
      readonly scope: 'sessions' | 'machines' | 'inbox'
      readonly offset: number
    }
  | {
      readonly kind: 'question'
      readonly callRef: string
      readonly copyId: string
      readonly questionIndex: number
      readonly optionIndex: number
    }
  | { readonly kind: 'question-done'; readonly callRef: string; readonly copyId: string }
  | {
      readonly kind: 'approval'
      readonly callRef: string
      readonly copyId: string
      readonly decision: 'allow' | 'reject'
    }
  | { readonly kind: 'unknown' }

/** Decode one callback payload. */
export function parseHubCallback(data: string | undefined): HubCallbackAction {
  if (data === undefined) return { kind: 'unknown' }
  const parts = data.split(':')
  if (parts[0] === 'act' && parts[1] !== undefined) return { kind: 'act', token: parts[1] }
  if (
    parts[0] === 'pg' &&
    (parts[1] === 'sessions' || parts[1] === 'machines' || parts[1] === 'inbox')
  ) {
    const offset = Number(parts[2] ?? '0')
    return Number.isSafeInteger(offset) && offset >= 0
      ? { kind: 'page', scope: parts[1], offset }
      : { kind: 'unknown' }
  }
  if (parts[0] === 'mq' && parts.length === 5) {
    const questionIndex = Number(parts[3])
    const optionIndex = Number(parts[4])
    if (parts[1] === undefined || parts[2] === undefined) return { kind: 'unknown' }
    if (!Number.isSafeInteger(questionIndex) || !Number.isSafeInteger(optionIndex))
      return { kind: 'unknown' }
    return { kind: 'question', callRef: parts[1], copyId: parts[2], questionIndex, optionIndex }
  }
  if (parts[0] === 'md' && parts.length === 3 && parts[1] !== undefined && parts[2] !== undefined) {
    return { kind: 'question-done', callRef: parts[1], copyId: parts[2] }
  }
  if (parts[0] === 'a' && parts.length === 4 && parts[1] !== undefined && parts[2] !== undefined) {
    if (parts[3] !== 'allow' && parts[3] !== 'reject') return { kind: 'unknown' }
    return { kind: 'approval', callRef: parts[1], copyId: parts[2], decision: parts[3] }
  }
  return { kind: 'unknown' }
}

/** Authorize one callback query by owner, bound chat and valid payload. */
export function classifyHubCallback(
  query: TelegramCallbackQuery,
  context: MeshRoutingContext,
): HubCallbackAction {
  if (query.from.id !== context.ownerId) return { kind: 'unknown' }
  if (context.boundChatId !== context.chatId || context.boundOwnerId !== context.ownerId)
    return { kind: 'unknown' }
  if (query.message === undefined || query.message.chat.id !== context.chatId)
    return { kind: 'unknown' }
  return parseHubCallback(query.data)
}

/** One machine with its live connector status during a picker refresh. */
export interface MachineView {
  readonly nodeId: string
  readonly label: string
  readonly online: boolean
  readonly error?: string
  readonly status?: ConnectorStatus
  readonly sessions?: readonly MeshSessionRow[]
}

/** Render the root-session picker across machines. */
export function renderSessionsPanel(
  machines: readonly MachineView[],
  offset = 0,
): {
  readonly text: string
  readonly keyboard: InlineKeyboard
  readonly actions: Record<string, HubAction>
} {
  const actions: Record<string, HubAction> = {}
  const rows: { readonly label: string; readonly action: HubAction }[] = []
  const summary: string[] = []
  for (const machine of machines) {
    if (!machine.online) {
      summary.push(
        `⚫ ${machine.label} — offline${machine.error ? ` (${machine.error.slice(0, 80)})` : ''}`,
      )
      continue
    }
    const sessions = machine.sessions ?? []
    summary.push(
      `${sessions.some((session) => session.running) ? '🟢' : '🔵'} ${machine.label} — ${sessions.length}`,
    )
    for (const session of sessions)
      rows.push({
        label: `${session.archived ? '📦' : session.running ? '▶️' : '💬'} ${machine.label} · ${session.title}`,
        action: { kind: 'select-session', nodeId: machine.nodeId, sessionId: session.sessionId },
      })
  }
  if (rows.length === 0) {
    return {
      text: `Machines:\n${summary.join('\n') || 'No machines connected.'}`,
      keyboard: [],
      actions,
    }
  }
  const start = Math.max(0, Math.min(offset, rows.length - 1))
  const shown = rows.slice(start, start + 8)
  const keyboard: InlineKeyboard[number][] = []
  for (const row of shown) {
    const token = actionToken(row.action)
    actions[token] = row.action
    keyboard.push([{ text: row.label.slice(0, 60), callback_data: `act:${token}` }])
  }
  const nav: { text: string; callback_data: string }[] = []
  if (start > 8) nav.push({ text: '⬅️ Previous', callback_data: `pg:sessions:${start - 8}` })
  else if (start > 0 && start <= 8) nav.push({ text: '⬅️ Previous', callback_data: 'pg:sessions:0' })
  if (start + shown.length < rows.length)
    nav.push({ text: 'Next ➡️', callback_data: `pg:sessions:${start + 8}` })
  if (nav.length > 0) keyboard.push(nav)
  const page = rows.length > 8 ? ` (${start + 1}–${start + shown.length} of ${rows.length})` : ''
  return {
    text: `Sessions${page}:\n${summary.join('\n')}\n\nChoose a root session to open its topic.`,
    keyboard,
    actions,
  }
}

/** Render the machine status panel. */
export function renderMachinesPanel(machines: readonly MachineView[]): {
  readonly text: string
  readonly keyboard: InlineKeyboard
} {
  const lines = ['🖥 Machines']
  for (const machine of machines) {
    if (!machine.online) {
      lines.push(
        `⚫ ${machine.label} — offline${machine.error ? `: ${machine.error.slice(0, 100)}` : ''}`,
      )
      continue
    }
    const status = machine.status
    lines.push(`🟢 ${machine.label} — online`)
    if (status !== undefined) {
      lines.push(`   projects: ${status.workspaces.length}, presets: ${status.presets.length}`)
    }
  }
  return {
    text: lines.join('\n'),
    keyboard: [[{ text: 'Refresh', callback_data: 'pg:machines:0' }]],
  }
}

/** Render `/inbox` attention items. */
export function renderInboxPanel(
  state: HubState,
  offset = 0,
): {
  readonly text: string
  readonly keyboard: InlineKeyboard
} {
  const unresolved = state.attention.filter((item) => item.resolved !== true).reverse()
  const start = Math.max(0, Math.min(offset, Math.max(0, unresolved.length - 1)))
  const shown = unresolved.slice(start, start + 10)
  if (shown.length === 0) return { text: '✅ Inbox is clear.', keyboard: [] }
  const icon = { question: '❓', approval: '🔐', error: '❌', unknown: '⚠️' } as const
  const lines = shown.map(
    (item) =>
      `${icon[item.kind]} ${item.nodeId}${item.sessionId ? ` · ${item.sessionId.slice(0, 8)}` : ''}: ${item.text}`,
  )
  const keyboard: InlineKeyboard[number][] = []
  if (start > 0)
    keyboard.push([{ text: '⬅️ Previous', callback_data: `pg:inbox:${Math.max(0, start - 10)}` }])
  if (start + shown.length < unresolved.length)
    keyboard.push([{ text: 'Next ➡️', callback_data: `pg:inbox:${start + 10}` }])
  return { text: `📥 Needs attention (${unresolved.length}):\n\n${lines.join('\n')}`, keyboard }
}

/** Render the first `/new` wizard step. */
export function renderNewMachines(machines: readonly MachineView[]): {
  readonly text: string
  readonly keyboard: InlineKeyboard
  readonly actions: Record<string, HubAction>
} {
  const online = machines.filter((machine) => machine.online)
  if (online.length === 0)
    return { text: 'No online machine is available for a new session.', keyboard: [], actions: {} }
  const actions: Record<string, HubAction> = {}
  const keyboard: InlineKeyboard[number][] = []
  for (const machine of online) {
    const action: HubAction = { kind: 'new-machine', nodeId: machine.nodeId }
    const token = actionToken(action)
    actions[token] = action
    keyboard.push([{ text: `🖥 ${machine.label}`, callback_data: `act:${token}` }])
  }
  return { text: '🆕 New session\n\n1/3. Choose a machine:', keyboard, actions }
}

/** Render the workspace step; a default-directory button is always available. */
export function renderNewWorkspaces(status: ConnectorStatus): {
  readonly text: string
  readonly keyboard: InlineKeyboard
  readonly actions: Record<string, HubAction>
} {
  const actions: Record<string, HubAction> = {}
  const keyboard: InlineKeyboard[number][] = []
  const add = (text: string, action: HubAction): void => {
    const token = actionToken(action)
    actions[token] = action
    keyboard.push([{ text: text.slice(0, 60), callback_data: `act:${token}` }])
  }
  add('Use the host default directory', { kind: 'new-workspace', nodeId: status.nodeId })
  for (const workspace of status.workspaces) {
    add(`📁 ${workspace.title}`, {
      kind: 'new-workspace',
      nodeId: status.nodeId,
      workspaceId: workspace.id,
    })
  }
  return {
    text: `🆕 New session on ${status.label}\n\n2/3. Choose a project or directory:`,
    keyboard,
    actions,
  }
}

/** Render the preset step; an absent default uses the Host default preset. */
export function renderNewPresets(
  status: ConnectorStatus,
  workspaceId?: string,
): {
  readonly text: string
  readonly keyboard: InlineKeyboard
  readonly actions: Record<string, HubAction>
} {
  const actions: Record<string, HubAction> = {}
  const keyboard: InlineKeyboard[number][] = []
  const add = (text: string, agentPreset?: string): void => {
    const action: HubAction = {
      kind: 'new-preset',
      nodeId: status.nodeId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
    const token = actionToken(action)
    actions[token] = action
    keyboard.push([{ text: text.slice(0, 60), callback_data: `act:${token}` }])
  }
  add('Use the host default preset')
  for (const preset of status.presets) add(`🧩 ${preset}`, preset)
  return {
    text: `🆕 New session on ${status.label}\n\n3/3. Choose an agent preset:`,
    keyboard,
    actions,
  }
}

/** Render an outcome edit for the latest copy of an interaction. */
export function renderInteractionOutcome(interaction: StoredInteraction): {
  readonly text: string
  readonly replyMarkup: null
} {
  const original = renderInteractionCard({ ...interaction, currentCopyId: interaction.copyId }).text
  const markerIndex = original.lastIndexOf('[#')
  const head = markerIndex >= 0 ? original.slice(0, markerIndex).trimEnd() : original
  const outcome =
    interaction.outcomeText ??
    (interaction.state === 'expired' ? 'Question expired.' : 'Closed without answer.')
  return { text: `${head}\n\n${outcome}`, replyMarkup: null }
}

/** Check a message thread against the replicated topic table. */
export function topicForThread(state: HubState, threadId: number | undefined) {
  if (threadId === undefined) return undefined
  return Object.values(state.topics).find(
    (topic) => topic.threadId === threadId && topic.state !== 'superseded',
  )
}

/** Whether a reply destination belongs to the given session. */
export function threadMatchesSession(
  state: HubState,
  nodeId: string,
  sessionId: string,
  threadId: number,
): boolean {
  return state.topics[topicKey(nodeId, sessionId)]?.threadId === threadId
}
