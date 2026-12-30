import type { PresentationOrderStore } from './presentation-order.js'
import type { RemoteExpansionStore } from './workspace-expansion.js'

export interface RemotePcView {
  readonly nodeId: string
  readonly label: string
  readonly reachable: boolean
  readonly lastContact: number | null
  readonly role?: string
}

export interface RemoteWorkspaceItem {
  readonly workspaceId: string
  readonly title: string
  readonly path?: string
  readonly sessionIds: readonly string[]
  readonly defaultEnvironmentId?: string
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly remote?: {
    readonly nodeId?: string
    readonly hostName?: string
    readonly workspaceId?: string
    readonly reachable?: boolean
  }
}

export interface RemoteRowCue {
  readonly pcNodeId: string
  readonly pcLabel: string
  readonly workspaceLabel: string
  readonly tooltip: string
  readonly ariaLabel: string
}

export interface NativeWorkspacesRuntime {
  readonly t: (key: string, params?: Record<string, unknown>) => string
  readonly pcSource: {
    getSnapshot(): readonly RemotePcView[]
    subscribe(listener: () => void): () => void
  }
  readonly orderStore: PresentationOrderStore
  readonly remoteExpansion: RemoteExpansionStore
  splitWorkspaces<T extends RemoteWorkspaceItem>(
    items: readonly T[],
  ): { readonly local: T[]; readonly remoteByPc: Map<string, T[]> }
  displayTitle(item: RemoteWorkspaceItem): string
  isRemoteWorkspaceId(workspaceId: string): boolean
  reorderRemoteSession(
    workspaceId: string,
    sessionId: string,
    beforeSessionId?: string,
  ): Promise<unknown>
  notifyArchivedNotOpenable(): void
}
