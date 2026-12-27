import { describe, expect, it } from 'vitest'
import { assessCommand, hardBlockForArgv, summarizeArgv } from '../src/host/policy.js'

const builtins = new Set([
  'api',
  'auth',
  'secret',
  'alias',
  'extension',
  'pr',
  'issue',
  'repo',
  'release',
  'run',
  'workflow',
  'project',
  'secret',
  'ssh-key',
  'label',
  'search',
  'status',
  'help',
  'codespace',
  'browse',
  'copilot',
  'config',
  'gist',
  'org',
  'variable',
  'ruleset',
  'cache',
])

describe('GitHub CLI command policy', () => {
  it.each([
    [['auth', 'token']],
    [['auth', 'status', '--show-token']],
    [['api', 'repos/o/r', '-H', 'Authorization: token abc']],
    [['api', 'repos/o/r', '-HAuthorization: token abc']],
    [['api', 'repos/o/r', '--header', 'X-Test: ok', '-H', 'authorization: bearer abc']],
    [['api', 'repos/o/r', '--header=authorization: bearer x']],
    [['secret', 'set', 'NAME', '--body', 'value']],
    [['alias', 'set', 'x', 'pr view']],
    [['extension', 'exec', 'name']],
  ])('hard-blocks credential or indirection argv %j', (argv) => {
    const assessment = assessCommand(argv, builtins)
    expect(assessment.block).toBeDefined()
    expect(assessment.kind).not.toBe('read')
  })

  it('blocks aliases and extension commands that are not builtins', () => {
    expect(assessCommand(['co', '1'], builtins).block?.code).toBe('indirection')
    expect(assessCommand(['ext', 'thing'], builtins).block?.code).toBe('indirection')
    expect(assessCommand(['not-a-command'], builtins).block).toBeDefined()
  })

  it('classifies conservative reads and keeps eligible administration readable', () => {
    for (const argv of [
      ['repo', 'view', 'owner/repo'],
      ['repo', 'gitignore', 'list'],
      ['pr', 'view', '1'],
      ['issue', 'list', '--state', 'open'],
      ['run', 'view', '123'],
      ['workflow', 'list'],
      ['search', 'prs', 'query', '--json', 'number'],
      ['secret', 'list'],
      ['ssh-key', 'list'],
      ['pr', 'create', '--help'],
      ['--version'],
    ])
      expect(assessCommand(argv, builtins).kind).toBe('read')
  })

  it('classifies mutations and leaves unknown/unclassified operations unclassified', () => {
    expect(assessCommand(['pr', 'comment', '1', '--body', 'x'], builtins).kind).toBe('write')
    expect(assessCommand(['pr', 'merge', '1'], builtins).kind).toBe('write')
    expect(assessCommand(['issue', 'create', '--title', 'x', '--body', 'y'], builtins).kind).toBe(
      'write',
    )
    expect(assessCommand(['repo', 'delete', 'owner/repo'], builtins).kind).toBe('write')
    expect(assessCommand(['label', 'create', 'bug'], builtins).kind).toBe('write')
    expect(assessCommand(['pr', 'frobnicate'], builtins).kind).toBe('unknown')
  })

  it('infers API methods from fields, input, explicit methods, and GraphQL', () => {
    expect(assessCommand(['api', 'repos/o/r'], builtins).kind).toBe('read')
    expect(assessCommand(['api', 'repos/o/r', '--method', 'GET', '-f', 'q=x'], builtins).kind).toBe(
      'read',
    )
    expect(assessCommand(['api', 'repos/o/r', '-f', 'title=x'], builtins).kind).toBe('write')
    expect(assessCommand(['api', 'repos/o/r', '--input', 'body.json'], builtins).kind).toBe('write')
    expect(assessCommand(['api', 'repos/o/r', '--method=DELETE'], builtins).kind).toBe('write')
    expect(assessCommand(['api', 'repos/o/r', '-XPOST'], builtins).kind).toBe('write')
    expect(assessCommand(['api', 'graphql', '-f', 'query={viewer{login}}'], builtins).kind).toBe(
      'unknown',
    )
  })

  it('refuses interactive-only forms but permits explicit non-interactive forms', () => {
    expect(hardBlockForArgv(['pr', 'create'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['pr', 'create', '--web'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['pr', 'create', '--editor'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['pr', 'create', '--title', 'T', '--body', 'B'])?.code).toBeUndefined()
    expect(hardBlockForArgv(['pr', 'create', '--fill'])?.code).toBeUndefined()
    expect(
      hardBlockForArgv(['issue', 'create', '--title', 'T', '--body', 'B'])?.code,
    ).toBeUndefined()
    expect(hardBlockForArgv(['repo', 'create', 'name', '--public'])?.code).toBeUndefined()
    expect(hardBlockForArgv(['repo', 'create'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['release', 'create', 'v1', '--generate-notes'])?.code).toBeUndefined()
    expect(hardBlockForArgv(['release', 'create', 'v1'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['workflow', 'run'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['run', 'view'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['run', 'view', '123'])?.code).toBeUndefined()
    expect(hardBlockForArgv(['browse'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['pr', 'view', '--web'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['codespace', 'ssh'])?.code).toBe('interactive')
  })

  it('uses last-value flag semantics and detects grouped credential headers', () => {
    expect(assessCommand(['api', 'repos/o/r', '-X', 'GET', '-X', 'DELETE'], builtins).kind).toBe(
      'write',
    )
    expect(
      assessCommand(['api', 'repos/o/r', '--method', 'GET', '--method', 'DELETE'], builtins).kind,
    ).toBe('write')
    expect(
      assessCommand(['api', 'repos/o/r', '--method=GET', '--method=DELETE'], builtins).kind,
    ).toBe('write')
    expect(
      assessCommand(['api', 'repos/o/r', '-X', 'POST', '--help', '--help=false'], builtins).kind,
    ).toBe('write')
    expect(
      hardBlockForArgv(['pr', 'create', '--title', 'T', '--body', 'B', '--help', '--help=false']),
    ).toBeUndefined()
    expect(
      hardBlockForArgv(['pr', 'create', '--title', 'T', '--body', 'B', '--web', '--web=false']),
    ).toBeUndefined()
    expect(hardBlockForArgv(['pr', 'create', '--fill', '--fill=false'])?.code).toBe('interactive')
    expect(hardBlockForArgv(['api', 'repos/o/r', '-iHAuthorization: Bearer dummy'])?.code).toBe(
      'credential',
    )
    expect(hardBlockForArgv(['api', 'repos/o/r', '-iH', 'Authorization: Bearer dummy'])?.code).toBe(
      'credential',
    )
    expect(hardBlockForArgv(['api', 'repos/o/r', '-zHAuthorization: Bearer dummy'])?.code).toBe(
      'credential',
    )
  })

  it('rejects ambiguous arguments from read classification and treats values as values', () => {
    expect(assessCommand(['pr', 'comment', '1', '--body', '--help'], builtins).kind).toBe('write')
    expect(hardBlockForArgv(['pr', 'comment', '1', '--body', '--help'])).toBeUndefined()
    expect(assessCommand(['pr', 'comment', '1', '--', '--help'], builtins).kind).toBe('write')
    expect(assessCommand(['pr', 'view', '1', '--', '--help'], builtins).kind).toBe('read')
    expect(assessCommand(['api', 'repos/o/r', '--unknown'], builtins).kind).toBe('unknown')
    expect(assessCommand(['search', 'prs', 'query', '--unknown'], builtins).kind).toBe('unknown')
    expect(assessCommand(['api', 'repos/o/r', '-X=GET'], builtins).kind).toBe('unknown')
    expect(
      assessCommand(['repo', 'create', 'name', '--public', '-h', 'https://example.com'], builtins)
        .kind,
    ).toBe('write')
    expect(assessCommand(['repo', 'create', 'name', '--public', '-h'], builtins).kind).toBe(
      'unknown',
    )
  })

  it('rejects leading global flags before a command', () => {
    for (const argv of [
      ['--help', 'auth', 'token', '--help=false'],
      ['--help', 'api', 'repos/o/r', '-X', 'DELETE', '--help=false'],
      ['--repo', 'owner/repo', 'pr', 'view', '1'],
      ['--version', 'auth', 'token'],
    ]) {
      expect(hardBlockForArgv(argv)?.code).toBeDefined()
      expect(assessCommand(argv, builtins).kind).not.toBe('read')
    }
    expect(assessCommand(['--help'], builtins).kind).toBe('read')
    expect(assessCommand(['--version'], builtins).kind).toBe('read')
  })

  it('rejects flags before the subcommand path is complete, including nested groups', () => {
    for (const argv of [
      ['repo', '--public', 'view', 'create'],
      ['secret', '--no-repos-selected', 'list', 'set', '--body', 'fixture', '--org', 'example'],
      ['repo', 'gitignore', '--json', 'list'],
      ['codespace', 'ports', '--help=false', 'forward'],
    ]) {
      expect(hardBlockForArgv(argv)?.code).toBeDefined()
      expect(assessCommand(argv, builtins).kind).not.toBe('read')
    }
    expect(assessCommand(['repo', 'gitignore', 'list', '--json', 'name'], builtins).kind).toBe(
      'read',
    )
    expect(assessCommand(['pr', 'view', '--json', 'name', '123'], builtins).kind).toBe('read')
    expect(hardBlockForArgv(['repo', '--public', 'view', 'create', '--help'])).toBeUndefined()
  })

  it('summarizes only the command label for policy reasons', () => {
    expect(summarizeArgv(['pr', 'comment', '1', '--body', 'secret prose'])).toBe('gh pr comment')
    expect(summarizeArgv(['--version'])).toBe('gh')
  })
})
