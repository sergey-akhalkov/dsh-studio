/**
 * Manual acceptance fixture for the shipped Agent teamwork default. Installed
 * only in the throwaway profile built by `scripts/manual/accept-agent-teamwork.mjs`;
 * it is not shipped and not part of `pnpm test`.
 *
 * Two roles share one plugin:
 *
 * - It registers a scripted `local-test` LLM route that answers every main
 *   model request with one text block and a normal stop, so each requested
 *   prompt produces exactly one model step.
 * - `DSH_ACCEPT_SCENARIO` runs one controlled session operation through the
 *   live Cordis services and writes a JSON report to `DSH_ACCEPT_REPORT`.
 *   The driver script reads that report plus the session JSONL afterwards.
 *
 * Scenarios: `boot`, `create`, `create-prompt`, `create-toggle-off`,
 * `resume-prompt`, `fork`, `replay-prompt`, `inheritance`.
 */
import { appendFileSync, writeFileSync } from 'node:fs'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'

export const name = 'dsh-accept-agent-teamwork'
export const inject = [
  'agentDefaultModel',
  'agents',
  'agentTeams',
  'llm',
  'sessionPersistence',
  'sessionQuery',
  'sessions',
  'subagents',
]

const scenario = process.env.DSH_ACCEPT_SCENARIO ?? 'boot'
const sessionId = process.env.DSH_ACCEPT_SESSION_ID ?? 'session-accept-root'
const sourceId = process.env.DSH_ACCEPT_SOURCE_ID
const promptText = process.env.DSH_ACCEPT_PROMPT ?? 'Run one acceptance step.'
const reportPath = process.env.DSH_ACCEPT_REPORT
const modelLog = process.env.DSH_ACCEPT_MODEL_LOG
const gated = process.env.DSH_ACCEPT_GATED === '1'

/** Gate every main model step until the driver releases it (inheritance case). */
const requestWaiters = []
const gates = []

function noteRequestStarted() {
  for (const waiter of requestWaiters.splice(0)) {
    if (mainRequests >= waiter.count) waiter.resolve()
    else requestWaiters.push(waiter)
  }
}

function waitForRequest(count) {
  if (mainRequests >= count) return Promise.resolve()
  return new Promise((resolve) => requestWaiters.push({ count, resolve }))
}

function releaseRequest(count) {
  const release = gates[count - 1]
  if (release === undefined) throw new Error(`model request ${count} has not started`)
  release()
}

function logModel(entry) {
  if (modelLog === undefined) return
  appendFileSync(modelLog, `${JSON.stringify(entry)}\n`)
}

let mainRequests = 0

class ScriptedAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Agent teamwork acceptance' }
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
      const text = 'Agent teamwork acceptance'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    mainRequests += 1
    const gate = Promise.withResolvers()
    gates[mainRequests - 1] = gate.resolve
    noteRequestStarted()
    logModel({
      type: 'request',
      scenario,
      mainRequest: mainRequests,
      provider: options.provider,
      model: options.model,
      purpose: options.purpose ?? null,
      sessionId: options.sessionId ?? null,
    })
    if (gated) await gate.promise
    const text = `acceptance step ${mainRequests}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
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

async function drive(ctx, agent, text) {
  const ended = turnEnd(ctx, agent.session.id)
  agent.followup(userMessage(text))
  await ended
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
}

function selection(ctx) {
  return ctx.agentDefaultModel.currentSelection()
}

function agentOptions(ctx) {
  return { ...selection(ctx) }
}

function setup() {
  return (agentCtx) => {
    installModelSelection(agentCtx)
  }
}

const report = { scenario, sessionId, ok: false }

async function createAgent(ctx) {
  const { agent } = await ctx.agents.create({
    sessionId,
    meta: { cwd: process.cwd() },
    agentOptions: agentOptions(ctx),
    setup: setup(),
  })
  await agent.whenIdle()
  return agent
}

async function resumeAgent(ctx) {
  const { agent } = await ctx.agents.resume({
    resumeSessionId: sessionId,
    agentOptions: agentOptions(ctx),
    setup: setup(),
  })
  await agent.whenIdle()
  return agent
}

async function persistedEvents(ctx, id) {
  using observation = await ctx.sessionQuery.observeSession(id)
  return observation.events
}

async function createFromSeed(ctx, seed, meta) {
  const { agent } = await ctx.agents.create({
    sessionId,
    seed,
    meta: { cwd: process.cwd(), ...meta },
    ...(meta.isSeeded ? { inheritedEventCount: seed.length } : {}),
    agentOptions: agentOptions(ctx),
    setup: setup(),
  })
  await agent.whenIdle()
  return agent
}

async function run(ctx) {
  if (scenario === 'boot') return
  if (scenario === 'create') {
    const agent = await createAgent(ctx)
    report.teamMode = ctx.agentTeams.isEnabled(agent)
    return
  }
  if (scenario === 'create-prompt') {
    const agent = await createAgent(ctx)
    report.teamMode = ctx.agentTeams.isEnabled(agent)
    await drive(ctx, agent, promptText)
    return
  }
  if (scenario === 'create-toggle-off') {
    const agent = await createAgent(ctx)
    await ctx.agentTeams.setEnabled(agent, false)
    await ctx.sessions.flush(agent.session)
    report.teamMode = ctx.agentTeams.isEnabled(agent)
    report.toggledOff = true
    return
  }
  if (scenario === 'resume-prompt') {
    const agent = await resumeAgent(ctx)
    report.teamMode = ctx.agentTeams.isEnabled(agent)
    await drive(ctx, agent, promptText)
    return
  }
  if (scenario === 'fork') {
    if (sourceId === undefined) throw new Error('fork needs DSH_ACCEPT_SOURCE_ID')
    const events = await persistedEvents(ctx, sourceId)
    if (events.length === 0) throw new Error(`source ${sourceId} has no persisted events to fork`)
    const seed = buildForkSeed(events, events.at(-1).seq)
    const agent = await createFromSeed(ctx, seed, { parentSession: sourceId, isSeeded: true })
    await ctx.sessions.flush(agent.session)
    report.teamMode = ctx.agentTeams.isEnabled(agent)
    return
  }
  if (scenario === 'replay-prompt') {
    if (sourceId === undefined) throw new Error('replay-prompt needs DSH_ACCEPT_SOURCE_ID')
    const events = await persistedEvents(ctx, sourceId)
    const agent = await createFromSeed(ctx, [...events], {})
    report.teamMode = ctx.agentTeams.isEnabled(agent)
    await drive(ctx, agent, promptText)
    return
  }
  if (scenario === 'inheritance') {
    if (!gated) throw new Error('inheritance needs DSH_ACCEPT_GATED=1')
    const root = await createAgent(ctx)
    report.teamMode = ctx.agentTeams.isEnabled(root)
    const childId = `${sessionId}-child`
    await ctx.subagents.startActivation({
      provider: 'spawn',
      delivery: 'caller',
      label: 'acceptance descendant',
      childId,
      prompt: [{ type: 'text', text: 'Initial descendant step.' }],
      parent: root,
      signal: new AbortController().signal,
    })
    const child = ctx.agents.get(childId)
    if (child === undefined) throw new Error(`descendant ${childId} did not become live`)
    report.childId = childId
    // The child is never idle between steps: each next message is queued while
    // the previous gated model request is still open, so the same Agent stays live.
    await waitForRequest(1)
    await ctx.agentTeams.setEnabled(root, false)
    await ctx.sessions.flush(root.session)
    report.teamModeAfterOff = ctx.agentTeams.isEnabled(root)
    child.followup(userMessage('Descendant step with Team mode off.'))
    releaseRequest(1)
    await waitForRequest(2)
    await ctx.agentTeams.setEnabled(root, true)
    await ctx.sessions.flush(root.session)
    report.teamModeAfterOn = ctx.agentTeams.isEnabled(root)
    child.followup(userMessage('Descendant step with Team mode on.'))
    releaseRequest(2)
    await waitForRequest(3)
    releaseRequest(3)
    await child.whenIdle()
    // The settlement watcher may dispose the idle child first; its final state
    // is already flushed, so a teardown-time flush failure is not a test failure.
    await ctx.sessions.flush(child.session).catch(() => {})
    return
  }
  throw new Error(`unknown DSH_ACCEPT_SCENARIO ${JSON.stringify(scenario)}`)
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['local-test'], new ScriptedAdapter())
  const ready = ctx.get('appReady')
  const exit = ctx.get('appExit')
  if (exit === undefined) throw new Error('agent teamwork acceptance: appExit is unavailable')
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
      process.stderr.write(`dsh-accept-agent-teamwork: ${report.error}\n`)
      finish(1)
    }
  }
  if (ready === undefined) void runScenario()
  else ready.onReady(() => void runScenario())
}
