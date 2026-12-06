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
    '# Checklist\n\n1. **Right-sidebar tab.** The title and purpose line match.\n2. **Table.** Columns and groups match.\n',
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

  it('reads a copy already present when no interface draft is available', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, '.dsh'), { recursive: true, force: true })
    const result = checkDesignMockups(root, NAME)
    expect(result.recorded).toBe(`openspec/changes/${NAME}/mockups/review.html`)
    expect(result.problems).toEqual([])
  })

  it('refuses a missing copy and names the remedy', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, `openspec/changes/${NAME}/mockups/review.html`))
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain('missing mockup copy')
    expect(problems).toContain('copy .dsh/design/review.html')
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

  it('accepts an explicit "visually verify that the implementation matches" task', () => {
    const root = workspace()
    captured(root)
    write(
      root,
      `openspec/changes/${NAME}/tasks.md`,
      '- [ ] 1.1 Visually verify that the implementation matches mockups/README.md at 430, 500, and 700 px in both themes.\n',
    )
    expect(checkDesignMockups(root, NAME).problems).toEqual([])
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

  it('refuses a non-kebab-case change name', () => {
    expect(() => checkDesignMockups(workspace(), '../escape')).toThrow(/kebab-case/u)
  })
})
