/**
 * Shared explicit cybersecurity-policy refusal facts. The native DSH local
 * child diagnostic is the only trusted provider form; the persisted record
 * error is an engine-generated canonical prefix, never arbitrary prose.
 */
export const CYBER_POLICY_CODE = 'CYBER_POLICY'
export const CYBER_POLICY_ERROR_PREFIX =
  'CYBER_POLICY: the provider refused this review under its cybersecurity policy'
const NATIVE_POLICY_DIAGNOSTIC =
  /^Subagent failure \(code: CYBER_POLICY(?:; HTTP status: \d{3})?\)$/u

/** Whether a trusted native result diagnostic explicitly names CYBER_POLICY. */
export function isCyberPolicyDiagnostic(value: unknown): boolean {
  return typeof value === 'string' && NATIVE_POLICY_DIAGNOSTIC.test(value.trim())
}

/** Render the native DSH failure diagnostic for an explicit structured code. */
export function cyberPolicyDiagnostic(code: unknown, status?: unknown): string | undefined {
  if (code !== CYBER_POLICY_CODE) return undefined
  const statusText =
    typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
      ? `; HTTP status: ${String(status)}`
      : ''
  return `Subagent failure (code: ${CYBER_POLICY_CODE}${statusText})`
}

/** The engine-generated bounded error persisted on a policy refusal record. */
export function cyberPolicyError(error: string): string {
  return `${CYBER_POLICY_ERROR_PREFIX} (${error}); no approval was produced; inspect the requested objective, authorized scope, expected behavior, and supporting evidence before a revised review or operator-confirmed recovery`
}

/** Whether a persisted review record is a canonical confirmed policy refusal. */
export function isCyberPolicyRecord(record: {
  readonly verdict?: unknown
  readonly failureClass?: unknown
  readonly error?: unknown
}): boolean {
  return (
    record.verdict === 'ERROR' &&
    record.failureClass === 'permission' &&
    typeof record.error === 'string' &&
    record.error.startsWith(CYBER_POLICY_ERROR_PREFIX)
  )
}

/** The bounded operator explanation for a confirmed refusal record. */
export function cyberPolicyGuidance(input: {
  readonly change: string
  readonly unit: string
  readonly reviewer?: string
  readonly digest: string
  readonly recordPath: string
  readonly runId?: string
}): string {
  return `CYBER_POLICY permission refusal for ${input.change} ${input.unit}${input.reviewer === undefined ? '' : ` by reviewer "${input.reviewer}"`}: the provider refused review (digest ${input.digest}, record ${input.recordPath}); no approval was produced and unchanged redispatch is suspended. A revised eligible review or operator-confirmed /workflows retry-policy ${input.runId ?? '<runId>'} after external resolution can start a new round. Inspect the objective, scope, expected behavior, and evidence; the exact trigger is unknown and provider classification is external.`
}

/** One host-owned, single-use policy recovery authorization's binding facts. */
export interface PolicyRecoveryBinding {
  readonly workspace: string
  readonly change: string
  readonly rule: string
  readonly recordPath: string
  readonly recordDigest: string
  readonly recordError: string
  readonly inputDigest: string
  readonly reviewerFingerprint: string
}

/** The reviewer identity a recovery confirmation binds, separate from its routing. */
export function policyReviewerFingerprint(reviewer: {
  readonly id: string
  readonly provider: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly agentOptions?: Readonly<Record<string, unknown>>
}): string {
  return JSON.stringify([
    reviewer.id,
    reviewer.provider,
    reviewer.model ?? null,
    reviewer.reasoningEffort ?? null,
    reviewer.agentOptions ?? null,
  ])
}

/** The exact refusal and activation binding an operator confirmation covers. */
export function policyRecoveryBindingKey(binding: PolicyRecoveryBinding): string {
  return JSON.stringify([
    binding.workspace,
    binding.change,
    binding.rule,
    binding.recordPath,
    binding.recordDigest,
    binding.recordError,
    binding.inputDigest,
    binding.reviewerFingerprint,
  ])
}

interface PolicyRecoveryEntry {
  readonly key: string
  runId?: string
}

/** Host-lifetime, single-use, in-memory confirmation records. */
export interface PolicyRecoveryStore {
  /** Remember one deliberate operator confirmation for the exact binding. */
  authorize(binding: PolicyRecoveryBinding): void
  /** Bind one unbound confirmation to the round it admitted. */
  bind(binding: PolicyRecoveryBinding, runId: string): boolean
  /**
   * Whether an unconsumed confirmation matches this refusal. Without `runId`
   * only an unbound confirmation matches an admission check; with `runId` only
   * the confirmation bound to that admitted round matches the dispatch.
   */
  match(binding: PolicyRecoveryBinding, runId?: string): boolean
  /** Atomically consume one matching confirmation immediately before dispatch. */
  consume(binding: PolicyRecoveryBinding, runId?: string): boolean
  /** Whether one admitted run carries a bound recovery authorization. */
  boundTo(runId: string): boolean
  /** Discard a confirmation that could not be dispatched. */
  revoke(binding: PolicyRecoveryBinding, runId?: string): void
}

export function createPolicyRecoveryStore(): PolicyRecoveryStore {
  const authorizations: PolicyRecoveryEntry[] = []
  const matches = (entry: PolicyRecoveryEntry, key: string, runId?: string): boolean =>
    entry.key === key && (runId === undefined ? entry.runId === undefined : entry.runId === runId)
  const remove = (key: string, runId?: string): boolean => {
    const index = authorizations.findIndex((entry) => matches(entry, key, runId))
    if (index < 0) return false
    authorizations.splice(index, 1)
    return true
  }
  return {
    authorize(binding) {
      authorizations.push({ key: policyRecoveryBindingKey(binding) })
    },
    bind(binding, runId) {
      const key = policyRecoveryBindingKey(binding)
      const entry = authorizations.find((candidate) => matches(candidate, key))
      if (entry === undefined) return false
      entry.runId = runId
      return true
    },
    match(binding, runId) {
      const key = policyRecoveryBindingKey(binding)
      return authorizations.some((entry) => matches(entry, key, runId))
    },
    consume(binding, runId) {
      return remove(policyRecoveryBindingKey(binding), runId)
    },
    boundTo(runId) {
      return authorizations.some((entry) => entry.runId === runId)
    },
    revoke(binding, runId) {
      remove(policyRecoveryBindingKey(binding), runId)
    },
  }
}
