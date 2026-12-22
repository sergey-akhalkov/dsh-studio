import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import {
  copyRegistryToCheckout,
  parseBacklogConfig,
  readBacklogConfig,
} from '../src/host/config.ts'
import {
  initialReleaseState,
  readReleaseState,
  releaseStateFile,
  updateReleaseState,
} from '../src/host/release-state.ts'
import { buildReleaseTool } from '../src/host/release-tool.ts'
import {
  applyBacklogTasks,
  backlogTaskMarker,
  backlogTaskTitle,
  type NewSessionTarget,
  registryIdOf,
  type ScheduleApi,
  type ScheduleTask,
} from '../src/host/schedule.ts'
import { readTaskBinding } from '../src/host/state.ts'

const NOW = Date.parse('2026-12-14T06:15:00.000Z')
const HEAD = 'a1'.repeat(20)
const BASE = 'b0'.repeat(20)
const COMMIT = 'c3'.repeat(20)
const TREE = 'd4'.repeat(20)
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return directory
}

interface CreateRequest {
  readonly title: string
  readonly prompt: string
  readonly timing: { readonly kind: 'rrule'; readonly rrule: string }
  readonly target: NewSessionTarget
}

class FakeSchedule implements ScheduleApi {
  readonly tasks: ScheduleTask[] = []
  readonly creates: CreateRequest[] = []
  readonly edits: unknown[] = []
  private sequence = 0

  create(request: CreateRequest): Promise<ScheduleTask> {
    this.sequence += 1
    const task: ScheduleTask = {
      id: `task-${String(this.sequence)}`,
      title: request.title,
      prompt: request.prompt,
      rrule: request.timing.rrule,
      status: 'active',
    }
    this.tasks.push(task)
    this.creates.push(request)
    return Promise.resolve(task)
  }

  list(): Promise<{ readonly items: readonly ScheduleTask[]; readonly total: number }> {
    return Promise.resolve({ items: [...this.tasks], total: this.tasks.length })
  }

  edit(
    request:
      | { readonly id: string; readonly action: 'delete' }
      | {
          readonly id: string
          readonly action: 'update'
          readonly patch: {
            readonly title?: string
            readonly prompt?: string
            readonly timing?: { readonly kind: 'rrule'; readonly rrule: string }
            readonly target?: NewSessionTarget
          }
        },
  ): Promise<unknown> {
    this.edits.push(request)
    const index = this.tasks.findIndex((task) => task.id === request.id)
    if (request.action === 'delete') {
      if (index >= 0) this.tasks.splice(index, 1)
    } else if (index >= 0) {
      const patch = request.patch
      this.tasks[index] = {
        ...(this.tasks[index] as ScheduleTask),
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
        ...(patch.timing === undefined ? {} : { rrule: patch.timing.rrule }),
      }
    }
    return Promise.resolve(undefined)
  }
}

function planStub(): CommandRunner {
  return {
    run(command, args): Promise<CommandResult> {
      if (command === process.execPath) {
        return Promise.resolve({
          exitCode: 0,
          stdout: JSON.stringify({ from: 'v1.2.3', to: HEAD, changes: [], issues: [] }),
          stderr: '',
        })
      }
      const ok = (stdout = ''): Promise<CommandResult> =>
        Promise.resolve({ exitCode: 0, stdout, stderr: '' })
      if (command === 'gh') {
        if (args[0] === 'api') {
          const endpoint = args.at(-1) ?? ''
          if (endpoint.includes('/releases')) {
            return ok(
              JSON.stringify([
                [
                  {
                    tag_name: 'v1.2.3',
                    draft: false,
                    prerelease: false,
                    published_at: '2026-12-01T00:00:00Z',
                  },
                ],
              ]),
            )
          }
          if (endpoint.includes('/pulls?')) return ok('[[]]')
          if (/\/issues\/\d+$/u.test(endpoint)) {
            return ok(JSON.stringify({ number: Number(endpoint.split('/').pop()), labels: [] }))
          }
          return ok('[]')
        }
        if (args[0] === 'repo' && args[1] === 'view') {
          return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
        }
        if (args[0] === 'release' && args[1] === 'list') {
          return ok(
            JSON.stringify([
              {
                tagName: 'v1.2.3',
                isDraft: false,
                isPrerelease: false,
                publishedAt: '2026-12-01T00:00:00Z',
              },
            ]),
          )
        }
        if (args[0] === 'pr' || args[0] === 'issue' || args[0] === 'run') return ok('[]')
        return ok('')
      }
      if (command !== 'git') return ok('')
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${HEAD}\n`)
      if (args[0] === 'rev-parse' && (args[1] ?? '').startsWith('refs/tags/'))
        return ok(`${BASE}\n`)
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'show') {
        if ((args[1] ?? '').endsWith('package.json')) {
          return ok(JSON.stringify({ version: '1.2.3' }))
        }
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
      }
      if (args[0] === 'log') return ok('')
      if (args[0] === 'diff') return ok('docs/releasing.md\n')
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'tag') return ok('v1.2.3\n')
      return ok('')
    },
  }
}

function publishStub(): { readonly runner: CommandRunner; readonly pushes: () => number } {
  let remote = HEAD
  let pushes = 0
  const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
  const runner: CommandRunner = {
    run(command, args): Promise<CommandResult> {
      if (command === 'gh') {
        if (args[0] === 'api' && (args.at(-1) ?? '').includes('/releases')) {
          return Promise.resolve(
            ok(
              JSON.stringify([
                [
                  {
                    tag_name: 'v1.2.3',
                    draft: false,
                    prerelease: false,
                    published_at: '2026-12-01T00:00:00Z',
                  },
                ],
              ]),
            ),
          )
        }
        return Promise.resolve({
          exitCode: 1,
          stdout: '',
          stderr: `unexpected gh ${args.join(' ')}`,
        })
      }
      if (command !== 'git') {
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: `unexpected ${command}` })
      }
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref')
        return Promise.resolve(ok('HEAD\n'))
      if (args[0] === 'rev-parse' && args[1] === '--verify' && args[2]?.startsWith(COMMIT)) {
        return Promise.resolve(ok(`${COMMIT}\n`))
      }
      if (args[0] === 'rev-list' && args[1] === '--parents') {
        return Promise.resolve(ok(`${COMMIT} ${HEAD}\n`))
      }
      if (args[0] === 'rev-parse' && args[1] === `${COMMIT}^{tree}`) {
        return Promise.resolve(ok(`${TREE}\n`))
      }
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return Promise.resolve(ok('https://github.com/owner/repo.git\n'))
      }
      if (args[0] === 'ls-remote') {
        const ref = args[2] ?? ''
        if (ref === 'refs/heads/main') {
          return Promise.resolve(ok(remote === '' ? '' : `${remote}\t${ref}\n`))
        }
        return Promise.resolve(ok(''))
      }
      if (args[0] === '-c' && args[2] === 'push') {
        pushes += 1
        remote = COMMIT
        return Promise.resolve(ok())
      }
      if (args[0] === 'merge-base') {
        return Promise.resolve({ exitCode: remote === COMMIT ? 0 : 1, stdout: '', stderr: '' })
      }
      return Promise.resolve(ok())
    },
  }
  return { runner, pushes: () => pushes }
}

describe('isolated daily release acceptance', () => {
  it('keeps the release job inactive on install and creates no scheduled task', async () => {
    const checkout = await tempDir('backlog-release-accept-checkout-')
    const main = await tempDir('backlog-release-accept-main-')
    const config = parseBacklogConfig(undefined, main)
    expect(config.jobs.find((job) => job.kind === 'release')).toMatchObject({
      enabled: false,
      rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
      cap: 1,
    })
    const schedule = new FakeSchedule()
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: main,
      schedule,
    })
    expect(plan.created).not.toContain('release')
    expect(plan.tasks.some((task) => task.title === backlogTaskTitle('release'))).toBe(false)
    expect(schedule.creates.some((create) => create.title === backlogTaskTitle('release'))).toBe(
      false,
    )
    expect(plan.tasks.filter((task) => task.title === backlogTaskTitle('monitor'))).toHaveLength(1)
  })

  it('creates one release task on explicit bootstrap, updates it on sync, and removes it when disabled', async () => {
    const checkout = await tempDir('backlog-release-bootstrap-checkout-')
    const main = await tempDir('backlog-release-bootstrap-main-')
    const enabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }),
      main,
    )
    expect(enabled.jobs.find((job) => job.kind === 'release')?.enabled).toBe(true)
    const schedule = new FakeSchedule()
    const bootstrapped = await applyBacklogTasks({
      config: enabled,
      checkoutPath: checkout,
      registryRoot: main,
      schedule,
    })
    expect(bootstrapped.created.filter((id) => id === 'release')).toEqual(['release'])
    const created = schedule.creates.filter((entry) => entry.title === backlogTaskTitle('release'))
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      title: 'Backlog: release',
      timing: { kind: 'rrule', rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY' },
      target: { kind: 'new', create: { cwd: checkout } },
    })
    expect(created[0]?.prompt).toContain('backlog_release')
    expect(created[0]?.prompt).toContain('scheduled release protocol')
    expect(created[0]?.prompt).toContain('Never create tags or GitHub Releases')
    const rrule = 'DTSTART:20270101T061500Z\nRRULE:FREQ=WEEKLY'
    const edited = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: true, rrule }] }),
      main,
    )
    const synced = await applyBacklogTasks({
      config: edited,
      checkoutPath: checkout,
      registryRoot: main,
      schedule,
    })
    expect(synced.updated).toEqual(['release'])
    expect(synced.created).toEqual([])
    expect(
      schedule.tasks.filter((task) => task.title === backlogTaskTitle('release')),
    ).toHaveLength(1)
    expect(schedule.tasks.find((task) => task.title === backlogTaskTitle('release'))?.rrule).toBe(
      rrule,
    )
    const disabled = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: false }] }),
      main,
    )
    const removed = await applyBacklogTasks({
      config: disabled,
      checkoutPath: checkout,
      registryRoot: main,
      schedule,
    })
    expect(removed.removed).toEqual(['release'])
    expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('release'))).toBe(false)
    expect(
      schedule.tasks.filter((task) => task.title === backlogTaskTitle('monitor')),
    ).toHaveLength(1)
    expect(readBacklogConfig(main).jobs.find((job) => job.kind === 'release')?.enabled).toBe(false)
  })

  it('keeps an existing custom job named release scheduled on sync when its kind is discovery', async () => {
    const checkout = await tempDir('backlog-release-custom-checkout-')
    const main = await tempDir('backlog-release-custom-main-')
    const rrule = 'DTSTART:20270101T130000Z\nRRULE:FREQ=DAILY'
    const custom = parseBacklogConfig(
      JSON.stringify({
        jobs: [{ id: 'release', kind: 'discovery', skill: 'backlog-docs', cap: 1, rrule }],
      }),
      main,
    )
    expect(custom.jobs.find((job) => job.id === 'release')).toMatchObject({
      kind: 'discovery',
      enabled: true,
    })
    const schedule = new FakeSchedule()
    schedule.tasks.push({
      id: 'custom-release',
      title: backlogTaskTitle('release'),
      prompt: `Run the custom job ${backlogTaskMarker('release', checkout, registryIdOf(main))}`,
      rrule,
      status: 'active',
    })
    const synced = await applyBacklogTasks({
      config: custom,
      checkoutPath: checkout,
      registryRoot: main,
      schedule,
    })
    expect(synced.removed).toEqual([])
    expect(synced.tasks.some((task) => task.id === 'custom-release')).toBe(true)
    expect(schedule.edits.some((edit) => (edit as { action?: string }).action === 'delete')).toBe(
      false,
    )
  })

  it('keeps a standard task retyped as release disabled through load, sync, and Host refusal', async () => {
    const checkout = await tempDir('backlog-release-retyped-checkout-')
    const main = await tempDir('backlog-release-retyped-main-')
    const rrule = 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY'
    await mkdir(join(main, '.dsh'), { recursive: true })
    await writeFile(
      join(main, '.dsh', 'backlog.json'),
      JSON.stringify({
        jobs: [
          { id: 'release', enabled: false },
          { id: 'proposal', kind: 'release', skill: 'backlog-release', rrule },
        ],
      }),
      'utf8',
    )
    const config = readBacklogConfig(main)
    expect(config.jobs.find((job) => job.id === 'proposal')).toMatchObject({
      kind: 'release',
      enabled: false,
    })
    expect(config.jobs.some((job) => job.kind === 'release' && job.enabled)).toBe(false)
    const schedule = new FakeSchedule()
    const plan = await applyBacklogTasks({
      config,
      checkoutPath: checkout,
      registryRoot: main,
      schedule,
    })
    expect(plan.created).not.toContain('proposal')
    expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('proposal'))).toBe(false)
    expect(schedule.creates.some((create) => create.prompt.includes('backlog_release'))).toBe(false)
    const base = planStub()
    let commandCalls = 0
    const stub: CommandRunner = {
      run(command, args, options) {
        commandCalls += 1
        return base.run(command, args, options)
      },
    }
    let tokenCalls = 0
    const tool = buildReleaseTool({
      resolveRoot: () => checkout,
      gh: stub,
      git: stub,
      runner: stub,
      token: () => {
        tokenCalls += 1
        return Promise.resolve('app-token')
      },
      readConfig: () => config,
      reviews: () => ({ live: () => Promise.resolve([]) }),
      now: () => NOW,
    })
    const scheduled = {
      signal: undefined,
      agent: {
        session: {
          snapshotEvents: () => [
            {
              type: 'user/message',
              data: {
                source: { kind: 'schedule' },
                content: [
                  {
                    type: 'text',
                    text: `Task marker: ${backlogTaskMarker('proposal', checkout, registryIdOf(main))}`,
                  },
                ],
              },
            },
          ],
        },
      },
    } as never
    const prepared = (await tool.execute({ action: 'prepare', runId: 'run-1' }, scheduled)) as {
      ok: boolean
      reason: string
    }
    expect(prepared.ok).toBe(false)
    expect(prepared.reason).toContain('disabled')
    const published = (await tool.execute({ action: 'publish', runId: 'run-1' }, scheduled)) as {
      ok: boolean
      reason: string
    }
    expect(published.ok).toBe(false)
    expect(published.reason).toContain('disabled')
    expect(tokenCalls).toBe(0)
    expect(commandCalls).toBe(0)
  })

  it('performs a read-only plan on the designated configuration shape without enabling or initiating a release', async () => {
    const root = await tempDir('backlog-release-designated-')
    const config = parseBacklogConfig(undefined, root)
    const stub = planStub()
    const tool = buildReleaseTool({
      resolveRoot: () => root,
      gh: stub,
      git: stub,
      runner: stub,
      token: () => Promise.resolve('app-token'),
      readConfig: () => config,
      reviews: () => ({ live: () => Promise.resolve([]) }),
      now: () => NOW,
    })
    const result = (await tool.execute({ action: 'plan' }, {} as never)) as {
      enabled: boolean
      plan: { decision: string; bump?: string; version?: string; blockers: string[] }
    }
    expect(result.enabled).toBe(false)
    expect(result.plan).toMatchObject({
      decision: 'planned',
      bump: 'patch',
      version: '1.2.4',
      blockers: [],
    })
    expect(existsSync(releaseStateFile(root))).toBe(false)
    expect(existsSync(join(root, '.dsh', 'backlog', 'release'))).toBe(false)
  })

  it('blocks prepare and publish from the old session after the job moves and is disabled', async () => {
    for (const move of [false, true]) {
      const main = await tempDir('backlog-release-move-main-')
      const checkoutA = await tempDir('backlog-release-move-a-')
      const checkoutB = await tempDir('backlog-release-move-b-')
      const writeRegistry = async (enabled: boolean): Promise<void> => {
        await mkdir(join(main, '.dsh'), { recursive: true })
        await writeFile(
          join(main, '.dsh', 'backlog.json'),
          JSON.stringify({
            repository: 'owner/repo',
            jobs: [{ id: 'release', enabled }],
          }),
          'utf8',
        )
      }
      await writeRegistry(true)
      const enabled = readBacklogConfig(main)
      const schedule = new FakeSchedule()
      await applyBacklogTasks({
        config: enabled,
        checkoutPath: checkoutA,
        registryRoot: main,
        schedule,
      })
      await copyRegistryToCheckout(main, checkoutA)
      await updateReleaseState(checkoutA, () => ({
        ...initialReleaseState({
          repository: 'owner/repo',
          occurrence: '2026-12-14',
          runId: 'run-old',
          baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
          head: HEAD,
          version: '1.2.4',
          expectedIssues: [7],
          phase: 'prepared',
          now: NOW,
        }),
        preparedCommit: COMMIT,
        preparedTree: TREE,
      }))
      if (move) {
        await applyBacklogTasks({
          config: enabled,
          checkoutPath: checkoutB,
          registryRoot: main,
          schedule,
        })
        await copyRegistryToCheckout(main, checkoutB)
      }
      await writeRegistry(false)
      const disabled = readBacklogConfig(main)
      const synced = await applyBacklogTasks({
        config: disabled,
        checkoutPath: move ? checkoutB : checkoutA,
        registryRoot: main,
        schedule,
      })
      expect(synced.removed).toEqual(['release'])
      expect(schedule.tasks.some((task) => task.title === backlogTaskTitle('release'))).toBe(false)
      await copyRegistryToCheckout(main, move ? checkoutB : checkoutA)
      if (move) {
        expect(readBacklogConfig(checkoutA).jobs.find((job) => job.id === 'release')?.enabled).toBe(
          true,
        )
        expect((await readTaskBinding(checkoutA))?.jobs.release).toBeDefined()
      }
      const stub = publishStub()
      let tokenCalls = 0
      const tool = buildReleaseTool({
        resolveRoot: () => checkoutA,
        gh: stub.runner,
        git: stub.runner,
        runner: stub.runner,
        token: () => {
          tokenCalls += 1
          return Promise.resolve('app-token')
        },
        reviews: () => ({ live: () => Promise.resolve([]) }),
        now: () => NOW,
      })
      const oldSession = {
        signal: undefined,
        agent: {
          session: {
            snapshotEvents: () => [
              {
                type: 'user/message',
                data: {
                  source: { kind: 'schedule' },
                  content: [
                    {
                      type: 'text',
                      text: `Task marker: ${backlogTaskMarker('release', checkoutA, registryIdOf(main))}`,
                    },
                  ],
                },
              },
            ],
          },
        },
      } as never
      const prepared = (await tool.execute({ action: 'prepare', runId: 'run-1' }, oldSession)) as {
        ok: boolean
        reason: string
      }
      expect(prepared.ok).toBe(false)
      expect(prepared.reason).toContain('disabled')
      const published = (await tool.execute({ action: 'publish', runId: 'run-1' }, oldSession)) as {
        ok: boolean
        reason: string
      }
      expect(published.ok).toBe(false)
      expect(published.reason).toContain('disabled')
      expect(stub.pushes()).toBe(0)
      expect(tokenCalls).toBe(0)
      expect((await readReleaseState(checkoutA))?.phase).toBe('prepared')
    }
  })
})
