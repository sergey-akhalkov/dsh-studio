import { describe, expect, it } from 'vitest'
import {
  localDropAction,
  nextRenameValue,
  nextTreeFocusIndex,
} from '../../src/client/workspace-actions.js'

describe('local Workspaces interaction helpers', () => {
  it('moves keyboard focus through tree rows and clamps at the edges', () => {
    expect(nextTreeFocusIndex(0, 3, 'ArrowDown')).toBe(1)
    expect(nextTreeFocusIndex(2, 3, 'ArrowDown')).toBe(2)
    expect(nextTreeFocusIndex(0, 3, 'ArrowUp')).toBe(0)
    expect(nextTreeFocusIndex(2, 3, 'ArrowUp')).toBe(1)
    expect(nextTreeFocusIndex(1, 3, 'Home')).toBe(0)
    expect(nextTreeFocusIndex(1, 3, 'End')).toBe(2)
    expect(nextTreeFocusIndex(1, 3, 'Enter')).toBeNull()
    expect(nextTreeFocusIndex(0, 0, 'ArrowDown')).toBeNull()
  })

  it('trims rename input and ignores empty or unchanged titles', () => {
    expect(nextRenameValue('Old', '  New name  ')).toBe('New name')
    expect(nextRenameValue('Old', '   ')).toBeNull()
    expect(nextRenameValue('Old', 'Old')).toBeNull()
  })

  it('maps local drags to durable workspace/session reorder operations', () => {
    expect(
      localDropAction(
        { kind: 'workspace', id: 'ws-a' },
        { kind: 'workspace', id: 'ws-b', workspaceId: 'ws-b' },
      ),
    ).toEqual({ kind: 'workspace', workspaceId: 'ws-a', beforeWorkspaceId: 'ws-b' })
    expect(
      localDropAction(
        { kind: 'session', id: 's-a' },
        { kind: 'session', id: 's-b', workspaceId: 'ws-b' },
      ),
    ).toEqual({
      kind: 'session',
      workspaceId: 'ws-b',
      sessionId: 's-a',
      beforeSessionId: 's-b',
    })
    expect(
      localDropAction(
        { kind: 'session', id: 's-a' },
        { kind: 'workspace', id: 'ws-b', workspaceId: 'ws-b' },
      ),
    ).toEqual({ kind: 'session', workspaceId: 'ws-b', sessionId: 's-a' })
    expect(
      localDropAction(
        { kind: 'workspace', id: 'ws-a' },
        { kind: 'session', id: 's-b', workspaceId: 'ws-b' },
      ),
    ).toBeNull()
    expect(
      localDropAction(
        { kind: 'session', id: 's-a' },
        { kind: 'session', id: 's-a', workspaceId: 'ws-a' },
      ),
    ).toBeNull()
    expect(localDropAction(null, { kind: 'workspace', id: 'ws-a', workspaceId: 'ws-a' })).toBeNull()
  })
})
