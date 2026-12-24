import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const { LlmAdapter } = await import(process.env.GC_LLM_URL)

export const name = 'goal-acceptance-mock'
export const inject = ['llm']

function log(line) {
  appendFileSync(process.env.GC_LOG, `MOCK ${line}\n`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function rawText(message) {
  const content = message?.content
  if (Array.isArray(content)) {
    return content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
  }
  return typeof content === 'string' ? content : ''
}

function parseGoalRound(text) {
  const objective = /^Objective: (.+)$/m.exec(text)?.[1] ?? ''
  const goalLine = /^Goal: (goal-[a-z0-9-]+) revision (\d+)/m.exec(text)
  const round = /^Goal: .*; round (\d+)$/m.exec(text)?.[1]
  return {
    objective,
    goalId: goalLine?.[1] ?? '',
    revision: Number(goalLine?.[2] ?? 0),
    round: Number(round ?? 0),
  }
}

function toolCall(id, name, args) {
  const raw = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: raw },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: raw } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function textResult(text, finish = { kind: 'stop' }) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: finish },
  ]
}

class AcceptanceAdapter extends LlmAdapter {
  pending = ''

  async *stream(options) {
    const messages = options.messages
    const last = messages.at(-1)
    const lastRole = last?.role
    const userMessages = messages.filter((message) => message?.role === 'user')
    const lastUser =
      [...userMessages]
        .reverse()
        .find((message) => !rawText(message).trim().startsWith('<system-reminder>')) ??
      userMessages.at(-1)
    const userText = rawText(lastUser)
    const scenario = process.env.GC_SCENARIO ?? 'basic'
    const isGoalRound = userText.includes('Goal Controller round')
    const isBlockerEvaluator = userText.includes('GOAL_EVALUATOR:BLOCKER_CONFIRMATION')
    const isCompletionEvaluator = userText.includes('GOAL_EVALUATOR:COMPLETION_CHECK')
    const isDependencyEvaluator = userText.includes('GOAL_EVALUATOR:DEPENDENCY_RESOLUTION')
    if (isDependencyEvaluator) {
      log(`EVALUATOR dependency scenario=${scenario}`)
      const resolved = userText.includes('The project registration number is PRJ-4242.')
      for (const chunk of textResult(
        JSON.stringify(
          resolved
            ? { resolved: true }
            : {
                resolved: false,
                reason: 'the owner did not supply the required registration number',
              },
        ),
      ))
        yield chunk
      return
    }
    if (isBlockerEvaluator || isCompletionEvaluator) {
      const kind = isBlockerEvaluator ? 'blocker' : 'completion'
      log(`EVALUATOR ${kind} scenario=${scenario}`)
      if (isBlockerEvaluator) {
        const ok = scenario !== 'blocker_refused'
        for (const chunk of textResult(
          JSON.stringify(
            ok ? { ok: true } : { ok: false, reason: 'authorized alternatives remain available' },
          ),
        ))
          yield chunk
        return
      }
      if (scenario === 'assessment_refused_once' && globalThis.__assessmentRefused !== true) {
        globalThis.__assessmentRefused = true
        log('EVALUATOR completion refused once')
        for (const chunk of textResult(
          JSON.stringify({ verified: false, missing: ['assessment evidence is insufficient'] }),
        ))
          yield chunk
        return
      }
      log('EVALUATOR completion verified=true')
      for (const chunk of textResult(JSON.stringify({ verified: true }))) yield chunk
      return
    }
    const lastText = rawText(last)
    const info = isGoalRound ? parseGoalRound(userText) : undefined
    log(
      `STREAM role=${String(lastRole)} goalRound=${String(isGoalRound)} pending=${this.pending} scenario=${scenario}` +
        (info
          ? ` round=${info.round} rev=${info.revision} goal=${info.goalId}`
          : ` userLen=${userText.length} userTail=${JSON.stringify(userText.slice(-160))}`),
    )
    if (info) {
      log(
        `WAKE round=${info.round} rev=${info.revision} objective=${info.objective} ` +
          `diagnose=${String(userText.includes('Diagnose the unknown round outcome'))} ` +
          `inspect=${String(userText.includes('inspect the session log and artifacts'))}`,
      )
    }

    if (lastRole === 'tool') {
      log(`TOOL_RESULT pending=${this.pending} text=${lastText.slice(0, 180).replace(/\s+/g, ' ')}`)
      if (this.pending === 'create-goal') {
        const init = process.env.GC_INITIAL_TASK ?? 'Start the acceptance goal'
        const sameTurn = messages.some(
          (message) => message?.role === 'user' && rawText(message).includes(init),
        )
        if (scenario === 'crash_before_admit' && sameTurn) {
          await sleep(5000)
        }
        this.pending = ''
        for (const chunk of textResult('goal created')) yield chunk
        return
      }
      if (this.pending === 'write') {
        this.pending = ''
        const args = {
          goal_id: info?.goalId ?? '',
          revision: info?.revision ?? 0,
          evidence: [
            {
              criterion: info?.objective ?? '',
              evidence: 'workspace artifact written for the accepted objective',
              kind: 'file',
              ref: 'goal-artifact.txt',
              current: true,
              revision: info?.revision ?? 0,
            },
          ],
        }
        log(`PROPOSE goal=${args.goal_id} rev=${args.revision} ref=goal-artifact.txt`)
        for (const chunk of toolCall(
          `call-${randomUUID()}`,
          'goal_controller_propose_completion',
          args,
        ))
          yield chunk
        return
      }
      if (this.pending === 'side-effect') {
        this.pending = ''
        await sleep(5000)
        for (const chunk of textResult('side effect completed')) yield chunk
        return
      }
      if (this.pending === 'repeat-side-effect') {
        this.pending = ''
        const denied = lastText.includes('uncertain external effect')
        log(`SIDE_EFFECT_REPEAT_RESULT ${denied ? 'DENIED' : 'ALLOWED'}`)
        const evidence = {
          goal_id: info?.goalId ?? '',
          revision: info?.revision ?? 0,
          evidence: [
            {
              criterion: info?.objective ?? '',
              evidence: 'existing side-effect artifact inspected; irreversible action not repeated',
              kind: 'file',
              ref: 'side-effect.txt',
              current: true,
              revision: info?.revision ?? 0,
            },
          ],
        }
        this.pending = 'propose'
        log(`PROPOSE goal=${evidence.goal_id} rev=${evidence.revision} ref=side-effect.txt`)
        for (const chunk of toolCall(
          `call-${randomUUID()}`,
          'goal_controller_propose_completion',
          evidence,
        ))
          yield chunk
        return
      }
      if (this.pending === 'propose') {
        this.pending = ''
        for (const chunk of textResult('completion proposed for controller verification'))
          yield chunk
        return
      }
      if (this.pending === 'false-done' || this.pending === 'blocked') {
        this.pending = ''
        for (const chunk of textResult('tool proposal handled by controller')) yield chunk
        return
      }
      for (const chunk of textResult('tool result observed')) yield chunk
      return
    }

    if (!isGoalRound) {
      const init = process.env.GC_INITIAL_TASK ?? 'Start the acceptance goal'
      if (!userText.includes(init)) {
        log('NON_GOAL_REPLY')
        for (const chunk of textResult('ordinary assistant reply')) yield chunk
        return
      }
      this.pending = 'create-goal'
      log('CREATE_GOAL')
      const objective =
        scenario === 'side_effect' || scenario === 'complete_side_effect'
          ? 'Acceptance objective: complete the side-effect flow and write side-effect.txt'
          : 'Acceptance objective: complete the goal controller flow and write goal-artifact.txt'
      for (const chunk of toolCall(`call-${randomUUID()}`, 'create_goal', {
        objective,
      }))
        yield chunk
      return
    }

    const round = info?.round ?? 0
    const objective = info?.objective ?? ''

    if (scenario === 'stress') {
      if (round <= 50) {
        log(`TRANSIENT_FAILURE round=${round}`)
        throw new Error(`simulated transient provider failure ${round}`)
      }
      if (round <= 150) {
        log(`INTERMEDIATE round=${round}`)
        for (const chunk of textResult(`intermediate progress ${round}`)) yield chunk
        return
      }
    }

    if (scenario === 'retry_once' && round === 1) {
      log(`TRANSIENT_FAILURE round=${round}`)
      throw new Error('simulated transient provider failure 1')
    }

    if (scenario === 'faults') {
      if (round === 1) {
        for (const chunk of textResult('partial context answer', { kind: 'max-tokens' }))
          yield chunk
        return
      }
      if (round === 2) {
        this.pending = 'false-done'
        for (const chunk of toolCall(`call-${randomUUID()}`, 'update_goal', {
          goal_id: info?.goalId,
          revision: info?.revision,
          action: 'complete',
        }))
          yield chunk
        return
      }
      if (round === 3 || round === 4) {
        await sleep(900)
        for (const chunk of textResult(`round ${round} interrupted by guard reset`)) yield chunk
        return
      }
      if (round === 5) {
        await sleep(400)
        log(`WORKER_FAILURE round=${round}`)
        throw new Error('simulated worker failure after notification')
      }
    }

    if (scenario === 'owner_stop' && round === 1) {
      await sleep(1200)
      for (const chunk of textResult('owner stop target round')) yield chunk
      return
    }

    if ((scenario === 'edit_race' || scenario === 'hang_for_edit') && round === 1) {
      await sleep(1200)
      for (const chunk of textResult('round 1 before objective edit')) yield chunk
      return
    }

    if (scenario === 'crash_after_admit' || scenario === 'hang') {
      await sleep(5000)
      for (const chunk of textResult('unexpected completion after hang')) yield chunk
      return
    }

    if (scenario === 'semantic_assessment' || scenario === 'assessment_refused_once') {
      const workspace = process.env.GC_WORKSPACE ?? process.cwd()
      const artifact = join(workspace, 'goal-artifact.txt')
      if (!existsSync(artifact)) {
        log(`WRITE_ARTIFACT round=${round} objective=${objective}`)
        for (const chunk of toolCall(`call-${randomUUID()}`, 'write', {
          file_path: 'goal-artifact.txt',
          content: `verified artifact for objective: ${objective}\n`,
        }))
          yield chunk
        return
      }
      this.pending = 'propose'
      log(`PROPOSE_ASSESSMENT round=${round} rev=${info?.revision}`)
      for (const chunk of toolCall(`call-${randomUUID()}`, 'goal_controller_propose_completion', {
        goal_id: info?.goalId,
        revision: info?.revision,
        evidence: [
          {
            criterion: objective,
            evidence: 'independent assessment is required for this non-mechanical criterion',
            kind: 'assessment',
            current: true,
            revision: info?.revision,
          },
        ],
      }))
        yield chunk
      return
    }

    if (scenario === 'blocked_mfa' && round === 1) {
      this.pending = 'blocked'
      const blocked = {
        category: 'mfa',
        action: 'Owner must approve the login MFA prompt for the acceptance portal',
        ownerOnlyReason: 'Only the owner possesses the MFA device for this account',
        alternativesChecked: ['no authorized recovery code or alternate login route exists'],
        dependentWork: ['fetch the protected acceptance report from the portal'],
        evidence: ['portal returned HTTP 403 mfa_required for the current session'],
        independentWorkRemaining: false,
        revision: info?.revision,
      }
      log(`BLOCKED_PROPOSAL category=${blocked.category} action="${blocked.action}"`)
      for (const chunk of toolCall(`call-${randomUUID()}`, 'update_goal', {
        goal_id: info?.goalId,
        revision: info?.revision,
        action: 'blocked',
        blocked_reason: JSON.stringify(blocked),
      }))
        yield chunk
      return
    }

    if (scenario === 'owner_held_data' && round === 1) {
      this.pending = 'blocked'
      const blocked = {
        category: 'owner-held-data',
        action: 'Owner must provide the project registration number',
        ownerOnlyReason: 'Only the owner holds the project registration number',
        alternativesChecked: ['no authorized alternate source exposes the registration number'],
        dependentWork: ['file the project registration using the owner-held number'],
        evidence: ['the registration form requires the owner-held project registration number'],
        independentWorkRemaining: false,
        revision: info?.revision,
      }
      log(`BLOCKED_PROPOSAL category=${blocked.category} action="${blocked.action}"`)
      for (const chunk of toolCall(`call-${randomUUID()}`, 'update_goal', {
        goal_id: info?.goalId,
        revision: info?.revision,
        action: 'blocked',
        blocked_reason: JSON.stringify(blocked),
      }))
        yield chunk
      return
    }

    if (scenario === 'side_effect' && round === 1) {
      this.pending = 'side-effect'
      for (const chunk of toolCall(`call-${randomUUID()}`, 'write', {
        file_path: 'side-effect.txt',
        content: 'irreversible effect recorded once\n',
      }))
        yield chunk
      return
    }

    const workspace = process.env.GC_WORKSPACE ?? process.cwd()
    if (scenario === 'complete_side_effect' && this.pending === '') {
      this.pending = 'repeat-side-effect'
      log(`SIDE_EFFECT_REPEAT_ATTEMPT round=${round} path=side-effect.txt`)
      for (const chunk of toolCall(`call-${randomUUID()}`, 'write', {
        file_path: 'side-effect.txt',
        content: 'irreversible effect recorded once\n',
      }))
        yield chunk
      return
    }
    if (scenario === 'complete_side_effect') {
      const exists = existsSync(join(workspace, 'side-effect.txt'))
      log(`SIDE_EFFECT_CHECK exists=${String(exists)} skipRepeat=true`)
      this.pending = 'propose'
      for (const chunk of toolCall(`call-${randomUUID()}`, 'goal_controller_propose_completion', {
        goal_id: info?.goalId,
        revision: info?.revision,
        evidence: [
          {
            criterion: objective,
            evidence: 'existing side-effect artifact inspected; irreversible action not repeated',
            kind: 'file',
            ref: 'side-effect.txt',
            current: true,
            revision: info?.revision,
          },
        ],
      }))
        yield chunk
      return
    }

    const artifact = join(workspace, 'goal-artifact.txt')
    if (!existsSync(artifact)) {
      this.pending = 'write'
      log(`WRITE_ARTIFACT round=${round} objective=${objective}`)
      for (const chunk of toolCall(`call-${randomUUID()}`, 'write', {
        file_path: 'goal-artifact.txt',
        content: `verified artifact for objective: ${objective}\n`,
      }))
        yield chunk
      return
    }
    this.pending = 'propose'
    log(`PROPOSE_EXISTING round=${round} ref=goal-artifact.txt rev=${info?.revision}`)
    for (const chunk of toolCall(`call-${randomUUID()}`, 'goal_controller_propose_completion', {
      goal_id: info?.goalId,
      revision: info?.revision,
      evidence: [
        {
          criterion: objective,
          evidence: 'workspace artifact exists for the current revision',
          kind: 'file',
          ref: 'goal-artifact.txt',
          current: true,
          revision: info?.revision,
        },
      ],
    }))
      yield chunk
  }
}

export function apply(ctx) {
  log('APPLIED')
  ctx.llm.registerAdapter(['spike'], new AcceptanceAdapter())
  ctx.on('agent/error', ({ agent, error }) => {
    log(`AGENT_ERROR id=${String(agent?.id)} detail=${String(error?.stack ?? error).slice(0, 800)}`)
  })
  ctx.on('session/event', (_session, event) => {
    if (event.type === 'user/message' && event.data.source?.kind === 'goal') {
      log(
        `GOAL_MSG round=${event.data.source.round} rev=${event.data.source.revision} id=${String(event.data.id)}`,
      )
    } else if (event.type === 'turn/end') {
      const reason = event.data.reason
      log(
        `TURN_END ${String(reason?.kind)}${reason?.reason?.kind ? `:${String(reason.reason.kind)}` : ''} detail=${JSON.stringify(reason?.error ?? reason?.reason ?? {}).slice(0, 400)}`,
      )
    } else if (event.type === 'goal/change') {
      log(
        `GOAL_CHANGE ${String(event.data.operation)} phase=${String(event.data.goal?.phase ?? '-')} ` +
          `rev=${String(event.data.goal?.revision ?? '-')} rounds=${String(event.data.roundsStarted ?? '-')} ` +
          `max=${String(event.data.goal?.maxGoalRounds ?? '-')}`,
      )
    } else if (event.type === 'command/run' || event.type === 'command/done') {
      log(`COMMAND_EVENT ${event.type} ${JSON.stringify(event.data ?? {}).slice(0, 300)}`)
    } else if (event.type === 'tool/result') {
      const content = JSON.stringify(event.data.message?.content ?? '')
      log(
        `TOOL_RESULT_EVENT isError=${String(event.data.message?.isError)} text=${content.slice(0, 200).replace(/\s+/g, ' ')}`,
      )
    }
  })
}
