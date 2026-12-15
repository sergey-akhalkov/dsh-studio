import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { TOKENOMICS_POLICY } from '../src/host/tokenomics-contract.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

function skill(name: string): string {
  return readFileSync(join(packageDir, 'assets', name, 'SKILL.md'), 'utf8')
}

function prose(text: string): string {
  return text.split(/\s+/u).filter(Boolean).join(' ')
}

const tokenomics = prose(skill('backlog-tokenomics'))
const backlog = prose(skill('backlog'))
const pluginsDoc = prose(readFileSync(join(repoRoot, 'docs', 'plugins.md'), 'utf8'))
const automationDoc = prose(readFileSync(join(repoRoot, 'docs', 'backlog-automation.md'), 'utf8'))

describe('tokenomics investigation skill', () => {
  it('orders the read-only investigation, hands off to openspec-explore, and never gives it implementation or publication authority', () => {
    expect(tokenomics).toContain('## Investigation order')
    const start = tokenomics.indexOf('## Investigation order')
    const end = tokenomics.indexOf('## Measurement modes')
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const body = tokenomics.slice(start, end)
    const order = [
      'Claim the derived scheduled window',
      'tokenomics_evidence',
      'openspec-explore',
      'alternative explanations',
      'private candidate register',
      'Classify candidates as `signal`, `measured`, or `verified`',
      'freeze the complete selection atomically',
      'retain the private report',
    ]
    let cursor = -1
    for (const phrase of order) {
      const index = body.toLowerCase().indexOf(phrase.toLowerCase())
      expect(index, phrase).toBeGreaterThan(cursor)
      cursor = index
    }
    const freezeIndex = body.indexOf('freeze the complete selection atomically')
    expect(freezeIndex).toBeGreaterThanOrEqual(0)
    expect(body.indexOf('backlog_publish', freezeIndex)).toBeGreaterThan(freezeIndex)
    expect(tokenomics).toContain(
      'never receives implementation authority or responsibility for a public write',
    )
    expect(tokenomics).toContain('it never publishes')
    expect(tokenomics).toContain('Every public write stays with this protocol')
    expect(tokenomics).toContain('Host `backlog_publish` tool')
    expect(tokenomics).toContain('never edits production files or configuration')
    expect(tokenomics).toContain('never creates an OpenSpec change')
    expect(tokenomics).toContain('never grants approval')
  })

  it('documents three modes, component pricing, tariff applicability, subscription limits, attempts/children, effectiveness horizons, and daily ranking', () => {
    expect(tokenomics).toContain('`billed`')
    expect(tokenomics).toContain('`estimated`')
    expect(tokenomics).toContain('`resource`')
    expect(tokenomics).toContain('(I * Pi + R * Pr + W * Pw + O * Po) / 1000000')
    expect(tokenomics).toContain('Never use `totalTokens` for pricing')
    expect(tokenomics).toContain('Never substitute zero for missing values')
    expect(tokenomics).toContain('never invent rates')
    expect(tokenomics).toContain('assistant/message.data.message.source')
    expect(tokenomics).toContain('codex-default')
    expect(tokenomics).toContain('inclusive `effectiveFrom`')
    expect(tokenomics).toContain('exclusive `effectiveTo`')
    expect(tokenomics).toContain('SubscriptionAmount * TaskQuotaUnits / BillingPeriodQuotaUnits')
    expect(tokenomics).toContain('never a confirmed payment saving')
    expect(tokenomics).toContain('assistant/attempt.data.stream')
    expect(tokenomics).toContain('inheritedEventCount')
    expect(tokenomics).toContain('Equal token counts alone do not prove duplication')
    expect(tokenomics).toContain(
      'CostPerVerifiedResult = Sum(AttributedCostOfAllAttemptsInCohort) / VerifiedResultsInCohort',
    )
    expect(tokenomics).toContain('seven- to thirty-day')
    expect(tokenomics).toContain('Daily ranking uses the current window')
    expect(tokenomics).toContain('never transfers into today')
    expect(tokenomics).not.toContain('totalTokens determines')
  })

  it('documents baselines, guardrails, thresholds, child attribution, research isolation, budgets, and prohibited interventions', () => {
    expect(tokenomics).toContain('controlled cause removal')
    expect(tokenomics).toContain('demonstrably attainable budget')
    expect(tokenomics).toContain('one tested policy constant')
    for (const value of [
      TOKENOMICS_POLICY.currentObservations,
      TOKENOMICS_POLICY.directSamples,
      TOKENOMICS_POLICY.comparativePerSide,
      TOKENOMICS_POLICY.statisticalPerSide,
      TOKENOMICS_POLICY.experimentBudgetMinutes,
    ]) {
      expect(tokenomics).toContain(String(value))
    }
    expect(tokenomics).toContain('80% applicable coverage')
    expect(tokenomics).toContain('at most 25% relative uncertainty')
    expect(tokenomics).toContain('EstimatedSaving = (U + L) / 2')
    expect(tokenomics).toContain('Uncertainty = (U - L) / (U + L)')
    expect(tokenomics).toContain('higher verified share through abandonment')
    expect(tokenomics).toContain('slower p50 or p90 active time')
    expect(tokenomics).toContain('Unavailable material guardrails block the claim')
    expect(tokenomics).toContain('association is not causation')
    expect(tokenomics).toContain('Investigate child attribution first')
    expect(tokenomics).toContain('request no redundant instrumentation')
    expect(tokenomics).toContain('originating task ownership')
    expect(tokenomics).toContain('never multiplies aggregate tokens')
    expect(tokenomics).toContain('30-minute investigation budget')
    expect(tokenomics).toContain('one isolated experiment')
    expect(tokenomics).toContain('up to three repetitions')
    expect(tokenomics).toContain('five-minute combined experiment budget')
    expect(tokenomics).toContain('throwaway environment')
    expect(tokenomics).toContain('live review')
    expect(tokenomics).toContain('skip the experiment')
    expect(tokenomics).toContain('Never install dependencies')
    expect(tokenomics).toContain('add instrumentation')
    expect(tokenomics).toContain('partial')
    expect(tokenomics).toContain('Never report an unsupported net saving')
  })

  it('documents canonical titles, ordered public sections, recurrence deltas, gaps, reconciliation, and private reports', () => {
    expect(tokenomics).toContain('[Tokenomics][Optimize] <component> - <stable mechanism>')
    expect(tokenomics).toContain('[Tokenomics][Measure] <component> - <missing measurement>')
    const sections = [
      'Expected daily impact table',
      'Selection rationale and a short anonymized comparison',
      'Observation window, independent samples',
      'Root cause and reproduction for an optimization',
      'Proposed optimization direction or smallest sufficient additional measurement',
      'Checkable acceptance criteria and an independent verification method',
      'Quality, speed, verification, autonomy, and privacy guardrails',
      'Related issues, pull requests, and active OpenSpec changes',
    ]
    let cursor = -1
    for (const section of sections) {
      const index = tokenomics.indexOf(section)
      expect(index, section).toBeGreaterThan(cursor)
      cursor = index
    }
    expect(tokenomics).toContain('recurrence comment preserves the same section order')
    expect(tokenomics).toContain('previous and current observations')
    expect(tokenomics).toContain('unknown recoverable savings')
    expect(tokenomics).toContain('Reconcile every candidate with open and closed issues')
    expect(tokenomics).toContain('different job fingerprint')
    expect(tokenomics).toContain('preserve both its actual rank and the explanation')
    expect(tokenomics).toContain('private report')
    expect(tokenomics).not.toMatch(/[A-Za-z]:\\/u)
    expect(tokenomics).not.toMatch(/\/Users\/[A-Za-z]/u)
    expect(tokenomics).not.toMatch(/\/home\/[A-Za-z]/u)
    expect(tokenomics).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu)
    expect(tokenomics).not.toContain('approved for work')
  })

  it('documents disabled default, UTC cadence, cap, label/collision, independence, bootstrap/sync, #55 restriction, recovery, and rollback', () => {
    expect(tokenomics).toContain('**disabled by default**')
    expect(tokenomics).toContain('DTSTART:20260101T040000Z')
    expect(tokenomics).toContain('daily 04:00 UTC')
    expect(tokenomics).toContain('cap `1`')
    expect(tokenomics).toContain('`tokenomics` label')
    expect(tokenomics).toContain('issue #55')
    expect(tokenomics).toContain('performance-tuning')
    expect(tokenomics).toContain('independently')
    expect(tokenomics).toContain('bootstrap')
    expect(tokenomics).toContain('sync')
    expect(tokenomics).toContain('ambiguous')
    expect(tokenomics).toContain('withheld')
    expect(tokenomics).toContain('Rollback')
    expect(backlog).toContain('tokenomics_evidence')
    expect(backlog).toContain('tokenomics_window')
    expect(backlog).toContain('backlog-tokenomics')
    expect(backlog).toContain('04:00 UTC')
    expect(backlog).toContain('case-insensitively')
    expect(backlog).toContain('issue #55')
    expect(backlog).toContain('withheld')
    expect(backlog).toContain('performance-tuning')
    expect(backlog).toContain('commercial disclosure')
  })
})

describe('tokenomics operating documentation and tariff schema', () => {
  it('documents disabled default, activation restriction, independence, labels, bootstrap/sync, recovery, rollback, and privacy without activating the row', () => {
    expect(pluginsDoc).toContain('### Tokenomics')
    expect(pluginsDoc).toContain('ships **disabled** by default')
    expect(pluginsDoc).toContain('DTSTART:20260101T040000Z')
    expect(pluginsDoc).toContain('04:00 UTC')
    expect(pluginsDoc).toContain('cap `1`')
    expect(pluginsDoc).toContain('`tokenomics` label')
    expect(pluginsDoc).toContain('case-insensitively')
    expect(pluginsDoc).toContain('issue #55')
    expect(pluginsDoc).toContain('independent of `performance-tuning`')
    expect(pluginsDoc).toContain('Bootstrap creates exactly one `Backlog: tokenomics` task')
    expect(pluginsDoc).toContain('sync updates or removes only its owned task')
    expect(pluginsDoc).toContain('withheld')
    expect(pluginsDoc).toContain('pending')
    expect(pluginsDoc).toContain('Recovery')
    expect(pluginsDoc).toContain('rollback procedure')
    expect(pluginsDoc).toContain('never include a tariff table')
    expect(pluginsDoc).toContain('live review')
    expect(automationDoc).toContain('## Tokenomics discovery and optional tariffs')
    expect(automationDoc).toContain('disabled by default')
    expect(automationDoc).toContain('DTSTART:20260101T040000Z')
    expect(automationDoc).toContain('daily 04:00 UTC')
    expect(automationDoc).toContain('cap `1`')
    expect(automationDoc).toContain('issue #55')
    expect(automationDoc).toContain(
      'do not enable the row or the job while that restriction remains',
    )
    expect(automationDoc).toContain('independent of `performance-tuning`')
    expect(automationDoc).toContain('case-insensitively')
    expect(automationDoc).toContain('never creates the label')
    expect(automationDoc).toContain('Bootstrap creates exactly one `Backlog: tokenomics` task')
    expect(automationDoc).toContain('Repeating bootstrap is idempotent')
    expect(automationDoc).toContain('sync updates')
    expect(automationDoc.toLowerCase()).toContain('recovery')
    expect(automationDoc).toContain('rollback')
    expect(automationDoc).toContain('substitutes a candidate')
    expect(automationDoc).not.toMatch(/enable (?:the )?`?dsh-studio-backlog`? row/iu)
  })

  it('documents the optional tariff schema keys, intervals, missing/invalid behavior, privacy, resource-only operation, and removal', () => {
    for (const key of [
      'tariffs',
      'provider',
      'model',
      'billingMode',
      'currency',
      'effectiveFrom',
      'effectiveTo',
      'inputPerMillion',
      'cacheReadPerMillion',
      'cacheWritePerMillion',
      'outputPerMillion',
      'subscriptionAmount',
      'quotaUnit',
      'allocationBasis',
      'billingPeriodFrom',
      'billingPeriodTo',
      'billingPeriodQuotaUnits',
    ]) {
      expect(automationDoc, key).toContain(key)
    }
    expect(automationDoc).toContain('.dsh/tokenomics.json')
    expect(automationDoc).toContain('git-ignored')
    expect(automationDoc).toContain('no commercial rates are shipped or invented')
    expect(automationDoc).toContain('not provider prices')
    expect(automationDoc).toContain('effectiveFrom')
    expect(automationDoc).toContain('effectiveTo')
    expect(automationDoc).toContain('field path')
    expect(automationDoc).toContain('without echoing private values')
    expect(automationDoc).toContain('resource-only')
    expect(automationDoc).toContain('Removing the file disables affected estimates')
    expect(automationDoc).not.toMatch(/\b(?:USD|EUR|GBP|RUB|CNY|JPY)\b\s*\d/u)
    expect(automationDoc).toContain('tokenomics')
    expect(automationDoc).toContain('disabled')
  })
})
