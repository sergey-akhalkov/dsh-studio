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
  write(root, `openspec/changes/${NAME}/mockups/README.md`, '# Checklist\n')
  write(root, `openspec/changes/${NAME}/proposal.md`, 'See mockups/review.html.\n')
  write(root, `openspec/changes/${NAME}/design.md`, 'Reference mockups/review.html.\n')
  write(
    root,
    `openspec/changes/${NAME}/specs/dashboard/spec.md`,
    'The mockups/review.html is the contract.\n',
  )
  write(
    root,
    `openspec/changes/${NAME}/tasks.md`,
    '- [ ] 1.1 Compare with mockups/README.md at 430, 500, and 700 px in both themes.\n',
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

  it('refuses a missing checklist', () => {
    const root = workspace()
    captured(root)
    rmSync(join(root, `openspec/changes/${NAME}/mockups/README.md`))
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('missing ')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain('README.md')
  })

  it('refuses a missing citation and names the artifact', () => {
    const root = workspace()
    captured(root)
    write(root, `openspec/changes/${NAME}/design.md`, 'No reference here.\n')
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain(`openspec/changes/${NAME}/design.md does not cite mockups/`)
    expect(problems).not.toContain('proposal.md does not cite')
  })

  it('refuses a missing delta-spec citation', () => {
    const root = workspace()
    captured(root)
    write(root, `openspec/changes/${NAME}/specs/dashboard/spec.md`, 'No reference here.\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      'delta spec does not cite mockups/',
    )
  })

  it('refuses a missing visual verification task and names the remedy', () => {
    const root = workspace()
    captured(root)
    write(root, `openspec/changes/${NAME}/tasks.md`, '- [ ] 1.1 Write mockups/README.md.\n')
    const problems = checkDesignMockups(root, NAME).problems.join('\n')
    expect(problems).toContain('no visual verification task')
    expect(problems).toContain('430, 500, and 700 px')
  })

  it('refuses a non-kebab-case change name', () => {
    expect(() => checkDesignMockups(workspace(), '../escape')).toThrow(/kebab-case/u)
  })
})
