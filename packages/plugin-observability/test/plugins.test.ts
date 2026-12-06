import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { aggregate } from '../src/host/aggregate.ts'
import { testableRow } from '../src/host/builtins.ts'
import { classifyFailures } from '../src/host/groups.ts'
import { buildPluginRows, installedPlugins, NOT_INSTRUMENTED_NOTE } from '../src/host/plugins.ts'
import { extractRecords, type TraceRecord } from '../src/host/records.ts'
import { configuredArgumentFields, parseRows, type Row } from '../src/host/rows.ts'
import type { ReadinessSources } from '../src/host/status.ts'

const NOW = new Date(2026, 9, 31, 12, 30).getTime()
const MINUTE = 60_000

let seq = 0

function event(type: string, data: Record<string, unknown>, time: number): SessionEvent {
  seq += 1
  return { type, seq, time, data } as unknown as SessionEvent
}

function call(callId: string, name: string, time: number, turn = 1): SessionEvent {
  return event('tool/call', { turn, step: 1, callId, name, arguments: '{}' }, time)
}

function failed(callId: string, time: number, turn = 1): SessionEvent {
  return event(
    'tool/result',
    {
      turn,
      step: 1,
      message: {
        role: 'tool',
        id: `m-${callId}`,
        content: [],
        source: { kind: 'tool', callId },
        toolCallId: callId,
        isError: true,
      },
      error: { name: 'ToolError', code: 'E_X' },
    },
    time,
  )
}

function completed(turn: number, time: number): SessionEvent {
  return event('turn/end', { turn, reason: { kind: 'completed' } }, time)
}

function recordsOf(configured: readonly Row[], events: SessionEvent[]): TraceRecord[] {
  return extractRecords('session-a', events, 0, configuredArgumentFields(configured))
}

interface BuildOptions {
  readonly configured: readonly Row[]
  readonly installed: Parameters<typeof buildPluginRows>[0]['installed']
  readonly records: readonly TraceRecord[]
  readonly inWindow?: (record: TraceRecord) => boolean
  readonly readiness?: ReadinessSources
  readonly registry?: ReadonlySet<string>
}

function build(options: BuildOptions) {
  const inWindow = options.inWindow ?? (() => true)
  const readiness = options.readiness ?? { skillsComplete: true }
  const registry = options.registry ?? new Set(['workflows', 'edit'])
  const failures = classifyFailures(options.records, options.configured, inWindow)
  const aggregates = aggregate(
    options.records,
    options.configured.map(testableRow),
    'session',
    NOW,
  ).rows
  return buildPluginRows({
    configured: options.configured,
    installed: options.installed,
    records: options.records,
    inWindow,
    aggregates,
    registry,
    readiness,
    failures,
  })
}

const installed = (
  ...plugins: Array<{ id: string; label?: string }>
): Parameters<typeof buildPluginRows>[0]['installed'] => ({
  status: 'available',
  plugins: plugins.map((plugin) => ({
    id: plugin.id,
    packageName: `@dsh-studio/plugin-${plugin.id}`,
    label: plugin.label ?? plugin.id,
  })),
})

const workflowsRow = parseRows({
  rows: [{ id: 'workflows', label: 'Workflows', kind: 'signal', match: [{ tool: 'workflows' }] }],
})

describe('installed plugin enumeration', () => {
  it('reports unavailable for a missing, throwing, or unreadable service', () => {
    expect(installedPlugins(undefined).status).toBe('unavailable')
    expect(
      installedPlugins({
        entries() {
          throw new Error('profile unavailable')
        },
      }).status,
    ).toBe('unavailable')
    expect(installedPlugins({ entries: () => [{ weird: true }] }).status).toBe('unavailable')
  })

  it('reads several entry shapes and deduplicates the installed set', () => {
    const read = installedPlugins({
      entries: () => [
        { options: { name: '@dsh-studio/plugin-observability' } },
        { packageName: '@dsh-studio/plugin-observability' },
        { entry: { options: { id: '@dsh-studio/plugin-workflows', name: 'Workflows' } } },
        { name: '@deepseek-ai/dsh-tools' },
      ],
    })
    expect(read.status).toBe('available')
    expect(read.status === 'available' ? read.plugins.map((plugin) => plugin.id) : []).toEqual([
      'observability',
      'workflows',
    ])
    expect(read.status === 'available' ? read.plugins[1]?.label : undefined).toBe('Workflows')
  })

  it('falls back to the configuration-shaped entry list', () => {
    const read = installedPlugins({
      configuration: () => [{ entry: { options: { id: '@dsh-studio/plugin-ponytail' } } }],
    })
    expect(read.status).toBe('available')
    expect(read.status === 'available' ? read.plugins[0]?.id : undefined).toBe('ponytail')
  })
})

describe('plugin rows', () => {
  it('joins an installed plugin to its configured signal row', () => {
    const records = recordsOf(workflowsRow, [
      call('c1', 'workflows', NOW - 2 * MINUTE),
      failed('c1', NOW - MINUTE),
    ])
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'workflows' }),
      records,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'workflows',
      label: 'Workflows',
      group: 'plugin',
      status: 'error',
      installed: true,
      observedCalls: 1,
      errors: 1,
      unrecoveredErrors: 1,
      errorRate: 1,
    })
    expect(rows[0]?.lastError).toBe(NOW - MINUTE)
    expect(rows[0]?.lastActivity).toBe(NOW - 2 * MINUTE)
  })

  it('lists an installed plugin without a row as not instrumented', () => {
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'telegram', label: 'Telegram' }),
      records: [],
    })
    expect(rows).toHaveLength(2)
    const telegram = rows.find((row) => row.id === 'telegram')
    expect(telegram).toMatchObject({
      label: 'Telegram',
      group: 'not instrumented',
      status: 'not instrumented',
      installed: true,
      note: NOT_INSTRUMENTED_NOTE,
    })
  })

  it('keeps a configured row without an installed entry and marks it not installed', () => {
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'telegram' }),
      records: [],
    })
    const row = rows.find((entry) => entry.id === 'workflows')
    expect(row?.installed).toBe(false)
    expect(row?.status).toBe('silent')
    expect(rows.filter((entry) => entry.id === 'workflows')).toHaveLength(1)
  })

  it('leaves the installed flag unknown when the list is unavailable', () => {
    const rows = build({
      configured: workflowsRow,
      installed: { status: 'unavailable' },
      records: [],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.installed).toBeUndefined()
  })

  it('shows guidance readiness and never a not-instrumented duplicate', () => {
    const configured = parseRows({
      rows: [
        {
          id: 'ponytail',
          label: 'Ponytail',
          kind: 'guidance',
          mounted: { section: 'ponytail' },
        },
      ],
    })
    const rows = build({
      configured,
      installed: installed({ id: 'ponytail' }),
      records: [],
      readiness: { skillsComplete: true, sections: new Set(['ponytail']) },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'ponytail',
      group: 'guidance',
      status: 'guidance',
      readiness: 'mounted',
      installed: true,
      observedCalls: 0,
      errors: 0,
    })
    expect(rows.some((row) => row.group === 'not instrumented')).toBe(false)
  })

  it('treats a recovered-only window as healthy and keeps the total error count', () => {
    const records = recordsOf(workflowsRow, [
      event('turn/start', { turn: 1 }, NOW - 6 * MINUTE),
      call('c1', 'workflows', NOW - 5 * MINUTE),
      failed('c1', NOW - 4 * MINUTE),
      completed(1, NOW - 3 * MINUTE),
    ])
    const recoveredOnly = build({
      configured: workflowsRow,
      installed: installed({ id: 'workflows' }),
      records,
    })
    expect(recoveredOnly[0]).toMatchObject({
      status: 'active',
      errors: 1,
      unrecoveredErrors: 0,
    })

    const mixed = recordsOf(workflowsRow, [
      event('turn/start', { turn: 1 }, NOW - 8 * MINUTE),
      call('c1', 'workflows', NOW - 7 * MINUTE, 1),
      failed('c1', NOW - 6 * MINUTE, 1),
      completed(1, NOW - 5 * MINUTE),
      event('turn/start', { turn: 2 }, NOW - 4 * MINUTE),
      call('c2', 'workflows', NOW - 3 * MINUTE, 2),
      failed('c2', NOW - 2 * MINUTE, 2),
    ])
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'workflows' }),
      records: mixed,
    })
    expect(rows[0]).toMatchObject({ status: 'error', errors: 2, unrecoveredErrors: 1 })
  })

  it('computes the error rate over calls started in the window and joins results by call id', () => {
    const records = recordsOf(workflowsRow, [
      call('before', 'workflows', 50),
      failed('before', 200),
      call('inside', 'workflows', 100),
      failed('inside', 150),
      call('after', 'workflows', 300),
      failed('after', 350),
    ])
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'workflows' }),
      records,
      inWindow: (record) => record.time >= 100 && record.time < 300,
    })
    // The call at the window start counts; the call at its exclusive end does not.
    expect(rows[0]).toMatchObject({ observedCalls: 1, errors: 2, errorRate: 1 })
  })

  it('leaves the error rate undefined when no call started in the window', () => {
    const records = recordsOf(workflowsRow, [call('c1', 'workflows', NOW - MINUTE)])
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'workflows' }),
      records,
      inWindow: () => false,
    })
    expect(rows[0]?.observedCalls).toBe(0)
    expect(rows[0]?.errorRate).toBeUndefined()
  })

  it('treats recognized non-plugin entries as an available empty installed list', () => {
    const read = installedPlugins({
      entries: () => [{ options: { name: '@deepseek-ai/dsh-tools' } }],
    })
    expect(read.status).toBe('available')
    expect(read.status === 'available' ? read.plugins : []).toEqual([])
    const rows = build({ configured: workflowsRow, installed: read, records: [] })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.installed).toBe(false)
    expect(rows.some((row) => row.group === 'not instrumented')).toBe(false)
  })

  it('reports an unknown entry shape as unavailable rather than empty', () => {
    expect(installedPlugins({ entries: () => [{ weird: true }] }).status).toBe('unavailable')
  })

  it('does not read a profile row id as a package name', () => {
    const read = installedPlugins({
      entries: () => [{ options: { id: 'dsh-studio-workflows' } }],
    })
    expect(read.status).toBe('unavailable')
  })

  it('reports a mixed list with one unknown entry as unavailable', () => {
    const read = installedPlugins({
      entries: () => [
        { options: { name: '@deepseek-ai/dsh-tools' } },
        { options: { id: 'dsh-studio-workflows' } },
      ],
    })
    expect(read.status).toBe('unavailable')
  })

  it('observes commands and event types beside tools', () => {
    const configured = parseRows({
      rows: [
        {
          id: 'admin-indicator',
          label: 'Administrator indicator',
          kind: 'signal',
          match: [{ command: 'admin-shortcut' }, { command: 'admin-restart' }],
        },
      ],
    })
    const rows = build({
      configured,
      installed: installed({ id: 'admin-indicator' }),
      records: [],
      registry: new Set(),
    })
    expect(rows[0]?.tools).toEqual(['admin-shortcut', 'admin-restart'])
  })

  it('counts distinct owned sessions and groups across the whole window', () => {
    const records = recordsOf(workflowsRow, [
      call('c1', 'workflows', NOW - 4 * MINUTE),
      failed('c1', NOW - 3 * MINUTE),
      call('c2', 'workflows', NOW - 2 * MINUTE),
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            id: 'm-c2',
            content: [],
            source: { kind: 'tool', callId: 'c2' },
            toolCallId: 'c2',
            isError: true,
          },
          error: { name: 'OtherError', code: 'E_OTHER' },
        },
        NOW - MINUTE,
      ),
    ])
    const rows = build({
      configured: workflowsRow,
      installed: installed({ id: 'workflows' }),
      records,
    })
    // Two groups in one session: the session counts once, the groups twice.
    expect(rows[0]).toMatchObject({ sessions: 1, groups: 2, errors: 2 })
  })

  it('keeps a not-installed guidance row in the guidance group with readiness', () => {
    const configured = parseRows({
      rows: [
        {
          id: 'ponytail',
          label: 'Ponytail',
          kind: 'guidance',
          mounted: { section: 'ponytail' },
        },
      ],
    })
    const rows = build({
      configured,
      installed: installed({ id: 'telegram' }),
      records: [],
      readiness: { skillsComplete: true, sections: new Set(['ponytail']) },
    })
    expect(rows[0]).toMatchObject({
      group: 'guidance',
      status: 'guidance',
      readiness: 'mounted',
      installed: false,
    })
  })
})
