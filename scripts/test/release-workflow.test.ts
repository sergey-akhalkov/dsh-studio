import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  id?: string
  name?: string
  if?: string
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
  'run-name'?: string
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

  it('prepares the route once, then validates, gates, and publishes in the same run', () => {
    expect(jobs.prepare).toBeDefined()
    expect(jobs.versions).toBeUndefined()
    expect(jobs.validate?.needs).toBe('prepare')
    expect(jobs.gate?.needs).toEqual(['prepare', 'validate'])
    expect(jobs.publish?.needs).toEqual(['prepare', 'gate'])
    expect(jobs.release?.needs).toEqual(['prepare', 'gate', 'publish'])
    expect(jobs['close-issues']?.needs).toEqual(['gate', 'release'])
    expect(document['run-name']).toContain(
      "format('release recovery {0} {1}', inputs.resume_sha, inputs.resume_stage)",
    )
  })

  it('publishes only a version whose tag does not exist yet', () => {
    expect(jobs.gate?.if).toContain("github.event_name == 'push'")
    expect(jobs.gate?.if).toContain("github.ref == 'refs/heads/main'")
    expect(jobs.publish?.if).toBe(
      "needs.prepare.outputs.release_publish == 'true' || needs.gate.outputs.publish == 'true'",
    )
    const run = runOf('gate', 'scripts/check-automated-release.ts')
    expect(run).toContain('scripts/check-automated-release.ts')
    expect(run).toContain('scripts/release-recover.ts')
    expect(run).toContain('>> "$GITHUB_OUTPUT"')
    const checkout = jobs.gate?.steps?.find((step) => step.uses === 'actions/checkout@v7')
    expect(checkout?.with?.['fetch-depth']).toBe(0)
    expect(runOf('gate', 'git fetch --tags')).not.toBe('')
    expect(jobs.gate?.outputs).toMatchObject({
      version: '${{ steps.check.outputs.version }}',
      channel: '${{ steps.check.outputs.channel }}',
      publish: '${{ steps.check.outputs.publish }}',
      automated: '${{ steps.check.outputs.automated }}',
      baseline_tag: '${{ steps.check.outputs.baseline_tag }}',
      release_head: '${{ steps.check.outputs.release_head }}',
      release_sha: '${{ steps.check.outputs.release_sha }}',
      resume_stage: '${{ steps.check.outputs.resume_stage }}',
      closeout_completed: '${{ steps.check.outputs.closeout_completed }}',
    })
    expect(jobs.prepare?.outputs).toMatchObject({
      release_version: '${{ steps.release.outputs.version }}',
      release_channel: '${{ steps.release.outputs.channel }}',
      release_publish: '${{ steps.release.outputs.publish }}',
      release_automated: '${{ steps.release.outputs.automated }}',
      release_sha: '${{ steps.release.outputs.release_sha }}',
    })
    const publishStep = jobs.prepare?.steps?.find((step) => step.id === 'release')
    expect(publishStep?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'")
    expect(publishStep?.run).toContain('scripts/check-automated-release.ts')
    expect(publishStep?.run).toContain('>> "$GITHUB_OUTPUT"')
  })

  it('installs the pinned pnpm dependencies before the gate runs either release script', () => {
    const steps = jobs.gate?.steps ?? []
    const pnpmIndex = steps.findIndex((step) => step.uses === 'pnpm/action-setup@v6')
    const nodeIndex = steps.findIndex((step) => step.uses === 'actions/setup-node@v7')
    const installIndex = steps.findIndex(
      (step) => step.run?.trim() === 'pnpm install --frozen-lockfile',
    )
    const checkIndex = steps.findIndex((step) => step.id === 'check')
    expect(pnpmIndex).toBeGreaterThanOrEqual(0)
    expect(steps[pnpmIndex]?.with?.version).toBe('11.28.5')
    expect(steps[nodeIndex]?.with).toMatchObject({ 'node-version': 24, cache: 'pnpm' })
    expect(nodeIndex).toBeGreaterThan(pnpmIndex)
    expect(installIndex).toBeGreaterThan(nodeIndex)
    expect(checkIndex).toBeGreaterThan(installIndex)
    const run = steps[checkIndex]?.run ?? ''
    expect(run).toContain('scripts/check-automated-release.ts')
    expect(run).toContain('scripts/release-recover.ts')
  })

  it('classifies automated trailers and preserves manual notes paths in the release job', () => {
    const run = runOf('release', 'gh release create')
    expect(run).toContain('AUTOMATED')
    expect(run).toContain(
      'NOTES="release-notes/v${{ needs.prepare.outputs.release_version || needs.gate.outputs.version }}.md"',
    )
    expect(run).toContain('if [ ! -s "$NOTES" ]')
    expect(run).toContain('--prerelease')
    expect(run).toContain('if [ "$CHANNEL" = "alpha" ] || [ "$CHANNEL" = "rc" ]; then')
    expect(run).toContain('PRERELEASE="--prerelease"')
    expect(run).not.toContain('CHANNEL" = "stable" ]')
    expect(run).toContain(
      'gh release create "$TAG" --notes-file "$NOTES" --target "$RELEASE_SHA" ${PRERELEASE:-}',
    )
    expect(run).toContain(
      'gh release create "$TAG" --generate-notes --target "$RELEASE_SHA" ${PRERELEASE:-}',
    )
    expect(
      jobs.release?.steps?.some(
        (step) =>
          step.env?.RELEASE_SHA ===
            '${{ needs.prepare.outputs.release_sha || needs.gate.outputs.release_sha }}' &&
          step.env?.AUTOMATED ===
            '${{ needs.prepare.outputs.release_automated || needs.gate.outputs.automated }}' &&
          step.env?.CHANNEL ===
            '${{ needs.prepare.outputs.release_channel || needs.gate.outputs.channel }}' &&
          step.env?.GITHUB_SHA === undefined,
      ),
    ).toBe(true)
  })

  it('supports only verified recovery stages and preserves publication ordering', () => {
    expect(document.on?.workflow_dispatch).toMatchObject({
      inputs: {
        resume_sha: expect.objectContaining({ type: 'string' }),
        resume_stage: expect.objectContaining({ type: 'string' }),
      },
    })
    expect(jobs.gate?.if).toContain("github.event_name == 'workflow_dispatch'")
    expect(runOf('gate', 'release-recover.ts')).toContain('--stage "$RESUME_STAGE"')
    expect(jobs.publish?.needs).toEqual(['prepare', 'gate'])
    expect(jobs.publish?.if).toBe(
      "needs.prepare.outputs.release_publish == 'true' || needs.gate.outputs.publish == 'true'",
    )
    expect(jobs.release?.needs).toEqual(['prepare', 'gate', 'publish'])
    expect(jobs.release?.if).toContain("needs.gate.outputs.resume_stage == 'release'")
    expect(jobs.release?.if).toContain("needs.publish.result == 'success'")
    expect(jobs['close-issues']?.needs).toEqual(['gate', 'release'])
    expect(jobs['close-issues']?.if).toContain("needs.release.result == 'success'")
    expect(jobs['close-issues']?.if).toContain("needs.gate.outputs.resume_stage == 'close-issues'")
    expect(jobs['close-issues']?.if).toContain("needs.gate.outputs.closeout_completed != 'true'")
    expect(jobs['close-issues']?.if).toContain("needs.gate.outputs.channel == 'stable'")
    for (const job of ['publish', 'release']) {
      const checkout = jobs[job]?.steps?.find((step) => step.uses === 'actions/checkout@v7')
      expect(checkout?.with?.ref).toBe(
        '${{ needs.prepare.outputs.release_sha || needs.gate.outputs.release_sha }}',
      )
    }
    const closeout = jobs['close-issues']?.steps?.find(
      (step) => step.uses === 'actions/checkout@v7',
    )
    expect(closeout?.with?.ref).toBe('${{ needs.gate.outputs.release_sha }}')
  })

  it('checks out the same dispatch SHA for prepare, validate, and gate and binds later jobs to the verified SHA', () => {
    const resolved =
      "${{ github.event_name == 'workflow_dispatch' && inputs.resume_sha != '' && inputs.resume_sha || github.sha }}"
    for (const job of ['prepare', 'validate', 'gate']) {
      const checkout = jobs[job]?.steps?.find((step) => step.uses === 'actions/checkout@v7')
      expect(checkout?.with?.ref).toBe(resolved)
    }
    for (const job of ['publish', 'release']) {
      const checkout = jobs[job]?.steps?.find((step) => step.uses === 'actions/checkout@v7')
      expect(checkout?.with?.ref).toBe(
        '${{ needs.prepare.outputs.release_sha || needs.gate.outputs.release_sha }}',
      )
    }
    const closeout = jobs['close-issues']?.steps?.find(
      (step) => step.uses === 'actions/checkout@v7',
    )
    expect(closeout?.with?.ref).toBe('${{ needs.gate.outputs.release_sha }}')
    const prepareCheckout = jobs.prepare?.steps?.find((step) => step.uses === 'actions/checkout@v7')
    expect(prepareCheckout?.with?.['fetch-depth']).toBe(0)
    expect(runOf('gate', 'git fetch --tags')).toMatch(/origin\s+main/u)
  })

  it('publishes the market after the gate without repeating the full gate', () => {
    expect(runOf('publish', 'fetch-previous-index')).not.toBe('')
    expect(runOf('publish', 'generate-market')).not.toBe('')
    expect(runOf('publish', 'pnpm build')).toBe('')
    expect(runOf('publish', 'git diff --exit-code')).toBe('')
    expect(runOf('publish', 'workflows:parity')).toBe('')
    expect(jobs.publish?.steps?.some((step) => step.uses === 'actions/deploy-pages@v5')).toBe(true)
  })

  it('reuses the single Pages artifact, waits for visibility, and deploys last without artifact writes', () => {
    expect(jobs.publish?.permissions).toMatchObject({
      actions: 'read',
      contents: 'read',
      pages: 'write',
      'id-token': 'write',
    })
    const steps = jobs.publish?.steps ?? []
    const indexOf = (predicate: (step: Step) => boolean): number => steps.findIndex(predicate)
    const selectIndex = indexOf((step) => step.run?.includes('pages-artifact.ts select') === true)
    const uploadIndex = indexOf((step) => step.uses === 'actions/upload-pages-artifact@v5')
    const waitIndex = indexOf((step) => step.run?.includes('pages-artifact.ts wait') === true)
    const configureIndex = indexOf((step) => step.uses === 'actions/configure-pages@v6')
    const deployIndex = indexOf((step) => step.uses === 'actions/deploy-pages@v5')
    expect(selectIndex).toBeGreaterThanOrEqual(0)
    expect(selectIndex).toBeLessThan(uploadIndex)
    expect(uploadIndex).toBeLessThan(waitIndex)
    expect(waitIndex).toBeLessThan(configureIndex)
    expect(configureIndex).toBeLessThan(deployIndex)
    expect(deployIndex).toBe(steps.length - 1)

    const select = steps[selectIndex]
    expect(select?.id).toBe('artifact')
    expect(select?.env?.GITHUB_TOKEN).toContain('github.token')

    const upload = steps[uploadIndex]
    expect(upload?.id).toBe('upload')
    expect(upload?.if).toContain('steps.artifact.outputs.exists')
    expect(upload?.with?.path).toBe('market')

    const wait = steps[waitIndex]
    expect(wait?.env?.GITHUB_TOKEN).toContain('github.token')
    expect(wait?.env?.ARTIFACT_ID).toContain('steps.artifact.outputs.artifact_id')
    expect(wait?.env?.ARTIFACT_ID).toContain('steps.upload.outputs.artifact_id')

    expect(jobs.publish?.permissions?.actions).toBe('read')
    expect(readFileSync(join(workflowDir, 'release.yml'), 'utf8')).not.toMatch(/actions:\s*write/u)
    expect(
      steps.every(
        (step) => !/delete/iu.test(step.uses ?? '') && !/\bDELETE\b/u.test(step.run ?? ''),
      ),
    ).toBe(true)
  })

  it('tags the validated commit and creates the Release only after publication', () => {
    expect(jobs.release?.permissions).toEqual({ contents: 'write' })
    const run = runOf('release', 'gh release create')
    const guard = run.indexOf(
      'if [ "$(gh release view "$TAG" --json isDraft --jq \'.isDraft\' 2>/dev/null)" = "false" ]; then',
    )
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(run.indexOf('leaving it unchanged')).toBeGreaterThan(guard)
    expect(run.indexOf('exists as an unpublished draft')).toBeGreaterThan(guard)
    expect(run.indexOf('elif [ "$TAG" = "v2.0.0" ]')).toBeGreaterThan(guard)
    expect(run).toContain(
      'gh release create "$TAG" --notes-file "$RUNNER_TEMP/release-body.md" --target "$RELEASE_SHA" ${PRERELEASE:-}',
    )
    expect(run).toContain(
      'gh release create "$TAG" --generate-notes --target "$RELEASE_SHA" ${PRERELEASE:-}',
    )
    expect(run).not.toContain('--target "$GITHUB_SHA"')
    expect(run).not.toContain('--verify-tag')
    expect(run).not.toContain('gh release edit')
    expect(
      jobs.release?.steps?.some(
        (step) =>
          step.env?.TAG ===
          'v${{ needs.prepare.outputs.release_version || needs.gate.outputs.version }}',
      ),
    ).toBe(true)
  })

  it('closes issues for the computed tag after the Release', () => {
    expect(jobs['close-issues']?.if).toContain("needs.gate.outputs.channel == 'stable'")
    expect(jobs['close-issues']?.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      issues: 'write',
      statuses: 'write',
    })
    const checkout = jobs['close-issues']?.steps?.find(
      (step) => step.uses === 'actions/checkout@v7',
    )
    expect(checkout?.with?.['fetch-depth']).toBe(0)
    const close = jobs['close-issues']?.steps?.find(
      (step) => step.name === 'Close the issues the release fixes',
    )
    expect(close?.env?.AUTOMATED).toBe('${{ needs.gate.outputs.automated }}')
    expect(close?.env?.BASELINE_TAG).toBe('${{ needs.gate.outputs.baseline_tag }}')
    expect(close?.env?.RELEASE_HEAD).toBe('${{ needs.gate.outputs.release_head }}')
    const run = runOf('close-issues', 'close-issues.ts')
    expect(run).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub expression syntax, not a template.
      '--apply --version "v${{ needs.gate.outputs.version }}"',
    )
    const automatedBranch = run.slice(
      run.indexOf('if [ "$AUTOMATED" = "true" ]'),
      run.indexOf('else'),
    )
    expect(automatedBranch).toContain('-z "$BASELINE_TAG"')
    expect(automatedBranch).toContain('-z "$RELEASE_HEAD"')
    expect(automatedBranch).toContain('exit 1')
    expect(automatedBranch).toContain('--from "$BASELINE_TAG" --to "$RELEASE_HEAD"')
    const manualBranch = run.slice(run.indexOf('else'))
    expect(manualBranch).toContain('--apply --version "v${{ needs.gate.outputs.version }}"')
    expect(manualBranch).not.toContain('--from')
    expect(manualBranch).not.toContain('--to')
  })

  it('publishes the closeout outcome as a commit status on the release SHA', () => {
    const steps = jobs['close-issues']?.steps ?? []
    const closeIndex = steps.findIndex((step) => step.name === 'Close the issues the release fixes')
    const successIndex = steps.findIndex((step) => step.name === 'Record closeout success status')
    const failureIndex = steps.findIndex((step) => step.name === 'Record closeout failure status')
    expect(closeIndex).toBeGreaterThanOrEqual(0)
    expect(successIndex).toBeGreaterThan(closeIndex)
    expect(failureIndex).toBeGreaterThan(closeIndex)
    const success = steps[successIndex]
    const failure = steps[failureIndex]
    expect(success?.if).toBe('success()')
    expect(failure?.if).toBe('failure()')
    for (const [step, state, description] of [
      [success, 'success', 'Issue closeout completed'],
      [failure, 'failure', 'Issue closeout failed; recovery required'],
    ] as const) {
      expect(step?.env).toMatchObject({
        GH_TOKEN: '${{ github.token }}',
        GH_REPO: '${{ github.repository }}',
      })
      expect(step?.run).toContain(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub expression syntax, not a template.
        'gh api -X POST "repos/$GH_REPO/statuses/${{ needs.gate.outputs.release_sha }}"',
      )
      expect(step?.run).toContain(`-f state=${state}`)
      expect(step?.run).toContain('-f context=dsh-studio/closeout')
      expect(step?.run).toContain(`-f description="${description}"`)
      expect(step?.if).not.toContain('always()')
    }
  })

  it('keeps the workflow default read-only', () => {
    expect(document.permissions?.contents).toBe('read')
    expect(jobs.publish?.permissions).toMatchObject({ pages: 'write', 'id-token': 'write' })
    expect(jobs.release?.permissions).toEqual({ contents: 'write' })
  })

  it('classifies the validation mode before resolving the DSH matrix and skips the whole validate job', () => {
    const prepare = jobs.prepare
    expect(prepare?.outputs?.validation_mode).toBe('${{ steps.policy.outputs.validation_mode }}')
    expect(prepare?.outputs?.versions).toBe('${{ steps.read.outputs.versions }}')
    const policyIndex = prepare?.steps?.findIndex((step) => step.id === 'policy') ?? -1
    const readIndex = prepare?.steps?.findIndex((step) => step.id === 'read') ?? -1
    expect(policyIndex).toBeGreaterThanOrEqual(0)
    expect(readIndex).toBeGreaterThan(policyIndex)
    const policy = prepare?.steps?.[policyIndex]
    expect(policy?.run).toContain('scripts/release-ci-policy.ts')
    expect(policy?.run).toContain('--event "$EVENT_NAME"')
    expect(policy?.run).toContain('--ref "$REF_NAME"')
    expect(policy?.run).toContain('--resume-sha "$RESUME_SHA"')
    expect(policy?.run).toContain('>> "$GITHUB_OUTPUT"')
    expect(policy?.env).toMatchObject({
      EVENT_NAME: '${{ github.event_name }}',
      REF_NAME: '${{ github.ref }}',
      RESUME_SHA: '${{ inputs.resume_sha }}',
    })
    const matrix = prepare?.steps?.[readIndex]
    expect(matrix?.if).toBe("steps.policy.outputs.validation_mode != 'skip'")
    expect(matrix?.run).toContain('scripts/ci-versions.ts')
    expect(jobs.validate?.if).toBe("needs.prepare.outputs.validation_mode != 'skip'")
  })

  it('permits the gate only for successful prepare and the exact mode/result pairs', () => {
    const gateIf = (jobs.gate?.if ?? '').replace(/\s+/gu, ' ').trim()
    expect(gateIf).toBe(
      "always() && !cancelled() && ( (github.event_name == 'push' && github.ref == 'refs/heads/main') || (github.event_name == 'workflow_dispatch' && inputs.resume_sha != '') ) && needs.prepare.result == 'success' && ( (needs.prepare.outputs.validation_mode == 'skip' && needs.validate.result == 'skipped') || ( (needs.prepare.outputs.validation_mode == 'full' || needs.prepare.outputs.validation_mode == 'affected') && needs.validate.result == 'success' ) )",
    )
    expect(gateIf).not.toContain("validation_mode != 'skip'")
  })

  it('keeps Hindsight in the release gate on every route', () => {
    const hindsight = jobs.gate?.steps?.find(
      (step) => step.name === 'Require Hindsight acceptance pass before release',
    )
    expect(hindsight?.if).toBeUndefined()
    expect(hindsight?.run).toContain('scripts/check-hindsight-acceptance.ts')
    expect(jobs.publish?.needs).toEqual(['prepare', 'gate'])
    expect(jobs.publish?.if).toBe(
      "needs.prepare.outputs.release_publish == 'true' || needs.gate.outputs.publish == 'true'",
    )
  })

  it('runs the whole suite and installation exercises for stable, and affected tests for affected mode', () => {
    const detect = jobs.validate?.steps?.find((step) => step.id === 'affected')
    expect(detect?.if).toBe("needs.prepare.outputs.validation_mode == 'affected'")
    expect(detect?.run).toContain('scripts/affected-tests.ts')
    expect(detect?.run).toContain('--github-output')
    const affected = jobs.validate?.steps?.find(
      (step) => step.name === 'Unit tests (affected modules)',
    )
    expect(affected?.if).toBe("needs.prepare.outputs.validation_mode == 'affected'")
    expect(affected?.run).toContain('scripts/affected-tests.ts')
    const full = jobs.validate?.steps?.find((step) => step.name === 'Unit tests (full suite)')
    expect(full?.if).toBe("needs.prepare.outputs.validation_mode == 'full'")
    expect(full?.run?.trim()).toBe('pnpm test')
    for (const name of [
      'Validate the composed profile with the published DSH CLI',
      'Exercise the one-command installer on a throwaway profile',
    ]) {
      const step = jobs.validate?.steps?.find((entry) => entry.name === name)
      expect(step?.if).toBe(
        "needs.prepare.outputs.validation_mode == 'full' || steps.affected.outputs.setup == 'true' || steps.affected.outputs.full == 'true'",
      )
    }
    expect(readFileSync(join(workflowDir, 'release.yml'), 'utf8')).not.toContain('skip-validate')
    expect(readFileSync(join(workflowDir, 'release.yml'), 'utf8')).not.toContain('skip-tests')
  })

  it('authorizes the recovery gate to read push runs, Releases, and issues', () => {
    expect(jobs.gate?.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      issues: 'read',
      statuses: 'read',
    })
    expect(runOf('gate', 'release-recover.ts')).not.toBe('')
    const check = jobs.gate?.steps?.find((step) => step.id === 'check')
    expect(check?.env?.GH_TOKEN).toBe('${{ github.token }}')
    expect(check?.env?.GH_REPO).toBe('${{ github.repository }}')
  })
})
