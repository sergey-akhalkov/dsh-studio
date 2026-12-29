import { describe, expect, it } from 'vitest'
import {
  codeGroups,
  joinWizardStep,
  localNodeRole,
  networkPcCount,
  networkSetupStage,
  ownerDisplayName,
  pcDisplayName,
  roleTargetFor,
  SETTINGS_TABS,
  trustedPcOnline,
  wizardPendingPairing,
} from '../../src/client/settings-model.js'
import type { AdminStatus, JoinState, PeerState } from '../../src/client/types.js'

function peer(overrides: Partial<PeerState> = {}): PeerState {
  return {
    nodeId: 'node-a',
    label: 'LABEL',
    reachable: true,
    lastContact: null,
    ...overrides,
  }
}

function admin(overrides: Partial<AdminStatus> = {}): AdminStatus {
  return { configured: true, ...overrides }
}

describe('remote-agents settings model', () => {
  it('keeps the four user-facing sections in a stable order', () => {
    expect(SETTINGS_TABS).toEqual(['overview', 'computers', 'keys', 'advanced'])
  })

  it('derives the setup checklist stage from keys and trusted PCs', () => {
    expect(networkSetupStage(0, 0)).toBe('add-key')
    expect(networkSetupStage(1, 0)).toBe('add-pc')
    expect(networkSetupStage(1, 1)).toBe('ready')
    expect(networkSetupStage(2, 3)).toBe('ready')
    expect(networkPcCount(0)).toBe(1)
    expect(networkPcCount(2)).toBe(3)
  })

  it('resolves friendly PC names without exposing a node id', () => {
    const catalogName = peer({
      nodeId: 'node-a',
      label: 'label',
      catalog: { hostName: 'NEURO' } as PeerState['catalog'],
    })
    expect(pcDisplayName('node-a', undefined, [catalogName], 'Unnamed PC')).toBe('NEURO')
    expect(
      pcDisplayName(
        'node-a',
        undefined,
        [peer({ nodeId: 'node-a', label: 'NEURO-lab', catalog: undefined })],
        'Unnamed PC',
      ),
    ).toBe('NEURO-lab')
    const candidate = admin({ candidates: [{ nodeId: 'node-b', label: 'Studio' }] })
    expect(pcDisplayName('node-b', candidate, [], 'Unnamed PC')).toBe('Studio')
    expect(pcDisplayName('node-c', candidate, [], 'Unnamed PC')).toBe('Unnamed PC')
    expect(
      pcDisplayName('node-a', undefined, [peer({ nodeId: 'node-a', label: '  ' })], 'Unnamed PC'),
    ).toBe('Unnamed PC')
    expect(
      pcDisplayName(
        'node-a',
        undefined,
        [peer({ nodeId: 'node-a', label: 'node-a' })],
        'Unnamed PC',
      ),
    ).toBe('Unnamed PC')
    const withCandidate = admin({ candidates: [{ nodeId: 'node-a', label: 'Studio' }] })
    expect(
      pcDisplayName(
        'node-a',
        withCandidate,
        [peer({ nodeId: 'node-a', label: 'node-a' })],
        'Unnamed PC',
      ),
    ).toBe('Studio')
  })

  it('falls back to a readable key name when an owner label is absent', () => {
    expect(ownerDisplayName({ label: 'YubiKey 5' }, 'Unnamed key')).toBe('YubiKey 5')
    expect(ownerDisplayName({ label: '  ' }, 'Unnamed key')).toBe('Unnamed key')
    expect(ownerDisplayName({}, 'Unnamed key')).toBe('Unnamed key')
  })

  it('maps local and trusted roles, leadership fallbacks and online state', () => {
    const withRoles = admin({ voters: ['node-a'], workers: ['node-b'], role: 'voter' })
    expect(localNodeRole(withRoles, 'node-a')).toBe('voter')
    expect(localNodeRole(admin({ role: 'both' }), 'node-x')).toBe('both')
    expect(localNodeRole(admin(), 'node-x')).toBe('none')
    expect(roleTargetFor(withRoles, 'node-b', {})).toBe('worker')
    expect(roleTargetFor(admin({ voters: ['node-a'] }), 'node-a', {})).toBe('voter')
    expect(roleTargetFor(withRoles, 'node-b', { 'node-b': 'both' })).toBe('both')
    expect(trustedPcOnline('node-b', [peer({ nodeId: 'node-b', reachable: true })])).toBe(true)
    expect(trustedPcOnline('node-b', [peer({ nodeId: 'node-b', reachable: false })])).toBe(false)
    expect(trustedPcOnline('node-b', [])).toBe(false)
  })

  it('maps join stages and verification codes to wizard steps', () => {
    const stage = (value: NonNullable<JoinState['stage']>): JoinState['stage'] => value
    expect(joinWizardStep(stage('idle'))).toBe(1)
    expect(joinWizardStep(stage('scanning'))).toBe(1)
    expect(joinWizardStep(stage('requested'))).toBe(2)
    expect(joinWizardStep(stage('awaiting-approval'))).toBe(3)
    expect(joinWizardStep(stage('syncing'))).toBe(3)
    expect(joinWizardStep(stage('joined'))).toBe(4)
    expect(joinWizardStep(stage('denied'))).toBe(3)
    expect(joinWizardStep(stage('expired'))).toBe(3)
    expect(joinWizardStep(stage('error'))).toBe(3)
    expect(codeGroups('482917')).toEqual(['482', '917'])
    expect(codeGroups('482 917')).toEqual(['482', '917'])
    expect(codeGroups('12345')).toEqual(['12345'])
    expect(codeGroups('  ')).toEqual([])
  })

  it('binds owner confirmation to the checked invitation only', () => {
    const pending = [
      { invitationId: 'inv-a', joinerNodeId: 'node-a', code: '111111' },
      { invitationId: 'inv-b', joinerNodeId: 'node-b', code: '222222' },
      { invitationId: 'inv-c', joinerNodeId: 'node-c' },
    ]
    expect(wizardPendingPairing(pending, 2, undefined)?.invitationId).toBe('inv-a')
    expect(wizardPendingPairing(pending, 3, 'inv-b')?.invitationId).toBe('inv-b')
    expect(wizardPendingPairing(pending, 3, 'inv-gone')).toBeUndefined()
    expect(wizardPendingPairing(pending, 3, undefined)).toBeUndefined()
    expect(wizardPendingPairing([], 2, undefined)).toBeUndefined()
  })
})
