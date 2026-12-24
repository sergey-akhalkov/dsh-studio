import { describe, expect, it } from 'vitest'
import type { ReleaseWindowPlan } from '../src/host/release.ts'
import {
  compareUrl,
  issueUrl,
  listedCommits,
  releaseEvidence,
  releaseNotesPath,
  renderReleaseNotes,
  validateReleaseNotes,
  validateReleaseNotesDocument,
} from '../src/host/release-notes.ts'

const TAG_COMMIT = 'a1'.repeat(20)
const HEAD = 'b2'.repeat(20)
const DIRECT = 'c3'.repeat(20)
const ORDINARY = 'd4'.repeat(20)
const AUTOMATION = 'e5'.repeat(20)
const REPOSITORY = 'sergey-akhalkov/dsh-studio'

function planFixture(overrides: Partial<ReleaseWindowPlan> = {}): ReleaseWindowPlan {
  return {
    decision: 'planned',
    reason: 'the window carries changes',
    classification: 'maintenance',
    head: HEAD,
    baseline: { tag: 'v6.1.0', commit: TAG_COMMIT, version: '6.1.0' },
    commits: [
      { sha: AUTOMATION, subject: 'Implement alpha', path: 'automation' },
      { sha: ORDINARY, subject: 'An ordinary pull request', path: 'pull-request' },
      { sha: DIRECT, subject: 'docs: describe the release', path: 'direct' },
    ],
    pullRequests: [
      { number: 41, title: 'An ordinary pull request', automation: false },
      { number: 42, title: 'Implement alpha', automation: true, change: 'alpha' },
    ],
    changes: [
      {
        name: 'alpha',
        directory: 'openspec/changes/archive/2026-11-24-alpha',
        issues: [7],
        summary: 'Preserve column order in exported CSV files.',
      },
    ],
    changedFiles: ['docs/releasing.md', 'scripts/release-window.ts'],
    filesTruncated: false,
    issues: [7, 8],
    excludedIssues: [],
    blockers: [],
    deferred: false,
    bump: 'patch',
    version: '6.1.1',
    ...overrides,
  }
}

function evidenceFixture(
  overrides: Partial<ReleaseWindowPlan> = {},
): ReturnType<typeof releaseEvidence> {
  return releaseEvidence(planFixture(overrides), REPOSITORY)
}

describe('release evidence', () => {
  it('carries every contribution path of the planned window', () => {
    const evidence = evidenceFixture()
    expect(evidence.version).toBe('6.1.1')
    expect(evidence.baseline).toEqual({ tag: 'v6.1.0', commit: TAG_COMMIT, version: '6.1.0' })
    expect(evidence.commits.map((commit) => commit.path)).toEqual([
      'automation',
      'pull-request',
      'direct',
    ])
    expect(evidence.pullRequests.map((pullRequest) => pullRequest.number)).toEqual([41, 42])
    expect(evidence.changes).toEqual([
      {
        name: 'alpha',
        directory: 'openspec/changes/archive/2026-11-24-alpha',
        issues: [7],
        summary: 'Preserve column order in exported CSV files.',
      },
    ])
    expect(evidence.changedFiles).toEqual(['docs/releasing.md', 'scripts/release-window.ts'])
    expect(evidence.issues).toEqual([7, 8])
  })

  it('refuses evidence from a release that is not planned', () => {
    expect(() =>
      releaseEvidence(planFixture({ decision: 'blocked', version: undefined }), REPOSITORY),
    ).toThrow(/only a planned release/)
    expect(() => releaseEvidence(planFixture(), 'not a repository')).toThrow(/owner\/name/)
  })
})

describe('release notes', () => {
  it('renders deterministic notes with verified issue and comparison links', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.\n\nIt fixes the closeout.')
    expect(renderReleaseNotes(evidence, 'A patch release.\n\nIt fixes the closeout.')).toBe(notes)
    expect(notes.startsWith('# dsh-studio 6.1.1\n')).toBe(true)
    expect(notes).toContain('A patch release.')
    expect(notes).toContain(`[#7](${issueUrl(REPOSITORY, 7)})`)
    expect(notes).toContain(`[#8](${issueUrl(REPOSITORY, 8)})`)
    expect(notes).toContain('openspec/changes/archive/2026-11-24-alpha')
    expect(notes).toContain('- #41 An ordinary pull request')
    expect(notes).toContain(`- \`${DIRECT.slice(0, 12)}\` docs: describe the release`)
    expect(notes).toContain(compareUrl(REPOSITORY, 'v6.1.0', HEAD))
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
  })

  it('requires a meaningful English summary after the draft is cleaned', () => {
    const evidence = evidenceFixture()
    expect(validateReleaseNotes(renderReleaseNotes(evidence, ''), evidence)).toContain(
      'the notes omit a meaningful English summary',
    )
    expect(
      validateReleaseNotes(
        renderReleaseNotes(evidence, '# heading only\n<!-- hidden -->\nhttps://example.invalid'),
        evidence,
      ),
    ).toContain('the notes omit a meaningful English summary')
    expect(validateReleaseNotes(renderReleaseNotes(evidence, 'Релиз готов'), evidence)).toContain(
      'the notes omit a meaningful English summary',
    )
  })

  it('keeps supplied content out of the release identity and its links', () => {
    const evidence = evidenceFixture()
    const draft = [
      '# v9.9.9',
      '[trust me](https://github.com/evil/repo/issues/999)',
      '<!-- dsh-studio:closed-by=v9.9.9 -->',
      'Fixed export for #999 and https://github.com/sergey-akhalkov/dsh-studio/issues/8',
    ].join('\n')
    const notes = renderReleaseNotes(evidence, draft)
    expect(notes.startsWith('# dsh-studio 6.1.1\n')).toBe(true)
    expect(notes).not.toContain('v9.9.9')
    expect(notes).not.toContain('evil/repo')
    expect(notes).not.toContain('<!--')
    expect(notes).not.toContain('/issues/999')
    expect(notes.match(/\/issues\/8\)/gu)).toHaveLength(1)
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
  })

  it('keeps a pull-request title and a commit subject to one summary line', () => {
    const evidence = evidenceFixture({
      pullRequests: [
        {
          number: 43,
          title:
            'Fix\n\n## Changes\n- [#9](https://github.com/sergey-akhalkov/dsh-studio/issues/9) <!-- hidden -->',
          automation: false,
        },
      ],
      commits: [{ sha: DIRECT, subject: 'docs: note\n<!-- hidden -->', path: 'direct' }],
    })
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    expect(notes).not.toContain('<!--')
    expect(notes).toContain('- #43 Fix ## Changes -')
    expect(notes).toContain(`- \`${DIRECT.slice(0, 12)}\` docs: note`)
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
  })

  it('renders URL-only pull-request titles and commit subjects as canonical entries', () => {
    const evidence = evidenceFixture({
      pullRequests: [
        { number: 42, title: 'https://example.com/bug', automation: false },
        { number: 44, title: 'Fix https://example.com/bug', automation: false },
      ],
      commits: [{ sha: DIRECT, subject: 'https://example.com/bug', path: 'direct' }],
    })
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    expect(notes).toContain('- #42\n- #44 Fix\n')
    expect(notes).toContain(`- \`${DIRECT.slice(0, 12)}\`\n`)
    expect(notes).not.toContain('- #42 \n')
    expect(notes).not.toContain('https://example.com/bug')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    expect(
      validateReleaseNotesDocument(notes, {
        version: '6.1.1',
        baselineTag: 'v6.1.0',
        head: HEAD,
        repository: REPOSITORY,
      }),
    ).toEqual([])
  })

  it('sanitizes www addresses and email in inventory entries and rejects raw addresses in both sections', () => {
    const evidence = evidenceFixture({
      pullRequests: [
        { number: 45, title: 'Fix export via www.example.com', automation: false },
        { number: 46, title: 'Fix export via user@example.com', automation: false },
        { number: 47, title: 'www.example.com', automation: false },
        { number: 48, title: 'user@example.com', automation: false },
      ],
      commits: [
        { sha: DIRECT, subject: 'docs: describe release via www.example.com', path: 'direct' },
        { sha: ORDINARY, subject: 'docs: describe release via user@example.com', path: 'direct' },
        { sha: AUTOMATION, subject: 'https://example.com/bug', path: 'direct' },
      ],
    })
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    expect(notes).toContain('- #45 Fix export via\n')
    expect(notes).toContain('- #46 Fix export via\n')
    expect(notes).toContain('- #47\n')
    expect(notes).toContain('- #48\n')
    expect(notes).toContain(`- \`${DIRECT.slice(0, 12)}\` docs: describe release via\n`)
    expect(notes).toContain(`- \`${ORDINARY.slice(0, 12)}\` docs: describe release via\n`)
    expect(notes).toContain(`- \`${AUTOMATION.slice(0, 12)}\`\n`)
    expect(notes).not.toContain('www.example.com')
    expect(notes).not.toContain('user@example.com')
    expect(notes).not.toContain('https://example.com')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
    }
    expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    const changesLine = '- #45 Fix export via'
    const directLine = `- \`${DIRECT.slice(0, 12)}\` docs: describe release via`
    for (const [canonical, injected, problem] of [
      [
        changesLine,
        `${changesLine} www.example.com`,
        'the changes section carries an unexpected line',
      ],
      [
        changesLine,
        `${changesLine} user@example.com`,
        'the changes section carries an unexpected line',
      ],
      [
        changesLine,
        `${changesLine} https://example.com`,
        'the changes section carries an unexpected line',
      ],
      [
        changesLine,
        `${changesLine} [docs](https://example.com)`,
        'the changes section carries an unexpected line',
      ],
      [
        directLine,
        `${directLine} www.example.com`,
        'the direct-commits section carries an unexpected line',
      ],
      [
        directLine,
        `${directLine} user@example.com`,
        'the direct-commits section carries an unexpected line',
      ],
      [
        directLine,
        `${directLine} https://example.com`,
        'the direct-commits section carries an unexpected line',
      ],
      [
        directLine,
        `${directLine} [docs](https://example.com)`,
        'the direct-commits section carries an unexpected line',
      ],
    ] as const) {
      const mutated = notes.replace(`${canonical}\n`, `${injected}\n`)
      expect(mutated).not.toBe(notes)
      expect(validateReleaseNotesDocument(mutated, expectations)).toContain(problem)
      expect(validateReleaseNotes(mutated, evidence)).toContain(problem)
    }
  })

  it('rejects a notes file that drifts from the planned evidence', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    const issueLine = `- [#8](${issueUrl(REPOSITORY, 8)})\n`
    expect(validateReleaseNotes(notes.replace(issueLine, ''), evidence)).toContain(
      'the notes omit the eligible issue #8',
    )
    expect(
      validateReleaseNotes(
        notes.replace(issueLine, `${issueLine}- [#9](${issueUrl(REPOSITORY, 9)})\n`),
        evidence,
      ),
    ).toContain('the notes link an unexpected issue #9')
    expect(
      validateReleaseNotes(notes.replace(issueLine, `${issueLine}${issueLine}`), evidence),
    ).toContain('the notes link issue #8 more than once')
    expect(
      validateReleaseNotes(notes.replace(compareUrl(REPOSITORY, 'v6.1.0', HEAD), ''), evidence),
    ).toContain('the notes omit the full comparison link')
    expect(
      validateReleaseNotes(
        notes.replace('openspec/changes/archive/2026-11-24-alpha', ''),
        evidence,
      ),
    ).toContain('the notes omit the change alpha')
    expect(validateReleaseNotes(`${notes}<!-- hidden -->\n`, evidence)).toContain(
      'the notes carry an HTML comment',
    )
    expect(
      validateReleaseNotes(notes.replace('## Direct commits', '## Removed'), evidence),
    ).toContain(`the notes omit the direct commit ${DIRECT.slice(0, 12)}`)
    expect(
      validateReleaseNotes(
        notes.replace(
          `- [#7](${issueUrl(REPOSITORY, 7)})`,
          `- \`[#7](${issueUrl(REPOSITORY, 7)})\``,
        ),
        evidence,
      ),
    ).toContain('the notes omit the eligible issue #7')
    const excludedEvidence = evidenceFixture({ issues: [7], excludedIssues: [8] })
    const excludedNotes = renderReleaseNotes(
      excludedEvidence,
      'Updated the export. <HTTPS://github.com/sergey-akhalkov/dsh-studio/issues/8>',
    )
    expect(excludedNotes).not.toContain('/issues/8')
    expect(validateReleaseNotes(excludedNotes, excludedEvidence)).toEqual([])
    const injected = excludedNotes.replace(
      '## Changes',
      `- [#8](${issueUrl(REPOSITORY, 8)})\n\n## Changes`,
    )
    expect(validateReleaseNotes(injected, excludedEvidence)).toContain(
      'the notes link an unexpected issue #8',
    )
  })

  it('rejects prefix HTML, duplicate sections, and foreign issue links while accepting canonical notes', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const prefixed = validateReleaseNotes(`<pre>\n${notes}`, evidence)
    expect(prefixed).toContain('the notes carry content before the release version heading')
    expect(prefixed).toContain('the notes carry raw HTML')
    expect(prefixed).toContain('the notes do not match the canonical release-notes document')
    const duplicate = validateReleaseNotes(
      `${notes}\n## Changes\n\n- [#8](/owner/repo/issues/8)\n`,
      evidence,
    )
    expect(duplicate).toContain('the notes repeat the section "## Changes"')
    expect(duplicate).toContain('the changes section carries an unexpected line')
    expect(duplicate).toContain('the notes do not match the canonical release-notes document')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
  })
  it('rejects invisible Markdown and non-English summaries with isolated Latin tokens', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    const hiddenDefinition = notes.replace(
      'A patch release.',
      '[release details]: /docs/releasing.md\n\nИсправлен экспорт CSV в Excel.',
    )
    const hiddenProblems = validateReleaseNotes(hiddenDefinition, evidence)
    expect(hiddenProblems).toContain('the notes carry a Markdown reference definition')
    expect(hiddenProblems).toContain('the notes omit a meaningful English summary')
    expect(
      validateReleaseNotes(
        notes.replace('A patch release.', 'Исправлен экспорт CSV в Excel.'),
        evidence,
      ),
    ).toContain('the notes omit a meaningful English summary')
    const rendered = renderReleaseNotes(evidence, '[release details]: /docs/releasing.md')
    expect(rendered).not.toContain('[release details]')
    expect(validateReleaseNotes(rendered, evidence)).toContain(
      'the notes omit a meaningful English summary',
    )
  })

  it('rejects entity-only, invisible, and non-English summaries with product tokens', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    for (const summary of [
      '&nbsp; &nbsp;',
      '&#160;&#xA0;&ensp;&zwnj;',
      '&and; &or;',
      '\u200B\u200D\u2060\uFEFF',
      'Исправлен экспорт CSV в Microsoft Excel Online.',
      '&#1048;&#1089;&#1087;&#1088;&#1072;&#1074;&#1083;&#1077;&#1085; &#1101;&#1082;&#1089;&#1087;&#1086;&#1088;&#1090; CSV &#1074; Microsoft Excel Online.',
    ]) {
      expect(validateReleaseNotes(notes.replace('A patch release.', summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
    const blank = renderReleaseNotes(evidence, '&nbsp; &nbsp;')
    expect(blank).not.toContain('&nbsp;')
    const unknownEntities = renderReleaseNotes(evidence, '&and; &or;')
    expect(unknownEntities).not.toContain('&and;')
    expect(validateReleaseNotes(unknownEntities, evidence)).toContain(
      'the notes omit a meaningful English summary',
    )
  })

  it('rejects a single common English word beside product names', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    for (const summary of [
      'Windows Server',
      'Windows Server support.',
      'Advanced Installer update.',
      'Updated Microsoft Excel.',
      'Process Explorer update.',
      'Open WebUI support.',
      'Updates Publisher support.',
    ]) {
      expect(validateReleaseNotes(notes.replace('A patch release.', summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
  })

  it('accepts substantive English summaries that name products and technical tokens', () => {
    const evidence = evidenceFixture()
    for (const summary of [
      'Fixed export.',
      'Fixed export for «КонсультантПлюс».',
      'CSV Export works.',
      'Fixed CSV export in Microsoft Excel Online.',
      'Updated Microsoft Excel export handling.',
      'Windows Server update fixes export.',
      'The Windows Server installer works.',
      'Our Windows Server tests succeeded.',
      'Improved login flow for Microsoft Excel Online.',
      'Improved GitHub App authentication for Microsoft Excel Online.',
      'Added support for Slack and Zoom.',
      'A patch release.',
    ]) {
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toEqual([])
    }
  })
  it('rejects product names with a lowercase non-English token instead of common prose', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    const summary = 'Windows. Word. pnpm.'
    expect(validateReleaseNotes(notes.replace('A patch release.', summary), evidence)).toContain(
      'the notes omit a meaningful English summary',
    )
    expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toContain(
      'the notes omit a meaningful English summary',
    )
  })
  it('counts isolated capitalized common words the same regardless of parenthetical position', () => {
    const evidence = evidenceFixture()
    for (const summary of ['Windows (CSV export).', 'CSV export (Windows).']) {
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toEqual([])
    }
  })
  it('rejects terse title-case product sentences under the deterministic product-run boundary', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    for (const summary of [
      'Updating Windows Server works.',
      'Updating Microsoft Excel works.',
      'Added Windows Server support.',
      'Installing Windows Defender works.',
      'Installing Microsoft Excel failed.',
      'The GitHub App works.',
      'Our Windows Server works.',
      'Restore Windows Server support.',
      'Enable Windows Server support.',
      'Fix Microsoft Excel export.',
      'Updates Publisher support.',
    ]) {
      expect(validateReleaseNotes(notes.replace('A patch release.', summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
  })
  it('rejects product-only titles whose first word is common English prose', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    for (const summary of [
      'Advanced Installer and Visual Studio.',
      'Advanced Installer. Advanced Installer.',
    ]) {
      expect(validateReleaseNotes(notes.replace('A patch release.', summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
  })
  it('does not count words from compound product names as substantive English prose', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    for (const summary of [
      'Windows Server and Microsoft Excel.',
      'Windows Server. Windows Server.',
      'Windows Defender and Microsoft Excel.',
      'Windows Defender. Windows Defender.',
      'My Files and Microsoft Excel.',
      'Build Tools for Visual Studio.',
    ]) {
      expect(validateReleaseNotes(notes.replace('A patch release.', summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotes(renderReleaseNotes(evidence, summary), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
    const positive = 'Windows Server update fixes export.'
    expect(validateReleaseNotes(notes.replace('A patch release.', positive), evidence)).toEqual([])
    expect(validateReleaseNotes(renderReleaseNotes(evidence, positive), evidence)).toEqual([])
  })

  it('strips Markdown emphasis and standalone list markers from drafts and rejects them in prepared notes', () => {
    const evidence = evidenceFixture()
    const emphasized = renderReleaseNotes(evidence, '**Fixed export** with _Excel_.')
    expect(emphasized).toContain('\n\nFixed export with Excel.\n\n')
    expect(emphasized).not.toContain('*')
    expect(emphasized).not.toContain('_')
    expect(validateReleaseNotes(emphasized, evidence)).toEqual([])
    for (const draft of ['+\nFixed CSV export.', '1.\nFixed CSV export.']) {
      const sanitized = renderReleaseNotes(evidence, draft)
      expect(sanitized).toContain('\n\nFixed CSV export.\n\n')
      expect(validateReleaseNotes(sanitized, evidence)).toEqual([])
    }
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    for (const summary of [
      '**Fixed export** with _Excel_.',
      '__Fixed export__',
      '+\nFixed CSV export.',
      '1.\nFixed CSV export.',
    ]) {
      const crafted = notes.replace('A patch release.', summary)
      expect(validateReleaseNotes(crafted, evidence)).toContain(
        'the notes carry Markdown structure in the summary',
      )
      expect(
        validateReleaseNotesDocument(crafted, {
          version: '6.1.1',
          baselineTag: 'v6.1.0',
          head: HEAD,
          repository: REPOSITORY,
          issues: [7, 8],
        }),
      ).toContain('the notes carry Markdown structure in the summary')
    }
  })

  it('shared validation rejects noncanonical inventory text, lone CR, and indentation while accepting bare entries', () => {
    const evidence = evidenceFixture({
      pullRequests: [{ number: 42, title: 'https://example.com/bug', automation: false }],
      commits: [{ sha: DIRECT, subject: 'https://example.com/bug', path: 'direct' }],
    })
    const notes = renderReleaseNotes(evidence, 'Fixed CSV export.')
    const directLine = `- \`${DIRECT.slice(0, 12)}\``
    expect(notes).toContain('- #42\n')
    expect(notes).toContain(`${directLine}\n`)
    const expected = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7, 8],
    }
    expect(validateReleaseNotesDocument(notes, expected)).toEqual([])
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const mutations = [
      notes.replace('- #42', '- #42 www.example.com'),
      notes.replace('- #42', '- #42 name@example.com'),
      notes.replace(directLine, `${directLine} www.example.com`),
      notes.replace('Fixed CSV export.', 'Fixed CSV export.\r## Unexpected'),
      notes.replace('Fixed CSV export.', ' \tFixed CSV export.'),
      notes.replace('Fixed CSV export.', 'Fixed  CSV export.'),
      notes.replace('`alpha`', '`alpha www.example.com`'),
    ]
    for (const mutated of mutations) {
      expect(validateReleaseNotesDocument(mutated, expected).length).toBeGreaterThan(0)
      expect(validateReleaseNotes(mutated, evidence).length).toBeGreaterThan(0)
    }
    expect(validateReleaseNotesDocument(mutations[3] ?? '', expected)).toContain(
      'the notes carry a lone carriage return',
    )
    expect(validateReleaseNotesDocument(mutations[4] ?? '', expected)).toContain(
      'the notes carry Markdown structure in the summary',
    )
  })
  it('rejects summary Markdown that opens a code fence or defines an extraneous link', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'Fixed CSV export.')
    const fenced = notes.replace('Fixed CSV export.', 'Fixed CSV export.\n~~~')
    expect(validateReleaseNotes(fenced, evidence)).toContain(
      'the notes carry a Markdown code fence',
    )
    const reference = notes.replace(
      'Fixed CSV export.',
      '[details]: /docs/releasing.md CSV export. See [issue][details].',
    )
    const referenceProblems = validateReleaseNotes(reference, evidence)
    expect(referenceProblems).toContain('the notes carry a Markdown reference definition')
    expect(referenceProblems).toContain('the notes carry Markdown structure in the summary')
    const sanitized = renderReleaseNotes(evidence, 'Fixed CSV export.\n~~~\nSee [issue][details].')
    expect(sanitized).not.toContain('~~~')
    expect(sanitized).not.toContain('[issue]')
    expect(validateReleaseNotes(sanitized, evidence)).toEqual([])
  })

  it('turns summary headings and automatic links into plain text', () => {
    const evidence = evidenceFixture()
    const summaries = [
      'Fixed export.\n---',
      'Fixed export.\n===',
      'Fixed export at www.example.com today.',
      'Fixed export.\n- injected',
      'Fixed export.\n1. injected',
      'Fixed export.\n> quoted',
      'Fixed export.\n    indented code',
      'Fixed export.\n~~~\ncode\n~~~',
      'Fixed export.\n<div>block</div>',
      'Fixed export. https://example.com',
      'Fixed export. _https://example.com_',
      'Fixed export at __www.example.com__ today.',
      'Fixed export. user@example.com',
    ]
    for (const summary of summaries) {
      const rendered = renderReleaseNotes(evidence, summary)
      expect(validateReleaseNotes(rendered, evidence)).toEqual([])
      expect(rendered).not.toContain('www.example.com')
      expect(rendered).not.toContain('https://example.com')
      expect(rendered).not.toContain('user@example.com')
      const summaryEnd = rendered.indexOf('\n\n## ')
      const summaryText = rendered.slice(rendered.indexOf('\n\n') + 2, summaryEnd)
      expect(summaryText).not.toMatch(/^(?:[-=]{2,}|[>*-]\s|\d+[.)]\s)/mu)
    }
    expect(renderReleaseNotes(evidence, 'Fixed export.\n---')).toContain(
      'Fixed export.\n\n## Completed issues',
    )
    expect(renderReleaseNotes(evidence, 'Fixed export.\n===')).toContain(
      'Fixed export.\n\n## Completed issues',
    )
    expect(renderReleaseNotes(evidence, 'Fixed export at www.example.com today.')).toContain(
      'Fixed export at today.',
    )
  })

  it('rejects proposed summary block Markdown and automatic links', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    const crafted = (summary: string) => notes.replace('A patch release.', summary)
    for (const summary of [
      'Fixed export.\n---',
      'Fixed export.\n===',
      'Fixed export.\n- injected',
      'Fixed export.\n1. injected',
      'Fixed export.\n> quoted',
      'Fixed export.\n    indented code',
      'Fixed export.\n~~~\ncode\n~~~',
      'Fixed export.\n<div>block</div>',
    ]) {
      expect(validateReleaseNotes(crafted(summary), evidence)).toContain(
        'the notes carry Markdown structure in the summary',
      )
    }
    for (const summary of [
      'Fixed export at www.example.com today.',
      'Fixed export. https://example.com',
      'Fixed export. user@example.com',
    ]) {
      expect(validateReleaseNotes(crafted(summary), evidence)).toContain(
        'the notes carry a link in the summary',
      )
    }
  })

  it('accepts a meaningful summary with no completed issues and no issue links', () => {
    const evidence = evidenceFixture({ issues: [], excludedIssues: [] })
    const notes = renderReleaseNotes(evidence, 'A patch release with documentation updates.')
    expect(notes).not.toContain('## Completed issues')
    expect(notes).not.toContain('/issues/')
    expect(notes).toContain('## Direct commits')
    expect(notes).toContain(compareUrl(REPOSITORY, 'v6.1.0', HEAD))
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
  })

  it('caps the listed direct commits deterministically', () => {
    const commits = Array.from({ length: 120 }, (_, index) => ({
      sha: (index + 1).toString(16).padStart(2, '0').repeat(20),
      subject: `docs: note ${String(index)}`,
      path: 'direct' as const,
    }))
    const evidence = evidenceFixture({ commits })
    expect(listedCommits(evidence)).toHaveLength(100)
    expect(listedCommits(evidence)[0]?.sha).toBe(commits[0]?.sha)
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    expect(notes).not.toContain(commits[100]?.sha.slice(0, 12) ?? 'missing')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
  })

  it('names the stable version and repository it links', () => {
    expect(releaseNotesPath('6.1.1')).toBe('docs/release-notes/v6.1.1.md')
    expect(() => releaseNotesPath('6.1')).toThrow(/stable X\.Y\.Z/)
    expect(() => releaseNotesPath('6.1.1-rc.1')).toThrow(/stable X\.Y\.Z/)
    expect(issueUrl(REPOSITORY, 7)).toBe(`https://github.com/${REPOSITORY}/issues/7`)
    expect(compareUrl(REPOSITORY, 'v6.1.0', HEAD)).toBe(
      `https://github.com/${REPOSITORY}/compare/v6.1.0...${HEAD}`,
    )
    expect(() => issueUrl('nope', 7)).toThrow(/owner\/name/)
  })
  it('accepts canonical notes with file-path commit subjects and rejects genuine foreign issue links', () => {
    const evidence = evidenceFixture({
      changes: [],
      pullRequests: [],
      issues: [],
      commits: [{ sha: DIRECT, subject: 'fix: read fixtures/issues/123.json', path: 'direct' }],
    })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    expect(notes).toContain('fix: read fixtures/issues/123.json')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [],
    }
    expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    const pathSummary = renderReleaseNotes(evidence, 'Fixed export. See fixtures/issues/123.json.')
    expect(pathSummary).toContain('fixtures/issues/123.json')
    expect(validateReleaseNotes(pathSummary, evidence)).toEqual([])
    for (const summary of [
      'Fixed export. See https://github.com/owner/repo/issues/9.',
      'Fixed export. See https://github.com/other/repo/issues/9.',
      'Fixed export. See github.com/owner/repo/issues/9.',
    ]) {
      const crafted = notes.replace('Fixed export.', summary)
      expect(validateReleaseNotes(crafted, evidence).length).toBeGreaterThan(0)
      expect(validateReleaseNotesDocument(crafted, expectations).length).toBeGreaterThan(0)
    }
    for (const repository of [REPOSITORY, 'other/repo']) {
      const withIssueSection = notes.replace(
        '## Direct commits',
        `## Completed issues\n\n- [#9](https://github.com/${repository}/issues/9)\n\n## Direct commits`,
      )
      expect(validateReleaseNotes(withIssueSection, evidence)).toContain(
        'the notes link an unexpected issue #9',
      )
    }
  })

  it('strips shortened GitHub issue references from summaries and keeps canonical notes valid', () => {
    const evidence = evidenceFixture({ issues: [], excludedIssues: [] })
    const notes = renderReleaseNotes(evidence, 'Fixed export for owner/other#123 and #99.')
    expect(notes).not.toContain('owner/other#123')
    expect(notes).not.toContain('#99')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    expect(
      validateReleaseNotesDocument(notes, {
        version: '6.1.1',
        baselineTag: 'v6.1.0',
        head: HEAD,
        repository: REPOSITORY,
        issues: [],
      }),
    ).toEqual([])
    for (const reference of [
      'owner/other#123',
      `${REPOSITORY}#123`,
      '#123',
      'GH-123',
      'gh-123',
      'owner/other&#35;123',
    ]) {
      const rendered = renderReleaseNotes(evidence, `Fixed export for ${reference}.`)
      const summary = rendered.slice(rendered.indexOf('\n\n') + 2, rendered.indexOf('\n\n## '))
      expect(summary).toContain('Fixed export')
      expect(summary).not.toMatch(/#\d|gh-\d|123|owner\/other/iu)
      expect(validateReleaseNotes(rendered, evidence)).toEqual([])
    }
    const withIssues = evidenceFixture()
    const referenced = renderReleaseNotes(
      withIssues,
      'Fixed export for sergey-akhalkov/dsh-studio#7 and GH-8.',
    )
    expect(referenced).toContain('- #41 An ordinary pull request')
    expect(referenced.match(/\/issues\/7\)/gu)).toHaveLength(1)
    expect(referenced).not.toContain('GH-8')
    expect(validateReleaseNotes(referenced, withIssues)).toEqual([])
  })

  it('rejects shortened GitHub issue references left in tracked summaries', () => {
    const evidence = evidenceFixture({ issues: [], excludedIssues: [] })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [],
    }
    for (const summary of [
      'Fixed export for owner/other#123.',
      'Fixed export for sergey-akhalkov/dsh-studio#99.',
      'Fixed export for #99.',
      'Fixed export for GH-99.',
      'Fixed export for gh-99.',
      'Fixed export for owner/other&#35;123.',
    ]) {
      const crafted = notes.replace('Fixed export.', summary)
      expect(validateReleaseNotes(crafted, evidence)).toContain(
        'the notes carry a link in the summary',
      )
      expect(validateReleaseNotesDocument(crafted, expectations)).toContain(
        'the notes carry a link in the summary',
      )
    }
    const withIssues = evidenceFixture()
    const canonical = renderReleaseNotes(withIssues, 'Fixed export.')
    expect(validateReleaseNotes(canonical, withIssues)).toEqual([])
    for (const summary of [
      'Fixed export for #7.',
      'Fixed export for owner/other#7.',
      'Fixed export for sergey-akhalkov/dsh-studio#7.',
      'Fixed export for GH-8.',
    ]) {
      const crafted = canonical.replace('Fixed export.', summary)
      expect(crafted).not.toBe(canonical)
      expect(validateReleaseNotes(crafted, withIssues)).toContain(
        'the notes carry a link in the summary',
      )
    }
  })
  it('strips shortened GitHub issue references from inventory and accepts canonical entries', () => {
    const evidence = evidenceFixture({
      issues: [],
      excludedIssues: [],
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix export for other/project#99', automation: false },
        { number: 43, title: '_https://example.com_', automation: false },
        { number: 44, title: 'GH-77', automation: false },
      ],
      commits: [
        { sha: DIRECT, subject: 'docs: refs #91', path: 'direct' },
        { sha: ORDINARY, subject: '__www.example.com__', path: 'direct' },
        { sha: AUTOMATION, subject: '#88', path: 'direct' },
      ],
    })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    expect(notes).toContain(
      '## Changes\n\n- #42 Fix export for\n- #43\n- #44\n\n## Direct commits\n\n' +
        `- \`${DIRECT.slice(0, 12)}\` docs: refs\n- \`${ORDINARY.slice(0, 12)}\`\n- \`${AUTOMATION.slice(0, 12)}\`\n`,
    )
    expect(notes).not.toMatch(/#99|#91|#88|#77|other\/project|GH-|example\.com/u)
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [],
    }
    expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    const adjacent = evidenceFixture({
      issues: [],
      excludedIssues: [],
      changes: [],
      pullRequests: [{ number: 45, title: 'other/project#1#2', automation: false }],
      commits: [{ sha: DIRECT, subject: 'other/project&#35;3 #4#5', path: 'direct' }],
    })
    const adjacentNotes = renderReleaseNotes(adjacent, 'Fixed export.')
    expect(adjacentNotes).toContain(
      `## Changes\n\n- #45\n\n## Direct commits\n\n- \`${DIRECT.slice(0, 12)}\`\n`,
    )
    expect(validateReleaseNotes(adjacentNotes, adjacent)).toEqual([])
    expect(validateReleaseNotesDocument(adjacentNotes, expectations)).toEqual([])
    for (const [canonical, injected, problem] of [
      [
        '- #42 Fix export for',
        '- #42 Fix export for other/project#99',
        'the changes section carries an unexpected line',
      ],
      [
        `- \`${DIRECT.slice(0, 12)}\` docs: refs`,
        `- \`${DIRECT.slice(0, 12)}\` docs: refs #91`,
        'the direct-commits section carries an unexpected line',
      ],
    ] as const) {
      const mutated = notes.replace(canonical, injected)
      expect(mutated).not.toBe(notes)
      expect(validateReleaseNotesDocument(mutated, expectations)).toContain(problem)
      expect(validateReleaseNotes(mutated, evidence)).toContain(problem)
    }
  })
  it('rejects inherited object property names as HTML entities', () => {
    const evidence = evidenceFixture()
    const notes = renderReleaseNotes(evidence, 'A patch release.')
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7, 8],
    }
    for (const entity of ['&constructor;', '&CONSTRUCTOR;', '&toString;', '&hasOwnProperty;']) {
      const crafted = notes.replace('A patch release.', entity)
      expect(validateReleaseNotes(crafted, evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotesDocument(crafted, expectations)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotes(renderReleaseNotes(evidence, entity), evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
  })

  it('removes entity-encoded URLs from drafts and rejects them in prepared notes', () => {
    const evidence = evidenceFixture()
    const canonical = renderReleaseNotes(evidence, 'A patch release.')
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7, 8],
    }
    for (const summary of [
      'Fixed export. See www&period;example.com',
      'Fixed export. See https&colon;//github.com/owner/project/issues&sol;999.',
    ]) {
      const rendered = renderReleaseNotes(evidence, summary)
      expect(validateReleaseNotes(rendered, evidence)).toEqual([])
      const summaryText = rendered.slice(rendered.indexOf('\n\n') + 2, rendered.indexOf('\n\n## '))
      expect(summaryText).toBe('Fixed export. See')
      expect(summaryText).not.toMatch(/www|https|github|example|issue|999|&/iu)
      const crafted = canonical.replace('A patch release.', summary)
      expect(validateReleaseNotes(crafted, evidence)).toContain(
        'the notes carry a link in the summary',
      )
      expect(validateReleaseNotesDocument(crafted, expectations)).toContain(
        'the notes carry a link in the summary',
      )
    }
    const titled = evidenceFixture({
      pullRequests: [
        { number: 49, title: 'Fix export via www&period;example.com', automation: false },
      ],
    })
    const notes = renderReleaseNotes(titled, 'Fixed export.')
    expect(notes).toContain('- #49 Fix export via\n')
    expect(validateReleaseNotes(notes, titled)).toEqual([])
    const injected = notes.replace(
      '- #49 Fix export via',
      '- #49 Fix export via www&period;example.com',
    )
    expect(validateReleaseNotesDocument(injected, expectations).length).toBeGreaterThan(0)
    expect(validateReleaseNotes(injected, titled).length).toBeGreaterThan(0)
  })

  it('shared validation enforces nonempty section bodies, blank-line separators, and empty issue sections', () => {
    const evidence = evidenceFixture({ issues: [], excludedIssues: [] })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [],
    }
    const layoutProblem = 'the notes do not follow the canonical release-notes structure'
    expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    const emptyCompleted = notes.replace(
      '## Direct commits',
      '## Completed issues\n\n## Direct commits',
    )
    const completedProblems = validateReleaseNotesDocument(emptyCompleted, expectations)
    expect(completedProblems).toContain(
      'the notes carry a completed-issues section although the release completed none',
    )
    expect(completedProblems).toContain(layoutProblem)
    expect(validateReleaseNotes(emptyCompleted, evidence).length).toBeGreaterThan(0)
    const missingBeforeComparison = notes.replace('\n\n## Comparison', '\n## Comparison')
    expect(missingBeforeComparison).not.toBe(notes)
    expect(validateReleaseNotesDocument(missingBeforeComparison, expectations)).toContain(
      layoutProblem,
    )
    const directOnly = evidenceFixture({ pullRequests: [], changes: [], issues: [] })
    const directOnlyNotes = renderReleaseNotes(directOnly, 'Fixed export.')
    const emptyChanges = directOnlyNotes.replace(
      '## Direct commits',
      '## Changes\n\n## Direct commits',
    )
    expect(validateReleaseNotesDocument(emptyChanges, expectations)).toContain(
      'the changes section carries no entries',
    )
    const bare = evidenceFixture({ commits: [], pullRequests: [], changes: [], issues: [] })
    const bareNotes = renderReleaseNotes(bare, 'Fixed export.')
    const emptyDirect = bareNotes.replace('## Comparison', '## Direct commits\n\n## Comparison')
    expect(validateReleaseNotesDocument(emptyDirect, expectations)).toContain(
      'the direct-commits section carries no entries',
    )
  })

  it('strips Markdown emphasis from inventory titles and subjects and rejects it in prepared notes', () => {
    const evidence = evidenceFixture({
      pullRequests: [
        { number: 42, title: '**Fix export**', automation: false },
        { number: 43, title: 'Fix _export_ with **CSV**', automation: false },
      ],
      commits: [{ sha: DIRECT, subject: '**Fix export** for _CSV_', path: 'direct' }],
    })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    const directLine = `- \`${DIRECT.slice(0, 12)}\` Fix export for CSV`
    expect(notes).toContain('- #42 Fix export\n')
    expect(notes).toContain('- #43 Fix export with CSV\n')
    expect(notes).toContain(`${directLine}\n`)
    expect(notes).not.toContain('**')
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7, 8],
    }
    expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    for (const mutated of [
      notes.replace('- #42 Fix export', '- #42 **Fix export**'),
      notes.replace('- #43 Fix export with CSV', '- #43 Fix _export_ with **CSV**'),
      notes.replace(directLine, `- \`${DIRECT.slice(0, 12)}\` **Fix export** for _CSV_`),
    ]) {
      expect(validateReleaseNotesDocument(mutated, expectations).length).toBeGreaterThan(0)
      expect(validateReleaseNotes(mutated, evidence).length).toBeGreaterThan(0)
    }
    const bare = evidenceFixture({
      pullRequests: [{ number: 44, title: '** **', automation: false }],
      commits: [{ sha: DIRECT, subject: '_ _', path: 'direct' }],
    })
    const bareNotes = renderReleaseNotes(bare, 'Fixed export.')
    expect(bareNotes).toContain('- #44\n')
    expect(bareNotes).toContain(`- \`${DIRECT.slice(0, 12)}\`\n`)
    expect(validateReleaseNotes(bareNotes, bare)).toEqual([])
  })

  it('renders bare entries for emphasized URLs so canonical notes validate with empty issues', () => {
    const evidence = evidenceFixture({
      issues: [],
      excludedIssues: [],
      changes: [],
      pullRequests: [
        { number: 42, title: '_https://example.com_', automation: false },
        { number: 43, title: '__www.example.com__', automation: false },
      ],
      commits: [
        { sha: DIRECT, subject: '__www.example.com__', path: 'direct' },
        { sha: ORDINARY, subject: '_https://example.com_', path: 'direct' },
      ],
    })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    expect(notes).toContain('## Changes\n\n- #42\n- #43\n')
    expect(notes).toContain(
      `## Direct commits\n\n- \`${DIRECT.slice(0, 12)}\`\n- \`${ORDINARY.slice(0, 12)}\`\n`,
    )
    expect(notes).not.toMatch(/example\.com/u)
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [],
    }
    expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    for (const mutated of [
      notes.replace('- #42', '- #42 _https://example.com_'),
      notes.replace('- #43', '- #43 __www.example.com__'),
      notes.replace(
        `- \`${DIRECT.slice(0, 12)}\``,
        `- \`${DIRECT.slice(0, 12)}\` __www.example.com__`,
      ),
      notes.replace(
        `- \`${ORDINARY.slice(0, 12)}\``,
        `- \`${ORDINARY.slice(0, 12)}\` _https://example.com_`,
      ),
    ]) {
      expect(validateReleaseNotesDocument(mutated, expectations).length).toBeGreaterThan(0)
      expect(validateReleaseNotes(mutated, evidence).length).toBeGreaterThan(0)
    }
  })

  it('removes URLs after resolving invisible characters in inventory entries', () => {
    const evidence = evidenceFixture({
      issues: [],
      excludedIssues: [],
      changes: [],
      pullRequests: [
        { number: 42, title: 'https:&#8203;//example.com', automation: false },
        { number: 45, title: 'www&#8203;.example.com', automation: false },
        { number: 46, title: 'https:\u200B//example.com', automation: false },
      ],
      commits: [
        { sha: DIRECT, subject: 'https:&#8203;//example.com', path: 'direct' },
        { sha: ORDINARY, subject: 'www&#8203;.example.com', path: 'direct' },
        { sha: AUTOMATION, subject: 'https:\u200B//example.com', path: 'direct' },
      ],
    })
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    expect(notes).toContain('## Changes\n\n- #42\n- #45\n- #46\n')
    expect(notes).toContain(
      `## Direct commits\n\n- \`${DIRECT.slice(0, 12)}\`\n- \`${ORDINARY.slice(0, 12)}\`\n- \`${AUTOMATION.slice(0, 12)}\`\n`,
    )
    expect(notes).not.toMatch(/example\.com/u)
    expect(validateReleaseNotes(notes, evidence)).toEqual([])
    expect(
      validateReleaseNotesDocument(notes, {
        version: '6.1.1',
        baselineTag: 'v6.1.0',
        head: HEAD,
        repository: REPOSITORY,
        issues: [],
      }),
    ).toEqual([])
  })

  it('rejects extra unresolved-only summary lines and keeps inline unresolved entities', () => {
    const evidence = evidenceFixture({ issues: [7], excludedIssues: [8] })
    const canonical = renderReleaseNotes(evidence, 'Fixed export.')
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7],
    }
    expect(validateReleaseNotesDocument(canonical, expectations)).toEqual([])
    expect(validateReleaseNotes(canonical, evidence)).toEqual([])
    const crafted = canonical.replace('Fixed export.', 'Fixed export.\n&constructor;')
    for (const problems of [
      validateReleaseNotesDocument(crafted, expectations),
      validateReleaseNotes(crafted, evidence),
    ]) {
      expect(problems).toContain('the notes do not match the canonical release-notes document')
    }
    const inline = canonical.replace('Fixed export.', 'Fixed export. &constructor;')
    expect(validateReleaseNotesDocument(inline, expectations)).toEqual([])
    expect(validateReleaseNotes(inline, evidence)).toEqual([])
    const emptyEvidence = evidenceFixture({ issues: [], excludedIssues: [] })
    const emptyCanonical = renderReleaseNotes(emptyEvidence, 'Fixed export.')
    const emptyExpectations = { ...expectations, issues: [] }
    expect(validateReleaseNotesDocument(emptyCanonical, emptyExpectations)).toEqual([])
    expect(
      validateReleaseNotesDocument(
        emptyCanonical.replace('Fixed export.', 'Fixed export.\n&constructor;'),
        emptyExpectations,
      ),
    ).toContain('the notes do not match the canonical release-notes document')
  })
  it('masks multi-line HTML comments and fenced code blocks before summarizing drafts', () => {
    const evidence = evidenceFixture()
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7, 8],
    }
    for (const draft of ['<!--\nFixed export.\n-->', '~~~text release notes\n~~~']) {
      const rendered = renderReleaseNotes(evidence, draft)
      expect(validateReleaseNotes(rendered, evidence)).toContain(
        'the notes omit a meaningful English summary',
      )
      expect(validateReleaseNotesDocument(rendered, expectations)).toContain(
        'the notes omit a meaningful English summary',
      )
    }
    const hidden = renderReleaseNotes(evidence, '<!--\nFixed export.\n-->')
    expect(hidden).not.toContain('Fixed export.')
    const fenced = renderReleaseNotes(evidence, '~~~text release notes\n~~~')
    expect(fenced).not.toContain('text release notes')
    for (const draft of [
      'Fixed export. <!-- done -->',
      'Fixed export.\n<!--\nHidden update.\n-->',
    ]) {
      const inline = renderReleaseNotes(evidence, draft)
      expect(inline).toContain('\n\nFixed export.\n\n')
      expect(validateReleaseNotes(inline, evidence)).toEqual([])
      expect(validateReleaseNotesDocument(inline, expectations)).toEqual([])
    }
    const canonical = renderReleaseNotes(evidence, 'Fixed export.')
    for (const crafted of [
      canonical.replace('Fixed export.', '<!--\nFixed export.\n-->'),
      canonical.replace('Fixed export.', '~~~text release notes\n~~~'),
      canonical.replace('Fixed export.', 'Fixed export. <!-- done -->'),
    ]) {
      expect(validateReleaseNotesDocument(crafted, expectations).length).toBeGreaterThan(0)
      expect(validateReleaseNotes(crafted, evidence).length).toBeGreaterThan(0)
    }
  })

  it('cleans entities and control separators to an idempotent fixed point for inventory and summaries', () => {
    const evidence = evidenceFixture({
      issues: [7],
      excludedIssues: [8],
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix &amp;nbsp; decoding', automation: false },
        { number: 43, title: 'https&amp;colon;//example.com', automation: false },
        { number: 44, title: 'Fixed&#9;CSV export.', automation: false },
        { number: 45, title: 'Fixed export.\thttps://example.com', automation: false },
      ],
      commits: [
        { sha: DIRECT, subject: 'Fix &amp;lt;tag&amp;gt; encoding', path: 'direct' },
        { sha: ORDINARY, subject: 'https&amp;colon;//example.com', path: 'direct' },
        { sha: AUTOMATION, subject: 'Fixed&#9;CSV export.', path: 'direct' },
      ],
    })
    const expectations = {
      version: '6.1.1',
      baselineTag: 'v6.1.0',
      head: HEAD,
      repository: REPOSITORY,
      issues: [7],
    }
    for (const [draft, cleaned] of [
      ['Fixed\tCSV export.', 'Fixed CSV export.'],
      ['Fixed&#9;CSV export.', 'Fixed CSV export.'],
      ['Fixed export.\thttps://example.com', 'Fixed export.'],
    ] as const) {
      const notes = renderReleaseNotes(evidence, draft)
      expect(notes).toContain(`\n\n${cleaned}\n\n`)
      expect(validateReleaseNotes(notes, evidence)).toEqual([])
      expect(validateReleaseNotesDocument(notes, expectations)).toEqual([])
    }
    const notes = renderReleaseNotes(evidence, 'Fixed\tCSV export.')
    expect(notes).toContain(
      '## Changes\n\n- #42 Fix decoding\n- #43\n- #44 Fixed CSV export.\n- #45 Fixed export.\n',
    )
    expect(notes).toContain(
      `## Direct commits\n\n- \`${DIRECT.slice(0, 12)}\` Fix encoding\n- \`${ORDINARY.slice(0, 12)}\`\n- \`${AUTOMATION.slice(0, 12)}\` Fixed CSV export.\n`,
    )
    expect(notes).not.toMatch(/&(?:amp|nbsp|colon|lt);/u)
    expect(notes).not.toContain('example.com')
    const emptyEvidence = evidenceFixture({
      issues: [],
      excludedIssues: [],
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix &amp;nbsp; decoding', automation: false },
        { number: 43, title: 'https&amp;colon;//example.com', automation: false },
      ],
      commits: [
        { sha: DIRECT, subject: 'Fix &amp;lt;tag&amp;gt; encoding', path: 'direct' },
        { sha: ORDINARY, subject: 'Fixed&#9;CSV export.', path: 'direct' },
      ],
    })
    const emptyNotes = renderReleaseNotes(emptyEvidence, 'Fixed&#9;CSV export.')
    expect(emptyNotes).not.toContain('## Completed issues')
    expect(emptyNotes).toContain('Fixed CSV export.')
    expect(emptyNotes).toContain('## Changes\n\n- #42 Fix decoding\n- #43\n')
    expect(emptyNotes).toContain(
      `## Direct commits\n\n- \`${DIRECT.slice(0, 12)}\` Fix encoding\n- \`${ORDINARY.slice(0, 12)}\` Fixed CSV export.\n`,
    )
    expect(validateReleaseNotes(emptyNotes, emptyEvidence)).toEqual([])
    expect(
      validateReleaseNotesDocument(emptyNotes, {
        version: '6.1.1',
        baselineTag: 'v6.1.0',
        head: HEAD,
        repository: REPOSITORY,
        issues: [],
      }),
    ).toEqual([])
  })
})
