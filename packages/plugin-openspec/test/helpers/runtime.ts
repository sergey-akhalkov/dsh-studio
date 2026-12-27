import type { ContextSyncMonitor } from '../../src/host/explore-sync.ts'
import type { OpenSpecRuntimeManager, RuntimeSelection } from '../../src/host/runtime.ts'

const selection: RuntimeSelection = {
  executable: process.execPath,
  version: '2.4.2',
  source: 'managed',
  generation: 1,
}

export function testRuntime(): OpenSpecRuntimeManager {
  return {
    acquire: async () => selection,
    selectionNow: () => selection,
    status: () => ({
      phase: 'ready',
      selection,
      autoInstall: true,
      updateIntervalHours: 6,
      exposure: 'active',
    }),
    onChange: () => () => {},
  } as unknown as OpenSpecRuntimeManager
}

export const testContextStatus: ContextSyncMonitor = {
  status: () => ({ state: 'not-checked' }),
  latest: () => ({ state: 'not-checked' }),
}

/** Strip additive runtime/context metadata so existing route bodies keep their assertions. */
export async function withoutRuntimeMetadata(pending: Promise<Response>): Promise<Response> {
  const response = await pending
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return response
  try {
    const body = (await response.clone().json()) as Record<string, unknown>
    if (!('runtime' in body) && !('context' in body) && !('workflows' in body)) return response
    const { runtime: _runtime, context: _context, workflows: _workflows, ...rest } = body
    return new Response(JSON.stringify(rest), {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    })
  } catch {
    return response
  }
}
