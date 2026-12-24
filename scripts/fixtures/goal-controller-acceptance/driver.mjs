import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'goal-acceptance-driver'
export const inject = ['agentDefaultModel', 'agents', 'sessions', 'goals']

function log(line) {
  appendFileSync(process.env.GC_LOG, `DRIVER ${line}\n`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function flushSession(ctx, agent) {
  try {
    await Promise.race([ctx.sessions.flush(agent.session), sleep(1000)])
  } catch {
    // The exit code and the persisted state are checked by the acceptance script.
  }
}

function roundsEnv(name) {
  return new Set(
    (process.env[name] ?? '')
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isSafeInteger(value) && value > 0),
  )
}

export function apply(ctx) {
  const workspace = process.env.GC_WORKSPACE
  const verifier = process.env.GC_VERIFIER
  let verifierCalled = false
  if (process.env.GC_TEST_PROVIDERS === '1') {
    ctx.provide('goalControllerBlockerVerifier', {
      verify: async (input) => {
        const proposal = input?.proposal ?? {}
        const ok =
          proposal.category === 'mfa' &&
          typeof proposal.action === 'string' &&
          proposal.action.includes('MFA') &&
          typeof proposal.ownerOnlyReason === 'string' &&
          proposal.ownerOnlyReason.length >= 12 &&
          Array.isArray(proposal.alternativesChecked) &&
          proposal.alternativesChecked.length > 0 &&
          Array.isArray(proposal.dependentWork) &&
          proposal.dependentWork.length > 0 &&
          Array.isArray(proposal.evidence) &&
          proposal.evidence.length > 0 &&
          proposal.independentWorkRemaining === false
        return ok
          ? { ok: true }
          : { ok: false, reason: 'the proposal does not prove an owner-only dependency' }
      },
    })
    ctx.provide('goalControllerBlockerResolver', {
      resolve: async () => {
        if (workspace === undefined) return 'unresolved'
        const marker = join(workspace, '.local-owner-mfa-approval.json')
        if (!existsSync(marker)) return 'unresolved'
        try {
          const approval = JSON.parse(readFileSync(marker, 'utf8'))
          return approval?.approvedBy === 'local-owner' ? 'resolved' : 'unresolved'
        } catch {
          return 'unresolved'
        }
      },
    })
    if (verifier === 'outage_then_ok') {
      let calls = 0
      ctx.provide('goalControllerVerifier', {
        get called() {
          return verifierCalled
        },
        verify: async (input) => {
          if (!Array.isArray(input.evidence) || input.evidence.length === 0) {
            log('VERIFIER_MISSING_EVIDENCE')
            return { verified: false, missing: [...input.criteria] }
          }
          calls += 1
          log(`VERIFIER_CALL ${calls}`)
          if (calls === 1) {
            return {
              verified: false,
              unavailable: true,
              missing: ['simulated verifier quota outage'],
            }
          }
          if (calls === 2) {
            return {
              verified: false,
              malformed: true,
              missing: ['simulated malformed verifier output'],
            }
          }
          return { verified: true }
        },
      })
    } else if (verifier === 'slow') {
      let calls = 0
      ctx.provide('goalControllerVerifier', {
        verify: () => {
          calls += 1
          verifierCalled = true
          log(`VERIFIER_CALL ${calls} slow`)
          return new Promise(() => undefined)
        },
      })
    }
  }

  setTimeout(() => {
    void run().catch((error) => {
      log(`DRIVER_ERROR ${String(error?.stack ?? error)}`)
      process.exit(3)
    })
  }, 30)

  async function run() {
    const stateFile = process.env.GC_STATE_FILE
    let sessionId = process.env.GC_SESSION_ID
    let fresh = false
    if (!sessionId && stateFile && existsSync(stateFile)) {
      try {
        sessionId = JSON.parse(readFileSync(stateFile, 'utf8')).sessionId
      } catch {
        sessionId = undefined
      }
    }
    const agentOptions = { ...ctx.get('agentDefaultModel').currentSelection() }
    let agent
    if (!sessionId) {
      fresh = true
      sessionId = `session-${randomUUID()}`
      const created = await ctx.agents.create({ sessionId, meta: { cwd: workspace }, agentOptions })
      agent = created.agent
      if (stateFile) writeFileSync(stateFile, JSON.stringify({ sessionId }))
    } else {
      const resumed = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions })
      agent = resumed.agent
    }
    log(`ATTACHED id=${agent.id} fresh=${String(fresh)}`)
    const gc = ctx.get('goalController')
    const guardRounds = roundsEnv('GC_GUARD_RESET_ROUNDS')
    const stopRounds = roundsEnv('GC_OWNER_STOP_ROUNDS')
    const workerRounds = roundsEnv('GC_WORKER_FAIL_ROUNDS')
    const editRound = Number(process.env.GC_EDIT_ROUND ?? '0')
    const crashMode = process.env.GC_CRASH_MODE ?? ''
    let crashed = false
    let resolvedSent = false
    let ownerDataStage = 0
    let statusProbeSent = false
    let secondSentAt = 0
    let lastRecordLine = ''
    let lastRetryAction = ''
    const sendSecond = process.env.GC_SEND_SECOND_USER === '1'
    const secondDelay = Number(process.env.GC_SECOND_USER_DELAY_MS ?? '500')
    const secondTask = process.env.GC_SECOND_TASK ?? 'ordinary follow-up message'
    const afterSecondMs = Number(process.env.GC_AFTER_SECOND_MS ?? '900')

    if (process.env.GC_ARM_ON_RESUME === '1') {
      const armDeadline = Date.now() + 5000
      while (Date.now() < armDeadline) {
        const goal = ctx.goals.get(agent)
        if (goal !== undefined) {
          if (goal.phase === 'active' && goal.activation !== 'armed') {
            const resumed = ctx.goals.resume(agent, { id: goal.id, revision: goal.revision })
            log(`PRIOR_OWNER_RESUME rev=${resumed.revision} activation=${resumed.activation}`)
          }
          break
        }
        await sleep(20)
      }
    }

    ctx.on('session/event', (session, event) => {
      if (session.id !== agent.session.id) return
      if (event.type !== 'user/message') return
      const source = event.data.source
      if (source?.kind !== 'goal') return
      const round = Number(source.round)
      if (guardRounds.has(round)) {
        log(`INJECT_GUARD_RESET round=${round}`)
        setTimeout(() => {
          try {
            agent.cancel(
              { kind: 'hook', reason: 'loop-guard:reset:acceptance' },
              { keepInbox: true },
            )
          } catch {
            log('INJECT_GUARD_RESET_FAILED')
          }
        }, 30)
      }
      if (stopRounds.has(round)) {
        log(`INJECT_OWNER_STOP round=${round}`)
        setTimeout(() => {
          try {
            agent.cancel({ kind: 'user' }, { keepInbox: true })
          } catch {
            log('INJECT_OWNER_STOP_FAILED')
          }
        }, 30)
      }
      if (workerRounds.has(round)) {
        log(`INJECT_WORKER_FAILURE round=${round}`)
        setTimeout(() => {
          void (async () => {
            try {
              if (gc === undefined) throw new Error('goalController service unavailable')
              const before = gc.record(agent.id)
              const countGoals = () => {
                const events =
                  typeof agent.session.snapshotEvents === 'function'
                    ? agent.session.snapshotEvents()
                    : (agent.session.events ?? [])
                return events.filter(
                  (event) => event.type === 'user/message' && event.data?.source?.kind === 'goal',
                ).length
              }
              const messagesBefore = countGoals()
              await gc.notify(agent.id, { kind: 'worker-event', detail: 'injected worker failure' })
              await sleep(40)
              const after = gc.record(agent.id)
              const messagesAfter = countGoals()
              const sameAttempt =
                before?.attempt?.id !== undefined && before.attempt.id === after?.attempt?.id
              log(`WORKER_FAILURE_NOTIFY ok=true attempt=${String(after?.attempt?.id)}`)
              log(
                `WORKER_FAILURE_REACTION state=${String(after?.state)} sameAttempt=${String(sameAttempt)} messages=${messagesBefore}->${messagesAfter}`,
              )
              if (
                sameAttempt !== true ||
                after?.state !== 'RUNNING' ||
                messagesBefore !== messagesAfter
              ) {
                log('WORKER_FAILURE_REACTION_INVALID')
                process.exit(4)
              }
            } catch (error) {
              log(`INJECT_WORKER_FAILURE_FAILED ${String(error?.message ?? error)}`)
              process.exit(4)
            }
          })()
        }, 20)
      }
      if (editRound === round) {
        log(`INJECT_OBJECTIVE_EDIT round=${round}`)
        setTimeout(() => {
          try {
            const goal = ctx.goals.get(agent)
            if (goal) {
              ctx.goals.edit(
                agent,
                { id: goal.id, revision: goal.revision },
                { objective: 'Edited acceptance objective with goal-artifact.txt' },
              )
              log('OBJECTIVE_EDITED')
            }
          } catch {
            log('INJECT_OBJECTIVE_EDIT_FAILED')
          }
        }, 40)
      }
      if (crashMode === 'after-admit' && !crashed) {
        crashed = true
        log('CRASH_SCHEDULED after-admit')
        setTimeout(() => {
          log('CRASH after-admit')
          process.exit(137)
        }, 140)
      }
    })

    if (process.env.GC_GOAL_COMMAND) {
      const commands = ctx.get('commands')
      if (commands === undefined) {
        log('GOAL_COMMAND_UNAVAILABLE')
        throw new Error('commands service is unavailable')
      }
      const line = `/goal ${process.env.GC_GOAL_COMMAND}`
      const execution = await commands.execute(agent, line, [], new AbortController().signal)
      if (execution === undefined) {
        log('GOAL_COMMAND_UNRESOLVED')
        throw new Error('goal command did not resolve through the command dispatcher')
      }
      log(
        `GOAL_COMMAND id=${String(execution.commandId)} kind=${execution.result.kind} text=${JSON.stringify(execution.result.text ?? '')}`,
      )
    }
    if (process.env.GC_SEND_TASK !== '0' && !process.env.GC_GOAL_COMMAND) {
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [
          { type: 'text', text: process.env.GC_INITIAL_TASK ?? 'Start the acceptance goal' },
        ],
        source: { kind: 'user' },
      })
    }
    if (sendSecond && process.env.GC_EXIT_ON !== 'paused_quiet') {
      setTimeout(() => {
        secondSentAt = Date.now()
        log('SEND_SECOND_USER')
        agent.followup({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: secondTask }],
          source: { kind: 'user' },
        })
      }, secondDelay)
    }

    const deadline = Date.now() + Number(process.env.GC_TIMEOUT_MS ?? '60000')
    const exitOn = process.env.GC_EXIT_ON ?? 'completed'
    while (Date.now() < deadline) {
      await sleep(15)
      const goal = ctx.goals.get(agent)
      const record = gc?.record(agent.id)
      const snapshot = JSON.stringify(
        goal && {
          phase: goal.phase,
          revision: goal.revision,
          rounds: goal.roundsStarted,
          max: goal.maxGoalRounds,
          blocked: goal.blockedReason,
          objective: goal.objective,
        },
      )
      const recordLine =
        record &&
        `RECORD state=${record.state} rev=${record.revision} attempt=${record.attempt?.id ?? '-'}/${record.attempt?.status ?? '-'} ` +
          `due=${record.nextDueAt === undefined ? '-' : record.nextDueAt > Date.now() ? 'future' : 'past'} ` +
          `retry=${record.retryCount} repeated=${record.repeatedFailureCount} verification=${record.verification ? (record.verification.result ? 'result' : 'pending') : '-'}`
      if (recordLine && recordLine !== lastRecordLine) {
        lastRecordLine = recordLine
        log(recordLine)
        log(`GOAL ${snapshot ?? 'undefined'}`)
      }
      if (record && record.state === 'RETRY_WAIT' && record.nextAction) {
        const action = record.nextAction.replace(/\s+/g, ' ').slice(0, 240)
        if (action !== lastRetryAction) {
          lastRetryAction = action
          log(`RETRY_ACTION ${action}`)
        }
      } else {
        lastRetryAction = ''
      }
      if (
        (process.env.GC_GOAL_STATUS === '1' || process.env.GC_GOAL_STATUS === 'waiting') &&
        !statusProbeSent &&
        (record?.state === 'RETRY_WAIT' || record?.state === 'WAITING_USER')
      ) {
        statusProbeSent = true
        const commands = ctx.get('commands')
        if (commands === undefined) {
          log('GOAL_STATUS_UNAVAILABLE')
        } else {
          const execution = await commands.execute(agent, '/goal', [], new AbortController().signal)
          log(
            `GOAL_STATUS kind=${execution?.result.kind ?? 'undefined'} text=${JSON.stringify(execution?.result.text ?? '')}`,
          )
        }
      }

      if (
        crashMode === 'before-admit' &&
        !crashed &&
        record?.attempt?.status === 'queued' &&
        goal?.roundsStarted === 0
      ) {
        crashed = true
        log('CRASH before-admit')
        process.exit(137)
      }
      if (
        crashMode === 'after-side-effect' &&
        !crashed &&
        record?.attempt?.status === 'admitted' &&
        existsSync(join(workspace, 'side-effect.txt'))
      ) {
        crashed = true
        log('CRASH after-side-effect')
        process.exit(137)
      }
      if (
        crashMode === 'during-verification' &&
        !crashed &&
        record?.verification &&
        record.verification.result === undefined &&
        (verifier !== 'slow' || verifierCalled)
      ) {
        crashed = true
        log('CRASH during-verification')
        process.exit(137)
      }

      if (
        process.env.GC_LOCAL_OWNER_MFA === '1' &&
        !resolvedSent &&
        record?.state === 'WAITING_USER' &&
        gc
      ) {
        resolvedSent = true
        const blocker = record.blocker
        const nonce = randomUUID()
        const challengeFile = join(workspace, '.local-owner-mfa-challenge.json')
        const approvalFile = join(workspace, '.local-owner-mfa-approval.json')
        writeFileSync(
          challengeFile,
          JSON.stringify({
            nonce,
            category: blocker?.category,
            action: blocker?.action,
            state: 'awaiting-owner',
          }),
        )
        log(
          `LOCAL_OWNER_MFA_CHALLENGE category=${blocker?.category ?? '-'} action="${blocker?.action ?? '-'}" nonce=${nonce}`,
        )
        await sleep(600)
        const waitingRecord = gc.record(agent.id)
        const waitingStatus = gc.status(agent.id)
        log(
          `LOCAL_OWNER_MFA_UNRESOLVED state=${waitingRecord?.state ?? '-'} phase=${waitingStatus?.phase ?? '-'}`,
        )
        writeFileSync(
          approvalFile,
          JSON.stringify({ nonce, approvedBy: 'local-owner', action: blocker?.action }),
        )
        const approval = JSON.parse(readFileSync(approvalFile, 'utf8'))
        if (approval.nonce !== nonce || approval.approvedBy !== 'local-owner') {
          log('LOCAL_OWNER_MFA_INVALID')
          return
        }
        log(`LOCAL_OWNER_MFA_APPROVED nonce=${nonce}`)
        if (process.env.GC_NO_DEPENDENCY_NOTIFY !== '1') {
          await gc.notify(agent.id, {
            kind: 'dependency-cleared',
            blockerResolved: true,
            evidence: [`local owner approved the MFA prompt (${nonce})`],
          })
        }
      }

      if (
        process.env.GC_RESOLVE_DEPENDENCY === '1' &&
        !resolvedSent &&
        record?.state === 'WAITING_USER' &&
        gc
      ) {
        resolvedSent = true
        log(
          `DRIVER_RESOLVE_DEPENDENCY category=${record.blocker?.category ?? '-'} action="${record.blocker?.action ?? '-'}"`,
        )
        await gc.notify(agent.id, {
          kind: 'dependency-cleared',
          blockerResolved: true,
          evidence: ['owner completed the requested action'],
        })
      }

      if (
        process.env.GC_OWNER_DATA_TEST === '1' &&
        ownerDataStage === 0 &&
        agent.status === 'idle' &&
        record?.state === 'WAITING_USER' &&
        record.blocker?.category === 'owner-held-data' &&
        gc
      ) {
        ownerDataStage = 1
        log(`OWNER_DATA_BLOCKED action="${record.blocker.action ?? '-'}"`)
        agent.followup({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: 'I am still working on it.' }],
          source: { kind: 'user' },
        })
        const deadline = Date.now() + 3000
        let after = gc.record(agent.id)
        while (Date.now() < deadline) {
          await sleep(100)
          after = gc.record(agent.id)
          if (after?.lastDecision?.code !== record.lastDecision.code) break
        }
        await sleep(100)
        after = gc.record(agent.id)
        const stillWaiting =
          after?.state === 'WAITING_USER' &&
          ctx.goals.get(agent)?.roundsStarted === 1 &&
          after.blocker?.category === 'owner-held-data'
        log(`OWNER_DATA_INSUFFICIENT waiting=${String(stillWaiting)} state=${String(after?.state)}`)
        if (!stillWaiting) {
          log('OWNER_DATA_INSUFFICIENT_FAILED')
          process.exit(4)
        }
        ownerDataStage = 2
        log('OWNER_DATA_SUFFICIENT_SENT')
        agent.followup({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: 'The project registration number is PRJ-4242.' }],
          source: { kind: 'user' },
        })
      }

      if (exitOn === 'paused_quiet' && goal?.phase === 'paused' && record?.state === 'PAUSED') {
        if (!secondSentAt) {
          secondSentAt = Date.now()
          log('SEND_SECOND_USER')
          agent.followup({
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: secondTask }],
            source: { kind: 'user' },
          })
        } else if (Date.now() - secondSentAt >= afterSecondMs) {
          log(`DRIVER_DONE paused_quiet goal=${snapshot ?? 'undefined'}`)
          await flushSession(ctx, agent)
          process.exit(0)
        }
      }
      const done =
        (exitOn === 'completed' && goal?.phase === 'complete') ||
        (exitOn === 'blocked' && goal?.phase === 'blocked' && record?.state === 'WAITING_USER') ||
        (exitOn === 'paused' && goal?.phase === 'paused' && record?.state === 'PAUSED') ||
        (exitOn === 'retry' && record?.state === 'RETRY_WAIT') ||
        (exitOn === 'rounds' &&
          goal !== undefined &&
          goal.roundsStarted >= Number(process.env.GC_EXIT_ROUNDS ?? '1'))
      if (done) {
        log(
          `DRIVER_DONE ${exitOn} goal=${snapshot ?? 'undefined'} recordState=${record?.state ?? '-'}`,
        )
        await flushSession(ctx, agent)
        await sleep(300)
        process.exit(0)
      }
    }
    const goal = ctx.goals.get(agent)
    const record = gc?.record(agent.id)
    log(
      `DRIVER_TIMEOUT goal=${JSON.stringify(goal)} recordState=${record?.state} nextAction=${record?.nextAction ?? '-'}`,
    )
    process.exit(2)
  }
}
