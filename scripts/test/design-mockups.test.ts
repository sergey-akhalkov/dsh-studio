import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { main } from '../check-design-mockups.ts'
import { checkDesignMockups } from '../lib/design-mockups.ts'

const NAME = 'sample-change'
const workspaces: string[] = []

afterEach(() => {
  for (const workspace of workspaces.splice(0)) rmSync(workspace, { recursive: true, force: true })
})

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text, 'utf8')
}

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-design-mockups-'))
  workspaces.push(root)
  return root
}

const CHANGE_DIR = `openspec/changes/${NAME}`

function draft(root: string, value: string): void {
  write(root, `.dsh/issue-triage/drafts/${NAME}/interface.md`, `# Interface\n\nmockup: ${value}\n`)
}

function captured(root: string, extension = 'html'): void {
  const copy = `mockups/review.${extension}`
  write(
    root,
    `${CHANGE_DIR}/mockups/README.md`,
    `# Checklist\n\nmockup: ${copy}\nsource: .dsh/design/review.${extension}\n\n1. **Table.** Columns and groups match.\n`,
  )
  write(root, `${CHANGE_DIR}/${copy}`, `mockup-bytes-${extension}`)
  write(root, `${CHANGE_DIR}/proposal.md`, `See ${copy}.\n`)
  write(root, `${CHANGE_DIR}/design.md`, `Reference ${copy}.\n`)
  write(
    root,
    `${CHANGE_DIR}/specs/dashboard/spec.md`,
    [
      '## ADDED Requirements',
      '',
      '### Requirement: Visual contract',
      `The ${copy} is the visual contract; compare at 430, 500, and 700 px in both themes.`,
      '',
    ].join('\n'),
  )
  write(
    root,
    `${CHANGE_DIR}/tasks.md`,
    `- [ ] 1.1 Compare the implementation with ${copy} at 430, 500, and 700 px in both themes.\n`,
  )
}

describe('strict mockup capture contract', () => {
  it('passes a recorded mockup with its machine line, copy, checklist, citations, and task', () => {
    const root = workspace()
    captured(root)
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).toBe(`${CHANGE_DIR}/mockups/review.html`)
    expect(result.problems).toEqual([])
  })

  it('passes without a mockup when no mockups/README.md exists', () => {
    expect(checkDesignMockups(workspace(), NAME)).toEqual({ recorded: null, problems: [] })
  })

  it('requires the README and copy when the draft records a mockup', () => {
    const root = workspace()
    draft(root, '.dsh/design/panel.html')
    write(root, '.dsh/design/panel.html', 'approved')
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).not.toBeNull()
    expect(result.problems.join('\n')).toContain('missing')
    expect(result.problems.join('\n')).toContain('README.md')
    expect(result.problems.join('\n')).toContain('mockup copy')
    expect(main([NAME], root)).toBe(1)

    const withReadme = workspace()
    captured(withReadme)
    draft(withReadme, '.dsh/design/review.html')
    expect(checkDesignMockups(withReadme, NAME).problems).toEqual([])
    expect(main([NAME], withReadme)).toBe(0)
  })

  it('fails a stale copy when the draft names a newer approved mockup', () => {
    const root = workspace()
    captured(root)
    draft(root, '.dsh/design/newer.html')
    write(root, '.dsh/design/newer.html', 'newer-bytes')
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain('does not identify the draft-approved')
    expect(main([NAME], root)).toBe(1)
  })

  it('passes an explicit mockup: none without requiring a copy', () => {
    const root = workspace()
    captured(root)
    draft(root, 'none')
    expect(checkDesignMockups(root, NAME)).toEqual({ recorded: null, problems: [] })
    expect(main([NAME], root)).toBe(0)
  })

  it('passes a fresh clone README and fails an unrecorded orphan mockup', () => {
    const fresh = workspace()
    captured(fresh)
    rmSync(join(fresh, '.dsh'), { recursive: true, force: true })
    expect(checkDesignMockups(fresh, NAME).problems).toEqual([])
    expect(main([NAME], fresh)).toBe(0)

    const orphan = workspace()
    captured(orphan)
    rmSync(join(orphan, '.dsh'), { recursive: true, force: true })
    rmSync(join(orphan, `${CHANGE_DIR}/mockups/README.md`))
    expect(checkDesignMockups(orphan, NAME).problems.join('\n')).toContain('README.md')
    expect(main([NAME], orphan)).toBe(1)
  })

  it('fails a malformed draft mockup value instead of reporting no mockup', () => {
    for (const value of [
      '`.dsh/design/review.html` extra',
      '[approved](.dsh/design/review.html)',
    ]) {
      const root = workspace()
      draft(root, value)
      const result = checkDesignMockups(root, NAME)
      expect(result.recorded, value).not.toBeNull()
      expect(result.problems.join('\n'), value).toContain('is malformed')
      expect(main([NAME], root), value).toBe(1)
    }
  })

  it('compares the full draft path, not only the same file name', () => {
    const root = workspace()
    captured(root)
    draft(root, '.dsh/design/revised/review.html')
    write(root, '.dsh/design/review.html', 'original-bytes')
    write(root, '.dsh/design/revised/review.html', 'mockup-bytes-html')
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain('does not identify the draft-approved')
  })

  it('compares draft, source, and citation paths case-sensitively', () => {
    const draftCase = workspace()
    captured(draftCase)
    draft(draftCase, '.dsh/design/Review.html')
    expect(checkDesignMockups(draftCase, NAME).problems.join('\n')).toContain(
      'does not identify the draft-approved',
    )

    const sourceCase = workspace()
    captured(sourceCase)
    draft(sourceCase, '.dsh/design/review.html')
    write(
      sourceCase,
      `${CHANGE_DIR}/mockups/README.md`,
      '# Checklist\n\nmockup: mockups/review.html\nsource: .dsh/Design/review.html\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(sourceCase, NAME).problems.join('\n')).toContain(
      'does not identify the draft-approved',
    )

    const citationCase = workspace()
    captured(citationCase)
    write(citationCase, `${CHANGE_DIR}/proposal.md`, 'See mockups/Review.html.\n')
    write(citationCase, `${CHANGE_DIR}/design.md`, 'See `mockups/Review.html`.\n')
    expect(checkDesignMockups(citationCase, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/proposal.md does not name`,
    )
    expect(checkDesignMockups(citationCase, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/design.md does not name`,
    )
  })

  it('uses a readable draft original when source: is absent', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `${CHANGE_DIR}/mockups/README.md`,
      '# Checklist\n\nmockup: mockups/review.html\n\n1. **Table.** Columns and groups match.\n',
    )
    draft(root, '.dsh/design/review.html')
    write(root, '.dsh/design/review.html', 'mockup-bytes-html')
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('canonicalizes absolute draft and source paths inside the workspace and checks their hash', () => {
    const absoluteDraft = workspace()
    captured(absoluteDraft)
    write(absoluteDraft, '.dsh/design/review.html', 'original-bytes')
    draft(absoluteDraft, join(absoluteDraft, '.dsh/design/review.html'))
    expect(checkDesignMockups(absoluteDraft, NAME).problems.join('\n')).toContain('differs from')

    const absoluteSource = workspace()
    captured(absoluteSource)
    write(absoluteSource, '.dsh/design/review.html', 'original-bytes')
    write(
      absoluteSource,
      `${CHANGE_DIR}/mockups/README.md`,
      `# Checklist\n\nmockup: mockups/review.html\nsource: ${join(absoluteSource, '.dsh/design/review.html')}\n\n1. **Table.** Columns and groups match.\n`,
    )
    expect(checkDesignMockups(absoluteSource, NAME).problems.join('\n')).toContain('differs from')
    write(absoluteSource, '.dsh/design/review.html', 'mockup-bytes-html')
    expect(checkDesignMockups(absoluteSource, NAME).problems).toEqual([])
  })

  it('refuses absolute and parent-escaping draft and source paths outside the workspace', () => {
    const outside = workspace()
    const external = join(outside, '.dsh/design/review.html')
    write(outside, '.dsh/design/review.html', 'mockup-bytes-html')

    for (const recorded of [external, relative(workspace(), external).replaceAll('\\', '/')]) {
      const root = workspace()
      captured(root)
      draft(root, recorded)
      const draftProblems = checkDesignMockups(root, NAME).problems.join('\n')
      expect(draftProblems, recorded).toContain('outside the workspace')
      expect(draftProblems, recorded).not.toContain('differs from')
      expect(main([NAME], root), recorded).toBe(1)

      const sourceRoot = workspace()
      captured(sourceRoot)
      write(
        sourceRoot,
        `${CHANGE_DIR}/mockups/README.md`,
        `# Checklist\n\nmockup: mockups/review.html\nsource: ${recorded}\n\n1. **Table.** Columns and groups match.\n`,
      )
      const sourceProblems = checkDesignMockups(sourceRoot, NAME).problems.join('\n')
      expect(sourceProblems, recorded).toContain('outside the workspace')
      expect(sourceProblems, recorded).not.toContain('differs from')
      expect(main([NAME], sourceRoot), recorded).toBe(1)
    }
  })

  it('refuses a missing copy and an empty copy', () => {
    const missing = workspace()
    captured(missing)
    rmSync(join(missing, `${CHANGE_DIR}/mockups/review.html`))
    expect(checkDesignMockups(missing, NAME).problems.join('\n')).toContain('missing mockup copy')

    const empty = workspace()
    captured(empty)
    write(empty, `${CHANGE_DIR}/mockups/review.html`, '')
    expect(checkDesignMockups(empty, NAME).problems.join('\n')).toContain('is empty')
  })

  it('compares the copy with the recorded source when it is readable', () => {
    const differing = workspace()
    captured(differing)
    write(differing, '.dsh/design/review.html', 'original-bytes')
    expect(checkDesignMockups(differing, NAME).problems.join('\n')).toContain('differs from')

    const matching = workspace()
    captured(matching)
    write(matching, '.dsh/design/review.html', 'mockup-bytes-html')
    expect(checkDesignMockups(matching, NAME).problems).toEqual([])
  })

  it('refuses a README without the mockup machine line', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `${CHANGE_DIR}/mockups/README.md`,
      '# Checklist\n\nsource: .dsh/design/review.html\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('has no `mockup:')
  })

  it('refuses a copy path outside mockups/ or named README.md', () => {
    for (const machine of ['.dsh/design/review.html', 'mockups/README.md']) {
      const root = workspace()
      captured(root)
      write(
        root,
        `${CHANGE_DIR}/mockups/README.md`,
        `# Checklist\n\nmockup: ${machine}\n\n1. **Table.** Columns and groups match.\n`,
      )
      expect(checkDesignMockups(root, NAME).problems.join('\n'), machine).toContain(
        'must name one file under mockups/',
      )
    }
  })

  it('accepts the machine line in inline code', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `${CHANGE_DIR}/mockups/README.md`,
      '# Checklist\n\nmockup: `mockups/review.html`\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses a missing citation in each artifact', () => {
    for (const artifact of ['proposal.md', 'design.md', 'tasks.md']) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/${artifact}`, 'Nothing here.\n')
      expect(checkDesignMockups(root, NAME).problems.join('\n'), artifact).toContain(
        `${CHANGE_DIR}/${artifact} does not name`,
      )
    }
  })

  it('accepts exact plain and inline-code citations and refuses Markdown links and wrong targets', () => {
    const root = workspace()
    captured(root)
    for (const citation of [
      'See mockups/review.html.',
      'See `mockups/review.html` and `mockups/README.md`.',
      'See openspec/changes/sample-change/mockups/review.html.',
      'See `mockups/README.md`.',
    ]) {
      write(root, `${CHANGE_DIR}/proposal.md`, `${citation}\n`)
      expect(checkDesignMockups(root, NAME).problems, citation).toEqual([])
    }
    for (const citation of [
      '[mockup](mockups/review.html)',
      '[mockup](mockups/review.html#design)',
      '[checklist](mockups/README.md)',
      '[mockup](../sample-change/mockups/review.html)',
      '[mockup](openspec/changes/sample-change/mockups/review.html)',
      '[mockups/review.html](mockups/review.html.bak)',
      '[mockup](mockups/review.html.png)',
      '[mockups/review.html](mockups/other.html)',
    ]) {
      write(root, `${CHANGE_DIR}/proposal.md`, `${citation}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), citation).toContain(
        `${CHANGE_DIR}/proposal.md does not name`,
      )
    }
  })

  it('refuses reference-style and fenced-code citations', () => {
    const root = workspace()
    captured(root)
    write(root, `${CHANGE_DIR}/proposal.md`, '```md\nmockups/review.html\n```\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/proposal.md does not name`,
    )
    write(root, `${CHANGE_DIR}/proposal.md`, '[mockup][id]\n\n[id]: mockups/review.html\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/proposal.md does not name`,
    )
  })

  it('masks long, mismatched, tilde, unclosed fences and indented code', () => {
    for (const text of [
      '````md\nmockups/review.html\n````\n',
      '~~~~md\nmockups/review.html\n~~~~\n',
      '~~~md\nmockups/review.html\n~~~\n',
      '````md\n```\nmockups/review.html\n````\n',
      '```md\nmockups/review.html\n',
      '    mockups/review.html\n',
      '\tmockups/review.html\n',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/proposal.md`, text)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), text).toContain(
        `${CHANGE_DIR}/proposal.md does not name`,
      )
    }
  })

  it('refuses a check-only task and an implementation word from a link or filename', () => {
    for (const task of [
      'Check that mockups/review.html opens at 430, 500, and 700 px before starting implementation.',
      'Compare the [implementation](mockups/running-state.png) with mockups/review.html at 430, 500, and 700 px.',
      'Compare "implementation state.png" with mockups/review.html at 430, 500, and 700 px.',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/tasks.md`, `- [ ] 1.1 ${task}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), task).toContain(
        'no numbered visual verification task',
      )
    }
  })

  it('requires a comparison construction, not check plus implementation separately', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `${CHANGE_DIR}/tasks.md`,
      '- [ ] 1.1 Check the implementation against mockups/review.html at 430, 500, and 700 px.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a composite machine-line value', () => {
    for (const value of [
      '[`mockups/review.html`][selected]',
      '[mockup](mockups/review.html)',
      '[mockup][selected]',
      '[mockups/review.html]',
    ]) {
      const root = workspace()
      captured(root)
      write(
        root,
        `${CHANGE_DIR}/mockups/README.md`,
        `# Checklist\n\nmockup: ${value}\n\n[selected]: mockups/approved.html\n\n1. **Table.** Columns and groups match.\n`,
      )
      expect(checkDesignMockups(root, NAME).problems.join('\n'), value).toContain(
        'must be exactly one plain path or one inline-code path',
      )
    }
  })

  it('accepts an inline-code copy path containing a space', () => {
    const root = workspace()
    const copy = 'mockups/sidebar review.html'
    write(
      root,
      `${CHANGE_DIR}/mockups/README.md`,
      `# Checklist\n\nmockup: ${copy}\n\n1. **Table.** Columns and groups match.\n`,
    )
    write(root, `${CHANGE_DIR}/${copy}`, 'mockup-bytes')
    for (const artifact of ['proposal.md', 'design.md']) {
      write(root, `${CHANGE_DIR}/${artifact}`, `See \`${copy}\`.\n`)
    }
    write(
      root,
      `${CHANGE_DIR}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        `The \`${copy}\` is the visual contract; compare at 430, 500, and 700 px in both themes.`,
        '',
      ].join('\n'),
    )
    write(
      root,
      `${CHANGE_DIR}/tasks.md`,
      `- [ ] 1.1 Compare the implementation with \`${copy}\` at 430, 500, and 700 px in both themes.\n`,
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts bracketed and spaced copy names from machine lines, inline-code citations, task, and hash', () => {
    for (const copyName of ['review[1].html', 'sidebar review.html']) {
      const root = workspace()
      const copy = `mockups/${copyName}`
      write(
        root,
        `${CHANGE_DIR}/mockups/README.md`,
        `# Checklist\n\nmockup: ${copy}\nsource: .dsh/design/original.html\n\n1. **Table.** Columns and groups match.\n`,
      )
      write(root, `${CHANGE_DIR}/${copy}`, 'mockup-bytes')
      write(root, '.dsh/design/original.html', 'mockup-bytes')
      draft(root, '.dsh/design/original.html')
      for (const artifact of ['proposal.md', 'design.md']) {
        write(root, `${CHANGE_DIR}/${artifact}`, `See \`${copy}\`.\n`)
      }
      write(
        root,
        `${CHANGE_DIR}/specs/dashboard/spec.md`,
        [
          '## ADDED Requirements',
          '',
          '### Requirement: Visual contract',
          `The \`${copy}\` is the visual contract; compare at 430, 500, and 700 px.`,
          '',
        ].join('\n'),
      )
      write(
        root,
        `${CHANGE_DIR}/tasks.md`,
        `- [ ] 1.1 Compare the implementation with \`${copy}\` at 430, 500, and 700 px in both themes.\n`,
      )
      expect(checkDesignMockups(root, NAME).problems, copyName).toEqual([])
    }
  })

  it('refuses an opens-and-matches task that only mentions implementation later', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `${CHANGE_DIR}/tasks.md`,
      '- [ ] 1.1 Verify that mockups/review.html opens and matches the archived screenshot at 430, 500, and 700 px before starting implementation.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('requires a direct implementation comparison task verb', () => {
    for (const task of [
      'Verify the implementation loads with mockups/review.html as test data at 430, 500, and 700 px in both themes.',
      'Verify the implementation uses mockups/review.html at 430, 500, and 700 px in both themes.',
      'Verify the implementation opens with mockups/review.html at 430, 500, and 700 px in both themes.',
      'Verify that mockups/review.html matches the implementation at 430, 500, and 700 px in both themes.',
      'Compare the implementation uses mockups/review.html with the contract at 430, 500, and 700 px in both themes.',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/tasks.md`, `- [ ] 1.1 ${task}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), task).toContain(
        'no numbered visual verification task',
      )
    }
  })

  it('accepts verify-matches and plain implemented prose in the direct comparison', () => {
    for (const task of [
      'Verify that the implementation matches mockups/review.html at 430, 500, and 700 px in both themes.',
      'Verify the implementation matches mockups/review.html at 430, 500, and 700 px in both themes.',
      'Compare the implemented interface with mockups/review.html at 430, 500, and 700 px in both themes.',
      'Compare implemented interface against mockups/review.html at 430, 500, and 700 px in both themes.',
      'Verify the implemented interface matches mockups/review.html at 430, 500, and 700 px in both themes.',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/tasks.md`, `- [ ] 1.1 ${task}\n`)
      expect(checkDesignMockups(root, NAME).problems, task).toEqual([])
    }
  })

  it('requires plain or inline-code citations in the spec Visual contract and refuses links', () => {
    const root = workspace()
    captured(root)
    const specPath = `${CHANGE_DIR}/specs/dashboard/spec.md`
    const head = ['## ADDED Requirements', '', '### Requirement: Visual contract']
    write(
      root,
      specPath,
      [
        ...head,
        'The [reference](../../mockups/review.html) is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('no Visual contract')
    write(
      root,
      specPath,
      [
        ...head,
        'The [reference](openspec/changes/sample-change/mockups/review.html) is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('no Visual contract')
    write(
      root,
      specPath,
      [
        ...head,
        'The `mockups/review.html` is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
    write(
      root,
      specPath,
      [
        ...head,
        'The mockups/review.html is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('ignores HTML comments and code-style link examples as citations', () => {
    for (const citation of [
      '<!-- TODO [mockup](mockups/review.html) -->',
      '<!-- mockups/review.html -->',
      '<!--\nSee mockups/review.html.\n-->',
      '`[mockup](mockups/review.html)`',
      '[`mockups/review.html`](mockups/other.html)',
      '[`mockups/review.html`][id]\n\n[id]: mockups/other.html',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/proposal.md`, `${citation}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), citation).toContain(
        `${CHANGE_DIR}/proposal.md does not name`,
      )
    }
  })

  it('refuses Markdown links with quoted or parenthesized titles', () => {
    for (const citation of [
      '[reference](mockups/review.html "Approved")',
      "[reference](mockups/review.html 'Approved')",
      '[reference](mockups/review.html (Approved))',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/proposal.md`, `${citation}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), citation).toContain(
        `${CHANGE_DIR}/proposal.md does not name`,
      )
    }
  })

  it('refuses a missing visual verification task', () => {
    const root = workspace()
    captured(root)
    write(root, `${CHANGE_DIR}/tasks.md`, '- [ ] 1.1 Write the checklist.\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses tasks without the implementation word, however they name the copy', () => {
    for (const task of [
      'Compare the archived panel with mockups/review.html at 430, 500, and 700 px.',
      'Compare running-state.png with mockups/review.html at 430, 500, and 700 px.',
      'Compare the mockup with mockups/review.html at 430, 500, and 700 px.',
    ]) {
      const root = workspace()
      captured(root)
      write(root, `${CHANGE_DIR}/tasks.md`, `- [ ] 1.1 ${task}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), task).toContain(
        'no numbered visual verification task',
      )
    }
  })

  it('requires all contract widths, including no-space, shared-unit, and four digits', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `${CHANGE_DIR}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        'The mockups/review.html is the contract; compare at 430px, 500 and 1280 px in both themes.',
        '',
      ].join('\n'),
    )
    write(
      root,
      `${CHANGE_DIR}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/review.html at 430px, 500 and 1280 px.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])

    write(
      root,
      `${CHANGE_DIR}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/review.html at 430px and 500 px.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('reads CRLF files', () => {
    const root = workspace()
    captured(root)
    for (const path of [
      `${CHANGE_DIR}/mockups/README.md`,
      `${CHANGE_DIR}/proposal.md`,
      `${CHANGE_DIR}/design.md`,
      `${CHANGE_DIR}/specs/dashboard/spec.md`,
      `${CHANGE_DIR}/tasks.md`,
    ]) {
      writeFileSync(
        join(root, path),
        readFileSync(join(root, path), 'utf8').replaceAll('\n', '\r\n'),
      )
    }
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts PNG and WebP tracked copies', () => {
    for (const extension of ['png', 'webp']) {
      const root = workspace()
      captured(root, extension)
      expect(checkDesignMockups(root, NAME).problems, extension).toEqual([])
    }
  })

  it('accepts a fresh clone with the README machine line and copy but no draft', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh'), { recursive: true, force: true })
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts a design.md Visual contract under skip_specs: true', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, `${CHANGE_DIR}/specs`), { recursive: true, force: true })
    write(root, `${CHANGE_DIR}/.openspec.yaml`, 'skip_specs: true\n')
    write(
      root,
      `${CHANGE_DIR}/design.md`,
      [
        '# Design',
        '',
        'Reference mockups/review.html.',
        '',
        '## Visual contract',
        'The mockups/review.html is the contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses a missing checklist item in the README', () => {
    const root = workspace()
    captured(root)
    const readme = readFileSync(join(root, `${CHANGE_DIR}/mockups/README.md`), 'utf8')
    write(
      root,
      `${CHANGE_DIR}/mockups/README.md`,
      readme.replace('1. **Table.** Columns and groups match.', ''),
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('no checklist item')
  })

  it('refuses a non-kebab-case change name', () => {
    expect(() => checkDesignMockups(workspace(), '../escape')).toThrow(/kebab-case/u)
  })
})
