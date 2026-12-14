import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { buildBoard, buildBoardTool, type PullRequestInfo } from '../src/host/board.ts'
import type { CommandRunner } from '../src/host/command.ts'
import { writeApproval, writeClaimRecord } from '../src/host/state.ts'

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
})
