import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const assetPath = join(packageDir, 'assets', 'guidance', 'change-delegation.md')
const asset = readFileSync(assetPath, 'utf8')
const bytes = Buffer.byteLength(asset, 'utf8')
const estimatedTokens = bytes / 4
const BUDGET_TOKENS = 200
const MAX_BYTES = BUDGET_TOKENS * 4
const delivery = readFileSync(
  join(packageDir, 'assets', 'guidance', 'delivery-guidance.md'),
  'utf8',
)
const archive = readFileSync(join(packageDir, 'assets', 'guidance', 'archive-guidance.md'), 'utf8')
const explore = readFileSync(join(packageDir, 'assets', 'guidance', 'explore-context.md'), 'utf8')

describe('always-on change-delegation pointer budget', () => {
  it('stays inside the documented 200 estimated-token budget', () => {
    expect(
      estimatedTokens,
      `assets/guidance/change-delegation.md is ${bytes} bytes (~${Math.round(estimatedTokens)} estimated tokens), over the ${BUDGET_TOKENS}-token budget`,
    ).toBeLessThanOrEqual(BUDGET_TOKENS)
    expect(bytes).toBeLessThanOrEqual(MAX_BYTES)
  })

  it('points to delivery guidance and keeps author and reviewer separate', () => {
    const text = asset.replace(/\s+/gu, ' ')
    expect(text).toContain('OpenSpec change work follows the packaged delivery guidance')
    expect(text).toContain('The lead authors')
    expect(text).toContain('Codex may research')
    expect(text).toContain('fresh read-only session')
    expect(text).toContain("never the plan's author")
    expect(text).toContain('Redact credentials, tokens, keys and secrets')
    expect(text).toContain('name the redacted categories')
    expect(text).toContain('Never write a PASS for an unreviewed or failed review')
    expect(text).toContain('spec, lane and integration review')
    expect(text).toContain('stop change delegation')
    expect(text).toContain('normal mode')
    expect(asset).not.toMatch(/workflows/iu)
    expect(asset).not.toContain('subagent_codex')
  })

  it('names no model and uses LF line endings', () => {
    expect(asset).not.toMatch(/gpt-|deepseek-|claude-/u)
    expect(asset).not.toContain('\r')
    expect(asset.endsWith('\n')).toBe(true)
  })

  it('keeps delivery and explore guidance within budget with capture and reviewer rules', () => {
    expect(Buffer.byteLength(delivery, 'utf8')).toBeLessThanOrEqual(11776)
    expect(Buffer.byteLength(explore, 'utf8')).toBeLessThanOrEqual(20480)
    expect(delivery).not.toContain('\r')
    expect(explore).not.toContain('\r')
    expect(delivery).toContain('Reviewer-neutral routing')
    expect(delivery).toContain('Ревью не завершено')
    expect(delivery).toContain('plan-only PR')
    expect(delivery).toContain('human owner merges it before Apply')
    expect(delivery).toContain('linking the change and `reviews/spec-review.md`')
    expect(delivery).toContain('Agents MUST NOT merge any PR or enable auto-merge')
    expect(delivery).toContain('open the implementation PR')
    expect(delivery).toContain('commit with reviewer/session')
    expect(delivery).toContain('Record matrix and verdict in `reviews/integration-review.md`')
    expect(delivery).toContain('Shared/generated files, full gates and contracts stay serial')
    expect(delivery).toContain('third (archive) PR')
    expect(delivery).toContain('/openspec-archive-change <name>')
    expect(delivery).toContain('reviews/delivery.json')
    expect(delivery).toContain('planPr.mergeCommit')
    expect(delivery).toContain('not-required')
    expect(delivery).not.toContain('human-owned')
    expect(delivery).not.toContain('records-only')
    expect(delivery).not.toContain('Apply/Archive')
    expect(delivery).toContain('Done-Done')
    expect(delivery).toContain("project's documented release policy")
    expect(delivery).toContain(
      "alpha releases under the project's documented release policy are optional internal test builds",
    )
    expect(delivery).toContain(
      "a verified RC release completes the agent's delivery work and counts as the delivery release",
    )
    expect(delivery).not.toContain('never merge/auto-merge/release/direct-push')
    expect(explore).toContain('Capture hands off to Propose')
    expect(explore).toContain('references/create-change.md')
    expect(Buffer.byteLength(archive, 'utf8')).toBeLessThanOrEqual(4096)
    expect(archive).not.toContain('\r')
    expect(archive.endsWith('\n')).toBe(true)
    expect(archive).not.toMatch(/workflows/iu)
    expect(archive).not.toContain('subagent_codex')
    expect(archive).not.toContain('Reviewer routing')
    const archiveText = archive.replace(/\s+/gu, ' ')
    expect(archiveText).toContain('Applies only to `openspec-archive-change`')
    expect(archiveText).toContain('/openspec-archive-change <name>')
    expect(archiveText).toContain('fresh `origin/main`')
    expect(archiveText).toContain('implementation PR is merged')
    expect(archiveText).toContain('confirmed release')
    expect(archiveText).toContain('evidence')
    expect(archiveText).toContain('Stop')
    expect(archiveText).toContain('schema 1')
    expect(archiveText).toContain('sync: true')
    expect(archiveText).toContain('archive PR')
    expect(archiveText).toContain('owner merges')
    expect(archiveText).toContain('resume')
    expect(archiveText).toContain('reopen')
    expect(archiveText).toContain("project's documented release policy")
    expect(archiveText).toContain(
      "a verified RC release under that policy completes the agent's delivery work and counts as this confirmed release",
    )
    expect(archiveText).toContain('owner-requested stable releases remain owner-owned')
  })
})
