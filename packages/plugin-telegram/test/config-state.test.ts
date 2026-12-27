import { describe, expect, it } from 'vitest'
import { MAX_TIMER_MS, resolveConfig } from '../src/host/config.js'

describe('telegram bridge configuration', () => {
  it('is inert without a token, owner id, chat id, or instance id', () => {
    expect(resolveConfig(undefined).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret' }).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret', ownerId: 42 }).kind).toBe('inert')
    expect(resolveConfig({ token: 'secret', ownerId: 42, chatId: -100 }).kind).toBe('inert')
    expect(
      resolveConfig({ token: 'secret', ownerId: 42, chatId: -100, instanceId: 'instance-a' }).kind,
    ).toBe('active')
    expect(
      resolveConfig({
        enabled: false,
        token: 'x',
        ownerId: 1,
        chatId: 2,
        instanceId: 'instance-a',
      }).kind,
    ).toBe('inert')
  })

  it('trims the instance id and rejects an empty, over-long, or malformed one', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: '  instance-a.1_2-3  ',
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.instanceId).toBe('instance-a.1_2-3')

    for (const instanceId of ['', '   ', 'x'.repeat(65), 'bad id', 'bad/id', 'bad🙂']) {
      expect(resolveConfig({ token: 'secret', ownerId: 42, chatId: -100, instanceId }).kind).toBe(
        'inert',
      )
    }
  })

  it('applies the documented defaults and rejects nonsensical overrides', () => {
    const resolved = resolveConfig({
      token: '  secret  ',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
      pollTimeoutSec: 1000,
      approvalWaitMs: -5,
      questionTtlMs: 0,
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.token).toBe('secret')
    expect(resolved.config.ownerId).toBe(42)
    expect(resolved.config.pollTimeoutSec).toBe(60)
    expect(resolved.config.approvalWaitMs).toBe(120_000)
    expect(resolved.config.questionTtlMs).toBe(900_000)
  })

  it('clamps the long timers to Node’s maximum delay', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
      approvalWaitMs: MAX_TIMER_MS + 1,
      questionTtlMs: MAX_TIMER_MS + 1,
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.approvalWaitMs).toBe(MAX_TIMER_MS)
    expect(resolved.config.questionTtlMs).toBe(MAX_TIMER_MS)
  })

  it('uses the documented poll default when omitted', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
    })
    expect(resolved.kind).toBe('active')
    if (resolved.kind !== 'active') return
    expect(resolved.config.pollTimeoutSec).toBe(30)
  })

  it('rejects the removed local bridge mode', () => {
    const resolved = resolveConfig({
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
      mesh: false,
    } as never)
    expect(resolved.kind).toBe('inert')
    if (resolved.kind !== 'inert') return
    expect(resolved.reason).toContain('local bridge mode was removed')
  })
})
