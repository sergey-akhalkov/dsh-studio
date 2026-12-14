import type { ToolRunContext } from '@deepseek-ai/dsh-tools'

type AgentContract = NonNullable<ToolRunContext['agent']>
type SessionContract = AgentContract['session']
type EventsContract = ReturnType<SessionContract['snapshotEvents']>
type EventContract = EventsContract[number]
type UserEventContract = Extract<EventContract, { readonly type: 'user/message' }>

/** A fresh-session execution fixture typed against the real DSH ToolRunContext contract. */
export interface TypedFreshSessionInput {
  readonly prompt: string
  readonly createdAt: number
  readonly cwd: string
  readonly sessionId?: string
}

export function typedFreshSessionExec(input: TypedFreshSessionInput): ToolRunContext {
  const sessionId = input.sessionId ?? 'session-1'
  const event: UserEventContract = {
    type: 'user/message',
    seq: 1 as UserEventContract['seq'],
    time: input.createdAt,
    surfaceOp: 'append',
    data: {
      id: 'message-1' as UserEventContract['data']['id'],
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: input.prompt }],
    },
  }
  const header: SessionContract['header'] = {
    version: 4 as SessionContract['header']['version'],
    id: sessionId as SessionContract['header']['id'],
    createdAt: input.createdAt,
    isSeeded: false,
    cwd: input.cwd,
  }
  const events = [event] as EventsContract
  const session = {
    header,
    snapshotEvents: () => events,
  } as unknown as SessionContract
  const agent = {
    id: sessionId as AgentContract['id'],
    session,
  } as unknown as AgentContract
  return {
    signal: new AbortController().signal,
    agent,
  } as unknown as ToolRunContext
}
