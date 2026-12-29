import {
  API_BASE,
  type BridgeInteraction,
  type HostState,
  type OwnerRequestView,
  type OwnerVerificationHandle,
  type PeerState,
  type RemoteActionOutcome,
  type RemoteCatalog,
  type SessionOpenResult,
  type SessionUiSnapshot,
} from './types.js'

export class ApiError extends Error {
  override readonly name = 'ApiError'

  constructor(
    readonly code: string,
    message: string,
    readonly nodeId?: string,
  ) {
    super(message)
  }
}

interface ApiEnvelope {
  readonly ok?: boolean
  readonly error?: { readonly code?: string; readonly message?: string; readonly nodeId?: string }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        accept: 'application/json',
        ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init?.headers ?? {}),
      },
    })
  } catch (error) {
    throw new ApiError('network', error instanceof Error ? error.message : 'request failed')
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new ApiError('invalid-response', `HTTP ${String(response.status)}`)
  }
  const envelope = body as ApiEnvelope
  if (!response.ok || envelope.ok === false) {
    throw new ApiError(
      envelope.error?.code ?? `http-${String(response.status)}`,
      envelope.error?.message ?? `HTTP ${String(response.status)}`,
      envelope.error?.nodeId,
    )
  }
  return body as T
}

const get = <T>(path: string): Promise<T> => requestJson<T>(`${API_BASE}${path}`)
const post = <T>(path: string, body: unknown): Promise<T> =>
  requestJson<T>(`${API_BASE}${path}`, { method: 'POST', body: JSON.stringify(body) })

async function postWithSignal<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return await requestJson<T>(`${API_BASE}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
}

export async function fetchHostState(): Promise<HostState> {
  const data = await get<{
    configured: boolean
    activation?: string
    localNodeId?: string | null
    cluster?: HostState['cluster']
    admin?: HostState['admin']
    owner?: HostState['owner']
    join?: HostState['join']
    joinTargets?: HostState['joinTargets']
    joinAdmissions?: HostState['joinAdmissions']
  }>('/state')
  return {
    loaded: true,
    configured: data.configured === true,
    ...(data.activation === undefined ? {} : { activation: data.activation }),
    ...(typeof data.localNodeId === 'string' ? { localNodeId: data.localNodeId } : {}),
    ...(data.cluster === undefined ? {} : { cluster: data.cluster }),
    ...(data.admin === undefined ? {} : { admin: data.admin }),
    ...(data.owner === undefined ? {} : { owner: data.owner }),
    ...(data.join === undefined ? {} : { join: data.join }),
    ...(data.joinTargets === undefined ? {} : { joinTargets: data.joinTargets }),
    ...(data.joinAdmissions === undefined ? {} : { joinAdmissions: data.joinAdmissions }),
  }
}

export async function fetchCatalog(): Promise<{
  local?: RemoteCatalog
  peers: readonly PeerState[]
}> {
  const data = await get<{ local?: RemoteCatalog; peers?: PeerState[] }>('/catalog')
  return {
    ...(data.local === undefined ? {} : { local: data.local }),
    peers: data.peers ?? [],
  }
}

export async function fetchSession(
  nodeId: string,
  sessionId: string,
  afterSeq?: number,
  address?: {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  },
  beforeSeq?: number,
): Promise<SessionOpenResult> {
  const query = new URLSearchParams({ node: nodeId, sessionId })
  if (afterSeq !== undefined) query.set('afterSeq', String(afterSeq))
  if (beforeSeq !== undefined) query.set('beforeSeq', String(beforeSeq))
  if (address?.clusterId !== undefined) query.set('clusterId', address.clusterId)
  if (address?.profileId !== undefined) query.set('profileId', address.profileId)
  if (address?.instanceId !== undefined) query.set('instanceId', address.instanceId)
  const data = await get<{ result: SessionOpenResult }>(`/session?${query.toString()}`)
  return data.result
}

export async function promptSession(
  nodeId: string,
  sessionId: string,
  text: string,
  requestId: string,
  address?: {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  },
): Promise<{ requestId: string; outcome: string; code?: string; message?: string }> {
  const data = await post<{
    outcome: { requestId: string; outcome: string; code?: string; message?: string }
  }>('/prompt', {
    node: nodeId,
    sessionId,
    text,
    requestId,
    ...(address?.clusterId === undefined ? {} : { clusterId: address.clusterId }),
    ...(address?.profileId === undefined ? {} : { profileId: address.profileId }),
    ...(address?.instanceId === undefined ? {} : { instanceId: address.instanceId }),
  })
  return data.outcome
}

export async function stopSession(
  nodeId: string,
  sessionId: string,
  requestId: string,
  address?: {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  },
): Promise<{ requestId: string; outcome: string; code?: string; message?: string }> {
  const data = await post<{
    outcome: { requestId: string; outcome: string; code?: string; message?: string }
  }>('/stop', {
    node: nodeId,
    sessionId,
    requestId,
    ...(address?.clusterId === undefined ? {} : { clusterId: address.clusterId }),
    ...(address?.profileId === undefined ? {} : { profileId: address.profileId }),
    ...(address?.instanceId === undefined ? {} : { instanceId: address.instanceId }),
  })
  return data.outcome
}

export async function sessionAction(
  nodeId: string,
  body: Record<string, unknown>,
  address?: {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  },
  signal?: AbortSignal,
): Promise<RemoteActionOutcome> {
  const data = await postWithSignal<{ outcome: RemoteActionOutcome }>(
    '/action',
    {
      node: nodeId,
      ...body,
      ...(address?.clusterId === undefined ? {} : { clusterId: address.clusterId }),
      ...(address?.profileId === undefined ? {} : { profileId: address.profileId }),
      ...(address?.instanceId === undefined ? {} : { instanceId: address.instanceId }),
    },
    signal,
  )
  return data.outcome
}

export async function fetchSessionUi(
  nodeId: string,
  sessionId: string,
  kind: 'forge' | 'worktree',
  address?: {
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
  },
  revisit = false,
): Promise<SessionUiSnapshot> {
  const query = new URLSearchParams({ node: nodeId, sessionId, kind })
  if (revisit) query.set('revisit', '1')
  if (address?.clusterId !== undefined) query.set('clusterId', address.clusterId)
  if (address?.profileId !== undefined) query.set('profileId', address.profileId)
  if (address?.instanceId !== undefined) query.set('instanceId', address.instanceId)
  const data = await get<{ snapshot?: SessionUiSnapshot }>(`/session-ui?${query.toString()}`)
  return data.snapshot ?? { available: false, state: null }
}

export async function decideInteraction(
  nodeId: string,
  interactionId: string,
  value: unknown,
  proof?: unknown,
  requestId?: string,
): Promise<{ interaction: BridgeInteraction }> {
  const data = await post<{
    interaction?: BridgeInteraction
    outcome?: { readonly outcome?: string; readonly code?: string; readonly message?: string }
  }>('/decision', {
    node: nodeId,
    interactionId,
    value,
    ...(proof === undefined ? {} : { proof }),
    ...(requestId === undefined ? {} : { requestId }),
  })
  if (data.outcome !== undefined && data.outcome.outcome !== 'accepted') {
    throw new ApiError(
      data.outcome.code ?? 'delivery-unknown',
      data.outcome.message ?? 'decision delivery could not be confirmed',
      nodeId,
    )
  }
  if (data.interaction === undefined) {
    throw new ApiError('delivery-unknown', 'decision result was not confirmed', nodeId)
  }
  return { interaction: data.interaction }
}

export async function failOwnerRequest(
  requestId: string,
  code: string,
  message?: string,
): Promise<void> {
  await post('/owner/fail', {
    requestId,
    code,
    ...(message === undefined ? {} : { message }),
  })
}

export async function beginOwnerRegistration(label?: string): Promise<OwnerVerificationHandle> {
  const data = await post<{ handle: OwnerVerificationHandle }>('/owner/begin', {
    kind: 'registration',
    ...(label === undefined ? {} : { label }),
  })
  return data.handle
}

export async function beginOwnerAssertion(input: {
  readonly credentialId: string
  readonly binding?: unknown
  readonly interaction?: BridgeInteraction
  readonly interactionId?: string
  readonly node?: string
  readonly value?: unknown
}): Promise<OwnerVerificationHandle> {
  const data = await post<{ handle: OwnerVerificationHandle }>('/owner/begin', {
    kind: 'assertion',
    ...input,
  })
  return data.handle
}

export async function beginAdminAssertion(input: {
  readonly action: string
  readonly credentialId: string
  readonly registration?: unknown
  readonly targetCredentialId?: string
  readonly nodeId?: string
  readonly invitationId?: string
}): Promise<OwnerVerificationHandle> {
  const data = await post<{ handle: OwnerVerificationHandle }>('/admin/begin', input)
  return data.handle
}

export async function fetchOwnerRequest(requestId: string): Promise<OwnerRequestView> {
  const data = await get<{ request: OwnerRequestView }>(
    `/owner?id=${encodeURIComponent(requestId)}`,
  )
  return data.request
}

export async function adminAction<T = unknown>(body: Record<string, unknown>): Promise<T> {
  return await post<T>('/admin', body)
}

export interface RelationAddress {
  readonly nodeId?: string
  readonly profileId?: string
  readonly instanceId?: string
}

export async function fetchRelations(
  sessionId: string,
  address?: RelationAddress,
): Promise<{
  readonly kind: 'lead' | 'helper' | 'none'
  readonly rows: readonly {
    readonly nodeId: string
    readonly clusterId?: string
    readonly profileId?: string
    readonly instanceId?: string
    readonly workspaceId?: string
    readonly sessionId: string
    readonly title: string
    readonly role?: 'lead' | 'helper'
    readonly leadSessionId?: string
    readonly taskId?: string
    readonly status: 'active' | 'completed' | 'archived'
    readonly running: boolean
    readonly attention: boolean
    readonly attentionCount: number
    readonly updatedAt?: number
  }[]
}> {
  const query = new URLSearchParams({ sessionId })
  if (address?.nodeId !== undefined) query.set('node', address.nodeId)
  if (address?.profileId !== undefined) query.set('profileId', address.profileId)
  if (address?.instanceId !== undefined) query.set('instanceId', address.instanceId)
  const data = await get<{
    kind: 'lead' | 'helper' | 'none'
    rows?: readonly {
      readonly nodeId: string
      readonly clusterId?: string
      readonly profileId?: string
      readonly instanceId?: string
      readonly workspaceId?: string
      readonly sessionId: string
      readonly title: string
      readonly role?: 'lead' | 'helper'
      readonly leadSessionId?: string
      readonly taskId?: string
      readonly status: 'active' | 'completed' | 'archived'
      readonly running: boolean
      readonly attention: boolean
      readonly attentionCount: number
      readonly updatedAt?: number
    }[]
  }>(`/relations?${query.toString()}`)
  return { kind: data.kind, rows: data.rows ?? [] }
}

export async function waitForOwnerRequest(
  requestId: string,
  signal?: AbortSignal,
): Promise<OwnerRequestView> {
  const deadline = Date.now() + 125_000
  while (Date.now() < deadline) {
    if (signal?.aborted === true)
      throw new ApiError('cancelled', 'owner verification was cancelled')
    const view = await fetchOwnerRequest(requestId)
    if (view.state === 'completed') return view
    if (view.state === 'failed') {
      throw new ApiError(
        view.error?.code ?? 'verification-failed',
        view.error?.message ?? 'owner verification failed',
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
  throw new ApiError('timed-out', 'owner verification timed out')
}
