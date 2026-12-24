import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localRecordError } from '../src/host/projection.ts'
import {
  FINDING_CLASSES,
  type FindingClass,
  normalizeFindingClass,
  parseReviewVerdict,
  type ReviewRecord,
  renderReviewPrompt,
  writeLocalReviewRecord,
} from '../src/host/review.ts'
import {
  conformanceRowsError,
  deriveExpectedConformance,
  deriveExpectedConformanceFromSpec,
  integrationConformanceLedgerDetail,
  isSafeConformanceId,
  normalizeConformanceKey,
  readExpectedConformance,
} from '../src/host/spec-conformance.ts'
import {
  normalizeFindingClass as normalizeSharedFindingClass,
  FINDING_CLASSES as SHARED_FINDING_CLASSES,
} from '../src/shared/approval.ts'

const TEMP_DIRECTORIES: string[] = []
const DIGEST = 'a'.repeat(64)

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }),
    ),
  )
})

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-conformance-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function fenced(value: unknown): string {
  return `Review complete.\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n`
}

const FULL_SPEC = [
  '# workflows Specification',
  '',
  '## Purpose',
  'Describe behavior.',
  '',
  '### Requirement: Alpha  Feature',
  'The system SHALL do alpha.',
  '',
  '#### Scenario: Shared name',
  '- **WHEN** one condition holds',
  '- **THEN** one result follows',
  '',
  '#### Scenario: Other Scenario',
  'Text.',
  '',
  '### Requirement: Beta Feature',
  'The system SHALL do beta.',
  '',
  '#### Scenario: Shared Name',
  '- **WHEN** another condition holds',
  '- **THEN** another result follows',
  '',
].join('\n')

const DELTA_SPEC = [
  '# workflows',
  '',
  '## ADDED Requirements',
  '',
  '### Requirement: Added One',
  'Text.',
  '',
  '#### Scenario: Added Scenario',
  'Text.',
  '',
  '## MODIFIED Requirements',
  '',
  '### Requirement: Modified One',
  'Text.',
  '',
  '#### Scenario: Modified Scenario',
  'Text.',
  '',
].join('\n')

describe('expected conformance ID derivation', () => {
  it('derives one row per requirement and scenario from a full spec', () => {
    const derived = deriveExpectedConformanceFromSpec('workflows', FULL_SPEC)
    expect(derived.ok).toBe(true)
    if (!derived.ok) return
    const ids = derived.expected.ids
    expect(ids).toHaveLength(5)
    expect(ids).toEqual([
      'workflows::alpha feature',
      'workflows::alpha feature::shared name',
      'workflows::alpha feature::other scenario',
      'workflows::beta feature',
      'workflows::beta feature::shared name',
    ])
    expect(derived.expected.rows[0]).toMatchObject({
      kind: 'requirement',
      capability: 'workflows',
      requirement: 'alpha feature',
    })
    expect(derived.expected.rows[1]).toMatchObject({
      kind: 'scenario',
      capability: 'workflows',
      requirement: 'alpha feature',
      scenario: 'shared name',
    })
  })

  it('derives rows from a delta spec across ADDED and MODIFIED sections', () => {
    const derived = deriveExpectedConformance([{ capability: 'workflows', markdown: DELTA_SPEC }])
    expect(derived.ok).toBe(true)
    if (!derived.ok) return
    expect(derived.expected.ids).toEqual([
      'workflows::added one',
      'workflows::added one::added scenario',
      'workflows::modified one',
      'workflows::modified one::modified scenario',
    ])
  })

  it('normalizes a leading UTF-8 BOM before delta section recognition and fails closed on a missing row', () => {
    const plain = deriveExpectedConformanceFromSpec('workflows', DELTA_SPEC)
    const withBom = deriveExpectedConformanceFromSpec('workflows', `\uFEFF${DELTA_SPEC}`)
    expect(plain.ok).toBe(true)
    expect(withBom).toEqual(plain)
    if (!plain.ok || !withBom.ok) return
    expect(new Set(withBom.expected.ids)).toEqual(new Set(plain.expected.ids))
    expect(withBom.expected.ids).toContain('workflows::added one')
    expect(withBom.expected.ids).toContain('workflows::modified one')

    const missingAddedRequirement = withBom.expected.ids.slice(1).map((id) => ({
      id,
      status: 'met' as const,
      evidence: 'implementation and test evidence',
    }))
    const verdict = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: missingAddedRequirement,
      }),
      DIGEST,
      undefined,
      withBom.expected.ids,
    )
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.error).toContain('omits expected conformance ID')

    const detail = integrationConformanceLedgerDetail(
      baseLedgerRecord({ conformance: missingAddedRequirement }),
      withBom.expected,
    )
    expect(detail).toContain('missing workflows::added one')
    expect(detail).toContain('does not match the current expected IDs')
  })

  it('keeps identical scenario names under different requirements distinct', () => {
    const derived = deriveExpectedConformanceFromSpec('workflows', FULL_SPEC)
    expect(derived.ok).toBe(true)
    if (!derived.ok) return
    const shared = derived.expected.rows.filter((row) => row.scenario === 'shared name')
    expect(shared).toHaveLength(2)
    expect(new Set(shared.map((row) => row.id)).size).toBe(2)
    expect(shared.map((row) => row.id)).toEqual([
      'workflows::alpha feature::shared name',
      'workflows::beta feature::shared name',
    ])
  })

  it('fails closed on duplicate full requirement or scenario keys', () => {
    const duplicateRequirement = [
      '### Requirement: Same Requirement',
      'Text.',
      '',
      '### Requirement: same   requirement',
      'Text.',
      '',
    ].join('\n')
    const requirementResult = deriveExpectedConformanceFromSpec('workflows', duplicateRequirement)
    expect(requirementResult).toMatchObject({
      ok: false,
      error: expect.stringContaining('duplicate conformance ID'),
    })

    const duplicateScenario = [
      '### Requirement: One',
      'Text.',
      '',
      '#### Scenario: Same Scenario',
      'Text.',
      '',
      '#### Scenario: same   scenario',
      'Text.',
      '',
    ].join('\n')
    const scenarioResult = deriveExpectedConformanceFromSpec('workflows', duplicateScenario)
    expect(scenarioResult).toMatchObject({
      ok: false,
      error: expect.stringContaining('duplicate conformance ID'),
    })
  })

  it('fails closed on unparseable required headings', () => {
    expect(
      deriveExpectedConformanceFromSpec('workflows', '### Requirement:\nText.\n'),
    ).toMatchObject({ ok: false })
    expect(
      deriveExpectedConformanceFromSpec(
        'workflows',
        '### Requirement: One\nText.\n\n#### Scenario:\nText.\n',
      ),
    ).toMatchObject({ ok: false })
    expect(
      deriveExpectedConformanceFromSpec('workflows', '#### Scenario: Orphan\nText.\n'),
    ).toMatchObject({ ok: false })
    expect(
      deriveExpectedConformanceFromSpec('workflows', '### Requirements: Not A Heading\n'),
    ).toMatchObject({ ok: true })
  })

  it('handles spec-less inputs and skip_specs without rows', async () => {
    expect(deriveExpectedConformance([])).toEqual({
      ok: true,
      expected: { rows: [], ids: [] },
    })
    expect(deriveExpectedConformanceFromSpec('workflows', '# Spec\n\nNo requirements.\n')).toEqual({
      ok: true,
      expected: { rows: [], ids: [] },
    })
    const root = await tempDir()
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(join(changeDir, 'specs', 'workflows'), { recursive: true })
    await writeFile(join(changeDir, 'specs', 'workflows', 'spec.md'), FULL_SPEC, 'utf8')
    expect(await readExpectedConformance(changeDir, { skipSpecs: true })).toEqual({
      ok: true,
      expected: { rows: [], ids: [] },
    })
    const withoutSpecs = join(root, 'openspec', 'changes', 'empty')
    await mkdir(withoutSpecs, { recursive: true })
    expect(await readExpectedConformance(withoutSpecs)).toEqual({
      ok: true,
      expected: { rows: [], ids: [] },
    })
    const read = await readExpectedConformance(changeDir)
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.expected.ids).toHaveLength(5)
  })

  it('fails closed when the delta spec directory is unreadable or not a directory', async () => {
    const root = await tempDir()
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'specs'), 'not a directory', 'utf8')
    const result = await readExpectedConformance(changeDir)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('not a readable directory')
  })

  it('normalizes heading keys by whitespace, case, and trimming', () => {
    expect(normalizeConformanceKey('  Foo   Bar  ')).toBe('foo bar')
  })

  it('accepts a comment before the first requirement and keeps composite keys distinct', () => {
    const commented = [
      '## ADDED Requirements',
      '',
      '<!-- Test coverage -->',
      '',
      '### Requirement: Alpha',
      'Text.',
      '',
      '#### Scenario: One',
      'Text.',
      '',
    ].join('\n')
    const accepted = deriveExpectedConformanceFromSpec('workflows', commented)
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.expected.ids).toEqual(['workflows::alpha', 'workflows::alpha::one'])
    }

    const first = deriveExpectedConformanceFromSpec('API', '### Requirement: Start::Ready\nText.\n')
    const second = deriveExpectedConformanceFromSpec(
      'API::Start',
      '### Requirement: Ready\nText.\n',
    )
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (first.ok && second.ok) {
      expect(first.expected.ids[0]).not.toBe(second.expected.ids[0])
    }
    expect(
      deriveExpectedConformanceFromSpec(
        'API',
        '### Requirement: Start::Ready\nText.\n### Requirement: start::ready\nText.\n',
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining('duplicate conformance ID') })
  })

  it('redacts sensitive heading values in stable IDs while keeping distinct keys distinct', () => {
    const spec = [
      '### Requirement: Reject token=alpha-secret',
      'Text.',
      '',
      '#### Scenario: Deny password=beta-secret',
      'Text.',
      '',
    ].join('\n')
    const derived = deriveExpectedConformanceFromSpec('workflows', spec)
    expect(derived.ok).toBe(true)
    if (!derived.ok) return
    for (const id of derived.expected.ids) {
      expect(id).toContain('[secret]')
      expect(id).not.toContain('alpha-secret')
      expect(id).not.toContain('beta-secret')
      expect(isSafeConformanceId(id)).toBe(true)
    }
    const variant = deriveExpectedConformanceFromSpec(
      'workflows',
      spec.replace('token=alpha-secret', 'token=gamma-secret'),
    )
    expect(variant.ok).toBe(true)
    if (variant.ok) {
      expect(variant.expected.ids[0]).not.toBe(derived.expected.ids[0])
      expect(variant.expected.ids[0]).not.toContain('gamma-secret')
    }
    // A replay or record carrying the raw secret value in an ID is unsafe.
    expect(isSafeConformanceId('workflows::reject token=alpha-secret')).toBe(false)
    expect(
      localRecordError(
        baseLedgerRecord({
          conformance: [
            { id: 'workflows::reject token=alpha-secret', status: 'met', evidence: 'evidence' },
          ],
        }),
      ),
    ).toContain('sensitive')
    const prompt = renderReviewPrompt({
      instruction: 'review-integration',
      rule: 'integration-review',
      change: 'auth',
      scope: 'whole',
      phase: 'integration',
      digest: DIGEST,
      snapshot: true,
      conformance: {
        expected: derived.expected.ids,
        prior: [
          {
            id: derived.expected.ids[0] ?? '',
            status: 'met',
            evidence: 'token=delta-secret implementation; test',
          },
        ],
      },
    })
    expect(prompt).not.toContain('alpha-secret')
    expect(prompt).not.toContain('delta-secret')
    expect(prompt).toContain('[secret]')
  })

  it('keeps composite IDs with sensitive-looking components through prompt and verdict', () => {
    const spec = [
      '### Requirement: Managed change merge authorization',
      'Text.',
      '',
      '#### Scenario: auth::restore session::restart',
      'Text.',
      '',
    ].join('\n')
    const derived = deriveExpectedConformanceFromSpec('session-responsiveness', spec)
    expect(derived.ok).toBe(true)
    if (!derived.ok) return
    const requirementId = 'session-responsiveness::managed change merge authorization'
    const scenarioId = `${requirementId}::auth%3a%3arestore session%3a%3arestart`
    expect(derived.expected.ids).toEqual([requirementId, scenarioId])
    for (const id of derived.expected.ids) expect(isSafeConformanceId(id)).toBe(true)
    expect(isSafeConformanceId('auth::restore session::restart')).toBe(true)
    expect(isSafeConformanceId('workflows::token:alpha-secret')).toBe(false)
    expect(isSafeConformanceId('workflows::authorization: Bearer alpha-secret')).toBe(false)

    const prompt = renderReviewPrompt({
      instruction: 'review-integration',
      rule: 'integration-review',
      change: 'auth',
      scope: 'whole',
      phase: 'integration',
      digest: DIGEST,
      snapshot: true,
      conformance: {
        expected: derived.expected.ids,
        prior: [
          { id: 'auth::restore session::restart', status: 'met', evidence: 'implementation; test' },
        ],
      },
    })
    expect(prompt).toContain(`- ${requirementId}`)
    expect(prompt).toContain(`- ${scenarioId}`)
    expect(prompt).toContain('- auth::restore session::restart [met] implementation; test')
    expect(prompt).not.toContain('[secret]')

    const verdict = fenced({
      digest: DIGEST,
      verdict: 'PASS',
      findings: [],
      conformance: [
        {
          id: requirementId,
          status: 'met',
          evidence: 'src/merge.ts implements authorization; test/merge.test.ts passes',
        },
        {
          id: scenarioId,
          status: 'met',
          evidence: 'src/session.ts restores the session; test/session.test.ts passes',
        },
      ],
    })
    const parsed = parseReviewVerdict(verdict, DIGEST, undefined, derived.expected.ids)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.conformance?.map((row) => row.id)).toEqual(derived.expected.ids)
    const secret = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: [
          {
            id: requirementId,
            status: 'met',
            evidence: 'src/merge.ts implements authorization; test/merge.test.ts passes',
          },
          {
            id: `${requirementId}::token:alpha-secret`,
            status: 'met',
            evidence: 'implementation; test',
          },
        ],
      }),
      DIGEST,
      undefined,
      derived.expected.ids,
    )
    expect(secret.ok).toBe(false)
    if (!secret.ok) expect(secret.error).toContain('sensitive')
  })
})

function baseLedgerRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rule: 'integration-review',
    change: 'auth',
    phase: 'integration',
    scope: 'whole',
    digest: DIGEST,
    verdict: 'PASS',
    findings: [],
    target: { provider: 'codex-subagent' },
    time: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('integration conformance verdict validation', () => {
  const EXPECTED = ['workflows::alpha', 'workflows::alpha::one'] as const
  const allMet = (): Array<Record<string, unknown>> => [
    {
      id: 'workflows::alpha',
      status: 'met',
      evidence: 'src/alpha.ts implements it; pnpm exec vitest run test/alpha.test.ts passes',
    },
    {
      id: 'workflows::alpha::one',
      status: 'met',
      evidence: 'src/alpha.ts scenario; test/alpha.test.ts covers it',
    },
  ]

  it('accepts a complete all-met ledger on PASS', () => {
    const parsed = parseReviewVerdict(
      fenced({ digest: DIGEST, verdict: 'PASS', findings: [], conformance: allMet() }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.verdict).toBe('PASS')
      expect(parsed.conformance).toHaveLength(2)
    }
  })

  it('rejects missing, duplicate, unknown, evidence-free, and invalid-status rows', () => {
    const run = (conformance: unknown): ReturnType<typeof parseReviewVerdict> =>
      parseReviewVerdict(
        fenced({ digest: DIGEST, verdict: 'PASS', findings: [], conformance }),
        DIGEST,
        undefined,
        EXPECTED,
      )
    const missing = run(allMet().slice(0, 1))
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('omits expected conformance ID')
    expect(run([...allMet(), allMet()[0]]).ok).toBe(false)
    const unknown = run([
      ...allMet(),
      { id: 'workflows::unknown', status: 'met', evidence: 'evidence' },
    ])
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error).toContain('unknown conformance ID')
    const evidenceFree = run([{ ...allMet()[0], evidence: '   ' }, allMet()[1]])
    expect(evidenceFree.ok).toBe(false)
    if (!evidenceFree.ok)
      expect(evidenceFree.error).toContain('evidence must be a non-empty string')
    expect(run([{ ...allMet()[0], status: 'partial' }, allMet()[1]]).ok).toBe(false)
    expect(
      parseReviewVerdict(
        fenced({ digest: DIGEST, verdict: 'PASS', findings: [] }),
        DIGEST,
        undefined,
        EXPECTED,
      ).ok,
    ).toBe(false)
  })

  it('requires the conformance list for a spec-less expected empty set', () => {
    expect(
      parseReviewVerdict(
        fenced({ digest: DIGEST, verdict: 'PASS', findings: [], conformance: [] }),
        DIGEST,
        undefined,
        [],
      ).ok,
    ).toBe(true)
    expect(
      parseReviewVerdict(
        fenced({ digest: DIGEST, verdict: 'PASS', findings: [] }),
        DIGEST,
        undefined,
        [],
      ).ok,
    ).toBe(false)
    expect(
      parseReviewVerdict(
        fenced({
          digest: DIGEST,
          verdict: 'PASS',
          findings: [],
          conformance: [{ id: 'unexpected', status: 'met', evidence: 'evidence' }],
        }),
        DIGEST,
        undefined,
        [],
      ).ok,
    ).toBe(false)
  })

  it('rejects PASS with a gap and validates gap-to-finding links', () => {
    const gapRows = [
      allMet()[0],
      { id: 'workflows::alpha::one', status: 'gap', evidence: 'scenario backed by failing probe' },
    ]
    const passWithGap = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: gapRows,
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(passWithGap.ok).toBe(false)

    const linkedFinding = {
      severity: 'P1',
      class: 'spec-conformance',
      title: 'Scenario missing',
      evidence: 'src/alpha.ts skips the scenario; probe reproduces it',
      fix: 'implement the scenario',
      conformanceId: 'workflows::alpha::one',
    }
    const valid = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        findings: [linkedFinding],
        conformance: gapRows,
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.verdict).toBe('FINDINGS')
      expect(valid.findings[0]?.conformanceId).toBe('workflows::alpha::one')
    }

    const noLink = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        findings: [testFinding()],
        conformance: gapRows,
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(noLink.ok).toBe(false)
    if (!noLink.ok) expect(noLink.error).toContain('no linked finding')

    const duplicateLink = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        findings: [linkedFinding, { ...linkedFinding, title: 'Duplicate' }],
        conformance: gapRows,
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(duplicateLink.ok).toBe(false)

    const metLink = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        findings: [{ ...linkedFinding, conformanceId: 'workflows::alpha' }],
        conformance: allMet(),
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(metLink.ok).toBe(false)
    if (!metLink.ok) expect(metLink.error).toContain('not a gap conformance row')
  })

  it('blocks a P1 conformance finding on PASS and permits an ordinary P1 on PASS', () => {
    const conformanceFinding = {
      severity: 'P1',
      class: 'spec-conformance',
      title: 'Proposal goal contradicted',
      evidence: 'src/alpha.ts contradicts the approved proposal goal',
      fix: 'repair the behavior',
    }
    const blocked = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [conformanceFinding],
        conformance: allMet(),
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error).toContain('spec-conformance')

    const findings = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        findings: [conformanceFinding],
        conformance: allMet(),
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(findings.ok).toBe(true)
    if (findings.ok) expect(findings.verdict).toBe('FINDINGS')

    const ordinary = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'Ordinary observation',
            evidence: 'evidence outside approved guarantees',
            fix: 'defer it',
          },
        ],
        conformance: allMet(),
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(ordinary.ok).toBe(true)
    if (ordinary.ok) expect(ordinary.verdict).toBe('PASS')
  })

  it('rejects overlong evidence before truncation, accepts the bound, and sanitizes secrets', () => {
    const overlong = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: [
          { id: 'workflows::alpha', status: 'met', evidence: 'x'.repeat(2001) },
          allMet()[1],
        ],
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(overlong.ok).toBe(false)
    if (!overlong.ok) expect(overlong.error).toContain('2000')
    const boundary = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: [
          { id: 'workflows::alpha', status: 'met', evidence: 'x'.repeat(2000) },
          allMet()[1],
        ],
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(boundary.ok).toBe(true)
    const secret = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: [
          {
            id: 'workflows::alpha',
            status: 'met',
            evidence: 'token=supersecret src/alpha.ts; test/alpha.test.ts passes',
          },
          allMet()[1],
        ],
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(secret.ok).toBe(true)
    if (secret.ok) {
      const evidence = secret.conformance?.[0]?.evidence ?? ''
      expect(evidence).toContain('[secret]')
      expect(evidence).not.toContain('supersecret')
    }
    expect(
      localRecordError(
        baseLedgerRecord({
          conformance: [{ id: 'workflows::alpha', status: 'met', evidence: 'x'.repeat(2001) }],
        }),
      ),
    ).toContain('2000')
    expect(
      localRecordError(
        baseLedgerRecord({
          findings: [{ ...testFinding(), evidence: 'x'.repeat(2001) }],
        }),
      ),
    ).toContain('2000')
  })

  it('redacts bearer credentials before storing evidence and replaying it to the reviewer', async () => {
    const credential = 'synthetic-review-credential'
    const evidence = `src/auth.ts + auth.test.ts; Bearer ${credential}`
    const otherRow = {
      id: 'workflows::alpha::one',
      status: 'met' as const,
      evidence: 'src/alpha.ts scenario; test/alpha.test.ts covers it',
    }
    const parsed = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        conformance: [{ id: 'workflows::alpha', status: 'met', evidence }, otherRow],
      }),
      DIGEST,
      undefined,
      EXPECTED,
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.verdict).toBe('PASS')
    const storedEvidence = parsed.conformance?.[0]?.evidence ?? ''
    expect(storedEvidence).not.toContain(credential)
    expect(storedEvidence).toContain('src/auth.ts + auth.test.ts')
    expect(storedEvidence).toContain('Bearer [REDACTED]')

    const root = await tempDir()
    const record: ReviewRecord = {
      definition: 'integration-review',
      rule: 'integration-review',
      change: 'auth',
      phase: 'integration',
      scope: 'whole',
      digest: DIGEST,
      verdict: 'PASS',
      findings: [],
      conformance: parsed.conformance,
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: '2026-12-01T00:00:00.000Z',
    }
    const written = await writeLocalReviewRecord(root, record)
    expect(written.ok).toBe(true)
    if (!written.ok) return
    const raw = await readFile(join(root, written.path), 'utf8')
    expect(raw).not.toContain(credential)
    expect(raw).toContain('src/auth.ts + auth.test.ts')
    expect(localRecordError(JSON.parse(raw) as Record<string, unknown>)).toBeUndefined()

    const prompt = renderReviewPrompt({
      instruction: 'review-integration',
      rule: 'integration-review',
      change: 'auth',
      scope: 'whole',
      phase: 'integration',
      digest: DIGEST,
      snapshot: true,
      conformance: {
        expected: EXPECTED,
        prior: [{ id: 'workflows::alpha', status: 'met', evidence }, otherRow],
      },
    })
    expect(prompt).not.toContain(credential)
    expect(prompt).toContain('src/auth.ts + auth.test.ts')
    expect(prompt).toContain('Bearer [REDACTED]')
  })

  it('keeps an open prior conformance P1 blocking while an ordinary open P1 permits PASS', () => {
    const priorFinding = (findingClass: FindingClass) => ({
      id: 'f1',
      severity: 'P1',
      class: findingClass,
      title: 'Prior observation',
      evidence: 'recorded in the prior round',
      fix: 'repair it',
      previousId: 'f1',
    })
    const passWithOpen = (findingClass: FindingClass) =>
      parseReviewVerdict(
        fenced({
          digest: DIGEST,
          verdict: 'PASS',
          previous: [{ id: 'f1', status: 'open', severity: 'P1' }],
          findings: [priorFinding(findingClass)],
          conformance: allMet(),
        }),
        DIGEST,
        [{ id: 'f1', severity: 'P1', class: findingClass }],
        EXPECTED,
      )
    const blocked = passWithOpen('spec-conformance')
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error).toContain('blocking conformance gap')
    const ordinary = passWithOpen('missing-test')
    expect(ordinary.ok).toBe(true)
    if (ordinary.ok) expect(ordinary.verdict).toBe('PASS')
  })

  it('keeps the blocking conformance link and class through intermediate FINDINGS', () => {
    const gapFinding = {
      severity: 'P1',
      class: 'missing-test',
      title: 'Gap linked through conformanceId',
      evidence: 'the scenario fails',
      fix: 'repair it',
      previousId: 'f1',
      conformanceId: 'workflows::alpha::one',
    }
    const prior = [
      {
        id: 'f1',
        severity: 'P1' as const,
        class: 'missing-test' as const,
        conformanceId: 'workflows::alpha::one',
      },
    ]
    // Any round that drops the gap link for an open confirmation is invalid.
    const dropped = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        previous: [{ id: 'f1', status: 'open', severity: 'P1' }],
        findings: [
          { ...gapFinding, conformanceId: undefined },
          { ...testFinding({ severity: 'P0', previousId: undefined }) },
        ],
        conformance: [
          {
            id: 'workflows::alpha',
            status: 'met',
            evidence: 'src/alpha.ts and test/alpha.test.ts',
          },
          { id: 'workflows::alpha::one', status: 'gap', evidence: 'the scenario fails' },
        ],
      }),
      DIGEST,
      prior,
      EXPECTED,
    )
    expect(dropped.ok).toBe(false)
    if (!dropped.ok) expect(dropped.error).toContain('conformanceId')
    const kept = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        previous: [{ id: 'f1', status: 'open', severity: 'P1' }],
        findings: [gapFinding],
        conformance: [
          {
            id: 'workflows::alpha',
            status: 'met',
            evidence: 'src/alpha.ts and test/alpha.test.ts',
          },
          { id: 'workflows::alpha::one', status: 'gap', evidence: 'the scenario fails' },
        ],
      }),
      DIGEST,
      prior,
      EXPECTED,
    )
    expect(kept.ok).toBe(true)
    // A later PASS cannot close that link by dropping conformanceId or changing class.
    const pass = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        previous: [{ id: 'f1', status: 'open', severity: 'P1' }],
        findings: [{ ...gapFinding, conformanceId: undefined }],
        conformance: allMet(),
      }),
      DIGEST,
      prior,
      EXPECTED,
    )
    expect(pass.ok).toBe(false)
    if (!pass.ok) expect(pass.error).toContain('blocking conformance')
    const classChanged = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        previous: [{ id: 'f1', status: 'open', severity: 'P1' }],
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'Proposal contradiction downgraded',
            evidence: 'evidence',
            fix: 'repair',
            previousId: 'f1',
          },
        ],
        conformance: allMet(),
      }),
      DIGEST,
      [{ id: 'f1', severity: 'P1', class: 'spec-conformance' }],
      EXPECTED,
    )
    expect(classChanged.ok).toBe(false)
  })

  it('normalizes an unknown or missing class while a linked conformance gap stays open', () => {
    const gapRow = { id: 'workflows::alpha::one', status: 'gap', evidence: 'the scenario fails' }
    const rows = [allMet()[0], gapRow]
    const gapFinding = (findingClass: string | undefined, extra: Record<string, unknown>) => ({
      severity: 'P1',
      ...(findingClass === undefined ? {} : { class: findingClass }),
      title: 'Scenario gap',
      evidence: 'the scenario fails',
      fix: 'repair it',
      conformanceId: 'workflows::alpha::one',
      ...extra,
    })
    for (const findingClass of ['unrecognized', undefined]) {
      const full = parseReviewVerdict(
        fenced({
          digest: DIGEST,
          verdict: 'FINDINGS',
          findings: [gapFinding(findingClass, {})],
          conformance: rows,
        }),
        DIGEST,
        undefined,
        EXPECTED,
      )
      expect(full.ok).toBe(true)
      if (full.ok) expect(full.findings[0]?.class).toBe('other')
      const focused = parseReviewVerdict(
        fenced({
          digest: DIGEST,
          verdict: 'FINDINGS',
          previous: [{ id: 'f1', status: 'open', severity: 'P1' }],
          findings: [gapFinding(findingClass, { previousId: 'f1' })],
          conformance: rows,
        }),
        DIGEST,
        [
          {
            id: 'f1',
            severity: 'P1',
            class: 'spec-conformance',
            conformanceId: 'workflows::alpha::one',
          },
        ],
        EXPECTED,
      )
      expect(focused.ok).toBe(true)
      if (focused.ok) {
        expect(focused.verdict).toBe('FINDINGS')
        expect(focused.findings[0]).toMatchObject({
          class: 'other',
          previousId: 'f1',
          conformanceId: 'workflows::alpha::one',
        })
      }
    }
  })
})

function testFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    severity: 'P1',
    class: 'missing-test',
    title: 'Observation',
    evidence: 'evidence',
    fix: 'fix',
    ...overrides,
  }
}

describe('conformance record schema validation', () => {
  const validRows = [
    { id: 'workflows::alpha', status: 'met', evidence: 'src/alpha.ts and test/alpha.test.ts' },
  ]

  it('accepts a valid record with a complete ledger and still reads legacy records', () => {
    expect(localRecordError(baseLedgerRecord({ conformance: validRows }))).toBeUndefined()
    expect(localRecordError(baseLedgerRecord())).toBeUndefined()
  })

  it('rejects malformed, duplicate, gap-carrying PASS, and unlinked conformance records', () => {
    expect(conformanceRowsError('not a list')).toContain('must be a list')
    expect(
      conformanceRowsError([
        { id: 'a', status: 'met', evidence: 'e' },
        { id: 'a', status: 'met', evidence: 'e' },
      ]),
    ).toContain('repeats id')
    expect(
      localRecordError(
        baseLedgerRecord({ conformance: [{ id: 'a', status: 'met', evidence: '' }] }),
      ),
    ).toBeDefined()
    expect(
      localRecordError(
        baseLedgerRecord({
          conformance: [{ id: 'a', status: 'gap', evidence: 'gap evidence' }],
        }),
      ),
    ).toContain('PASS')
    expect(
      localRecordError(
        baseLedgerRecord({
          verdict: 'FINDINGS',
          findings: [testFinding()],
          conformance: [{ id: 'a', status: 'gap', evidence: 'gap evidence' }],
        }),
      ),
    ).toContain('no linked finding')
    expect(
      localRecordError(
        baseLedgerRecord({
          findings: [
            {
              ...testFinding(),
              severity: 'P1',
              class: 'spec-conformance',
              conformanceId: 'a',
            },
          ],
          conformance: validRows,
        }),
      ),
    ).toContain('PASS')
    expect(
      localRecordError(
        baseLedgerRecord({
          findings: [{ ...testFinding(), conformanceId: '' }],
        }),
      ),
    ).toContain('findings')
  })
})

describe('finding class vocabulary', () => {
  it('includes spec-conformance and still normalizes unknown classes to other', () => {
    expect(FINDING_CLASSES).toContain('spec-conformance')
    expect(SHARED_FINDING_CLASSES).toContain('spec-conformance')
    expect(normalizeFindingClass('spec-conformance')).toBe('spec-conformance')
    expect(normalizeSharedFindingClass('spec-conformance')).toBe('spec-conformance')
    expect(normalizeFindingClass('made-up')).toBe('other')
    expect(normalizeSharedFindingClass('made-up')).toBe('other')
  })
})
