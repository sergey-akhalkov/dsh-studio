import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

function captured(root: string): void {
  write(
    root,
    `.dsh/workflows/drafts/${NAME}/interface.md`,
    '# Interface\n\nmockup: .dsh/design/review.html\n',
  )
  write(root, `openspec/changes/${NAME}/mockups/review.html`, '<html></html>\n')
  write(
    root,
    `openspec/changes/${NAME}/mockups/README.md`,
    '# Checklist\n\nSource: `.dsh/design/review.html`\n\n1. **Right-sidebar tab.** The title and purpose line match.\n2. **Table.** Columns and groups match.\n',
  )
  write(root, `openspec/changes/${NAME}/proposal.md`, 'See mockups/review.html.\n')
  write(root, `openspec/changes/${NAME}/design.md`, 'Reference mockups/review.html.\n')
  write(
    root,
    `openspec/changes/${NAME}/specs/dashboard/spec.md`,
    [
      '## ADDED Requirements',
      '',
      '### Requirement: Visual contract',
      'The mockups/review.html is the visual contract; compare at 430, 500, and 700 px in both themes.',
      '',
      '#### Scenario: Match',
      '- **WHEN** compared at 430, 500, and 700 px',
      '- **THEN** it matches',
      '',
      '### Requirement: Other',
      'Nothing here.',
      '',
    ].join('\n'),
  )
  write(
    root,
    `openspec/changes/${NAME}/tasks.md`,
    '- [ ] 1.1 Compare the implementation with mockups/review.html at 430, 500, and 700 px in both themes; verify every item in mockups/README.md.\n',
  )
}

function crlf(root: string): void {
  for (const path of [
    `.dsh/workflows/drafts/${NAME}/interface.md`,
    `openspec/changes/${NAME}/mockups/README.md`,
    `openspec/changes/${NAME}/proposal.md`,
    `openspec/changes/${NAME}/design.md`,
    `openspec/changes/${NAME}/specs/dashboard/spec.md`,
    `openspec/changes/${NAME}/tasks.md`,
  ]) {
    writeFileSync(join(root, path), readFileSync(join(root, path), 'utf8').replaceAll('\n', '\r\n'))
  }
}

function capturedSkipSpecs(root: string): void {
  captured(root)
  rmSync(join(root, `openspec/changes/${NAME}/specs`), { recursive: true, force: true })
  write(root, `openspec/changes/${NAME}/.openspec.yaml`, 'skip_specs: true\n')
  write(
    root,
    `openspec/changes/${NAME}/design.md`,
    [
      '# Design',
      '',
      'Reference mockups/review.html.',
      '',
      '## Visual contract',
      'The mockups/review.html is the contract; compare at 430, 500, and 700 px in both themes.',
      '',
      '## Decisions',
      'Nothing else.',
      '',
    ].join('\n'),
  )
}

describe('design mockup capture check', () => {
  it('passes a recorded mockup with its copy, checklist, citations, and visual task', () => {
    const root = workspace()
    captured(root)
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).toBe('.dsh/design/review.html')
    expect(result.problems).toEqual([])
  })

  it('passes without a copy when no mockup is recorded', () => {
    const root = workspace()
    expect(checkDesignMockups(root, NAME)).toEqual({ recorded: null, problems: [] })
    write(root, `.dsh/workflows/drafts/${NAME}/interface.md`, 'mockup: none\n')
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('uses the README as the authority without an interface draft', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh'), { recursive: true, force: true })
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).toBe('.dsh/design/review.html')
    expect(result.problems).toEqual([])
  })

  it('fails a fresh clone whose tracked copy is missing instead of reporting no mockup', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).not.toBeNull()
    expect(result.problems.join('\n')).toContain('missing mockup copy')
    expect(result.problems.join('\n')).toContain('copy .dsh/design/review.html')
  })

  it('reports a missing checklist when only the tracked file remains', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh'), { recursive: true, force: true })
    rmSync(join(root, `openspec/changes/${NAME}/mockups/README.md`))
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).not.toBeNull()
    expect(result.problems.join('\n')).toContain('README.md')
  })

  it('rejects a stale tracked copy when the draft names a newer approved mockup', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `.dsh/workflows/drafts/${NAME}/interface.md`,
      '# Interface\n\nmockup: .dsh/design/newer.html\n',
    )
    write(root, '.dsh/design/newer.html', '<html>newer approval</html>\n')
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain('differs from .dsh/design/newer.html')
  })

  it('finds the tracked copy the README records without an interface draft', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh'), { recursive: true, force: true })
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.html`\nTracked copy: `mockups/review.html`\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('maps an original mockup.html path recorded by the README to the tracked copy', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    write(root, `openspec/changes/${NAME}/mockups/dependencies-redesign.html`, '<html></html>\n')
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/dependencies-redesign/mockups.html`\n\n1. **Table.** Columns and groups match.\n',
    )
    write(root, `openspec/changes/${NAME}/proposal.md`, 'See mockups/README.md.\n')
    write(root, `openspec/changes/${NAME}/design.md`, 'Reference mockups/README.md.\n')
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        'The [mockup](../../mockups/dependencies-redesign.html) is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/dependencies-redesign.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses an empty tracked copy', () => {
    const root = workspace()
    captured(root)
    write(root, `openspec/changes/${NAME}/mockups/review.html`, '')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('is empty')
  })

  it('refuses a tracked copy whose content differs from the available original', () => {
    const root = workspace()
    captured(root)
    write(root, '.dsh/design/review.html', '<html>approved</html>\n')
    write(root, `openspec/changes/${NAME}/mockups/review.html`, '<html>stale</html>\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('differs from')
  })

  it('accepts a tracked copy whose content matches the available original', () => {
    const root = workspace()
    captured(root)
    write(root, '.dsh/design/review.html', '<html>approved</html>\n')
    write(root, `openspec/changes/${NAME}/mockups/review.html`, '<html>approved</html>\n')
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('reads Source and Tracked copy independently of their field order', () => {
    const sourceLine = 'Source: `.dsh/design/original.html`'
    const copyLine = 'Tracked copy: `mockups/review.html`'
    for (const fields of [
      [copyLine, sourceLine],
      [sourceLine, copyLine],
    ]) {
      const root = workspace()
      captured(root)
      rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
      write(root, '.dsh/design/original.html', 'approved-bytes')
      write(root, `openspec/changes/${NAME}/mockups/review.html`, 'stale-bytes')
      write(
        root,
        `openspec/changes/${NAME}/mockups/README.md`,
        `# Checklist\n\n${fields.join('\n\n')}\n\n1. **Table.** Columns and groups match.\n`,
      )
      expect(checkDesignMockups(root, NAME).problems.join('\n'), fields.join(' | ')).toContain(
        'differs from .dsh/design/original.html',
      )
    }
  })

  it('requires the exact recorded copy instead of a neighboring file', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    write(root, `openspec/changes/${NAME}/mockups/archived.html`, '<html></html>\n')
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.html`\nTracked copy: [mockup](mockups/review.html)\n\n1. **Table.** Columns and groups match.\n',
    )
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).not.toBeNull()
    expect(result.problems.join('\n')).toContain('missing mockup copy')
    expect(result.problems.join('\n')).toContain('review.html')
  })

  it('resolves reference-style links without trusting their labels', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/proposal.md`,
      '[mockups/review.html][backup]\n\n[backup]: mockups/review.html.bak\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `openspec/changes/${NAME}/proposal.md does not cite`,
    )
    write(
      root,
      `openspec/changes/${NAME}/proposal.md`,
      '[mockup][backup]\n\n[backup]: mockups/review.html\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts a section-fragment link to the tracked copy', () => {
    const root = workspace()
    captured(root)
    write(root, `openspec/changes/${NAME}/proposal.md`, '[mockup](mockups/review.html#design)\n')
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('supports an explicitly recorded copy with any extension', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    write(root, '.dsh/design/review.gif', 'gif-bytes')
    write(root, `openspec/changes/${NAME}/mockups/review.gif`, 'gif-bytes')
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.gif`\nTracked copy: `mockups/review.gif`\n\n1. **Table.** Columns and groups match.\n',
    )
    for (const artifact of ['proposal.md', 'design.md']) {
      write(root, `openspec/changes/${NAME}/${artifact}`, 'See mockups/review.gif.\n')
    }
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        'The mockups/review.gif is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the live implementation with mockups/review.gif at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('checks only a Markdown link target, never its label', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/proposal.md`,
      '[mockups/review.html](mockups/review.html.bak)\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `openspec/changes/${NAME}/proposal.md does not cite`,
    )
    write(root, `openspec/changes/${NAME}/proposal.md`, '[mockup](mockups/review.html)\n')
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('records a tracked copy path with spaces beside another image', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    write(root, `.dsh/design/mockups.html`, 'light-theme-bytes')
    write(root, `openspec/changes/${NAME}/mockups/Dark theme.png`, 'dark-theme-bytes')
    write(root, `openspec/changes/${NAME}/mockups/Light theme.png`, 'light-theme-bytes')
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/mockups.html`\nTracked copy: `mockups/Light theme.png`\n\n1. **Table.** Columns and groups match.\n',
    )
    write(root, `openspec/changes/${NAME}/proposal.md`, 'See mockups/README.md.\n')
    write(root, `openspec/changes/${NAME}/design.md`, 'Reference mockups/README.md.\n')
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        'The [mockup](<../../mockups/Light theme.png>) is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the live implementation with [mockup](<mockups/Light theme.png>) at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('supports a recorded webp mockup', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    write(root, '.dsh/design/review.webp', 'webp-bytes')
    write(root, `openspec/changes/${NAME}/mockups/review.webp`, 'webp-bytes')
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.webp`\n\n1. **Table.** Columns and groups match.\n',
    )
    for (const artifact of ['proposal.md', 'design.md']) {
      write(root, `openspec/changes/${NAME}/${artifact}`, 'See mockups/review.webp.\n')
    }
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        'The mockups/review.webp is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the live implementation with mockups/review.webp at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses a citation with a suffix after the mockup extension', () => {
    const root = workspace()
    captured(root)
    for (const reference of [
      'mockups/review.html.bak',
      'mockups/review.html.png',
      '../../mockups/review.html.bak',
    ]) {
      write(root, `openspec/changes/${NAME}/proposal.md`, `See ${reference}.\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), reference).toContain(
        `openspec/changes/${NAME}/proposal.md does not cite`,
      )
    }
  })

  it('supports a recorded PNG mockup with an identical tracked copy', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    write(root, `.dsh/design/review.png`, 'png-bytes')
    write(root, `openspec/changes/${NAME}/mockups/review.png`, 'png-bytes')
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.png`\n\n1. **Table.** Columns and groups match.\n',
    )
    for (const artifact of ['proposal.md', 'design.md']) {
      write(root, `openspec/changes/${NAME}/${artifact}`, 'See mockups/review.png.\n')
    }
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Visual contract',
        'The mockups/review.png is the visual contract; compare at 430, 500, and 700 px.',
        '',
      ].join('\n'),
    )
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/review.png at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses a missing checklist file and an empty or header-only checklist', () => {
    const missing = workspace()
    captured(missing)
    rmSync(join(missing, `openspec/changes/${NAME}/mockups/README.md`))
    expect(checkDesignMockups(missing, NAME).problems.join('\n')).toContain('README.md')

    const empty = workspace()
    captured(empty)
    write(empty, `openspec/changes/${NAME}/mockups/README.md`, '')
    expect(checkDesignMockups(empty, NAME).problems.join('\n')).toContain('no checklist item')

    const headerOnly = workspace()
    captured(headerOnly)
    write(
      headerOnly,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\n## What is the contract\n',
    )
    expect(checkDesignMockups(headerOnly, NAME).problems.join('\n')).toContain('no checklist item')
  })

  it('refuses a citation of another mockup file and names the artifact', () => {
    const root = workspace()
    captured(root)
    write(root, `openspec/changes/${NAME}/design.md`, 'Reference mockups/superseded.html.\n')
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain(`openspec/changes/${NAME}/design.md does not cite`)
    expect(problems).not.toContain('proposal.md does not cite')
  })

  it('refuses a missing Visual contract section even when another line mentions mockups/', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
      [
        '## ADDED Requirements',
        '',
        '### Requirement: Other',
        'The mockups/review.html is mentioned here outside a Visual contract.',
        '',
      ].join('\n'),
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no Visual contract requirement citing',
    )
  })

  it('refuses a free note line instead of a numbered visual verification task', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      'Reference: mockups/README.md (430, 500, and 700 px).\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a task that names widths other than the contract widths', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/review.html at 390, 500, and 700 px.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a task without an explicit implementation comparison', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Write mockups/README.md at 430, 500, and 700 px.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a checklist with only headings and empty checkbox markers', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\n## What is the contract\n\n- [ ]\n- [x]\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('no checklist item')
  })

  it('refuses a citation of a longer file name that only ends with the mockup name', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/proposal.md`,
      'See mockups/previous-review.html for the earlier design.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `openspec/changes/${NAME}/proposal.md does not cite`,
    )
  })

  it('reads no-space, shared-unit, and four-digit widths', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/specs/dashboard/spec.md`,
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
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/review.html at 430px, 500 and 1280 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])

    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with mockups/review.html at 430px and 500 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('accepts an explicit "visually verify that the implementation matches the mockup" task', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Visually verify that the implementation matches mockups/review.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts a compare-the-live-interface-with-the-mockup task', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the live Dependencies tab with mockups/review.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts a compare-the-live-implementation-against-the-mockup task', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the live implementation against mockups/review.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses a running-interface word supplied only by a mockup path', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare mockups/running-state.png with mockups/review.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a comparison of the archived panel instead of the implemented interface', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the archived panel mockup with mockups/review.html at 430, 500, and 700 px to document changes between the two designs.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a task whose object is only the checklist', () => {
    const root = workspace()
    captured(root)
    for (const task of [
      '- [ ] 1.1 Verify that mockups/README.md lists 430, 500, and 700 px.\n',
      '- [ ] 1.1 Compare the implementation with mockups/README.md at 430, 500, and 700 px.\n',
      '- [ ] 1.1 Verify that the checklist at mockups/README.md has 430, 500, and 700 px.\n',
    ]) {
      write(root, `openspec/changes/${NAME}/tasks.md`, task)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), task).toContain(
        'no numbered visual verification task',
      )
    }
  })

  it('reads a CRLF copy of the positive fixture', () => {
    const root = workspace()
    captured(root)
    crlf(root)
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts a design.md Visual contract when the change records skip_specs: true', () => {
    const root = workspace()
    capturedSkipSpecs(root)
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('accepts a skip_specs value with a trailing comment', () => {
    const root = workspace()
    capturedSkipSpecs(root)
    write(root, `openspec/changes/${NAME}/.openspec.yaml`, 'skip_specs: true # visual-only\n')
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('does not read a skip_specs line inside a YAML text block', () => {
    const root = workspace()
    capturedSkipSpecs(root)
    write(
      root,
      `openspec/changes/${NAME}/.openspec.yaml`,
      'schema: spec-driven\nnotes: |\n  skip_specs: true\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no Visual contract requirement citing',
    )
  })

  it('refuses a skip_specs change whose design.md has no Visual contract', () => {
    const root = workspace()
    capturedSkipSpecs(root)
    write(
      root,
      `openspec/changes/${NAME}/design.md`,
      '# Design\n\nReference mockups/review.html.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'design.md has no Visual contract section',
    )
  })

  it('refuses a copy outside mockups/ or README.md as the copy', () => {
    const external = workspace()
    captured(external)
    rmSync(join(external, '.dsh/workflows'), { recursive: true, force: true })
    write(external, '.dsh/design/review.html', 'external-bytes')
    write(
      external,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.html`\nTracked copy: `.dsh/design/review.html`\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(external, NAME).problems.join('\n')).toContain(
      'must be a distinct regular file inside',
    )

    const readmeCopy = workspace()
    captured(readmeCopy)
    rmSync(join(readmeCopy, '.dsh/workflows'), { recursive: true, force: true })
    write(
      readmeCopy,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.html`\nTracked copy: `mockups/README.md`\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(readmeCopy, NAME).problems.join('\n')).toContain(
      'must be a distinct regular file inside',
    )
  })

  it('uses a Markdown target before an inline-code label in Tracked copy', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.html`\nTracked copy: [`review.html`](mockups/approved.html)\n\n1. **Table.** Columns and groups match.\n',
    )
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain('missing mockup copy')
    expect(problems).toContain('approved.html')
  })

  it('resolves shortcut and collapsed reference links without trusting labels', () => {
    const root = workspace()
    captured(root)
    const proposal = `openspec/changes/${NAME}/proposal.md`
    for (const [usage, definition] of [
      ['[mockups/review.html]', '[mockups/review.html]: mockups/review.html.bak'],
      ['[mockup][]', '[mockup]: mockups/review.html.bak'],
    ] as const) {
      write(root, proposal, `${usage}\n\n${definition}\n`)
      expect(checkDesignMockups(root, NAME).problems.join('\n'), usage).toContain(
        `openspec/changes/${NAME}/proposal.md does not cite`,
      )
    }
    for (const [usage, definition] of [
      ['[mockup]', '[mockup]: mockups/review.html'],
      ['[mockup][]', '[mockup]: mockups/review.html'],
    ] as const) {
      write(root, proposal, `${usage}\n\n${definition}\n`)
      expect(checkDesignMockups(root, NAME).problems, usage).toEqual([])
    }
  })

  it('resolves adjacent reference definitions and definitions after the tasks', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/proposal.md`,
      '[mockup][design]\n\n[design]: mockups/review.html\n[backup]: mockups/review.html.bak\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare the implementation with [mockup][design] at 430, 500, and 700 px in both themes.\n\n[design]: mockups/review.html\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('strips matching outer quotes from a recorded copy value', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh/workflows'), { recursive: true, force: true })
    write(
      root,
      `openspec/changes/${NAME}/mockups/README.md`,
      '# Checklist\n\nSource: `.dsh/design/review.html`\nTracked copy: "mockups/review.html"\n\n1. **Table.** Columns and groups match.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('keeps a Markdown link label as the interface description', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare [live implementation](http://localhost:3000) with mockups/review.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
  })

  it('refuses a bare media filename as the interface marker', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Compare running-state.png with mockups/review.html at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'no numbered visual verification task',
    )
  })

  it('refuses a non-kebab-case change name', () => {
    expect(() => checkDesignMockups(workspace(), '../escape')).toThrow(/kebab-case/u)
  })
})
