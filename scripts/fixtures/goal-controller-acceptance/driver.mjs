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
    } else if (verifier === 'accept') {
      let calls = 0
      ctx.provide('goalControllerVerifier', {
        verify: async (input) => {
          if (!Array.isArray(input.evidence) || input.evidence.length === 0) {
            log('VERIFIER_MISSING_EVIDENCE')
            return { verified: false, missing: [...input.criteria] }
          }
          calls += 1
          log(`VERIFIER_CALL ${calls} accept`)
          return { verified: true }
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
    if (process.env.GC_NO_DRIVER_RESUME === '1') {
      log('AUTO_DISCOVERY_WAIT')
      log(
        `AUTO_DISCOVERY_SERVICES sessionController=${String(ctx.get('sessionController') !== undefined)} sessionQuery=${String(ctx.get('sessionQuery') !== undefined)}`,
      )
      let finished = false
      ctx.on('session/event', (_session, event) => {
        if (event.type === 'user/message' && event.data.source?.kind === 'goal') {
          log(`AUTO_DISCOVERY_ROUND round=${String(event.data.source.round)}`)
        }
        if (event.type === 'goal/change' && event.data.goal?.phase === 'complete' && !finished) {
          finished = true
          setTimeout(() => {
            log('DRIVER_DONE auto-discovery')
            process.exit(0)
          }, 400)
        }
      })
      setTimeout(
        () => {
          if (!finished) {
            log('DRIVER_TIMEOUT auto-discovery')
            process.exit(5)
          }
        },
        Number(process.env.GC_TIMEOUT_MS ?? '30000'),
      )
      return
    }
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
    log(
      `SERVICES goalController=${String(gc !== undefined)} goalContinuityStatus=${String(ctx.get('goalContinuityStatus') !== undefined)}`,
    )
    const queueRejectRound = Number(process.env.GC_QUEUE_REJECT_ROUND ?? '0')
    if (queueRejectRound > 0) {
      const originalFollowup = agent.followup.bind(agent)
      let rejected = false
      agent.followup = (...args) => {
        const message = args[0]
        if (
          !rejected &&
          message?.source?.kind === 'goal' &&
          Number(message.source.round) === queueRejectRound
        ) {
          rejected = true
          log(`INJECT_QUEUE_REJECTION round=${queueRejectRound}`)
          throw new Error('simulated agent.followup queue rejection')
        }
        return originalFollowup(...args)
      }
      log(`QUEUE_REJECT_ARMED round=${queueRejectRound}`)
    }
    const failGoalResume = Number(process.env.GC_FAIL_GOAL_RESUME ?? '0')
    if (Number.isSafeInteger(failGoalResume) && failGoalResume > 0) {
      const goals = ctx.goals
      const prototype = Object.getPrototypeOf(goals)
      const originalResume = prototype?.resume
      if (typeof originalResume !== 'function') {
        throw new Error('goals.resume failure injection could not find the service method')
      }
      let resumeFailures = 0
      prototype.resume = function (...args) {
        const ref = args[1]
        const goalId = String(ref?.id ?? 'unknown')
        if (resumeFailures < failGoalResume) {
          resumeFailures += 1
          log(
            `INJECT_GOAL_RESUME_FAILURE attempt=${resumeFailures} limit=${failGoalResume} goal=${goalId}`,
          )
          throw new Error(
            `simulated temporary goals.resume failure ${resumeFailures} for ${goalId}`,
          )
        }
        log(`GOAL_RESUME_RECOVERED failures=${resumeFailures} goal=${goalId}`)
        return originalResume.apply(this, args)
      }
      log(`GOAL_RESUME_FAILURE_ARMED count=${failGoalResume}`)
    }
    const guardRounds = roundsEnv('GC_GUARD_RESET_ROUNDS')
    const stopRounds = roundsEnv('GC_OWNER_STOP_ROUNDS')
    const workerEventRounds = new Set([
      ...roundsEnv('GC_WORKER_FAIL_ROUNDS'),
      ...roundsEnv('GC_WORKER_EVENT_ROUNDS'),
    ])
    const subagentFailureRounds = roundsEnv('GC_SUBAGENT_FAIL_ROUNDS')
    const workerWaitMs = Number(process.env.GC_WORKER_WAIT_MS ?? '1200')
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
    const pauseOnRetryWait = process.env.GC_PAUSE_ON_RETRY_WAIT === '1'
    const editOnRetryWait = process.env.GC_EDIT_ON_RETRY_WAIT ?? ''
    const pauseOnVerification = process.env.GC_PAUSE_ON_PENDING_VERIFICATION === '1'
    const editOnVerification = process.env.GC_EDIT_ON_PENDING_VERIFICATION ?? ''
    let pauseOnRetryWaitDone = false
    let editOnRetryWaitDone = false
    let pauseOnVerificationDone = false
    let editOnVerificationDone = false
    const runGoalCommand = async (line, label) => {
      const commands = ctx.get('commands')
      if (commands === undefined) {
        log(`${label}_UNAVAILABLE`)
        return
      }
      const execution = await commands.execute(agent, line, [], new AbortController().signal)
      log(
        `${label} kind=${String(execution?.result.kind ?? 'undefined')} text=${JSON.stringify((execution?.result.text ?? '').slice(0, 240))}`,
      )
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
      if (workerEventRounds.has(round)) {
        log(`INJECT_WORKER_EVENT round=${round} waitMs=${workerWaitMs}`)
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
              const waitUntil = Date.now() + workerWaitMs
              await gc.notify(agent.id, {
                kind: 'worker-event',
                detail: 'injected worker event technical condition',
                technicalWaitUntil: waitUntil,
              })
              await sleep(40)
              const after = gc.record(agent.id)
              const messagesAfter = countGoals()
              const sameAttempt =
                before?.attempt?.id !== undefined && before.attempt.id === after?.attempt?.id
              const waitApplied =
                after?.technicalWaitUntil === waitUntil &&
                after?.lastDecision?.code === 'technical-wait' &&
                after?.lastDecision?.reason ===
                  'technical wait condition retained while attempt is live'
              log(
                `WORKER_EVENT_NOTIFY ok=true attempt=${String(after?.attempt?.id)} wait=${String(after?.technicalWaitUntil ?? '-')} expectedWait=${waitUntil} applied=${String(waitApplied)} decision=${String(after?.lastDecision?.code ?? '-')}`,
              )
              log(
                `WORKER_EVENT_REACTION state=${String(after?.state)} sameAttempt=${String(sameAttempt)} messages=${messagesBefore}->${messagesAfter}`,
              )
              if (
                sameAttempt !== true ||
                after?.state !== 'RUNNING' ||
                messagesBefore !== messagesAfter ||
                waitApplied !== true
              ) {
                log('WORKER_EVENT_REACTION_INVALID')
                process.exit(4)
              }
            } catch (error) {
              log(`INJECT_WORKER_EVENT_FAILED ${String(error?.message ?? error)}`)
              process.exit(4)
            }
          })()
        }, 20)
      }
      if (subagentFailureRounds.has(round)) {
        const sender = `acceptance-worker-${round}`
        const summary = `Background subagent ${sender} failed before it finished.`
        log(`INJECT_SUBAGENT_FAILURE round=${round} stopReason=error sender=${sender}`)
        setTimeout(() => {
          try {
            agent.followup({
              id: randomUUID(),
              role: 'user',
              content: [
                { type: 'text', text: 'Its closing message:' },
                { type: 'text', text: 'simulated worker failure after notification' },
              ],
              source: {
                kind: 'subagent-settled',
                form: 'notice',
                summary,
                stopReason: 'error',
                senderSessionId: sender,
              },
            })
            log(`SUBAGENT_FAILURE_DELIVERED round=${round} sender=${sender} stopReason=error`)
          } catch (error) {
            log(`INJECT_SUBAGENT_FAILURE_FAILED ${String(error?.message ?? error)}`)
          }
        }, 150)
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
    const initialTaskDelay = Number(process.env.GC_INITIAL_TASK_DELAY_MS ?? '0')
    if (initialTaskDelay > 0) await sleep(initialTaskDelay)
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
          activation: goal.activation,
        },
      )
      const recordLine =
        record &&
        `RECORD state=${record.state} rev=${record.revision} attempt=${record.attempt?.id ?? '-'}/${record.attempt?.status ?? '-'} ` +
          `due=${record.nextDueAt === undefined ? '-' : record.nextDueAt > Date.now() ? 'future' : 'past'} ` +
          `retry=${record.retryCount} repeated=${record.repeatedFailureCount} verification=${record.verification ? (record.verification.result ? 'result' : 'pending') : '-'} ` +
          `nextDue=${record.nextDueAt ?? '-'} wait=${record.technicalWaitUntil ?? '-'} decision=${record.lastDecision?.code ?? '-'}`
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
        pauseOnRetryWait &&
        !pauseOnRetryWaitDone &&
        record?.state === 'RETRY_WAIT' &&
        record.attempt === undefined &&
        goal?.phase === 'active'
      ) {
        pauseOnRetryWaitDone = true
        log(
          `INJECT_GOAL_PAUSE state=RETRY_WAIT rev=${goal.revision} due=${record.nextDueAt ?? '-'}`,
        )
        await runGoalCommand('/goal pause', 'GOAL_PAUSE_COMMAND')
        await sleep(80)
        const afterGoal = ctx.goals.get(agent)
        const afterRecord = gc?.record(agent.id)
        log(
          `GOAL_PAUSE_OBSERVED state=${String(afterRecord?.state)} phase=${String(afterGoal?.phase)} rev=${String(afterGoal?.revision)}`,
        )
      }
      if (
        editOnRetryWait !== '' &&
        !editOnRetryWaitDone &&
        record?.state === 'RETRY_WAIT' &&
        record.attempt === undefined &&
        goal?.phase === 'active'
      ) {
        editOnRetryWaitDone = true
        log(
          `INJECT_GOAL_EDIT state=RETRY_WAIT rev=${goal.revision} objective=${JSON.stringify(editOnRetryWait)}`,
        )
        await runGoalCommand(`/goal edit ${editOnRetryWait}`, 'GOAL_EDIT_COMMAND')
        await sleep(80)
        const afterGoal = ctx.goals.get(agent)
        const afterRecord = gc?.record(agent.id)
        log(
          `GOAL_EDIT_OBSERVED state=${String(afterRecord?.state)} phase=${String(afterGoal?.phase)} rev=${String(afterGoal?.revision)} objective=${JSON.stringify(afterGoal?.objective ?? '')}`,
        )
      }
      if (
        pauseOnVerification &&
        !pauseOnVerificationDone &&
        record?.verification !== undefined &&
        record.verification.result === undefined &&
        goal?.phase === 'active'
      ) {
        pauseOnVerificationDone = true
        await sleep(250)
        log(`INJECT_GOAL_PAUSE state=VERIFICATION_PENDING rev=${goal.revision}`)
        await runGoalCommand('/goal pause', 'GOAL_PAUSE_COMMAND')
        await sleep(80)
        const afterGoal = ctx.goals.get(agent)
        const afterRecord = gc?.record(agent.id)
        log(
          `GOAL_PAUSE_OBSERVED state=${String(afterRecord?.state)} phase=${String(afterGoal?.phase)} rev=${String(afterGoal?.revision)}`,
        )
      }
      if (
        editOnVerification !== '' &&
        !editOnVerificationDone &&
        record?.verification !== undefined &&
        record.verification.result === undefined &&
        goal?.phase === 'active'
      ) {
        editOnVerificationDone = true
        await sleep(250)
        log(
          `INJECT_GOAL_EDIT state=VERIFICATION_PENDING rev=${goal.revision} objective=${JSON.stringify(editOnVerification)}`,
        )
        await runGoalCommand(`/goal edit ${editOnVerification}`, 'GOAL_EDIT_COMMAND')
        await sleep(80)
        const afterGoal = ctx.goals.get(agent)
        const afterRecord = gc?.record(agent.id)
        log(
          `GOAL_EDIT_OBSERVED state=${String(afterRecord?.state)} phase=${String(afterGoal?.phase)} rev=${String(afterGoal?.revision)} objective=${JSON.stringify(afterGoal?.objective ?? '')}`,
        )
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
      let priorRoundEnded = false
      if (exitOn === 'prior_rounds') {
        const events =
          typeof agent.session.snapshotEvents === 'function'
            ? agent.session.snapshotEvents()
            : (agent.session.events ?? [])
        const targetRound = Number(process.env.GC_EXIT_ROUNDS ?? '2')
        let started = false
        for (const event of events) {
          if (!started) {
            if (
              event.type === 'user/message' &&
              event.data?.source?.kind === 'goal' &&
              Number(event.data.source.round) >= targetRound
            )
              started = true
          } else if (event.type === 'turn/end') {
            priorRoundEnded = true
            break
          }
        }
      }
      const done =
        (exitOn === 'completed' && goal?.phase === 'complete') ||
        (exitOn === 'blocked' && goal?.phase === 'blocked' && record?.state === 'WAITING_USER') ||
        (exitOn === 'paused' && goal?.phase === 'paused' && record?.state === 'PAUSED') ||
        (exitOn === 'retry' && record?.state === 'RETRY_WAIT') ||
        (exitOn === 'prior_rounds' && priorRoundEnded) ||
        (exitOn === 'rounds' &&
          goal !== undefined &&
          goal.roundsStarted >= Number(process.env.GC_EXIT_ROUNDS ?? '1'))
      if (done) {
        const notBefore = Math.max(
          Number(process.env.GC_EXIT_AFTER_MS ?? '0'),
          Date.now() + Number(process.env.GC_HOLD_AFTER_DONE_MS ?? '0'),
        )
        if (notBefore > Date.now()) {
          await sleep(notBefore - Date.now())
          const lateGoal = ctx.goals.get(agent)
          const lateRecord = gc?.record(agent.id)
          const lateSnapshot = JSON.stringify(
            lateGoal && {
              phase: lateGoal.phase,
              revision: lateGoal.revision,
              rounds: lateGoal.roundsStarted,
              max: lateGoal.maxGoalRounds,
              blocked: lateGoal.blockedReason,
              objective: lateGoal.objective,
              activation: lateGoal.activation,
            },
          )
          log(
            `WAITED_AFTER_DONE until=${notBefore} now=${Date.now()} goal=${lateSnapshot ?? 'undefined'} recordState=${lateRecord?.state ?? '-'} verification=${lateRecord?.verification ? (lateRecord.verification.result ? 'result' : 'pending') : '-'}`,
          )
          log(
            `DRIVER_DONE ${exitOn} goal=${lateSnapshot ?? 'undefined'} recordState=${lateRecord?.state ?? '-'}`,
          )
          await flushSession(ctx, agent)
          await sleep(300)
          process.exit(0)
        }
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
