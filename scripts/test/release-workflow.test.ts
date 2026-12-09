import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  uses?: string
  with?: Record<string, unknown>
  run?: string
  env?: Record<string, string>
}

interface Job {
  needs?: string | string[]
  if?: string
  permissions?: Record<string, string>
  steps?: Step[]
  outputs?: Record<string, string>
}

const root = join(import.meta.dirname, '..', '..')
const workflowDir = join(root, '.github', 'workflows')
const document = parse(readFileSync(join(workflowDir, 'release.yml'), 'utf8')) as {
  on?: Record<string, unknown>
  jobs?: Record<string, Job>
  permissions?: Record<string, string>
}

const jobs = document.jobs ?? {}
const runOf = (job: string, pattern: string): string =>
  jobs[job]?.steps?.find((step) => step.run?.includes(pattern))?.run ?? ''

describe('release workflow', () => {
  it('is the only CI workflow and serves main pushes, pull requests, and dispatch', () => {
    expect(existsSync(join(workflowDir, 'validate.yml'))).toBe(false)
    const triggers = Object.keys(document.on ?? {})
    expect(triggers).toEqual(expect.arrayContaining(['push', 'pull_request', 'workflow_dispatch']))
    const push = document.on?.push as { branches?: string[]; tags?: string[] } | undefined
    expect(push?.branches).toEqual(['main'])
    expect(push?.tags).toBeUndefined()
  })

  it('validates once, then gates and publishes in the same run', () => {
    expect(jobs.versions).toBeDefined()
    expect(jobs.validate?.needs).toBe('versions')
    expect(jobs.gate?.needs).toBe('validate')
    expect(jobs.publish?.needs).toBe('gate')
    expect(jobs.release?.needs).toEqual(['gate', 'publish'])
    expect(jobs['close-issues']?.needs).toEqual(['gate', 'release'])
  })

  it('publishes only a version whose tag does not exist yet', () => {
    expect(jobs.gate?.if).toContain("github.event_name == 'push'")
    expect(jobs.gate?.if).toContain("github.ref == 'refs/heads/main'")
    expect(jobs.publish?.if).toBe("needs.gate.outputs.publish == 'true'")
    const run = runOf('gate', 'git/ref/tags/$tag')
    expect(run).toContain('publish=false')
    expect(run).toContain('publish=true')
    expect(runOf('gate', 'packages/setup/package.json')).toContain('setup/package.json')
  })

  it('publishes the market after the gate without repeating the full gate', () => {
    expect(runOf('publish', 'fetch-previous-index')).not.toBe('')
    expect(runOf('publish', 'generate-market')).not.toBe('')
    expect(runOf('publish', 'pnpm build')).toBe('')
    expect(runOf('publish', 'git diff --exit-code')).toBe('')
    expect(runOf('publish', 'workflows:parity')).toBe('')
    expect(jobs.publish?.steps?.some((step) => step.uses === 'actions/deploy-pages@v4')).toBe(true)
  })

  it('tags the validated commit and creates the Release only after publication', () => {
    expect(jobs.release?.permissions).toEqual({ contents: 'write' })
    const run = runOf('release', 'gh release create')
    const guard = run.indexOf('if gh release view "$TAG" > /dev/null 2>&1; then')
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(run.indexOf('leaving it unchanged')).toBeGreaterThan(guard)
    expect(run.indexOf('elif [ "$TAG" = "v2.0.0" ]')).toBeGreaterThan(guard)
    expect(run).toContain(
      'gh release create "$TAG" --notes-file "$RUNNER_TEMP/release-body.md" --target "$GITHUB_SHA"',
    )
    expect(run).toContain('gh release create "$TAG" --generate-notes --target "$GITHUB_SHA"')
    expect(run).not.toContain('--verify-tag')
    expect(run).not.toContain('gh release edit')
    expect(
      jobs.release?.steps?.some((step) => step.env?.TAG?.includes('needs.gate.outputs.version')),
    ).toBe(true)
  })

  it('closes issues for the computed tag after the Release', () => {
    expect(jobs['close-issues']?.permissions).toEqual({ contents: 'read', issues: 'write' })
    const checkout = jobs['close-issues']?.steps?.find(
      (step) => step.uses === 'actions/checkout@v4',
    )
    expect(checkout?.with?.['fetch-depth']).toBe(0)
    expect(runOf('close-issues', 'close-issues.ts')).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub expression syntax, not a template.
      '--apply --version "v${{ needs.gate.outputs.version }}"',
    )
  })

  it('keeps the workflow default read-only', () => {
    expect(document.permissions?.contents).toBe('read')
    expect(jobs.publish?.permissions).toMatchObject({ pages: 'write', 'id-token': 'write' })
    expect(jobs.release?.permissions).toEqual({ contents: 'write' })
  })
})
