import { describe, expect, it } from 'vitest'
import { type Command, checkAutomatedRelease } from '../check-automated-release.ts'
import {
  parseReleaseCommitMessage,
  releaseCommitMessage,
  validateAutomatedReleaseCommit,
} from '../lib/release-commit.ts'
import { renderReleaseNotes } from '../lib/release-notes.ts'

const SHA = 'a1'.repeat(20)
const PARENT = 'b2'.repeat(20)
const BASE = 'c3'.repeat(20)
const NOTES = `# dsh-studio 1.2.4\n\nA patch release.\n\n## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`

function notesWithIssues(issues: readonly number[], repository = 'owner/repo'): string {
  const section =
    issues.length === 0
      ? ''
      : `## Completed issues\n\n${issues
          .map((issue) => `- [#${issue}](https://github.com/${repository}/issues/${issue})`)
          .join('\n')}\n\n`
  return `# dsh-studio 1.2.4\n\nA patch release.\n\n${section}## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`
}

function messageFor(version = '1.2.4', baseline = 'v1.2.3', head = PARENT): string {
  return releaseCommitMessage({ version, baselineTag: baseline, head })
}

interface FixtureInput {
  readonly message: string
  readonly version?: string
  readonly parentVersion?: string
  readonly files?: Readonly<Record<string, string>>
  readonly tags?: Readonly<Record<string, string | undefined>>
  readonly parents?: string
  readonly baselineAncestor?: boolean
  readonly archived?: Readonly<Record<string, string>>
}

function fixture(input: FixtureInput): Command {
  const version = input.version ?? '1.2.4'
  const parentVersion = input.parentVersion ?? '1.2.3'
  const files = input.files ?? {
    'packages/setup/package.json': JSON.stringify({ version }),
    'package.json': JSON.stringify({ version }),
    [`release-notes/v${version}.md`]: NOTES,
  }
  const tags = input.tags ?? {}
  return (command, args) => {
    if (command !== 'git') return { status: 1, stdout: '', stderr: `unexpected ${command}` }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return { status: 0, stdout: `${SHA}\n`, stderr: '' }
    }
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const ref = args[3] ?? ''
      const tag = /^refs\/tags\/(v[^^{]+)/u.exec(ref)?.[1]
      const target = tag === undefined ? undefined : tags[tag]
      return target === undefined
        ? { status: 1, stdout: '', stderr: '' }
        : { status: 0, stdout: `${target}\n`, stderr: '' }
    }
    if (args[0] === 'show' && args[1] === '-s') {
      return { status: 0, stdout: input.message, stderr: '' }
    }
    if (args[0] === 'rev-list') {
      return { status: 0, stdout: input.parents ?? `${SHA} ${PARENT}\n`, stderr: '' }
    }
    if (args[0] === 'log' && args.includes('--diff-filter=A')) {
      const archived = Object.keys(input.archived ?? {})
      return {
        status: 0,
        stdout: archived.map((path) => `${path}\n`).join(''),
        stderr: '',
      }
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      return input.baselineAncestor === false
        ? { status: 1, stdout: '', stderr: '' }
        : { status: 0, stdout: '', stderr: '' }
    }
    if (args[0] === 'show') {
      const spec = args[1] ?? ''
      const separator = spec.indexOf(':')
      const revision = spec.slice(0, separator)
      const path = spec.slice(separator + 1)
      if (revision === PARENT) {
        const parentFile = files[`parent:${path}`] ?? input.archived?.[path]
        if (parentFile !== undefined) return { status: 0, stdout: parentFile, stderr: '' }
        if (path === 'packages/setup/package.json') {
          return {
            status: 0,
            stdout: JSON.stringify({ version: parentVersion }),
            stderr: '',
          }
        }
        return { status: 1, stdout: '', stderr: 'missing' }
      }
      const content = files[path]
      return content === undefined
        ? { status: 1, stdout: '', stderr: 'missing' }
        : { status: 0, stdout: content, stderr: '' }
    }
    return { status: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` }
  }
}

describe('release commit message parsing', () => {
  it('builds and parses the exact three trailers', () => {
    const message = messageFor()
    expect(message).toBe(
      `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${PARENT}\n`,
    )
    expect(parseReleaseCommitMessage(message)).toEqual({
      kind: 'automated',
      trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT },
    })
  })

  it('keeps manual messages manual and rejects automated-shaped messages without valid trailers', () => {
    expect(parseReleaseCommitMessage('feat: add a capability\n')).toEqual({ kind: 'manual' })
    expect(parseReleaseCommitMessage('Release v1.2.4\n')).toEqual({ kind: 'manual' })
    expect(parseReleaseCommitMessage('release: 1.2.4\n')).toEqual({ kind: 'manual' })
    expect(parseReleaseCommitMessage('release: 6.1.0\n')).toEqual({ kind: 'manual' })
    expect(parseReleaseCommitMessage('release: 1.2.4\n', { automatedSender: true })).toMatchObject({
      kind: 'malformed',
    })
    expect(parseReleaseCommitMessage('release: 1.2.4\n\nBacklog-Release: 1.2.4\n')).toMatchObject({
      kind: 'malformed',
    })
    expect(
      parseReleaseCommitMessage(
        `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: 1.2.3\nRelease-Head: ${PARENT}\n`,
      ),
    ).toMatchObject({ kind: 'malformed' })
    expect(
      parseReleaseCommitMessage(
        `release: 1.2.5\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${PARENT}\n`,
      ),
    ).toMatchObject({ kind: 'malformed' })
  })

  it('accepts an optional occurrence trailer and rejects a malformed or duplicate one', () => {
    expect(
      releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: PARENT,
        occurrence: '2026-12-16',
      }),
    ).toBe(
      `release: 1.2.4\n\nBacklog-Release: 1.2.4\nRelease-Base: v1.2.3\nRelease-Head: ${PARENT}\nBacklog-Occurrence: 2026-12-16\n`,
    )
    expect(
      parseReleaseCommitMessage(
        messageFor().replace(
          `Release-Head: ${PARENT}\n`,
          `Release-Head: ${PARENT}\nBacklog-Occurrence: 2026-12-16\n`,
        ),
      ),
    ).toEqual({
      kind: 'automated',
      trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT, occurrence: '2026-12-16' },
    })
    expect(
      parseReleaseCommitMessage(`${messageFor()}Backlog-Occurrence: 16/12/2026\n`),
    ).toMatchObject({
      kind: 'malformed',
    })
    expect(
      parseReleaseCommitMessage(
        `${messageFor()}Backlog-Occurrence: 2026-12-16\nBacklog-Occurrence: 2026-12-17\n`,
      ),
    ).toMatchObject({ kind: 'malformed' })
  })

  it('records pinned excluded issues in an optional trailer and rejects malformed lists', () => {
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      occurrence: '2026-12-16',
      excludedIssues: [9, 7, 7],
    })
    expect(message).toContain('Backlog-Occurrence: 2026-12-16\nRelease-Excluded-Issues: 7, 9\n')
    expect(parseReleaseCommitMessage(message)).toEqual({
      kind: 'automated',
      trailers: {
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: PARENT,
        occurrence: '2026-12-16',
        excludedIssues: [7, 9],
      },
    })
    for (const trailer of [
      'Release-Excluded-Issues: \n',
      'Release-Excluded-Issues: 0\n',
      'Release-Excluded-Issues: 9, 7\n',
      'Release-Excluded-Issues: 7, 7\n',
      'Release-Excluded-Issues: 7\nRelease-Excluded-Issues: 8\n',
    ]) {
      expect(parseReleaseCommitMessage(`${messageFor()}${trailer}`)).toMatchObject({
        kind: 'malformed',
      })
    }
  })

  it('enforces the exact eligible issue link set with pinned exclusions', () => {
    const trailers = {
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    }
    const base = {
      trailers,
      message: releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: PARENT,
        excludedIssues: [8],
      }),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [7, 8],
    }
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: notesWithIssues([7]) })).toEqual(
      [],
    )
    expect(
      validateAutomatedReleaseCommit({ ...base, notesContent: notesWithIssues([7, 8]) }).join(' '),
    ).toMatch(/unexpected issue #8/u)
    expect(
      validateAutomatedReleaseCommit({ ...base, notesContent: notesWithIssues([]) }).join(' '),
    ).toMatch(/omit the eligible issue #7/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        completedIssues: [7],
        notesContent: notesWithIssues([7]),
      }).join(' '),
    ).toMatch(/not a completed issue of the release window/u)
  })

  it('validates version transition, parent, baseline tag, and notes', () => {
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT }
    const base = {
      trailers,
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      notesContent: NOTES,
      repository: 'owner/repo',
      completedIssues: [],
    }
    expect(validateAutomatedReleaseCommit(base)).toEqual([])
    expect(validateAutomatedReleaseCommit({ ...base, version: '1.2.5' }).join(' ')).toMatch(
      /does not match the repository version/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, parentVersion: '1.2.2' }).join(' ')).toMatch(
      /parent version/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, baselineTagExists: false }).join(' ')).toMatch(
      /does not exist/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, baselineAncestor: false }).join(' ')).toMatch(
      /does not point into the history of Release-Head/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, soleParent: false }).join(' ')).toMatch(
      /single-parent/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, parentCommit: SHA }).join(' ')).toMatch(
      /Release-Head/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: undefined }).join(' ')).toMatch(
      /notes file .* is missing/u,
    )
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: ' ' }).join(' ')).toMatch(
      /empty/u,
    )
    expect(
      validateAutomatedReleaseCommit({ ...base, notesContent: '# other\n' }).join(' '),
    ).toMatch(/do not name the release version/u)
    expect(
      validateAutomatedReleaseCommit({ ...base, notesContent: '# dsh-studio 1.2.4\n' }).join(' '),
    ).toMatch(/comparison section/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        notesContent: NOTES.replace('# dsh-studio 1.2.4', '# dsh-studio 1.2.40'),
      }).join(' '),
    ).toMatch(/do not name the release version/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        notesContent: '# dsh-studio 1.2.4\n\n## Comparison\n\n',
      }).join(' '),
    ).toMatch(/comparison link|comparison section/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        notesContent: NOTES.replace(`v1.2.3...${PARENT}`, `v1.2.2...${PARENT}`),
      }).join(' '),
    ).toMatch(/comparison link/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        notesContent: NOTES.replace(`...${PARENT}`, `...${SHA}`),
      }).join(' '),
    ).toMatch(/comparison link/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        repository: 'other/repo',
      }).join(' '),
    ).toMatch(/comparison link/u)
    expect(
      validateAutomatedReleaseCommit({
        ...base,
        trailers: { ...trailers, version: '2.0.0' },
        version: '2.0.0',
        notesContent: NOTES.replaceAll('1.2.4', '2.0.0'),
      }).join(' '),
    ).toMatch(/not the next patch or minor/u)
  })
  it('rejects summary markup, automatic links, unresolved entities, and product-only names', () => {
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT }
    const base = {
      trailers,
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    for (const summary of [
      'Fixed export.\n---',
      'Fixed export.\n===',
      'Fixed export at www.example.com today.',
      '&and; &or;',
      'Windows Server',
      'Windows Server support.',
      'Windows Server and Microsoft Excel.',
      'Windows Server. Windows Server.',
      'Windows Defender and Microsoft Excel.',
      'Windows Defender. Windows Defender.',
      'My Files and Microsoft Excel.',
      'Build Tools for Visual Studio.',
      'Advanced Installer and Visual Studio.',
      'Advanced Installer update.',
      'Advanced Installer. Advanced Installer.',
      'Updated Microsoft Excel.',
      'Process Explorer update.',
      'Open WebUI support.',
      'Updates Publisher support.',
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
      '**Fixed export** with _Excel_.',
      '+\nFixed CSV export.',
      '1.\nFixed CSV export.',
      'Fixed CSV export.\r## Unexpected',
      ' \tFixed CSV export.',
      'Windows. Word. pnpm.',
      'Исправлен экспорт CSV в Microsoft Excel Online.',
    ]) {
      const notes = NOTES.replace('A patch release.', summary)
      expect(
        validateAutomatedReleaseCommit({ ...base, notesContent: notes }).length,
      ).toBeGreaterThan(0)
      const result = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
        }),
      })
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
    for (const summary of [
      'Fixed export.',
      'Fixed export for «КонсультантПлюс».',
      'CSV Export works.',
      'Windows (CSV export).',
      'CSV export (Windows).',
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
      expect(
        validateAutomatedReleaseCommit({
          ...base,
          notesContent: NOTES.replace('A patch release.', summary),
        }),
      ).toEqual([])
      const safe = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': NOTES.replace('A patch release.', summary),
          },
        }),
      })
      expect(safe.code).toBe(0)
      expect(safe.outputs.publish).toBe('true')
    }
  })

  it('accepts canonical sanitized inventory entries and rejects raw www, email, or links in both sections', () => {
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT }
    const base = {
      trailers,
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    const changesLine = '- #19 Fix export via'
    const bareChangesLine = '- #20'
    const directLine = `- \`${PARENT.slice(0, 12)}\` docs: describe release via`
    const bareDirectLine = `- \`${BASE.slice(0, 12)}\``
    const inventoryNotes = (changes: string, direct: string): string =>
      '# dsh-studio 1.2.4\n\nA patch release.\n\n' +
      `## Changes\n\n${changes}\n\n## Direct commits\n\n${direct}\n\n` +
      `## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`
    const canonical = inventoryNotes(
      [changesLine, bareChangesLine].join('\n'),
      [directLine, bareDirectLine].join('\n'),
    )
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: canonical })).toEqual([])
    const accepted = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'release-notes/v1.2.4.md': canonical,
        },
      }),
    })
    expect(accepted.code).toBe(0)
    expect(accepted.outputs.publish).toBe('true')
    for (const [injectedChanges, injectedDirect, problem] of [
      [
        `${changesLine} www.example.com`,
        directLine,
        'the changes section carries an unexpected line',
      ],
      [
        `${changesLine} user@example.com`,
        directLine,
        'the changes section carries an unexpected line',
      ],
      [
        `${changesLine} https://example.com`,
        directLine,
        'the changes section carries an unexpected line',
      ],
      [
        `${changesLine} [docs](https://example.com)`,
        directLine,
        'the changes section carries an unexpected line',
      ],
      [
        changesLine,
        `${directLine} www.example.com`,
        'the direct-commits section carries an unexpected line',
      ],
      [
        changesLine,
        `${directLine} user@example.com`,
        'the direct-commits section carries an unexpected line',
      ],
      [
        changesLine,
        `${directLine} https://example.com`,
        'the direct-commits section carries an unexpected line',
      ],
      [
        changesLine,
        `${directLine} [docs](https://example.com)`,
        'the direct-commits section carries an unexpected line',
      ],
    ] as const) {
      const notes = inventoryNotes(
        [injectedChanges, bareChangesLine].join('\n'),
        [injectedDirect, bareDirectLine].join('\n'),
      )
      expect(validateAutomatedReleaseCommit({ ...base, notesContent: notes })).toContain(problem)
      const rejected = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
        }),
      })
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
      expect(rejected.errors.join(' ')).toContain(problem)
    }
  })

  it('accepts canonical notes and rejects prefix HTML or a duplicate Changes section with a foreign issue link', () => {
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT }
    const base = {
      trailers,
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    const withChanges =
      '# dsh-studio 1.2.4\n\nA patch release.\n\n## Changes\n\n- `alpha` (`openspec/changes/archive/2026-11-24-alpha`)\n\n## Comparison\n\n' +
      `[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: withChanges })).toEqual([])
    for (const notes of [
      `<pre>\n${withChanges}`,
      `${withChanges}\n## Changes\n\n- [#8](/owner/repo/issues/8)\n`,
    ]) {
      expect(
        validateAutomatedReleaseCommit({ ...base, notesContent: notes }).length,
      ).toBeGreaterThan(0)
      const result = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
        }),
      })
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
  })

  it('rejects noncanonical release inventory text and accepts canonical bare entries', () => {
    const canonical =
      '# dsh-studio 1.2.4\n\nFixed export.\n\n## Changes\n\n- #42\n\n## Direct commits\n\n- `' +
      SHA.slice(0, 12) +
      '`\n\n## Comparison\n\n[v1.2.3...' +
      PARENT.slice(0, 12) +
      '](https://github.com/owner/repo/compare/v1.2.3...' +
      PARENT +
      ')\n'
    const run = (notes: string) =>
      check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
        }),
      })
    const valid = run(canonical)
    expect(valid.code).toBe(0)
    expect(valid.outputs.publish).toBe('true')
    for (const notes of [
      canonical.replace('- #42', '- #42 www.example.com'),
      canonical.replace('- #42', '- #42 name@example.com'),
      canonical.replace(`- \`${SHA.slice(0, 12)}\``, `- \`${SHA.slice(0, 12)}\` www.example.com`),
    ]) {
      const result = run(notes)
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
  })

  const canonicalNotes = `# dsh-studio 1.2.4\n\nFixed export.\n\n## Direct commits\n\n- \`${PARENT.slice(0, 12)}\` fix: read fixtures/issues/123.json\n\n## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`
  const baseInput = {
    trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT },
    message: messageFor(),
    version: '1.2.4',
    parentVersion: '1.2.3',
    baselineTagExists: true,
    soleParent: true,
    parentCommit: PARENT,
    repository: 'owner/repo',
    completedIssues: [] as number[],
  }
  const runNotes = (notes: string) =>
    check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'release-notes/v1.2.4.md': notes,
        },
      }),
    })

  it('publishes canonical file-path commit subjects and rejects genuine foreign issue links', () => {
    expect(validateAutomatedReleaseCommit({ ...baseInput, notesContent: canonicalNotes })).toEqual(
      [],
    )
    const published = runNotes(canonicalNotes)
    expect(published.code).toBe(0)
    expect(published.outputs.publish).toBe('true')
    const pathSummary = canonicalNotes.replace(
      'Fixed export.',
      'Fixed export. See fixtures/issues/123.json.',
    )
    expect(validateAutomatedReleaseCommit({ ...baseInput, notesContent: pathSummary })).toEqual([])
    const summaryPublished = runNotes(pathSummary)
    expect(summaryPublished.code).toBe(0)
    expect(summaryPublished.outputs.publish).toBe('true')
    for (const summary of [
      'Fixed export. See https://github.com/owner/repo/issues/9.',
      'Fixed export. See https://github.com/other/repo/issues/9.',
      'Fixed export. See github.com/owner/repo/issues/9.',
    ]) {
      const notes = canonicalNotes.replace('Fixed export.', summary)
      expect(
        validateAutomatedReleaseCommit({ ...baseInput, notesContent: notes }).length,
      ).toBeGreaterThan(0)
      const rejected = runNotes(notes)
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
    const withIssueSection = canonicalNotes.replace(
      '## Direct commits',
      '## Completed issues\n\n- [#9](https://github.com/other/repo/issues/9)\n\n## Direct commits',
    )
    expect(
      validateAutomatedReleaseCommit({ ...baseInput, notesContent: withIssueSection }).length,
    ).toBeGreaterThan(0)
    expect(runNotes(withIssueSection).code).toBe(1)
  })

  it('rejects prototype entity names and entity-encoded URLs in prepared notes', () => {
    for (const summary of [
      '&constructor;',
      '&CONSTRUCTOR;',
      '&toString;',
      'Fixed export. See www&period;example.com',
      'Fixed export. See https&colon;//github.com/owner/project/issues&sol;999.',
    ]) {
      const notes = NOTES.replace('A patch release.', summary)
      expect(
        validateAutomatedReleaseCommit({ ...baseInput, notesContent: notes }).length,
      ).toBeGreaterThan(0)
      const rejected = runNotes(notes)
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
    const entityInventory = canonicalNotes.replace(
      'fix: read fixtures/issues/123.json',
      'Fix export via www&period;example.com',
    )
    expect(
      validateAutomatedReleaseCommit({ ...baseInput, notesContent: entityInventory }).length,
    ).toBeGreaterThan(0)
    expect(runNotes(entityInventory).code).toBe(1)
  })

  it('enforces section bodies, blank-line separators, and empty-release issue absence', () => {
    for (const notes of [
      canonicalNotes.replace('## Direct commits', '## Completed issues\n\n## Direct commits'),
      canonicalNotes.replace('\n\n## Comparison', '\n## Comparison'),
      canonicalNotes.replace('## Direct commits', '## Changes\n\n## Direct commits'),
      canonicalNotes.replace(
        `- \`${PARENT.slice(0, 12)}\` fix: read fixtures/issues/123.json\n\n`,
        '',
      ),
    ]) {
      expect(notes).not.toBe(canonicalNotes)
      expect(
        validateAutomatedReleaseCommit({ ...baseInput, notesContent: notes }).length,
      ).toBeGreaterThan(0)
      const rejected = runNotes(notes)
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
  })

  it('rejects Markdown emphasis in canonical inventory text while accepting sanitized entries', () => {
    const directEntry = `- \`${PARENT.slice(0, 12)}\` fix: read fixtures/issues/123.json`
    const emphasized = canonicalNotes.replace(
      directEntry,
      `- \`${PARENT.slice(0, 12)}\` **Fix export** for _CSV_`,
    )
    expect(
      validateAutomatedReleaseCommit({ ...baseInput, notesContent: emphasized }).length,
    ).toBeGreaterThan(0)
    const rejected = runNotes(emphasized)
    expect(rejected.code).toBe(1)
    expect(rejected.outputs).toEqual({})
    const withChanges = emphasized.replace(
      '## Direct commits',
      '## Changes\n\n- #42 **Fix export**\n\n## Direct commits',
    )
    expect(
      validateAutomatedReleaseCommit({ ...baseInput, notesContent: withChanges }).length,
    ).toBeGreaterThan(0)
    expect(runNotes(withChanges).code).toBe(1)
    const sanitized = canonicalNotes
      .replace(directEntry, `- \`${PARENT.slice(0, 12)}\` Fix export for CSV`)
      .replace('## Direct commits', '## Changes\n\n- #42 Fix export\n\n## Direct commits')
    expect(validateAutomatedReleaseCommit({ ...baseInput, notesContent: sanitized })).toEqual([])
    const accepted = runNotes(sanitized)
    expect(accepted.code).toBe(0)
    expect(accepted.outputs.publish).toBe('true')
  })

  it('accepts rendered notes with bare entries for emphasized URL inventory text and empty issues', () => {
    const direct = 'd4'.repeat(20)
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [
        { number: 42, title: '_https://example.com_', automation: false },
        { number: 43, title: '__www.example.com__', automation: false },
      ],
      commits: [
        { sha: direct, subject: '__www.example.com__', path: 'direct' as const },
        { sha: BASE, subject: '_https://example.com_', path: 'direct' as const },
      ],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const notes = renderReleaseNotes(evidence, 'Fixed export.')
    expect(notes).toContain('## Changes\n\n- #42\n- #43\n')
    expect(notes).toContain(
      `## Direct commits\n\n- \`${direct.slice(0, 12)}\`\n- \`${BASE.slice(0, 12)}\`\n`,
    )
    expect(notes).not.toMatch(/example\.com/u)
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT }
    const base = {
      trailers,
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: notes })).toEqual([])
    const accepted = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'release-notes/v1.2.4.md': notes,
        },
      }),
    })
    expect(accepted.code).toBe(0)
    expect(accepted.outputs.publish).toBe('true')
    for (const mutated of [
      notes.replace('- #42', '- #42 _https://example.com_'),
      notes.replace('- #43', '- #43 __www.example.com__'),
      notes.replace(
        `- \`${direct.slice(0, 12)}\``,
        `- \`${direct.slice(0, 12)}\` __www.example.com__`,
      ),
      notes.replace(
        `- \`${BASE.slice(0, 12)}\``,
        `- \`${BASE.slice(0, 12)}\` _https://example.com_`,
      ),
      notes.replace('- #42', '- #42 https://example.com'),
      notes.replace(`- \`${direct.slice(0, 12)}\``, `- \`${direct.slice(0, 12)}\` www.example.com`),
    ]) {
      expect(
        validateAutomatedReleaseCommit({ ...base, notesContent: mutated }).length,
      ).toBeGreaterThan(0)
      const rejected = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': mutated,
          },
        }),
      })
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
  })
})

function check(options: Parameters<typeof checkAutomatedRelease>[0] = {}) {
  return checkAutomatedRelease({ repository: 'owner/repo', automatedSender: false, ...options })
}

describe('release workflow commit gate', () => {
  it('publishes a valid automated release commit on its tracked notes', () => {
    const result = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({
      automated: 'true',
      baseline_tag: 'v1.2.3',
      release_head: PARENT,
      version: '1.2.4',
      channel: 'stable',
      previous_version: '1.2.3',
      release_sha: SHA,
      publish: 'true',
    })
  })

  it.each([
    [
      'missing trailers from an automated sender',
      'release: 1.2.4\n',
      /without valid automated release metadata|malformed/u,
    ],
    ['missing notes', messageFor(), /notes file .* is missing/u],
    ['version mismatch', messageFor('1.2.5'), /does not match the repository version/u],
    [
      'parent mismatch',
      messageFor('1.2.4', 'v1.2.3', SHA),
      /not the sole child|does not match Release-Head/u,
    ],
  ])('refuses a malformed automated commit: %s', (_label, message, expected) => {
    const result = check({
      command: fixture({
        message,
        files:
          _label === 'missing notes'
            ? {
                'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
                'package.json': JSON.stringify({ version: '1.2.4' }),
              }
            : undefined,
        tags: { 'v1.2.3': BASE },
      }),
      ...(_label === 'missing trailers from an automated sender' ? { automatedSender: true } : {}),
    })
    expect(result.code).toBe(1)
    expect(result.errors.join(' ')).toMatch(expected)
    expect(result.outputs).toEqual({})
  })

  it('fails when the released tag points at another commit and allows a same-SHA tag only without republishing', () => {
    const foreign = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE, 'v1.2.4': PARENT },
      }),
    })
    expect(foreign.code).toBe(1)
    expect(foreign.errors.join(' ')).toMatch(/points to/u)
    const same = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE, 'v1.2.4': SHA },
      }),
    })
    expect(same.code).toBe(0)
    expect(same.outputs['publish']).toBe('false')
    expect(same.outputs['baseline_tag']).toBe('v1.2.3')
    expect(same.outputs['release_head']).toBe(PARENT)
  })

  it('publishes a manual version-changing commit once and not a later ordinary push', () => {
    const manual = check({
      command: fixture({
        message: 'Release v1.2.4\n',
        tags: { 'v1.2.3': BASE },
      }),
    })
    expect(manual.code).toBe(0)
    expect(manual.outputs).not.toHaveProperty('baseline_tag')
    expect(manual.outputs).not.toHaveProperty('release_head')
    expect(manual.outputs).toMatchObject({
      automated: 'false',
      version: '1.2.4',
      previous_version: '1.2.3',
      release_sha: SHA,
      publish: 'true',
    })
    expect(manual.outputs).not.toHaveProperty('baseline_tag')
    const ordinary = check({
      command: fixture({
        message: 'docs: follow-up\n',
        version: '1.2.4',
        parentVersion: '1.2.4',
        tags: { 'v1.2.3': BASE, 'v1.2.4': SHA },
      }),
    })
    expect(ordinary.code).toBe(0)
    expect(ordinary.outputs).toMatchObject({
      automated: 'false',
      version: '1.2.4',
      previous_version: '1.2.4',
      publish: 'false',
    })
  })

  it('requires automated metadata from an automated sender regardless of the subject spelling', () => {
    for (const message of ['release:1.2.4\n', 'Release v1.2.4\n']) {
      const result = check({
        automatedSender: true,
        command: fixture({ message, tags: { 'v1.2.3': BASE } }),
      })
      expect(result.code).toBe(1)
      expect(result.errors.join(' ')).toMatch(/automated sender changed the release version/u)
    }
  })

  it('refuses new manual publication for legacy or unsupported channels while reading history', () => {
    for (const version of [
      '1.2.4-beta-test.1',
      '1.2.4+build.1',
      '11.1.0-rc142',
      '11.1.0-alpha.0',
    ]) {
      const result = check({
        command: fixture({
          message: 'Release candidate\n',
          version,
          tags: { 'v1.2.3': BASE },
        }),
      })
      expect(result.code).toBe(1)
      expect(result.errors.join(' ')).toContain('not an alpha, rc or stable release channel')
    }
    for (const version of ['1.2.4-beta-test.1', '11.1.0-rc142']) {
      const result = check({
        command: fixture({
          message: 'docs: follow-up\n',
          version,
          parentVersion: version,
          tags: { 'v1.2.3': BASE, [`v${version}`]: SHA },
        }),
      })
      expect(result.code).toBe(0)
      expect(result.outputs).toMatchObject({ version, publish: 'false' })
    }
  })

  it('refuses an automated Release-Base tag whose commit is outside Release-Head history', () => {
    const result = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
        baselineAncestor: false,
      }),
    })
    expect(result.code).toBe(1)
    expect(result.errors.join(' ')).toMatch(/does not point into the history/u)
  })

  it('keeps the historical manual release subject on the generated-notes path', () => {
    const manual = check({
      command: fixture({
        message: 'release: 6.1.0\n',
        version: '6.1.0',
        parentVersion: '6.0.1',
        tags: { 'v6.0.1': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '6.1.0' }),
          'package.json': JSON.stringify({ version: '6.1.0' }),
        },
      }),
    })
    expect(manual.code).toBe(0)
    expect(manual.outputs).toMatchObject({
      automated: 'false',
      version: '6.1.0',
      previous_version: '6.0.1',
      release_sha: SHA,
      publish: 'true',
    })
  })

  it('refuses wrong notes versions and comparison windows before publication', () => {
    for (const notes of [
      NOTES.replace('# dsh-studio 1.2.4', '# dsh-studio 1.2.40'),
      '# dsh-studio 1.2.4\n\n## Comparison\n\n',
      NOTES.replace(`v1.2.3...${PARENT}`, `v1.2.2...${PARENT}`),
    ]) {
      const result = check({
        command: fixture({
          message: messageFor(),
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
          tags: { 'v1.2.3': BASE },
        }),
      })
      expect(result.code).toBe(1)
      expect(result.outputs).toEqual({})
    }
  })

  it('does not let an ordinary follow-up push claim an untagged pending release version', () => {
    const followUp = check({
      command: fixture({
        message: 'docs: follow-up\n',
        version: '1.2.4',
        parentVersion: '1.2.4',
        tags: { 'v1.2.3': BASE },
      }),
    })
    expect(followUp.code).toBe(0)
    expect(followUp.outputs).toMatchObject({
      automated: 'false',
      version: '1.2.4',
      previous_version: '1.2.4',
      release_sha: SHA,
      publish: 'false',
    })
  })

  it('fails a manual version-changing push whose tag points at another commit', () => {
    const foreign = check({
      command: fixture({
        message: 'Release v1.2.4\n',
        tags: { 'v1.2.3': BASE, 'v1.2.4': PARENT },
      }),
    })
    expect(foreign.code).toBe(1)
    expect(foreign.errors.join(' ')).toMatch(/points to/u)
  })

  const proposal = 'openspec/changes/archive/2026-11-24-alpha/proposal.md'
  const archived = {
    [proposal]: '# Proposal\n\nFixes #7\nRefs #9\n',
  }
  const archivedCheck = (input: {
    readonly notes: string
    readonly message?: string
    readonly archived?: Readonly<Record<string, string>>
  }) =>
    check({
      command: fixture({
        message: input.message ?? messageFor(),
        archived: input.archived ?? archived,
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'release-notes/v1.2.4.md': input.notes,
        },
      }),
    })

  it('publishes only when the notes link the exact canonical issue set of the release range', () => {
    const valid = archivedCheck({ notes: notesWithIssues([7]) })
    expect(valid.code).toBe(0)
    expect(valid.outputs.publish).toBe('true')
    const removed = archivedCheck({ notes: NOTES })
    expect(removed.code).toBe(1)
    expect(removed.errors.join(' ')).toMatch(/omit the eligible issue #7/u)
    expect(removed.outputs).toEqual({})
    const substituted = archivedCheck({ notes: notesWithIssues([8]) })
    expect(substituted.code).toBe(1)
    expect(substituted.errors.join(' ')).toMatch(/unexpected issue #8/u)
    const foreign = archivedCheck({ notes: notesWithIssues([7], 'other/repo') })
    expect(foreign.code).toBe(1)
  })

  it('requires the canonical issue link when an archived proposal carries an inline-code HTML comment marker', () => {
    const inlineArchived = {
      [proposal]: '# Proposal\n\nPreserve the literal `<!--` marker.\n\nFixes #7\n',
    }
    const valid = archivedCheck({ archived: inlineArchived, notes: notesWithIssues([7]) })
    expect(valid.code).toBe(0)
    expect(valid.outputs.publish).toBe('true')
    const removed = archivedCheck({ archived: inlineArchived, notes: NOTES })
    expect(removed.code).toBe(1)
    expect(removed.errors.join(' ')).toMatch(/omit the eligible issue #7/u)
    expect(removed.outputs).toEqual({})
  })

  it('rejects shortened GitHub issue references in summaries before publication and accepts rendered notes', () => {
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [{ number: 42, title: 'An ordinary pull request', automation: false }],
      commits: [],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const rendered = renderReleaseNotes(evidence, 'Fixed export for owner/other#123 and #99.')
    expect(rendered).not.toContain('owner/other#123')
    expect(rendered).not.toContain('#99')
    expect(rendered).toContain('- #42 An ordinary pull request')
    const base = {
      trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT },
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: rendered })).toEqual([])
    const published = archivedCheck({ archived: {}, notes: rendered })
    expect(published.code).toBe(0)
    expect(published.outputs.publish).toBe('true')
    const canonical = renderReleaseNotes(evidence, 'Fixed export.')
    for (const summary of [
      'Fixed export for owner/other#123.',
      'Fixed export for owner/repo#99.',
      'Fixed export for #99.',
      'Fixed export for GH-99.',
    ]) {
      const crafted = canonical.replace('Fixed export.', summary)
      expect(validateAutomatedReleaseCommit({ ...base, notesContent: crafted })).toContain(
        'the notes carry a link in the summary',
      )
      const rejected = archivedCheck({ archived: {}, notes: crafted })
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
      expect(rejected.errors.join(' ')).toContain('the notes carry a link in the summary')
    }
  })
  it('rejects shortened GitHub issue references in inventory before publication and accepts rendered notes', () => {
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix export for other/project#99', automation: false },
        { number: 43, title: 'https://example.com/bug', automation: false },
      ],
      commits: [
        { sha: SHA, subject: 'docs: refs #91', path: 'direct' as const },
        { sha: BASE, subject: 'https://example.com/bug', path: 'direct' as const },
      ],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const rendered = renderReleaseNotes(evidence, 'Fixed export.')
    expect(rendered).toContain(
      '## Changes\n\n- #42 Fix export for\n- #43\n\n## Direct commits\n\n' +
        `- \`${SHA.slice(0, 12)}\` docs: refs\n- \`${BASE.slice(0, 12)}\`\n`,
    )
    expect(rendered).not.toMatch(/#99|#91|other\/project|example\.com/u)
    const base = {
      trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT },
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: rendered })).toEqual([])
    const published = archivedCheck({ archived: {}, notes: rendered })
    expect(published.code).toBe(0)
    expect(published.outputs.publish).toBe('true')
    for (const [canonical, injected, problem] of [
      [
        '- #42 Fix export for',
        '- #42 Fix export for other/project#99',
        'the changes section carries an unexpected line',
      ],
      [
        `- \`${SHA.slice(0, 12)}\` docs: refs`,
        `- \`${SHA.slice(0, 12)}\` docs: refs #91`,
        'the direct-commits section carries an unexpected line',
      ],
    ] as const) {
      const crafted = rendered.replace(canonical, injected)
      expect(crafted).not.toBe(rendered)
      expect(validateAutomatedReleaseCommit({ ...base, notesContent: crafted })).toContain(problem)
      const rejected = archivedCheck({ archived: {}, notes: crafted })
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
      expect(rejected.errors.join(' ')).toContain(problem)
    }
  })
  it('accepts exact issue links with exclusions pinned in the release commit metadata', () => {
    const rangeArchived = {
      'openspec/changes/archive/2026-11-24-alpha/proposal.md': '# Proposal\n\nFixes #7\n',
      'openspec/changes/archive/2026-11-25-beta/proposal.md': '# Proposal\n\nFixes #8\n',
    }
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    })
    const valid = archivedCheck({
      archived: rangeArchived,
      notes: notesWithIssues([7]),
      message,
    })
    expect(valid.code).toBe(0)
    expect(valid.outputs.publish).toBe('true')
    const stillLinked = archivedCheck({
      archived: rangeArchived,
      notes: notesWithIssues([7, 8]),
      message,
    })
    expect(stillLinked.code).toBe(1)
    expect(stillLinked.errors.join(' ')).toMatch(/unexpected issue #8/u)
    const unknownExclusion = archivedCheck({
      archived: rangeArchived,
      notes: notesWithIssues([7]),
      message: releaseCommitMessage({
        version: '1.2.4',
        baselineTag: 'v1.2.3',
        head: PARENT,
        excludedIssues: [9],
      }),
    })
    expect(unknownExclusion.code).toBe(1)
    expect(unknownExclusion.errors.join(' ')).toMatch(/not a completed issue/u)
  })

  it('publishes rendered notes with invisible entity characters removed from URL-only inventory entries', () => {
    const direct = 'd4'.repeat(20)
    const notes = renderReleaseNotes(
      {
        version: '1.2.4',
        repository: 'owner/repo',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: PARENT,
        changes: [],
        pullRequests: [
          { number: 42, title: 'https:&#8203;//example.com', automation: false },
          { number: 45, title: 'www&#8203;.example.com', automation: false },
          { number: 46, title: 'https:\u200B//example.com', automation: false },
        ],
        commits: [
          { sha: direct, subject: 'https:&#8203;//example.com', path: 'direct' },
          { sha: BASE, subject: 'www&#8203;.example.com', path: 'direct' },
          { sha: SHA, subject: 'https:\u200B//example.com', path: 'direct' },
        ],
        changedFiles: [],
        filesTruncated: false,
        issues: [],
      },
      'Fixed export.',
    )
    expect(notes).toContain('## Changes\n\n- #42\n- #45\n- #46\n')
    expect(notes).toContain(
      `## Direct commits\n\n- \`${direct.slice(0, 12)}\`\n- \`${BASE.slice(0, 12)}\`\n- \`${SHA.slice(0, 12)}\`\n`,
    )
    expect(notes).not.toMatch(/example\.com/u)
    const base = {
      trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT },
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: notes })).toEqual([])
    const published = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'release-notes/v1.2.4.md': notes,
        },
      }),
    })
    expect(published.code).toBe(0)
    expect(published.outputs.publish).toBe('true')
  })

  it('rejects extra unresolved-only summary lines for pinned exclusions and empty issue sets', () => {
    const rangeArchived = {
      'openspec/changes/archive/2026-11-24-alpha/proposal.md': '# Proposal\n\nFixes #7\n',
      'openspec/changes/archive/2026-11-25-beta/proposal.md': '# Proposal\n\nFixes #8\n',
    }
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    })
    const canonical = notesWithIssues([7])
    const crafted = canonical.replace('A patch release.', 'Fixed export.\n&constructor;')
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT, excludedIssues: [8] }
    expect(
      validateAutomatedReleaseCommit({
        trailers,
        message,
        version: '1.2.4',
        parentVersion: '1.2.3',
        baselineTagExists: true,
        soleParent: true,
        parentCommit: PARENT,
        notesContent: crafted,
        repository: 'owner/repo',
        completedIssues: [7, 8],
      }),
    ).toContain('the notes do not match the canonical release-notes document')
    const rejected = archivedCheck({ archived: rangeArchived, notes: crafted, message })
    expect(rejected.code).toBe(1)
    expect(rejected.outputs).toEqual({})
    expect(rejected.errors.join(' ')).toContain(
      'the notes do not match the canonical release-notes document',
    )
    const accepted = archivedCheck({
      archived: rangeArchived,
      notes: canonical.replace('A patch release.', 'Fixed export.'),
      message,
    })
    expect(accepted.code).toBe(0)
    expect(accepted.outputs.publish).toBe('true')
    const inline = archivedCheck({
      archived: rangeArchived,
      notes: canonical.replace('A patch release.', 'Fixed export. &constructor;'),
      message,
    })
    expect(inline.code).toBe(0)
    expect(inline.outputs.publish).toBe('true')
    const emptyRejected = archivedCheck({
      archived: {},
      notes: NOTES.replace('A patch release.', 'Fixed export.\n&constructor;'),
    })
    expect(emptyRejected.code).toBe(1)
    expect(emptyRejected.outputs).toEqual({})
    expect(emptyRejected.errors.join(' ')).toContain(
      'the notes do not match the canonical release-notes document',
    )
    const emptyAccepted = archivedCheck({
      archived: {},
      notes: NOTES.replace('A patch release.', 'Fixed export.'),
    })
    expect(emptyAccepted.code).toBe(0)
    expect(emptyAccepted.outputs.publish).toBe('true')
  })
  it('publishes rendered notes with fixed-point entity cleanup and control separators', () => {
    const direct = 'd4'.repeat(20)
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [
        { number: 42, title: 'Fix &amp;nbsp; decoding', automation: false },
        { number: 43, title: 'https&amp;colon;//example.com', automation: false },
        { number: 44, title: 'Fixed&#9;CSV export.', automation: false },
        { number: 45, title: 'Fixed export.\thttps://example.com', automation: false },
      ],
      commits: [
        { sha: direct, subject: 'Fix &amp;lt;tag&amp;gt; encoding', path: 'direct' as const },
        { sha: BASE, subject: 'https&amp;colon;//example.com', path: 'direct' as const },
        { sha: SHA, subject: 'Fixed&#9;CSV export.', path: 'direct' as const },
      ],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const trailers = { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT }
    for (const [draft, cleaned] of [
      ['Fixed\tCSV export.', 'Fixed CSV export.'],
      ['Fixed&#9;CSV export.', 'Fixed CSV export.'],
      ['Fixed export.\thttps://example.com', 'Fixed export.'],
    ] as const) {
      const notes = renderReleaseNotes(evidence, draft)
      expect(notes).toContain(`\n\n${cleaned}\n\n`)
      expect(notes).toContain(
        '## Changes\n\n- #42 Fix decoding\n- #43\n- #44 Fixed CSV export.\n- #45 Fixed export.\n',
      )
      expect(notes).toContain(
        `## Direct commits\n\n- \`${direct.slice(0, 12)}\` Fix encoding\n- \`${BASE.slice(0, 12)}\`\n- \`${SHA.slice(0, 12)}\` Fixed CSV export.\n`,
      )
      expect(notes).not.toMatch(/&(?:amp|nbsp|colon|lt);/u)
      expect(
        validateAutomatedReleaseCommit({
          trailers,
          message: messageFor(),
          version: '1.2.4',
          parentVersion: '1.2.3',
          baselineTagExists: true,
          soleParent: true,
          parentCommit: PARENT,
          notesContent: notes,
          repository: 'owner/repo',
          completedIssues: [],
        }),
      ).toEqual([])
      const published = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
        }),
      })
      expect(published.code).toBe(0)
      expect(published.outputs.publish).toBe('true')
    }
  })

  it('publishes rendered notes with fixed-point cleanup for pinned exclusions', () => {
    const rangeArchived = {
      'openspec/changes/archive/2026-11-24-alpha/proposal.md': '# Proposal\n\nFixes #7\n',
      'openspec/changes/archive/2026-11-25-beta/proposal.md': '# Proposal\n\nFixes #8\n',
    }
    const message = releaseCommitMessage({
      version: '1.2.4',
      baselineTag: 'v1.2.3',
      head: PARENT,
      excludedIssues: [8],
    })
    const direct = 'd4'.repeat(20)
    const notes = renderReleaseNotes(
      {
        version: '1.2.4',
        repository: 'owner/repo',
        baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
        head: PARENT,
        changes: [],
        pullRequests: [{ number: 43, title: 'https&amp;colon;//example.com', automation: false }],
        commits: [
          { sha: direct, subject: 'Fix &amp;lt;tag&amp;gt; encoding', path: 'direct' as const },
        ],
        changedFiles: [],
        filesTruncated: false,
        issues: [7],
      },
      'Fixed&#9;CSV export.',
    )
    expect(notes).toContain(
      '## Completed issues\n\n- [#7](https://github.com/owner/repo/issues/7)\n\n',
    )
    expect(notes).not.toContain('/issues/8')
    expect(notes).toContain('## Changes\n\n- #43\n')
    expect(notes).toContain(`- \`${direct.slice(0, 12)}\` Fix encoding\n`)
    expect(
      validateAutomatedReleaseCommit({
        trailers: {
          version: '1.2.4',
          baselineTag: 'v1.2.3',
          head: PARENT,
          excludedIssues: [8],
        },
        message,
        version: '1.2.4',
        parentVersion: '1.2.3',
        baselineTagExists: true,
        soleParent: true,
        parentCommit: PARENT,
        notesContent: notes,
        repository: 'owner/repo',
        completedIssues: [7, 8],
      }),
    ).toEqual([])
    const published = archivedCheck({ archived: rangeArchived, notes, message })
    expect(published.code).toBe(0)
    expect(published.outputs.publish).toBe('true')
  })

  it('rejects hidden-block-only rendered notes and publishes visible prose beside inline comments', () => {
    const evidence = {
      version: '1.2.4',
      repository: 'owner/repo',
      baseline: { tag: 'v1.2.3', commit: BASE, version: '1.2.3' },
      head: PARENT,
      changes: [],
      pullRequests: [],
      commits: [],
      changedFiles: [],
      filesTruncated: false,
      issues: [],
    }
    const base = {
      trailers: { version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT },
      message: messageFor(),
      version: '1.2.4',
      parentVersion: '1.2.3',
      baselineTagExists: true,
      soleParent: true,
      parentCommit: PARENT,
      repository: 'owner/repo',
      completedIssues: [],
    }
    for (const draft of ['<!--\nFixed export.\n-->', '~~~text release notes\n~~~']) {
      const notes = renderReleaseNotes(evidence, draft)
      expect(notes).not.toContain('Fixed export.')
      expect(validateAutomatedReleaseCommit({ ...base, notesContent: notes })).toContain(
        'the notes omit a meaningful English summary',
      )
      const rejected = check({
        command: fixture({
          message: messageFor(),
          tags: { 'v1.2.3': BASE },
          files: {
            'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
            'package.json': JSON.stringify({ version: '1.2.4' }),
            'release-notes/v1.2.4.md': notes,
          },
        }),
      })
      expect(rejected.code).toBe(1)
      expect(rejected.outputs).toEqual({})
    }
    const inline = renderReleaseNotes(evidence, 'Fixed export. <!-- done -->')
    expect(inline).toContain('\n\nFixed export.\n\n')
    expect(validateAutomatedReleaseCommit({ ...base, notesContent: inline })).toEqual([])
    const published = check({
      command: fixture({
        message: messageFor(),
        tags: { 'v1.2.3': BASE },
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'release-notes/v1.2.4.md': inline,
        },
      }),
    })
    expect(published.code).toBe(0)
    expect(published.outputs.publish).toBe('true')
  })
})
