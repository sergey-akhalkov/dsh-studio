/**
 * Manual acceptance fixture for the session retrospective. Installed only in
 * the throwaway profile built by `scripts/manual/accept-session-retro.mjs`; it
 * is not shipped and not part of `pnpm test`.
 *
 * One role: on boot it creates one real root Session in the fixture workspace,
 * drives one owner turn through the scripted `local-test` model, flushes the
 * session, then exercises the installed plugin exactly as a session would:
 *
 * - `ctx.skills.list`/`get` must expose the installed `session-retro` skill with
 *   its provider, rank, and the DeepSeek Harness adapter note;
 * - `session_retro_evidence` must run through the real Host tool executor and
 *   the real `sessionQuery` service over the persisted session;
 * - the tool must store this window's positions privately under
 *   `.dsh/session-retro/` in the workspace and render only the bounded digest.
 *
 * The report is written to `DSH_ACCEPT_REPORT`; a non-zero exit makes the Host
 * process fail so the driver never reads a partial report.
 */
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-accept-session-retro'
export const inject = ['agentDefaultModel', 'agents', 'llm', 'sessions', 'skills', 'tools']

const scenario = process.env.DSH_ACCEPT_SCENARIO ?? 'boot'
const reportPath = process.env.DSH_ACCEPT_REPORT
const prompt =
  process.env.DSH_ACCEPT_PROMPT ??
  'Acceptance owner feedback: the fixture panel renders a blank range cell when no runtime window is declared.'
const report = { scenario, ok: false }

class ScriptedAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Session retrospective acceptance' }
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
    const text =
      options.purpose === 'session-title' ? 'Session retrospective acceptance' : 'acceptance step'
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

function setup() {
  return (agentCtx) => {
    installModelSelection(agentCtx)
  }
}

function selection(ctx) {
  return ctx.agentDefaultModel.currentSelection()
}

async function createAgent(ctx) {
  const { agent } = await ctx.agents.create({
    meta: { cwd: process.cwd() },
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

/** Run one real Host tool call through the executor, as the model would. */
async function executeTool(ctx, agent, toolName, args) {
  const batch = await ctx.tools.execute({
    calls: [
      {
        type: 'tool-call',
        id: `accept-${toolName}-${String(Date.now())}`,
        name: toolName,
        arguments: JSON.stringify(args),
      },
    ],
    signal: AbortSignal.timeout(120_000),
    agent,
  })
  const first = batch.results[0]
  if (first === undefined) throw new Error(`the ${toolName} tool returned no result`)
  const result = first.result
  const text = (result.content ?? [])
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter((part) => part !== '')
    .join('\n')
  if (result.isError === true) {
    throw new Error(`${toolName} failed: ${text || result.error?.message || 'unknown error'}`)
  }
  return { text, value: result.value }
}

function positionsFiles(root) {
  try {
    return readdirSync(join(root, '.dsh', 'session-retro')).filter(
      (entry) => entry.startsWith('positions-') && entry.endsWith('.json'),
    )
  } catch {
    return []
  }
}

function summaryOf(candidate) {
  return {
    name: candidate.name,
    provider: candidate.provider,
    source: candidate.source,
    rank: candidate.rank,
    invocation: candidate.invocation ?? null,
  }
}

async function run(ctx) {
  if (scenario !== 'boot')
    throw new Error(`unknown DSH_ACCEPT_SCENARIO ${JSON.stringify(scenario)}`)
  const agent = await createAgent(ctx)
  report.sessionId = agent.session.id
  await drive(ctx, agent, prompt)

  const cwd = process.cwd()
  const catalog = await ctx.skills.list({ cwd })
  const summary = catalog.find((entry) => entry.name === 'session-retro')
  report.catalog = catalog
    .filter((entry) => entry.name === 'session-retro')
    .map((entry) => summaryOf(entry))
  if (summary === undefined)
    throw new Error('the installed session-retro skill is not in the catalog')
  const definition = await ctx.skills.get('session-retro', { cwd })
  report.skill = {
    ...summaryOf(summary),
    contentStartsWithFrontmatter:
      definition?.content.startsWith('---\nname: session-retro') === true,
    contentIncludesHeading: definition?.content.includes('# Session retrospective') === true,
    hasAdapterNote:
      definition?.content.includes('DeepSeek Harness adapter') === true &&
      definition?.content.includes('scripts/session-retro.ts') === true,
  }

  const schemas = ctx.tools.schemas?.() ?? []
  report.evidenceToolRegistered = schemas.some((schema) => schema.name === 'session_retro_evidence')

  const until = new Date(Date.now() + 60_000).toISOString()
  const executed = await executeTool(ctx, agent, 'session_retro_evidence', { until })
  const digest = JSON.parse(executed.text)
  report.digest = digest
  report.digestBytes = Buffer.byteLength(executed.text, 'utf8')
  report.ownerInDigest = (digest.ownerFeedback ?? []).some((entry) =>
    String(entry.text).includes('Acceptance owner feedback'),
  )
  report.sessionIdLeaked = executed.text.includes(agent.session.id)
  report.positions = positionsFiles(cwd)
  report.ok = true
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['local-test'], new ScriptedAdapter())
  const ready = ctx.get('appReady')
  const exit = ctx.get('appExit')
  if (exit === undefined) throw new Error('session-retro acceptance: appExit is unavailable')
  const finish = (code) => void exit(code)
  const runScenario = async () => {
    try {
      await run(ctx)
      if (reportPath !== undefined)
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
      finish(0)
    } catch (error) {
      report.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
      if (reportPath !== undefined)
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
      process.stderr.write(`dsh-accept-session-retro: ${report.error}\n`)
      finish(1)
    }
  }
  if (ready === undefined) void runScenario()
  else ready.onReady(() => void runScenario())
}
