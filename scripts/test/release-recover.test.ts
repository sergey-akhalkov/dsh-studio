import { describe, expect, it } from 'vitest'
import { releaseCommitMessage } from '../lib/release-commit.ts'
import { type Command, recoverRelease } from '../release-recover.ts'

const SHA = 'a1'.repeat(20)
const PARENT = 'b2'.repeat(20)
const BASE = 'c3'.repeat(20)
const NOTES = `# dsh-studio 1.2.4\n\nA patch release.\n\n## Comparison\n\n[v1.2.3...${PARENT.slice(0, 12)}](https://github.com/owner/repo/compare/v1.2.3...${PARENT})\n`

interface FixtureInput {
  readonly message?: string
  readonly version?: string
  readonly parentVersion?: string
  readonly files?: Readonly<Record<string, string>>
  readonly tags?: Readonly<Record<string, string | undefined>>
  readonly release?: boolean
  readonly draft?: boolean
  readonly onMain?: boolean
  readonly issues?: Readonly<Record<number, unknown>>
  readonly log?: string
}

function fixture(input: FixtureInput = {}): Command {
  const version = input.version ?? '1.2.4'
  const parentVersion = input.parentVersion ?? '1.2.3'
  const message =
    input.message ?? releaseCommitMessage({ version: '1.2.4', baselineTag: 'v1.2.3', head: PARENT })
  const files = input.files ?? {
    'packages/setup/package.json': JSON.stringify({ version }),
    'package.json': JSON.stringify({ version }),
    [`docs/release-notes/v${version}.md`]: NOTES,
  }
  const tags = input.tags ?? { 'v1.2.3': BASE, 'v1.2.4': SHA }
  return (command, args) => {
    if (command === 'git') {
      if (args[0] === 'cat-file') {
        return args[2]?.startsWith(SHA) === true
          ? { status: 0, stdout: 'commit\n', stderr: '' }
          : { status: 1, stdout: '', stderr: 'missing' }
      }
      if (args[0] === 'show' && args[1] === '-s') {
        return { status: 0, stdout: message, stderr: '' }
      }
      if (args[0] === 'rev-list') {
        return { status: 0, stdout: `${SHA} ${PARENT}\n`, stderr: '' }
      }
      if (args[0] === 'merge-base') {
        return input.onMain === false
          ? { status: 1, stdout: '', stderr: '' }
          : { status: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'describe') return { status: 0, stdout: 'v1.2.3\n', stderr: '' }
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        const ref = args[3] ?? ''
        const tag = /^refs\/tags\/(v[^^{]+)/u.exec(ref)?.[1]
        const target = tag === undefined ? undefined : tags[tag]
        return target === undefined
          ? { status: 1, stdout: '', stderr: '' }
          : { status: 0, stdout: `${target}\n`, stderr: '' }
      }
      if (args[0] === 'log') {
        return { status: 0, stdout: input.log ?? '', stderr: '' }
      }
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        const separator = spec.indexOf(':')
        const revision = spec.slice(0, separator)
        const path = spec.slice(separator + 1)
        if (revision === PARENT) {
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
    }
    if (command === 'gh' && args[0] === 'release' && args[1] === 'view') {
      return input.release === true
        ? {
            status: 0,
            stdout: JSON.stringify({
              tagName: `v${version}`,
              isDraft: input.draft === true,
              url: `https://github.com/o/r/releases/tag/v${version}`,
            }),
            stderr: '',
          }
        : { status: 1, stdout: '', stderr: 'release not found' }
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'view') {
      const issue = Number(args[2])
      const value = input.issues?.[issue]
      return value === undefined
        ? { status: 1, stdout: '', stderr: 'not found' }
        : { status: 0, stdout: JSON.stringify(value), stderr: '' }
    }
    return { status: 1, stdout: '', stderr: `unexpected ${command} ${args.join(' ')}` }
  }
}

describe('verified release recovery', () => {
  it('resumes only the release stage when the expected tag already points to the verified SHA', () => {
    const result = recoverRelease({ sha: SHA, stage: 'release', command: fixture() })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({
      automated: 'true',
      version: '1.2.4',
      release_sha: SHA,
      resume_stage: 'release',
      resume: 'true',
      publish: 'false',
    })
    expect(result.reason).toMatch(/resume only the release stage/u)
  })

  it('refuses a tag on another SHA without moving it, a missing tag, and an existing Release', () => {
    const foreign = recoverRelease({
      sha: SHA,
      stage: 'release',
      command: fixture({ tags: { 'v1.2.3': BASE, 'v1.2.4': PARENT } }),
    })
    expect(foreign.code).toBe(1)
    expect(foreign.errors.join(' ')).toMatch(/not moved|does not exist/u)
    const missing = recoverRelease({
      sha: SHA,
      stage: 'release',
      command: fixture({ tags: { 'v1.2.3': BASE } }),
    })
    expect(missing.code).toBe(1)
    expect(missing.errors.join(' ')).toMatch(/does not exist|never creates/u)
    const exists = recoverRelease({
      sha: SHA,
      stage: 'release',
      command: fixture({ release: true }),
    })
    expect(exists.code).toBe(1)
    expect(exists.errors.join(' ')).toMatch(/already exists/u)
  })

  it('resumes only the closeout stage when the Release exists and verifies issue state', () => {
    const command = fixture({
      release: true,
      log: 'openspec/changes/archive/2026-11-24-alpha/proposal.md\n',
      files: {
        'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
        'package.json': JSON.stringify({ version: '1.2.4' }),
        'docs/release-notes/v1.2.4.md': NOTES,
        'openspec/changes/archive/2026-11-24-alpha/proposal.md': '# Proposal\n\nFixes #7\n',
      },
      issues: {
        7: { number: 7, state: 'OPEN', labels: [] },
      },
    })
    const result = recoverRelease({ sha: SHA, stage: 'close-issues', command })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({
      version: '1.2.4',
      resume_stage: 'close-issues',
      closeout_issues: '7',
    })
    const missingRelease = recoverRelease({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({ release: false }),
    })
    expect(missingRelease.code).toBe(1)
    expect(missingRelease.errors.join(' ')).toMatch(/Release .* is missing/u)
    const badIssue = recoverRelease({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: 'openspec/changes/archive/2026-11-24-alpha/proposal.md\n',
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': NOTES,
          'openspec/changes/archive/2026-11-24-alpha/proposal.md': '# Proposal\n\nFixes #7\n',
        },
        issues: { 7: { number: 7, state: 5, labels: [] } },
      }),
    })
    expect(badIssue.code).toBe(1)
    expect(badIssue.errors.join(' ')).toMatch(/malformed/u)
  })

  it('uses the shared standalone Fixes rule for closeout recovery', () => {
    const result = recoverRelease({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({
        release: true,
        log: 'openspec/changes/archive/2026-11-24-alpha/proposal.md\n',
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
          'docs/release-notes/v1.2.4.md': NOTES,
          'openspec/changes/archive/2026-11-24-alpha/proposal.md':
            '# Proposal\n\nFixes #7\n    Fixes #8\n',
        },
        issues: {
          7: { number: 7, state: 'OPEN', labels: [] },
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ closeout_issues: '7' })
  })

  it('validates the publication stage and refuses an existing Release or invalid stage/SHA', () => {
    const publish = recoverRelease({
      sha: SHA,
      stage: 'publish',
      command: fixture({ tags: { 'v1.2.3': BASE } }),
    })
    expect(publish.code).toBe(0)
    expect(publish.outputs).toMatchObject({ publish: 'true', resume_stage: 'publish' })
    const notOnMain = recoverRelease({
      sha: SHA,
      stage: 'publish',
      command: fixture({ tags: { 'v1.2.3': BASE }, onMain: false }),
    })
    expect(notOnMain.code).toBe(1)
    expect(notOnMain.errors.join(' ')).toMatch(/main/u)
    const draftPublish = recoverRelease({
      sha: SHA,
      stage: 'publish',
      command: fixture({ tags: { 'v1.2.3': BASE }, release: true, draft: true }),
    })
    expect(draftPublish.code).toBe(0)
    expect(draftPublish.outputs).toMatchObject({ publish: 'true' })
    const draftCloseout = recoverRelease({
      sha: SHA,
      stage: 'close-issues',
      command: fixture({ release: true, draft: true }),
    })
    expect(draftCloseout.code).toBe(1)
    expect(draftCloseout.errors.join(' ')).toMatch(/draft|missing/u)
    const exists = recoverRelease({
      sha: SHA,
      stage: 'publish',
      command: fixture({ release: true }),
    })
    expect(exists.code).toBe(1)
    const invalidStage = recoverRelease({ sha: SHA, stage: 'archive', command: fixture() })
    expect(invalidStage.code).toBe(1)
    const invalidSha = recoverRelease({ sha: 'abc', stage: 'release', command: fixture() })
    expect(invalidSha.code).toBe(1)
    const malformed = recoverRelease({
      sha: SHA,
      stage: 'release',
      command: fixture({ message: 'release: 1.2.4\n\nBacklog-Release: 1.2.4\n' }),
    })
    expect(malformed.code).toBe(1)
    expect(malformed.errors.join(' ')).toMatch(/malformed|missing Release-Base/u)
  })

  it('accepts a manual version-changing release commit for recovery', () => {
    const result = recoverRelease({
      sha: SHA,
      stage: 'release',
      command: fixture({
        message: 'Release v1.2.4\n',
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
        },
      }),
    })
    expect(result.code).toBe(0)
    expect(result.outputs).toMatchObject({ automated: 'false', version: '1.2.4' })
    const historical = recoverRelease({
      sha: SHA,
      stage: 'release',
      command: fixture({
        message: 'release: 1.2.4\n',
        files: {
          'packages/setup/package.json': JSON.stringify({ version: '1.2.4' }),
          'package.json': JSON.stringify({ version: '1.2.4' }),
        },
      }),
    })
    expect(historical.code).toBe(0)
    expect(historical.outputs).toMatchObject({ automated: 'false', version: '1.2.4' })
  })
})
