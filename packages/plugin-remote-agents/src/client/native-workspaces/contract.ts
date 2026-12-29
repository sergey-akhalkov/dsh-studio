/**
 * Pinned DSH 0.4.0-rc.1 Workspaces adapter contract. The fingerprint covers the
 * slot, service, hook and module shapes the adapted browser depends on; the
 * runtime probe in compat.ts checks the same shapes against the installed client.
 */
export const PINNED_DSH_VERSION = '0.4.0-rc.1'

export const REQUIRED_CONTRACT = {
  package: '@deepseek-ai/dsh-client-ui-workspace',
  version: PINNED_DSH_VERSION,
  slot: {
    name: 'sidebar.workspaces',
    kind: 'single',
    priority: -100,
    shadowedPriority: 0,
  },
  slots: ['inject', 'register', 'entries', 'subscribe'],
  externals: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives/client',
    'react',
    'react/jsx-runtime',
  ],
  workspaceSnapshot: ['items', 'pinnedSessionIds', 'archivedSessionIds'],
  workspaceSources: ['list', 'environments', 'checkResources'],
  workspaceView: ['workspaceId', 'defaultEnvironmentId', 'path', 'title', 'sessionIds'],
  sessionSources: ['list', 'searchStream', 'searchResultLimit', 'using'],
  uiWorkspace: ['openSession', 'startSession'],
  hooks: [
    'useWorkspaces',
    'useWorkspaceAccess',
    'useSessions',
    'useSessionStatus',
    'useSessionAccess',
    'usePanelInfo',
    'useSectionScroller',
  ],
  stylesheetsMeta: 'meta().stylesheets[path].text(context)',
  indentFormula:
    'calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset) + var(--dsh-workspace-indent, 0px))',
  rowHeight: 32,
  iconSlot: '16x20',
} as const

/** Deterministic 64-bit FNV-1a fingerprint in hex (browser + Node safe). */
export function contractFingerprint(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}
