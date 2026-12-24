import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it } from 'vitest'
import { eventRootOf } from '../src/host/subagent-adapter.ts'

function agentWithCtx(ctx: unknown): Agent {
  return { id: 'agent-1', ctx } as unknown as Agent
}

describe('subagent event root resolution', () => {
  it('uses the Cordis 4.2 root symbol without reading the removed root property', () => {
    const hub = { on: () => undefined }
    const ctx = {
      [Symbol.for('cordis.root')]: hub,
      get root(): unknown {
        throw new Error('cannot get property "root" without inject')
      },
    }
    expect(eventRootOf(agentWithCtx(ctx))).toBe(hub)
  })

  it('falls back to the Cordis 4.1 root property and then to the context', () => {
    const hub = { on: () => undefined }
    expect(eventRootOf(agentWithCtx({ root: hub }))).toBe(hub)
    const ctx = { on: () => undefined }
    expect(eventRootOf(agentWithCtx(ctx))).toBe(ctx)
    expect(eventRootOf(agentWithCtx(undefined))).toBeUndefined()
  })
})
