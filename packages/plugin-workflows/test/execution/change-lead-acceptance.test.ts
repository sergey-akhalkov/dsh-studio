import { describe, expect, it } from 'vitest'
import { EMPTY_EXECUTION_REGISTRY } from '../../src/host/execution/contracts.ts'
import {
  projectChangePortfolio,
  projectExecutionStatus,
} from '../../src/host/execution/projection.ts'
import { changeLeadAssignmentFixture } from './fixtures.ts'

describe('Change Lead portfolio projection acceptance', () => {
  it('exposes bounded status for fifteen concurrent changes with aggregate progress, blockers and retained obligations', () => {
    const leads = Array.from({ length: 15 }, (_, index) => {
      const change = `change-${String(index).padStart(2, '0')}`
      const delivered = index < 2
      return changeLeadAssignmentFixture({
        change,
        canonicalWorkspace: `/worktrees/wt-${change}`,
        leadSessionId: `lead-${change}`,
        state: delivered
          ? 'delivered'
          : index === 2
            ? 'suspended'
            : index === 3
              ? 'parked'
              : 'active',
        phase: delivered ? 'delivered' : index === 5 ? 'reviewing' : 'implementing',
        obligations:
          index === 4
            ? ['review:spec-review']
            : index === 5
              ? ['review:task-review:section-1']
              : [],
        delivery: {
          milestone: delivered
            ? 'merged'
            : index === 6
              ? 'prepared_for_verification'
              : 'implementing',
          outstanding: index === 4 ? ['tick:change-04#2'] : [],
        },
      })
    })
    const state = {
      ...EMPTY_EXECUTION_REGISTRY,
      changeLeads: Object.fromEntries(leads.map((entry) => [entry.change, entry])),
    }
    const portfolio = projectChangePortfolio(state, {
      now: 50_000,
      limit: 10,
      dependencyBlockers: { 'change-07': 'archive and accepted main spec of backlog' },
    })
    expect(portfolio.totalChanges).toBe(15)
    expect(portfolio.changes.total).toBe(15)
    expect(portfolio.changes.items).toHaveLength(10)
    expect(portfolio.changes.truncated).toBe(true)
    expect(portfolio.nextOffset).toBe(10)
    expect(portfolio.progress).toMatchObject({
      delivered: 2,
      merged: 2,
      preparedForVerification: 1,
      waiting: 1,
      blocked: 1,
      outstandingObligations: 3,
    })
    expect(portfolio.complete).toBe(false)
    const entry04 = portfolio.changes.items.find((entry) => entry.change === 'change-04')
    expect(entry04).toMatchObject({
      accountableLead: 'lead-change-04',
      outstandingCount: 2,
    })
    expect(entry04?.nextAction).toContain('resolve obligation')
    const entry07 = portfolio.changes.items.find((entry) => entry.change === 'change-07')
    expect(entry07?.unmetDependency).toContain('backlog')
    expect(entry07?.nextAction).toContain('unmet dependency')
    const entry05 = portfolio.changes.items.find((entry) => entry.change === 'change-05')
    expect(entry05).toMatchObject({ reviewState: 'pending' })
    const remaining = projectChangePortfolio(state, { now: 50_000, limit: 10, offset: 10 })
    expect(remaining.changes.items).toHaveLength(5)
    expect(remaining.nextOffset).toBeUndefined()
    expect(
      projectChangePortfolio(state, { now: 50_000, change: 'change-14' }).changes.items,
    ).toHaveLength(1)

    const projection = projectExecutionStatus(state, { workspaceId: 'workspace', now: 50_000 })
    expect(projection.availability).toBe('available')
    expect(projection.changePortfolio?.totalChanges).toBe(15)
    expect(projection.changePortfolio?.changes.items).toHaveLength(10)
    const legacy = projectExecutionStatus(EMPTY_EXECUTION_REGISTRY, {
      workspaceId: 'workspace',
      now: 50_000,
    })
    expect(legacy.changePortfolio).toBeUndefined()
  })

  it('reports completion only when every authorized change is delivered, merged and obligation-free', () => {
    const completeLeads = ['alpha', 'beta'].map((change) =>
      changeLeadAssignmentFixture({
        change,
        canonicalWorkspace: `/worktrees/wt-${change}`,
        state: 'delivered',
        phase: 'delivered',
        delivery: { milestone: 'merged', outstanding: [] },
      }),
    )
    const complete = projectChangePortfolio(
      {
        ...EMPTY_EXECUTION_REGISTRY,
        changeLeads: Object.fromEntries(completeLeads.map((entry) => [entry.change, entry])),
      },
      { now: 60_000 },
    )
    expect(complete.complete).toBe(true)
    expect(complete.progress).toMatchObject({ delivered: 2, merged: 2 })
    const firstComplete = completeLeads[0]
    if (firstComplete === undefined) throw new Error('the complete lead fixture is missing')
    const pendingObligation = projectChangePortfolio(
      {
        ...EMPTY_EXECUTION_REGISTRY,
        changeLeads: {
          alpha: {
            ...firstComplete,
            obligations: ['review:final'],
            delivery: { milestone: 'merged', outstanding: ['review:final'] },
          },
        },
      },
      { now: 60_000 },
    )
    expect(pendingObligation.complete).toBe(false)
    expect(pendingObligation.progress.outstandingObligations).toBe(1)
  })
})
