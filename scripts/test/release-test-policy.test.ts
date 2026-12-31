import { describe, expect, it } from 'vitest'
import { isRcVersion } from '../lib/release-channel.ts'
import {
  type Command,
  type CommandResult,
  classifyReleaseTestPolicy,
  main,
} from '../release-test-policy.ts'

const RELEASE_SHA = 'a'.repeat(40)
const PARENT_SHA = 'b'.repeat(40)

function result(stdout = '', status = 0): CommandResult {
  return { status, stdout, stderr: '' }
}

function fixture(
  options: {
    readonly version?: string
    readonly previousVersion?: string | null
    readonly head?: string
    readonly exists?: boolean
    readonly parents?: string
  } = {},
): Command {
  const version = options.version ?? '11.1.0-alpha.1'
  const previousVersion = options.previousVersion === undefined ? '10.1.1' : options.previousVersion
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
      return result(`${JSON.stringify({ version })}\n`)
    }
    if (
      args[0] === 'show' &&
      args[1] === `${PARENT_SHA}:packages/setup/package.json` &&
      previousVersion !== null
    ) {
      return result(`${JSON.stringify({ version: previousVersion })}\n`)
    }
    return result('not found', 1)
  }
}

describe('alpha release test policy', () => {
  it.each([
    ['11.1.0-rc.1', true],
    ['11.0.0-rc141', false],
    ['11.0.0-rc1', false],
    ['11.0.0-RC.1', false],
    ['11.1.0-alpha.1', false],
    ['11.1.0', false],
    ['11.0.0-beta.1', false],
    ['not-a-version', false],
  ])('classifies version %s as rc=%s', (version, expected) => {
    expect(isRcVersion(version)).toBe(expected)
  })

  it('skips tests only when a main push changes the shared version to an alpha', () => {
    const alpha = classifyReleaseTestPolicy({
      eventName: 'push',
      ref: 'refs/heads/main',
      command: fixture(),
    })
    expect(alpha).toMatchObject({ code: 0, outputs: { skip_tests: 'true' } })
    expect(alpha.reason).toContain('11.1.0-alpha.1')

    for (const version of ['11.1.0-rc.1', '11.1.0', '11.0.0-rc141', '11.0.0-beta.1']) {
      expect(
        classifyReleaseTestPolicy({
          eventName: 'push',
          ref: 'refs/heads/main',
          command: fixture({ version }),
        }).outputs,
      ).toEqual({ skip_tests: 'false' })
    }
    const unchanged = classifyReleaseTestPolicy({
      eventName: 'push',
      ref: 'refs/heads/main',
      command: fixture({ previousVersion: '11.1.0-alpha.1' }),
    })
    expect(unchanged.outputs).toEqual({ skip_tests: 'false' })
  })

  it('always runs tests for pull requests, other branches, and a plain manual dispatch', () => {
    const command: Command = () => {
      throw new Error('non-release events must not inspect git')
    }
    for (const options of [
      { eventName: 'pull_request', ref: 'refs/pull/7/merge' },
      { eventName: 'push', ref: 'refs/heads/topic' },
      { eventName: 'workflow_dispatch', ref: 'refs/heads/main', resumeSha: '' },
    ]) {
      expect(classifyReleaseTestPolicy({ ...options, command }).outputs).toEqual({
        skip_tests: 'false',
      })
    }
  })

  it('skips tests for a verified recovery dispatch naming an alpha release commit', () => {
    const recovered = classifyReleaseTestPolicy({
      eventName: 'workflow_dispatch',
      ref: 'refs/heads/main',
      resumeSha: RELEASE_SHA,
      command: fixture(),
    })
    expect(recovered).toMatchObject({ code: 0, outputs: { skip_tests: 'true' } })

    const malformed = classifyReleaseTestPolicy({
      eventName: 'workflow_dispatch',
      ref: 'refs/heads/main',
      resumeSha: 'HEAD',
      command: fixture(),
    })
    expect(malformed.code).toBe(1)
    expect(malformed.errors.join(' ')).toContain('40-character')
  })

  it('fails closed when the candidate release commit cannot be inspected', () => {
    const missing = classifyReleaseTestPolicy({
      eventName: 'workflow_dispatch',
      ref: 'refs/heads/main',
      resumeSha: RELEASE_SHA,
      command: fixture({ exists: false }),
    })
    expect(missing.code).toBe(1)
    expect(missing.outputs).toEqual({})
    expect(missing.errors.join(' ')).toContain('not in the checkout')
  })

  it('writes the GitHub output and explains the decision', () => {
    const output: string[] = []
    const errors: string[] = []
    const code = main(['--event', 'push', '--ref', 'refs/heads/main', '--resume-sha', ''], {
      command: fixture(),
      out: (line) => output.push(line),
      errorOut: (line) => errors.push(line),
    })
    expect(code).toBe(0)
    expect(output).toEqual(['skip_tests=true'])
    expect(errors.join(' ')).toContain('alpha release 11.1.0-alpha.1 skips')
  })
})
