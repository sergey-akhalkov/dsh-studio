import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildBoard,
  buildBoardTool,
  buildDependencyBoard,
  type PullRequestInfo,
} from '../src/host/board.ts'
import type { CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import { writeApproval, writeClaimRecord, writeIssueBinding } from '../src/host/state.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-board-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

const proposal: PullRequestInfo = {
  number: 11,
  headRefName: 'automation/change/one',
  state: 'MERGED',
  mergedAt: '2026-12-12T10:00:00Z',
  headRefOid: 'head-1',
}
const implementation: PullRequestInfo = {
  number: 12,
  headRefName: 'automation/impl/one',
  state: 'OPEN',
  headRefOid: 'head-2',
}

describe('owner board', () => {
  it('shows every participating issue stage, linked pull requests, H1 approval, archive progress and next owner action without starting a session or writing GitHub', async () => {
    const binding = (issue: number, sessionId: string) => ({
      version: 1 as const,
      repository: 'owner/repo',
      issue,
      checkout: '/automation',
      taskId: `task-${String(issue)}`,
      sessionId,
      status: 'active' as const,
      change: 'one',
      participation: 'label-driven',
      stage: 'apply',
      stageHistory: [
        {
          stage: 'propose',
          event: `propose-${String(issue)}`,
          status: 'completed',
          at: '2026-12-12T10:00:00Z',
        },
      ],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-12-12T09:00:00Z',
      updatedAt: '2026-12-12T12:00:00Z',
    })
    const rows = buildBoard(
      [
        { ...proposal, state: 'MERGED', mergedAt: '2026-12-12T10:00:00Z' },
        { ...implementation, state: 'OPEN', headRefOid: 'head-2' },
      ],
      {
        approvals: {
          12: { reviewId: 5, commitSha: 'head-2', approvedAt: '2026-12-12T12:00:00Z' },
        },
        archives: {
          12: {
            change: 'one',
            pullRequest: 12,
            h1: 'head-2',
            h2: 'head-3',
            archivedAt: '2026-12-12T12:30:00Z',
          },
        },
        issues: [binding(7, 'session-7'), binding(8, 'session-8')],
      },
    )
    const issueRows = rows.filter((row) => row.issue !== undefined)
    expect(issueRows.map((row) => row.issue)).toEqual([7, 8])
    for (const row of issueRows) {
      expect(row).toMatchObject({
        change: 'one',
        issue: row.issue,
        stage: 'apply',
        linkedChange: 'one',
        proposal: '#11 merged',
        implementation: '#12 open',
      })
      expect(row.state).toContain('H1 head-2 approved')
      expect(row.state).toContain('archive head-3 pending checks')
      expect(row.state).toMatch(/issue #\d+ stage apply/u)
      expect(row.nextAction).toMatch(/archive checks|Approve|Wait/u)
    }
    const root = await tempRoot()
    await mkdir(join(root, '.dsh', 'backlog'), { recursive: true })
    await writeIssueBinding(root, {
      ...binding(9, 'session-9'),
      status: 'suspended',
      blockedReason: 'the bound session is missing',
    })
    const tool = buildBoardTool({
      resolveRoot: () => root,
      gh: {
        run: () => Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' }),
      },
      token: () => Promise.resolve('token'),
      readConfig: () => {
        const config = parseBacklogConfig(undefined, root)
        return { ...config, checkoutPath: root }
      },
    })
    const result = (await tool.execute({}, {} as ToolRunContext)) as {
      rows: Array<{ issue?: number; nextAction: string; state: string }>
    }
    expect(result.rows[0]).toMatchObject({ issue: 9 })
    expect(result.rows[0]?.nextAction).toMatch(/Recover the bound session of issue #9/u)
    expect(result.rows[0]?.state).toMatch(/blocked: the bound session is missing/u)
  })

  it('shows both pull requests and the next owner action for one change', () => {
    const rows = buildBoard([proposal, implementation], {
      approvals: {
        12: { reviewId: 5, commitSha: 'head-2', approvedAt: '2026-12-12T12:00:00Z' },
      },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      change: 'one',
      proposal: '#11 merged',
      implementation: '#12 open',
    })
    expect(rows[0]?.state).toContain('implementation head approved')
    expect(rows[0]?.nextAction).toContain('archive and merge')
  })

  it('names the owner review while an implementation head is unapproved', () => {
    const rows = buildBoard([proposal, implementation])
    expect(rows[0]?.nextAction).toMatch(/Approve the presented head.*#12/u)
    expect(rows[0]?.state).toContain('awaits the owner approval review')
  })

  it('names the proposal review before any implementation exists', () => {
    const rows = buildBoard([
      { number: 7, headRefName: 'automation/change/two', state: 'OPEN', headRefOid: 'head-a' },
    ])
    expect(rows[0]?.state).toContain('proposal awaits the owner review')
    expect(rows[0]?.nextAction).toMatch(/Approve proposal pull request #7/u)
  })

  it('shows a claim without a pull request and ignores a foreign branch', () => {
    const rows = buildBoard(
      [{ number: 9, headRefName: 'feature/other', state: 'OPEN' }],
      {
        claims: [
          {
            change: 'three',
            ref: 'refs/heads/automation/claim/three',
            sha: 'a'.repeat(40),
            runId: 'run-3',
            attempt: 'attempt-1',
            acquiredAt: 1,
            expiresAt: 10,
          },
        ],
      },
      5,
    )
    expect(rows).toEqual([
      {
        change: 'three',
        state: 'claimed',
        nextAction: 'Wait for the proposal pull request',
      },
    ])
  })

  it('prefers the current proposal pull request by state and number', () => {
    const rows = buildBoard([
      { number: 9, headRefName: 'automation/change/one', state: 'CLOSED', mergedAt: null },
      { number: 15, headRefName: 'automation/change/one', state: 'OPEN', headRefOid: 'head-15' },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ change: 'one', proposal: '#15 open' })
    expect(rows[0]?.nextAction).toMatch(/Approve proposal pull request #15/u)
    expect(rows[0]?.state).not.toContain('#9')
  })

  it('names a re-proposal when the current proposal closed without a merge', () => {
    const rows = buildBoard([
      { number: 9, headRefName: 'automation/change/one', state: 'CLOSED', mergedAt: null },
    ])
    expect(rows[0]).toMatchObject({ change: 'one', proposal: '#9 closed' })
    expect(rows[0]?.state).toContain('proposal closed without a merge')
    expect(rows[0]?.nextAction).toBe('Re-propose the change')
  })

  it('waits for the implementation pull request when the merged proposal is claimed', () => {
    const now = 10_000
    const rows = buildBoard(
      [proposal],
      {
        claims: [
          {
            change: 'one',
            ref: 'refs/heads/automation/claim/one',
            sha: 'a'.repeat(40),
            runId: 'run-5',
            attempt: 'attempt-1',
            acquiredAt: 1,
            expiresAt: now + 60_000,
          },
        ],
      },
      now,
    )
    expect(rows[0]).toMatchObject({ change: 'one', proposal: '#11 merged' })
    expect(rows[0]?.state).toContain('implementation claimed')
    expect(rows[0]?.nextAction).toMatch(
      /Wait for the implementation pull request for change "one"/u,
    )
  })

  it('does not wait for a merged implementation under a live claim', () => {
    const now = 10_000
    const rows = buildBoard(
      [
        {
          number: 15,
          headRefName: 'automation/change/one',
          state: 'MERGED',
          mergedAt: '2026-12-12T10:00:00Z',
          headRefOid: 'head-1',
        },
        {
          number: 21,
          headRefName: 'automation/impl/one',
          state: 'MERGED',
          mergedAt: '2026-12-12T11:00:00Z',
          headRefOid: 'head-2',
        },
      ],
      {
        claims: [
          {
            change: 'one',
            ref: 'refs/heads/automation/claim/one',
            sha: 'a'.repeat(40),
            runId: 'run-5',
            attempt: 'attempt-1',
            acquiredAt: 1,
            expiresAt: now + 60_000,
          },
        ],
      },
      now,
    )
    expect(rows[0]).toMatchObject({
      change: 'one',
      proposal: '#15 merged',
      implementation: '#21 merged',
    })
    // The completed implementation wins over the claim wait branch.
    expect(rows[0]?.state).toContain('implementation merged')
    expect(rows[0]?.state).not.toContain('implementation claimed')
    expect(rows[0]?.nextAction).toBe('None')
  })

  it('reads the board without an agent session and never writes', async () => {
    const main = await tempRoot()
    const checkout = `${main}-automation`
    cleanups.push(async () => {
      await rm(checkout, { recursive: true, force: true })
    })
    await mkdir(join(checkout, '.dsh'), { recursive: true })
    await writeApproval(checkout, 12, {
      reviewId: 5,
      commitSha: 'head-2',
      approvedAt: '2026-12-12T12:00:00Z',
    })
    await writeClaimRecord(checkout, {
      change: 'four',
      ref: 'refs/heads/automation/claim/four',
      sha: 'b'.repeat(40),
      runId: 'run-4',
      attempt: 'attempt-1',
      acquiredAt: 1,
      expiresAt: Date.now() + 60_000,
    })
    const calls: Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv; cwd?: string }> = []
    const gh: CommandRunner = {
      run(_command, args, options) {
        calls.push({
          args,
          ...(options?.env === undefined ? {} : { env: options.env }),
          ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
        })
        return Promise.resolve({
          exitCode: 0,
          stdout: JSON.stringify([
            { ...proposal },
            { ...implementation },
            { number: 13, headRefName: 'automation/change/other', state: 'OPEN' },
          ]),
          stderr: '',
        })
      },
    }
    const tool = buildBoardTool({
      resolveRoot: () => main,
      gh,
      token: () => Promise.resolve('ghs_app'),
    })
    // No agent session: the process works in the main checkout, while the
    // approval lives in the configured dedicated checkout.
    const exec = {
      signal: new AbortController().signal,
    } as unknown as ToolRunContext
    const value = (await tool.execute({}, exec)) as { rows: Array<Record<string, string>> }
    expect(value.rows).toHaveLength(3)
    expect(value.rows[0]).toMatchObject({
      change: 'four',
      state: 'claimed',
      nextAction: 'Wait for the proposal pull request',
    })
    expect(value.rows[1]).toMatchObject({
      change: 'one',
      proposal: '#11 merged',
      implementation: '#12 open',
    })
    expect(value.rows[1]?.state).toContain('implementation head approved')
    expect(value.rows[1]?.nextAction).toContain('archive and merge')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.args.slice(0, 6)).toEqual(['pr', 'list', '--state', 'all', '--limit', '100'])
    expect(calls[0]?.cwd).toBe(checkout)
    expect(calls[0]?.env?.GH_TOKEN).toBe('ghs_app')
    for (const forbidden of ['create', 'comment', 'edit', 'merge', 'reopen', 'delete']) {
      expect(calls[0]?.args).not.toContain(forbidden)
    }
  })

  it('lists the open dependency pull request outside change rows with its state and next owner action', async () => {
    const dependency: PullRequestInfo = {
      number: 20,
      headRefName: 'automation/dependencies/2026-12-14',
      state: 'OPEN',
      headRefOid: 'dep-head',
    }
    expect(buildBoard([proposal, implementation, dependency])).toHaveLength(1)
    expect(buildDependencyBoard([proposal, dependency])).toEqual([
      expect.objectContaining({
        number: 20,
        branch: 'automation/dependencies/2026-12-14',
        state: 'awaiting owner review',
        nextAction: expect.stringMatching(/Approve the presented head.*#20/u),
      }),
    ])
    expect(
      buildDependencyBoard([dependency], {
        approvals: {
          20: { reviewId: 3, commitSha: 'dep-head', approvedAt: '2026-12-14T12:00:00Z' },
        },
      })[0],
    ).toMatchObject({ state: 'approved; merge pending' })
    expect(
      buildDependencyBoard([{ ...dependency, headRefOid: 'new-head' }], {
        approvals: {
          20: { reviewId: 3, commitSha: 'dep-head', approvedAt: '2026-12-14T12:00:00Z' },
        },
        monitors: { 20: { failures: 2, escalatedAt: '2026-12-14T13:00:00Z' } },
      })[0],
    ).toMatchObject({ state: 'checks failed; monitor waiting' })
    expect(buildDependencyBoard([{ ...dependency, state: 'MERGED' }])).toEqual([])
  })

  it('returns the dependency rows separately from the board tool rows', async () => {
    const root = await tempRoot()
    const calls: unknown[] = []
    const gh: CommandRunner = {
      run(_command, args) {
        calls.push(args)
        return Promise.resolve({
          exitCode: 0,
          stdout: JSON.stringify([
            proposal,
            {
              number: 20,
              headRefName: 'automation/dependencies/2026-12-14',
              state: 'OPEN',
              headRefOid: 'dep-head',
            },
          ]),
          stderr: '',
        })
      },
    }
    const tool = buildBoardTool({
      resolveRoot: () => root,
      gh,
      token: () => Promise.resolve('ghs_app'),
      readConfig: () => ({ ...parseBacklogConfig(undefined, root), checkoutPath: root }),
    })
    const value = (await tool.execute({}, {} as ToolRunContext)) as {
      rows: unknown[]
      dependencies: Array<{ number: number; state: string }>
    }
    expect(value.rows).toHaveLength(1)
    expect(value.dependencies).toEqual([
      expect.objectContaining({ number: 20, state: 'awaiting owner review' }),
    ])
    expect(calls).toHaveLength(1)
  })

  it('stops an unsupported tracker before minting a token or calling GitHub', async () => {
    const root = await tempRoot()
    let minted = 0
    let called = 0
    const tool = buildBoardTool({
      resolveRoot: () => root,
      gh: {
        run: () => {
          called += 1
          return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '' })
        },
      },
      token: () => {
        minted += 1
        return Promise.resolve('token')
      },
      readConfig: () => ({
        ...parseBacklogConfig(JSON.stringify({ tracker: 'onedev' }), root),
        checkoutPath: root,
      }),
    })
    await expect(tool.execute({}, {} as ToolRunContext)).rejects.toThrow(
      /tracker "github".*onedev/u,
    )
    expect(minted).toBe(0)
    expect(called).toBe(0)
  })
})
