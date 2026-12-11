/**
 * Manual acceptance fixture for the workspace session coordinator. Installed
 * only in the throwaway profile built by `scripts/manual/accept-session-coordinator.mjs`;
 * it is not shipped and not part of `pnpm test`.
 *
 * Two roles share one plugin:
 *
 * - It registers a scripted `local-test` LLM route. Ordinary steps answer with
 *   one text block; the coordinator's step that sees the acceptance constraint
 *   answers with a real `coordinator` tool call (`action: decide`), so the live
 *   agent loop, the registered tool, and the plugin's decision path all run.
 *   Every request's model-visible messages are appended to `DSH_ACCEPT_MODEL_LOG`.
 * - `DSH_ACCEPT_SCENARIO` runs one controlled session operation through the
 *   live Cordis services and writes a JSON report to `DSH_ACCEPT_REPORT`.
 *
 * Scenarios: `boot`, `escalate` (first Host), `restart` (second Host over the
 * same throwaway home).
 */
import { appendFileSync, writeFileSync } from 'node:fs'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-accept-session-coordinator'
export const inject = ['agentDefaultModel', 'agents', 'llm', 'sessions', 'tools']

const scenario = process.env.DSH_ACCEPT_SCENARIO ?? 'boot'
const rootId = process.env.DSH_ACCEPT_SESSION_ID ?? 'session-accept-coordinator-a'
const peerId = process.env.DSH_ACCEPT_PEER_ID ?? 'session-accept-coordinator-b'
const constraintText =
  process.env.DSH_ACCEPT_CONSTRAINT ??
  'USER CONSTRAINT: publish outcome "the acceptance lease stays with the asking root" and keep working.'
const reportPath = process.env.DSH_ACCEPT_REPORT
const modelLog = process.env.DSH_ACCEPT_MODEL_LOG
const QUESTION = 'May the acceptance root take the shared acceptance resource for this turn?'
const RESTART_QUESTION = 'After the Host restart, does the recorded acceptance lease still stand?'
const RESOURCE = 'acceptance-resource'

let mainRequests = 0
const state = {
  coordinatorId: undefined,
  topicId: undefined,
  decisionArgs: undefined,
  decidedTopics: new Set(),
}

function logModel(entry) {
  if (modelLog === undefined) return
  appendFileSync(modelLog, `${JSON.stringify(entry)}\n`)
}

/** The model-visible text of one request message, whatever its content form. */
function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter((text) => text !== '')
    .join('\n')
}

function requestMessages(options) {
  return (options.messages ?? []).map((message) => ({
    role: typeof message.role === 'string' ? message.role : '?',
    text: messageText(message),
  }))
}

function combinedText(messages) {
  return messages.map((message) => message.text).join('\n')
}

/** The topic id named in the coordinator notice or board text. */
function topicIdOf(text) {
  return /topic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.exec(text)?.[0]
}

/** The asking root named in the coordinator notice or board text. */
function askerOf(text) {
  return /from (session-[^\s:]+)/u.exec(text)?.[1]
}

/** The quoted outcome the user constraint asked the coordinator to publish. */
function outcomeOf(text) {
  return /publish outcome "([^"]+)"/u.exec(text)?.[1]
}

class ScriptedAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Session coordinator acceptance' }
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
    })
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options) => this.stream(options),
    }
  }

  async *stream(options) {
    if (options.purpose === 'session-title') {
      const text = 'Session coordinator acceptance'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    mainRequests += 1
    const messages = requestMessages(options)
    const text = combinedText(messages)
    const sessionId = options.sessionId ?? null
    logModel({
      type: 'request',
      scenario,
      mainRequest: mainRequests,
      sessionId,
      purpose: options.purpose ?? null,
      messages,
    })
    const coordinator = sessionId === state.coordinatorId
    const topicId = topicIdOf(text)
    if (
      coordinator &&
      topicId !== undefined &&
      !state.decidedTopics.has(topicId) &&
      text.includes(constraintText)
    ) {
      const holder = askerOf(text)
      const outcome = outcomeOf(text) ?? 'The coordinator recorded the constraint.'
      const args = {
        action: 'decide',
        topicId,
        ...(holder === undefined ? {} : { holder }),
        outcome,
      }
      state.decidedTopics.add(topicId)
      logModel({
        type: 'decision',
        scenario,
        mainRequest: mainRequests,
        sessionId,
        topicId,
        ...(holder === undefined ? {} : { holder }),
        outcome,
        constraintSeen: true,
      })
      state.decisionArgs = args
      const callId = `accept-call-${String(mainRequests)}`
      const argumentsText = JSON.stringify(args)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield {
        type: 'tool-call-delta',
        index: 0,
        id: callId,
        name: 'coordinator',
        argumentsDelta: argumentsText,
      }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: callId, name: 'coordinator', arguments: argumentsText },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const reply = coordinator
      ? 'The coordinator reads the board and continues autonomously.'
      : `acceptance step ${String(mainRequests)}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function turnEnd(ctx, id) {
  const done = Promise.withResolvers()
  const dispose = ctx.on('session/event', (session, event) => {
    if (session.header.id !== id || event.type !== 'turn/end') return
    dispose()
    done.resolve(event.data.reason)
  })
  done.promise.catch(() => {})
  return done.promise
}

function userMessage(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function selection(ctx) {
  return ctx.agentDefaultModel.currentSelection()
}

function setup() {
  return (agentCtx) => {
    installModelSelection(agentCtx)
  }
}

async function createAgent(ctx, id) {
  const { agent } = await ctx.agents.create({
    sessionId: id,
    meta: { cwd: process.cwd() },
    agentOptions: { ...selection(ctx) },
    setup: setup(),
  })
  await agent.whenIdle()
  return agent
}

async function resumeAgent(ctx, id) {
  const { agent } = await ctx.agents.resume({
    resumeSessionId: id,
    agentOptions: { ...selection(ctx) },
    setup: setup(),
  })
  await agent.whenIdle()
  return agent
}

async function drive(ctx, agent, text) {
  const ended = turnEnd(ctx, agent.session.id)
  agent.followup(userMessage(text))
  await ended
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
}

async function waitForAgent(ctx, id) {
  const deadline = Date.now() + 30_000
  for (;;) {
    const agent = ctx.agents.get(id)
    if (agent !== undefined) return agent
    if (Date.now() >= deadline) throw new Error(`agent ${id} did not become live`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** The coordinator plugin opens its board asynchronously before it registers the tool. */
async function waitForTool(ctx, name) {
  const deadline = Date.now() + 30_000
  for (;;) {
    const schemas = ctx.tools.schemas?.() ?? []
    if (schemas.some((schema) => schema.name === name)) return
    if (Date.now() >= deadline) {
      throw new Error(
        `the ${name} tool was not registered; available tools: ${schemas
          .map((schema) => schema.name)
          .join(', ')}; diagnosis: ${JSON.stringify(await diagnosis(ctx))}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** Boot facts for a missing coordinator tool: loader entries, services, and the board error. */
async function diagnosis(ctx) {
  return {
    entries: loaderEntries(ctx),
    services: requiredServices(ctx),
    boardProbe: await probeBoard(ctx),
  }
}

function loaderEntries(ctx) {
  const entries = []
  for (const entry of ctx.loader?.entries?.() ?? []) {
    const options = entry.options ?? {}
    if (!String(options.name ?? '').includes('coordinator')) continue
    entries.push({
      id: options.id,
      name: options.name,
      disabled: entry.disabled,
      state: entry.fiber?.state,
      error: entry.fiber?.error?.message,
    })
  }
  return entries
}

function requiredServices(ctx) {
  const required = {
    agents: ['get', 'list', 'create', 'resume', 'turnBoundaryOf'],
    agentDefaultModel: ['currentSelection'],
    subagents: ['rootOf'],
    workingDirectory: ['get'],
    workspaceRegistry: ['pinSession'],
    sessionTitle: ['rename'],
    tokenMeter: ['contextPressure'],
    storageDomain: ['open'],
    tools: ['register'],
  }
  return Object.entries(required).map(([service, members]) => {
    const value = ctx.get(service)
    return {
      service,
      present: value !== undefined,
      missing: members.filter((member) => typeof value?.[member] !== 'function'),
    }
  })
}

/** Open the coordinator board exactly as the plugin does, to expose a thrown error. */
async function probeBoard(ctx) {
  const boardModule = await import(
    new URL(
      '../@dsh-studio/setup/node_modules/@dsh-studio/plugin-coordinator/lib/board.js',
      import.meta.url,
    ).href
  )
  const profile = ctx.get('profileContext')
  const hostId =
    typeof profile?.name === 'string' && profile.name.trim() !== ''
      ? profile.name.trim()
      : 'default'
  const domainName = boardModule.boardDomainName(hostId)
  try {
    const board = await boardModule.Board.open(ctx.get('storageDomain'), hostId)
    await board.close()
    return { ok: true, hostId, domainName }
  } catch (error) {
    return {
      ok: false,
      hostId,
      domainName,
      profileName: profile?.name ?? null,
      envProfile: process.env.DSH_PROFILE ?? null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Run one real tool call through the Host executor with the given owner. */
async function executeTool(ctx, agent, name, args) {
  const batch = await ctx.tools.execute({
    calls: [
      {
        type: 'tool-call',
        id: `accept-${name}-${String(Date.now())}`,
        name,
        arguments: JSON.stringify(args),
      },
    ],
    signal: AbortSignal.timeout(120_000),
    agent,
  })
  const first = batch.results[0]
  if (first === undefined) throw new Error(`the ${name} tool returned no result`)
  const result = first.result
  const text = (result.content ?? [])
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter((part) => part !== '')
    .join('\n')
  if (result.isError === true) {
    throw new Error(`${name} failed: ${text || result.error?.message || 'unknown error'}`)
  }
  return text
}

function coordinatorIdOf(text) {
  return /coordinator Session (session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/u.exec(
    text,
  )?.[1]
}

async function flushAll(ctx, agents) {
  for (const agent of agents) {
    if (agent !== undefined) await ctx.sessions.flush(agent.session)
  }
}

async function run(ctx) {
  if (scenario === 'boot') return
  await waitForTool(ctx, 'coordinator')
  const reopen = scenario === 'restart' ? resumeAgent : createAgent
  const a = await reopen(ctx, rootId)
  const b = await reopen(ctx, peerId)
  if (scenario === 'escalate') {
    const escalation = await executeTool(ctx, a, 'coordinator', {
      action: 'escalate',
      question: QUESTION,
      resource: RESOURCE,
    })
    const coordinatorId = coordinatorIdOf(escalation)
    const topicId = topicIdOf(escalation)
    if (coordinatorId === undefined || topicId === undefined) {
      throw new Error(`escalation did not name a coordinator and topic: ${escalation}`)
    }
    state.coordinatorId = coordinatorId
    state.topicId = topicId
    const coordinator = await waitForAgent(ctx, coordinatorId)
    // The user's own chat message, queued while the coordinator may still be
    // reading the topic notice: the next turn includes both.
    await drive(ctx, coordinator, constraintText)
    await coordinator.whenIdle()
    await a.whenIdle()
    await b.whenIdle()
    await flushAll(ctx, [a, b, coordinator])
    report.coordinatorId = coordinatorId
    report.topicId = topicId
    report.escalation = escalation
    report.decisionArgs = state.decisionArgs ?? null
    report.constraint = constraintText
    return
  }
  if (scenario === 'restart') {
    const escalation = await executeTool(ctx, a, 'coordinator', {
      action: 'escalate',
      question: RESTART_QUESTION,
    })
    const coordinatorId = coordinatorIdOf(escalation)
    const topicId = topicIdOf(escalation)
    if (coordinatorId === undefined || topicId === undefined) {
      throw new Error(`restart escalation did not name a coordinator and topic: ${escalation}`)
    }
    const coordinator = await waitForAgent(ctx, coordinatorId)
    await coordinator.whenIdle()
    await a.whenIdle()
    await b.whenIdle()
    await flushAll(ctx, [a, b, coordinator])
    report.coordinatorId = coordinatorId
    report.topicId = topicId
    report.escalation = escalation
    return
  }
  throw new Error(`unknown DSH_ACCEPT_SCENARIO ${JSON.stringify(scenario)}`)
}

const report = { scenario, sessionId: rootId, peerId, ok: false }

export function apply(ctx) {
  ctx.llm.registerAdapter(['local-test'], new ScriptedAdapter())
  const ready = ctx.get('appReady')
  const exit = ctx.get('appExit')
  if (exit === undefined) throw new Error('session coordinator acceptance: appExit is unavailable')
  const finish = (code) => void exit(code)
  const runScenario = async () => {
    try {
      await run(ctx)
      report.ok = true
      if (reportPath !== undefined)
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
      finish(0)
    } catch (error) {
      report.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
      if (reportPath !== undefined)
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
      process.stderr.write(`dsh-accept-session-coordinator: ${report.error}\n`)
      finish(1)
    }
  }
  if (ready === undefined) void runScenario()
  else ready.onReady(() => void runScenario())
}
