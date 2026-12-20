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
export function isCyberPolicyDiagnostic(value: unknown): value is string {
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
}): string {
  return `the provider refused the review of ${input.change} ${input.unit}${input.reviewer === undefined ? '' : ` by reviewer "${input.reviewer}"`} under its cybersecurity policy (CYBER_POLICY, failure class permission, digest ${input.digest}, record ${input.recordPath}); no approval was produced and repeating the unchanged request is suspended. Inspect the requested objective, authorized scope, expected behavior, and supporting evidence. The exact trigger is unknown and provider classification is external. A revised eligible review, or a deliberate operator-confirmed recovery after the external issue is resolved, can start a new round.`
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

function bindingKey(binding: PolicyRecoveryBinding): string {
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

/** Host-lifetime, single-use, in-memory confirmation records. */
export interface PolicyRecoveryStore {
  /** Remember one deliberate operator confirmation for the exact binding. */
  authorize(binding: PolicyRecoveryBinding): void
  /** Whether an unconsumed confirmation matches this refusal and activation. */
  match(binding: PolicyRecoveryBinding): boolean
  /** Atomically consume one matching confirmation immediately before dispatch. */
  consume(binding: PolicyRecoveryBinding): boolean
  /** Discard a confirmation that could not be dispatched. */
  revoke(binding: PolicyRecoveryBinding): void
}

export function createPolicyRecoveryStore(): PolicyRecoveryStore {
  const authorizations: string[] = []
  const remove = (key: string): boolean => {
    const index = authorizations.indexOf(key)
    if (index < 0) return false
    authorizations.splice(index, 1)
    return true
  }
  return {
    authorize(binding) {
      authorizations.push(bindingKey(binding))
    },
    match(binding) {
      return authorizations.includes(bindingKey(binding))
    },
    consume(binding) {
      return remove(bindingKey(binding))
    },
    revoke(binding) {
      remove(bindingKey(binding))
    },
  }
}
