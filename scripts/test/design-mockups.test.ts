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

const CHANGE_DIR = `openspec/changes/${NAME}`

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

  it('refuses link-only citations and fenced-code citations', () => {
    const root = workspace()
    captured(root)
    write(root, `${CHANGE_DIR}/proposal.md`, '[mockup](mockups/review.html)\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/proposal.md does not name`,
    )
    write(root, `${CHANGE_DIR}/proposal.md`, '```md\nmockups/review.html\n```\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/proposal.md does not name`,
    )
    write(root, `${CHANGE_DIR}/proposal.md`, '[mockup][id]\n\n[id]: mockups/review.html\n')
    expect(checkDesignMockups(root, NAME).problems.join('\n')).toContain(
      `${CHANGE_DIR}/proposal.md does not name`,
    )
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
