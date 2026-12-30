import { symbols as cordisSymbols } from '@deepseek-ai/cordis'
import { SessionToolsError } from './errors.js'
import type { SessionSpawnAuthority } from './grant-authority.js'
import type { SessionToolsHost } from './session-tools.js'
import type { ScheduleTargetPin } from './types.js'

const DEFAULT_RECEIPT_TIMEOUT_MS = 10_000
const RECEIPT_POLL_MS = 25

export interface ScheduleMessageLike {
  readonly id?: unknown
  readonly source?: { readonly kind?: unknown }
  readonly content?: readonly { readonly type?: unknown; readonly text?: unknown }[]
}

export interface SchedulePreStepPayload {
  readonly agent?: { readonly id?: unknown }
  readonly messages: readonly ScheduleMessageLike[]
  readonly signal?: AbortSignal
}

export type SchedulePreStepDecision =
  | { readonly kind: 'reject' }
  | { readonly kind: 'enter'; readonly messages: readonly ScheduleMessageLike[] }

export interface AutomationScheduleServiceLike {
  view(request: { readonly id: string }): Promise<unknown>
  history?(request: { readonly id: string; readonly limit: number }): Promise<unknown>
  edit?(request: unknown, ...args: unknown[]): Promise<unknown>
  delete?(id: string, ...args: unknown[]): Promise<unknown>
}

export interface AutomationHostContextLike {
  on?(
    event: string,
    listener: (...args: never[]) => unknown,
    options?: { readonly prepend?: boolean },
  ): (() => boolean) | undefined
}

export interface AutomationPolicyOptions {
  readonly authority: SessionSpawnAuthority
  readonly host: SessionToolsHost
  readonly getSchedule: () => AutomationScheduleServiceLike | undefined
  readonly receiptTimeoutMs?: number
  readonly warn?: (message: string) => void
}

export interface AutomationPolicyRuntime {
  readonly guardInstalled: boolean
  readonly onPreStep: (
    payload: SchedulePreStepPayload,
    next: () => Promise<SchedulePreStepDecision>,
  ) => Promise<SchedulePreStepDecision>
  readonly notifyScheduleChanged: () => void
  readonly dispose: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function parseJsonLine(lines: readonly string[], prefix: string): unknown {
  const line = lines.find((candidate) => candidate.startsWith(prefix))
  if (line === undefined) return undefined
  try {
    return JSON.parse(line.slice(prefix.length)) as unknown
  } catch {
    return undefined
  }
}

/** Parse the DSH 0.4.0-rc.2 Schedule framing baseline without using message text as authority. */
export function scheduleMessageTaskIds(message: ScheduleMessageLike): readonly string[] {
  if (!isRecord(message) || !isRecord(message.source) || message.source.kind !== 'schedule') {
    return []
  }
  if (!Array.isArray(message.content)) return []
  for (const block of message.content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    const lines = block.text.split('\n')
    if (lines.includes('[SCHEDULE REMINDER]')) {
      const id = parseJsonLine(lines, 'schedule_id_json: ')
      return nonEmptyString(id) ? [id.trim()] : []
    }
    if (lines.includes('[SCHEDULE REMINDER BATCH]')) {
      const reminders = parseJsonLine(lines, 'reminders_json: ')
      if (!Array.isArray(reminders)) return []
      const ids: string[] = []
      for (const reminder of reminders) {
        if (isRecord(reminder) && nonEmptyString(reminder.schedule_id)) {
          ids.push(reminder.schedule_id.trim())
        }
      }
      return [...new Set(ids)]
    }
  }
  return []
}

export function derivePolicyPin(view: unknown): ScheduleTargetPin | undefined {
  if (!isRecord(view) || !isRecord(view.target)) return undefined
  const target = view.target
  const create = isRecord(target.create) ? target.create : undefined
  if (
    create === undefined ||
    !nonEmptyString(create.workspaceId) ||
    create.cwd !== undefined ||
    (create.agentPreset !== undefined && !nonEmptyString(create.agentPreset))
  ) {
    return undefined
  }
  const workspaceId = create.workspaceId.trim()
  const agentPreset = create.agentPreset === undefined ? undefined : create.agentPreset.trim()
  if (target.kind === 'new') {
    return {
      kind: 'new',
      workspaceId,
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
  }
  if (target.kind === 'new_once' && nonEmptyString(target.sessionId)) {
    return {
      kind: 'new_once',
      workspaceId,
      ...(agentPreset === undefined ? {} : { agentPreset }),
      sessionId: target.sessionId.trim(),
    }
  }
  return undefined
}

function samePreset(actual: unknown, expected: string | undefined): boolean {
  if (actual === undefined) return expected === undefined
  return typeof actual === 'string' && actual === expected
}

function matchesPin(target: unknown, pin: ScheduleTargetPin): boolean {
  if (!isRecord(target)) return false
  if (pin.kind === 'new') {
    if (target.kind !== 'new' || !isRecord(target.create)) return false
    return (
      target.create.workspaceId === pin.workspaceId &&
      target.create.cwd === undefined &&
      samePreset(target.create.agentPreset, pin.agentPreset)
    )
  }
  if (target.kind === 'session') {
    return target.sessionId === pin.sessionId
  }
  if (target.kind !== 'new_once' || target.sessionId !== pin.sessionId) return false
  if (!isRecord(target.create)) return false
  return (
    target.create.workspaceId === pin.workspaceId &&
    target.create.cwd === undefined &&
    samePreset(target.create.agentPreset, pin.agentPreset)
  )
}

function receiptInHistory(
  page: unknown,
  messageId: string,
  sessionId: string,
): Record<string, unknown> | undefined {
  if (!isRecord(page) || !Array.isArray(page.records)) return undefined
  for (const record of page.records) {
    if (
      isRecord(record) &&
      record.messageId === messageId &&
      record.targetSessionId === sessionId &&
      typeof record.deliveredAt === 'string'
    ) {
      return record
    }
  }
  return undefined
}

function receiptInView(
  view: Record<string, unknown>,
  messageId: string,
  sessionId: string,
): Record<string, unknown> | undefined {
  const receipt = view.lastDelivery
  if (
    isRecord(receipt) &&
    receipt.messageId === messageId &&
    receipt.targetSessionId === sessionId &&
    typeof receipt.deliveredAt === 'string'
  ) {
    return receipt
  }
  return undefined
}

interface GuardedMethodSlot {
  readonly original: (...args: unknown[]) => unknown
  current: (...args: unknown[]) => unknown
  setter: () => void
}

const guardedMethodSlots = new WeakMap<object, Map<string, GuardedMethodSlot>>()

function rawService(service: object): object {
  const original = (service as unknown as Record<PropertyKey, unknown>)[cordisSymbols.original]
  return typeof original === 'object' && original !== null ? original : service
}

function guardedSlots(service: object): Map<string, GuardedMethodSlot> {
  const key = rawService(service)
  let slots = guardedMethodSlots.get(key)
  if (slots === undefined) {
    slots = new Map()
    guardedMethodSlots.set(key, slots)
  }
  return slots
}

function replaceMethod(
  service: object,
  name: string,
  wrapper: (original: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown,
  onReplaced?: () => void,
): (() => void) | undefined {
  const record = service as unknown as Record<PropertyKey, unknown>
  try {
    const slots = guardedSlots(service)
    let slot = slots.get(name)
    if (slot === undefined) {
      const current = record[name]
      if (typeof current !== 'function') return undefined
      const raw = (current as unknown as Record<PropertyKey, unknown>)[cordisSymbols.original]
      const original = (typeof raw === 'function' ? raw : current) as (
        ...args: unknown[]
      ) => unknown
      const wrapped = wrapper(original.bind(service))
      const created: GuardedMethodSlot = {
        original,
        current: wrapped,
        setter: onReplaced ?? (() => undefined),
      }
      const descriptor = Object.hasOwn(service, name)
        ? Object.getOwnPropertyDescriptor(service, name)
        : undefined
      Object.defineProperty(service, name, {
        configurable: false,
        enumerable: descriptor?.enumerable ?? true,
        get: () => created.current,
        set: () => {
          created.setter()
        },
      })
      slots.set(name, created)
      slot = created
    } else {
      const wrapped = wrapper(slot.original.bind(service))
      slot.current = wrapped
      slot.setter = onReplaced ?? (() => undefined)
    }
    const active = slot
    return () => {
      active.current = active.original
      active.setter = () => undefined
    }
  } catch {
    return undefined
  }
}

const GUARD_WRAPPER = Symbol('automation-policy-guard-wrapper')

function isGuardWrapper(value: unknown): boolean {
  return (
    typeof value === 'function' &&
    (value as unknown as Record<PropertyKey, unknown>)[GUARD_WRAPPER] === true
  )
}

export function installAutomationPolicy(
  ctx: AutomationHostContextLike,
  options: AutomationPolicyOptions,
): AutomationPolicyRuntime {
  const authority = options.authority
  const timeoutMs = options.receiptTimeoutMs ?? DEFAULT_RECEIPT_TIMEOUT_MS
  const warn = options.warn ?? (() => undefined)
  const waiters = new Set<() => void>()
  const abortController = new AbortController()
  let disposed = false
  const restores: (() => void)[] = []

  const schedule = options.getSchedule()
  let guardInstalled = false
  let guardLost = false
  let deleteGuarded = false
  const markGuardLost = (): void => {
    if (guardLost) return
    guardLost = true
    if (guardInstalled) {
      guardInstalled = false
      authority.setGuardActive(false)
    }
  }
  if (schedule !== undefined && typeof schedule.edit === 'function') {
    const restoreEdit = replaceMethod(
      schedule,
      'edit',
      (original) => {
        const wrapped = async (request: unknown, ...args: unknown[]) => {
          if (disposed || guardLost) {
            throw new SessionToolsError(
              'schedule-guard-unavailable',
              'the Schedule edit guard is no longer active',
            )
          }
          if (
            isRecord(request) &&
            nonEmptyString(request.id) &&
            authority.getPolicy(request.id) !== undefined
          ) {
            const patch = isRecord(request.patch) ? request.patch : undefined
            const targetChange =
              patch !== undefined && Object.hasOwn(patch, 'target') && patch.target !== undefined
            if (request.action === 'delete' || targetChange) {
              authority.suspendPolicy(request.id, 'schedule-retarget')
            }
          }
          return await original(request, ...args)
        }
        Object.defineProperty(wrapped, GUARD_WRAPPER, { value: true })
        return wrapped
      },
      markGuardLost,
    )
    if (restoreEdit !== undefined) restores.push(restoreEdit)
    let deleteCovered = true
    const restoreDelete =
      typeof schedule.delete === 'function'
        ? replaceMethod(
            schedule,
            'delete',
            (original) => {
              const wrapped = async (id: unknown, ...args: unknown[]) => {
                if (disposed || guardLost) {
                  throw new SessionToolsError(
                    'schedule-guard-unavailable',
                    'the Schedule delete guard is no longer active',
                  )
                }
                if (nonEmptyString(id) && authority.getPolicy(id) !== undefined) {
                  authority.suspendPolicy(id, 'schedule-delete')
                }
                return await original(id, ...args)
              }
              Object.defineProperty(wrapped, GUARD_WRAPPER, { value: true })
              return wrapped
            },
            markGuardLost,
          )
        : undefined
    if (typeof schedule.delete === 'function') {
      if (restoreDelete === undefined) deleteCovered = false
      else {
        restores.push(restoreDelete)
        deleteGuarded = true
      }
    }
    if (restoreEdit === undefined || !deleteCovered) {
      for (const restore of restores.splice(0).reverse()) restore()
      deleteGuarded = false
    } else {
      guardInstalled = true
    }
  }
  const coverageIntact = (): boolean => {
    if (!guardInstalled || disposed || guardLost || schedule === undefined) return false
    const record = schedule as unknown as Record<string, unknown>
    if (!isGuardWrapper(record.edit)) return false
    if (!deleteGuarded) {
      if (typeof record.delete === 'function') return false
    } else if (!isGuardWrapper(record.delete)) {
      return false
    }
    return true
  }
  const enforceGuardCoverage = (): boolean => {
    if (!guardInstalled || disposed) return false
    if (coverageIntact()) return true
    guardInstalled = false
    authority.setGuardActive(false)
    return false
  }
  if (guardInstalled) {
    authority.setGuardVerifier(enforceGuardCoverage)
    authority.setGuardActive(true)
  } else {
    authority.setGuardVerifier(undefined)
    authority.setGuardActive(false)
  }

  const notifyScheduleChanged = (): void => {
    for (const wake of [...waiters]) wake()
  }

  const waitForChange = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (ms <= 0 || signal.aborted || disposed) {
        resolve()
        return
      }
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        waiters.delete(finish)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, ms)
      waiters.add(finish)
      signal.addEventListener('abort', finish, { once: true })
    })

  const policyVersion = (value: {
    readonly approvedAt: number
    readonly createdAt: number
    readonly targetPin: ScheduleTargetPin
  }): string =>
    JSON.stringify([
      value.approvedAt,
      value.createdAt,
      value.targetPin.kind,
      value.targetPin.workspaceId,
      value.targetPin.agentPreset ?? null,
      value.targetPin.kind === 'new_once' ? value.targetPin.sessionId : null,
    ])

  const checkOnce = async (
    candidate: {
      readonly taskId: string
      readonly messageId: string
      readonly sessionId: string
    },
    deadline: number,
    signal: AbortSignal,
  ): Promise<
    | { readonly status: 'confirmed'; readonly version: string; readonly deliveredAt: number }
    | { readonly status: 'rejected' }
    | { readonly status: 'unconfirmed' }
  > => {
    type ReadResult<T> =
      | { readonly kind: 'ok'; readonly value: T }
      | { readonly kind: 'error'; readonly error: unknown }
      | { readonly kind: 'stopped' }
    const readWithinDeadline = async <T>(work: () => Promise<T>): Promise<ReadResult<T>> => {
      if (disposed || signal.aborted || Date.now() >= deadline) return { kind: 'stopped' }
      const remaining = deadline - Date.now()
      return await new Promise<ReadResult<T>>((resolve) => {
        let settled = false
        const finish = (result: ReadResult<T>): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          resolve(result)
        }
        const timer = setTimeout(() => finish({ kind: 'stopped' }), Math.max(1, remaining))
        const onAbort = (): void => finish({ kind: 'stopped' })
        signal.addEventListener('abort', onAbort, { once: true })
        let promise: Promise<T>
        try {
          promise = work()
        } catch (error) {
          finish({ kind: 'error', error })
          return
        }
        promise.then(
          (value) => finish({ kind: 'ok', value }),
          (error: unknown) => finish({ kind: 'error', error }),
        )
      })
    }
    while (!disposed && !signal.aborted && Date.now() < deadline) {
      const policy = authority.getPolicy(candidate.taskId)
      if (policy === undefined || policy.suspended || !authority.isGuardActive()) {
        return { status: 'rejected' }
      }
      const version = policyVersion(policy)
      const current = options.getSchedule()
      if (current === undefined) return { status: 'unconfirmed' }
      const viewResult = await readWithinDeadline(() => current.view({ id: candidate.taskId }))
      if (viewResult.kind === 'stopped' || viewResult.kind === 'error') {
        return { status: 'unconfirmed' }
      }
      const view = viewResult.value
      if (!isRecord(view) || view.code === 'schedule_not_found') return { status: 'rejected' }
      if (!matchesPin(view.target, policy.targetPin)) return { status: 'rejected' }
      if (disposed || signal.aborted || Date.now() >= deadline) return { status: 'unconfirmed' }
      let receipt: Record<string, unknown> | undefined
      const historyFn = current.history
      if (typeof historyFn === 'function') {
        const history = await readWithinDeadline(() =>
          historyFn.call(current, { id: candidate.taskId, limit: 20 }),
        )
        if (history.kind === 'stopped') return { status: 'unconfirmed' }
        if (history.kind === 'ok') {
          receipt = receiptInHistory(history.value, candidate.messageId, candidate.sessionId)
        }
      }
      receipt ??= receiptInView(view, candidate.messageId, candidate.sessionId)
      if (receipt === undefined) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) return { status: 'unconfirmed' }
        await waitForChange(Math.min(remaining, RECEIPT_POLL_MS), signal)
        continue
      }
      const deliveredAt = Date.parse(String(receipt.deliveredAt))
      if (!Number.isFinite(deliveredAt)) return { status: 'rejected' }
      if (disposed || signal.aborted || Date.now() >= deadline) return { status: 'unconfirmed' }
      const bindingResult = await readWithinDeadline(() =>
        options.host.sessionBinding(candidate.sessionId),
      )
      if (bindingResult.kind === 'stopped') return { status: 'unconfirmed' }
      if (bindingResult.kind === 'error') return { status: 'unconfirmed' }
      const binding = bindingResult.value
      if (disposed || signal.aborted || Date.now() >= deadline) return { status: 'unconfirmed' }
      const latest = authority.getPolicy(candidate.taskId)
      if (latest === undefined || latest.suspended || !authority.isGuardActive()) {
        return { status: 'rejected' }
      }
      if (policyVersion(latest) !== version) continue
      if (deliveredAt <= latest.approvedAt) return { status: 'rejected' }
      if (
        binding === undefined ||
        binding.workspaceId !== latest.targetPin.workspaceId ||
        (latest.targetPin.kind === 'new_once' &&
          binding.sessionId !== latest.targetPin.sessionId) ||
        !samePreset(binding.agentPreset, latest.targetPin.agentPreset)
      ) {
        return { status: 'rejected' }
      }
      if (latest.targetPin.kind === 'new' && binding.createdAt <= latest.approvedAt) {
        return { status: 'rejected' }
      }
      return { status: 'confirmed', version, deliveredAt }
    }
    return { status: 'unconfirmed' }
  }

  const onPreStep = async (
    payload: SchedulePreStepPayload,
    next: () => Promise<SchedulePreStepDecision>,
  ): Promise<SchedulePreStepDecision> => {
    const decision = await next()
    if (disposed || decision.kind === 'reject') return decision
    const agentId = payload.agent?.id
    if (!nonEmptyString(agentId) || !Array.isArray(decision.messages)) return decision
    const candidates = new Map<
      string,
      { readonly taskId: string; readonly messageId: string; readonly sessionId: string }
    >()
    for (const message of decision.messages) {
      if (!isRecord(message) || !nonEmptyString(message.id)) continue
      if (!isRecord(message.source) || message.source.kind !== 'schedule') continue
      for (const taskId of scheduleMessageTaskIds(message)) {
        if (authority.getPolicy(taskId) === undefined) continue
        candidates.set(`${taskId}\u0000${message.id}`, {
          taskId,
          messageId: message.id.trim(),
          sessionId: agentId.trim(),
        })
      }
    }
    if (candidates.size === 0) return decision
    const deadline = Date.now() + timeoutMs
    const signal =
      payload.signal === undefined
        ? abortController.signal
        : AbortSignal.any([abortController.signal, payload.signal])
    const evaluated = await Promise.all(
      [...candidates.values()].map(async (candidate) => ({
        candidate,
        outcome: await checkOnce(candidate, deadline, signal),
      })),
    )
    for (const { candidate, outcome } of evaluated) {
      if (outcome.status !== 'confirmed' || disposed || signal.aborted) continue
      try {
        const latest = authority.getPolicy(candidate.taskId)
        if (
          latest === undefined ||
          latest.suspended ||
          !authority.isGuardActive() ||
          policyVersion(latest) !== outcome.version ||
          outcome.deliveredAt <= latest.approvedAt
        ) {
          continue
        }
        authority.attachAutomationGrant({
          taskId: candidate.taskId,
          sessionId: candidate.sessionId,
          occurrenceKey: candidate.messageId,
        })
      } catch (error) {
        warn(
          `automation policy: could not attach grant for ${candidate.taskId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
    return decision
  }

  const offPreStep = ctx.on?.(
    'agent/pre-step',
    ((payload: SchedulePreStepPayload, next: () => Promise<SchedulePreStepDecision>) =>
      onPreStep(payload, next)) as (...args: never[]) => unknown,
    { prepend: true },
  )
  const offChanged = ctx.on?.('schedule/changed', (() => notifyScheduleChanged()) as (
    ...args: never[]
  ) => unknown)

  return {
    get guardInstalled() {
      return enforceGuardCoverage()
    },
    onPreStep,
    notifyScheduleChanged,
    dispose: () => {
      if (disposed) return
      disposed = true
      abortController.abort()
      notifyScheduleChanged()
      offPreStep?.()
      offChanged?.()
      authority.setGuardVerifier(undefined)
      authority.setGuardActive(false)
      for (const restore of restores.splice(0).reverse()) restore()
    },
  }
}

/** Re-throw helper used by owner-facing wrappers to keep stable error codes. */
export function ensureGuardInstalled(runtime: AutomationPolicyRuntime): void {
  if (!runtime.guardInstalled) {
    throw new SessionToolsError(
      'schedule-guard-unavailable',
      'the Schedule edit guard is not installed; Automation policies are inactive',
    )
  }
}
