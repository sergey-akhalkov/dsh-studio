import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

function asset(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../assets/${name}`, import.meta.url)), 'utf8')
}

function expectAll(text: string, patterns: readonly RegExp[]): void {
  for (const pattern of patterns) {
    expect(text, `missing policy ${pattern}`).toMatch(pattern)
  }
}

describe('bootstrap prompt asset', () => {
  const bootstrap = asset('bootstrap.md')

  it('contains only the private marker and the Host admission instruction', () => {
    expect(bootstrap.split('\n')[0]).toBe('<!-- dsh-studio:dependencies bootstrap=1 -->')
    expect(bootstrap).toContain('dependencies_admit')
    expect(bootstrap).toMatch(/wait for its response/i)
  })

  it('carries no occurrence parameter and no repository work instructions', () => {
    expect(bootstrap).not.toMatch(/occurrence/i)
    expect(bootstrap).not.toMatch(
      /repositor|pull request|\bPR\b|merge|update|renovate|dependabot|\bissue|lockfile|checkout|worktree|dependencies_finish|maintenance/i,
    )
  })
})

describe('maintenance prompt asset', () => {
  const maintenance = asset('maintenance.md')

  it('requires a fresh base branch, isolated checkout, dirty-work protection, and auto-checkout', () => {
    expectAll(maintenance, [
      /fresh base branch/i,
      /isolated (checkout|worktree|working copy)/i,
      /dirty/i,
      /never overwrite|do not overwrite/i,
      /new leader/i,
      /missing checkout/i,
      /clone/i,
      /fetch/i,
      /allowed local (directory|path)/i,
      /local credentials/i,
      /cwd|current working directory/i,
      /specific blocker|report a .*blocker|blocker/i,
    ])
  })

  it('requires manifest, lockfile, generator discovery and native package-manager commands', () => {
    expectAll(maintenance, [
      /manifest/i,
      /lockfile/i,
      /generator/i,
      /native (package[- ]manager )?command/i,
      /package manager/i,
      /setup-only inventory/i,
      /update\.command/i,
      /arbitrary/i,
    ])
  })

  it('requires real update PRs with adaptation, generated output, checks, and no empty PR', () => {
    expectAll(maintenance, [
      /code adaptation/i,
      /lockfile/i,
      /generated output/i,
      /project checks|repository checks/i,
      /do not (open|create) an empty PR|no empty PR/i,
      /Renovate/i,
      /Dependabot/i,
      /duplicate/i,
    ])
  })

  it('requires mandatory evidence-backed replacement research without automatic removal', () => {
    expectAll(maintenance, [
      /`dependencies`/,
      /issue/i,
      /files/i,
      /upstream coverage/i,
      /remaining gaps/i,
      /cost/i,
      /acceptance criteria/i,
      /do not automatically remove|never automatically remove|no automatic removal/i,
      /every maintenance run/i,
      /dedicated replacement review/i,
      /own code/i,
      /not only dependency manifests/i,
      /external third-party library, framework, or tool/i,
      /mature, living projects/i,
      /active maintenance/i,
      /development and releases within the last 12 months/i,
      /multiple (active )?(people|maintainers|contributors)/i,
      /issue\/PR activity and responsiveness/i,
      /release\/security policy/i,
      /real-world adoption/i,
      /well-tested/i,
      /documented APIs/i,
      /documentation\/tests\/security policy/i,
      /stars as a weak signal/i,
      /low stars alone do not disqualify/i,
      /high stars or old popularity do not compensate/i,
      /archived, dormant, unmaintained/i,
      /years-stale/i,
      /dated adoption and maintenance evidence/i,
      /last release and commit dates/i,
      /contributor and maintainer activity/i,
      /usage\/adoption data/i,
      /record that conclusion/i,
      /do not create an empty issue/i,
    ])
  })

  it('preserves open PR human changes and handles closed PR reasons and uncertainty', () => {
    expectAll(maintenance, [
      /open PR/i,
      /human changes/i,
      /preserve|without discarding/i,
      /closed PR/i,
      /discussion/i,
      /reviews/i,
      /no (stated )?reason|without a stated reason/i,
      /next weekly pass/i,
      /even without (a )?newer version/i,
      /stated reason/i,
      /adjust/i,
      /cannot read|failed read|read fails/i,
      /uncertaint/i,
      /stable key/i,
      /leader change/i,
    ])
  })

  it('enforces the stable-major and DSH-RC version policy', () => {
    expectAll(maintenance, [
      /stable/i,
      /major/i,
      /@deepseek-ai\/dsh-\*/,
      /DSH runtime/i,
      /\bRC\b/,
      /alpha/i,
      /beta/i,
      /nightly/i,
      /prerelease/i,
      /narrow/i,
    ])
  })

  it('requires stable publication keys, intent, search, reconciliation, and no strict uniqueness', () => {
    expectAll(maintenance, [
      /publication key/i,
      /target branch/i,
      /dependency group/i,
      /proposed replacement/i,
      /capability/i,
      /open and closed|open\/closed/i,
      /publication intent/i,
      /before (any )?(external )?writ/i,
      /reconcile/i,
      /uncertain|ambiguous/i,
      /strict uniqueness/i,
    ])
  })

  it('forbids merging, releases, tags, and external GitHub setup', () => {
    expectAll(maintenance, [
      /never merge|do not merge|no merge/i,
      /auto-merge/i,
      /release/i,
      /tag/i,
      /GitHub App/i,
      /workflow/i,
      /CI\/CD/i,
      /secret/i,
      /repository-specific/i,
      /local git/i,
      /forge/i,
      /credentials/i,
      /keep (the )?local result/i,
      /blocker/i,
    ])
  })

  it('requires finishing through dependencies_finish with outcome, links, and blockers', () => {
    expectAll(maintenance, [/dependencies_finish/, /outcome/i, /links/i, /blockers/i])
  })
})

describe('escalation prompt asset', () => {
  const escalation = asset('escalation.md')

  it('publishes bug issues in dsh-studio with incident evidence and reconciliation', () => {
    expectAll(escalation, [
      /dsh-studio/,
      /`bug`|bug-labeled|labeled `bug`/i,
      /incident key/i,
      /occurrence/i,
      /cause/i,
      /evidence/i,
      /search/i,
      /before creating|before you create/i,
      /update/i,
      /best-effort/i,
      /strict uniqueness/i,
      /forge/i,
      /credentials/i,
    ])
  })

  it('never restarts a missed maintenance run', () => {
    expectAll(escalation, [
      /never (rerun|restart|catch up)|do not (rerun|restart|catch up)/i,
      /missed maintenance/i,
    ])
  })
})
