import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import { buildLockTool, type HostSeams } from '../src/host/tools.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-tools-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function seams(root: string, branch: string, now = () => 1_000): HostSeams {
  const git: CommandRunner = {
    run: () => Promise.resolve({ exitCode: 0, stdout: `${branch}\n`, stderr: '' }),
  }
  const unused: CommandRunner = {
    run: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unused' }),
  }
  const api: GithubApi = {
    request<T>() {
      return Promise.resolve({ status: 500, data: {} as T })
    },
  }
  return {
    resolveRoot: () => root,
    gh: unused,
    openspec: unused,
    git,
    api,
    credentials: { readRecord: () => Promise.resolve(undefined) },
    schedule: () => undefined,
    tools: undefined,
    readConfig: (path) => parseBacklogConfig(undefined, path),
    now,
  }
}

const exec = { signal: new AbortController().signal } as unknown as ToolRunContext

describe('backlog lock tool', () => {
  it('serializes the proposal, implementation, and monitor over the checkout', async () => {
    const root = await tempRoot()
    let branch = 'automation/change/A'
    const tool = buildLockTool({
      ...seams(root, branch),
      git: {
        run: () => Promise.resolve({ exitCode: 0, stdout: `${branch}\n`, stderr: '' }),
      },
    })
    const proposal = (await tool.execute(
      {
        action: 'acquire',
        job: 'proposal',
        runId: 'run-proposal',
        expectedBranch: 'automation/change/A',
        ttlSeconds: 60,
        waitSeconds: 0,
      },
      exec,
    )) as Record<string, unknown>
    expect(proposal).toMatchObject({ acquired: true, branch: 'automation/change/A' })

    const implementation = (await tool.execute(
      { action: 'acquire', job: 'implementation', runId: 'run-impl', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(implementation).toMatchObject({
      acquired: false,
      reason: 'busy',
      holder: { runId: 'run-proposal' },
    })

    const monitor = (await tool.execute(
      { action: 'acquire', job: 'monitor', runId: 'run-monitor', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(monitor).toMatchObject({ acquired: false, reason: 'busy' })

    expect(
      (await tool.execute(
        { action: 'release', job: 'proposal', runId: 'run-proposal' },
        exec,
      )) as Record<string, unknown>,
    ).toMatchObject({ released: true })

    branch = 'automation/impl/B'
    const afterRelease = (await tool.execute(
      {
        action: 'acquire',
        job: 'implementation',
        runId: 'run-impl',
        expectedBranch: 'automation/impl/B',
        waitSeconds: 0,
      },
      exec,
    )) as Record<string, unknown>
    expect(afterRelease).toMatchObject({ acquired: true, branch: 'automation/impl/B' })
    expect(
      (await tool.execute(
        { action: 'release', job: 'implementation', runId: 'run-impl' },
        exec,
      )) as Record<string, unknown>,
    ).toMatchObject({ released: true })

    const monitorAgain = (await tool.execute(
      { action: 'acquire', job: 'monitor', runId: 'run-monitor', waitSeconds: 0 },
      exec,
    )) as Record<string, unknown>
    expect(monitorAgain).toMatchObject({ acquired: true, branch: 'automation/impl/B' })
  })

  it('refuses an unknown lock job and a missing run id', async () => {
    const root = await tempRoot()
    const tool = buildLockTool(seams(root, 'automation/change/A'))
    await expect(
      tool.execute({ action: 'acquire', job: 'release', runId: 'run-1' }, exec),
    ).rejects.toThrow(/job must be proposal, implementation, or monitor/u)
    await expect(tool.execute({ action: 'acquire', job: 'proposal' }, exec)).rejects.toThrow(
      /runId is required/u,
    )
  })
})
