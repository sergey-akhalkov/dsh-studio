#!/usr/bin/env node
/**
 * Manual host acceptance for the workspace session coordinator
 * (`add-session-coordinator`, task 3.4).
 *
 * The acceptance boots the real installed DSH CLI on a throwaway `DSH_HOME`
 * with a throwaway profile built from this checkout's generated setup. A
 * fixture in `scripts/manual/fixtures/coordinator-provider` supplies a scripted
 * `local-test` model and drives two live root Sessions in one temp workspace:
 *
 * 1. First Host: root A escalates a coordination question through the real
 *    registered `coordinator` tool, the plugin creates one pinned coordinator
 *    Session, the user supplies a constraint in the coordinator's chat, and the
 *    coordinator publishes a decision through the same tool. The driver then
 *    reads the persisted session JSONL and the `DSH_HOME/storages` board.
 * 2. Second Host over the same `DSH_HOME`: both roots are live again and root A
 *    escalates again; the plugin must resume the same coordinator Session, and
 *    the coordinator's model input must still carry the recovered board and
 *    lease holder.
 *
 * The sidebar mark is checked by the package's own client render test (the
 * stock Web UI is not driven by this headless driver); the report labels that
 * evidence `test` rather than `ui`.
 *
 * Run `pnpm build && pnpm gen` first: the profile links the generated setup
 * patch and vendored tree from this worktree. Requirements: the installed DSH
 * CLI (>=0.2.2-rc.2 <0.3.0) and Node >= 24.18.
 *
 * Run: `node scripts/manual/accept-session-coordinator.mjs`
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
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const setupDir = join(repoRoot, 'packages', 'setup')
const fixtureDir = join(repoRoot, 'scripts', 'manual', 'fixtures', 'coordinator-provider')
const PROFILE = 'accept'
const FIXTURE_PACKAGE = 'dsh-accept-session-coordinator'
const ROOT_A = 'session-accept-coordinator-a'
const ROOT_B = 'session-accept-coordinator-b'
const RESOURCE = 'acceptance-resource'
const CONSTRAINT =
  'USER CONSTRAINT: publish outcome "the acceptance lease stays with the asking root" and keep working.'
const COORDINATOR_CONFIG = {
  quietPressurePercent: 60,
  immediatePressurePercent: 85,
  quietTurns: 40,
  idleMinutes: 120,
  consecutiveFailures: 2,
  answerMinutes: 30,
}

const checks = []
const report = {
  result: 'FAIL',
  dshVersion: null,
  dshCli: null,
  runRoot: null,
  home: null,
  workspace: null,
  profile: null,
  first: {},
  restart: {},
  client: {},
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

/** Write the throwaway profile that links the candidate setup and the fixture. */
function writeProfile() {
  const dir = join(report.home, 'profiles', PROFILE)
  const modules = join(dir, 'node_modules')
  const scoped = join(modules, '@dsh-studio')
  mkdirSync(scoped, { recursive: true })
  const manifest = {
    name: `dsh-profile-${PROFILE}`,
    private: true,
    dependencies: {
      '@dsh-studio/setup': linkSpec(setupDir),
      [FIXTURE_PACKAGE]: `file:${fixtureDir.replaceAll('\\', '/')}`,
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@dsh-studio/setup'],
      },
    },
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    [
      '- id: dsh-studio-hindsight',
      '  disabled: true',
      '- id: agent-default-model',
      '  config:',
      '    provider: local-test',
      '    model: fake',
      '- insert:',
      '    - id: accept-session-coordinator',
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
  report.profile = dir
  return dir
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

/** The model-visible text of one persisted message or event payload. */
function messageText(value) {
  if (typeof value === 'string') return value
  const content = value?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter((text) => text !== '')
    .join('\n')
}

/** Every persisted message-carrying event of one Session, normalized. */
function messagesOf(session) {
  const messages = []
  for (const event of session.events) {
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    const data = event.data ?? {}
    const message = data.message ?? data
    messages.push({
      seq: event.seq,
      type: event.type,
      role: message.role ?? (event.type === 'user/message' ? 'user' : 'assistant'),
      source: message.source?.kind ?? data.source?.kind,
      text: messageText(message),
    })
  }
  return messages
}

/** Every `session/title` event of one Session, normalized. */
function titlesOf(session) {
  return session.events
    .filter((event) => event.type === 'session/title')
    .map((event) => ({
      seq: event.seq,
      title: event.data?.title,
      source: event.data?.source?.kind,
    }))
}

/** Read every persisted domain document under the throwaway home's storage. */
function readStorage() {
  const root = join(report.home, 'storages')
  const documents = []
  if (!existsSync(root)) return documents
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!entry.name.endsWith('.json')) continue
      try {
        documents.push({
          path: relative(root, path),
          value: JSON.parse(readFileSync(path, 'utf8')),
        })
      } catch {
        // A non-domain document (stamp/marker) is not board evidence.
      }
    }
  }
  walk(root)
  return documents
}

/** Every object anywhere in the storage documents. */
function storageObjects(documents) {
  const objects = []
  const seen = new Set()
  const visit = (value) => {
    if (typeof value !== 'object' || value === null) return
    if (seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    objects.push(value)
    for (const child of Object.values(value)) visit(child)
  }
  for (const document of documents) visit(document.value)
  return objects
}

function findObject(objects, predicate) {
  return objects.find(predicate)
}

function findObjects(objects, predicate) {
  return objects.filter(predicate)
}

/** Whether any stored pin set names one Session. */
function pinned(objects, sessionId) {
  for (const object of objects) {
    if (Array.isArray(object.pinnedSessionIds) && object.pinnedSessionIds.includes(sessionId)) {
      return object
    }
    if (Array.isArray(object.pins) && object.pins.some((pin) => pin === sessionId)) return object
    if (object.sessionId === sessionId && object.pinned === true) return object
  }
  return undefined
}

function readModelLog(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

function runScenario(name, env) {
  const scenarioReport = join(report.runRoot, `report-${name}.json`)
  const modelLog = join(report.runRoot, `model-${name}.jsonl`)
  const scenarioEnv = {
    ...env,
    DSH_ACCEPT_SCENARIO: name,
    DSH_ACCEPT_REPORT: scenarioReport,
    DSH_ACCEPT_MODEL_LOG: modelLog,
  }
  const result = run(
    report.dshCli,
    ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'],
    {
      env: scenarioEnv,
      cwd: report.workspace,
      timeout: 300_000,
    },
  )
  const body = existsSync(scenarioReport)
    ? JSON.parse(readFileSync(scenarioReport, 'utf8'))
    : undefined
  const passed = result.status === 0 && body?.ok === true
  check(
    `${name}: Host process exited 0 with a successful fixture report`,
    passed,
    passed ? 'ok' : (body?.error ?? failure(result.command, result).message),
  )
  if (!passed) throw new Error(`${name} failed\n${tail(result.stderr)}`)
  return { report: body, modelLog: readModelLog(modelLog) }
}

function baseEnv() {
  const env = {
    ...process.env,
    DSH_HOME: report.home,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'OFF',
    DSH_PERMISSION_MODE: 'danger-full-access',
    DSH_ACCEPT_SESSION_ID: ROOT_A,
    DSH_ACCEPT_PEER_ID: ROOT_B,
    DSH_ACCEPT_CONSTRAINT: CONSTRAINT,
  }
  for (const key of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL']) {
    delete env[key]
  }
  return env
}

function coordinatorRequests(modelLog, coordinatorId) {
  return modelLog.filter((entry) => entry.type === 'request' && entry.sessionId === coordinatorId)
}

function requestsContaining(modelLog, coordinatorId, needle) {
  return coordinatorRequests(modelLog, coordinatorId).filter((entry) =>
    entry.messages.some((message) => message.text.includes(needle)),
  )
}

function checkFirstHost(env) {
  const runResult = runScenario('escalate', env)
  const fixture = runResult.report
  report.first = {
    report: fixture,
    modelLog: join(report.runRoot, 'model-escalate.jsonl'),
  }
  const coordinatorId = fixture.coordinatorId
  const topicId = fixture.topicId
  check(
    'first Host: escalation returned one coordinator Session and one topic',
    typeof coordinatorId === 'string' &&
      typeof topicId === 'string' &&
      /^session-/u.test(coordinatorId) &&
      /^topic-/u.test(topicId),
    { coordinatorId, topicId },
  )
  if (typeof coordinatorId !== 'string' || typeof topicId !== 'string') return

  const sessions = readSessions()
  const roots = [ROOT_A, ROOT_B].map((id) => {
    check(`first Host: root ${id} is persisted as an ordinary root`, sessions.has(id))
    return sessionOf(sessions, id, id)
  })
  const coordinator = sessionOf(sessions, coordinatorId, 'first Host coordinator')
  const titles = titlesOf(coordinator)
  const title = titles.at(-1)
  check(
    'first Host: the coordinator chat is titled "Coordinator · <workspace> · #1"',
    title?.title === `Coordinator · ${basename(report.workspace)} · #1` && title?.source === 'user',
    titles,
  )
  check(
    'first Host: the coordinator is one parentless root Session (not a subagent)',
    coordinator.header.parentSession === undefined && coordinator.header.origin === undefined,
    {
      parentSession: coordinator.header.parentSession ?? null,
      origin: coordinator.header.origin ?? null,
    },
  )

  const documents = readStorage()
  const objects = storageObjects(documents)
  const managers = findObjects(
    objects,
    (object) =>
      object.sessionId === coordinatorId &&
      typeof object.number === 'number' &&
      (object.status === 'current' || object.status === 'retired'),
  )
  const current = managers.filter((manager) => manager.status === 'current')
  check(
    'first Host: the board records exactly one current manager and no other generation',
    managers.length === 1 && current.length === 1 && current[0]?.number === 1,
    managers,
  )
  const pin = pinned(objects, coordinatorId)
  check(
    'first Host: the coordinator Session is pinned in the workspace registry storage',
    pin !== undefined,
    pin,
  )

  const themes = messagesOf(coordinator)
  const constraintMessage = themes.find(
    (message) => message.source === 'user' && message.text === CONSTRAINT,
  )
  check(
    'first Host: the user constraint was accepted into the coordinator chat as a user message',
    constraintMessage !== undefined,
    constraintMessage,
  )
  const constraintRequests = requestsContaining(runResult.modelLog, coordinatorId, CONSTRAINT)
  check(
    'first Host: the constraint is in the coordinator model input',
    constraintRequests.length > 0,
    constraintRequests.map((entry) => entry.mainRequest),
  )
  const decisionEntry = runResult.modelLog.find(
    (entry) => entry.type === 'decision' && entry.sessionId === coordinatorId,
  )
  check(
    'first Host: the coordinator decision was made from a request that carried the constraint',
    decisionEntry?.constraintSeen === true &&
      decisionEntry.topicId === topicId &&
      typeof decisionEntry.holder === 'string' &&
      decisionEntry.outcome === 'the acceptance lease stays with the asking root',
    decisionEntry,
  )

  const topic = findObject(objects, (object) => object.id === topicId && object.workspace)
  check(
    'first Host: the board topic is closed by a coordinator decision',
    topic?.status === 'closed' &&
      topic?.reason === 'decision' &&
      topic?.decidedBy === coordinatorId &&
      topic?.outcome?.includes('the acceptance lease stays with the asking root'),
    topic,
  )
  const decision = findObject(
    objects,
    (object) => object.topicId === topicId && object.decidedBy === 'coordinator',
  )
  check(
    'first Host: the board records one coordinator decision naming the asking root as holder',
    decision?.coordinator === coordinatorId &&
      decision?.holder === ROOT_A &&
      decision?.outcome?.includes('the acceptance lease stays with the asking root'),
    decision,
  )
  const claim = findObject(objects, (object) => object.resource === RESOURCE && object.claims)
  check(
    'first Host: the lease table holds the resource for the asking root',
    claim?.holder === ROOT_A &&
      claim?.state === 'held' &&
      Array.isArray(claim?.claims) &&
      claim.claims.some((entry) => entry.root === ROOT_A),
    claim,
  )

  const rootEvidence = []
  for (const [label, session] of [
    ['asking root', roots[0]],
    ['peer root', roots[1]],
  ]) {
    const outcome = messagesOf(session).find(
      (message) =>
        message.source === 'coordinator' &&
        message.text.includes(topicId) &&
        message.text.includes('the acceptance lease stays with the asking root'),
    )
    check(
      `first Host: the ${label} received the recorded outcome as a coordination notice`,
      outcome !== undefined,
      outcome,
    )
    rootEvidence.push({ id: session.header.id, outcome: outcome ?? null })
  }

  report.first = {
    coordinatorId,
    topicId,
    title,
    constraintSeq: constraintMessage?.seq ?? null,
    decisionRequests: constraintRequests.map((entry) => entry.mainRequest),
    manager: current[0] ?? null,
    pin: pin ?? null,
    topic: topic ?? null,
    decision: decision ?? null,
    claim: claim ?? null,
    roots: rootEvidence,
  }
}

function checkRestartHost(env, first) {
  const runResult = runScenario('restart', env)
  const fixture = runResult.report
  const coordinatorId = first.coordinatorId
  const topicId = first.topicId
  check(
    'restart Host: a second escalation after restart resumed the same coordinator Session',
    fixture.coordinatorId === coordinatorId,
    { before: coordinatorId, after: fixture.coordinatorId },
  )
  check(
    'restart Host: the second escalation created a new topic, not a new manager',
    typeof fixture.topicId === 'string' && fixture.topicId !== topicId,
    fixture.topicId,
  )
  const documents = readStorage()
  const objects = storageObjects(documents)
  const managers = findObjects(
    objects,
    (object) =>
      object.sessionId === coordinatorId &&
      typeof object.number === 'number' &&
      (object.status === 'current' || object.status === 'retired'),
  )
  const current = managers.filter((manager) => manager.status === 'current')
  check(
    'restart Host: the durable board still has exactly one current manager for the workspace',
    managers.length === 1 && current.length === 1 && current[0]?.number === 1,
    managers,
  )
  const pin = pinned(objects, coordinatorId)
  check(
    'restart Host: the coordinator Session is still pinned after restart',
    pin !== undefined,
    pin,
  )
  const decision = findObject(
    objects,
    (object) => object.topicId === topicId && object.decidedBy === 'coordinator',
  )
  check(
    'restart Host: the first recorded decision survived the restart',
    decision?.holder === ROOT_A &&
      decision?.outcome?.includes('the acceptance lease stays with the asking root'),
    decision,
  )
  const claim = findObject(objects, (object) => object.resource === RESOURCE && object.claims)
  check(
    'restart Host: the lease holder survived the restart',
    claim?.holder === ROOT_A &&
      claim?.state === 'held' &&
      claim.claims.some((entry) => entry.root === ROOT_A),
    claim,
  )
  const restartedInput = requestsContaining(runResult.modelLog, coordinatorId, RESOURCE)
  const boardRequest = restartedInput.find((entry) =>
    entry.messages.some((message) => message.text.includes('Resource claims:')),
  )
  check(
    'restart Host: the resumed coordinator prompt carries the recovered lease holder',
    boardRequest?.messages.some((message) =>
      message.text.includes(`${RESOURCE}: held by ${ROOT_A}`),
    ),
    boardRequest?.mainRequest ?? null,
  )
  check(
    'restart Host: the resumed coordinator prompt carries the recovered decision',
    boardRequest?.messages.some((message) =>
      message.text.includes('the acceptance lease stays with the asking root'),
    ),
    boardRequest?.mainRequest ?? null,
  )
  report.restart = {
    coordinatorId: fixture.coordinatorId,
    topicId: fixture.topicId,
    manager: current[0] ?? null,
    pin: pin ?? null,
    decision: decision ?? null,
    claim: claim ?? null,
    boardRequest: boardRequest?.mainRequest ?? null,
    inputSeen: restartedInput.map((entry) => entry.mainRequest),
  }
}

function checkClient() {
  const result = run(
    'pnpm',
    ['exec', 'vitest', 'run', 'packages/plugin-coordinator/test/client.test.ts'],
    {
      timeout: 300_000,
    },
  )
  const passed = result.status === 0
  check(
    'client render test: sidebar mark, accessible name, tooltip, and stock-spinner precedence pass',
    passed,
    passed
      ? 'packages/plugin-coordinator/test/client.test.ts'
      : failure(result.command, result).message,
  )
  report.client = {
    kind: 'test',
    path: 'packages/plugin-coordinator/test/client.test.ts',
    status: passed ? 'PASS' : 'FAIL',
    note: 'The stock Web UI was not driven headlessly by this driver; the package render test is the Client evidence.',
  }
}

function generatedSetupCheck() {
  const patch = join(setupDir, 'cordis.patch.yml')
  const defaults = join(setupDir, 'defaults.yml')
  check(
    'candidate setup has generated output: run `pnpm build && pnpm gen` first',
    existsSync(patch) && existsSync(defaults),
    { patch, defaults },
  )
  if (!existsSync(patch) || !existsSync(defaults)) return
  const patchText = readFileSync(patch, 'utf8')
  check(
    'candidate setup patch mounts the coordinator row',
    /- id: dsh-studio-coordinator\n\s+name: "@dsh-studio\/plugin-coordinator"/u.test(patchText),
  )
  const defaultsText = readFileSync(defaults, 'utf8')
  const configLines = Object.entries(COORDINATOR_CONFIG).map(
    ([key, value]) => `\n    ${key}: ${String(value)}`,
  )
  const blockStart = defaultsText.indexOf('- id: dsh-studio-coordinator')
  const block =
    blockStart === -1
      ? ''
      : defaultsText.slice(blockStart, defaultsText.indexOf('\n- id:', blockStart + 1))
  check(
    'candidate setup defaults ship all six coordinator thresholds',
    blockStart !== -1 && configLines.every((line) => block.includes(line)),
    { configured: block !== '' },
  )
  const vendored = join(
    setupDir,
    'node_modules',
    '@dsh-studio',
    'plugin-coordinator',
    'lib',
    'client.js',
  )
  check(
    'candidate setup vendors the built coordinator Client bundle',
    existsSync(vendored),
    vendored,
  )
}

async function main() {
  generatedSetupCheck()
  if (!checks.every((entry) => entry.pass))
    throw new Error('run `pnpm build && pnpm gen` first: the generated setup is stale')
  const cli = resolveDshCli()
  report.dshCli = cli
  const version = run(cli, ['--version'])
  if (version.status !== 0) throw failure(version.command, version)
  report.dshVersion = version.stdout.trim()

  const tmpRoot = join(repoRoot, '.tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const runRoot = mkdtempSync(join(tmpRoot, 'session-coordinator-accept-'))
  report.runRoot = runRoot
  report.home = join(runRoot, 'home')
  report.workspace = join(runRoot, 'workspace')
  mkdirSync(report.home, { recursive: true })
  mkdirSync(report.workspace, { recursive: true })
  writeProfile()
  const env = baseEnv()
  try {
    checkFirstHost(env)
    checkRestartHost(env, report.first)
  } finally {
    // The Client evidence stays inspectable even when the Host half is blocked.
    checkClient()
  }
}

try {
  await main()
} catch (error) {
  fail('acceptance completed', error)
} finally {
  report.result = checks.every((entry) => entry.pass) ? 'PASS' : 'FAIL'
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
