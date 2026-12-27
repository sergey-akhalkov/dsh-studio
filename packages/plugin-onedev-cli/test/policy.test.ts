import { describe, expect, it } from 'vitest'
import { assessCommand, hardBlockForArgv, summarizeArgv } from '../src/host/policy.js'

const builtins = new Set([
  'build',
  'code-comment',
  'completion',
  'config',
  'download',
  'get-commit-message-requirement',
  'get-login-name',
  'get-unix-timestamp',
  'get-valid-labels',
  'help',
  'issue',
  'pr',
  'project',
  'remote',
  'stack',
  'version',
])

describe('OneDev CLI command policy', () => {
  it.each([
    [['config', 'get']],
    [['config', 'get', 'access-token']],
    [['config', 'set']],
    [['config', 'set', 'access-token', 'value']],
    [['config', 'path']],
    [['config', '--help']],
    [['download', 'https://evil.example/x', 'out']],
    [['download', 'http://evil.example/x', 'out']],
    [['download', 'HTTPS://evil.example/x', 'out']],
    [['download', '//evil.example/x', 'out']],
    [['download', '\\\\evil.example\\share', 'out']],
    [['download', 'file:///etc/passwd', 'out']],
    [['download', 'attachments/a.png', 'a.png']],
    [['download', '/projects/PROJ/attachments/a.png', 'a.png']],
  ])('hard-blocks credential-risk argv %j', (argv) => {
    const assessment = assessCommand(argv, builtins)
    expect(assessment.block).toBeDefined()
    expect(assessment.kind).not.toBe('read')
    expect(assessment.block?.reason.toLowerCase()).toMatch(/credential|config/)
  })

  it('blocks commands that are not verified built-ins', () => {
    expect(assessCommand(['co', '1'], builtins).block?.code).toBe('indirection')
    expect(assessCommand(['not-a-command'], builtins).block).toBeDefined()
    expect(assessCommand([], builtins).block?.code).toBe('invalid')
  })

  it('classifies conservative reads', () => {
    for (const argv of [
      ['issue', 'list', '--project', 'demo'],
      ['issue', 'get', 'demo#1'],
      ['issue', 'get-comments', 'demo#1'],
      ['issue', 'get-valid-fields', '--project', 'demo'],
      ['issue', 'current-reference'],
      ['pr', 'list', '--query', 'open'],
      ['pr', 'get', '1'],
      ['pr', 'get-patch', '1', '--for-code-review'],
      ['pr', 'get-code-comments', '1'],
      ['pr', 'get-title-and-description-requirement'],
      ['build', 'list'],
      ['build', 'get', '1'],
      ['build', 'get-log', '1'],
      ['build', 'get-code-problems', '1', 'report', 'LOW'],
      ['build', 'get-changes-since-success', '1'],
      ['build', 'get-unit-test-report', '1', 'report', '--artifact', 'out.xml'],
      ['build', 'get-spec-schema'],
      ['build', 'get-unit-test-report', '1', 'report'],
      ['project', 'list'],
      ['project', 'current'],
      ['project', 'get', 'demo'],
      ['stack', 'list'],
      ['stack', 'view', 'feature'],
      ['stack', 'trunk', 'list'],
      ['get-login-name'],
      ['get-unix-timestamp', 'today'],
      ['remote'],
      ['get-valid-labels'],
      ['get-commit-message-requirement', '--branch', 'main'],
      ['version'],
      ['help'],
      ['completion', 'bash'],
      ['pr', 'create', '--help'],
      ['--help'],
      ['-h'],
    ])
      expect(assessCommand(argv, builtins).kind, argv.join(' ')).toBe('read')
  })

  it('classifies mutations and leaves unknown operations unclassified', () => {
    for (const argv of [
      ['issue', 'create', 'Title', '--project', 'demo'],
      ['issue', 'edit', '1', '--title', 'T'],
      ['issue', 'change-state', '1', 'Closed'],
      ['issue', 'link', '1', 'blocks', '2'],
      ['issue', 'add-comment', '1', 'hello'],
      ['issue', 'create-branch', '1'],
      ['issue', 'checkout', '1'],
      ['pr', 'create', 'Title', '--source-branch', 'feature'],
      ['pr', 'approve', '1'],
      ['pr', 'request-changes', '2'],
      ['pr', 'merge', '1'],
      ['pr', 'discard', '1'],
      ['pr', 'add-code-comment', '1', '--on-file', 'a.go', '--from-line', '1', 'finding'],
      ['pr', 'checkout', '1'],
      ['build', 'run', 'ci', '--branch', 'main'],
      ['build', 'cancel', '1'],
      ['build', 'check-spec'],
      ['code-comment', 'add-reply', '12', 'reply'],
      ['code-comment', 'resolve', '12'],
      ['stack', 'add', 'core', '--parent', 'main'],
      ['stack', 'rebase'],
      ['stack', 'trunk', 'add', 'main'],
      ['stack', 'remove', 'core'],
    ])
      expect(assessCommand(argv, builtins).kind, argv.join(' ')).toBe('write')

    expect(assessCommand(['issue', 'frobnicate'], builtins).kind).toBe('unknown')
    expect(assessCommand(['pr', 'unknown-subcommand'], builtins).kind).toBe('unknown')
    expect(assessCommand(['issue', 'list', '--unknown-flag'], builtins).kind).toBe('unknown')
    expect(assessCommand(['issue', 'list', '-z'], builtins).kind).toBe('unknown')
    expect(assessCommand(['issue', 'get', '1', '--json'], builtins).kind).toBe('unknown')
    expect(assessCommand(['build', 'run'], builtins).kind).toBe('write')
    for (const argv of [
      ['stack', 'show', 'feature'],
      ['stack', 'restack'],
      ['pr', 'publish-drafts', '1'],
      ['pr', 'request-for-changes', '1'],
      ['pr', 'get-diff', '1'],
      ['pr', 'get-drafts', '1'],
      ['code-comment', 'get', '1'],
      ['code-comment', 'delete', '1'],
    ])
      expect(assessCommand(argv, builtins).kind, argv.join(' ')).toBe('unknown')
  })

  it('treats help flags, false help values, and options as policy-visible', () => {
    expect(assessCommand(['pr', 'create', '--help'], builtins).kind).toBe('read')
    expect(assessCommand(['pr', 'create', '--help=false'], builtins).kind).toBe('write')
    expect(assessCommand(['issue', 'create', 'T', '--description', '--help'], builtins).kind).toBe(
      'write',
    )
    expect(hardBlockForArgv(['issue', 'create', 'T', '--description', '--help'])).toBeUndefined()
    expect(assessCommand(['issue', 'create', 'T', '--', '--help'], builtins).kind).toBe('write')
    expect(assessCommand(['issue', 'get', '1', '--', '--help'], builtins).kind).toBe('read')
    expect(assessCommand(['issue', 'list', '--help=maybe'], builtins).kind).toBe('unknown')
    expect(assessCommand(['issue', 'list', '--project'], builtins).kind).toBe('unknown')
    expect(assessCommand(['issue', 'list', '--project=--help'], builtins).kind).toBe('read')
  })

  it('rejects leading global flags before a command', () => {
    for (const argv of [
      ['--help', 'config', 'get', '--help=false'],
      ['--help', 'issue', 'create', 'Title', '--help=false'],
      ['--version'],
      ['--working-dir', '/tmp', 'issue', 'list'],
    ]) {
      expect(hardBlockForArgv(argv)?.code, argv.join(' ')).toBeDefined()
      expect(assessCommand(argv, builtins).kind).not.toBe('read')
    }
    expect(assessCommand(['--help'], builtins).kind).toBe('read')
    expect(assessCommand(['-h'], builtins).kind).toBe('read')
  })

  it('rejects flags before the subcommand path is complete, including nested groups', () => {
    for (const argv of [
      ['issue', '--project', 'demo', 'list'],
      ['pr', '--help=false', 'get', '1'],
      ['stack', '--working-dir', '.', 'list'],
      ['stack', 'trunk', '--working-dir', '.', 'list'],
    ]) {
      expect(hardBlockForArgv(argv)?.code, argv.join(' ')).toBeDefined()
      expect(assessCommand(argv, builtins).kind).not.toBe('read')
    }
    expect(assessCommand(['stack', 'trunk', 'list', '--working-dir', '.'], builtins).kind).toBe(
      'read',
    )
    expect(assessCommand(['pr', 'get', '--working-dir', '.', '1'], builtins).kind).toBe('read')
    expect(hardBlockForArgv(['issue', '--project', 'demo', 'list', '--help'])).toBeUndefined()
  })

  it('summarizes only the command label for policy reasons', () => {
    expect(summarizeArgv(['pr', 'add-comment', '1', '--file', 'secret prose'])).toBe(
      'tod pr add-comment',
    )
    expect(summarizeArgv(['--help'])).toBe('tod')
  })
})
