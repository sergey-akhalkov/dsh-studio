import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionSpawnAuthority } from '../../src/host/grant-authority.js'
import { OwnerConsentService } from '../../src/host/owner-consent.js'
import { rootSessionToolDefinitions, SessionToolsHost } from '../../src/host/session-tools.js'
import {
  type OwnerGrantRequest,
  type RemoteRootSessionTransport,
  ROOT_SESSION_OPERATIONS,
} from '../../src/host/types.js'

interface Question {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly options?: readonly { readonly label: string; readonly description?: string }[]
  readonly multiSelect?: boolean
  readonly intent?: {
    readonly kind: string
    readonly approve: string
    readonly reject: string
    readonly display?: {
      readonly question: { readonly en: string; readonly [locale: string]: string }
      readonly detail?: { readonly en: string; readonly [locale: string]: string }
      readonly approve?: { readonly en: string; readonly [locale: string]: string }
    }
  }
}

interface AskRequest {
  readonly agent?: unknown
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly questions: readonly Question[]
}

interface AskResult {
  readonly answers: readonly {
    readonly id: string
    readonly selected: readonly string[]
    readonly custom?: string
  }[]
}

type AskHandler = (request: AskRequest) => Promise<AskResult>

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function answerFor(request: AskRequest, label: string): AskResult {
  const question = request.questions[0]
  return { answers: [{ id: question?.id ?? '', selected: [label] }] }
}

function allow(request: AskRequest): Promise<AskResult> {
  return Promise.resolve(
    answerFor(request, request.questions[0]?.intent?.approve ?? 'Allow access'),
  )
}

function questionError(code: string): Error {
  return Object.assign(new Error(code), { name: 'UserQuestionError', code })
}

function grant(
  expiresAt = 10_000_000,
  overrides: Partial<OwnerGrantRequest> = {},
): OwnerGrantRequest {
  return {
    sessionId: 'caller',
    operations: [...ROOT_SESSION_OPERATIONS],
    allowedNodeIds: ['local'],
    allowedWorkspaceIds: ['ws1'],
    maxActiveChildren: 5,
    maxTotalSpawns: 10,
    maxSpawnsPerMinute: 10,
    remainingDepth: 0,
    expiresAt,
    campaign: 'existing',
    ...overrides,
  }
}

function makeHarness(
  options: {
    readonly remoteTransport?: RemoteRootSessionTransport
    readonly remoteTargets?: readonly Record<string, unknown>[]
    readonly createActualId?: (request: Record<string, unknown>) => string
    readonly withoutUserQuestions?: boolean
    readonly managedChildrenPath?: string
    readonly initialProvenance?: string
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-consent-'))
  dirs.push(dir)
  let clock = 1_000_000
  const managedChildrenPath = options.managedChildrenPath ?? join(dir, 'managed-children.json')
  if (options.initialProvenance !== undefined) {
    writeFileSync(managedChildrenPath, options.initialProvenance, 'utf8')
  }
  const authority = new SessionSpawnAuthority({
    now: () => clock,
    managedChildrenPath,
  })
  const workspaces = [
    { id: 'ws1', title: 'Work', path: '/work' },
    { id: 'ws2', title: 'Other', path: '/other' },
  ]
  const sessionRecords = new Map<
    string,
    { header: Record<string, unknown>; events: unknown[]; workspaceId?: string }
  >()
  const workspaceBySession = new Map<string, string>()
  const addSession = (
    sessionId: string,
    options: { workspaceId?: string; header?: Record<string, unknown> } = {},
  ): void => {
    const workspaceId = options.workspaceId ?? 'ws1'
    sessionRecords.set(sessionId, {
      header: {
        id: sessionId,
        createdAt: clock,
        cwd: workspaceId === 'ws1' ? '/work' : '/other',
        ...options.header,
      },
      events: [],
      workspaceId,
    })
    workspaceBySession.set(sessionId, workspaceId)
  }
  addSession('caller')
  const createRequests: Record<string, unknown>[] = []
  const controller = {
    list: vi.fn(async () => ({
      items: [...sessionRecords.keys()].map((sessionId) => ({ sessionId, running: false })),
    })),
    create: vi.fn(async (request: Record<string, unknown>) => {
      createRequests.push(request)
      const requested = String(request.sessionId)
      const actual = options.createActualId?.(request) ?? requested
      const workspaceId = String(request.workspaceId)
      addSession(actual, { workspaceId })
      return {
        sessionId: actual,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
      }
    }),
    prompt: vi.fn(async () => ({ accepted: true as const })),
    cancel: vi.fn(() => ({ accepted: true as const })),
    wait: vi.fn(),
  }
  const workspaceRegistry = {
    list: () => workspaces,
    resolveBySession: (sessionId: string) => {
      const id = workspaceBySession.get(sessionId)
      return id === undefined ? undefined : workspaces.find((workspace) => workspace.id === id)
    },
  }
  const sessions = {
    get: (sessionId: string) => {
      const record = sessionRecords.get(sessionId)
      return record === undefined
        ? undefined
        : { id: sessionId, header: record.header, snapshotEvents: () => record.events }
    },
  }
  const sessionQuery = {
    readSession: async (sessionId: string) => {
      const record = sessionRecords.get(sessionId)
      if (record === undefined) throw new Error('missing session')
      return { session: record.header, events: record.events }
    },
  }
  const targets = options.remoteTargets ?? [
    {
      nodeId: 'n2',
      label: 'Office PC',
      reachable: true,
      workspaces: [
        { id: 'ws1', title: 'Work' },
        { id: 'ws2', title: 'Other' },
      ],
    },
  ]
  const transport: RemoteRootSessionTransport | undefined =
    options.remoteTransport ??
    (options.remoteTargets === undefined
      ? undefined
      : {
          listTargets: vi.fn(async () => targets as never),
          spawn: vi.fn(async (request: Record<string, unknown>) => ({
            outcome: 'accepted',
            sessionId: String(request.sessionId ?? 'session-remote'),
          })),
          prompt: vi.fn(async () => ({ outcome: 'accepted' })),
          wait: vi.fn(async () => ({ reason: 'completed' })),
          stop: vi.fn(async () => ({ outcome: 'accepted' })),
        })
  const host = new SessionToolsHost({
    authority,
    controller: controller as never,
    workspaceRegistry: workspaceRegistry as never,
    sessions: sessions as never,
    sessionQuery: sessionQuery as never,
    ...(transport === undefined ? {} : { remoteTransport: transport }),
  })
  let askHandler: AskHandler = allow
  const ask = vi.fn(async (request: AskRequest) => await askHandler(request))
  const questions = { ask }
  const consent = new OwnerConsentService({
    authority,
    host,
    now: () => clock,
    ...(options.withoutUserQuestions === true
      ? { userQuestions: () => undefined }
      : { userQuestions: () => questions }),
  })
  const spawnTool = rootSessionToolDefinitions(host, { ownerConsent: consent }).find(
    (definition) => definition.name === 'root_sessions_spawn',
  )
  if (spawnTool === undefined) throw new Error('missing root_sessions_spawn')
  const execFor = (sessionId = 'caller', extra: Record<string, unknown> = {}) => ({
    agent: { session: { id: sessionId } },
    ...extra,
  })
  const spawn = (args: Record<string, unknown>, exec: Record<string, unknown> = execFor()) =>
    spawnTool.execute(args, exec)
  return {
    dir,
    managedChildrenPath,
    authority,
    host,
    consent,
    controller,
    transport,
    sessionRecords,
    createRequests,
    ask,
    spawn,
    execFor,
    addSession,
    remoteTargets: targets,
    setAsk: (handler: AskHandler) => {
      askHandler = handler
    },
    advance: (ms: number) => {
      clock += ms
    },
    now: () => clock,
  }
}

describe('owner consent at spawn', () => {
  it('prompts an ungranted ordinary session, then grants fixed limits and spawns', async () => {
    const h = makeHarness()
    const agent = { session: { id: 'caller' } }
    h.setAsk(async (request) => {
      expect(request.agent).toBe(agent)
      return allow(request)
    })
    const result = await h.spawn({ workspaceId: 'ws1' }, { agent })
    expect(result).toMatchObject({ outcome: 'accepted' })
    expect(h.ask).toHaveBeenCalledTimes(1)
    const request = h.ask.mock.calls[0]?.[0] as AskRequest
    expect(request.timeoutMs).toBeUndefined()
    const question = request.questions[0]
    expect(question).toMatchObject({
      id: 'root-session-spawn-consent',
      options: [{ label: 'Allow access' }, { label: 'Deny' }],
      intent: {
        kind: 'approval',
        approve: 'Allow access',
        reject: 'Deny',
      },
    })
    expect(question?.multiSelect).toBeUndefined()
    expect(question?.intent).not.toHaveProperty('remember')
    expect(question?.intent?.display?.question.en).toContain('Work')
    expect(question?.intent?.display?.question.ru).toContain('Work')
    expect(question?.intent?.display?.question.en).not.toBe(question?.intent?.display?.question.ru)
    expect(question?.detail).toContain('Work')
    expect(question?.intent?.display?.detail?.en).toContain('10')
    expect(question?.intent?.display?.detail?.ru).toContain('10')
    expect(question?.intent?.display?.approve?.en).toBeTruthy()
    expect(question?.intent?.display?.approve?.ru).toBeTruthy()
    expect(h.authority.getGrant('caller')).toMatchObject({
      sessionId: 'caller',
      source: 'owner',
      campaign: 'owner-consent',
      operations: [...ROOT_SESSION_OPERATIONS],
      allowedNodeIds: ['local'],
      allowedWorkspaceIds: ['ws1'],
      maxActiveChildren: 2,
      maxTotalSpawns: 3,
      maxSpawnsPerMinute: 3,
      remainingDepth: 0,
      foreignSessionIds: [],
      revoked: false,
      expiresAt: 1_600_000,
    })
    expect(h.authority.getGrant('caller')?.childPolicy).toBeUndefined()
    expect(h.createRequests).toEqual([expect.objectContaining({ workspaceId: 'ws1' })])
  })

  it('does not prompt when the session already has an active grant', async () => {
    const h = makeHarness()
    h.authority.grant(grant())
    const result = await h.spawn({ workspaceId: 'ws1' })
    expect(result).toMatchObject({ outcome: 'accepted' })
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.authority.getGrant('caller')).toMatchObject({ campaign: 'existing', revoked: false })
  })

  it.each([
    ['reject', (request: AskRequest) => answerFor(request, 'Deny')],
    [
      'custom text',
      (request: AskRequest) => ({
        answers: [
          { id: request.questions[0]?.id ?? '', selected: ['Allow access'], custom: 'now' },
        ],
      }),
    ],
    [
      'empty selection',
      (request: AskRequest) => ({
        answers: [{ id: request.questions[0]?.id ?? '', selected: [] }],
      }),
    ],
    ['wrong id', () => ({ answers: [{ id: 'other', selected: ['Allow access'] }] })],
    [
      'multiple answers',
      (request: AskRequest) => ({
        answers: [
          { id: request.questions[0]?.id ?? '', selected: ['Allow access'] },
          { id: 'second', selected: ['Deny'] },
        ],
      }),
    ],
    [
      'allow and deny selected',
      (request: AskRequest) => ({
        answers: [{ id: request.questions[0]?.id ?? '', selected: ['Allow access', 'Deny'] }],
      }),
    ],
    ['empty result', () => ({ answers: [] })],
  ])('denies a non-exact answer: %s', async (_name, answer) => {
    const h = makeHarness()
    h.setAsk(async (request) => answer(request))
    await expect(h.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'owner-consent-denied',
    })
    expect(h.authority.getGrant('caller')).toBeUndefined()
    expect(h.createRequests).toEqual([])
  })

  it.each([
    ['ASK_ABORTED', 'owner-consent-cancelled'],
    ['ASK_TIMED_OUT', 'owner-consent-cancelled'],
    ['NO_PROVIDER', 'owner-consent-unavailable'],
    ['CALLER_NOT_LIVE', 'owner-consent-unavailable'],
    ['PROVIDER_ERROR', 'owner-consent-unavailable'],
    ['BAD_INTENT', 'owner-consent-unavailable'],
    ['DELEGATED_CALLER', 'grant-required'],
  ])('maps %s to %s without a grant or session', async (questionCode, expectedCode) => {
    const h = makeHarness()
    h.setAsk(async () => {
      throw questionError(questionCode)
    })
    await expect(h.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({ code: expectedCode })
    expect(h.authority.getGrant('caller')).toBeUndefined()
    expect(h.createRequests).toEqual([])
  })

  it('fails closed without a live caller or answerer service', async () => {
    const noService = makeHarness({ withoutUserQuestions: true })
    await expect(noService.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'owner-consent-unavailable',
    })
    expect(noService.createRequests).toEqual([])

    const h = makeHarness()
    await expect(h.spawn({ workspaceId: 'ws1' }, { sessionId: 'caller' })).rejects.toMatchObject({
      code: 'owner-consent-unavailable',
    })
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.authority.getGrant('caller')).toBeUndefined()
  })

  it('rejects a second concurrent consent request for the same session', async () => {
    const h = makeHarness()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    h.setAsk(async (request) => {
      await gate
      return allow(request)
    })
    const first = h.spawn({ workspaceId: 'ws1', requestId: 'first' })
    await vi.waitFor(() => expect(h.ask).toHaveBeenCalledTimes(1))
    await expect(h.spawn({ workspaceId: 'ws1', requestId: 'second' })).rejects.toMatchObject({
      code: 'owner-consent-pending',
    })
    expect(h.ask).toHaveBeenCalledTimes(1)
    release()
    await expect(first).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.authority.getGrant('caller')).toMatchObject({ campaign: 'owner-consent' })
  })

  it('validates local and remote targets before prompting', async () => {
    const local = makeHarness()
    await expect(local.spawn({ workspaceId: 'missing' })).rejects.toMatchObject({
      code: 'workspace-not-found',
    })
    expect(local.ask).not.toHaveBeenCalled()

    const noRemote = makeHarness()
    await expect(noRemote.spawn({ nodeId: 'n2', workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'remote-unavailable',
    })
    expect(noRemote.ask).not.toHaveBeenCalled()

    const unknownNode = makeHarness({
      remoteTargets: [
        {
          nodeId: 'other',
          reachable: true,
          workspaces: [{ id: 'ws1', title: 'Work' }],
        },
      ],
    })
    await expect(unknownNode.spawn({ nodeId: 'n2', workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'unknown-node',
    })
    expect(unknownNode.ask).not.toHaveBeenCalled()

    const offline = makeHarness({
      remoteTargets: [
        {
          nodeId: 'n2',
          reachable: false,
          workspaces: [],
          error: { code: 'node-offline', message: 'n2 is offline' },
        },
      ],
    })
    await expect(offline.spawn({ nodeId: 'n2', workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'node-offline',
    })
    expect(offline.ask).not.toHaveBeenCalled()

    const missingWorkspace = makeHarness({
      remoteTargets: [
        {
          nodeId: 'n2',
          reachable: true,
          workspaces: [{ id: 'ws1', title: 'Work' }],
        },
      ],
    })
    await expect(
      missingWorkspace.spawn({ nodeId: 'n2', workspaceId: 'ws2' }),
    ).rejects.toMatchObject({ code: 'workspace-not-found' })
    expect(missingWorkspace.ask).not.toHaveBeenCalled()
  })

  it('prompts for a changed local target after revoke or expiry without stale-scope refusal', async () => {
    for (const mode of ['revoked', 'expired'] as const) {
      const h = makeHarness()
      h.authority.grant(grant(h.now() + (mode === 'expired' ? 10 : 60_000)))
      if (mode === 'revoked') h.authority.revoke('caller')
      else h.advance(61_000)
      const result = await h.spawn({ workspaceId: 'ws2' })
      expect(result).toMatchObject({ outcome: 'accepted' })
      expect(h.ask).toHaveBeenCalledTimes(1)
      expect(h.authority.getGrant('caller')).toMatchObject({
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws2'],
        campaign: 'owner-consent',
        revoked: false,
      })
      expect(h.createRequests.at(-1)).toMatchObject({ workspaceId: 'ws2' })
    }
  })

  it('prompts for a changed paired target and workspace after revoke or expiry', async () => {
    for (const mode of ['revoked', 'expired'] as const) {
      const h = makeHarness({
        remoteTargets: [
          {
            nodeId: 'n2',
            label: 'Office PC',
            reachable: true,
            workspaces: [
              { id: 'ws1', title: 'Work' },
              { id: 'ws2', title: 'Other' },
            ],
          },
        ],
      })
      h.authority.grant(
        grant(h.now() + (mode === 'expired' ? 10 : 60_000), {
          allowedNodeIds: ['local'],
          allowedWorkspaceIds: ['ws1'],
        }),
      )
      if (mode === 'revoked') h.authority.revoke('caller')
      else h.advance(61_000)
      const result = await h.spawn({ nodeId: 'n2', workspaceId: 'ws2' })
      expect(result).toMatchObject({ outcome: 'accepted' })
      expect(h.ask).toHaveBeenCalledTimes(1)
      expect(h.authority.getGrant('caller')).toMatchObject({
        allowedNodeIds: ['n2'],
        allowedWorkspaceIds: ['ws2'],
        campaign: 'owner-consent',
      })
      expect(h.transport?.spawn).toHaveBeenCalledWith(
        expect.objectContaining({
          nodeId: 'n2',
          workspaceId: 'ws2',
          callerGrant: expect.objectContaining({
            allowedNodeIds: ['n2'],
            allowedWorkspaceIds: ['ws2'],
          }),
        }),
        undefined,
      )
    }
  })

  it('keeps the approved grant when the spawn fails afterwards', async () => {
    const h = makeHarness()
    h.controller.create.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { code: 'invalid-request' }),
    )
    const first = await h.spawn({ workspaceId: 'ws1' })
    expect(first).toMatchObject({ outcome: 'refused' })
    expect(h.ask).toHaveBeenCalledTimes(1)
    expect(h.authority.getGrant('caller')).toMatchObject({
      campaign: 'owner-consent',
      revoked: false,
    })
    const second = await h.spawn({ workspaceId: 'ws1', requestId: 'second' })
    expect(second).toMatchObject({ outcome: 'accepted' })
    expect(h.ask).toHaveBeenCalledTimes(1)
  })

  it('rejects model-supplied grant and approval fields', async () => {
    const h = makeHarness()
    await expect(
      h.spawn({ workspaceId: 'ws1', grant: { maxTotalSpawns: 99 } }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(h.spawn({ workspaceId: 'ws1', approval: 'Allow access' })).rejects.toMatchObject({
      code: 'invalid-request',
    })
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.authority.getGrant('caller')).toBeUndefined()
    expect(h.createRequests).toEqual([])
  })
})

describe('owner consent race guards', () => {
  function degradeProvenance(h: ReturnType<typeof makeHarness>): void {
    h.authority.grant(
      grant(10_000_000, {
        sessionId: 'other',
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        maxTotalSpawns: 1,
      }),
    )
    const reserved = h.authority.reserveSpawn({
      callerSessionId: 'other',
      requestId: 'unknown-race',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    h.authority.completeSpawn('unknown-race', { outcome: 'unknown' })
  }

  function markManagedChild(h: ReturnType<typeof makeHarness>): void {
    h.authority.grant(
      grant(10_000_000, {
        sessionId: 'parent-race',
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        maxTotalSpawns: 1,
      }),
    )
    const reserved = h.authority.reserveSpawn({
      callerSessionId: 'parent-race',
      requestId: 'child-race',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    if (reserved.kind !== 'reserved') throw new Error('expected reservation')
    h.authority.completeSpawn('child-race', { outcome: 'accepted', sessionId: 'caller' })
  }

  it.each([
    ['metadata', 'provenance', 'owner-consent-unavailable'],
    ['metadata', 'managed-child', 'grant-required'],
    ['target', 'provenance', 'owner-consent-unavailable'],
    ['target', 'managed-child', 'grant-required'],
  ] as const)(
    'revalidates when %s verification observes a %s change',
    async (phase, kind, expectedCode) => {
      const h = makeHarness()
      const mutate = (): void => {
        if (kind === 'provenance') degradeProvenance(h)
        else markManagedChild(h)
      }
      if (phase === 'metadata') {
        const original = h.host.sessionBinding.bind(h.host)
        vi.spyOn(h.host, 'sessionBinding').mockImplementation(async (sessionId) => {
          const binding = await original(sessionId)
          mutate()
          return binding
        })
      } else {
        const original = h.host.resolveConsentTarget.bind(h.host)
        vi.spyOn(h.host, 'resolveConsentTarget').mockImplementation(async (input) => {
          const target = await original(input)
          mutate()
          return target
        })
      }
      h.setAsk(allow)
      await expect(h.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({ code: expectedCode })
      expect(h.ask).not.toHaveBeenCalled()
      expect(h.authority.getGrant('caller')).toBeUndefined()
      expect(h.createRequests).toEqual([])
    },
  )

  it('aborts before issuing authority when the caller cancels during post-approval metadata', async () => {
    const h = makeHarness()
    const controller = new AbortController()
    let bindingCalls = 0
    const original = h.host.sessionBinding.bind(h.host)
    vi.spyOn(h.host, 'sessionBinding').mockImplementation(async (sessionId) => {
      const binding = await original(sessionId)
      bindingCalls += 1
      if (bindingCalls === 2) controller.abort()
      return binding
    })
    h.setAsk(allow)
    await expect(
      h.spawn({ workspaceId: 'ws1' }, { ...h.execFor(), signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'owner-consent-cancelled' })
    expect(h.authority.getGrant('caller')).toBeUndefined()
    expect(h.createRequests).toEqual([])
  })

  it('preserves a grant that becomes active during the approval wait instead of replacing it', async () => {
    const h = makeHarness()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    h.setAsk(async (request) => {
      await gate
      return allow(request)
    })
    const pending = h.spawn({ workspaceId: 'ws1' })
    await vi.waitFor(() => expect(h.ask).toHaveBeenCalledTimes(1))
    h.authority.grant(
      grant(10_000_000, {
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws2'],
        maxActiveChildren: 5,
        maxTotalSpawns: 2,
        maxSpawnsPerMinute: 2,
        campaign: 'concurrent',
      }),
    )
    await expect(
      h.host.spawn('caller', { workspaceId: 'ws2', requestId: 'concurrent-spawn' }),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.authority.getGrant('caller')).toMatchObject({
      campaign: 'concurrent',
      allowedWorkspaceIds: ['ws2'],
      maxTotalSpawns: 2,
      totalSpawns: 1,
    })
    release()
    await expect(pending).rejects.toMatchObject({ code: 'target-not-allowed' })
    expect(h.authority.getGrant('caller')).toMatchObject({
      campaign: 'concurrent',
      allowedWorkspaceIds: ['ws2'],
      maxTotalSpawns: 2,
      totalSpawns: 1,
    })
    expect(h.createRequests).toHaveLength(1)
  })
})

describe('owner consent managed-child boundaries', () => {
  it('refuses a spawned child with a controller-returned nonmatching id after reload', async () => {
    const first = makeHarness({ createActualId: () => 'session-custom-child-1' })
    first.authority.grant(grant())
    const child = await first.host.spawn('caller', {
      workspaceId: 'ws1',
      requestId: 'custom-child',
    })
    expect(child).toMatchObject({
      outcome: 'accepted',
      sessionId: 'session-custom-child-1',
    })
    first.authority.dispose()
    const reloaded = makeHarness({ managedChildrenPath: first.managedChildrenPath })
    reloaded.addSession('session-custom-child-1')
    reloaded.setAsk(allow)
    await expect(
      reloaded.spawn({ workspaceId: 'ws1' }, reloaded.execFor('session-custom-child-1')),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect(reloaded.ask).not.toHaveBeenCalled()
    expect(reloaded.authority.getGrant('session-custom-child-1')).toBeUndefined()
  })

  it('refuses a target-Host child with a controller-returned nonmatching id after reload', async () => {
    const target = makeHarness({ createActualId: () => 'session-target-child-9' })
    target.authority.grant(grant(10_000_000, { sessionId: 'remote-caller-key' }))
    const child = await target.host.spawn('remote-caller-key', {
      workspaceId: 'ws1',
      requestId: 'target-child',
    })
    expect(child).toMatchObject({
      outcome: 'accepted',
      sessionId: 'session-target-child-9',
    })
    target.authority.dispose()
    const reloaded = makeHarness({ managedChildrenPath: target.managedChildrenPath })
    reloaded.addSession('session-target-child-9')
    reloaded.setAsk(allow)
    await expect(
      reloaded.spawn({ workspaceId: 'ws1' }, reloaded.execFor('session-target-child-9')),
    ).rejects.toMatchObject({ code: 'grant-required' })
    expect(reloaded.ask).not.toHaveBeenCalled()
  })

  it('refuses legacy deterministic ids and subagent sessions without prompting', async () => {
    const h = makeHarness()
    const legacyId = `session-ts-${'a'.repeat(24)}`
    h.addSession(legacyId)
    await expect(h.spawn({ workspaceId: 'ws1' }, h.execFor(legacyId))).rejects.toMatchObject({
      code: 'grant-required',
    })
    h.addSession('subagent-session', {
      header: { origin: 'subagent', delegationDepth: 1 },
    })
    await expect(
      h.spawn({ workspaceId: 'ws1' }, h.execFor('subagent-session')),
    ).rejects.toMatchObject({ code: 'grant-required' })
    h.addSession('deep-session', { header: { delegationDepth: 1 } })
    await expect(h.spawn({ workspaceId: 'ws1' }, h.execFor('deep-session'))).rejects.toMatchObject({
      code: 'grant-required',
    })
    expect(h.ask).not.toHaveBeenCalled()
  })

  it('treats a legacy nonmatching id without a marker as unknown provenance', async () => {
    const h = makeHarness()
    h.addSession('session-legacy-custom')
    await expect(
      h.spawn({ workspaceId: 'ws1' }, h.execFor('session-legacy-custom')),
    ).resolves.toMatchObject({ outcome: 'accepted' })
    expect(h.ask).toHaveBeenCalledTimes(1)
    expect(h.authority.getGrant('session-legacy-custom')).toMatchObject({
      campaign: 'owner-consent',
      allowedWorkspaceIds: ['ws1'],
    })
  })

  it('fails closed on an unresolved pending intent at startup and across restart', async () => {
    const pending = JSON.stringify({
      version: 1,
      children: [],
      pending: [
        {
          requestId: 'interrupted',
          callerSessionId: 'caller',
          nodeId: 'local',
          workspaceId: 'ws1',
          reservationSessionId: `session-ts-${'b'.repeat(24)}`,
          createdAt: 1,
        },
      ],
    })
    const first = makeHarness({ initialProvenance: pending })
    await expect(first.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'owner-consent-unavailable',
    })
    expect(first.ask).not.toHaveBeenCalled()
    expect(first.authority.getGrant('caller')).toBeUndefined()
    expect(first.createRequests).toEqual([])

    const legacy = `session-ts-${'c'.repeat(24)}`
    first.addSession(legacy)
    await expect(first.spawn({ workspaceId: 'ws1' }, first.execFor(legacy))).rejects.toMatchObject({
      code: 'grant-required',
    })
    expect(first.ask).not.toHaveBeenCalled()

    const restarted = makeHarness({ managedChildrenPath: first.managedChildrenPath })
    await expect(restarted.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'owner-consent-unavailable',
    })
    expect(restarted.ask).not.toHaveBeenCalled()
  })

  it('fails closed on a corrupt provenance record while keeping the active grant', async () => {
    const h = makeHarness({ initialProvenance: '{not-json' })
    await expect(h.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'owner-consent-unavailable',
    })
    expect(h.ask).not.toHaveBeenCalled()
    h.authority.grant(grant())
    await expect(h.spawn({ workspaceId: 'ws1' })).rejects.toMatchObject({
      code: 'managed-child-state-persist-failed',
    })
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.authority.getGrant('caller')).toMatchObject({ campaign: 'existing', revoked: false })
    expect(h.createRequests).toEqual([])
  })
})

describe('owner consent lifecycle and revalidation', () => {
  it('cancels a pending approval on dispose and never issues authority after unload', async () => {
    const h = makeHarness()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    h.setAsk(async (request) => {
      await gate
      return allow(request)
    })
    const pending = h.spawn({ workspaceId: 'ws1' })
    await vi.waitFor(() => expect(h.ask).toHaveBeenCalledTimes(1))
    h.consent.dispose()
    h.authority.dispose()
    release()
    await expect(pending).rejects.toMatchObject({ code: 'owner-consent-cancelled' })
    expect(h.createRequests).toEqual([])
    expect(() => h.authority.grant(grant())).toThrowError(
      expect.objectContaining({ code: 'session-service-unavailable' }),
    )
  })

  it('revalidates eligibility after the owner decision before issuing authority', async () => {
    const h = makeHarness()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    h.setAsk(async (request) => {
      await gate
      return allow(request)
    })
    const pending = h.spawn({ workspaceId: 'ws1' })
    await vi.waitFor(() => expect(h.ask).toHaveBeenCalledTimes(1))
    h.authority.grant(
      grant(10_000_000, {
        sessionId: 'other',
        allowedNodeIds: ['local'],
        allowedWorkspaceIds: ['ws1'],
        maxTotalSpawns: 1,
      }),
    )
    const reserved = h.authority.reserveSpawn({
      callerSessionId: 'other',
      requestId: 'other-unknown',
      nodeId: 'local',
      workspaceId: 'ws1',
      activeChildren: 0,
    })
    expect(reserved.kind).toBe('reserved')
    h.authority.completeSpawn('other-unknown', { outcome: 'unknown' })
    release()
    await expect(pending).rejects.toMatchObject({ code: 'owner-consent-unavailable' })
    expect(h.authority.getGrant('caller')).toBeUndefined()
    expect(h.createRequests).toEqual([])
  })
})
