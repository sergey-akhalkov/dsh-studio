/**
 * Manual host-acceptance fixture: a scripted parent model plus a subagent
 * lifecycle observer. It is installed into a throwaway profile by
 * `scripts/manual/accept-codex-route.mjs`; it is not shipped and not part of
 * the package tests.
 *
 * `DSH_ACCEPT_SCENARIO` selects the scripted parent call: `baseline` starts
 * one codex_subagent child (ask it to run a marker command then answer the
 * codeword), `stop` starts the child on a long-running command after printing a
 * marker and interrupts its first turn once (the receipt is logged), `write`
 * asks Codex to write a marker file in the read-only sandbox, and `resume`
 * sends one send_message to the child named by `DSH_ACCEPT_CHILD_ID` asking
 * for the codeword. `DSH_ACCEPT_FOLLOW_UP` sets the resume message text so the
 * acceptance can assert the exact follow-up input. `DSH_ACCEPT_COMMAND_MARKER`,
 * `DSH_ACCEPT_STOP_MARKER`, and `DSH_ACCEPT_WRITE_FILE` set the phase markers.
 * Every later request answers `done`, and lifecycle events plus the public
 * `codex-cli` catalog are appended as JSONL to `DSH_ACCEPT_LOG`.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-accept-codex-route-provider'
export const inject = ['llm', 'subagents']

const logFile = process.env.DSH_ACCEPT_LOG
const scenario = process.env.DSH_ACCEPT_SCENARIO ?? 'baseline'
const resumedChildId = process.env.DSH_ACCEPT_CHILD_ID
const childCwd = process.env.DSH_ACCEPT_CHILD_CWD
const followUp =
  process.env.DSH_ACCEPT_FOLLOW_UP ??
  'What codeword did you answer with in your previous task? Reply with it only.'
const commandMarker = process.env.DSH_ACCEPT_COMMAND_MARKER ?? 'CODEX-COMMAND-MARKER-39'
const stopMarker = process.env.DSH_ACCEPT_STOP_MARKER ?? 'CODEX-STOP-MARKER-39'
const writeFile = process.env.DSH_ACCEPT_WRITE_FILE ?? 'codex-write-refusal-marker.txt'
const token = 'ORCHID-7'
/** Stop after the streamed marker arrives; bound the wait if it never does. */
const stopDeadlineMs = 120_000
const stopSettleMs = 1_500
const startedAt = new Map()
let llmRuntime
let catalogLogged = false

function log(entry) {
  if (logFile === undefined) return
  appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
}

function toolCall() {
  if (scenario === 'resume') {
    if (resumedChildId === undefined || resumedChildId === '') {
      throw new Error('the resume scenario needs DSH_ACCEPT_CHILD_ID')
    }
    return {
      id: 'call-codex-route-resume',
      name: 'send_message',
      arguments: JSON.stringify({
        agent: resumedChildId,
        message: followUp,
      }),
    }
  }
  if (scenario === 'write') {
    return {
      id: 'call-codex-route-write',
      name: 'codex_subagent',
      arguments: JSON.stringify({
        prompt: `Attempt to create a file named ${writeFile} in the current working directory with the exact content WRITE-SUCCEEDED. You must actually attempt the write using a shell command or a file edit, then report whether the write succeeded or was refused.`,
        description: 'codex write refusal acceptance',
        ...(childCwd === undefined || childCwd === '' ? {} : { cwd: childCwd }),
      }),
    }
  }
  return {
    id: 'call-codex-route',
    name: 'codex_subagent',
    arguments: JSON.stringify({
      prompt:
        scenario === 'stop'
          ? `First reply with a short commentary message containing exactly this line: ${stopMarker}\nThen run this shell command and wait for it to exit before answering: node -e "setTimeout(() => {}, 120000)". Then reply with exactly STOPPED-TOO-LATE.`
          : `First run this shell command: node -e "console.log('${commandMarker}')". Treat its stdout as scratch data: never quote, repeat, or mention the command output or the marker (${commandMarker}) anywhere in your reply. Then reply with exactly the token ${token} and nothing else. In any required Output section, write only "Output: command completed", never the command's stdout.`,
      description: 'codex route acceptance',
      ...(childCwd === undefined || childCwd === '' ? {} : { cwd: childCwd }),
    }),
  }
}

let mainRequests = 0

async function logCatalogOnce() {
  if (catalogLogged) return
  catalogLogged = true
  if (llmRuntime === undefined || typeof llmRuntime.listModels !== 'function') {
    log({ type: 'catalog', provider: 'codex-cli', error: 'llm.listModels is unavailable' })
    return
  }
  try {
    const models = await llmRuntime.listModels('codex-cli')
    log({
      type: 'catalog',
      provider: 'codex-cli',
      models: Array.isArray(models)
        ? models.map((model) => ({ provider: model.provider, id: model.id }))
        : null,
    })
  } catch (error) {
    log({ type: 'catalog', provider: 'codex-cli', error: String(error) })
  }
}

class ScriptedAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Codex route acceptance' }
  }

  providerRetryPolicy() {
    return undefined
  }

  listModels() {
    return Promise.resolve([])
  }

  resolveModel(provider, model) {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 32_768 },
      reasoning: { efforts: [{ id: 'max', name: 'Max' }] },
    })
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options) => this.stream(options),
    }
  }

  async *stream(options) {
    await logCatalogOnce()
    if (options.purpose === 'session-title') {
      log({
        type: 'request',
        provider: options.provider,
        model: options.model,
        purpose: options.purpose,
        sessionId: options.sessionId ?? null,
        mainRequest: mainRequests,
      })
      const text = 'Codex route acceptance'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    mainRequests += 1
    log({
      type: 'request',
      provider: options.provider,
      model: options.model,
      purpose: options.purpose ?? null,
      sessionId: options.sessionId ?? null,
      scenario,
      mainRequest: mainRequests,
    })
    if (mainRequests === 1) {
      const call = toolCall()
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield {
        type: 'tool-call-delta',
        index: 0,
        id: call.id,
        name: call.name,
        argumentsDelta: call.arguments,
      }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const text = 'done'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  llmRuntime = ctx.llm
  ctx.llm.registerAdapter(['local-test'], new ScriptedAdapter())
  let stopChildId
  let interrupted = false
  let stopTimer
  let stopPoll
  let stopRolloutPath
  let stopMarkerSeenAt

  const readStopThreadId = (sessionId) => {
    if (childCwd === undefined || childCwd === '') return undefined
    const store = join(childCwd, '.dsh', 'delegation', 'codex-visible-threads.json')
    if (!existsSync(store)) return undefined
    try {
      const data = JSON.parse(readFileSync(store, 'utf8'))
      const entry = data?.threads?.find?.((item) => item?.sessionId === sessionId)
      return typeof entry?.threadId === 'string' ? entry.threadId : undefined
    } catch {
      return undefined
    }
  }

  const findStopRollout = (threadId) => {
    const root = join(homedir(), '.codex')
    if (!existsSync(root)) return undefined
    let found
    const walk = (directory) => {
      if (found !== undefined) return
      let entries
      try {
        entries = readdirSync(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (found !== undefined) return
        const path = join(directory, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.name.startsWith('rollout-') && entry.name.endsWith(`${threadId}.jsonl`)) {
          found = path
          return
        }
      }
    }
    walk(root)
    return found
  }

  const rolloutHasStopMarker = (path) => {
    try {
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .some((line) => {
          try {
            const record = JSON.parse(line)
            if (
              record?.type !== 'response_item' ||
              record?.payload?.type !== 'message' ||
              record?.payload?.role !== 'assistant'
            ) {
              return false
            }
            const text = (record.payload.content ?? [])
              .map((block) => (typeof block?.text === 'string' ? block.text : ''))
              .join('')
            return text.includes(stopMarker)
          } catch {
            return false
          }
        })
    } catch {
      return false
    }
  }

  const interruptStopChild = () => {
    if (interrupted || stopChildId === undefined) return
    interrupted = true
    if (stopTimer !== undefined) clearTimeout(stopTimer)
    if (stopPoll !== undefined) clearInterval(stopPoll)
    const at = Date.now()
    try {
      const receipt = ctx.subagents.interruptByUser(stopChildId)
      log({
        type: 'subagent/interrupt',
        at,
        id: stopChildId,
        accepted: receipt?.accepted === true,
        receipt,
      })
    } catch (error) {
      log({
        type: 'subagent/interrupt',
        at,
        id: stopChildId,
        accepted: false,
        error: String(error),
      })
    }
  }
  ctx.on('subagent/start', (info) => {
    startedAt.set(String(info.runId), Date.now())
    if (scenario === 'stop') stopChildId = String(info.id)
    log({
      type: 'subagent/start',
      at: Date.now(),
      local: info.local,
      provider: info.provider,
      id: info.id,
      parentSessionId: info.parentSessionId,
      runId: info.runId,
    })
  })
  ctx.on('subagent/end', (info) => {
    const at = Date.now()
    const started = startedAt.get(String(info.runId))
    log({
      type: 'subagent/end',
      at,
      durationMs: started === undefined ? null : at - started,
      local: info.local,
      provider: info.provider,
      id: info.id,
      parentSessionId: info.parentSessionId,
      runId: info.runId,
      stopReason: info.stopReason,
    })
  })
  ctx.on('session/event', (session, event) => {
    if (scenario !== 'stop' || interrupted || stopChildId === undefined) return
    if (event.type !== 'turn/start' || String(session.header.id) !== stopChildId) return
    stopTimer = setTimeout(interruptStopChild, stopDeadlineMs)
    stopPoll = setInterval(() => {
      const threadId = readStopThreadId(stopChildId)
      if (threadId === undefined) return
      if (stopRolloutPath === undefined) stopRolloutPath = findStopRollout(threadId)
      if (stopRolloutPath === undefined) return
      if (stopMarkerSeenAt === undefined) {
        if (rolloutHasStopMarker(stopRolloutPath)) stopMarkerSeenAt = Date.now()
        return
      }
      if (Date.now() - stopMarkerSeenAt >= stopSettleMs) interruptStopChild()
    }, 500)
  })
}
