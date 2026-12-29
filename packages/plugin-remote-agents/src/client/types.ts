export const REMOTE_PANEL_ID = 'remote-agents-session'
export const API_BASE = '/api/plugins/dsh-studio-remote-agents'
export const WORKSPACES_FLAG_KEY = 'dsh.remoteAgents.workspacesOverride'
export const PREFERRED_OWNER_KEY = 'dsh.remoteAgents.preferredOwnerCredential'

export interface RemoteTarget {
  readonly nodeId: string
  readonly sessionId: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
  readonly workspaceId?: string
  readonly title?: string
  readonly role?: 'lead' | 'helper'
  readonly leadSessionId?: string
  readonly taskId?: string
}

export interface BridgeInteraction {
  readonly id: string
  readonly kind: 'approval' | 'question'
  readonly sessionId: string
  readonly requestId: string
  readonly toolName?: string
  readonly callId?: string
  readonly reason?: string
  readonly displayReason?: unknown
  readonly questions?: readonly unknown[]
  readonly wait?: { readonly callId?: string; readonly timed?: boolean }
  readonly timeout?: unknown
  readonly createdAt: number
  readonly expiresAt?: number
  readonly status: 'pending' | 'answered' | 'closed'
  readonly decision?: {
    readonly value: unknown
    readonly source: 'local-owner-ui' | 'remote-owner'
    readonly decidedAt: number
  }
}

export interface CatalogWorkspace {
  readonly id: string
  readonly title: string
  readonly path?: string
  readonly defaultEnvironmentId?: string
  readonly environment?: RemoteEnvironmentView
  readonly sessionIds: readonly string[]
}

export interface RemoteEnvironmentView {
  readonly id: string
  readonly resources: readonly { readonly kind: 'dir'; readonly path: string }[]
}

export interface RemotePresetDescriptor {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly broken?: string
  readonly isDefault?: boolean
}

export interface RemoteModelDescriptor {
  readonly provider: string
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly inputModalities?: readonly string[]
  readonly badge?: unknown
}

export interface RemoteCatalogCapabilities {
  readonly create: boolean
  readonly prompt: boolean
  readonly steer: boolean
  readonly stop: boolean
  readonly rename: boolean
  readonly fork: boolean
  readonly archive: boolean
  readonly unarchive: boolean
  readonly pin: boolean
  readonly unpin: boolean
  readonly reorder: boolean
  readonly search: boolean
  readonly queue: boolean
  readonly steerQueue: boolean
  readonly selectModel: boolean
  readonly command: boolean
  readonly attachment: boolean
  readonly upload: boolean
  readonly uploadImage: boolean
  readonly workspaceMutation: false
}

export interface RemoteActionOutcome {
  readonly requestId: string
  readonly sessionId: string
  readonly outcome: 'accepted' | 'refused' | 'unknown'
  readonly code?: string
  readonly message?: string
  readonly result?: unknown
}

export interface CatalogSession {
  readonly nodeId: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
  readonly sessionId: string
  readonly title: string
  readonly workspaceId?: string
  readonly parentSessionId?: string
  readonly origin?: string
  readonly running: boolean
  readonly blank?: boolean
  readonly archived: boolean
  readonly pinned?: boolean
  readonly status: 'active' | 'completed' | 'archived'
  readonly updatedAt?: number
  readonly cwd?: string
  readonly role?: 'lead' | 'helper'
  readonly leadSessionId?: string
  readonly taskId?: string
  readonly attention: boolean
  readonly attentionCount: number
  readonly projections?: {
    readonly kind: 'cached' | 'sequenced'
    readonly asOfSeq: number
    readonly values: Readonly<Record<string, unknown>>
  }
}

export interface ProjectionBaseline {
  readonly asOfSeq: number
  readonly values: Readonly<Record<string, unknown>>
}

export interface SessionUiSnapshot {
  readonly available: boolean
  readonly state: unknown | null
  readonly error?: { readonly code: string; readonly message: string }
}

export interface RemoteCatalog {
  readonly nodeId: string
  readonly hostName?: string
  readonly services?: {
    readonly controller: boolean
    readonly workspaceRegistry: boolean
  }
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
  readonly workspaces: readonly CatalogWorkspace[]
  readonly environments?: readonly RemoteEnvironmentView[]
  readonly presets?: readonly RemotePresetDescriptor[]
  readonly models?: readonly RemoteModelDescriptor[]
  readonly capabilities?: RemoteCatalogCapabilities
  readonly sessions: readonly CatalogSession[]
  readonly subagents: readonly CatalogSession[]
  readonly generatedAt: number
}

export interface PeerState {
  readonly nodeId: string
  readonly label: string
  readonly roles?: { readonly voter?: boolean; readonly worker?: boolean }
  readonly reachable: boolean
  readonly lastContact: number | null
  readonly stale?: boolean
  readonly checking?: boolean
  readonly catalog?: RemoteCatalog
  readonly error?: { readonly code: string; readonly message: string }
}

export interface OwnerDevice {
  readonly credentialId: string
  readonly publicKey: string
  readonly rpId: string
  readonly origin: string
  readonly label?: string
  readonly addedAt: number
}

export interface AdminStatus {
  readonly state?: string
  readonly configured?: boolean
  readonly rpId?: string
  readonly origin?: string
  readonly hasOwnerUi?: boolean
  readonly nodeId?: string
  readonly fingerprint?: string
  readonly clusterId?: string
  readonly role?: string
  readonly activeRole?: string
  readonly leaderId?: string | null
  readonly voters?: readonly string[]
  readonly workers?: readonly string[]
  readonly owners?: readonly OwnerDevice[]
  readonly trustedNodes?: readonly {
    readonly nodeId: string
    readonly fingerprint?: string
    readonly pairedAt?: number
  }[]
  readonly pendingPairings?: readonly {
    readonly invitationId: string
    readonly joinerNodeId: string
    readonly code?: string
    readonly joinerConfirmed?: boolean
    readonly joinerFingerprint?: string
    readonly inviterFingerprint?: string
    readonly expiresAt?: number
  }[]
  readonly candidates?: readonly {
    readonly nodeId: string
    readonly label?: string
    readonly host?: string
    readonly port?: number
    readonly seenAt?: number
  }[]
}

export interface OwnerStatus {
  readonly state: 'stopped' | 'running' | 'unavailable'
  readonly origin: string
  readonly rpId: string
  readonly url?: string
  readonly error?: { readonly code: string; readonly message: string }
}

export interface HostState {
  readonly loaded: boolean
  readonly configured: boolean
  readonly activation?: string
  readonly localNodeId?: string
  readonly cluster?: {
    readonly nodeId?: string
    readonly clusterId?: string
    readonly leaderId?: string | null
    readonly voters?: readonly string[]
    readonly workers?: readonly string[]
    readonly activeLeader?: boolean
    readonly term?: number
  }
  readonly admin?: AdminStatus
  readonly owner?: OwnerStatus
  readonly join?: JoinState
  readonly joinTargets?: readonly JoinTarget[]
  readonly joinAdmissions?: readonly JoinAdmission[]
  readonly error?: string
}

export interface JoinTarget {
  readonly nodeId: string
  readonly label: string
  readonly host: string
  readonly port: number
  readonly joinPort: number
  readonly publicKey: string
  readonly seenAt: number
}

export type JoinStage =
  | 'idle'
  | 'scanning'
  | 'requested'
  | 'awaiting-approval'
  | 'confirmed'
  | 'syncing'
  | 'joined'
  | 'denied'
  | 'expired'
  | 'error'

export interface JoinState {
  readonly active: boolean
  readonly stage: JoinStage
  readonly scanning: boolean
  readonly target?: JoinTarget
  readonly invitationId?: string
  readonly code?: string
  readonly expiresAt?: number
  readonly error?: { readonly code: string; readonly message: string }
}

export interface JoinAdmission {
  readonly invitationId: string
  readonly joinerNodeId: string
  readonly joinerLabel: string
  readonly state: 'approving' | 'pairing-committed' | 'unresolved' | 'approved'
  readonly endpoint?: { readonly host: string; readonly port: number }
}

export interface CatalogSnapshot {
  readonly loaded: boolean
  readonly checking?: boolean
  readonly local?: RemoteCatalog
  readonly peers: readonly PeerState[]
  readonly error?: string
}

export interface SessionOpenResult {
  readonly nodeId: string
  readonly clusterId?: string
  readonly profileId?: string
  readonly instanceId?: string
  readonly sessionId: string
  readonly title: string
  readonly hasOlder?: boolean
  readonly session: CatalogSession | null
  readonly history: readonly HistoryEvent[]
  readonly cursor: number
  readonly projections?: ProjectionBaseline
  readonly truncated: boolean
  readonly reset: boolean
  readonly capabilities: {
    readonly prompt: boolean
    readonly stop: boolean
    readonly history: boolean
    readonly fork: boolean
    readonly archive: boolean
    readonly attachments: boolean
  }
  readonly pendingInteractions: readonly BridgeInteraction[]
  readonly subagents: readonly CatalogSession[]
  readonly workspace?: CatalogWorkspace
}

export interface HistoryEvent {
  readonly seq: number
  readonly type: string
  readonly time?: number
  readonly data?: unknown
  readonly ignorable?: true
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: unknown
}

export interface OwnerVerificationHandle {
  readonly requestId: string
  readonly url: string
  readonly expiresAt: number
}

export interface OwnerRequestView {
  readonly requestId: string
  readonly kind: string
  readonly state: 'pending' | 'completed' | 'failed'
  readonly expiresAt: number
  readonly registration?: {
    readonly credentialId: string
    readonly publicKey: string
    readonly rpId: string
    readonly origin: string
    readonly userVerified: boolean
    readonly label?: string
  }
  readonly proof?: unknown
  readonly error?: { readonly code: string; readonly message: string }
}

export interface LayoutService {
  selectPanel(panelId: string | null): void
  readonly panelInfo?: {
    getSnapshot(): { readonly activePanelId: string | null }
    subscribe(listener: () => void): () => void
  }
}

export interface UiWorkspaceLike {
  openSession(sessionId: string): void
  startSession?(workspaceId?: string, options?: unknown): void
  editProject?(workspaceId: string): void
  pickDirectory?(): Promise<string | null>
  archiveSession?(sessionId: string, options?: { stopActivity?: boolean }): Promise<void>
  unarchiveSession?(sessionId: string): Promise<void>
  pinSession?(sessionId: string): Promise<void>
  unpinSession?(sessionId: string): Promise<void>
}

export interface LocalWorkspaceRow {
  readonly workspaceId: string
  readonly title: string
  readonly path?: string
  readonly sessionIds: readonly string[]
}

export interface LocalWorkspaceSnapshot {
  readonly items: readonly LocalWorkspaceRow[]
  readonly pinnedSessionIds: readonly string[]
  readonly archivedSessionIds: readonly string[]
  readonly state?: string
  readonly error?: unknown
}

export interface LocalWorkspacesService {
  readonly list: {
    getSnapshot(): LocalWorkspaceSnapshot
    subscribe(listener: () => void): () => void
  }
  create?(input: { readonly path: string }): Promise<unknown>
  rename?(workspaceId: string, title: string): Promise<unknown>
  delete?(workspaceId: string): Promise<void>
  insertBefore?(workspaceId: string, beforeWorkspaceId?: string): Promise<void>
  insertSessionBefore?(
    workspaceId: string,
    sessionId: string,
    beforeSessionId?: string,
  ): Promise<unknown>
  archiveSession?(sessionId: string): Promise<void>
  unarchiveSession?(sessionId: string): Promise<void>
  pinSession?(sessionId: string): Promise<void>
  unpinSession?(sessionId: string): Promise<void>
}

export interface SessionRenameOutcome {
  readonly ok: boolean
  readonly error?: { readonly message?: string }
}

export interface SessionsService {
  using<T>(
    target: string,
    options: { readonly source: string },
    operation: (reference: {
      readonly binding: {
        readonly session: {
          rename(title: string): Promise<SessionRenameOutcome>
        }
      }
    }) => T | Promise<T>,
  ): Promise<T>
}

export interface SlotsService {
  inject(declaration: string | readonly string[], callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: (props: never) => unknown): () => void
  entries?(name: string): readonly unknown[]
}

export interface SessionPanelActivitiesService {
  register(activity: {
    readonly id: string
    readonly order?: number
    readonly title: () => string
    readonly observe: (sessionId: string) => {
      getSnapshot(): readonly unknown[]
      subscribe(listener: () => void): () => void
    }
  }): () => void
}

export interface ClientScope {
  get(name: string): unknown
  inject(deps: readonly string[], callback: (scope: ClientScope) => void): unknown
  effect(callback: () => unknown, label?: string): unknown
}

export interface ClientContext extends ClientScope {
  on?(event: string, listener: (...args: unknown[]) => unknown): () => void
}
