import type { Context } from '@deepseek-ai/cordis'
import type { SkillProvider } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolGuard, ToolRunContext } from '@deepseek-ai/dsh-tools'

export interface TestContextHarness {
  ctx: Context
  tools: ToolDefinition[]
  guards: ToolGuard[]
  listeners: Map<string, (exec: unknown, next: () => Promise<unknown>) => unknown>
  providers: SkillProvider[]
  logs: string[]
  services: Record<string, unknown>
  cleanup(): Promise<void>
}

/** Minimal Host context double that mirrors Cordis effect-owned registrations. */
export function createTestContext(services: Record<string, unknown> = {}): TestContextHarness {
  const tools: ToolDefinition[] = []
  const guards: ToolGuard[] = []
  const listeners = new Map<string, (exec: unknown, next: () => Promise<unknown>) => unknown>()
  const providers: SkillProvider[] = []
  const logs: string[] = []
  const effects: Array<() => void | Promise<void>> = []
  const harness: TestContextHarness = {
    ctx: undefined as unknown as Context,
    tools,
    guards,
    listeners,
    providers,
    logs,
    services,
    async cleanup() {
      for (const effect of effects.splice(0).reverse()) await effect()
    },
  }
  harness.ctx = {
    tools: {
      register(tool: ToolDefinition) {
        tools.push(tool)
        return () => {
          const index = tools.indexOf(tool)
          if (index >= 0) tools.splice(index, 1)
        }
      },
      guard(guard: ToolGuard) {
        guards.push(guard)
        return () => {
          const index = guards.indexOf(guard)
          if (index >= 0) guards.splice(index, 1)
        }
      },
    },
    skills: {
      registerProvider(create: () => SkillProvider) {
        const provider = create()
        providers.push(provider)
        return () => {
          const index = providers.indexOf(provider)
          if (index >= 0) providers.splice(index, 1)
        }
      },
    },
    on(event: string, listener: (exec: unknown, next: () => Promise<unknown>) => unknown) {
      listeners.set(event, listener)
      return () => {
        if (listeners.get(event) === listener) listeners.delete(event)
      }
    },
    effect(callback: () => void | (() => void | Promise<void>)) {
      const disposer = callback()
      if (typeof disposer === 'function') effects.push(disposer)
      return () => {}
    },
    get(name: string) {
      return services[name]
    },
    logger: {
      warn: (message: string) => {
        logs.push(message)
      },
    },
  } as unknown as Context
  return harness
}

export function toolByName(harness: TestContextHarness, name: string): ToolDefinition {
  const tool = harness.tools.find((entry) => entry.name === name)
  if (tool === undefined) throw new Error(`missing tool ${name}`)
  return tool
}

export function runExec(
  signal: AbortSignal,
  cwd: string,
  name: string,
  args: unknown,
): ToolRunContext {
  return {
    name,
    arguments: args,
    callId: 'call-1',
    rootCallId: 'call-1',
    signal,
    agent: { session: { id: 'session-1', header: { cwd } } },
    deferContext() {},
    concludeTurn() {},
  } as unknown as ToolRunContext
}
