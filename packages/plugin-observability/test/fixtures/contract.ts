import type { FailureGroup, FailureOccurrence, PluginRow } from '../../src/host/report.ts'

/** One failure occurrence with the detail the contract requires. */
export function occurrence(overrides: Partial<FailureOccurrence> = {}): FailureOccurrence {
  return {
    sessionId: 'session-1',
    seq: 1,
    time: 0,
    recovered: false,
    trace: [],
    ...overrides,
  }
}

/** One grouped exception with its whole-window counts. */
export function failureGroup(overrides: Partial<FailureGroup> = {}): FailureGroup {
  return {
    id: 'group-1',
    severity: 'tool failure',
    errorName: 'ToolError',
    errorCode: 'E_X',
    events: 1,
    sessions: 1,
    recovered: 0,
    firstSeen: 0,
    lastSeen: 0,
    latest: occurrence(),
    sessionList: [{ sessionId: 'session-1', events: 1, lastSeen: 0 }],
    recent: [],
    ...overrides,
  }
}

/** One Plugins-tab row. */
export function pluginRow(overrides: Partial<PluginRow> = {}): PluginRow {
  return {
    id: 'workflows',
    label: 'Workflows',
    kind: 'signal',
    group: 'plugin',
    status: 'active',
    installed: true,
    note: '1 trace in this period.',
    tools: ['workflows'],
    observedCalls: 1,
    errors: 0,
    unrecoveredErrors: 0,
    sessions: 0,
    groups: 0,
    ...overrides,
  }
}
