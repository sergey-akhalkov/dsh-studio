#!/usr/bin/env node
/**
 * Manual host acceptance for the shipped Agent teamwork default
 * (`enable-agent-teamwork-default`, tasks 1.2-1.7 and 3.2).
 *
 * The acceptance creates a throwaway `DSH_HOME`, a temporary workspace with a
 * fake OpenSpec change, and two disposable profiles:
 *
 * - `accept`: `@deepseek-ai/dsh-base` plus the generated `@dsh-studio/setup`
 *   bundle from this checkout, with no `agent-team` profile override.
 * - `accept-off`: the same composition plus a profile patch that restores
 *   `defaultEnabled: false` and `maxTasks: 256` (task 1.7).
 *
 * Both profiles link the setup package from this checkout (no registry
 * install), mount the fixture in `scripts/manual/fixtures/agent-teamwork-provider`,
 * and point the default model at its scripted `local-test` route.
 *
 * Each scenario runs one DSH process that performs controlled session work and
 * exits; the driver then flushes nothing itself — it reads the persisted
 * session JSONL and inspects the `team/mode` records and the `request/header`
 * tool schemas that the real runtime wrote. The live-inheritance case keeps one
 * root and one descendant alive in a single process and gates every model
 * step, so the three descendant requests run under on, off, then on modes.
 *
 * Run `pnpm build && pnpm gen` first: the profiles link the generated setup
 * patch and vendored tree from this worktree. Requirements: the installed DSH
 * CLI (>=0.2.2-rc.2 <0.3.0) and Node >= 24.18.
 *
 * Run: `node scripts/manual/accept-agent-teamwork.mjs`
 * Env: `DSH_CLI` overrides the CLI command (quote a path with spaces);
 *      `DSH_ACCEPT_KEEP=1` keeps the throwaway home for inspection.
 */
import { spawnSync } from 'node:child_process'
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
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { parse } from 'yaml'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const setupDir = join(repoRoot, 'packages', 'setup')
const fixtureDir = join(repoRoot, 'scripts', 'manual', 'fixtures', 'agent-teamwork-provider')
const PROFILE = 'accept'
const PROFILE_OFF = 'accept-off'
const FIXTURE_PACKAGE = 'dsh-accept-agent-teamwork'
const TEAM_TOOLS = ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']
const TEAM_TOOLS_SORTED = [...TEAM_TOOLS].sort()
const CASE_IDS = ['1.3', '1.4', '1.5', '1.6', '1.7']

const checks = []
const ranCases = new Set()
const report = {
  result: 'FAIL',
  dshVersion: null,
  dshCli: null,
  runRoot: null,
  home: null,
  workspace: null,
  profiles: {},
  cases: {},
  checks,
}

function check(name, pass, detail) {
  const entry = { name, pass: Boolean(pass) }
  if (detail !== undefined) entry.detail = detail
  checks.push(entry)
  return entry.pass
}

function fail(name, error) {
  check(name, false, error instanceof Error ? error.message : String(error))
}

function quote(arg) {
  return `"${arg.replaceAll('"', '\\"')}"`
}

function commandLine(base, args) {
  const baseCommand = base.includes(' ') && !base.startsWith('"') ? quote(base) : base
  return [baseCommand, ...args.map(quote)].join(' ')
}

/** Run one CLI command through the shell so the Windows `.cmd` shim works. */
function run(base, args, options = {}) {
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

/** Locate the real installed CLI without hard-coding a machine path. */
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

/** Write one throwaway profile that links the candidate setup and the fixture. */
function writeProfile(name, patchExtra) {
  const dir = join(report.home, 'profiles', name)
  const modules = join(dir, 'node_modules')
  const scoped = join(modules, '@dsh-studio')
  mkdirSync(scoped, { recursive: true })
  const manifest = {
    name: `dsh-profile-${name}`,
    private: true,
    dependencies: {
      '@dsh-studio/setup': linkSpec(setupDir),
      [FIXTURE_PACKAGE]: `file:${fixtureDir.replaceAll('\\', '/')}`,
    },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@dsh-studio/setup'] } },
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    [
      '- id: dsh-studio-hindsight',
      '  disabled: true',
      ...patchExtra,
      '- id: agent-default-model',
      '  config:',
      '    provider: local-test',
      '    model: fake',
      '- insert:',
      '    - id: accept-agent-teamwork',
      `      name: ${FIXTURE_PACKAGE}`,
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(dir, 'pnpm-workspace.yaml'),
    'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
  )
  const setupLink = join(scoped, 'setup')
  symlinkSync(setupDir, setupLink, process.platform === 'win32' ? 'junction' : 'dir')
  cpSync(fixtureDir, join(modules, FIXTURE_PACKAGE), { recursive: true })
  return dir
}

/** Create the temporary workspace and its fake OpenSpec change. */
function writeWorkspace(workspace) {
  const change = join(workspace, 'openspec', 'changes', 'acceptance-change')
  mkdirSync(join(change, 'specs', 'acceptance'), { recursive: true })
  writeFileSync(join(workspace, 'openspec', 'config.yaml'), 'schema: spec-driven\n')
  writeFileSync(
    join(workspace, 'openspec', 'changes', 'acceptance-change', 'proposal.md'),
    '# Proposal\n\nProve the shipped Agent teamwork default in a throwaway host.\n',
  )
  writeFileSync(
    join(workspace, 'openspec', 'changes', 'acceptance-change', 'design.md'),
    '# Design\n\nDrive one controlled model step at a time.\n',
  )
  writeFileSync(
    join(workspace, 'openspec', 'changes', 'acceptance-change', 'tasks.md'),
    '# Tasks\n\n- [ ] 1.1 Observe the acceptance sessions.\n',
  )
  writeFileSync(
    join(workspace, 'openspec', 'changes', 'acceptance-change', 'specs', 'acceptance', 'spec.md'),
    '# Spec Delta\n\n## ADDED Requirements\n\n### Requirement: Acceptance\n\nProve the default.\n',
  )
}

/**
 * Decode a session log. DSH appends one zstd frame per write, and Node's
 * one-shot decoder stops after the first frame, so split on the frame magic.
 * shortcut: assumes frame magic does not occur inside compressed data; a false
 * split fails its decompression and is merged back.
 */
function decodeZstdFrames(buffer) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts = []
  for (let found = buffer.indexOf(magic); found !== -1; found = buffer.indexOf(magic, found + 1)) {
    starts.push(found)
  }
  if (starts[0] !== 0) throw new Error('session log does not start with a zstd frame')
  starts.push(buffer.length)
  let text = ''
  let frame = 0
  while (frame < starts.length - 1) {
    let decoded = false
    for (let end = frame + 1; end < starts.length; end += 1) {
      try {
        text += zstdDecompressSync(buffer.subarray(starts[frame], starts[end])).toString('utf8')
        frame = end
        decoded = true
        break
      } catch {}
    }
    if (!decoded) throw new Error(`unreadable zstd frame at offset ${starts[frame]}`)
  }
  return text
}

/** Read every persisted session log under one throwaway home, keyed by id. */
function readSessions() {
  const root = join(report.home, 'sessions')
  const sessions = new Map()
  if (!existsSync(root)) return sessions
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (entry.name !== 'session.v4.jsonl.zstd') continue
      const lines = decodeZstdFrames(readFileSync(path))
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line))
      const header = lines[0]
      if (header.type !== 'session') throw new Error(`${path} does not start with a session header`)
      sessions.set(header.id, { path, header, events: lines.slice(1) })
    }
  }
  walk(root)
  return sessions
}

function sessionOf(sessions, id, label) {
  const session = sessions.get(id)
  if (session === undefined) throw new Error(`${label}: session ${id} was not persisted`)
  return session
}

function teamModes(session) {
  return session.events
    .filter((event) => event.type === 'team/mode')
    .map((event) => ({ seq: event.seq, enabled: event.data.enabled }))
}

function requestHeaders(session) {
  return session.events
    .filter((event) => event.type === 'request/header')
    .map((event) => ({
      seq: event.seq,
      reason: event.data.reason,
      tools: (event.data.header.tools ?? []).map((tool) => tool.name),
    }))
}

function teamToolsOf(header) {
  return header.tools.filter((name) => TEAM_TOOLS.includes(name)).sort()
}

function sameTools(actual, expected) {
  return (
    actual.length === expected.length && actual.every((name, index) => name === expected[index])
  )
}

function lastSelection(modes) {
  return modes.length === 0 ? undefined : modes.at(-1).enabled
}

/** The last inherited fork marker's seq, or -1 when the session is not seeded. */
function inheritedCut(session) {
  let cut = -1
  for (const event of session.events) {
    if (event.type === 'session/end-seed' && event.data.inherited === true) cut = event.seq
  }
  return cut
}

/** Extract the composed dump block for one top-level row id. */
function dumpEntryBlock(dump, id) {
  const lines = dump.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`)
  if (start === -1) return undefined
  const block = [lines[start]]
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^(?:- |# )/.test(lines[index])) break
    block.push(lines[index])
  }
  while (block.length > 1 && block.at(-1).trim() === '') block.pop()
  return block.join('\n')
}

function composedRow(dump, id) {
  const block = dumpEntryBlock(dump, id)
  if (block === undefined) return undefined
  const parsed = parse(block)
  return Array.isArray(parsed) ? parsed[0] : parsed
}

/** Run one scenario process and require its successful report. */
function runScenario(profile, name, env) {
  const scenarioReport = join(report.runRoot, `report-${name}.json`)
  const scenarioEnv = {
    ...env,
    DSH_ACCEPT_REPORT: scenarioReport,
    DSH_ACCEPT_MODEL_LOG: join(report.runRoot, `model-${name}.jsonl`),
  }
  const started = Date.now()
  const result = run(report.dshCli, ['--profile', profile], {
    env: scenarioEnv,
    cwd: report.workspace,
    timeout: 300_000,
  })
  const passed = result.status === 0 && existsSync(scenarioReport)
  const body = existsSync(scenarioReport)
    ? JSON.parse(readFileSync(scenarioReport, 'utf8'))
    : undefined
  check(
    `${name}: scenario process exited 0 with a report`,
    passed && body?.ok === true,
    passed ? (body?.error ?? 'ok') : failure(result.command, result).message,
  )
  report.cases[name] = {
    durationMs: Date.now() - started,
    report: body ?? null,
  }
  if (!passed || body?.ok !== true) {
    throw new Error(`${name} failed\n${tail(result.stderr)}`)
  }
  return body
}

function baseEnv() {
  const env = {
    ...process.env,
    DSH_HOME: report.home,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'OFF',
    DSH_PERMISSION_MODE: 'danger-full-access',
  }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_WEB_URL',
    'DSH_ACCEPT_SCENARIO',
    'DSH_ACCEPT_SESSION_ID',
    'DSH_ACCEPT_SOURCE_ID',
    'DSH_ACCEPT_PROMPT',
    'DSH_ACCEPT_REPORT',
    'DSH_ACCEPT_MODEL_LOG',
    'DSH_ACCEPT_GATED',
  ]) {
    delete env[key]
  }
  return env
}

function scenarioEnv(env, scenario, values = {}) {
  return {
    ...env,
    DSH_ACCEPT_SCENARIO: scenario,
    DSH_ACCEPT_SESSION_ID: values.sessionId,
    ...(values.sourceId === undefined ? {} : { DSH_ACCEPT_SOURCE_ID: values.sourceId }),
    ...(values.prompt === undefined ? {} : { DSH_ACCEPT_PROMPT: values.prompt }),
    ...(values.gated === true ? { DSH_ACCEPT_GATED: '1' } : {}),
  }
}

function checkEnabledRequest(label, header) {
  const tools = teamToolsOf(header)
  check(
    `${label}: request ${header.seq} (${header.reason}) offers exactly the four Team tools`,
    sameTools(tools, TEAM_TOOLS_SORTED),
    tools,
  )
}

function checkDisabledRequest(label, header) {
  const tools = teamToolsOf(header)
  check(
    `${label}: request ${header.seq} (${header.reason}) offers no Team tool`,
    tools.length === 0,
    tools,
  )
}

function case13(env) {
  ranCases.add('1.3')
  report.cases['1.3'] = {}
  const rootId = 'session-accept-fresh'
  const created = runScenario(
    PROFILE,
    '1.3-create',
    scenarioEnv(env, 'create', { sessionId: rootId }),
  )
  report.cases['1.3'].created = created
  let sessions = readSessions()
  let root = sessionOf(sessions, rootId, '1.3 before prompt')
  let modes = teamModes(root)
  check(
    '1.3: created root saved a Team mode on selection before any prompt',
    lastSelection(modes) === true,
    modes,
  )
  check(
    '1.3: no model request was made before the first prompt',
    requestHeaders(root).length === 0,
    requestHeaders(root).map((header) => header.seq),
  )

  runScenario(
    PROFILE,
    '1.3-prompt',
    scenarioEnv(env, 'resume-prompt', {
      sessionId: rootId,
      prompt: 'First acceptance prompt.',
    }),
  )
  sessions = readSessions()
  root = sessionOf(sessions, rootId, '1.3 after prompt')
  modes = teamModes(root)
  const requests = requestHeaders(root)
  check(
    '1.3: the saved selection stayed on after the first prompt',
    lastSelection(modes) === true,
    modes,
  )
  check(
    '1.3: the root made exactly one model request',
    requests.length === 1,
    requests.map((header) => header.seq),
  )
  if (requests[0] !== undefined) checkEnabledRequest('1.3', requests[0])
  report.cases['1.3'].sessionId = rootId
  report.cases['1.3'].teamModes = modes
  report.cases['1.3'].requests = requests
}

function case14(env) {
  ranCases.add('1.4')
  report.cases['1.4'] = {}
  const sourceId = 'session-accept-fixture'
  const forkId = 'session-accept-fork'
  runScenario(
    PROFILE_OFF,
    '1.4-create-off',
    scenarioEnv(env, 'create-prompt', {
      sessionId: sourceId,
      prompt: 'Fixture root step with Team mode off.',
    }),
  )
  let sessions = readSessions()
  let source = sessionOf(sessions, sourceId, '1.4 fixture root')
  check(
    '1.4: the off-profile fixture root recorded no team/mode event',
    teamModes(source).length === 0,
    teamModes(source),
  )
  const sourceRequests = requestHeaders(source)
  check(
    '1.4: the off-profile fixture root made one Team-less request',
    sourceRequests.length === 1,
    sourceRequests.map((header) => header.seq),
  )
  if (sourceRequests.at(-1) !== undefined)
    checkDisabledRequest('1.4 fixture root', sourceRequests.at(-1))

  runScenario(
    PROFILE,
    '1.4-resume',
    scenarioEnv(env, 'resume-prompt', {
      sessionId: sourceId,
      prompt: 'Resumed fixture root step under the setup default.',
    }),
  )
  sessions = readSessions()
  source = sessionOf(sessions, sourceId, '1.4 resumed root')
  check(
    '1.4: resume applied no Team default and saved no selection',
    teamModes(source).length === 0,
    teamModes(source),
  )
  const resumedRequests = requestHeaders(source)
  check(
    '1.4: resume made one new request',
    resumedRequests.length === 2,
    resumedRequests.map((header) => header.seq),
  )
  if (resumedRequests.at(-1) !== undefined)
    checkDisabledRequest('1.4 resumed root', resumedRequests.at(-1))

  runScenario(PROFILE, '1.4-fork', scenarioEnv(env, 'fork', { sessionId: forkId, sourceId }))
  sessions = readSessions()
  let fork = sessionOf(sessions, forkId, '1.4 fork')
  const forkModes = teamModes(fork)
  check(
    '1.4: the fork is an ordinary root linked to its source history',
    fork.header.isSeeded === true &&
      fork.header.parentSession === sourceId &&
      fork.header.origin === undefined,
    {
      isSeeded: fork.header.isSeeded,
      parentSession: fork.header.parentSession,
      origin: fork.header.origin,
    },
  )
  check(
    '1.4: the fork saved Team mode on before its first prompt',
    lastSelection(forkModes) === true,
    forkModes,
  )
  const forkCut = inheritedCut(fork)
  const forkOwnBeforePrompt = requestHeaders(fork).filter((header) => header.seq > forkCut)
  check(
    '1.4: the fork made no fork-owned request before its first prompt',
    forkOwnBeforePrompt.length === 0,
    forkOwnBeforePrompt.map((header) => header.seq),
  )

  runScenario(
    PROFILE,
    '1.4-fork-prompt',
    scenarioEnv(env, 'resume-prompt', {
      sessionId: forkId,
      prompt: 'First fork-owned model step.',
    }),
  )
  sessions = readSessions()
  fork = sessionOf(sessions, forkId, '1.4 prompted fork')
  const forkRequests = requestHeaders(fork).filter((header) => header.seq > forkCut)
  check(
    '1.4: the fork made exactly one fork-owned request',
    forkRequests.length === 1,
    forkRequests.map((header) => header.seq),
  )
  if (forkRequests[0] !== undefined) checkEnabledRequest('1.4 fork', forkRequests[0])
  report.cases['1.4'].sourceId = sourceId
  report.cases['1.4'].forkId = forkId
  report.cases['1.4'].sourceTeamModes = teamModes(source)
  report.cases['1.4'].forkTeamModes = teamModes(fork)
  report.cases['1.4'].forkInheritedCount = forkCut + 1
  report.cases['1.4'].sourceRequests = resumedRequests
  report.cases['1.4'].forkRequests = forkRequests
}

function case15(env) {
  ranCases.add('1.5')
  report.cases['1.5'] = {}
  const savedOffId = 'session-accept-saved-off'
  const replayId = 'session-accept-replay-off'
  runScenario(
    PROFILE,
    '1.5-save-off',
    scenarioEnv(env, 'create-toggle-off', { sessionId: savedOffId }),
  )
  let sessions = readSessions()
  let savedOff = sessionOf(sessions, savedOffId, '1.5 saved-off root')
  const modes = teamModes(savedOff)
  check(
    '1.5: the root saved an explicit off selection',
    modes.length === 2 && modes[0].enabled === true && modes[1].enabled === false,
    modes,
  )
  check(
    '1.5: no model request was made while saving the off selection',
    requestHeaders(savedOff).length === 0,
    requestHeaders(savedOff).map((header) => header.seq),
  )

  runScenario(
    PROFILE,
    '1.5-resume',
    scenarioEnv(env, 'resume-prompt', {
      sessionId: savedOffId,
      prompt: 'Resumed saved-off model step.',
    }),
  )
  sessions = readSessions()
  savedOff = sessionOf(sessions, savedOffId, '1.5 resumed saved-off root')
  const resumedModes = teamModes(savedOff)
  check(
    '1.5: resume kept the explicit off selection',
    lastSelection(resumedModes) === false,
    resumedModes,
  )
  check(
    '1.5: resume appended no replacement team/mode event',
    resumedModes.length === 2,
    resumedModes,
  )
  const resumedRequests = requestHeaders(savedOff)
  check(
    '1.5: the resumed root made exactly one request',
    resumedRequests.length === 1,
    resumedRequests.map((header) => header.seq),
  )
  if (resumedRequests[0] !== undefined)
    checkDisabledRequest('1.5 resumed saved-off root', resumedRequests[0])

  runScenario(
    PROFILE,
    '1.5-replay',
    scenarioEnv(env, 'replay-prompt', {
      sessionId: replayId,
      sourceId: savedOffId,
      prompt: 'Replayed saved-off model step.',
    }),
  )
  sessions = readSessions()
  const replay = sessionOf(sessions, replayId, '1.5 replay root')
  check(
    '1.5: the replay seed carries the explicit off selection',
    lastSelection(teamModes(replay)) === false,
    teamModes(replay),
  )
  const replaySeed = replay.events.filter((event) => event.type === 'session/end-seed').at(-1)
  const replayRequests = requestHeaders(replay).filter(
    (header) => replaySeed === undefined || header.seq > replaySeed.seq,
  )
  check(
    '1.5: the replay made exactly one new model request',
    replayRequests.length === 1,
    replayRequests.map((header) => header.seq),
  )
  if (replayRequests.at(-1) !== undefined)
    checkDisabledRequest('1.5 replay root', replayRequests.at(-1))
  report.cases['1.5'].savedOffId = savedOffId
  report.cases['1.5'].replayId = replayId
  report.cases['1.5'].resumedTeamModes = resumedModes
  report.cases['1.5'].replayTeamModes = teamModes(replay)
  report.cases['1.5'].resumedRequests = resumedRequests
  report.cases['1.5'].replayRequests = replayRequests
}

function case16(env) {
  ranCases.add('1.6')
  report.cases['1.6'] = {}
  const rootId = 'session-accept-inheritance'
  const childId = `${rootId}-child`
  const body = runScenario(
    PROFILE,
    '1.6-inheritance',
    scenarioEnv(env, 'inheritance', {
      sessionId: rootId,
      gated: true,
    }),
  )
  check(
    '1.6: the scenario reported the expected descendant identity',
    body.childId === childId,
    body.childId,
  )
  const sessions = readSessions()
  const root = sessionOf(sessions, rootId, '1.6 root')
  const child = sessionOf(sessions, childId, '1.6 descendant')
  const rootModes = teamModes(root)
  check(
    '1.6: the root records on, then off, then on',
    rootModes.length === 3 &&
      rootModes[0].enabled === true &&
      rootModes[1].enabled === false &&
      rootModes[2].enabled === true,
    rootModes,
  )
  check(
    '1.6: the descendant is a subagent child of the live root',
    child.header.origin === 'subagent' && child.header.parentSession === rootId,
    { origin: child.header.origin, parentSession: child.header.parentSession },
  )
  const requests = requestHeaders(child)
  check(
    '1.6: the same descendant made exactly three model requests',
    requests.length === 3,
    requests.map((header) => header.seq),
  )
  if (requests[0] !== undefined) checkEnabledRequest('1.6 descendant first step', requests[0])
  if (requests[1] !== undefined)
    checkDisabledRequest('1.6 descendant after toggle off', requests[1])
  if (requests[2] !== undefined) checkEnabledRequest('1.6 descendant after toggle on', requests[2])
  report.cases['1.6'].rootId = rootId
  report.cases['1.6'].childId = childId
  report.cases['1.6'].rootTeamModes = rootModes
  report.cases['1.6'].childRequests = requests
}

function case17(env, dumpOff) {
  ranCases.add('1.7')
  report.cases['1.7'] = {}
  const row = composedRow(dumpOff, 'agent-team')
  check(
    '1.7: the off profile composes agent-team with defaultEnabled false and maxTasks 256',
    row?.config?.defaultEnabled === false && row?.config?.maxTasks === 256,
    row?.config,
  )
  const rootId = 'session-accept-off-fresh'
  runScenario(
    PROFILE_OFF,
    '1.7-create-off',
    scenarioEnv(env, 'create-prompt', {
      sessionId: rootId,
      prompt: 'Fresh root step in the local override profile.',
    }),
  )
  const sessions = readSessions()
  const root = sessionOf(sessions, rootId, '1.7 off-profile root')
  const modes = teamModes(root)
  check('1.7: the fresh off-profile root saved no enabled selection', modes.length === 0, modes)
  const requests = requestHeaders(root)
  check(
    '1.7: the fresh off-profile root made exactly one request',
    requests.length === 1,
    requests.map((header) => header.seq),
  )
  if (requests[0] !== undefined) checkDisabledRequest('1.7 off-profile root', requests[0])
  report.cases['1.7'].sessionId = rootId
  report.cases['1.7'].composedAgentTeam = row?.config ?? null
  report.cases['1.7'].teamModes = modes
  report.cases['1.7'].requests = requests
}

async function main() {
  // The generated setup is the candidate under test; a stale checkout must not
  // silently pass with an older patch.
  const generatedPatch = join(setupDir, 'cordis.patch.yml')
  if (!existsSync(generatedPatch))
    throw new Error('run `pnpm gen` first: packages/setup/cordis.patch.yml is missing')
  const patchText = readFileSync(generatedPatch, 'utf8')
  check(
    'candidate setup patch carries the shipped agent-team default',
    /- id: agent-team\n\s+config:\n\s+defaultEnabled: true\n\s+maxTasks: 256/u.test(patchText),
    'packages/setup/cordis.patch.yml',
  )
  if (!checks.every((entry) => entry.pass))
    throw new Error('run `pnpm gen` first: the generated setup patch is stale')

  const cli = resolveDshCli()
  report.dshCli = cli
  const version = run(cli, ['--version'])
  if (version.status !== 0) throw failure(version.command, version)
  report.dshVersion = version.stdout.trim()

  const tmpRoot = join(repoRoot, '.tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const runRoot = mkdtempSync(join(tmpRoot, 'agent-teamwork-accept-'))
  report.runRoot = runRoot
  report.home = join(runRoot, 'home')
  report.workspace = join(runRoot, 'workspace')
  mkdirSync(report.home, { recursive: true })
  mkdirSync(report.workspace, { recursive: true })
  writeWorkspace(report.workspace)

  report.profiles[PROFILE] = writeProfile(PROFILE, [])
  report.profiles[PROFILE_OFF] = writeProfile(PROFILE_OFF, [
    '- id: agent-team',
    '  config:',
    '    defaultEnabled: false',
    '    maxTasks: 256',
  ])
  const env = baseEnv()

  const dump = run(cli, ['--profile', PROFILE, '--dump-config'], { env })
  if (dump.status !== 0) throw failure(dump.command, dump)
  const dumpOff = run(cli, ['--profile', PROFILE_OFF, '--dump-config'], { env })
  if (dumpOff.status !== 0) throw failure(dumpOff.command, dumpOff)
  const onRow = composedRow(dump.stdout, 'agent-team')
  check(
    'positive profile composes the shipped agent-team default with both values',
    onRow?.config?.defaultEnabled === true && onRow?.config?.maxTasks === 256,
    onRow?.config,
  )
  report.composed = { accept: onRow?.config ?? null }

  case13(env)
  case14(env)
  case15(env)
  case16(env)
  case17(env, dumpOff.stdout)
}

try {
  await main()
} catch (error) {
  fail('acceptance completed', error)
} finally {
  report.result = checks.every((entry) => entry.pass) ? 'PASS' : 'FAIL'
  const caseSummary = Object.fromEntries(
    CASE_IDS.map((id) => [id, ranCases.has(id) ? 'ran' : 'not run']),
  )
  report.caseSummary = caseSummary
  if (report.runRoot !== null)
    writeFileSync(join(report.runRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
  if (report.runRoot !== null && process.env.DSH_ACCEPT_KEEP !== '1') {
    if (!isInside(join(repoRoot, '.tmp'), report.runRoot)) {
      console.error(`acceptance: refusing to remove a non-temp home ${report.runRoot}`)
    } else {
      rmSync(report.runRoot, { recursive: true, force: true })
    }
  }
  process.exitCode = report.result === 'PASS' ? 0 : 1
}
