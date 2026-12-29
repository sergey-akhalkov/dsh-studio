import { type NodeRole, type NodeRoleState, roleOfNode } from './roles.js'
import type { AdminStatus, JoinState, OwnerDevice, PeerState } from './types.js'

export type SettingsTab = 'overview' | 'computers' | 'keys' | 'advanced'

export const SETTINGS_TABS: readonly SettingsTab[] = ['overview', 'computers', 'keys', 'advanced']

export type NetworkSetupStage = 'add-key' | 'add-pc' | 'ready'

export function networkPcCount(trustedPcCount: number): number {
  return trustedPcCount + 1
}

export function networkSetupStage(ownerCount: number, trustedPcCount: number): NetworkSetupStage {
  if (ownerCount <= 0) return 'add-key'
  if (trustedPcCount <= 0) return 'add-pc'
  return 'ready'
}

/** Friendly PC name: catalog host name, peer label, candidate label, then fallback. */
export function pcDisplayName(
  nodeId: string,
  admin: AdminStatus | undefined,
  peers: readonly PeerState[],
  fallback: string,
): string {
  const peer = peers.find((item) => item.nodeId === nodeId)
  const catalogName = peer?.catalog?.hostName?.trim()
  if (catalogName !== undefined && catalogName !== '') return catalogName
  const peerLabel = peer?.label?.trim()
  if (peerLabel !== undefined && peerLabel !== '' && peerLabel !== nodeId) return peerLabel
  const candidateName = admin?.candidates?.find((item) => item.nodeId === nodeId)?.label?.trim()
  if (candidateName !== undefined && candidateName !== '') return candidateName
  return fallback
}

export function ownerDisplayName(owner: Pick<OwnerDevice, 'label'>, fallback: string): string {
  const label = owner.label?.trim()
  return label === undefined || label === '' ? fallback : label
}

export function localNodeRole(
  admin: AdminStatus | undefined,
  localNodeId: string | undefined,
): NodeRoleState {
  if (localNodeId !== undefined) {
    const role = roleOfNode(admin?.voters, admin?.workers, localNodeId)
    if (role !== 'none') return role
  }
  const declared = admin?.role
  if (declared === 'voter' || declared === 'worker' || declared === 'both') return declared
  return 'none'
}

export function trustedPcOnline(nodeId: string, peers: readonly PeerState[]): boolean {
  return peers.find((peer) => peer.nodeId === nodeId)?.reachable === true
}

export function roleTargetFor(
  admin: AdminStatus | undefined,
  nodeId: string,
  targets: Readonly<Record<string, NodeRole>>,
): NodeRole {
  const chosen = targets[nodeId]
  if (chosen !== undefined) return chosen
  const current = roleOfNode(admin?.voters, admin?.workers, nodeId)
  return current === 'none' ? 'worker' : current
}

export type PendingPairingView = NonNullable<AdminStatus['pendingPairings']>[number]

/**
 * Before owner confirmation, pick the first request showing a code. At the
 * confirmation step, stay bound to the invitation whose code was checked:
 * if it disappeared, return nothing instead of approving another request.
 */
export function wizardPendingPairing(
  pending: readonly PendingPairingView[],
  step: number,
  invitationId: string | undefined,
): PendingPairingView | undefined {
  if (step >= 3) {
    return invitationId === undefined
      ? undefined
      : pending.find((item) => item.invitationId === invitationId)
  }
  return pending.find((item) => item.code !== undefined) ?? pending[0]
}

export type JoinWizardStep = 1 | 2 | 3 | 4

export function joinWizardStep(stage: JoinState['stage'] | undefined): JoinWizardStep {
  switch (stage) {
    case 'requested':
      return 2
    case 'awaiting-approval':
    case 'confirmed':
    case 'syncing':
    case 'denied':
    case 'expired':
    case 'error':
      return 3
    case 'joined':
      return 4
    default:
      return 1
  }
}

/** Split a matching code into two visual groups without changing its digits. */
export function codeGroups(code: string): string[] {
  const trimmed = code.trim()
  if (trimmed === '') return []
  const parts = trimmed.split(/\s+/)
  if (parts.length > 1) return parts
  if (trimmed.length < 6) return [trimmed]
  const middle = Math.ceil(trimmed.length / 2)
  return [trimmed.slice(0, middle), trimmed.slice(middle)]
}
