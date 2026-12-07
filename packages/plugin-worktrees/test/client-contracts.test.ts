import { describe, expect, it } from 'vitest'
import { decodeDetailBody, decodeDiff, decodeList } from '../src/client/panel.ts'

/**
 * The list contract carries the Host cache state and the deep-facts flag on
 * every row. Hand-built payloads pin the strict decode; the Host routes gain
 * the fields independently.
 */

const NOW = '2026-11-26T00:00:00.000Z'

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: '/repo/dsh-studio/../wt-1',
    branch: 'lane-work',
    head: 'a'.repeat(40),
    primary: false,
    status: 'merged',
    reason: 'merged into the base branch and clean',
    permanent: false,
    deep: true,
    safe: true,
    eligible: true,
    detached: false,
    created: NOW,
    lastActivity: NOW,
    merged: true,
    changedFiles: 0,
    unmergedCommits: 0,
    confirmable: false,
    size: null,
    ...overrides,
  }
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repo: {
      primary: '/repo/dsh-studio',
      base: 'main',
      scope: 'managed',
      sweepAt: '04:00',
      staleDays: 7,
      minIdleMinutes: 15,
      liveAgents: 0,
    },
    cache: { state: 'cold', displayAt: NOW, deepAt: null },
    worktrees: [row()],
    ...overrides,
  }
}

function without(body: Record<string, unknown>, key: string): Record<string, unknown> {
  const next = { ...body }
  delete next[key]
  return next
}

describe('list cache and deep-facts contract', () => {
  it('decodes the cache state, both instants, and the row deep flag', () => {
    const decoded = decodeList(payload())
    expect(decoded?.cache).toEqual({ state: 'cold', displayAt: NOW, deepAt: null })
    expect(decoded?.worktrees[0]?.deep).toBe(true)
    expect(
      decodeList(payload({ cache: { state: 'refreshing', displayAt: NOW, deepAt: NOW } }))?.cache,
    ).toEqual({ state: 'refreshing', displayAt: NOW, deepAt: NOW })
    expect(
      decodeList(payload({ cache: { state: 'fresh', displayAt: null, deepAt: null } }))?.cache,
    ).toEqual({ state: 'fresh', displayAt: null, deepAt: null })
  })

  it('rejects a payload that omits the cache or a row deep flag', () => {
    expect(decodeList(without(payload(), 'cache'))).toBeUndefined()
    expect(decodeList(payload({ cache: undefined }))).toBeUndefined()
    expect(decodeList(payload({ worktrees: [without(row(), 'deep')] }))).toBeUndefined()
    expect(decodeList(payload({ worktrees: [row({ deep: 'yes' })] }))).toBeUndefined()
  })

  it('rejects malformed cache facts', () => {
    expect(decodeList(payload({ cache: 'cold' }))).toBeUndefined()
    expect(
      decodeList(payload({ cache: { state: 'stale', displayAt: NOW, deepAt: null } })),
    ).toBeUndefined()
    expect(decodeList(payload({ cache: { state: 'cold', deepAt: null } }))).toBeUndefined()
    expect(decodeList(payload({ cache: { state: 'cold', displayAt: NOW } }))).toBeUndefined()
    expect(
      decodeList(payload({ cache: { state: 'cold', displayAt: 1, deepAt: null } })),
    ).toBeUndefined()
  })

  it('requires the deep flag on detail and diff rows too', () => {
    const detail = {
      worktree: row(),
      commits: [],
      commitsComplete: true,
      files: [],
      filesComplete: true,
    }
    expect(decodeDetailBody(detail)?.worktree.deep).toBe(true)
    expect(decodeDetailBody({ ...detail, worktree: without(row(), 'deep') })).toBeUndefined()

    const diff = {
      worktree: row(),
      base: 'main',
      detached: false,
      commits: [],
      commitsComplete: true,
      commitFiles: [],
      workingFiles: [],
      truncated: false,
    }
    expect(decodeDiff(diff)?.worktree.deep).toBe(true)
    expect(decodeDiff({ ...diff, worktree: without(row(), 'deep') })).toBeUndefined()
  })
})
