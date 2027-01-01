import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { COMMAND_DEFINITION_ID, COMMAND_USAGE, commandHandler } from './commands.js'
import { resolveConfig } from './config.js'
import { OpenspecIssuesEngine } from './engine.js'
import { HostSessionDriver } from './host-sessions.js'
import { acquireOwner, type OwnerLease } from './ownership.js'
import type { ProviderAdapter } from './provider-contract.js'
import { GitHubAdapter } from './provider-github.js'
import { fetchTransport } from './provider-http.js'
import { OneDevAdapter, OneDevHttpBackend } from './provider-onedev.js'
import { Reconciler } from './reconciler.js'
import { StateStore } from './store.js'

export { Config } from './config.js'

export const name = '@dsh-studio/plugin-openspec-issues'
export const inject = [] as const

interface CredentialsLike {
  readRecord(key: string): Promise<{ kind?: string; key?: string } | undefined>
}

interface ToolRegistryLike {
  register(tool: Record<string, unknown>): () => void
}

interface CommandsLike {
  register(command: Record<string, unknown>): () => void
}

interface HostContextLike {
  get(name: string): unknown
  inject?(names: readonly string[], callback: (owner: HostContextLike) => void): unknown
  effect?(callback: () => (() => void) | undefined, label?: string): unknown
  on?(event: string, listener: (...args: unknown[]) => void): () => void
  provide?(name: string, value: unknown): unknown
}

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: unknown) => [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
  ],
}

function log(message: string): void {
  console.error(`[${name}] ${message}`)
}

export async function apply(ctx: Context, rawConfig: unknown = {}): Promise<void> {
  let config: ReturnType<typeof resolveConfig>
  try {
    config = resolveConfig(rawConfig)
  } catch (error) {
    log(error instanceof Error ? error.message : 'invalid configuration')
    return
  }
  if (config.bindings.length === 0) return

  const root =
    config.stateDir ?? join(homedir(), '.dsh', 'openspec-issues', config.coordinatorId ?? 'default')
  let lease: OwnerLease
  try {
    lease = await acquireOwner(root, { ownerId: config.coordinatorId ?? 'openspec-issues' })
  } catch (error) {
    log(error instanceof Error ? error.message : 'ownership could not be acquired')
    return
  }
  try {
    const store = new StateStore(join(root, 'state.json'))
    const host = ctx as unknown as HostContextLike
    const get = (service: string): unknown => {
      try {
        return host.get?.(service)
      } catch {
        return undefined
      }
    }
    const tokenFor = async (ref: string): Promise<string> => {
      const credentials = get('credentials') as CredentialsLike | undefined
      const record = await credentials?.readRecord(ref)
      if (record?.kind !== 'api-key' || typeof record.key !== 'string' || record.key === '') {
        throw new Error('bot credential is unavailable')
      }
      return record.key
    }
    const bindingAdapters = new Map<string, ProviderAdapter>()
    for (const binding of config.bindings) {
      bindingAdapters.set(
        binding.id,
        binding.provider === 'github'
          ? new GitHubAdapter({
              transport: fetchTransport(),
              getToken: () => tokenFor(binding.credentialRef),
            })
          : new OneDevAdapter(
              new OneDevHttpBackend({
                transport: fetchTransport(),
                getToken: () => tokenFor(binding.credentialRef),
                server: binding.server,
              }),
            ),
      )
    }
    const sessions = new HostSessionDriver(get, () => lease.assertCurrent())
    const engine = new OpenspecIssuesEngine({
      store,
      bindingAdapters,
      bindings: config.bindings,
      sessions,
      coordinatorId: config.coordinatorId ?? 'openspec-issues',
      assertOwnerCurrent: () => lease.assertCurrent(),
    })
    const reconciler = new Reconciler({
      config,
      bindingAdapters,
      engine,
      store,
      assertOwnerCurrent: () => lease.assertCurrent(),
    })
    const dispose: Array<() => void> = []
    const logError = (message: string): void => log(message)

    const whenService = (service: string, setup: (owner: HostContextLike) => void): void => {
      if (typeof host.inject === 'function') {
        try {
          host.inject([service], setup)
        } catch (error) {
          logError(
            `failed to wait for ${service}: ${error instanceof Error ? error.message : 'error'}`,
          )
        }
        return
      }
      if (get(service) !== undefined) setup(host)
    }
    const useEffect = (owner: HostContextLike, run: () => () => void): void => {
      if (typeof owner.effect === 'function') owner.effect(run, 'openspec-issues registration')
      else {
        const release = run()
        dispose.push(release)
      }
    }

    whenService('tools', (owner) => {
      const tools = owner.get('tools') as ToolRegistryLike | undefined
      if (tools === undefined || typeof tools.register !== 'function') return
      useEffect(owner, () =>
        tools.register({
          name: 'openspec_issues_publish',
          description:
            'Publish the current tracker work item result as summary, answer, question, pull request, phase-ready report, or parked attention. Tracker-visible writes only; never merges, releases or approves.',
          parameters: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: [
                  'summary',
                  'answer',
                  'ask',
                  'ensurePr',
                  'reportPublished',
                  'park',
                  'artifact',
                ],
              },
              jobId: { type: 'string' },
              body: { type: 'string' },
              title: { type: 'string' },
              question: { type: 'string' },
              operationId: { type: 'string' },
              targetType: { type: 'string', enum: ['issue', 'pr'] },
              number: { type: 'number' },
              reason: { type: 'string' },
              name: { type: 'string' },
              mediaType: { type: 'string' },
              contentBase64: { type: 'string' },
            },
            required: ['op', 'jobId'],
            additionalProperties: false,
          },
          output: OUTPUT,
          execute: async (args: unknown, exec: { agent?: { id?: string } }) => {
            const sessionId = exec.agent?.id
            if (typeof sessionId !== 'string') throw new Error('active session is unavailable')
            return await engine.publish(sessionId, args)
          },
        }),
      )
    })

    whenService('commands', (owner) => {
      const commands = owner.get('commands') as CommandsLike | undefined
      if (commands === undefined || typeof commands.register !== 'function') return
      const handler = commandHandler({ engine, reconciler })
      useEffect(owner, () =>
        commands.register({
          definitionId: COMMAND_DEFINITION_ID,
          name: 'openspec-issues',
          description: 'Inspect or operate issue-driven OpenSpec orchestration',
          input: { hint: COMMAND_USAGE.replace('usage: /openspec-issues ', '') },
          handler,
        }),
      )
    })

    const on = host.on
    const off = on?.call(ctx, 'session/event', (session: unknown) => {
      const id = (session as { id?: unknown } | undefined)?.id
      if (typeof id === 'string') void engine.syncSession(id)
    })
    if (off !== undefined) dispose.push(off)

    host.provide?.('openspecIssues', Object.freeze({ status: () => engine.status() }))

    ctx.effect(() => {
      reconciler.start()
      return () => {
        reconciler.stop()
        for (const disposer of dispose.splice(0)) disposer()
        lease.release()
      }
    })
  } catch (error) {
    lease.release()
    throw error
  }
}
