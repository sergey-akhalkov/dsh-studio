import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/host/config.ts'
import {
  availableReviewers,
  DEFAULT_REVIEWER_PREFERENCES,
  formatReviewerRouting,
  normalizeReviewerPreferences,
  REVIEWER_IDS,
  REVIEWER_TOOLS,
  resolveReviewerRouting,
  reviewerCandidates,
} from '../src/host/reviewers.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const codexTool = REVIEWER_TOOLS.codex
const claudeTool = REVIEWER_TOOLS.claude
const subagentTool = REVIEWER_TOOLS.subagent
const registered =
  (...tools: string[]) =>
  (tool: string) =>
    tools.includes(tool)

describe('reviewer preferences and routing', () => {
  it('defaults every review kind to Codex', () => {
    expect(DEFAULT_REVIEWER_PREFERENCES).toEqual({
      spec: 'codex',
      lane: 'codex',
      integration: 'codex',
    })
    expect(normalizeReviewerPreferences()).toEqual(DEFAULT_REVIEWER_PREFERENCES)
    expect(normalizeReviewerPreferences({ spec: 'claude' })).toEqual({
      spec: 'claude',
      lane: 'codex',
      integration: 'codex',
    })
    const parsed = Config({}) as { reviewers?: unknown }
    expect(normalizeReviewerPreferences(parsed.reviewers)).toEqual(DEFAULT_REVIEWER_PREFERENCES)
  })

  it('exposes volatile reviewer fields for the Plugins configuration form', () => {
    const schema = Config as unknown as {
      dict?: {
        reviewers?: {
          dict?: Record<string, { meta?: { volatile?: boolean } }>
        }
      }
    }
    for (const kind of ['spec', 'lane', 'integration']) {
      expect(schema.dict?.reviewers?.dict?.[kind]?.meta?.volatile).toBe(true)
    }
    expect(
      normalizeReviewerPreferences({
        spec: { get: () => 'claude' },
        lane: { get: () => 'subagent' },
        integration: { get: () => 'codex' },
      }),
    ).toEqual({ spec: 'claude', lane: 'subagent', integration: 'codex' })
  })

  it('keeps each review kind preference and rejects an unknown ID', () => {
    const parsed = Config({
      reviewers: { spec: 'claude', lane: 'codex', integration: 'subagent' },
    }) as { reviewers?: unknown }
    expect(normalizeReviewerPreferences(parsed.reviewers)).toEqual({
      spec: 'claude',
      lane: 'codex',
      integration: 'subagent',
    })
    expect(() => Config({ reviewers: { integration: 'other' } })).toThrow()
    expect(() => normalizeReviewerPreferences({ integration: 'other' as never })).toThrow(
      /reviewer/i,
    )
  })

  it('keeps existing runtime config fields when the schema validates them', () => {
    const parsed = Config({
      autoInstall: false,
      cacheDir: '/tmp/openspec-cache',
      executable: '/opt/openspec',
      updateIntervalHours: 12,
      alwaysOn: false,
      reviewers: { spec: 'claude' },
    }) as Record<string, unknown> & { reviewers?: unknown }
    expect(parsed).toMatchObject({
      autoInstall: false,
      cacheDir: '/tmp/openspec-cache',
      executable: '/opt/openspec',
      updateIntervalHours: 12,
      alwaysOn: false,
    })
    expect(normalizeReviewerPreferences(parsed.reviewers)).toEqual({
      spec: 'claude',
      lane: 'codex',
      integration: 'codex',
    })
  })

  it('puts the preferred reviewer first and then the fixed Codex, Claude, Subagent tail', () => {
    expect(REVIEWER_IDS).toEqual(['codex', 'claude', 'subagent'])
    expect(reviewerCandidates('codex')).toEqual(['codex', 'claude', 'subagent'])
    expect(reviewerCandidates('claude')).toEqual(['claude', 'codex', 'subagent'])
    expect(reviewerCandidates('subagent')).toEqual(['subagent', 'codex', 'claude'])
  })

  it('resolves only Host-effective reviewers from registered tool names', () => {
    const both = resolveReviewerRouting(
      DEFAULT_REVIEWER_PREFERENCES,
      registered(codexTool, subagentTool),
    )
    expect(both.spec).toMatchObject({
      preferred: 'codex',
      effective: 'codex',
      fallback: false,
    })
    expect(both.lane.effective).toBe('codex')
    expect(both.integration.effective).toBe('codex')
    expect(availableReviewers(registered(codexTool, subagentTool))).toEqual(['codex', 'subagent'])

    const claudeOnly = resolveReviewerRouting(
      DEFAULT_REVIEWER_PREFERENCES,
      registered(claudeTool, subagentTool),
    )
    expect(claudeOnly.spec).toMatchObject({ effective: 'claude', fallback: true })

    const subagentOnly = resolveReviewerRouting(
      DEFAULT_REVIEWER_PREFERENCES,
      registered(subagentTool),
    )
    expect(subagentOnly.integration).toMatchObject({ effective: 'subagent', fallback: true })
  })

  it('keeps the saved preference when its tool is temporarily unavailable', () => {
    const saved = { spec: 'claude', lane: 'codex', integration: 'subagent' } as const
    const routing = resolveReviewerRouting(saved, registered(codexTool, subagentTool))
    expect(routing.spec).toMatchObject({
      preferred: 'claude',
      effective: 'codex',
      fallback: true,
    })
    expect(saved.spec).toBe('claude')
    expect(routing.integration).toMatchObject({
      preferred: 'subagent',
      effective: 'subagent',
      fallback: false,
    })
  })

  it('reports no Host-effective reviewer when nothing is registered', () => {
    const routing = resolveReviewerRouting(DEFAULT_REVIEWER_PREFERENCES, () => false)
    expect(routing.spec.effective).toBeNull()
    expect(routing.spec.fallback).toBe(false)
    expect(availableReviewers(() => false)).toEqual([])
  })
})

describe('generated reviewer routing block', () => {
  it('names all review kinds, concrete tools and the default fallback order', () => {
    const block = formatReviewerRouting(DEFAULT_REVIEWER_PREFERENCES)
    expect(block).toContain('### Reviewer routing (dsh-studio)')
    expect(block).toContain('**Spec review**')
    expect(block).toContain('**Lane review**')
    expect(block).toContain('**Integration review**')
    expect(block).toContain('`subagent_codex`')
    expect(block).toContain('`subagent_claude_code`')
    expect(block).toContain('`subagent`')
    expect(block).toContain('preferred Codex (`subagent_codex`)')
    expect(block).toContain(
      'Codex (`subagent_codex`), Claude (`subagent_claude_code`), Subagent (`subagent`)',
    )
    expect(block).toContain(
      'Host registration alone does not prove a tool is callable in this session',
    )
    expect(block).toContain('findings')
    expect(block).toContain('Return PASS or FINDINGS')
    expect(block).toContain('must-fix or optional')
    expect(block).toContain('user-only dependency')
    expect(block).toContain('self-review')
    expect(block).toContain('never self-review or write PASS')
    expect(block).toContain('preferred reviewer, the actual reviewer and the reason')
    expect(block).toContain('credentials, tokens, keys and secret values')
    expect(block).toContain('fallback and a repeated round')
  })

  it('changes the first tool per preference without changing other kinds', () => {
    const block = formatReviewerRouting({
      spec: 'codex',
      lane: 'codex',
      integration: 'claude',
    })
    const integrationLine = block
      .split('\n')
      .find((line) => line.includes('**Integration review**'))
    expect(integrationLine).toContain('preferred Claude (`subagent_claude_code`)')
    expect(integrationLine).toContain(
      'Claude (`subagent_claude_code`), Codex (`subagent_codex`), Subagent (`subagent`)',
    )
    expect(block.split('\n').find((line) => line.includes('**Spec review**'))).toContain(
      'preferred Codex (`subagent_codex`)',
    )
  })

  it('keeps the block within 2,048 UTF-8 bytes for all 27 preference combinations', () => {
    for (const spec of REVIEWER_IDS) {
      for (const lane of REVIEWER_IDS) {
        for (const integration of REVIEWER_IDS) {
          const block = formatReviewerRouting({ spec, lane, integration })
          expect(Buffer.byteLength(block, 'utf8')).toBeLessThanOrEqual(2048)
          expect(block).not.toContain('\r')
        }
      }
    }
  })

  it('lists the new host modules in the published package files', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files: string[]
    }
    for (const file of [
      'lib/config.js',
      'lib/config.d.ts',
      'lib/reviewers.js',
      'lib/reviewers.d.ts',
    ]) {
      expect(manifest.files).toContain(file)
    }
  })
})
