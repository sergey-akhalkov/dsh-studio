import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decisionLabel,
  eligibleIssues,
  parseFixes,
  planFromChanges,
  previousTag,
  releaseWindow,
} from '../lib/release-window.ts'
import { main } from '../release-window.ts'
import { createReleaseBoundaryFixture } from './release-boundary-fixture.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-window-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr)}`)
  }
  return result.stdout
}

async function gitRepo(): Promise<string> {
  const root = await tempRoot()
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'fixture@example.com'])
  git(root, ['config', 'user.name', 'fixture'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'base'])
  return root
}

async function commitArchive(root: string, directory: string, proposal: string): Promise<void> {
  const dir = join(root, 'openspec', 'changes', 'archive', directory)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'proposal.md'), proposal, 'utf8')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', directory])
}

describe('release window', () => {
  it('reads one window at the selected revisions and deduplicates completion directives', async () => {
    const root = await gitRepo()
    await commitArchive(root, '2026-11-01-old', '# Proposal\n\nFixes #4\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-mid', '# Proposal\n\nFixes #9\nFixes #12\nRefs #11\n')
    await commitArchive(root, '2026-11-22-mid-again', '# Proposal\n\nFixes #9\n')
    await commitArchive(root, '2026-11-23-reference-only', '# Proposal\n\nRefs #11\n')
    git(root, ['tag', 'v2.0.0'])
    await writeFile(join(root, 'README.md'), '# newer\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'after the release'])

    const window = releaseWindow(root, 'v1.0.0', 'v2.0.0')
    expect(window.from).toBe('v1.0.0')
    expect(window.to).toBe('v2.0.0')
    expect(window.changes.map((change) => change.name)).toEqual([
      'mid',
      'mid-again',
      'reference-only',
    ])
    expect(window.issues.map((entry) => [entry.issue, entry.change])).toEqual([
      [9, 'mid'],
      [12, 'mid'],
    ])
    expect(window.issues[0]?.alsoNamedBy).toEqual(['mid-again'])

    // The later window excludes what the older release already completed.
    expect(releaseWindow(root, 'v2.0.0', 'HEAD').issues).toEqual([])
  })

  it('ignores fenced code blocks and HTML comments when extracting Fixes directives', () => {
    const proposal = [
      '# Proposal',
      '',
      'Refs #17',
      '',
      '```text',
      'Fixes #17',
      '```',
      '',
      '~~~text',
      'Fixes #18',
      '~~~',
      '',
      '<!--',
      'Fixes #19',
      '-->',
      '',
      'Fixes #20',
    ].join('\n')
    expect(parseFixes(proposal)).toEqual([20])
  })

  it('keeps HTML comment markers inside inline code from opening comments or fences', () => {
    const proposal = [
      '# Proposal',
      '',
      'Preserve the literal `<!--` marker.',
      '',
      'Nested `` `<!--` `` and ```<!--``` markers.',
      '',
      '```<!--```',
      '',
      '```text `<!--` and ``-->`` markers.',
      '',
      'Double ``<!--`` and triple ```<!--``` markers.',
      '',
      'Fixes #7',
    ].join('\n')
    expect(parseFixes(proposal)).toEqual([7])
  })

  it('plans no issue for a reference-only proposal with Markdown Fixes examples', async () => {
    const root = await gitRepo()
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(
      root,
      '2026-11-23-reference-only',
      [
        '# Proposal',
        '',
        'Refs #17',
        '',
        '~~~text',
        'Fixes #17',
        '~~~',
        '',
        '<!--',
        'Fixes #18',
        '-->',
      ].join('\n'),
    )
    git(root, ['tag', 'v2.0.0'])
    const window = releaseWindow(root, 'v1.0.0', 'v2.0.0')
    expect(window.changes.map((change) => [change.name, change.fixes])).toEqual([
      ['reference-only', []],
    ])
    expect(window.issues).toEqual([])
  })

  it('prints the machine-readable window and defaults the lower bound to the previous tag', async () => {
    const root = await gitRepo()
    await commitArchive(root, '2026-11-01-old', '# Proposal\n\nFixes #4\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-mid', '# Proposal\n\nFixes #9\nRefs #11\n')
    git(root, ['tag', 'v2.0.0'])

    const json: string[] = []
    expect(
      main(['--from', 'v1.0.0', '--to', 'v2.0.0', '--json'], {
        root,
        out: (line) => json.push(line),
      }),
    ).toBe(0)
    const parsed = JSON.parse(json.join('\n')) as {
      from: string
      to: string
      changes: Array<{ name: string }>
      issues: Array<{ issue: number }>
    }
    expect(parsed.from).toBe('v1.0.0')
    expect(parsed.to).toBe('v2.0.0')
    expect(parsed.changes.map((change) => change.name)).toEqual(['mid'])
    expect(parsed.issues.map((entry) => entry.issue)).toEqual([9])

    const human: string[] = []
    expect(main(['--to', 'v2.0.0'], { root, out: (line) => human.push(line) })).toBe(0)
    expect(human).toEqual(['release window v1.0.0..v2.0.0', '#9 mid'])

    const empty: string[] = []
    expect(
      main(['--from', 'v2.0.0', '--to', 'v2.0.0'], { root, out: (line) => empty.push(line) }),
    ).toBe(0)
    expect(empty).toEqual(['release window v2.0.0..v2.0.0', 'no issues to close'])
  })

  it('defaults the lower bound to the previous stable release tag across prerelease tags', async () => {
    const root = await gitRepo()
    await commitArchive(root, '2026-11-01-old', '# Proposal\n\nFixes #4\n')
    git(root, ['tag', 'v1.0.0'])
    await commitArchive(root, '2026-11-20-mid', '# Proposal\n\nFixes #9\n')
    git(root, ['tag', 'v1.1.0-rc.1'])
    await writeFile(join(root, 'README.md'), '# released\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'release v1.1.0'])
    git(root, ['tag', 'v1.1.0'])

    expect(previousTag(root, 'v1.1.0')).toBe('v1.0.0')
    const json: string[] = []
    expect(main(['--to', 'v1.1.0', '--json'], { root, out: (line) => json.push(line) })).toBe(0)
    const parsed = JSON.parse(json.join('\n')) as {
      from: string
      issues: Array<{ issue: number }>
    }
    expect(parsed.from).toBe('v1.0.0')
    expect(parsed.issues.map((entry) => entry.issue)).toEqual([9])
  })

  it('reads the published baseline across an intermediate tag without a published Release', async () => {
    const fixture = await createReleaseBoundaryFixture()
    cleanups.push(fixture.cleanup)
    expect(previousTag(fixture.root, 'HEAD')).toBe(fixture.intermediateTag)
    expect(releaseWindow(fixture.root, previousTag(fixture.root, 'HEAD'), 'HEAD').issues).toEqual(
      [],
    )
    expect(
      releaseWindow(fixture.root, fixture.baselineTag, 'HEAD').issues.map((entry) => entry.issue),
    ).toEqual([fixture.issue])
    const json: string[] = []
    expect(
      main(['--from', fixture.baselineTag, '--to', 'HEAD', '--json'], {
        root: fixture.root,
        out: (line) => json.push(line),
      }),
    ).toBe(0)
    const parsed = JSON.parse(json.join('\n')) as { from: string; issues: Array<{ issue: number }> }
    expect(parsed.from).toBe(fixture.baselineTag)
    expect(parsed.issues.map((entry) => entry.issue)).toEqual([fixture.issue])
  })

  it('exits 1 on a usage error, an unknown revision, and a missing lower bound', () => {
    const out = (): void => undefined
    expect(main(['--bogus'], { out })).toBe(1)
    expect(main(['--from'], { out })).toBe(1)
    expect(main(['--from', 'v0.0.0', '--to', 'HEAD'], { out })).toBe(1)
  })
})

describe('completed issue eligibility', () => {
  it('splits the canonical set by the wontfix and invalid labels', () => {
    const plan = planFromChanges([
      {
        name: 'demo',
        date: '2026-11-24',
        changePath: 'openspec/changes/archive/2026-11-24-demo',
        fixes: [7, 8, 9],
      },
    ])
    const split = eligibleIssues(plan, (issue) =>
      issue === 8 ? 'wontfix' : issue === 9 ? 'invalid' : undefined,
    )
    expect(split.eligible.map((entry) => entry.issue)).toEqual([7])
    expect(split.excluded.map((entry) => entry.issue)).toEqual([8, 9])
    expect(decisionLabel(['triaged', 'invalid'])).toBe('invalid')
    expect(decisionLabel(['triaged'])).toBeUndefined()
  })
})
