import { describe, expect, it } from 'vitest'
import {
  isHindsightOwnerCeremonyEvidence,
  isHindsightTwoVoterFailoverEvidence,
} from '../lib/hindsight-acceptance-contract.ts'

describe('Hindsight acceptance evidence contract', () => {
  it('requires an interactive production owner WebAuthn ceremony', () => {
    const valid = {
      kind: 'interactive-webauthn',
      registration: 'completed',
      verification: 'owner-approval-broker',
      assertionsApproved: 5,
      operations: [
        'hindsight.initialize',
        'hindsight.credential.write',
        'hindsight.settings.update',
      ],
    }
    expect(isHindsightOwnerCeremonyEvidence(valid)).toBe(true)
    expect(
      isHindsightOwnerCeremonyEvidence({
        ...valid,
        kind: 'in-process-broker',
        verification: 'acceptance-owner://',
      }),
    ).toBe(false)
    expect(isHindsightOwnerCeremonyEvidence({ ...valid, registration: 'pending' })).toBe(false)
    expect(isHindsightOwnerCeremonyEvidence({ ...valid, assertionsApproved: 2 })).toBe(false)
    expect(
      isHindsightOwnerCeremonyEvidence({ ...valid, operations: ['hindsight.initialize'] }),
    ).toBe(false)
    expect(isHindsightOwnerCeremonyEvidence(undefined)).toBe(false)
  })

  it('requires an exercised authenticated peer transport for two-voter failover', () => {
    const valid = {
      peerTransport: {
        kind: 'authenticated-peer-rpc',
        exercised: true,
        pcCount: 2,
        remoteRequests: 3,
      },
      crossPcRemovalAutomated: true,
      restoreBeforeServingVerified: true,
      yieldingVerified: true,
    }
    expect(isHindsightTwoVoterFailoverEvidence(valid)).toBe(true)
    expect(
      isHindsightTwoVoterFailoverEvidence({
        pcCount: 2,
        implementation: 'ClusterPluginService+CapabilityFailoverController',
        restoreBeforeServingVerified: true,
        yieldingVerified: true,
        crossPcRemovalAutomated: false,
      }),
    ).toBe(false)
    expect(
      isHindsightTwoVoterFailoverEvidence({
        ...valid,
        peerTransport: { ...valid.peerTransport, exercised: false },
      }),
    ).toBe(false)
    expect(
      isHindsightTwoVoterFailoverEvidence({
        ...valid,
        peerTransport: { ...valid.peerTransport, remoteRequests: 0 },
      }),
    ).toBe(false)
    expect(isHindsightTwoVoterFailoverEvidence({ ...valid, crossPcRemovalAutomated: false })).toBe(
      false,
    )
  })
})
