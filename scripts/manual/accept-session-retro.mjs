#!/usr/bin/env node
/**
 * Manual host acceptance for the shipped session retrospective
 * (`add-session-retro`, tasks 5.1 and 5.2).
 *
 * The acceptance installs this checkout's generated setup into a throwaway
 * `DSH_HOME` and a fixture Git repository, then drives the installed plugin and
 * the shipped publication script:
 *
 * 1. A real Host boots the throwaway profile with a fixture provider. The
 *    provider drives one owner turn through a scripted model, then proves the
 *    installed `session-retro` skill is in the catalog, the installed
 *    `session_retro_evidence` tool runs through the real tool executor and the
 *    real `sessionQuery` service over the persisted session, and the tool
 *    stores this window's positions privately. No GitHub call happens during
 *    registration.
 * 2. The driver plays the synthesizing agent over a deterministic fixture
 *    corpus using the installed plugin's `session_retro_evidence` tool, then
 *    runs the shipped bundled publisher
 *    (`packages/plugin-session-retro/lib/publisher.js`) with a fake `gh` and a fake
 *    `openspec` on `PATH`. Nine weekly windows exercise creation, semantic and
 *    comment duplicates, active ownership, the three-create ceiling, partial
 *    evidence, repeat, hot, four consecutive quiet windows, a quiet close, a
 *    later reopen, and both interrupted-replay shapes. The CLI has no clock
 *    override, so after the first run the driver advances the documented
 *    pending window in `.dsh/session-retro/progress.json`; a pending window is
 *    exactly the state a missed weekly invocation leaves behind.
 * 3. Contaminated title, body, and comment plans run in a second fixture
 *    repository; the fake write endpoint must receive no mutation at all.
 * 4. The driver captures the public issue, removes the fixture's private
 *    sessions and `.dsh` evidence, and runs the issue's own acceptance check
 *    from the captured public issue and the tracked fixture files only.
 *
 * Run `pnpm build && pnpm gen` first: the profile links the generated setup
 * patch and vendored tree from this worktree. Requirements: the installed DSH
 * CLI (>=0.2.2-rc.2 <0.3.0), Node >= 24.18, Git, and `tar`. On Windows the fake
 * `gh` launcher is compiled with the .NET Framework `csc` that ships with
 * Windows; elsewhere a shell shim is used.
 *
 * Run: `node scripts/manual/accept-session-retro.mjs`
 * Env: `DSH_CLI` overrides the CLI command (quote a path with spaces);
 *      `DSH_ACCEPT_KEEP=1` keeps the throwaway run root for inspection;
 *      `DSH_ACCEPT_SKIP_LIVE_HOST=1` explicitly records the live Host boot
 *      checks as skipped when the installed CLI is outside dsh.json enginesDsh
 *      (the publisher/window/public path still runs).
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'yaml'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const setupDir = join(repoRoot, 'packages', 'setup')
const fixtureProvider = join(repoRoot, 'scripts', 'manual', 'fixtures', 'session-retro-provider')
const fakeTools = join(repoRoot, 'scripts', 'manual', 'fixtures', 'session-retro-fake')
const PROFILE = 'accept-retro'
const FIXTURE_PACKAGE = 'dsh-accept-session-retro'
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const EVIDENCE_TOOL = 'session_retro_evidence'
const SESSION_ID = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-')
const TOKEN = ['ghp', '_', 'abcdefghijklmnopqrst'].join('')
const SAFE_TITLE = 'Render `not declared` for a manifest without a runtime window'
const RECURRENCE_W2 = 'The same trigger repeated in a later window with new evidence.'
const RECURRENCE_W3 = 'A third distinct window repeats the same trigger.'
const RECURRENCE_W9 = 'The idea returned after four quiet windows with new evidence.'

const checks = []
const report = {
  result: 'FAIL',
  dshVersion: null,
  dshCli: null,
  runRoot: null,
  home: null,
  workspace: null,
  profile: null,
  bin: null,
  install: {},
  live: {},
  windows: {},
  publication: {},
  contamination: {},
  public: {},
  checks,
}

function check(name, pass, detail) {
  const entry = { name, pass: Boolean(pass) }
  if (detail !== undefined) entry.detail = detail
  checks.push(entry)
  return entry.pass
}

function skip(name, reason) {
  checks.push({ name, pass: true, skipped: true, detail: reason })
}

function fail(name, error) {
  check(name, false, error instanceof Error ? error.message : String(error))
}

function expectEqual(name, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected)
  check(name, pass, pass ? undefined : { actual, expected })
  return pass
}

function safeBody(variant) {
  return [
    '## What',
    '',
    `The dependency panel renders a blank range cell when a package manifest declares no Node runtime window, so a reader cannot tell an undeclared window from an unloaded panel. Synthetic variant ${String(variant)}.`,
    '',
    '## Evidence',
    '',
    'One retrospective window observed the condition; two review findings name the same trigger. The synthetic condition: a manifest without an `engines.node` field renders the blank cell.',
    '',
    '## Proposed change',
    '',
    'Render `not declared` when the manifest has no `engines.node` field; the change belongs in `packages/plugin-dependencies/src/client/page.ts`, where the range cell is rendered.',
    '',
    '## Acceptance',
    '',
    'The fixture `packages/plugin-dependencies/test/acceptance.test.ts` gains a manifest without an `engines.node` field and expects `not declared`; the fixture fails before the change and passes after it.',
    '',
    '## Environment',
    '',
    'DSH 0.2.2-rc.2, Node 24.18.1, pnpm 11.28.5; all named paths are tracked in the repository.',
  ].join('\n')
}

function quote(arg) {
  return `"${arg.replaceAll('"', '\\"')}"`
}

function commandLine(base, args) {
  const baseCommand = base.includes(' ') && !base.startsWith('"') ? quote(base) : base
  return [baseCommand, ...args.map(quote)].join(' ')
}

/** Run one command without invoking a shell (argv is passed exactly). */
function run(base, args, options = {}) {
  const result = spawnSync(base, args, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeout ?? 120_000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error !== undefined) throw result.error
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/** Run one CLI command through the shell so the Windows `.cmd` shim works. */
function runShell(base, args, options = {}) {
  const command = commandLine(base, args)
  const result = spawnSync(command, {
    shell: true,
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeout ?? 600_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error !== undefined) throw result.error
  return {
    command,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

function tail(text, lines = 20) {
  return text.trim().split('\n').slice(-lines).join('\n')
}

function failure(command, result) {
  return new Error(
    `${command} exited ${String(result.status)}\n${tail(result.stdout)}\n${tail(result.stderr)}`.trim(),
  )
}

function resolveDshCli() {
  const configured = process.env.DSH_CLI?.trim()
  if (configured !== undefined && configured !== '') return configured
  const where = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['dsh'], {
    encoding: 'utf8',
  })
  const onPath = where.status === 0 ? where.stdout.split(/\r?\n/).find(Boolean) : undefined
  if (onPath !== undefined) return onPath
  if (process.platform === 'win32' && process.env.LOCALAPPDATA !== undefined) {
    const installed = join(
      process.env.LOCALAPPDATA,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'runtime',
      'cli',
      'bin',
      'dsh.cmd',
    )
    if (existsSync(installed)) return installed
  }
  throw new Error(
    'DSH CLI not found: set DSH_CLI to the installed dsh command (quote a path with spaces)',
  )
}

function linkSpec(path) {
  return `link:${path.replaceAll('\\', '/')}`
}

function isInside(parent, candidate) {
  const path = relative(resolve(parent), resolve(candidate))
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

function windowId(from, to) {
  return `${from ?? 'start'}..${to}`
}

function windowAfter(previous, weeks = 1) {
  const to = new Date(Date.parse(previous.to) + weeks * 7 * DAY).toISOString()
  return { from: previous.to, to, id: windowId(previous.to, to) }
}

function positionsFileName(window) {
  const id = createHash('sha256')
    .update(`${window.from ?? 'start'}\n${window.to}`)
    .digest('hex')
    .slice(0, 16)
  return `positions-${id}.json`
}

function progressFile(workspace) {
  return join(workspace, '.dsh', 'session-retro', 'progress.json')
}

function planFile(workspace) {
  return join(workspace, '.dsh', 'session-retro', 'plan.json')
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function progressOf(workspace) {
  return existsSync(progressFile(workspace))
    ? readJson(progressFile(workspace))
    : { version: 1, processed: {}, quiet: {}, recentWindows: [] }
}

function setPending(workspace, window) {
  const file = progressFile(workspace)
  const progress = progressOf(workspace)
  progress.pending = { ...window }
  mkdirSync(join(workspace, '.dsh', 'session-retro'), { recursive: true })
  writeFileSync(file, `${JSON.stringify(progress, null, 2)}\n`, 'utf8')
}

function composedRow(dump, id) {
  const lines = dump.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`)
  if (start === -1) return undefined
  const block = [lines[start]]
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^(?:- |# )/.test(lines[index])) break
    block.push(lines[index])
  }
  while (block.length > 1 && block.at(-1).trim() === '') block.pop()
  const parsed = parse(block.join('\n'))
  return Array.isArray(parsed) ? parsed[0] : parsed
}

// ---------------------------------------------------------------------------
// Thrown-away host: fake tools, profile, fixture repository
// ---------------------------------------------------------------------------

function writeFakeBin() {
  const bin = join(report.runRoot, 'bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['gh.mjs', 'openspec.mjs', 'launcher.cs']) {
    cpSync(join(fakeTools, name), join(bin, name))
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot
    if (systemRoot === undefined || systemRoot === '') {
      throw new Error('cannot build the fake gh launcher: SystemRoot is not set')
    }
    const csc = join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    if (!existsSync(csc)) {
      throw new Error(`cannot build the fake gh launcher: ${csc} does not exist`)
    }
    const csharpString = (value) => `@"${value.replaceAll('"', '""')}"`
    const source = readFileSync(join(bin, 'launcher.cs'), 'utf8')
      .replace('__NODE__', csharpString(process.execPath))
      .replace('__SCRIPT__', csharpString(join(bin, 'gh.mjs')))
    const sourceFile = join(bin, 'gh-launcher.cs')
    writeFileSync(sourceFile, source, 'utf8')
    const compiled = run(csc, ['/nologo', `/out:${join(bin, 'gh.exe')}`, sourceFile], {
      timeout: 120_000,
    })
    if (compiled.status !== 0 || !existsSync(join(bin, 'gh.exe'))) {
      throw new Error(`cannot build the fake gh launcher\n${compiled.stdout}\n${compiled.stderr}`)
    }
    writeFileSync(
      join(bin, 'openspec.cmd'),
      `@echo off\r\n"${process.execPath}" "${join(bin, 'openspec.mjs')}" %*\r\n`,
      'utf8',
    )
  } else {
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'gh.mjs')}" "$@"\n`,
      'utf8',
    )
    writeFileSync(
      join(bin, 'openspec'),
      `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'openspec.mjs')}" "$@"\n`,
      'utf8',
    )
    run('chmod', ['755', join(bin, 'gh'), join(bin, 'openspec')])
  }
  check(
    'the fake gh is an executable the publication script can spawn',
    existsSync(join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh')),
    bin,
  )
  report.bin = bin
}

function writeProfile() {
  const dir = join(report.home, 'profiles', PROFILE)
  const modules = join(dir, 'node_modules')
  const scoped = join(modules, '@dsh-studio')
  mkdirSync(scoped, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify(
      {
        name: `dsh-profile-${PROFILE}`,
        private: true,
        dependencies: {
          '@dsh-studio/setup': linkSpec(setupDir),
          [FIXTURE_PACKAGE]: `file:${fixtureProvider.replaceAll('\\', '/')}`,
        },
        dsh: {
          profile: {
            bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@dsh-studio/setup'],
          },
        },
      },
      undefined,
      2,
    )}\n`,
  )
  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    [
      '- id: dsh-studio-hindsight',
      '  disabled: true',
      '- id: dsh-studio-session-retro',
      '  disabled: false',
      '- id: agent-default-model',
      '  config:',
      '    provider: local-test',
      '    model: fake',
      '- insert:',
      '    - id: accept-session-retro',
      `      name: ${FIXTURE_PACKAGE}`,
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(dir, 'pnpm-workspace.yaml'),
    'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
  )
  symlinkSync(setupDir, join(scoped, 'setup'), process.platform === 'win32' ? 'junction' : 'dir')
  cpSync(fixtureProvider, join(modules, FIXTURE_PACKAGE), { recursive: true })
  report.profile = dir
}

function writeFixtureRepo(workspace) {
  const write = (path, content) => {
    const file = join(workspace, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content, 'utf8')
  }
  write(
    'README.md',
    '# Fixture repository\n\nA throwaway checkout for the session-retro acceptance.\n',
  )
  write('scripts/x.ts', 'export const fixture = 1\n')
  write('docs/plugins.md', '# Fixture plugins\n')
  write(
    'packages/plugin-dependencies/src/client/page.ts',
    [
      '/** Fixture range cell; the retrospective issue proposes the change. */',
      'export function renderRange(manifest: { engines?: { node?: string } }): string {',
      "  return manifest?.engines?.node ?? ''",
      '}',
      '',
    ].join('\n'),
  )
  write(
    'packages/plugin-dependencies/test/acceptance.test.ts',
    [
      "import assert from 'node:assert/strict'",
      "import { test } from 'node:test'",
      "import { renderRange } from '../src/client/page.ts'",
      '',
      "test('renders not declared when the manifest has no runtime window', () => {",
      "  assert.equal(renderRange({}), 'not declared')",
      '})',
      '',
    ].join('\n'),
  )
  write('.gitignore', '.dsh/\nnode_modules/\n')
  write('openspec/config.yaml', 'schema: spec-driven\n')
  write(
    'openspec/changes/fixture-owned/proposal.md',
    '# Proposal\n\nFixes #7\n\nThe active change owns the range-cell intervention.\n',
  )
  write('openspec/changes/fixture-owned/tasks.md', '# Tasks\n')
  write(
    'openspec/changes/fixture-unlinked/proposal.md',
    '# Proposal\n\nThe active change owns work with no matching public issue.\n',
  )
  write('openspec/changes/fixture-unlinked/tasks.md', '# Tasks\n')
  run('git', ['init', '-q'], { cwd: workspace })
  run('git', ['add', '-A'], { cwd: workspace })
  const committed = run(
    'git',
    [
      '-c',
      'user.name=acceptance',
      '-c',
      'user.email=acceptance@example.invalid',
      'commit',
      '-q',
      '-m',
      'fixture repository',
    ],
    { cwd: workspace },
  )
  if (committed.status !== 0) throw failure('git commit', committed)
}

/** Private fixture evidence for the first window: one review record and one checkpoint. */
function writeEvidenceRecords(workspace, window) {
  const write = (path, content) => {
    const file = join(workspace, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(content, undefined, 2)}\n`, 'utf8')
  }
  write('.dsh/workflows/records/task-review/fixture-review/tasks/range-cell.json', {
    rule: 'task-review',
    change: 'fixture-review',
    scope: 'task',
    taskId: 'range-cell',
    phase: 'implementation',
    verdict: 'FINDINGS',
    digest: 'a'.repeat(64),
    findings: [
      {
        class: 'missing-test',
        title: 'Range cell has no missing-window case',
        evidence: 'A design added a range cell without the undeclared-window fixture.',
        fix: 'Add the undeclared-window case to the acceptance fixture.',
      },
    ],
    time: new Date(Date.parse(window.to) - 3 * DAY).toISOString(),
  })
  write('.dsh/work-checkpoints/session-1/1.json', {
    session: 'session-1',
    turn: 1,
    outcome: 'continue',
    time: new Date(Date.parse(window.to) - 2 * DAY).toISOString(),
    bottleneck: { action: 'lead_action', targets: ['scripts/x.ts'] },
  })
}

function seedFakeState(name, issues) {
  const directory = join(report.runRoot, `fake-gh-${name}`)
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, 'state.json'),
    `${JSON.stringify({
      labels: ['retro', 'retro:repeat', 'retro:hot'],
      issues,
      nextNumber: 100,
      control: { lostCreateOnce: false },
    })}\n`,
    'utf8',
  )
  return directory
}

function fakeState(name) {
  return readJson(join(report.runRoot, `fake-gh-${name}`, 'state.json'))
}

function setLostCreate(name, lost) {
  const file = join(report.runRoot, `fake-gh-${name}`, 'state.json')
  const state = readJson(file)
  state.control.lostCreateOnce = lost
  writeFileSync(file, `${JSON.stringify(state)}\n`, 'utf8')
}

function callsOf(name) {
  const file = join(report.runRoot, `fake-gh-${name}`, 'calls.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

function isMutation(call) {
  return (
    call.args[0] === 'issue' &&
    ['create', 'comment', 'edit', 'close', 'reopen'].includes(call.args[1] ?? '')
  )
}

function mutationCounts(calls) {
  const counts = { create: 0, comment: 0, edit: 0, close: 0, reopen: 0 }
  for (const call of calls.filter(isMutation)) counts[call.args[1]] += 1
  return counts
}

function mutationTargets(calls) {
  return calls
    .filter(isMutation)
    .map((call) => ({ action: call.args[1], issue: Number(call.args[2]) }))
}

function windowMarkers(content) {
  return [...content.matchAll(/<!-- dsh-studio:retro-window=([^\s>]+) -->/gu)].map(
    (match) => match[1] ?? '',
  )
}

// ---------------------------------------------------------------------------
// Throwaway host boot: the installed skill and evidence tool
// ---------------------------------------------------------------------------

function hostEnvironment(fakeName) {
  const env = {
    ...process.env,
    DSH_HOME: report.home,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'OFF',
    DSH_PERMISSION_MODE: 'danger-full-access',
    PATH: `${report.bin}${delimiter}${process.env.PATH ?? ''}`,
    DSH_FAKE_GH_DIR: join(report.runRoot, `fake-gh-${fakeName}`),
  }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_WEB_URL',
    'DSH_ACCEPT_SCENARIO',
    'DSH_ACCEPT_REPORT',
  ]) {
    delete env[key]
  }
  return env
}

function runHostCapture(profile, env, cwd, timeoutMs) {
  return new Promise((resolvePromise) => {
    const command = commandLine(report.dshCli, [
      '--profile',
      profile,
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
    ])
    const child = spawn(command, {
      shell: true,
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (status) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ command, status, stdout, stderr })
    }
    const timer = setTimeout(() => {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { encoding: 'utf8' })
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
      finish(null)
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      stderr += `\n${error.message}`
      finish(null)
    })
    child.on('close', (status) => finish(status))
  })
}

async function bootThrowawayHost() {
  seedFakeState('boot', [])
  const bootReport = join(report.runRoot, 'boot-report.json')
  const env = {
    ...hostEnvironment('boot'),
    DSH_ACCEPT_SCENARIO: 'boot',
    DSH_ACCEPT_REPORT: bootReport,
  }
  const started = Date.now()
  const result = await runHostCapture(PROFILE, env, report.workspace, 300_000)
  const body = existsSync(bootReport) ? readJson(bootReport) : undefined
  const passed = result.status === 0 && body?.ok === true
  check(
    'installed Host boots the throwaway profile and runs the fixture scenario',
    passed,
    passed ? 'ok' : (body?.error ?? failure(result.command, result).message),
  )
  if (!passed) {
    report.live = { status: result.status, stderr: tail(result.stderr), report: body ?? null }
    return
  }
  report.live = {
    durationMs: Date.now() - started,
    sessionId: body.sessionId,
    catalog: body.catalog,
    skill: body.skill,
    evidenceToolRegistered: body.evidenceToolRegistered,
    digest: body.digest,
    digestBytes: body.digestBytes,
    ownerInDigest: body.ownerInDigest,
    sessionIdLeaked: body.sessionIdLeaked,
    positions: body.positions,
  }
  check(
    'the installed skill catalog exposes session-retro from the installed provider',
    body.catalog?.length === 1 &&
      body.catalog[0].name === 'session-retro' &&
      body.catalog[0].provider === 'dsh-studio-session-retro' &&
      body.catalog[0].source === 'bundled',
    body.catalog,
  )
  check(
    'the installed skill loads its body and DeepSeek Harness adapter note',
    body.skill?.contentStartsWithFrontmatter === true &&
      body.skill?.contentIncludesHeading === true &&
      body.skill?.hasAdapterNote === true,
    body.skill,
  )
  check(
    'the installed Host registers the session_retro_evidence tool',
    body.evidenceToolRegistered === true,
    body.evidenceToolRegistered,
  )
  const digest = body.digest ?? {}
  check(
    'the installed evidence tool reads the persisted owner turn through sessionQuery',
    digest.complete === true &&
      (digest.sessions?.examined ?? 0) >= 1 &&
      (digest.sessions?.eligible ?? 0) >= 1 &&
      body.ownerInDigest === true,
    digest.sessions,
  )
  check(
    'the evidence tool renders only the bounded digest and keeps positions out of it',
    body.digestBytes <= 32 * 1024 && body.sessionIdLeaked === false,
    { digestBytes: body.digestBytes, sessionIdLeaked: body.sessionIdLeaked },
  )
  const positions = (body.positions ?? []).map((name) =>
    readJson(join(report.workspace, '.dsh', 'session-retro', name)),
  )
  check(
    'the evidence tool stores this window positions privately under .dsh/session-retro',
    positions.length === 1 &&
      positions[0].from === null &&
      positions[0].to === digest.window?.to &&
      Object.keys(positions[0].processed ?? {}).length >= 1,
    positions,
  )
  check(
    'registration and the read-only boot make no GitHub call',
    callsOf('boot').length === 0,
    callsOf('boot').length,
  )
}

/**
 * Deterministic fixture corpus for the installed evidence tool. Sessions cover
 * same-cwd roots and subagents, a foreign cwd, an open turn, a too-recent
 * session, an inherited prefix, and a long owner message in the fourth window.
 */
function buildCorpus(workspace, windows) {
  const w1 = windows[0]
  const w4 = windows[3]
  const base = Date.parse(w1.to)
  const at = (offset) => base - offset
  const user = (text, time, kind = 'user') => ({
    type: 'user/message',
    time,
    data: { source: { kind }, content: [{ type: 'text', text }] },
  })
  const assistantUsage = (time, tokens) => ({
    type: 'assistant/message',
    time,
    data: { usage: { totalTokens: tokens } },
  })
  const toolCall = (time, callId, name) => ({
    type: 'tool/call',
    time,
    data: { callId, name },
  })
  const toolFailure = (time, callId) => ({
    type: 'tool/result',
    time,
    data: { message: { isError: true, source: { callId } } },
  })
  const turnStart = (time, turn = 1) => ({ type: 'turn/start', time, data: { turn } })
  const turnEnd = (time, turn = 1) => ({
    type: 'turn/end',
    time,
    data: { turn, reason: { kind: 'completed' } },
  })
  const longText = `${'An owner correction about the same rewrite. '.repeat(12)}The repeat is named only past the bound.`
  const s7Start = Date.parse(w4.from) + HOUR

  const records = new Map([
    [
      'session-1',
      {
        header: { version: 4, id: 'session-1', cwd: workspace, createdAt: at(12 * DAY) },
        inherited: 0,
        events: [
          user(
            'Acceptance owner feedback: the fixture panel renders a blank range cell.',
            at(10 * DAY),
          ),
          user('Injected fixture instruction.', at(10 * DAY) + 1000, 'injected'),
          assistantUsage(at(10 * DAY) + 2000, 42),
          toolCall(at(10 * DAY) + 3000, 'call-1', 'fixture_tool'),
          toolFailure(at(10 * DAY) + 4000, 'call-1'),
          turnStart(at(10 * DAY) + 5000),
          turnEnd(at(10 * DAY) + 6000),
        ],
      },
    ],
    [
      'session-2',
      {
        header: {
          version: 4,
          id: 'session-2',
          cwd: workspace,
          parentSession: 'session-1',
          createdAt: at(9 * DAY),
        },
        inherited: 0,
        events: [
          user('A same-workspace subagent records its own owner note.', at(9 * DAY)),
          turnStart(at(9 * DAY) + 1000),
          turnEnd(at(9 * DAY) + 2000),
        ],
      },
    ],
    [
      'session-3',
      {
        header: {
          version: 4,
          id: 'session-3',
          cwd: join(workspace, '..', 'foreign-repo'),
          createdAt: at(8 * DAY),
        },
        inherited: 0,
        events: [
          user('A foreign workspace observation must never contribute.', at(8 * DAY)),
          turnStart(at(8 * DAY) + 1000),
          turnEnd(at(8 * DAY) + 2000),
        ],
      },
    ],
    [
      'session-4',
      {
        header: { version: 4, id: 'session-4', cwd: workspace, createdAt: at(7 * DAY) },
        inherited: 0,
        events: [
          user('An open turn stays out of the eligible corpus.', at(7 * DAY)),
          turnStart(at(7 * DAY) + 1000),
        ],
      },
    ],
    [
      'session-5',
      {
        header: { version: 4, id: 'session-5', cwd: workspace, createdAt: at(3 * HOUR) },
        inherited: 0,
        events: [
          user('A session inside the idle boundary is too recent.', base + HOUR),
          turnStart(base + HOUR + 1000),
          turnEnd(base + 2 * HOUR),
        ],
      },
    ],
    [
      'session-6',
      {
        header: {
          version: 4,
          id: 'session-6',
          cwd: workspace,
          isSeeded: true,
          createdAt: at(6 * DAY),
        },
        inherited: 2,
        events: [
          user('Inherited prefix text.', at(12 * DAY)),
          turnEnd(at(11 * DAY)),
          user('A seeded session records only its own fresh note.', at(6 * DAY)),
          turnStart(at(6 * DAY) + 1000),
          turnEnd(at(6 * DAY) + 2000),
        ],
      },
    ],
    [
      'session-7',
      {
        header: {
          version: 4,
          id: 'session-7',
          cwd: workspace,
          createdAt: new Date(s7Start).toISOString(),
        },
        inherited: 0,
        events: [user(longText, s7Start), turnStart(s7Start + 1000), turnEnd(s7Start + 2000)],
      },
    ],
  ])

  const asEvent = (sessionId, event, index) => ({
    sessionId,
    seq: index + 1,
    type: event.type,
    time: event.time,
    data: event.data ?? {},
    surface: 'current',
  })
  return {
    records,
    /** Opaque session header map used by the installed tool. */
    query: {
      listSessions: async () =>
        [...records.values()].map((record) => ({
          header: record.header,
          live: false,
          persisted: true,
        })),
      listEvents: async (sessionId) =>
        (records.get(String(sessionId))?.events ?? []).map((event, index) =>
          asEvent(String(sessionId), event, index),
        ),
      readSession: async (sessionId) => {
        const record = records.get(String(sessionId))
        if (record === undefined) throw new Error(`no fixture session ${String(sessionId)}`)
        return {
          session: record.header,
          inheritedEventCount: record.inherited,
          events: record.events.map((event, index) => asEvent(String(sessionId), event, index)),
        }
      },
    },
  }
}

// ---------------------------------------------------------------------------
// The installed plugin's evidence tool and skill provider
// ---------------------------------------------------------------------------

let installedModule

async function loadInstalledPlugin() {
  if (installedModule !== undefined) return installedModule
  const file = join(
    setupDir,
    'node_modules',
    '@dsh-studio',
    'plugin-session-retro',
    'lib',
    'index.js',
  )
  if (!existsSync(file)) throw new Error(`the installed plugin is missing: ${file}`)
  installedModule = await import(pathToFileURL(file).href)
  return installedModule
}

function buildInstalledPlugin(query) {
  const providers = []
  const tools = []
  const context = {
    skills: {
      registerProvider(create) {
        providers.push(create())
      },
    },
    tools: {
      register(definition) {
        tools.push(definition)
      },
    },
    get sessionQuery() {
      return query
    },
  }
  installedModule.apply(context)
  return { provider: providers[0], tool: tools.find((entry) => entry.name === EVIDENCE_TOOL) }
}

async function checkInstalledSkill() {
  const plugin = await loadInstalledPlugin()
  check(
    'the generated setup vendors the session-retro plugin package',
    plugin.name === '@dsh-studio/plugin-session-retro',
    plugin.name,
  )
  const { provider } = buildInstalledPlugin({})
  const candidates = (await provider?.list()) ?? []
  const candidate = candidates[0]
  check(
    'the installed skill candidate is session-retro at bundled rank 600',
    candidates.length === 1 &&
      candidate?.name === 'session-retro' &&
      candidate?.provider === 'dsh-studio-session-retro' &&
      candidate?.source === 'bundled' &&
      candidate?.rank === 600,
    candidates,
  )
  const definition = candidate === undefined ? undefined : await provider.get(candidate, {})
  check(
    'the installed skill body ends with the adapter note the plugin appends',
    definition?.content.startsWith('---\nname: session-retro') === true &&
      definition?.content.includes('# Session retrospective') === true &&
      definition?.content.includes(
        'DeepSeek Harness adapter: this skill ships inside @dsh-studio/plugin-session-retro',
      ) === true,
    definition === undefined ? null : 'loaded',
  )
}

async function runInstalledEvidence(query, window, processed) {
  await loadInstalledPlugin()
  const { tool } = buildInstalledPlugin(query)
  if (tool === undefined) throw new Error('the installed evidence tool is not registered')
  const args = {
    until: window.to,
    ...(window.from === null ? {} : { since: window.from }),
    ...(processed === undefined ? {} : { processed }),
  }
  const value = await tool.execute(args, {
    agent: { session: { header: { cwd: report.workspace } } },
  })
  return { digest: JSON.parse(value.digest), processed: JSON.parse(value.processed) }
}

function checkPositions(window, processed) {
  const file = join(report.workspace, '.dsh', 'session-retro', positionsFileName(window))
  if (!existsSync(file)) {
    check(`the evidence tool stored positions for window ${window.id}`, false, file)
    return
  }
  const stored = readJson(file)
  check(
    `the evidence tool stored positions for window ${window.id}`,
    stored.from === window.from &&
      stored.to === window.to &&
      JSON.stringify(Object.keys(stored.processed).sort()) ===
        JSON.stringify(Object.keys(processed).sort()),
    stored,
  )
}

// ---------------------------------------------------------------------------
// The shipped publication script with the fake gh
// ---------------------------------------------------------------------------

function retroEnvironment(fakeName) {
  const env = {
    ...process.env,
    DSH_HOME: report.home,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'OFF',
    DSH_PERMISSION_MODE: 'danger-full-access',
    PATH: `${report.bin}${delimiter}${process.env.PATH ?? ''}`,
    DSH_FAKE_GH_DIR: join(report.runRoot, `fake-gh-${fakeName}`),
  }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_WEB_URL',
    'DSH_ACCEPT_SCENARIO',
    'DSH_ACCEPT_REPORT',
  ]) {
    delete env[key]
  }
  return env
}

const toolRunner = join(fakeTools, 'run-tool.mjs')

function runRetro(fakeName, workspace, args, timeout = 180_000) {
  return run(process.execPath, [toolRunner, ...args], {
    cwd: workspace,
    env: retroEnvironment(fakeName),
    timeout,
  })
}

function preflight(fakeName, workspace) {
  const result = runRetro(fakeName, workspace, ['preflight', '--json'])
  if (result.status !== 0) throw failure('session-retro preflight', result)
  return JSON.parse(result.stdout)
}

function inventory(fakeName, workspace) {
  const result = runRetro(fakeName, workspace, ['inventory', '--json'])
  if (result.status !== 0) throw failure('session-retro inventory', result)
  return JSON.parse(result.stdout)
}

function writePlan(workspace, plan) {
  const file = planFile(workspace)
  mkdirSync(join(workspace, '.dsh', 'session-retro'), { recursive: true })
  writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`, 'utf8')
  return file
}

function publish(fakeName, workspace) {
  const before = callsOf(fakeName).length
  const result = runRetro(fakeName, workspace, [
    'publish',
    '--plan',
    '.dsh/session-retro/plan.json',
  ])
  const calls = callsOf(fakeName).slice(before)
  const parsed = result.status === 0 ? JSON.parse(result.stdout) : undefined
  return { result, calls, parsed }
}

function expectMutations(label, calls, expected) {
  const counts = mutationCounts(calls)
  for (const action of ['create', 'comment', 'edit', 'close', 'reopen']) {
    expectEqual(`${label}: ${action} calls`, counts[action], expected[action] ?? 0)
  }
}

function checkCreatedIssue(state, number, key, window) {
  const issue = state.issues.find((entry) => entry.number === number)
  if (issue === undefined) {
    check(`created issue #${String(number)} exists`, false)
    return
  }
  const bodyMarkers = windowMarkers(issue.body)
  check(
    `created issue #${String(number)} carries its key, first window markers, and retro label`,
    issue.body.includes(`<!-- dsh-studio:retro-key=${key} -->`) &&
      bodyMarkers.length === 1 &&
      bodyMarkers[0] === window.id &&
      issue.labels.join(',') === 'retro',
    { labels: issue.labels, markers: bodyMarkers },
  )
  const sections = ['What', 'Evidence', 'Proposed change', 'Acceptance', 'Environment']
  const text = issue.body
  const missing = sections.filter((section) => !new RegExp(`^## ${section}\\s*$`, 'mu').test(text))
  check(`created issue #${String(number)} carries all five sections`, missing.length === 0, missing)
}

function checkMarkedComment(issue, key, window, options = {}) {
  const marker = `<!-- dsh-studio:retro-window=${window.id} -->`
  const marked = issue?.comments.filter((comment) => comment.includes(marker)) ?? []
  const prefix = options.prefix ?? ''
  check(
    `issue #${String(issue?.number)} has one marked ${options.label ?? 'comment'} for window ${window.id}`,
    marked.length === 1 &&
      marked[0].includes(`<!-- dsh-studio:retro-key=${key} -->`) &&
      marked[0].startsWith(prefix),
    marked,
  )
  return marked[0]
}

// ---------------------------------------------------------------------------
// Windows and plans
// ---------------------------------------------------------------------------

function seedMainState() {
  return seedFakeState('main', [
    {
      number: 5,
      title: 'A blank range cell has no runtime window',
      state: 'OPEN',
      labels: [],
      body: 'The dependency panel shows a blank range cell when a manifest declares no Node runtime window.',
      comments: [],
    },
    {
      number: 6,
      title: 'An earlier idea about range cells',
      state: 'CLOSED',
      labels: [],
      body: 'An idea recorded earlier without a marker in the body.',
      comments: ['<!-- dsh-studio:retro-key=idea-comment-1 -->'],
    },
    {
      number: 7,
      title: 'Owned range-cell intervention',
      state: 'OPEN',
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-owned-1 -->',
      comments: [],
    },
    {
      number: 8,
      title: 'Quiet range-cell idea',
      state: 'OPEN',
      labels: ['retro'],
      body: [
        '<!-- dsh-studio:retro-key=idea-quiet-1 -->',
        '<!-- dsh-studio:retro-window=start..2026-01-01T00:00:00.000Z -->',
      ].join('\n'),
      comments: [],
    },
  ])
}

function windowOnePlan(window) {
  return {
    window: { from: window.from, to: window.to },
    fullyObserved: true,
    candidates: [
      {
        key: 'idea-create-rank-1',
        rank: 1,
        title: SAFE_TITLE,
        body: safeBody(1),
      },
      {
        key: 'idea-create-rank-2',
        rank: 2,
        title: SAFE_TITLE,
        body: safeBody(2),
      },
      {
        key: 'idea-create-rank-3',
        rank: 3,
        title: SAFE_TITLE,
        body: safeBody(3),
      },
      {
        key: 'idea-create-rank-4',
        rank: 4,
        title: SAFE_TITLE,
        body: safeBody(4),
      },
      {
        key: 'idea-semantic-1',
        rank: 5,
        match: 5,
        comment:
          'A second window repeats the blank range cell when no runtime window is declared; the canonical issue already carries the cause and the intervention.',
      },
      {
        key: 'idea-comment-1',
        rank: 6,
        comment:
          'The closed issue names the same cause and intervention; this window records the recurrence.',
      },
      {
        key: 'idea-owned-1',
        rank: 7,
        owningChange: 'fixture-owned',
        comment: 'This active change owns the intervention; the issue receives the window record.',
      },
      {
        key: 'idea-unlinked-1',
        rank: 8,
        owningChange: 'fixture-unlinked',
        comment: 'This ownership has no public issue; it must be withheld privately.',
      },
    ],
  }
}

function planFor(window, candidates, fullyObserved) {
  return { window: { from: window.from, to: window.to }, fullyObserved, candidates }
}

// ---------------------------------------------------------------------------
// Main acceptance
// ---------------------------------------------------------------------------

async function main() {
  // The generated setup is the candidate under test.
  const patchFile = join(setupDir, 'cordis.patch.yml')
  const defaultsFile = join(setupDir, 'defaults.yml')
  const vendored = join(setupDir, 'node_modules', '@dsh-studio', 'plugin-session-retro')
  const patchText = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : ''
  const defaultsText = existsSync(defaultsFile) ? readFileSync(defaultsFile, 'utf8') : ''
  check(
    'candidate setup is generated: run `pnpm build && pnpm gen` first',
    existsSync(patchFile) &&
      existsSync(defaultsFile) &&
      existsSync(join(vendored, 'lib', 'index.js')) &&
      existsSync(join(vendored, 'lib', 'evidence.js')) &&
      existsSync(join(vendored, 'assets', 'session-retro', 'SKILL.md')),
    { patchFile, defaultsFile, vendored },
  )
  check(
    'candidate setup patch mounts the session-retro row as an opt-in insert',
    /- id: dsh-studio-session-retro\n\s+name: "@dsh-studio\/plugin-session-retro"\n\s+disabled: true/u.test(
      patchText,
    ),
    'packages/setup/cordis.patch.yml',
  )
  check(
    'candidate owner defaults keep the session-retro row disabled',
    /- id: dsh-studio-session-retro\n\s+disabled: true/u.test(defaultsText),
    'packages/setup/defaults.yml',
  )
  if (!checks.every((entry) => entry.pass))
    throw new Error('run `pnpm build && pnpm gen` first: the generated setup is stale')

  report.dshCli = resolveDshCli()
  const version = runShell(report.dshCli, ['--version'])
  if (version.status !== 0) throw failure(version.command, version)
  report.dshVersion = version.stdout.trim()

  const tmpRoot = join(repoRoot, '.tmp')
  mkdirSync(tmpRoot, { recursive: true })
  report.runRoot = mkdtempSync(join(tmpRoot, 'session-retro-accept-'))
  report.home = join(report.runRoot, 'home')
  report.workspace = join(report.runRoot, 'workspace')
  const contaminatedWorkspace = join(report.runRoot, 'workspace-contaminated')
  mkdirSync(report.home, { recursive: true })
  mkdirSync(report.workspace, { recursive: true })
  mkdirSync(contaminatedWorkspace, { recursive: true })
  check(
    'the throwaway home, workspace, and fixtures stay inside this checkout .tmp',
    isInside(tmpRoot, report.home) &&
      isInside(tmpRoot, report.workspace) &&
      isInside(tmpRoot, contaminatedWorkspace),
    report.runRoot,
  )
  writeFakeBin()
  writeProfile()
  seedMainState()
  seedFakeState('contaminated', [
    {
      number: 21,
      title: 'A recurrence target',
      state: 'OPEN',
      labels: ['retro'],
      body: '<!-- dsh-studio:retro-key=idea-comment-02 -->',
      comments: [],
    },
  ])
  writeFixtureRepo(report.workspace)
  writeFixtureRepo(contaminatedWorkspace)

  const dump = runShell(report.dshCli, ['--profile', PROFILE, '--dump-config'], {
    env: hostEnvironment('boot'),
    cwd: report.workspace,
  })
  check(
    'the throwaway profile composes with the generated setup',
    dump.status === 0,
    tail(dump.stderr),
  )
  const composed =
    dump.status === 0 ? composedRow(dump.stdout, 'dsh-studio-session-retro') : undefined
  check(
    'the composed profile enables the session-retro row through the profile override',
    composed?.name === '@dsh-studio/plugin-session-retro' && composed?.disabled !== true,
    composed ?? null,
  )
  const modelRow = dump.status === 0 ? composedRow(dump.stdout, 'agent-default-model') : undefined
  check(
    'the composed profile routes the fixture model through the scripted local route',
    modelRow?.config?.provider === 'local-test' && modelRow?.config?.model === 'fake',
    modelRow?.config ?? null,
  )
  report.install = { dshVersion: report.dshVersion, composed, modelRow }

  if (process.env.DSH_ACCEPT_SKIP_LIVE_HOST === '1') {
    const reason =
      'skipped by DSH_ACCEPT_SKIP_LIVE_HOST=1 (the installed DSH CLI must match dsh.json enginesDsh; an out-of-range Host cannot boot this fixture)'
    skip('installed Host boots the throwaway profile and runs the fixture scenario', reason)
    skip('the installed skill catalog exposes session-retro from the installed provider', reason)
    skip('the installed skill loads its body and DeepSeek Harness adapter note', reason)
    skip('the installed evidence tool reads the persisted owner turn through sessionQuery', reason)
    skip('the evidence tool renders only the bounded digest and keeps positions out of it', reason)
    skip(
      'the evidence tool stores this window positions privately under .dsh/session-retro',
      reason,
    )
    skip('registration and the read-only boot make no GitHub call', reason)
  } else {
    await bootThrowawayHost()
    await checkInstalledSkill()
  }

  // First run: preflight freezes the window before the evidence tool runs.
  print('preflight and evidence: first window')
  const w1Preflight = preflight('main', report.workspace)
  const w1 = w1Preflight.window
  check(
    'first preflight freezes an open window that ends 24 hours before the run',
    w1Preflight.firstRun === true &&
      w1Preflight.pending === false &&
      w1.from === null &&
      Math.abs(Date.parse(w1.to) - (Date.now() - DAY)) < 5_000,
    w1Preflight,
  )
  const windows = [w1]
  for (let index = 1; index < 9; index += 1) windows.push(windowAfter(windows.at(-1)))

  writeEvidenceRecords(report.workspace, w1)
  const corpus = buildCorpus(report.workspace, windows)
  const inventoryOne = inventory('main', report.workspace)
  check(
    'inventory reads every seeded issue through the fake gh',
    inventoryOne.complete === true && inventoryOne.issues.length === 4,
    inventoryOne.issues?.map((issue) => issue.number),
  )

  const evidenceOne = await runInstalledEvidence(corpus.query, w1, w1Preflight.processed)
  checkPositions(w1, evidenceOne.processed)
  const digestOne = evidenceOne.digest
  check(
    'the first digest reports complete coverage of the fixture corpus',
    digestOne.complete === true && digestOne.gaps.length === 0,
    digestOne.gaps,
  )
  check(
    'session selection counts same-workspace, foreign, open-turn, too-recent, and inherited events',
    digestOne.sessions.examined === 7 &&
      digestOne.sessions.sameWorkspace === 6 &&
      digestOne.sessions.eligible === 3 &&
      digestOne.sessions.read === 3 &&
      digestOne.sessions.excludedForeignCwd === 1 &&
      digestOne.sessions.excludedTooRecent === 2 &&
      digestOne.sessions.excludedOpenTurn === 1 &&
      digestOne.sessions.excludedBeforeWindow === 0 &&
      digestOne.sessions.inheritedEventsSkipped === 2 &&
      digestOne.sessions.processedEventsSkipped === 0,
    digestOne.sessions,
  )
  check(
    'owner feedback keeps direct owner text only and injects counts, not quotes',
    digestOne.ownerFeedback.length === 3 &&
      digestOne.ownerFeedback.some((entry) => entry.text.includes('Acceptance owner feedback')) &&
      digestOne.ownerFeedback.every((entry) => !entry.text.includes('foreign workspace')) &&
      digestOne.injectedMessages === 1,
    { owner: digestOne.ownerFeedback, injected: digestOne.injectedMessages },
  )
  check(
    'review findings and checkpoints are joined with attributable facts',
    digestOne.findings.length === 1 &&
      digestOne.findings[0].class === 'missing-test' &&
      digestOne.findings[0].count === 1 &&
      digestOne.checkpoints.length === 1 &&
      digestOne.checkpoints[0].remedy?.includes('scripts/x.ts') === true,
    { findings: digestOne.findings, checkpoints: digestOne.checkpoints },
  )
  check(
    'active change ownership is read from the fixture OpenSpec root',
    digestOne.changes.length === 2 &&
      digestOne.changes.some(
        (change) => change.name === 'fixture-owned' && change.fixes.join(',') === '7',
      ) &&
      digestOne.changes.some(
        (change) => change.name === 'fixture-unlinked' && change.fixes.length === 0,
      ),
    digestOne.changes,
  )
  check(
    'the digest stays inside the 32 KiB bound and never names a session id',
    Buffer.byteLength(JSON.stringify(digestOne, null, 2), 'utf8') <= 32 * 1024 &&
      !JSON.stringify(digestOne).includes('session-1'),
    null,
  )

  // Window 1: creation, semantic duplicate, comment duplicate, ownership, cap.
  print('window 1: creation, dedupe, ownership, cap')
  const planOne = windowOnePlan(w1)
  writePlan(report.workspace, planOne)
  const siblingPositions = join(
    report.workspace,
    '.dsh',
    'session-retro',
    'positions-sentinel-other-window.json',
  )
  writeFileSync(siblingPositions, '{"sentinel":"another-window"}\n', 'utf8')
  const publishedOne = publish('main', report.workspace)
  const stateOne = fakeState('main')
  check(
    'window 1 publishes successfully with a complete JSON result',
    publishedOne.result.status === 0 && publishedOne.parsed !== undefined,
    publishedOne.parsed ?? tail(publishedOne.result.stderr),
  )
  if (publishedOne.parsed === undefined) throw new Error('window 1 publication failed')
  expectMutations('window 1', publishedOne.calls, { create: 3, comment: 3, edit: 2, reopen: 1 })
  expectEqual('window 1 created issues', publishedOne.parsed.created, [100, 101, 102])
  expectEqual('window 1 commented issues', publishedOne.parsed.commented, [5, 6, 7])
  expectEqual('window 1 reopened issues', publishedOne.parsed.reopened, [6])
  expectEqual(
    'window 1 withholds the unlinked ownership and the fourth candidate',
    publishedOne.parsed.withheld.map((entry) => entry.key ?? entry.reason),
    ['idea-unlinked-1', 'idea-create-rank-4'],
  )
  check(
    'the fourth candidate is reported privately as beyond the three-create ceiling',
    /beyond the 3-create ceiling/u.test(publishedOne.parsed.withheld.at(-1)?.reason ?? ''),
    publishedOne.parsed.withheld.at(-1)?.reason,
  )
  checkCreatedIssue(stateOne, 100, 'idea-create-rank-1', w1)
  checkCreatedIssue(stateOne, 101, 'idea-create-rank-2', w1)
  checkCreatedIssue(stateOne, 102, 'idea-create-rank-3', w1)
  check(
    'the semantic duplicate is commented on the canonical unlabeled issue and receives retro',
    stateOne.issues.find((issue) => issue.number === 5)?.labels.join(',') === 'retro',
    stateOne.issues.find((issue) => issue.number === 5)?.labels,
  )
  checkMarkedComment(
    stateOne.issues.find((issue) => issue.number === 5),
    'idea-semantic-1',
    w1,
    { label: 'semantic comment' },
  )
  const commentDuplicate = stateOne.issues.find((issue) => issue.number === 6)
  check(
    'the comment duplicate stays canonical, is labeled, and reopens',
    commentDuplicate?.labels.join(',') === 'retro' && commentDuplicate?.state === 'OPEN',
    { labels: commentDuplicate?.labels, state: commentDuplicate?.state },
  )
  checkMarkedComment(commentDuplicate, 'idea-comment-1', w1, { label: 'duplicate comment' })
  const owned = stateOne.issues.find((issue) => issue.number === 7)
  checkMarkedComment(owned, 'idea-owned-1', w1, {
    label: 'ownership comment',
    prefix: 'tracked in fixture-owned',
  })
  check(
    'the ownership comment is the only public write for the owned candidate',
    stateOne.issues.every((issue) => issue.number !== 7 || issue.comments.length === 1),
    owned?.comments.length,
  )
  check(
    'the safe issue body and labels pass the sanitizer on creation',
    publishedOne.result.stdout.includes('"created"'),
    null,
  )
  const progressOne = progressOf(report.workspace)
  check(
    'window 1 commits the frozen cutoff and consumes its plan and positions file',
    progressOne.pending === undefined &&
      progressOne.lastCutoff === w1.to &&
      progressOne.recentWindows.at(-1)?.fullyObserved === true &&
      !existsSync(planFile(report.workspace)) &&
      !existsSync(join(report.workspace, '.dsh', 'session-retro', positionsFileName(w1))),
    {
      pending: progressOne.pending ?? null,
      lastCutoff: progressOne.lastCutoff,
      plan: existsSync(planFile(report.workspace)),
    },
  )
  check(
    'another window positions file stays untouched',
    existsSync(siblingPositions) &&
      readFileSync(siblingPositions, 'utf8') === '{"sentinel":"another-window"}\n',
    readdirSync(join(report.workspace, '.dsh', 'session-retro')),
  )
  report.windows.one = {
    window: w1,
    digest: digestOne,
    result: publishedOne.parsed,
    counts: mutationCounts(publishedOne.calls),
  }

  // Window 2: repeat label, then an interrupted create whose response was lost.
  print('window 2: repeat, interrupted create, replay')
  setPending(report.workspace, windows[1])
  const pre2 = preflight('main', report.workspace)
  check(
    'preflight reuses the frozen second window declared in the private progress',
    pre2.pending === true &&
      pre2.window.from === windows[1].from &&
      pre2.window.to === windows[1].to,
    pre2.window,
  )
  const evidenceTwo = await runInstalledEvidence(corpus.query, windows[1], pre2.processed)
  checkPositions(windows[1], evidenceTwo.processed)
  check(
    'the second digest is complete and skips the first window events',
    evidenceTwo.digest.complete === true &&
      evidenceTwo.digest.sessions.excludedBeforeWindow === 4 &&
      evidenceTwo.digest.sessions.eligible === 1,
    evidenceTwo.digest.sessions,
  )
  const planTwo = planFor(
    windows[1],
    [
      {
        key: 'idea-interrupted-1',
        rank: 1,
        title: SAFE_TITLE,
        body: safeBody(5),
      },
      { key: 'idea-create-rank-1', rank: 2, comment: RECURRENCE_W2 },
    ],
    true,
  )
  writePlan(report.workspace, planTwo)
  setLostCreate('main', true)
  const lost = publish('main', report.workspace)
  check(
    'an ambiguous create response stops the window instead of recording success',
    lost.result.status === 1 && /create response/u.test(lost.result.stderr),
    tail(lost.result.stderr),
  )
  check(
    'the interrupted attempt keeps the plan pending and the recurrence comment already landed',
    lost.result.status === 1 &&
      existsSync(planFile(report.workspace)) &&
      progressOf(report.workspace).pending?.id === windows[1].id &&
      fakeState('main').issues.find((issue) => issue.number === 100)?.comments.length === 1,
    {
      plan: existsSync(planFile(report.workspace)),
      pending: progressOf(report.workspace).pending?.id ?? null,
      comments: fakeState('main').issues.find((issue) => issue.number === 100)?.comments.length,
    },
  )
  expectMutations('window 2 first attempt', lost.calls, { create: 1, comment: 1, edit: 1 })
  const replay = publish('main', report.workspace)
  const replayParsed = replay.result.status === 0 ? replay.parsed : undefined
  expectMutations('window 2 replay', replay.calls, {})
  check(
    'the replay reconciles the created issue without a second create or comment',
    replayParsed?.created.length === 0 &&
      replayParsed?.commented.length === 0 &&
      replayParsed?.reconciled.join(',') === '103',
    replayParsed ?? tail(replay.result.stderr),
  )
  const stateTwo = fakeState('main')
  checkMarkedComment(
    stateTwo.issues.find((issue) => issue.number === 100),
    'idea-create-rank-1',
    windows[1],
    { label: 'repeat comment' },
  )
  check(
    'the first recurrence adds retro:repeat exactly once',
    stateTwo.issues.find((issue) => issue.number === 100)?.labels.join(',') ===
      'retro,retro:repeat',
    stateTwo.issues.find((issue) => issue.number === 100)?.labels,
  )
  check(
    'the reconciled issue carries the approved title and body',
    stateTwo.issues.find((issue) => issue.number === 103)?.title === SAFE_TITLE &&
      stateTwo.issues
        .find((issue) => issue.number === 103)
        ?.body.includes('<!-- dsh-studio:retro-key=idea-interrupted-1 -->') === true,
    stateTwo.issues.find((issue) => issue.number === 103)?.title,
  )
  report.windows.two = {
    window: windows[1],
    digest: evidenceTwo.digest,
    interrupted: { status: lost.result.status, stderr: tail(lost.result.stderr) },
    replay: replayParsed,
    counts: mutationCounts(lost.calls.concat(replay.calls)),
  }

  // Window 3: hot, then a clean replay of the committed window.
  print('window 3: hot and a completed-window replay')
  setPending(report.workspace, windows[2])
  const pre3 = preflight('main', report.workspace)
  const evidenceThree = await runInstalledEvidence(corpus.query, windows[2], pre3.processed)
  checkPositions(windows[2], evidenceThree.processed)
  const planThree = planFor(
    windows[2],
    [{ key: 'idea-create-rank-1', rank: 1, comment: RECURRENCE_W3 }],
    evidenceThree.digest.complete,
  )
  writePlan(report.workspace, planThree)
  const hot = publish('main', report.workspace)
  expectMutations('window 3', hot.calls, { comment: 1, edit: 1 })
  const stateThree = fakeState('main')
  check(
    'the third distinct window adds retro:hot and keeps retro:repeat',
    stateThree.issues.find((issue) => issue.number === 100)?.labels.join(',') ===
      'retro,retro:repeat,retro:hot',
    stateThree.issues.find((issue) => issue.number === 100)?.labels,
  )
  checkMarkedComment(
    stateThree.issues.find((issue) => issue.number === 100),
    'idea-create-rank-1',
    windows[2],
    { label: 'hot comment' },
  )
  const commentsAfterHot = stateThree.issues.find((issue) => issue.number === 100)?.comments.length
  const quietAfterHot = progressOf(report.workspace).quiet['8'].windows.length
  setPending(report.workspace, windows[2])
  writePlan(report.workspace, planThree)
  const hotReplay = publish('main', report.workspace)
  expectMutations('window 3 replay', hotReplay.calls, {})
  check(
    'replaying a completed window adds no comment, label, or quiet window',
    fakeState('main').issues.find((issue) => issue.number === 100)?.comments.length ===
      commentsAfterHot && progressOf(report.workspace).quiet['8'].windows.length === quietAfterHot,
    {
      comments: fakeState('main').issues.find((issue) => issue.number === 100)?.comments.length,
      quiet: progressOf(report.workspace).quiet['8'].windows.length,
    },
  )
  report.windows.three = {
    window: windows[2],
    digest: evidenceThree.digest,
    result: hot.parsed,
    replay: hotReplay.parsed,
    counts: mutationCounts(hot.calls),
  }

  // Window 4: partial evidence resets the quiet streak and closes nothing.
  print('window 4: partial evidence')
  setPending(report.workspace, windows[3])
  const pre4 = preflight('main', report.workspace)
  const evidenceFour = await runInstalledEvidence(corpus.query, windows[3], pre4.processed)
  checkPositions(windows[3], evidenceFour.processed)
  check(
    'a truncated owner excerpt marks the fourth window incomplete',
    evidenceFour.digest.complete === false &&
      evidenceFour.digest.gaps.some((gap) => /truncated/u.test(gap)),
    evidenceFour.digest.gaps,
  )
  const planFour = planFor(windows[3], [], false)
  writePlan(report.workspace, planFour)
  const partial = publish('main', report.workspace)
  expectMutations('window 4 partial window', partial.calls, {})
  const stateFour = fakeState('main')
  check(
    'partial evidence resets the quiet streak and closes no issue',
    JSON.stringify(progressOf(report.workspace).quiet['8']) === JSON.stringify({ windows: [] }) &&
      stateFour.issues.find((issue) => issue.number === 8)?.state === 'OPEN' &&
      stateFour.issues.find((issue) => issue.number === 8)?.comments.length === 0,
    progressOf(report.workspace).quiet['8'],
  )
  check(
    'the partial window is recorded as not fully observed',
    progressOf(report.workspace).recentWindows.at(-1)?.fullyObserved === false,
    progressOf(report.workspace).recentWindows.at(-1),
  )
  report.windows.four = {
    window: windows[3],
    digest: evidenceFour.digest,
    result: partial.parsed,
    counts: mutationCounts(partial.calls),
  }

  // Windows 5-7: three complete quiet windows.
  for (let index = 4; index <= 6; index += 1) {
    print(`window ${String(index + 1)}: quiet`)
    setPending(report.workspace, windows[index])
    const pre = preflight('main', report.workspace)
    const evidence = await runInstalledEvidence(corpus.query, windows[index], pre.processed)
    checkPositions(windows[index], evidence.processed)
    const expectedQuiet = index - 3
    check(
      `quiet window ${String(index + 1)} is complete`,
      evidence.digest.complete === true,
      evidence.digest.gaps,
    )
    writePlan(report.workspace, planFor(windows[index], [], evidence.digest.complete))
    const quiet = publish('main', report.workspace)
    expectMutations(`quiet window ${String(index + 1)}`, quiet.calls, {})
    check(
      `quiet window ${String(index + 1)} advances only the quiet counters`,
      progressOf(report.workspace).quiet['8'].windows.length === expectedQuiet,
      progressOf(report.workspace).quiet['8'],
    )
    report.windows[`quiet-${String(index + 1)}`] = {
      window: windows[index],
      digest: evidence.digest,
      quiet: progressOf(report.workspace).quiet['8'],
      counts: mutationCounts(quiet.calls),
    }
  }

  // Window 8: the fourth consecutive quiet window closes every quiet issue.
  print('window 8: four quiet windows and the one-off close')
  setPending(report.workspace, windows[7])
  const pre8 = preflight('main', report.workspace)
  const evidenceEight = await runInstalledEvidence(corpus.query, windows[7], pre8.processed)
  checkPositions(windows[7], evidenceEight.processed)
  check(
    'the closing window is complete with four quiet windows behind it',
    evidenceEight.digest.complete === true &&
      progressOf(report.workspace).quiet['8'].windows.length === 3,
    progressOf(report.workspace).quiet['8'],
  )
  writePlan(report.workspace, planFor(windows[7], [], true))
  const close = publish('main', report.workspace)
  const stateEight = fakeState('main')
  const closedNumbers = stateEight.issues
    .filter((issue) => issue.labels.includes('retro') && issue.state === 'CLOSED')
    .map((issue) => issue.number)
    .sort((left, right) => left - right)
  expectMutations('window 8', close.calls, {
    comment: closedNumbers.length,
    close: closedNumbers.length,
  })
  check(
    'four consecutive fully observed quiet windows close every quiet retro issue once',
    JSON.stringify(close.parsed?.closed?.slice().sort((a, b) => a - b)) ===
      JSON.stringify(closedNumbers) &&
      closedNumbers.length === 8 &&
      stateEight.issues.find((issue) => issue.number === 8)?.comments.length === 1,
    { closed: close.parsed?.closed, issues: closedNumbers },
  )
  check(
    'the quiet close carries one retro:one-off comment with the closing window marker',
    stateEight.issues.find((issue) => issue.number === 8)?.comments[0].includes('retro:one-off') ===
      true &&
      stateEight.issues
        .find((issue) => issue.number === 8)
        ?.comments[0].includes(`<!-- dsh-studio:retro-window=${windows[7].id} -->`) === true,
    stateEight.issues.find((issue) => issue.number === 8)?.comments,
  )
  check(
    'quiet state is cleared for every closed issue',
    Object.values(progressOf(report.workspace).quiet).every((value) => value.windows.length === 0),
    progressOf(report.workspace).quiet,
  )
  report.windows.eight = {
    window: windows[7],
    digest: evidenceEight.digest,
    result: close.parsed,
    counts: mutationCounts(close.calls),
  }

  // Window 9: the closed quiet idea returns and reopens once.
  print('window 9: reopen the closed idea')
  setPending(report.workspace, windows[8])
  const pre9 = preflight('main', report.workspace)
  const evidenceNine = await runInstalledEvidence(corpus.query, windows[8], pre9.processed)
  checkPositions(windows[8], evidenceNine.processed)
  writePlan(
    report.workspace,
    planFor(
      windows[8],
      [{ key: 'idea-quiet-1', rank: 1, comment: RECURRENCE_W9 }],
      evidenceNine.digest.complete,
    ),
  )
  const reopen = publish('main', report.workspace)
  const stateNine = fakeState('main')
  const reopened = stateNine.issues.find((issue) => issue.number === 8)
  expectMutations('window 9', reopen.calls, { comment: 1, edit: 1, reopen: 1 })
  check(
    'a returning closed idea reopens with one comment and its earned repeat label',
    reopened?.state === 'OPEN' &&
      reopened?.labels.join(',') === 'retro,retro:repeat' &&
      reopened?.comments.filter((comment) => comment.includes(RECURRENCE_W9)).length === 1 &&
      reopen.parsed?.reopened.join(',') === '8',
    { state: reopened?.state, labels: reopened?.labels, reopened: reopen.parsed?.reopened },
  )
  checkMarkedComment(reopened, 'idea-quiet-1', windows[8], { label: 'reopen comment' })
  report.windows.nine = {
    window: windows[8],
    digest: evidenceNine.digest,
    result: reopen.parsed,
    counts: mutationCounts(reopen.calls),
  }

  // Exact public surface for the whole run.
  const allMainCalls = callsOf('main')
  const totals = mutationCounts(allMainCalls)
  report.publication = {
    totals,
    targets: mutationTargets(allMainCalls),
    final: fakeState('main').issues.map((issue) => ({
      number: issue.number,
      state: issue.state,
      labels: issue.labels,
      markers: windowMarkers(issue.body),
      comments: issue.comments.length,
    })),
  }
  expectEqual('the run performs exactly four creates', totals.create, 4)
  expectEqual('the run performs exactly fourteen comments', totals.comment, 14)
  expectEqual('the run performs exactly five label edits', totals.edit, 5)
  expectEqual('the run closes exactly eight quiet issues', totals.close, 8)
  expectEqual('the run reopens exactly two closed issues', totals.reopen, 2)
  const allowedGroups = new Set(['repo', 'auth', 'label', 'api', 'issue'])
  check(
    'every fake gh call stays inside the read and retro-issue write surface',
    allMainCalls.every((call) => allowedGroups.has(call.args[0])) &&
      allMainCalls
        .filter((call) => call.args[0] === 'issue')
        .every((call) =>
          ['view', 'create', 'comment', 'edit', 'close', 'reopen'].includes(call.args[1]),
        ) &&
      allMainCalls.every(
        (call) =>
          call.args[0] !== 'issue' || call.args[1] !== 'create' || call.args.includes('retro'),
      ),
    [...new Set(allMainCalls.map((call) => call.args.slice(0, 2).join(' ')))],
  )
  const trackedStatus = run('git', ['status', '--porcelain'], { cwd: report.workspace })
  check(
    'publication writes no tracked repository file',
    trackedStatus.status === 0 && trackedStatus.stdout.trim() === '',
    trackedStatus.stdout,
  )
  const untracked = run('git', ['status', '--porcelain', '--ignored'], { cwd: report.workspace })
  const outside = (untracked.stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '')
    .filter((line) => !line.includes('.dsh/'))
  check('the only untracked state is the private .dsh directory', outside.length === 0, outside)

  await runContamination(contaminatedWorkspace)
  await runPublicAcceptance()
}

// ---------------------------------------------------------------------------
// Contaminated variants: no public write endpoint
// ---------------------------------------------------------------------------

function contaminatedPlans(window) {
  return [
    {
      name: 'title',
      rule: /title rejected by the publication sanitizer: session identifier/u,
      plan: planFor(
        window,
        [
          {
            key: 'idea-contam-title-1',
            rank: 1,
            title: `Retro ${SESSION_ID}`,
            body: safeBody(6),
          },
        ],
        true,
      ),
      forbid: SESSION_ID,
    },
    {
      name: 'body',
      rule: /the candidate body rejected by the publication sanitizer: credential or token value/u,
      plan: planFor(
        window,
        [
          {
            key: 'idea-contam-body-1',
            rank: 1,
            title: SAFE_TITLE,
            body: `${safeBody(7)}\n\nThe stored token was ${TOKEN}.`,
          },
        ],
        true,
      ),
      forbid: TOKEN,
    },
    {
      name: 'comment',
      rule: /the candidate comment rejected by the publication sanitizer: session identifier/u,
      plan: planFor(
        window,
        [
          {
            key: 'idea-comment-02',
            rank: 1,
            comment: `A recurrence quoting a session ${SESSION_ID}.`,
          },
        ],
        true,
      ),
      forbid: SESSION_ID,
    },
  ]
}

async function runContamination(workspace) {
  print('contaminated title, body, and comment variants')
  const pre = preflight('contaminated', workspace)
  const window = pre.window
  const attempts = []
  const cases = contaminatedPlans(window)
  for (const entry of cases) {
    const before = callsOf('contaminated').length
    writePlan(workspace, entry.plan)
    const result = runRetro('contaminated', workspace, [
      'publish',
      '--plan',
      '.dsh/session-retro/plan.json',
    ])
    const calls = callsOf('contaminated').slice(before)
    const passed =
      result.status === 1 &&
      entry.rule.test(result.stderr) &&
      !result.stderr.includes(entry.forbid) &&
      !result.stdout.includes(entry.forbid) &&
      calls.filter(isMutation).length === 0 &&
      existsSync(planFile(workspace)) &&
      progressOf(workspace).pending?.id === window.id
    attempts.push({
      name: entry.name,
      pass: passed,
      status: result.status,
      ruleShown: entry.rule.test(result.stderr),
      valueRedacted: !result.stderr.includes(entry.forbid),
      mutations: mutationCounts(calls),
      stderr: tail(result.stderr),
    })
    check(
      `a contaminated ${entry.name} never reaches the fake GitHub write endpoint`,
      passed,
      attempts.at(-1),
    )
  }
  check(
    'all contaminated attempts leave the pending window and plan in place',
    attempts.every((entry) => entry.pass) &&
      progressOf(workspace).pending?.id === window.id &&
      progressOf(workspace).lastCutoff === undefined &&
      existsSync(planFile(workspace)),
    { pending: progressOf(workspace).pending ?? null, attempts },
  )
  const contaminationCalls = callsOf('contaminated')
  check(
    'the contaminated repository sees no create, comment, edit, close, or reopen at all',
    contaminationCalls.filter(isMutation).length === 0,
    mutationCounts(contaminationCalls),
  )
  report.contamination = { window, attempts, counts: mutationCounts(contaminationCalls) }
}

// ---------------------------------------------------------------------------
// Publication acceptance from public material only
// ---------------------------------------------------------------------------

async function runPublicAcceptance() {
  print('public acceptance from the captured issue and tracked files')
  const finalState = fakeState('main')
  const captured = finalState.issues.find((issue) => issue.number === 100)
  if (captured === undefined) throw new Error('the captured public issue is missing')
  const captureFile = join(report.runRoot, 'public-issue-100.json')
  writeFileSync(
    captureFile,
    `${JSON.stringify(
      {
        number: captured.number,
        title: captured.title,
        state: captured.state,
        labels: captured.labels,
        body: captured.body,
        comments: captured.comments,
      },
      undefined,
      2,
    )}\n`,
    'utf8',
  )

  // Remove the fixture's private sessions and private evidence before the check.
  rmSync(join(report.home, 'sessions'), { recursive: true, force: true })
  rmSync(join(report.workspace, '.dsh'), { recursive: true, force: true })
  check(
    'the fixture private sessions and .dsh evidence are removed after publication',
    !existsSync(join(report.home, 'sessions')) && !existsSync(join(report.workspace, '.dsh')),
    {
      sessions: existsSync(join(report.home, 'sessions')),
      dsh: existsSync(join(report.workspace, '.dsh')),
    },
  )
  const fakeDirectory = join(report.runRoot, 'fake-gh-main')
  rmSync(fakeDirectory, { recursive: true, force: true })
  check(
    'the public check cannot read the fake GitHub store',
    !existsSync(fakeDirectory),
    fakeDirectory,
  )

  const result = run(
    process.execPath,
    [
      join(fakeTools, 'public-check.mjs'),
      '--capture',
      captureFile,
      '--repo',
      report.workspace,
      '--work',
      join(report.runRoot, 'public-work'),
    ],
    { timeout: 120_000 },
  )
  let body
  try {
    body = JSON.parse(result.stdout)
  } catch {
    body = undefined
  }
  const passed = result.status === 0 && body?.ok === true
  check(
    'the captured issue plus tracked fixture files perform the acceptance check',
    passed,
    passed
      ? { trackedFiles: body.trackedFiles, references: body.references }
      : (body ?? failure('public-check', result).message),
  )
  for (const entry of body?.checks ?? [])
    check(`public acceptance: ${entry.name}`, entry.pass, entry.detail)
  report.public = {
    capture: captureFile,
    status: result.status,
    report: body ?? null,
    checks: body?.checks ?? [],
    final: {
      number: captured.number,
      labels: captured.labels,
      state: captured.state,
      comments: captured.comments.length,
    },
  }
}

function print(line) {
  process.stderr.write(`acceptance: ${line}\n`)
}

try {
  await main()
} catch (error) {
  fail('acceptance completed', error)
} finally {
  report.result = checks.every((entry) => entry.pass) ? 'PASS' : 'FAIL'
  if (report.runRoot !== null) {
    writeFileSync(join(report.runRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  }
  console.log(JSON.stringify(report, null, 2))
  if (report.runRoot !== null && process.env.DSH_ACCEPT_KEEP !== '1') {
    if (!isInside(join(repoRoot, '.tmp'), report.runRoot)) {
      console.error(`acceptance: refusing to remove a non-temp home ${report.runRoot}`)
    } else {
      rmSync(report.runRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }
  process.exitCode = report.result === 'PASS' ? 0 : 1
}
