import { describe, expect, it } from 'vitest'
import {
  type BindingConfig,
  DEFAULT_FULL_SWEEP_SECONDS,
  DEFAULT_MAX_ACTIVE_ITEMS,
  DEFAULT_SCAN_INTERVAL_SECONDS,
  resolveConfig,
  validateBindingChanges,
} from '../../lib/config.js'

function binding(overrides: Partial<BindingConfig> = {}): BindingConfig {
  return {
    id: 'main',
    provider: 'github',
    server: 'github.com',
    scope: 'owner/repo',
    nodeId: 'local',
    workspaceId: 'ws-1',
    targetBranch: 'main',
    agentPreset: 'openspec-issues',
    credentialRef: 'bot-github',
    maintainers: ['owner'],
    ...overrides,
  }
}

describe('openspec issues configuration', () => {
  it('uses the planned defaults and explicit binding fields', () => {
    const config = resolveConfig({ bindings: [binding()] })
    expect(config.scanIntervalSeconds).toBe(DEFAULT_SCAN_INTERVAL_SECONDS)
    expect(config.scanIntervalSeconds).toBe(300)
    expect(config.fullSweepSeconds).toBe(DEFAULT_FULL_SWEEP_SECONDS)
    expect(config.fullSweepSeconds).toBe(3600)
    expect(config.maxActiveItems).toBe(DEFAULT_MAX_ACTIVE_ITEMS)
    expect(config.maxActiveItems).toBe(1)
    expect(config.cluster).toBe(false)
    expect(config.bindings[0]).toMatchObject({
      id: 'main',
      targetBranch: 'main',
      maintainers: ['owner'],
    })
  })

  it('rejects out-of-range intervals, empty bindings and duplicate scopes', () => {
    expect(() => resolveConfig({ scanIntervalSeconds: 59, bindings: [binding()] })).toThrow(
      /scanIntervalSeconds/,
    )
    expect(() => resolveConfig({ scanIntervalSeconds: 3601, bindings: [binding()] })).toThrow(
      /scanIntervalSeconds/,
    )
    expect(() => resolveConfig({ bindings: [binding({ workspaceId: '' })] })).toThrow(/workspaceId/)
    expect(() => resolveConfig({ bindings: [binding(), binding({ id: 'other' })] })).toThrow(
      /duplicate/,
    )
    expect(() =>
      resolveConfig({ bindings: [binding(), binding({ id: 'other', scope: 'owner/other' })] }),
    ).not.toThrow()
  })

  it('keeps binding identity stable while allowing runtime tuning and credential rotation', () => {
    const previous = resolveConfig({
      bindings: [binding(), binding({ id: 'second', scope: 'owner/second' })],
    })
    const tuned = resolveConfig(
      {
        scanIntervalSeconds: 600,
        bindings: [
          binding({ credentialRef: 'rotated-github', maintainers: ['owner', 'reviewer'] }),
          binding({ id: 'second', scope: 'owner/second' }),
        ],
      },
      previous,
    )
    expect(tuned.scanIntervalSeconds).toBe(600)
    expect(validateBindingChanges(previous, tuned, new Set(['main', 'second']))).toEqual([])
    for (const change of [
      binding({ workspaceId: 'ws-2' }),
      binding({ targetBranch: 'develop' }),
      binding({ nodeId: 'other-pc' }),
      binding({ scope: 'owner/moved' }),
    ]) {
      const next = resolveConfig({ bindings: [change] })
      const problems = validateBindingChanges(previous, next, new Set(['main']))
      expect(problems.length).toBeGreaterThan(0)
      expect(problems.join(' ')).toMatch(/main/)
    }
  })

  it('rejects removing a binding that still owns work', () => {
    const previous = resolveConfig({ bindings: [binding()] })
    const next = resolveConfig({ bindings: [] })
    expect(validateBindingChanges(previous, next, new Set(['main']))).toMatchObject([
      expect.stringMatching(/main/),
    ])
    expect(validateBindingChanges(previous, next, new Set())).toEqual([])
  })

  it('rejects credential rotation for a different verified bot actor', () => {
    const previous = resolveConfig({ bindings: [binding()] })
    const rotated = resolveConfig({ bindings: [binding({ credentialRef: 'rotated' })] })
    const actors = {
      previous: new Map([['main', 'bot']]),
      current: new Map([['main', 'other-bot']]),
    }
    expect(validateBindingChanges(previous, rotated, new Set(['main']), actors)).toMatchObject([
      expect.stringMatching(/different bot actor/u),
    ])
    expect(
      validateBindingChanges(previous, rotated, new Set(['main']), {
        previous: new Map([['main', 'bot']]),
        current: new Map([['main', 'bot']]),
      }),
    ).toEqual([])
  })
})
