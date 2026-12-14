import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { RANKING_POLICY } from '../src/host/performance-ranking.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

function skill(name: string): string {
  return readFileSync(join(packageDir, 'assets', name, 'SKILL.md'), 'utf8')
}

/** Prose is wrapped for readability; phrases are matched with whitespace collapsed. */
function prose(text: string): string {
  return text.split(/\s+/u).filter(Boolean).join(' ')
}

const performance = prose(skill('backlog-performance-tuning'))
const backlog = prose(skill('backlog'))
const pluginsDoc = prose(readFileSync(join(repoRoot, 'docs', 'plugins.md'), 'utf8'))

describe('performance-tuning skill', () => {
  it('orders the investigation, hands off to installed openspec-explore, and keeps the owner gate', () => {
    expect(performance).toContain('Investigation order')
    const start = performance.indexOf('## Investigation order')
    const end = performance.indexOf('## Measurement modes and impacts')
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const investigation = performance.slice(start, end)
    const order = [
      'Claim the derived scheduled window',
      'performance_evidence',
      'openspec-explore',
      'alternative causes',
      'private register',
      'Classify candidates as `signal`, `measured`, or `verified`',
      'freeze the complete selection',
      'Publish through the Host `backlog_publish` tool',
      'Retain the private report and stop at the owner gate',
    ]
    let cursor = -1
    for (const step of order) {
      const index = investigation.indexOf(step)
      expect(index).toBeGreaterThan(cursor)
      cursor = index
    }
    expect(performance).toContain('`openspec-explore` challenges alternatives')
    expect(performance).toContain('it is read-only and never publishes')
    expect(performance).toContain('Every public write stays with this protocol')
    expect(performance).toContain('Host `backlog_publish` tool')
    expect(performance).toContain('The owner decides whether to approve')
    expect(performance).toContain('never creates an OpenSpec change')
    expect(performance).toContain('never grants approval')
  })

  it('bounds passive, re-analysis, and isolated reproduction with budgets and protections', () => {
    expect(performance).toContain('passive analysis, recomputation over existing evidence')
    expect(performance).toContain('at most one bounded isolated reproduction')
    expect(performance).toContain('30-minute investigation budget')
    expect(performance).toContain('one isolated experiment')
    expect(performance).toContain('up to three repetitions')
    expect(performance).toContain('five minutes combined experiment budget')
    expect(performance).toContain('throwaway environment')
    expect(performance).toContain('live review')
    expect(performance).toContain('skip the experiment')
    expect(performance).toContain('never install dependencies')
    expect(performance).toContain('add instrumentation')
    expect(performance).toContain(
      'leave the main and automation working trees and indexes unchanged',
    )
  })

  it('documents canonical titles, the ordered body, recurrence, gaps, and confidentiality', () => {
    expect(performance).toContain('[Performance][Optimize] <component> - <stable mechanism>')
    expect(performance).toContain('[Performance][Measure] <component> - <missing measurement>')
    const sections = [
      '1. Expected daily impact table',
      '2. Selection rationale and a short anonymized candidate comparison',
      '3. Measurement evidence',
      '4. Root cause and reproduction, or the observed costly scenario and exact attribution gap',
      '5. Optimization direction, or the required measurement',
      '6. Checkable acceptance criteria',
      '7. Correctness, verification, privacy, and resource guardrails',
      '8. Related issues and active changes',
    ]
    let cursor = -1
    for (const section of sections) {
      const index = performance.indexOf(section)
      expect(index).toBeGreaterThan(cursor)
      cursor = index
    }
    expect(performance).toContain(
      'Titles never contain dates, counts, percentages, ranks, versions',
    )
    expect(performance).toContain('previous and current observations')
    expect(performance).toContain('change in affected tasks')
    expect(performance).toContain('observed exposure')
    expect(performance).toContain('blocked decision')
    expect(performance).toContain('never as recoverable time')
    expect(performance).toContain('candidate register')
    expect(performance).toContain('private report')
    expect(performance).toContain('anonymized candidate comparison')
    expect(performance).toMatch(/no transcript/iu)
    expect(performance).toContain(
      'secrets, absolute machine paths, session ids, session quotations',
    )
    expect(performance).toContain('approval label')
    // The examples and guidance carry no absolute machine paths, session content, or approval labels.
    expect(performance).not.toMatch(/[A-Za-z]:\\/u)
    expect(performance).not.toMatch(/\/Users\/[A-Za-z]/u)
    expect(performance).not.toMatch(/\/home\/[A-Za-z]/u)
    expect(performance).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
    )
    expect(performance).not.toContain('approved for work')
    expect(performance).toContain(
      'never grants approval or applies an owner request or approval label',
    )
  })
})

describe('backlog operating guide and plugin documentation', () => {
  it('records the disabled default, label prerequisite, bootstrap/sync, modes, calibration, and retry', () => {
    expect(backlog).toContain('performance-tuning')
    expect(backlog).toContain('disabled by default')
    expect(backlog).toContain('performance-optimization')
    expect(backlog).toContain('backlog-performance-tuning')
    expect(backlog).toContain('openspec-explore')
    expect(backlog).toContain('performance_evidence')
    expect(backlog).toContain('performance_window')
    expect(backlog).toContain('Bootstrap creates exactly one `Backlog: performance-tuning` task')
    expect(backlog).toContain('sync updates or removes only its owned task')
    expect(backlog).toContain('case-insensitively')
    expect(backlog).toContain('pending')
    expect(backlog).toContain('confirmed publisher result')
    expect(backlog).toContain('recover')
    expect(backlog).toContain('discarded')
    expect(backlog).toContain('new unconfirmed occurrence')
    expect(backlog).toContain('frozen intent')
    expect(backlog).toContain('Never edit an issue body')
  })

  it('documents activation, modes, calibration, limitations, private state, retry, and rollback', () => {
    expect(pluginsDoc).toContain('### Performance tuning')
    expect(pluginsDoc).toContain('ships **disabled** by default')
    expect(pluginsDoc).toContain('`performance-optimization` label')
    expect(pluginsDoc).toContain('`openspec-explore` method')
    expect(pluginsDoc).toContain('bootstrap creates exactly one `Backlog: performance-tuning` task')
    expect(pluginsDoc).toContain('sync updates or removes only its owned task')
    expect(pluginsDoc).toContain('`confirmed`, `estimated`, or `insufficient`')
    expect(pluginsDoc).toContain('Initial calibration values are 1 current observation')
    expect(pluginsDoc).toContain('80% coverage')
    expect(pluginsDoc).toContain('at most 25% relative uncertainty')
    expect(pluginsDoc).toContain('`Q`/`A` of at least 2')
    expect(pluginsDoc).toContain('unknown')
    expect(pluginsDoc).toContain('seven read-only sources')
    expect(pluginsDoc).toContain('30-minute investigation budget')
    expect(pluginsDoc).toContain('five-minute experiment budget')
    expect(pluginsDoc).toContain('.dsh/backlog/performance/<UTC>.json')
    expect(pluginsDoc).toContain('frozen intent')
    expect(pluginsDoc).toContain('stays `pending` and retries the same frozen intent')
    expect(pluginsDoc).toContain('`recover` action')
    expect(pluginsDoc).toContain('rollback procedure')
    expect(pluginsDoc).toContain('package downgrade')
    expect(pluginsDoc).toContain('live reviews')
    expect(pluginsDoc).toContain('never auto-closes an issue or grants approval')
    expect(pluginsDoc).toContain('Calibration status')
    expect(pluginsDoc).toContain(
      'representative independent workload samples are not yet available',
    )
  })

  it('documents publication state placement, lease and resume semantics, digests, coverage template, and shared modes', () => {
    expect(performance).toContain('The bound main project is only the read-only measurement source')
    expect(performance).toContain('.dsh/backlog/performance/')
    expect(performance).toContain('.dsh/backlog/publications/performance-tuning.json')
    expect(performance).toContain('never in the main checkout')
    expect(performance).toContain('leaseTtlMs')
    expect(performance).toContain('newly returned `attempt`')
    expect(performance).toContain('pending` window replays its exact frozen intent')
    expect(performance).toContain('without calling `recover`')
    expect(performance).toContain(
      'Use `recover` only for missed recurrence periods on the active grid when no claimed or pending window exists',
    )
    expect(performance).toContain('YYYYMMDDTHHMMSSZ')
    expect(performance).toContain('fingerprintOf("performance-tuning", title)')
    expect(performance).toContain('first 16 hex characters')
    expect(performance).toContain('body digest is SHA-256 hex of the exact body text')
    expect(performance).toContain('metadata digest is SHA-256 hex')
    expect(performance).toContain('selection mode')
    expect(performance).toContain('measured coverage share')
    expect(performance).toContain('name every unmeasured area')
    expect(performance).toContain('source limitations')
    expect(backlog).toContain('.dsh/backlog/publications/performance-tuning.json')
    expect(backlog).toContain('automation checkout')
    expect(backlog).toContain('Ranking selects one owner mode')
    expect(backlog).toMatch(/`confirmed`, `estimated`, or `insufficient`/u)
    expect(backlog).toContain('Initial calibration is 1 current observation')
    expect(backlog).toContain('80% coverage')
    expect(backlog).toContain('Sources without evidence stay explicitly unknown')
    expect(backlog).toContain(
      'existing issues, publication records, and window history are preserved',
    )
    expect(backlog).toContain(
      '`recover` applies only to missed periods on the active grid when no claimed or pending window exists',
    )
  })

  it('keeps the documented calibration values in sync with RANKING_POLICY', () => {
    expect(pluginsDoc).toContain(`${RANKING_POLICY.currentObservations} current observation`)
    expect(pluginsDoc).toContain(
      `${RANKING_POLICY.directSamples} independent direct observations within seven days`,
    )
    expect(pluginsDoc).toContain(
      `${RANKING_POLICY.comparativePerSide} per side for comparative claims`,
    )
    expect(pluginsDoc).toContain(
      `${RANKING_POLICY.statisticalPerSide} per side for statistical claims`,
    )
    expect(pluginsDoc).toContain(`${Math.round(RANKING_POLICY.coverage * 100)}% coverage`)
    expect(pluginsDoc).toContain(
      `${Math.round(RANKING_POLICY.uncertainty * 100)}% relative uncertainty`,
    )
    expect(pluginsDoc).toContain(`\`Q\`/\`A\` of at least ${RANKING_POLICY.minimumQuality}`)
  })
})
