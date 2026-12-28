import type { JoinState } from './types.js'

export type AdminCall = (body: Record<string, unknown>) => Promise<Record<string, unknown>>

export function joinScanPayload(): Record<string, unknown> {
  return { action: 'join.scan' }
}

export function joinScanStopPayload(): Record<string, unknown> {
  return { action: 'join.scan.stop' }
}

export function joinRequestPayload(targetNodeId: string): Record<string, unknown> {
  return { action: 'join.request', targetNodeId }
}

export function joinConfirmPayload(code?: string): Record<string, unknown> {
  return { action: 'join.confirm', ...(code === undefined ? {} : { code }) }
}

export function joinPollPayload(): Record<string, unknown> {
  return { action: 'join.poll' }
}

export function joinCancelPayload(): Record<string, unknown> {
  return { action: 'join.cancel' }
}

export function joinApprovePayload(
  invitationId: string,
  code: string,
  proof: unknown,
): Record<string, unknown> {
  return { action: 'pair.approve', invitationId, code, proof }
}

export function joinDenyPayload(invitationId: string): Record<string, unknown> {
  return { action: 'pair.deny', invitationId }
}

export type JoinPresentation =
  | 'idle'
  | 'scanning'
  | 'confirm-code'
  | 'waiting-approval'
  | 'syncing'
  | 'success'
  | 'denied'
  | 'expired'
  | 'error'

export function joinPresentation(join: JoinState | undefined): {
  readonly state: JoinPresentation
  readonly retry: boolean
  readonly polling: boolean
} {
  switch (join?.stage) {
    case 'scanning':
      return { state: 'scanning', retry: false, polling: false }
    case 'requested':
      return { state: 'confirm-code', retry: false, polling: false }
    case 'awaiting-approval':
    case 'confirmed':
      return { state: 'waiting-approval', retry: false, polling: true }
    case 'syncing':
      return { state: 'syncing', retry: false, polling: true }
    case 'joined':
      return { state: 'success', retry: false, polling: false }
    case 'denied':
      return { state: 'denied', retry: true, polling: false }
    case 'expired':
      return { state: 'expired', retry: true, polling: false }
    case 'error':
      return { state: 'error', retry: true, polling: false }
    default:
      return { state: 'idle', retry: false, polling: false }
  }
}

export class LanJoinClient {
  constructor(private readonly call: AdminCall) {}

  private async state(payload: Record<string, unknown>): Promise<JoinState> {
    const result = await this.call(payload)
    const join = result.join
    if (typeof join !== 'object' || join === null) {
      throw new Error('Host returned no join state')
    }
    return join as JoinState
  }

  scan(): Promise<JoinState> {
    return this.state(joinScanPayload())
  }

  stopScan(): Promise<JoinState> {
    return this.state(joinScanStopPayload())
  }

  requestToJoin(targetNodeId: string): Promise<JoinState> {
    return this.state(joinRequestPayload(targetNodeId))
  }

  confirmCode(code?: string): Promise<JoinState> {
    return this.state(joinConfirmPayload(code))
  }

  poll(): Promise<JoinState> {
    return this.state(joinPollPayload())
  }

  approve(invitationId: string, code: string, proof: unknown): Promise<JoinState> {
    return this.state(joinApprovePayload(invitationId, code, proof))
  }

  async deny(invitationId: string): Promise<void> {
    await this.call(joinDenyPayload(invitationId))
  }

  cancel(): Promise<JoinState> {
    return this.state(joinCancelPayload())
  }
}
