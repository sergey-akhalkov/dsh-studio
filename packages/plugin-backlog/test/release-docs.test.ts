import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const projectRoot = join(fileURLToPath(new URL('..', import.meta.url)), '..', '..')
const read = (path: string): string => readFileSync(join(projectRoot, path), 'utf8')
const prose = (text: string): string => text.split(/\s+/u).filter(Boolean).join(' ')

describe('daily release documentation and skills', () => {
  it('documents disabled defaults, recurrence, bootstrap, sync, and activation in backlog docs', () => {
    const automation = prose(read('docs/backlog-automation.md'))
    for (const phrase of [
      'disabled',
      '06:15 UTC',
      'DTSTART:20260101T061500Z',
      'RRULE:FREQ=DAILY',
      'cap: 1',
      'backlog-release',
      'designated single machine',
      'issue #55',
      'bootstrap/sync',
      'installation creates no release task',
      'never selects a major',
      'docs/release-notes/v<V>.md',
      'pnpm build',
      'pnpm validate',
      'pnpm reviews:check --all',
      'pnpm validate:composition',
      'pnpm validate:installer',
      'pnpm dogfood',
      'pnpm gen:check',
      'pnpm issues:close',
      'RELEASE_TIMEOUT_MS',
      'push.followTags=false',
      'refs/heads/main',
      'push_pending',
      'ci_pending',
      'closing_issues',
      'resume_sha',
      'resume_stage',
      'Backlog-Occurrence',
      'Release-Excluded-Issues',
      'If remote `main` still equals `H`',
      'two hours',
      'rollback',
      'setup package only through the documented repository rollback',
    ]) {
      expect(automation).toContain(phrase)
    }
    expect(automation).not.toContain('Three further defects are open')
    expect(automation).toContain('issue #62')
    expect(automation).toContain('issue #63')
    expect(automation).toContain('issue #21')
    const plugins = prose(read('docs/plugins.md'))
    for (const phrase of [
      'disabled',
      '06:15 UTC',
      'backlog_release',
      'backlog-release',
      'docs/release-notes/v<V>.md',
      'plugin row stays disabled',
      'installation creates no release task',
      'run a `backlog_admin` bootstrap or sync',
      'disabling the job and running sync removes the owned task',
    ]) {
      expect(plugins).toContain(phrase)
    }
  })

  it('documents shared planning, notes, prepared tree, CI ownership, trailers, and recovery', () => {
    const releasing = prose(read('docs/releasing.md'))
    for (const phrase of [
      'Automated daily releases',
      'Shared planner and version policy',
      'shared release window',
      'RELEASE_TIMEOUT_MS',
      'docs/release-notes/v<V>.md',
      'releaseEvidence(plan, repository)',
      'prepared tree',
      'approved release outputs',
      'Backlog-Release: X.Y.Z',
      'Release-Base: v<previous>',
      'Release-Head: <H>',
      'Backlog-Occurrence: YYYY-MM-DD',
      'Release-Excluded-Issues',
      '--notes-file docs/release-notes/v<V>.md',
      '--generate-notes',
      'v2.0.0',
      'resume_sha',
      'resume_stage=release',
      'never moves a tag',
      'explicit retry of `publish`',
      'status keeps `push_pending`',
      'two hours',
      'stable hidden marker',
      'rollback',
    ]) {
      expect(releasing).toContain(phrase)
    }
    const skill = (name: string): string =>
      prose(read(`packages/plugin-backlog/assets/${name}/SKILL.md`))
    const release = skill('backlog-release')
    for (const phrase of [
      'Host owns every release decision',
      'backlog_release',
      'plan, prepare, publish, and status',
      'read-only planning',
      'disabled',
      'never edit the tracked notes file',
      'docs/release-notes/v<V>.md',
      'complete local release gate',
      'never pushes tags',
      'Never run `gh release create`',
      'Never override the Host version decision',
      'two-hour pending threshold',
      'GitHub Actions remains the sole publisher',
      'issue #55',
    ]) {
      expect(release).toContain(phrase)
    }
    const implementation = skill('backlog-implementation')
    for (const phrase of [
      'shared daily release planner',
      'planReleaseWindow',
      'direct commits',
      'removed capability or requirement',
      'major version',
      'While the daily `release` job is enabled',
      '`action: "open-release"` is rejected',
      'owner-controlled release pull request path remains usable',
    ]) {
      expect(implementation).toContain(phrase)
    }
    const monitor = skill('backlog-monitor')
    for (const phrase of [
      'Daily release observation is read-only',
      'backlog_release(action: "status")',
      'without preparing, building, pushing, initiating a release, or merging a release pull request',
      'two hours',
      'at most one escalation',
      'Disabling the release job stops new initiation',
    ]) {
      expect(monitor).toContain(phrase)
    }
  })
})
