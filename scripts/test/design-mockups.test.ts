import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

  it('refuses a non-kebab-case change name', () => {
    expect(() => checkDesignMockups(workspace(), '../escape')).toThrow(/kebab-case/u)
  })
})
