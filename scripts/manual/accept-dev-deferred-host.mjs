#!/usr/bin/env node
/**
 * Manual acceptance for the development runner's deferred Host recomposition
 * (`defer-dev-recomposition-for-live-reviews`, task 2.4).
 *
 * The driver runs `runDev` from a disposable git worktree at this repository's
 * HEAD (never the lead checkout) with throwaway `DSH_HOME`s. The Harness CLI,
 * `pnpm gen`, the build watcher, and the booted host are fakes, so no real
 * Harness, page, profile, or build is started:
 *
 * - the fake CLI writes the `dev` profile and boots an observer host that
 *   records one apply per `# dev rebuild <n>` comment in the profile patch;
 * - the fake gen publishes the fixture plugin's Client and Host build outputs
 *   into the vendored setup tree, like `pnpm gen` does in setup mode;
 * - review runs are stored scheduling records in `.dsh/workflows/runs`.
 *
 * Scenarios cover setup and single-plugin mode, each with a live review and
 * with no review:
 *
 * 1. setup + two live reviews: the Host update is deferred while Client output
 *    keeps publishing, settling one review still holds, and the last
 *    settlement appends exactly one trigger that the observer applies once.
 * 2. plugin + one live review: the same hold without `pnpm gen`.
 * 3. setup + no runs: the normal in-place apply path appends one trigger.
 * 4. plugin + no runs: the same, and the profile carries the empty-root `hmr`
 *    entry.
 *
 * The review records are a scheduling signal, not a Workflows engine run: this
 * driver proves the runner's hold-and-release behavior, not a real review
 * round. Workflows round coverage stays with the unit suites.
 *
 * Run: `node scripts/manual/accept-dev-deferred-host.mjs`
 * Env: `DSH_ACCEPT_KEEP=1` keeps `.tmp/dev-deferred-accept-*` for inspection.
 * Requirements: Node >= 24.18 (native TypeScript type stripping for the
 * checkout's `scripts/**`) and `pnpm install` in this repository (only the
 * `yaml` package is linked into the disposable tree).
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const FIXTURE_PACKAGE = '@dsh-studio/plugin-accept-fixture'
const FIXTURE_SHORT = 'plugin-accept-fixture'
const NO_REVIEW = []

const checks = []
const report = {
  result: 'FAIL',
  node: process.version,
  repoRoot,
  runRoot: null,
  checkout: null,
  head: null,
  scenarios: {},
  checks,
  boundaries: [
    'the Harness CLI, build watcher, pnpm gen, and booted host are fixtures; no real page connected',
    'review records are stored scheduling records, not a live Workflows engine review',
    'Client output is observed at the published bundle the HMR transport watches, not in a browser',
  ],
}

function check(name, pass, detail) {
  const entry = { name, pass: Boolean(pass) }
  if (detail !== undefined) entry.detail = detail
  checks.push(entry)
  return entry.pass
}

function must(name, pass, detail) {
  check(name, pass, detail)
  if (!pass) throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`)
}

function quote(value) {
  return `"${value.replaceAll('"', '""')}"`
}

function commandLine(base, args) {
  const head = base.includes(' ') && !base.startsWith('"') ? quote(base) : base
  return [head, ...args.map(quote)].join(' ')
}

function git(args, cwd = repoRoot) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} exited ${String(result.status)}\n${result.stderr}`)
  }
  return result.stdout ?? ''
}

function sameWorkspace(left, right) {
  const normalize = (value) => value.replaceAll('\\', '/').replace(/\/+$/u, '')
  return normalize(left) === normalize(right)
}

function isInside(parent, candidate) {
  const path = relative(resolve(parent), resolve(candidate))
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds))
}

async function waitFor(predicate, label, timeoutMs = 20_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error(`timed out after ${timeoutMs} ms: ${label}`)
    await delay(20)
  }
}

function readPid(stateDir, name) {
  return Number(readFileSync(join(stateDir, name), 'utf8'))
}

function readJsonLines(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitDead(pid, timeoutMs = 5000) {
  const started = Date.now()
  while (alive(pid)) {
    if (Date.now() - started > timeoutMs) return false
    await delay(20)
  }
  return true
}

function readPatch(patchPath) {
  return existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
}

function triggerCount(text) {
  return (text.match(/^# dev rebuild \d+$/gmu) ?? []).length
}

function markerOf(file) {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')[0]
      .trim()
      .replace(/^\/\/ /u, '')
  } catch {
    return null
  }
}

function writeMarker(file, marker) {
  mkdirSync(dirname(file), { recursive: true })
  const stamp = new Date(Date.now() + 60_000)
  writeFileSync(file, `// ${marker}\n`, 'utf8')
  // A future timestamp keeps the runner's mtime poll independent of FS clock resolution.
  utimesSync(file, stamp, stamp)
}

function writeBuilds(pluginDir, vendoredDir, version, { host = true, client = true } = {}) {
  if (host) {
    writeMarker(join(pluginDir, 'lib', 'index.js'), `${version}-host`)
    writeMarker(join(vendoredDir, 'index.js'), `${version}-host`)
  }
  if (client) {
    writeMarker(join(pluginDir, 'lib', 'client.js'), `${version}-client`)
    writeMarker(join(vendoredDir, 'client.js'), `${version}-client`)
  }
}

function vendoredMarker(vendoredDir, name) {
  return markerOf(join(vendoredDir, name))
}
/** Write one stored workflow run atomically, as the Workflows engine does. */
function storeRun(runDir, id, fields) {
  mkdirSync(runDir, { recursive: true })
  const record = {
    v: 1,
    id,
    workspaceKey: report.checkout,
    status: 'running',
    definition: { id: 'task-review' },
    session: 'acceptance-session',
    steps: [],
    ...fields,
  }
  const target = join(runDir, `${id}.json`)
  const temporary = join(runDir, `${id}.${process.pid}.tmp`)
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  try {
    renameSync(temporary, target)
  } catch {
    rmSync(target, { force: true })
    renameSync(temporary, target)
  }
}

const FAKE_CLI = [
  "import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  '',
  'const args = process.argv.slice(2)',
  'const home = process.env.DSH_HOME',
  "const profileDir = join(home, 'profiles', 'dev')",
  "const manifestPath = join(profileDir, 'package.json')",
  "const patchPath = join(profileDir, 'cordis.patch.yml')",
  'const stateDir = process.env.FAKE_STATE_DIR',
  '',
  'function readManifest() {',
  '  if (!existsSync(manifestPath)) {',
  "    return { name: 'dsh-profile-dev', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }",
  '  }',
  "  return JSON.parse(readFileSync(manifestPath, 'utf8'))",
  '}',
  'function writeManifest(m) {',
  '  mkdirSync(profileDir, { recursive: true })',
  "  writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\\n')",
  '}',
  '',
  "if (args.includes('--version')) {",
  "  console.log('0.0.0-accept')",
  '  process.exit(0)',
  '}',
  "if (args[0] === '--profile' && args.includes('--dump-config')) {",
  '  const m = readManifest()',
  '  m.dsh = m.dsh || {}',
  '  m.dsh.profile = m.dsh.profile || {}',
  "  m.dsh.profile.bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']",
  '  writeManifest(m)',
  '  if (!existsSync(patchPath)) {',
  '    mkdirSync(profileDir, { recursive: true })',
  "    writeFileSync(patchPath, '[]\\n')",
  '  }',
  '  process.exit(0)',
  '}',
  "if (args[0] === 'plugin') {",
  '  const action = args[3]',
  '  const spec = args[4]',
  '  const m = readManifest()',
  '  m.dependencies = m.dependencies || {}',
  '  m.dsh = m.dsh || {}',
  '  m.dsh.profile = m.dsh.profile || {}',
  '  m.dsh.profile.bundles = m.dsh.profile.bundles || []',
  "  if (action === 'add') {",
  "    if (!spec.startsWith('link:')) process.exit(2)",
  '    const dir = spec.slice(5)',
  "    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))",
  '    m.dependencies[pkg.name] = spec',
  '    if (!m.dsh.profile.bundles.includes(pkg.name)) m.dsh.profile.bundles.push(pkg.name)',
  "  } else if (action === 'remove') {",
  '    delete m.dependencies[spec]',
  '    m.dsh.profile.bundles = m.dsh.profile.bundles.filter(function (name) { return name !== spec })',
  '  }',
  '  writeManifest(m)',
  '  process.exit(0)',
  '}',
  '',
  '// Host mode: boot the observer and report a page URL the runner can log.',
  "const port = process.env.FAKE_PORT || '31999'",
  "const stop = join(stateDir, 'stop')",
  "const hostLog = join(stateDir, 'host.jsonl')",
  'const readMarker = function (file) {',
  "  try { return readFileSync(file, 'utf8').split('\\n')[0].trim().replace('// ', '') } catch { return null }",
  '}',
  'const markers = function () {',
  '  const plugin = process.env.FAKE_PLUGIN_DIR',
  '  const vendored = process.env.FAKE_VENDORED_DIR',
  '  return {',
  "    pluginHost: readMarker(join(plugin, 'lib', 'index.js')),",
  "    pluginClient: readMarker(join(plugin, 'lib', 'client.js')),",
  "    vendoredHost: readMarker(join(vendored, 'index.js')),",
  "    vendoredClient: readMarker(join(vendored, 'client.js')),",
  '  }',
  '}',
  'const triggers = function (text) {',
  '  const found = text.match(/^# dev rebuild \\d+$/gm)',
  '  return found === null ? 0 : found.length',
  '}',
  'let seen = 0',
  "try { seen = triggers(readFileSync(patchPath, 'utf8')) } catch {}",
  "writeFileSync(join(stateDir, 'host.pid'), String(process.pid))",
  "appendFileSync(hostLog, JSON.stringify({ event: 'boot', pid: process.pid, at: Date.now() }) + '\\n')",
  "console.log('dsh web: http://127.0.0.1:' + port + '/')",
  'setInterval(function () {',
  '  if (existsSync(stop)) process.exit(0)',
  '  let count = seen',
  '  try { count = triggers(readFileSync(patchPath, "utf8")) } catch {}',
  '  while (seen < count) {',
  '    seen += 1',
  "    appendFileSync(hostLog, JSON.stringify({ event: 'apply', trigger: seen, at: Date.now(), pid: process.pid, markers: markers() }) + '\\n')",
  '  }',
  '}, 50)',
  '',
].join('\n')

const FAKE_WATCHER = [
  "import { existsSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  'const state = process.env.FAKE_STATE_DIR',
  "writeFileSync(join(state, 'watcher.pid'), String(process.pid))",
  "setInterval(function () { if (existsSync(join(state, 'stop'))) process.exit(0) }, 50)",
  '',
].join('\n')

const FAKE_GEN = [
  "import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  'const state = process.env.FAKE_STATE_DIR',
  'const source = process.env.FAKE_PLUGIN_DIR',
  'const vendored = process.env.FAKE_VENDORED_DIR',
  'const readMarker = function (file) {',
  "  try { return readFileSync(file, 'utf8').split('\\n')[0].trim().replace('// ', '') } catch { return null }",
  '}',
  "appendFileSync(join(state, 'gen.jsonl'), JSON.stringify({ at: Date.now(), pluginHost: readMarker(join(source, 'lib', 'index.js')), pluginClient: readMarker(join(source, 'lib', 'client.js')) }) + '\\n')",
  "if (existsSync(join(state, 'gen.fail'))) {",
  "  console.error('fake gen failed for the acceptance')",
  '  process.exit(1)',
  '}',
  'mkdirSync(vendored, { recursive: true })',
  "copyFileSync(join(source, 'lib', 'index.js'), join(vendored, 'index.js'))",
  "copyFileSync(join(source, 'lib', 'client.js'), join(vendored, 'client.js'))",
  '',
].join('\n')

function writeDrivers(runRoot) {
  const driverDir = join(runRoot, 'drivers')
  mkdirSync(driverDir, { recursive: true })
  const paths = {
    cli: join(driverDir, 'fake-cli.mjs'),
    watcher: join(driverDir, 'fake-watcher.mjs'),
    gen: join(driverDir, 'fake-gen.mjs'),
  }
  writeFileSync(paths.cli, FAKE_CLI, 'utf8')
  writeFileSync(paths.watcher, FAKE_WATCHER, 'utf8')
  writeFileSync(paths.gen, FAKE_GEN, 'utf8')
  return paths
}

async function freePort() {
  const server = createServer()
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise((closed) => server.close(closed))
  return port
}

function relevant(line) {
  return /development page|client bundle refreshed|host rebuild|deferred host rebuild|pnpm gen failed|cannot read review state|Harness CLI|development host stopped|restarting the development host/u.test(
    line,
  )
}

/**
 * One scenario: a throwaway home, the fake CLI/watcher/gen, prepared fixture
 * builds, optional live review records, one or two rebuilds, and observations.
 */
async function runScenario({ runDev, drivers, layout, name, mode, reviews }) {
  const started = Date.now()
  const home = join(layout.runRoot, `home-${name}`)
  const stateDir = join(layout.runRoot, 'state', name)
  const runDir = join(layout.checkout, '.dsh', 'workflows', 'runs')
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(home, { recursive: true })
  const patchPath = join(home, 'profiles', 'dev', 'cordis.patch.yml')
  const version = `e2e-${name}`
  const base = `${version}-base`
  const rebuildOne = { host: `${version}-r1-host`, client: `${version}-r1-client` }
  const rebuildTwo = { host: `${version}-r2-host`, client: rebuildOne.client }

  rmSync(join(layout.checkout, '.dsh'), { recursive: true, force: true })
  writeBuilds(layout.pluginDir, layout.vendoredDir, base)
  if (reviews.length > 0) {
    storeRun(runDir, reviews[0], {
      definition: { id: 'task-review' },
      status: 'running',
      session: 'acceptance-one',
    })
    if (reviews.length > 1) {
      storeRun(runDir, reviews[1], {
        definition: { id: 'integration-review' },
        status: 'blocked',
        session: 'acceptance-two',
      })
    }
  }

  const port = await freePort()
  const env = {
    ...process.env,
    DSH_HOME: home,
    DSH_CLI: `${quote(process.execPath)} ${quote(drivers.cli)}`,
    FAKE_STATE_DIR: stateDir,
    FAKE_PORT: String(port),
    FAKE_PLUGIN_DIR: layout.pluginDir,
    FAKE_VENDORED_DIR: layout.vendoredDir,
  }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_WEB_URL',
    'DSH_ACCEPT_KEEP',
  ]) {
    delete env[key]
  }

  const logs = []
  const marks = {}
  const mark = (line) => {
    const at = Date.now()
    logs.push({ at, line })
    if (line.includes('client bundle refreshed')) marks.client ??= at
    if (line.includes('host rebuild deferred')) marks.deferred ??= at
    if (line.includes('deferred host rebuild applied')) marks.applied ??= at
    if (line.includes('host rebuild detected')) marks.detected ??= at
  }

  const controller = new AbortController()
  const argv = mode === 'plugin' ? ['--plugin', FIXTURE_SHORT] : []
  const fixturePackage = {
    dir: layout.pluginDir,
    relativeDir: `packages/${FIXTURE_SHORT}`,
    manifest: { name: FIXTURE_PACKAGE, version: '0.0.0' },
  }
  const run = runDev({
    argv,
    env,
    cwd: layout.checkout,
    home,
    packages: [fixturePackage],
    setupPackageDir: layout.setupDir,
    runtimeVersion: '0.0.0',
    genCommand: commandLine(process.execPath, [drivers.gen]),
    watcherCommand: commandLine(process.execPath, [drivers.watcher]),
    hindsight: false,
    log: mark,
    signal: controller.signal,
  })

  const scenarioChecks = []
  const record = (condition, label, detail) => {
    scenarioChecks.push({ name: `${name}: ${label}`, pass: Boolean(condition) })
    if (detail !== undefined) scenarioChecks.at(-1).detail = detail
    check(`${name}: ${label}`, condition, detail)
    return condition
  }
  const requireCondition = (condition, label, detail) => {
    record(condition, label, detail)
    if (!condition)
      throw new Error(
        `${name}: ${label}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`,
      )
  }

  let exitCode
  let hostPid
  try {
    await waitFor(
      () =>
        logs.some((entry) => entry.line.includes(`development page: http://127.0.0.1:${port}/`)),
      `${name} page URL`,
    )
    requireCondition(
      logs.some((entry) => entry.line.startsWith('Harness CLI (override)')),
      'the runner resolved the fake CLI override, not an installed Harness',
    )
    hostPid = readPid(stateDir, 'host.pid')
    const initialGen = readJsonLines(join(stateDir, 'gen.jsonl'))
    record(
      mode === 'plugin' ? initialGen.length === 0 : initialGen.length === 1,
      mode === 'plugin'
        ? 'plugin mode ran no pnpm gen before the host'
        : 'setup mode ran the initial pnpm gen before the host',
      { generations: initialGen.length },
    )

    const touchAt = Date.now()
    writeBuilds(layout.pluginDir, layout.vendoredDir, rebuildOne.host.replace('-host', ''), {
      host: true,
      client: true,
    })
    // The first rebuild publishes the Client half and requests the Host half.
    await waitFor(() => marks.client !== undefined, `${name} Client publication`)
    record(
      marks.client - touchAt < 10_000,
      'the Client output refreshed promptly after the rebuild',
      { elapsedMs: marks.client - touchAt },
    )

    if (reviews.length > 0) {
      await waitFor(() => marks.deferred !== undefined, `${name} deferral log`)
      const heldPatch = readPatch(patchPath)
      const hostEvents = readJsonLines(join(stateDir, 'host.jsonl'))
      const genEvents = readJsonLines(join(stateDir, 'gen.jsonl'))
      const publishedClient =
        mode === 'setup'
          ? vendoredMarker(layout.vendoredDir, 'client.js')
          : markerOf(join(layout.pluginDir, 'lib', 'client.js'))
      record(triggerCount(heldPatch) === 0, 'the held update wrote no recomposition trigger')
      record(
        hostEvents.filter((event) => event.event === 'apply').length === 0,
        'the observer host applied nothing during the hold',
      )
      record(readPid(stateDir, 'host.pid') === hostPid, 'the held update did not restart the host')
      record(
        publishedClient === rebuildOne.client,
        'the Client build output was published during the hold',
        { publishedClient, expected: rebuildOne.client },
      )
      if (mode === 'setup') {
        const lastGen = genEvents.at(-1)
        record(
          genEvents.length === 2 && lastGen?.pluginClient === rebuildOne.client,
          'pnpm gen published the Client half while the Host half was held',
          { generations: genEvents.length, lastGen },
        )
      } else {
        record(genEvents.length === 0, 'plugin mode still ran no pnpm gen during the hold')
      }

      // A second Host-only rebuild must not change the hold or add a trigger.
      const secondStem = rebuildTwo.host.replace('-host', '')
      writeBuilds(layout.pluginDir, layout.vendoredDir, secondStem, {
        host: true,
        client: false,
      })
      if (mode === 'setup') {
        await waitFor(
          () => readJsonLines(join(stateDir, 'gen.jsonl')).length === 3,
          `${name} second generation`,
        )
        record(
          vendoredMarker(layout.vendoredDir, 'index.js') === rebuildTwo.host,
          'the latest Host output was published into the vendored tree before settlement',
        )
      }
      await delay(1500)
      record(
        triggerCount(readPatch(patchPath)) === 0,
        'a later Host-only rebuild stayed deferred, without a duplicate deferral log',
        {
          deferralLogs: logs.filter((entry) => entry.line.includes('host rebuild deferred')).length,
        },
      )
      record(
        logs.filter((entry) => entry.line.includes('host rebuild deferred')).length === 1,
        'the deferral was reported once before any review settled',
      )
    } else {
      await waitFor(() => marks.detected !== undefined, `${name} immediate apply log`)
      record(
        marks.detected - touchAt < 5000,
        'the quiet checkout applied the rebuild without a review wait',
        { elapsedMs: marks.detected - touchAt },
      )
    }

    if (reviews.length > 1) {
      // The first settled review must not release the shared host update.
      storeRun(runDir, reviews[0], {
        definition: { id: 'task-review' },
        status: 'completed',
        session: 'acceptance-one',
      })
      const firstSettled = Date.now()
      await delay(1800)
      record(
        triggerCount(readPatch(patchPath)) === 0,
        'settling one of two live reviews kept the Host update held',
        { waitedMs: Date.now() - firstSettled },
      )
    }
    const settleAt = Date.now()
    if (reviews.length > 0) {
      for (const id of reviews) {
        storeRun(runDir, id, {
          definition: {
            id: id === reviews[0] ? 'task-review' : 'integration-review',
          },
          status: 'completed',
          session: 'acceptance-settled',
        })
      }
      await waitFor(() => marks.applied !== undefined, `${name} deferred apply log`)
      record(marks.applied >= settleAt, 'the apply was logged only after the last review settled')
    } else {
      await waitFor(() => triggerCount(readPatch(patchPath)) === 1, `${name} normal trigger`)
    }
    // The observer polls the patch every 50 ms; wait for its single apply.
    await waitFor(
      () => readJsonLines(join(stateDir, 'host.jsonl')).some((event) => event.event === 'apply'),
      `${name} observer apply`,
    )

    const finalPatch = readPatch(patchPath)
    const finalHostEvents = readJsonLines(join(stateDir, 'host.jsonl'))
    const applies = finalHostEvents.filter((event) => event.event === 'apply')
    const boots = finalHostEvents.filter((event) => event.event === 'boot')
    const finalGenEvents = readJsonLines(join(stateDir, 'gen.jsonl'))
    const expectedHost =
      mode === 'setup'
        ? vendoredMarker(layout.vendoredDir, 'index.js')
        : markerOf(join(layout.pluginDir, 'lib', 'index.js'))
    record(triggerCount(finalPatch) === 1, 'exactly one recomposition trigger was appended')
    record(
      finalPatch.trimEnd().endsWith('# dev rebuild 1'),
      'the trigger is one counter-1 comment on the profile patch',
      { patchTail: finalPatch.split('\n').slice(-3) },
    )
    record(applies.length === 1, 'the observer host applied exactly one recomposition', {
      applies,
    })
    record(
      boots.length === 1 && readPid(stateDir, 'host.pid') === hostPid,
      'the host process was never replaced',
    )
    record(
      applies[0]?.trigger === 1 &&
        (mode === 'setup'
          ? applies[0]?.markers?.vendoredHost === expectedHost
          : applies[0]?.markers?.pluginHost === expectedHost),
      'the single apply loaded the latest Host build output',
      { expectedHost, markers: applies[0]?.markers },
    )
    if (mode === 'setup') {
      record(
        applies[0]?.markers?.vendoredClient === rebuildTwo.client,
        'the apply already carried the latest published Client output',
      )
      record(finalGenEvents.length >= 2, 'setup mode generated before the apply', {
        generations: finalGenEvents.length,
      })
      record(
        !finalPatch.includes('@deepseek-ai/dsh-hmr'),
        'setup mode keeps the owned hmr entry out of the profile patch',
      )
    } else {
      record(
        finalPatch.includes('- id: hmr') && /root: \[\]/u.test(finalPatch),
        'plugin mode writes the owned hmr entry with an empty module root',
      )
      record(!existsSync(join(stateDir, 'gen.jsonl')), 'plugin mode never ran pnpm gen')
    }
    if (reviews.length > 0) {
      record(
        mode === 'setup'
          ? applies[0]?.markers?.vendoredHost === rebuildTwo.host
          : applies[0]?.markers?.pluginHost === rebuildTwo.host,
        'the applied output is the second (latest) rebuild, not the first',
      )
    }

    // No quiet poll may apply the pending update a second time.
    await delay(1500)
    const settledAgain = readPatch(patchPath)
    const eventsAgain = readJsonLines(join(stateDir, 'host.jsonl')).filter(
      (event) => event.event === 'apply',
    )
    record(triggerCount(settledAgain) === 1, 'a quiet poll appended no second trigger')
    record(eventsAgain.length === 1, 'a quiet poll applied nothing a second time')
  } finally {
    controller.abort()
    try {
      exitCode = await run
    } catch (error) {
      record(false, 'the runner returned cleanly after the stop', String(error))
    }
    writeFileSync(join(stateDir, 'stop'), 'stop\n', 'utf8')
    if (hostPid !== undefined) {
      record(await waitDead(hostPid), 'the fake host child stopped with the runner')
    }
    if (existsSync(join(stateDir, 'watcher.pid'))) {
      const watcherPid = readPid(stateDir, 'watcher.pid')
      record(await waitDead(watcherPid), 'the fake watcher child stopped with the runner')
    }
  }

  record(exitCode === 130, 'the runner stopped with the interrupt exit code', { exitCode })
  const evidence = {
    mode,
    reviews: reviews.length,
    checks: scenarioChecks,
    marks: Object.fromEntries(Object.entries(marks).map(([key, at]) => [key, at - started])),
    logs: logs
      .filter((entry) => relevant(entry.line))
      .map((entry) => ({ atMs: entry.at - started, line: entry.line })),
    patch: readPatch(patchPath).split('\n').slice(-5),
    generations: readJsonLines(join(stateDir, 'gen.jsonl')),
    hostEvents: readJsonLines(join(stateDir, 'host.jsonl')),
  }
  return evidence
}

async function main() {
  const realHome = process.env.DSH_HOME?.trim()
    ? resolve(process.env.DSH_HOME.trim())
    : resolve(join(homedir(), '.dsh'))
  mkdirSync(join(repoRoot, '.tmp'), { recursive: true })
  const runRoot = mkdtempSync(join(repoRoot, '.tmp', 'dev-deferred-accept-'))
  report.runRoot = runRoot
  must(
    !isInside(runRoot, realHome) && realHome !== runRoot,
    'the throwaway root is outside the live Harness home',
    realHome,
  )

  const checkout = join(runRoot, 'checkout')
  report.checkout = checkout
  git(['worktree', 'add', '--detach', checkout, 'HEAD'])
  const head = git(['rev-parse', 'HEAD'], checkout).trim()
  report.head = head
  must(
    head === git(['rev-parse', 'HEAD']).trim(),
    'the disposable checkout is this repository at HEAD',
  )
  must(
    !sameWorkspace(checkout, repoRoot),
    'the runner executes in a disposable worktree, not the lead checkout',
    { checkout, repoRoot },
  )

  // The checkout has no node_modules of its own; the dev runner imports only
  // `yaml`, so link that one package for Node's ESM resolution.
  const yamlPackage = join(repoRoot, 'node_modules', 'yaml')
  must(
    existsSync(yamlPackage),
    'this repository has its dependencies installed (run pnpm install first)',
    yamlPackage,
  )
  const modules = join(checkout, 'node_modules')
  mkdirSync(modules, { recursive: true })
  symlinkSync(
    realpathSync(yamlPackage),
    join(modules, 'yaml'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  const fixtures = join(runRoot, 'fixtures')
  const pluginDir = join(fixtures, FIXTURE_SHORT)
  const setupDir = join(fixtures, 'setup')
  const vendoredDir = join(setupDir, 'node_modules', '@dsh-studio', FIXTURE_SHORT, 'lib')
  mkdirSync(join(pluginDir, 'lib'), { recursive: true })
  mkdirSync(vendoredDir, { recursive: true })
  writeFileSync(
    join(pluginDir, 'package.json'),
    `${JSON.stringify({ name: FIXTURE_PACKAGE, version: '0.0.0', dsh: { bundle: { patch: true } } }, null, 2)}\n`,
    'utf8',
  )
  writeFileSync(
    join(setupDir, 'package.json'),
    `${JSON.stringify({ name: '@dsh-studio/setup', version: '0.0.0' }, null, 2)}\n`,
    'utf8',
  )
  writeFileSync(
    join(setupDir, 'cordis.patch.yml'),
    [
      '- insert:',
      '    - id: dsh-studio-accept-fixture',
      `      name: "${FIXTURE_PACKAGE}"`,
      '',
    ].join('\n'),
    'utf8',
  )
  const drivers = writeDrivers(runRoot)

  // The imported module decides nothing from argv at import time; the guard
  // keeps this true if the driver is ever invoked through node -e.
  const entry = process.argv[1] === undefined ? '' : pathToFileURL(resolve(process.argv[1])).href
  must(
    entry !== pathToFileURL(join(checkout, 'scripts', 'dev.ts')).href,
    'the checkout entrypoint cannot run itself on import',
  )
  const { runDev } = await import(pathToFileURL(join(checkout, 'scripts', 'dev.ts')).href)
  const layout = { runRoot, checkout, pluginDir, setupDir, vendoredDir }

  const scenarios = [
    { name: 'setup-deferred', mode: 'setup', reviews: ['run-task', 'run-integration'] },
    { name: 'plugin-deferred', mode: 'plugin', reviews: ['run-plugin-review'] },
    { name: 'setup-quiet', mode: 'setup', reviews: NO_REVIEW },
    { name: 'plugin-quiet', mode: 'plugin', reviews: NO_REVIEW },
  ]
  for (const scenario of scenarios) {
    report.scenarios[scenario.name] = await runScenario({ runDev, drivers, layout, ...scenario })
  }

  report.result = checks.every((entry_) => entry_.pass) ? 'PASS' : 'FAIL'
}

try {
  await main()
} catch (error) {
  check('acceptance completed', false, error instanceof Error ? error.message : String(error))
  report.result = 'FAIL'
} finally {
  if (report.scenarios !== undefined) {
    report.result = checks.every((entry) => entry.pass) ? 'PASS' : 'FAIL'
  }
  if (report.runRoot !== null) {
    const modules = join(report.runRoot, 'checkout', 'node_modules', 'yaml')
    rmSync(modules, { force: true })
    try {
      rmdirSync(join(report.runRoot, 'checkout', 'node_modules'))
    } catch {
      // A shared dependency tree from a different run is not removed here.
    }
    if (existsSync(join(report.runRoot, 'checkout'))) {
      try {
        git(['worktree', 'remove', '--force', join(report.runRoot, 'checkout')])
      } catch {
        try {
          git(['worktree', 'prune'])
        } catch {}
      }
    }
    writeFileSync(
      join(report.runRoot, 'report.json'),
      `${JSON.stringify({ ...report, checks }, null, 2)}\n`,
    )
    console.log(JSON.stringify({ ...report, checks }, null, 2))
    if (process.env.DSH_ACCEPT_KEEP === '1') {
      console.error(`acceptance: kept ${report.runRoot}`)
    } else {
      if (!isInside(join(repoRoot, '.tmp'), report.runRoot)) {
        console.error(`acceptance: refusing to remove a non-temp home ${report.runRoot}`)
      } else {
        try {
          rmSync(report.runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        } catch (error) {
          console.error(`acceptance: could not remove ${report.runRoot}: ${String(error)}`)
        }
      }
    }
  }
  process.exitCode = report.result === 'PASS' ? 0 : 1
}
