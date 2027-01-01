import { describe, expect, it } from 'vitest'
import {
  type Command,
  type CommandResult,
  classifyReleaseCiPolicy,
  main,
} from '../release-ci-policy.ts'

const RELEASE_SHA = 'a'.repeat(40)
const PARENT_SHA = 'b'.repeat(40)

function result(stdout = '', status = 0): CommandResult {
  return { status, stdout, stderr: '' }
}

function fixture(
  options: {
    readonly version?: string
    readonly previousVersion?: string | null
    readonly previousRaw?: string
    readonly head?: string
    readonly exists?: boolean
    readonly parents?: string
    readonly missingManifest?: boolean
  } = {},
): Command {
  const version = options.version ?? '11.1.0-alpha.1'
  const previousVersion = options.previousVersion === undefined ? '11.0.1' : options.previousVersion
  return (command, args) => {
    if (command !== 'git') return result('unexpected executable', 1)
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return result(`${options.head ?? RELEASE_SHA}\n`)
    }
    if (args[0] === 'cat-file') return result('', options.exists === false ? 1 : 0)
    if (args[0] === 'rev-list') {
      return result(`${options.parents ?? `${RELEASE_SHA} ${PARENT_SHA}`}\n`)
    }
    if (args[0] === 'show' && args[1] === `${RELEASE_SHA}:packages/setup/package.json`) {
      return options.missingManifest === true
        ? result('not found', 1)
        : result(`${JSON.stringify({ version })}\n`)
    }
    if (
      args[0] === 'show' &&
      args[1] === `${PARENT_SHA}:packages/setup/package.json` &&
      previousVersion !== null
    ) {
      return result(`${options.previousRaw ?? JSON.stringify({ version: previousVersion })}\n`)
    }
    return result('not found', 1)
  }
}

describe('release CI validation policy', () => {
  it('skips validation for main-branch alpha and RC version transitions', () => {
    for (const version of ['11.1.0-alpha.1', '11.1.0-rc.7']) {
      const result = classifyReleaseCiPolicy({
        eventName: 'push',
        ref: 'refs/heads/main',
        command: fixture({ version }),
      })
      expect(result).toMatchObject({ code: 0, outputs: { validation_mode: 'skip' }, errors: [] })
      expect(result.reason).toContain(version)
    }
  })

  it('runs full validation for a main-branch stable version transition', () => {
    const stable = classifyReleaseCiPolicy({
      eventName: 'push',
      ref: 'refs/heads/main',
      command: fixture({ version: '11.1.0' }),
    })
    expect(stable).toMatchObject({ code: 0, outputs: { validation_mode: 'full' }, errors: [] })
    expect(stable.reason).toContain('11.1.0')
  })

  it('keeps unaffected, unchanged-version, and unsupported-channel pushes on affected validation', () => {
    for (const version of ['11.0.0-rc141', '11.0.0-beta.1', '11.1.0-rc.0', '11.1.0-RC.1']) {
      expect(
        classifyReleaseCiPolicy({
          eventName: 'push',
          ref: 'refs/heads/main',
          command: fixture({ version }),
        }),
      ).toMatchObject({ code: 0, outputs: { validation_mode: 'affected' } })
    }
    for (const version of ['11.1.0-alpha.1', '11.1.0', '11.1.0-rc.2']) {
      expect(
        classifyReleaseCiPolicy({
          eventName: 'push',
          ref: 'refs/heads/main',
          command: fixture({ version, previousVersion: version }),
        }),
      ).toMatchObject({ code: 0, outputs: { validation_mode: 'affected' } })
    }
  })

  it('always uses affected validation for pull requests, other branches, and plain dispatch', () => {
    const command: Command = () => {
      throw new Error('non-release events must not inspect git')
    }
    for (const options of [
      { eventName: 'pull_request', ref: 'refs/pull/7/merge' },
      { eventName: 'push', ref: 'refs/heads/topic' },
      { eventName: 'workflow_dispatch', ref: 'refs/heads/main', resumeSha: '' },
    ]) {
      expect(classifyReleaseCiPolicy({ ...options, command })).toMatchObject({
        code: 0,
        outputs: { validation_mode: 'affected' },
      })
    }
  })

  it('runs full validation for a stable recovery dispatch', () => {
    const recovered = classifyReleaseCiPolicy({
      eventName: 'workflow_dispatch',
      ref: 'refs/heads/main',
      resumeSha: RELEASE_SHA,
      command: fixture({ version: '11.1.0' }),
    })
    expect(recovered).toMatchObject({ code: 0, outputs: { validation_mode: 'full' } })
  })

  it('keeps prerelease recovery dispatches on affected validation', () => {
    for (const version of ['11.1.0-alpha.1', '11.1.0-rc.1']) {
      expect(
        classifyReleaseCiPolicy({
          eventName: 'workflow_dispatch',
          ref: 'refs/heads/main',
          resumeSha: RELEASE_SHA,
          command: fixture({ version }),
        }),
      ).toMatchObject({ code: 0, outputs: { validation_mode: 'affected' } })
    }
  })

  it('fails closed when a release candidate cannot be inspected', () => {
    expect(
      classifyReleaseCiPolicy({
        eventName: 'workflow_dispatch',
        ref: 'refs/heads/main',
        resumeSha: 'HEAD',
        command: fixture(),
      }).code,
    ).toBe(1)
    expect(
      classifyReleaseCiPolicy({
        eventName: 'workflow_dispatch',
        ref: 'refs/heads/main',
        resumeSha: RELEASE_SHA,
        command: fixture({ exists: false }),
      }),
    ).toMatchObject({ code: 1, outputs: {} })
    expect(
      classifyReleaseCiPolicy({
        eventName: 'push',
        ref: 'refs/heads/main',
        command: fixture({ missingManifest: true }),
      }).code,
    ).toBe(1)
    expect(
      classifyReleaseCiPolicy({
        eventName: 'push',
        ref: 'refs/heads/main',
        command: fixture({ version: 'not-a-version' }),
      }).code,
    ).toBe(1)
    expect(
      classifyReleaseCiPolicy({
        eventName: 'push',
        ref: 'refs/heads/main',
        command: fixture({ version: '11.1.0-rc.01' }),
      }).code,
    ).toBe(1)
    expect(
      classifyReleaseCiPolicy({
        eventName: 'push',
        ref: 'refs/heads/main',
        command: fixture({ previousRaw: 'not-json' }),
      }),
    ).toMatchObject({ code: 1, outputs: {} })
  })

  it('writes validation_mode to GitHub output and explains the route', () => {
    const output: string[] = []
    const errors: string[] = []
    const code = main(['--event', 'push', '--ref', 'refs/heads/main', '--resume-sha', ''], {
      command: fixture(),
      out: (line) => output.push(line),
      errorOut: (line) => errors.push(line),
    })
    expect(code).toBe(0)
    expect(output).toEqual(['validation_mode=skip'])
    expect(errors.join(' ')).toContain('11.1.0-alpha.1')
  })
})
