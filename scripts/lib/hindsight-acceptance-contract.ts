/** Shared release-blocking live checks and evidence rules for Hindsight acceptance. */

export const REQUIRED_LIVE_CHECKS: ReadonlyArray<readonly [string, string]> = [
  ['candidate-build', 'install'],
  ['candidate-install', 'install'],
  ['runtime-staging', 'runtime'],
  ['standalone-retain', 'standalone'],
  ['standalone-restart-recall', 'standalone'],
  ['standalone-forced-stop-recall', 'standalone'],
  ['standalone-corrupt-locked-refusal', 'standalone'],
  ['cluster-isolation', 'cluster'],
  ['diagnose-gateway-writer', 'gateway'],
  ['row-disable', 'row'],
  ['webhook-delivery-rotate-delete', 'webhook'],
  ['pending-processing-webhook-ops', 'webhook'],
  ['full-generation-publish', 'backup'],
  ['sentinel-absence', 'sanitization'],
  ['restore-matching-sidecar', 'restore'],
  ['restore-missing-sidecar', 'restore'],
  ['restore-restart-idempotent', 'restore'],
  ['conflict-merge', 'merge'],
  ['settings-owner-flow', 'settings'],
  ['two-voter-failover-return', 'failover'],
]

export const OWNER_CEREMONY_OPERATIONS = [
  'hindsight.initialize',
  'hindsight.credential.write',
  'hindsight.settings.update',
] as const

export interface HindsightOwnerCeremonyEvidence {
  readonly kind: 'interactive-webauthn'
  readonly registration: 'completed'
  readonly verification: 'owner-approval-broker'
  readonly assertionsApproved: number
  readonly operations: readonly string[]
}

export interface HindsightTwoVoterFailoverEvidence {
  readonly peerTransport: {
    readonly kind: 'authenticated-peer-rpc'
    readonly exercised: true
    readonly pcCount: number
    readonly remoteRequests: number
  }
  readonly crossPcRemovalAutomated: true
  readonly restoreBeforeServingVerified: true
  readonly yieldingVerified: true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isHindsightOwnerCeremonyEvidence(
  value: unknown,
): value is HindsightOwnerCeremonyEvidence {
  if (!isRecord(value)) return false
  if (
    value.kind !== 'interactive-webauthn' ||
    value.registration !== 'completed' ||
    value.verification !== 'owner-approval-broker'
  ) {
    return false
  }
  if (
    typeof value.assertionsApproved !== 'number' ||
    !Number.isInteger(value.assertionsApproved) ||
    value.assertionsApproved < OWNER_CEREMONY_OPERATIONS.length
  ) {
    return false
  }
  const operations = value.operations
  if (!Array.isArray(operations) || !operations.every((item) => typeof item === 'string')) {
    return false
  }
  return OWNER_CEREMONY_OPERATIONS.every((operation) => operations.includes(operation))
}

export function isHindsightTwoVoterFailoverEvidence(
  value: unknown,
): value is HindsightTwoVoterFailoverEvidence {
  if (!isRecord(value)) return false
  const transport = value.peerTransport
  if (!isRecord(transport)) return false
  if (
    transport.kind !== 'authenticated-peer-rpc' ||
    transport.exercised !== true ||
    typeof transport.pcCount !== 'number' ||
    transport.pcCount < 2 ||
    typeof transport.remoteRequests !== 'number' ||
    !Number.isInteger(transport.remoteRequests) ||
    transport.remoteRequests <= 0
  ) {
    return false
  }
  return (
    value.crossPcRemovalAutomated === true &&
    value.restoreBeforeServingVerified === true &&
    value.yieldingVerified === true
  )
}

/** Evidence required for a required check to count as passed at release time. */
export function hindsightCheckEvidenceProblem(check: Record<string, unknown>): string | undefined {
  if (check.required === false || check.status !== 'passed') return undefined
  const details = isRecord(check.details) ? check.details : undefined
  if (check.id === 'settings-owner-flow') {
    if (details === undefined || !isHindsightOwnerCeremonyEvidence(details.ownerCeremony)) {
      return 'required acceptance check settings-owner-flow has no verified interactive WebAuthn owner ceremony evidence'
    }
  }
  if (check.id === 'two-voter-failover-return') {
    if (details === undefined || !isHindsightTwoVoterFailoverEvidence(details.failoverEvidence)) {
      return 'required acceptance check two-voter-failover-return has no authenticated remote peer transport evidence'
    }
  }
  return undefined
}
