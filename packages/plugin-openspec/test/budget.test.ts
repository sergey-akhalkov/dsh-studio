import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The change-delegation rule is paid on every model step of every session, so
 * its size is a hard budget rather than a preference. A token is estimated as
 * one quarter of the UTF-8 byte count, the same metric the documentation uses.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const assetPath = join(packageDir, 'assets', 'guidance', 'change-delegation.md')
const asset = readFileSync(assetPath, 'utf8')
const bytes = Buffer.byteLength(asset, 'utf8')
const estimatedTokens = bytes / 4

const BUDGET_TOKENS = 400
const MAX_BYTES = BUDGET_TOKENS * 4

describe('always-on change-delegation rule budget', () => {
  it('stays inside the documented 400 estimated-token budget', () => {
    expect(
      estimatedTokens,
      `assets/guidance/change-delegation.md is ${bytes} bytes (~${Math.round(estimatedTokens)} estimated tokens), over the ${BUDGET_TOKENS}-token budget`,
    ).toBeLessThanOrEqual(BUDGET_TOKENS)
    expect(bytes).toBeLessThanOrEqual(MAX_BYTES)
  })

  it('covers the scope, redaction, prompt, authorship, fallback, and review contracts', () => {
    const text = asset.replace(/\s+/gu, ' ')
    expect(text).toContain('OpenSpec change work')
    expect(text).toContain('implementing the tasks is not delegated')
    expect(text).toContain('The model is the Codex route')
    expect(text).toContain('configured model')
    expect(text).toContain('Redact credentials, tokens, keys,')
    expect(text).toContain('synthetic marker')
    expect(text).toContain('name the redacted value to the user')
    expect(text).toContain('verbatim in its own language')
    expect(text).toContain('Start `codex_subagent` with four parts')
    expect(text).toContain('facts-only pack')
    expect(text).toContain('chat answer for research')
    expect(text).toContain('OpenSpec path and format')
    expect(text).toContain('read-only boundary')
    expect(text).toContain('Add no analysis,')
    expect(text).toContain('Write the returned text verbatim')
    expect(text).toContain('strict validation rejects')
    expect(text).toContain('is not signed in')
    expect(text).toContain('unknown model')
    expect(text).toContain('limit or timeout')
    expect(text).toContain('no usable answer')
    expect(text).toContain('propose a design preserving')
    expect(text).toContain('never attribute it to Codex')
    expect(text).toContain('Reviews stay on `workflows`')
    expect(text).toContain('never self-review or write a PASS')
    expect(text).toContain('retryable reviewer failure')
    expect(text).toContain('terminal ERROR')
    expect(text).toContain('leaves the change unapproved')
    expect(text).toContain('not retried on the fallback')
    expect(text).toContain('unavailable reviewer chain stops with a report')
    expect(text).toContain('stop change delegation')
    expect(text).toContain('normal mode')
  })

  it('names no model and uses LF line endings', () => {
    expect(asset).not.toMatch(/gpt-|deepseek-|claude-/u)
    expect(asset).not.toContain('\r')
  })
})
