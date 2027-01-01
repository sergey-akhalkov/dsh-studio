import { describe, expect, it } from 'vitest'
import { markerFor } from '../../lib/provider-contract.js'
import { RealAdapterScenario } from '../support/real-adapter-scenario.js'

async function openPlanReview(s: RealAdapterScenario): Promise<number> {
  s.fixture.addIssue(1, ['openspec-propose'])
  await s.scanIssue()
  const ensured = await s.publish({ op: 'ensurePr', title: 'Plan', body: 'plan-only plan' })
  const number = Number(ensured.number)
  await s.publish({ op: 'reportPublished' })
  await s.finishTurn()
  return number
}

describe('issue-driven workflow through the real github adapter', () => {
  it('publishes Explore and plan work through injected HTTP transport and reads back provider state', async () => {
    const s = new RealAdapterScenario('github')
    s.fixture.addIssue(1, ['openspec-explore'])
    await s.scanIssue()
    expect(s.item().phase).toBe('explore')
    expect(s.sessions.prompts.at(-1)?.text).toContain('`openspec-explore`')

    await s.publish({ op: 'summary', body: 'Explore analysis' })
    await s.publish({ op: 'reportPublished' })
    let item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('explore')
    expect(s.fixture.issueLabels(1)).toEqual(['openspec-explore-review'])
    const summaryMarker = markerFor(`item:${item.workItemId}`)
    expect(
      s.fixture
        .issueComments(1)
        .some(
          (comment) =>
            comment.author === 'bot' &&
            comment.body.includes('Explore analysis') &&
            comment.body.includes(summaryMarker),
        ),
    ).toBe(true)
    const observedIssue = await s.adapter.observeIssue(s.binding, 1)
    expect(observedIssue.issue.labels).toContain('openspec-explore-review')
    expect(
      observedIssue.comments.some(
        (comment) => comment.author === 'bot' && comment.body.includes('Explore analysis'),
      ),
    ).toBe(true)
    await s.finishTurn()

    s.fixture.addLabel(1, 'openspec-propose')
    await s.scanIssue()
    item = s.item()
    expect(item.phase).toBe('propose')
    expect(item.state).toBe('working')
    expect(s.sessions.prompts.at(-1)?.text).toContain('`openspec-propose`')

    const ensured = await s.publish({ op: 'ensurePr', title: 'Plan', body: 'plan-only plan' })
    const planNumber = Number(ensured.number)
    expect(await s.publish({ op: 'reportPublished' })).toEqual({
      ok: true,
      op: 'reportPublished',
      state: 'review',
    })
    item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('propose')
    expect(s.fixture.issueLabels(1)).toContain('openspec-propose-review')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-propose')
    expect(s.fixture.pull(planNumber)).toMatchObject({
      state: 'open',
      title: 'Plan',
      baseBranch: 'main',
    })
    expect(s.fixture.pull(planNumber).body).toContain('plan-only plan')
    expect(s.fixture.pull(planNumber).labels).toContain('openspec-propose-review')

    const observedPull = await s.adapter.observePullRequest(s.binding, planNumber)
    expect(observedPull.pullRequest).toMatchObject({
      number: planNumber,
      state: 'open',
      title: 'Plan',
      headBranch: 'openspec/1/propose-1',
      baseBranch: 'main',
    })
    expect(observedPull.pullRequest.body).toContain('plan-only plan')
    expect(observedPull.pullRequest.labels).toContain('openspec-propose-review')
    expect(observedPull.pullRequest.mergeCommit).toBeUndefined()

    const origin = 'https://api.github.com/'
    expect(s.fixture.requests.length).toBeGreaterThan(0)
    expect(s.fixture.requests.every((request) => request.url.startsWith(origin))).toBe(true)
    expect(
      s.fixture.requests.every((request) => request.headers?.Authorization === 'Bearer test-token'),
    ).toBe(true)
    await s.finishTurn()
  })

  it('completes the plan only after the adapter confirms merged facts and base branch', async () => {
    const s = new RealAdapterScenario('github')
    const planNumber = await openPlanReview(s)
    let item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('propose')
    const promptsBefore = s.sessions.prompts.length

    s.fixture.setMergeFacts(planNumber, { state: 'merged' })
    await s.observePull(planNumber)
    item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('propose')
    expect(item.prs.find((entry) => entry.number === planNumber)?.mergeConfirmed).toBe(false)
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-propose-done')
    expect(s.sessions.prompts.length).toBe(promptsBefore)

    s.fixture.setMergeFacts(planNumber, {
      state: 'merged',
      mergeCommit: 'merge-plan-1',
      baseBranch: 'develop',
    })
    await s.observePull(planNumber)
    item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('propose')
    const wrongBase = item.prs.find((entry) => entry.number === planNumber)
    expect(wrongBase?.mergeCommit).toBe('merge-plan-1')
    expect(wrongBase?.mergeConfirmed).toBe(false)
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-propose-done')
    expect(s.sessions.prompts.length).toBe(promptsBefore)

    s.fixture.setMergeFacts(planNumber, {
      state: 'merged',
      mergeCommit: 'merge-plan-1',
      baseBranch: 'main',
    })
    await s.observePull(planNumber)
    item = s.item()
    expect(item.state).toBe('done')
    expect(item.phase).toBe('propose')
    expect(item.prs.find((entry) => entry.number === planNumber)?.mergeConfirmed).toBe(true)
    expect(s.fixture.issueLabels(1)).toContain('openspec-propose-done')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-propose-review')
    expect(s.fixture.pull(planNumber).labels).not.toContain('openspec-propose-review')
    expect(s.sessions.prompts.length).toBe(promptsBefore)
  })

  it('unblocks pending Apply only on a confirmed plan merge and completes Apply on a confirmed implementation merge', async () => {
    const s = new RealAdapterScenario('github')
    const planNumber = await openPlanReview(s)
    const promptsBefore = s.sessions.prompts.length

    s.fixture.addLabel(1, 'openspec-apply')
    await s.scan()
    let item = s.item()
    expect(item.phase).toBe('propose')
    expect(item.state).toBe('review')
    expect(item.intent).toBe('apply')
    expect(item.job).toBeUndefined()
    expect(s.sessions.prompts.length).toBe(promptsBefore)

    s.fixture.setMergeFacts(planNumber, {
      state: 'merged',
      mergeCommit: 'merge-plan-1',
      baseBranch: 'develop',
    })
    await s.observePull(planNumber)
    item = s.item()
    expect(item.phase).toBe('propose')
    expect(item.state).toBe('review')
    expect(item.intent).toBe('apply')
    expect(s.sessions.prompts.length).toBe(promptsBefore)

    s.fixture.setMergeFacts(planNumber, {
      state: 'merged',
      mergeCommit: 'merge-plan-1',
      baseBranch: 'main',
    })
    await s.observePull(planNumber)
    item = s.item()
    expect(item.phase).toBe('apply')
    expect(item.state).toBe('working')
    expect(item.job?.phase).toBe('apply')
    expect(s.fixture.issueLabels(1)).toContain('openspec-apply')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-propose-review')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-propose-done')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-apply-review')
    expect(s.fixture.pull(planNumber).labels).not.toContain('openspec-propose-review')
    expect(s.sessions.prompts.length).toBe(promptsBefore + 1)
    expect(s.sessions.prompts.at(-1)?.text).toContain('`openspec-apply-change`')

    const ensured = await s.publish({
      op: 'ensurePr',
      title: 'Implementation',
      body: 'implementation PR',
    })
    const implementationNumber = Number(ensured.number)
    expect(implementationNumber).not.toBe(planNumber)
    await s.publish({ op: 'reportPublished' })
    item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('apply')
    expect(s.fixture.issueLabels(1)).toContain('openspec-apply-review')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-apply')
    expect(s.fixture.pull(implementationNumber).state).toBe('open')
    expect(s.fixture.pull(implementationNumber).body).toContain('implementation PR')
    expect(s.fixture.pull(implementationNumber).labels).toContain('openspec-apply-review')
    await s.finishTurn()
    const promptsBeforeApplyMerge = s.sessions.prompts.length

    s.fixture.setMergeFacts(implementationNumber, { state: 'merged' })
    await s.observePull(implementationNumber)
    item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('apply')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-apply-done')
    expect(s.sessions.prompts.length).toBe(promptsBeforeApplyMerge)

    s.fixture.setMergeFacts(implementationNumber, {
      state: 'merged',
      mergeCommit: 'merge-implementation-1',
      baseBranch: 'develop',
    })
    await s.observePull(implementationNumber)
    item = s.item()
    expect(item.state).toBe('review')
    expect(item.phase).toBe('apply')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-apply-done')

    s.fixture.setMergeFacts(implementationNumber, {
      state: 'merged',
      mergeCommit: 'merge-implementation-1',
      baseBranch: 'main',
    })
    await s.observePull(implementationNumber)
    item = s.item()
    expect(item.state).toBe('done')
    expect(item.phase).toBe('apply')
    expect(item.prs.find((entry) => entry.number === implementationNumber)?.mergeConfirmed).toBe(
      true,
    )
    expect(s.fixture.issueLabels(1)).toContain('openspec-apply-done')
    expect(s.fixture.issueLabels(1)).not.toContain('openspec-apply-review')
    expect(s.fixture.pull(implementationNumber).labels).not.toContain('openspec-apply-review')
    expect(s.sessions.prompts.length).toBe(promptsBeforeApplyMerge)
  })
})

describe('issue-driven workflow through the real onedev adapter', () => {
  it('reads confirmed label actors and parks unsupported exact label transitions without overwriting labels', async () => {
    const s = new RealAdapterScenario('onedev')
    s.fixture.addIssue(1, ['openspec-explore'])
    const observed = await s.adapter.observeIssue(s.binding, 1)
    expect(observed.issue.labels).toEqual(['openspec-explore'])
    expect(observed.labelEvents).toEqual([
      {
        id: '1:added:openspec-explore',
        action: 'added',
        label: 'openspec-explore',
        actor: 'owner',
        createdAt: '2027-01-01T06:00:00Z',
      },
    ])
    expect(s.adapter.capabilities.labelEvents).toBe(true)
    expect(s.adapter.capabilities.labels).toBe(false)

    await s.scanIssue()
    const item = s.item()
    expect(item.state).toBe('attention')
    expect(item.attentionReason).toBe('provider does not support exact label mutation')
    expect(item.phase).toBeUndefined()
    expect(item.job).toBeUndefined()
    expect(s.sessions.prompts).toEqual([])
    expect(s.fixture.issueLabels(1)).toEqual(['openspec-explore'])
    await expect(
      s.adapter.setLabel(
        s.binding,
        { target: 'issue', number: 1 },
        'openspec-explore-review',
        true,
      ),
    ).rejects.toMatchObject({ code: 'unsupported', definite: true })
    expect(s.fixture.issueLabels(1)).toEqual(['openspec-explore'])
    expect(
      s.fixture.requests.some(
        (request) =>
          request.url.includes('/fields') ||
          request.url.includes('/pull-request-labels') ||
          request.url.includes('/issues/77/fields'),
      ),
    ).toBe(false)
  })
})
