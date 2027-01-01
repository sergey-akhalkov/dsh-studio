import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BindingConfig, ProviderKind } from '../../lib/config.js'
import { OpenspecIssuesEngine } from '../../lib/engine.js'
import type { ProviderAdapter } from '../../lib/provider-contract.js'
import { GitHubAdapter } from '../../lib/provider-github.js'
import { OneDevAdapter, OneDevHttpBackend } from '../../lib/provider-onedev.js'
import { StateStore, type WorkItemRecord } from '../../lib/store.js'
import { makeBinding, onlyItem, publish as publishViaEngine } from '../host/helpers.js'
import { FakeSessions } from './fake.js'
import { GitHubScriptedServer } from './github-fixture.js'
import { OneDevScriptedServer } from './onedev-fixture.js'
import type { ScriptedProvider } from './scripted-provider.js'

/** Deterministic lane driven through a real provider adapter and injected HTTP transport. */
export class RealAdapterScenario {
  readonly kind: ProviderKind
  readonly dir: string
  readonly stateFile: string
  readonly binding: BindingConfig
  readonly fixture: ScriptedProvider
  readonly adapter: ProviderAdapter
  readonly sessions = new FakeSessions()
  readonly store: StateStore
  readonly engine: OpenspecIssuesEngine
  readonly #completedPrompts = new Set<object>()

  constructor(kind: ProviderKind) {
    this.kind = kind
    this.fixture = kind === 'github' ? new GitHubScriptedServer() : new OneDevScriptedServer()
    this.dir = mkdtempSync(join(tmpdir(), 'openspec-real-'))
    this.stateFile = join(this.dir, 'state.json')
    this.binding =
      kind === 'github'
        ? makeBinding('github', {
            server: 'github.com',
            scope: 'owner/repo',
            credentialRef: 'bot',
          })
        : makeBinding('onedev', {
            server: 'dev.example.test',
            scope: 'PROJ/repo',
            credentialRef: 'bot-onedev',
          })
    this.adapter =
      kind === 'github'
        ? new GitHubAdapter({
            transport: this.fixture.transport,
            getToken: async () => 'test-token',
            server: 'github.com',
          })
        : new OneDevAdapter(
            new OneDevHttpBackend({
              transport: this.fixture.transport,
              getToken: async () => 'test-token',
              server: 'https://dev.example.test',
            }),
          )
    this.store = new StateStore(this.stateFile)
    this.engine = new OpenspecIssuesEngine({
      store: this.store,
      adapters: new Map([[kind, this.adapter]]),
      bindings: [this.binding],
      sessions: this.sessions,
      coordinatorId: 'openspec-issues',
      now: () => '2027-01-01T00:00:00Z',
    })
  }

  item(): WorkItemRecord {
    return onlyItem(this.store)
  }

  leadSessionId(): string {
    return this.item().sessionId
  }

  async scanIssue(): Promise<void> {
    await this.engine.processIssue(this.binding, await this.adapter.observeIssue(this.binding, 1))
  }

  async observePull(number: number): Promise<void> {
    await this.engine.processPull(
      this.binding,
      await this.adapter.observePullRequest(this.binding, number),
    )
  }

  async scan(): Promise<void> {
    await this.scanIssue()
    for (const item of Object.values(this.store.read().items)) {
      for (const number of new Set(item.prs.map((pr) => pr.number))) {
        await this.observePull(number)
      }
    }
  }

  async publish(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return await publishViaEngine(this.engine, this.store, this.leadSessionId(), args)
  }

  async finishTurn(): Promise<void> {
    const sessionId = this.leadSessionId()
    const prompt = this.sessions.prompts.filter((entry) => entry.sessionId === sessionId).at(-1)
    if (prompt === undefined) throw new Error('no lead prompt to complete')
    if (!this.#completedPrompts.has(prompt)) {
      this.sessions.complete(sessionId, prompt.requestId)
      this.#completedPrompts.add(prompt)
    }
    await this.engine.syncActiveSessions()
  }
}
