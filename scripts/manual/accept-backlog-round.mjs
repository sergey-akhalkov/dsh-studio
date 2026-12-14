#!/usr/bin/env node
/**
 * Credential-free acceptance matrix for add-backlog-automation tasks 10.3-10.6.
 *
 * Creates a throwaway OpenSpec repository, a dedicated automation clone, and a
 * throwaway DSH_HOME, then runs the shipped integration suites and validators
 * under that environment. The owner main worktree is hashed before and after
 * to prove the acceptance never writes it. No network or live credentials are
 * used; all GitHub boundaries are fakes in the suites.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const runRoot = mkdtempSync(join(tmpdir(), 'backlog-accept-'))
const origin = join(runRoot, 'origin.git')
const main = join(runRoot, 'main')
const automation = join(runRoot, 'automation')
const dshHome = join(runRoot, 'dsh-home')
const seed = join(runRoot, 'seed')
const results = []
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Acceptance',
  GIT_AUTHOR_EMAIL: 'acceptance@example.invalid',
  GIT_COMMITTER_NAME: 'Acceptance',
  GIT_COMMITTER_EMAIL: 'acceptance@example.invalid',
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? gitEnv,
    encoding: 'utf8',
    shell: options.shell ?? false,
    maxBuffer: 64 * 1024 * 1024,
  })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function pnpm(args, env = process.env) {
  return run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args, {
    env,
    shell: process.platform === 'win32',
  })
}

function hashTree(root) {
  const hash = createHash('sha256')
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      if (name === '.git') continue
      const path = join(directory, name)
      const info = statSync(path)
      const rel = relative(root, path).replaceAll('\\', '/')
      hash.update(rel)
      if (info.isDirectory()) walk(path)
      else hash.update(readFileSync(path))
    }
  }
  walk(root)
  return hash.digest('hex')
}

function record(name, command, args, extra = {}, options = {}) {
  const result = run(command, args, {
    ...options,
    env: options.env ?? gitEnv,
    shell: options.shell ?? false,
  })
  const passed = /Tests\s+(\d+)\s+passed/u.exec(result.stdout)?.[1]
  results.push({
    name,
    exitCode: result.status,
    ...(passed === undefined ? {} : { passed: Number(passed) }),
    ...extra,
  })
  console.log(
    `${result.status === 0 ? 'PASS' : 'FAIL'} ${name} exit=${String(result.status)}${passed === undefined ? '' : ` passed=${passed}`}`,
  )
  if (result.status !== 0) {
    console.log(result.stdout.split(/\r?\n/u).slice(-12).join('\n'))
    console.log(result.stderr.split(/\r?\n/u).slice(-12).join('\n'))
  }
}

try {
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(join(seed, 'openspec', 'changes', 'sample'), { recursive: true })
  mkdirSync(join(seed, 'openspec', 'specs'), { recursive: true })
  writeFileSync(join(seed, 'package.json'), '{"name":"backlog-acceptance","version":"1.0.0"}\n')
  writeFileSync(join(seed, 'README.md'), '# Acceptance fixture\n')
  writeFileSync(join(seed, 'openspec', 'changes', 'sample', 'proposal.md'), 'Fixes #1\n')
  writeFileSync(join(seed, 'openspec', 'changes', 'sample', 'tasks.md'), '- [x] 1.1 Done\n')
  writeFileSync(join(seed, 'openspec', 'specs', 'spec.md'), '# Spec\n')
  execFileSync('git', ['init', '-q', '--bare', origin], { env: gitEnv })
  execFileSync('git', ['init', '-q'], { cwd: seed, env: gitEnv })
  execFileSync('git', ['add', '-A'], { cwd: seed, env: gitEnv })
  execFileSync('git', ['commit', '-q', '-m', 'fixture'], { cwd: seed, env: gitEnv })
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: seed, env: gitEnv })
  execFileSync('git', ['push', '-q', 'origin', 'HEAD'], { cwd: seed, env: gitEnv })
  execFileSync('git', ['clone', '-q', origin, main], { env: gitEnv })
  execFileSync('git', ['clone', '-q', origin, automation], { env: gitEnv })
  mkdirSync(join(main, '.dsh', 'backlog'), { recursive: true })
  writeFileSync(join(main, '.dsh', 'backlog.json'), '{}\n')
  const mainBefore = hashTree(main)
  const env = {
    ...gitEnv,
    DSH_HOME: dshHome,
    TEMP: join(runRoot, 'tmp'),
    TMP: join(runRoot, 'tmp'),
    TMPDIR: join(runRoot, 'tmp'),
  }
  mkdirSync(join(runRoot, 'tmp'), { recursive: true })

  // Idle installation/configuration boundary: the setup row ships disabled.
  const defaults = readFileSync(join(repoRoot, 'packages', 'setup', 'defaults.yml'), 'utf8')
  const backlogRow = defaults.slice(defaults.indexOf('dsh-studio-backlog'))
  const disabled = /disabled:\s*true/u.test(backlogRow)
  const patch = readFileSync(join(repoRoot, 'packages', 'setup', 'cordis.patch.yml'), 'utf8')
  const generatedDisabled = /id:\s*dsh-studio-backlog[\s\S]{0,200}?disabled:\s*true/u.test(patch)
  results.push({ name: 'idle setup row disabled', exitCode: disabled && generatedDisabled ? 0 : 1 })
  console.log(`${disabled && generatedDisabled ? 'PASS' : 'FAIL'} idle setup row disabled`)

  const vitest = ['node_modules/vitest/vitest.mjs', 'run']
  record(
    'backlog integration suites',
    process.execPath,
    [
      ...vitest,
      'packages/plugin-backlog/test',
      'packages/plugin-session-retro/test',
      'scripts/test/accept-retro-tool.test.ts',
    ],
    {},
    { env },
  )
  record(
    'workflows acceptance and S7 evidence suites',
    process.execPath,
    [
      ...vitest,
      'packages/plugin-workflows/test/acceptance.test.ts',
      'packages/plugin-workflows/test/automation-receipt.test.ts',
      'packages/plugin-workflows/test/archive-authorization.test.ts',
      'packages/plugin-workflows/test/review-status.test.ts',
      'packages/plugin-workflows/test/tasks.test.ts',
    ],
    {},
    { env },
  )
  const pnpmCommand = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  record(
    'generated drift',
    pnpmCommand,
    ['gen:check'],
    {},
    { env, shell: process.platform === 'win32' },
  )
  record('repository validator', process.execPath, ['scripts/validate-repo.ts'], {}, { env })
  record(
    'composition validator',
    process.execPath,
    ['scripts/validate-composition.ts'],
    {},
    { env },
  )
  const mainAfter = hashTree(main)
  results.push({
    name: 'owner main worktree unchanged',
    exitCode: mainBefore === mainAfter ? 0 : 1,
    before: mainBefore,
    after: mainAfter,
  })
  console.log(`${mainBefore === mainAfter ? 'PASS' : 'FAIL'} owner main worktree unchanged`)
  console.log(`acceptance root: ${runRoot}`)
  console.log(`dedicated checkout: ${automation}`)
  console.log(`throwaway DSH_HOME: ${dshHome}`)
  const failed = results.filter((entry) => entry.exitCode !== 0)
  console.log(JSON.stringify({ result: failed.length === 0 ? 'PASS' : 'FAIL', results }, null, 2))
  process.exitCode = failed.length === 0 ? 0 : 1
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error))
  process.exitCode = 1
} finally {
  if (process.env.DSH_ACCEPT_KEEP !== '1') {
    rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}
