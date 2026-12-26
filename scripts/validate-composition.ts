import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { latestCompatibleDshCommand } from './lib/cli.ts'
import { HINDSIGHT_PACKAGE } from './lib/hindsight.ts'
import { type RepositoryFile, scanMachinePaths } from './lib/scan.ts'
import {
  type PackageManifest,
  readDshVersions,
  readJson,
  rootDir,
  setupDir,
} from './lib/workspace.ts'

/**
 * Compose a throwaway profile with the published DSH CLI and prove the setup
 * bundle installs and composes through the same path a user takes.
 *
 * DSH_CLI overrides the CLI command prefix exactly as written (quote a path that
 * contains spaces), DSH_KEEP=1 keeps the temporary Harness home for inspection.
 */

interface RunResult {
  command: string
  status: number | null
  stdout: string
  stderr: string
}

interface ProfileManifest {
  dsh?: { profile?: { bundles?: string[] } }
}

const SETUP_BUNDLE = '@dsh-studio/setup'
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.yml', '.yaml', '.svg'])

function quote(arg: string): string {
  return `"${arg.replaceAll('"', '\\"')}"`
}

function run(
  base: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string = rootDir,
): RunResult {
  const command = [base, ...args.map(quote)].join(' ')
  const result = spawnSync(command, {
    shell: true,
    cwd,
    env,
    encoding: 'utf8',
    timeout: 600_000,
  })
  return {
    command,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

function tail(text: string, lines = 6): string {
  return text.trim().split('\n').slice(-lines).join('\n')
}

/** One top-level row block from a `--dump-config` document, for targeted assertions. */
export function rowBlock(dump: string, id: string): string {
  const lines = dump.split('\n')
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`)
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith('- id: '))
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join('\n')
}

/** Whether a dumped row contains one exact trimmed YAML line (not a prefix). */
function rowHasLine(row: string, expected: string): boolean {
  return row.split('\n').some((line) => line.trim() === expected)
}

/** Parse one dumped row's list item and return its complete config object. */
function rowConfig(row: string): Record<string, unknown> {
  const parsed: unknown = parse(row)
  const entry = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : undefined
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new Error('the dumped row is not one YAML list item')
  }
  const config = (entry as { readonly config?: unknown }).config
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error('the dumped row has no config object')
  }
  return config as Record<string, unknown>
}

/** The Serena pin comes from the committed inventory so a row update never strands a hardcode. */
function inventorySerenaPin(): string {
  const text = readFileSync(
    join(rootDir, 'packages', 'plugin-dependencies', 'dependencies.yml'),
    'utf8',
  )
  const parsed = parse(text) as { rows?: Array<{ id?: unknown; pinned?: unknown }> } | null
  const row = parsed?.rows?.find((entry) => entry.id === 'serena-agent')
  if (typeof row?.pinned !== 'string' || row.pinned === '') {
    throw new Error('packages/plugin-dependencies/dependencies.yml has no serena-agent pin')
  }
  return row.pinned
}

const SERENA_ARGS = [
  '--from',
  `serena-agent==${inventorySerenaPin()}`,
  'serena',
  'start-mcp-server',
  '--context=vscode',
  '--enable-web-dashboard=false',
  '--enable-gui-log-window=false',
]

/** Validate the fresh Serena-only lazy composition and the removed integration's absence. */
export function assertSerenaComposition(dump: string, label: string): void {
  const lazyRow = rowBlock(dump, 'dsh-studio-mcp-lazy')
  if (lazyRow === '') throw new Error(`${label}: dsh-studio-mcp-lazy row is missing`)
  if (rowHasLine(lazyRow, 'disabled: true')) throw new Error(`${label}: lazy MCP row is disabled`)
  const servers = rowConfig(lazyRow).servers
  if (!Array.isArray(servers) || servers.length !== 1) {
    throw new Error(
      `${label}: expected exactly one lazy MCP server, got ${String(Array.isArray(servers) ? servers.length : servers)}`,
    )
  }
  const server = servers[0]
  if (typeof server !== 'object' || server === null || Array.isArray(server)) {
    throw new Error(`${label}: lazy MCP server is not an object`)
  }
  const actual = server as Record<string, unknown>
  const expectedKeys = ['args', 'command', 'serverName', 'toolCallTimeoutMs', 'transport']
  if (
    JSON.stringify(Object.keys(actual).sort()) !== JSON.stringify(expectedKeys) ||
    actual.serverName !== 'serena' ||
    actual.transport !== 'stdio' ||
    actual.command !== 'uvx' ||
    JSON.stringify(actual.args) !== JSON.stringify(SERENA_ARGS) ||
    actual.toolCallTimeoutMs !== 120000
  ) {
    throw new Error(`${label}: lazy MCP server must be the complete shipped serena object`)
  }
  const guidance = rowBlock(dump, 'dsh-studio-serena-guidance')
  if (guidance === '' || rowHasLine(guidance, 'disabled: true')) {
    throw new Error(`${label}: enabled dsh-studio-serena-guidance row is missing`)
  }
  if (rowBlock(dump, 'dsh-studio-nuphus-guidance') !== '') {
    throw new Error(`${label}: removed dsh-studio-nuphus-guidance row is mounted`)
  }
  if (/nuphus/iu.test(dump)) {
    throw new Error(`${label}: composed dump still mentions a removed Nuphus identifier`)
  }
  if (dump.includes('@deepseek-ai/dsh-mcp-client')) {
    throw new Error(`${label}: composed dump mounts a static MCP adapter row`)
  }
}

/** Validate the documented empty lazy list while keeping the proxy row enabled. */
export function assertLazyOptOutComposition(dump: string, label: string): void {
  const lazy = rowBlock(dump, 'dsh-studio-mcp-lazy')
  if (lazy === '') throw new Error(`${label}: lazy proxy row was removed`)
  if (rowHasLine(lazy, 'disabled: true')) {
    throw new Error(`${label}: lazy proxy row must stay enabled so its tools remain registered`)
  }
  const servers = rowConfig(lazy).servers
  if (!Array.isArray(servers) || servers.length !== 0) {
    throw new Error(`${label}: a server stayed in the lazy list`)
  }
  if (rowBlock(dump, 'dsh-studio-serena-guidance') === '') {
    throw new Error(`${label}: Serena guidance row was lost from the opt-out composition`)
  }
}

function failure(result: RunResult): Error {
  return new Error(
    `exit ${String(result.status)}\n${tail(result.stdout)}\n${tail(result.stderr)}`.trim(),
  )
}

function readBundles(profileDir: string): string[] {
  const manifest = readJson<ProfileManifest>(join(profileDir, 'package.json'))
  return manifest.dsh?.profile?.bundles ?? []
}

/** Find an installed package manifest in the profile's pnpm layout. */
export function findPackageManifest(profileDir: string, name: string): string | undefined {
  const direct = join(profileDir, 'node_modules', name, 'package.json')
  if (existsSync(direct)) return direct
  const nested = join(
    profileDir,
    'node_modules',
    '@dsh-studio',
    'setup',
    'node_modules',
    name,
    'package.json',
  )
  if (existsSync(nested)) return nested
  const store = join(profileDir, 'node_modules', '.pnpm')
  if (!existsSync(store)) return undefined
  const prefix = `${name.replace('/', '+')}@`
  for (const entry of readdirSync(store)) {
    if (!entry.startsWith(prefix)) continue
    const candidate = join(store, entry, 'node_modules', name, 'package.json')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const REMOVED_NUPHUS_PACKAGE = '@dsh-studio/plugin-nuphus-mcp'

interface DependencyManifest {
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  bundleDependencies?: string[]
}

function declaresRemovedNuphus(manifest: DependencyManifest): boolean {
  return (
    [manifest.dependencies, manifest.optionalDependencies, manifest.devDependencies].some(
      (field) => field !== undefined && Object.hasOwn(field, REMOVED_NUPHUS_PACKAGE),
    ) ||
    (manifest.bundleDependencies?.includes(REMOVED_NUPHUS_PACKAGE) ?? false)
  )
}

/** Reject the removed package in the profile, installed setup manifest, or installed files. */
export function assertNoRemovedNuphusPackage(profileDir: string, label: string): void {
  const profileManifestPath = join(profileDir, 'package.json')
  if (existsSync(profileManifestPath)) {
    if (declaresRemovedNuphus(readJson<DependencyManifest>(profileManifestPath))) {
      throw new Error(
        `${label}: profile manifest still declares removed package ${REMOVED_NUPHUS_PACKAGE}`,
      )
    }
  }
  const setupManifestPath = findPackageManifest(profileDir, '@dsh-studio/setup')
  if (setupManifestPath === undefined) {
    throw new Error(`${label}: installed setup manifest is missing`)
  }
  if (declaresRemovedNuphus(readJson<DependencyManifest>(setupManifestPath))) {
    throw new Error(
      `${label}: installed setup manifest still declares removed package ${REMOVED_NUPHUS_PACKAGE}`,
    )
  }
  if (findPackageManifest(profileDir, REMOVED_NUPHUS_PACKAGE) !== undefined) {
    throw new Error(
      `${label}: removed package ${REMOVED_NUPHUS_PACKAGE} is installed in the profile`,
    )
  }
}

function walkTextFiles(directory: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...walkTextFiles(absolute))
    else if (entry.isFile()) {
      const dot = entry.name.lastIndexOf('.')
      if (dot !== -1 && TEXT_EXTENSIONS.has(entry.name.slice(dot).toLowerCase())) {
        found.push(absolute)
      }
    }
  }
  return found
}

function setupPackageFiles(): RepositoryFile[] {
  return walkTextFiles(setupDir).map((path) => ({
    path: relative(rootDir, path).replaceAll('\\', '/'),
    content: readFileSync(path, 'utf8'),
  }))
}

export const EXPECTED_GOAL_COMPOSITION = 'goal-loop'

/** Prove that the stock driver runs and only the tiny guard/re-armer is added. */
export function assertGoalComposition(dump: string, label: string): void {
  const loop = rowBlock(dump, 'dsh-studio-goal-loop')
  if (loop === '') throw new Error(`${label}: goal-loop row is missing`)
  if (rowHasLine(loop, 'disabled: true')) throw new Error(`${label}: goal-loop row is disabled`)

  const driver = rowBlock(dump, 'goal-round-driver')
  if (driver === '') throw new Error(`${label}: native goal-round-driver row is missing`)
  if (rowHasLine(driver, 'disabled: true'))
    throw new Error(`${label}: native goal-round-driver is disabled`)

  const goal = rowBlock(dump, 'goal')
  if (rowConfig(goal).defaultMaxGoalRounds !== 1_000_000) {
    throw new Error(`${label}: goal.defaultMaxGoalRounds must be 1000000`)
  }
  const validator = rowBlock(dump, 'preset-goal-validator')
  if (validator === '') throw new Error(`${label}: goal-validator preset row is missing`)
  for (const expected of ['id: goal-validator', 'read: true', 'write: false', 'edit: false']) {
    if (!validator.includes(expected))
      throw new Error(`${label}: goal-validator preset lacks "${expected}"`)
  }
  for (const removed of [
    'dsh-studio-goal-continuity',
    'dsh-studio-goal-controller',
    'preset-goal-reviewer',
    'preset-goal-evaluator',
  ]) {
    if (rowBlock(dump, removed) !== '')
      throw new Error(`${label}: removed ${removed} row is mounted`)
  }
}

function main(): number {
  const versions = readDshVersions()
  const cli = process.env.DSH_CLI
  const base = cli === undefined ? latestCompatibleDshCommand(versions.enginesDsh) : cli
  const keep = process.env.DSH_KEEP === '1'
  const tmpRoot = join(rootDir, '.tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const home = mkdtempSync(join(tmpRoot, 'home-'))
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_SHELL',
    'DSH_WEB_URL',
  ]) {
    delete env[key]
  }

  const failures: string[] = []
  const step = (name: string, body: () => void): void => {
    try {
      body()
      console.log(`  ok   ${name}`)
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      console.error(`  FAIL ${name}`)
    }
  }

  const profileDir = join(home, 'profiles', 'ci')

  try {
    const init = run(
      base,
      ['--profile', 'ci', '--from-default-profile', 'web', '--dump-config'],
      env,
    )
    step('initialize a ci profile from the web template', () => {
      if (init.status !== 0) throw failure(init)
      if (!init.stdout.includes('webserver'))
        throw new Error('composed dump lacks the web composition')
    })
    if (failures.length === 0 && existsSync(join(profileDir, 'package.json'))) {
      const bundlesBefore = readBundles(profileDir)
      const packDir = join(home, 'pack')
      mkdirSync(packDir, { recursive: true })
      const pack = run('pnpm', ['pack', '--pack-destination', packDir], env, setupDir)
      let setupTarball = ''
      step('pack the setup bundle outside the checkout', () => {
        if (pack.status !== 0) throw failure(pack)
        const tarballName = existsSync(packDir)
          ? readdirSync(packDir).find((name) => name.endsWith('.tgz'))
          : undefined
        if (tarballName === undefined) throw new Error('pnpm pack produced no tarball')
        setupTarball = join(packDir, tarballName)
      })

      const install =
        setupTarball === ''
          ? { status: 1, stdout: '', stderr: '', command: '' }
          : run(base, ['plugin', '--profile', 'ci', 'add', setupTarball], env)
      step('install the packed setup bundle', () => {
        if (install.status !== 0) throw failure(install)
      })

      step('installed setup and profile omit the removed Nuphus package', () => {
        if (install.status !== 0) throw failure(install)
        assertNoRemovedNuphusPackage(profileDir, 'fresh profile')
      })

      step('append only the setup bundle to the profile bundle selection', () => {
        const bundlesAfter = readBundles(profileDir)
        const expected = [...bundlesBefore, SETUP_BUNDLE]
        if (JSON.stringify(bundlesAfter) !== JSON.stringify(expected)) {
          throw new Error(
            `before: ${JSON.stringify(bundlesBefore)}, after: ${JSON.stringify(bundlesAfter)}`,
          )
        }
      })

      const dump = run(base, ['--profile', 'ci', '--dump-config'], env)
      step('compose the setup rows and owner defaults', () => {
        if (dump.status !== 0) throw failure(dump)
        for (const marker of [
          'dsh-studio-mcp-lazy',
          'dsh-studio-serena-guidance',
          'dsh-studio-goal-loop',
          'preset-goal-validator',
          'goal-round-driver',
          'provider: codex',
          'preference: dark',
          'selectedDefault: cordis',
        ]) {
          if (!dump.stdout.includes(marker)) throw new Error(`composed dump lacks "${marker}"`)
        }
        if (dump.stdout.includes('@deepseek-ai/dsh-mcp-client')) {
          throw new Error('the setup composed a static MCP adapter row')
        }
        if (dump.stdout.includes('dsh-setup-delegation-rules')) {
          throw new Error('the composed dump still carries the removed delegation row')
        }
      })

      step('ignore orphaned removed-row overrides without mounting them', () => {
        writeFileSync(
          join(profileDir, 'cordis.patch.yml'),
          [
            '- id: dsh-setup-delegation-rules',
            '  config: {}',
            '- id: dsh-studio-verification-gate',
            '  disabled: false',
            '- id: dsh-setup-verification-gate',
            '  config: {}',
            '',
          ].join('\n'),
          'utf8',
        )
        const loaded = run(base, ['--profile', 'ci', '--dump-config'], env)
        if (loaded.status !== 0) throw failure(loaded)
        for (const id of [
          'dsh-setup-delegation-rules',
          'dsh-studio-verification-gate',
          'dsh-setup-verification-gate',
        ]) {
          if (loaded.stdout.includes(id)) {
            throw new Error(`the removed ${id} row was mounted`)
          }
        }
      })

      step(`compose the verified ${EXPECTED_GOAL_COMPOSITION} goal execution stack`, () => {
        assertGoalComposition(dump.stdout, 'fresh profile')
      })

      step('compose no removed verification-gate row', () => {
        for (const id of ['dsh-studio-verification-gate', 'dsh-setup-verification-gate']) {
          if (rowBlock(dump.stdout, id) !== '') {
            throw new Error(`the removed ${id} row is mounted`)
          }
        }
      })

      step('compose the telegram row disabled with no configuration', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-telegram')
        if (row === '') throw new Error('telegram row is missing')
        if (!rowHasLine(row, 'disabled: true')) {
          throw new Error('telegram row is not disabled')
        }
        if (row.includes('config:')) {
          throw new Error('the setup shipped telegram configuration')
        }
      })

      step('compose the issue-triage row enabled with no configuration', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-issue-triage')
        if (row === '') throw new Error('issue-triage row is missing')
        if (rowHasLine(row, 'disabled: true')) throw new Error('issue-triage row is disabled')
        if (row.includes('config:')) throw new Error('the setup shipped issue-triage configuration')
      })

      step('ship the workflow review owner and no delegation row', () => {
        if (rowBlock(dump.stdout, 'dsh-setup-delegation-rules') !== '') {
          throw new Error('the removed delegation-rules row is still mounted')
        }
        if (rowBlock(dump.stdout, 'dsh-studio-codex-subagent') !== '') {
          throw new Error('the removed codex-subagent row is still mounted')
        }
        const row = rowBlock(dump.stdout, 'dsh-studio-workflows')
        if (row === '') throw new Error('workflows row is missing')
        for (const expected of [
          'reviewers:',
          'codex:',
          'provider: codex',
          'fallback: flash',
          'flash:',
          'provider: spawn',
          'model: deepseek-flash',
          'reasoningEffort: max',
        ]) {
          if (!row.includes(expected)) throw new Error(`workflows row lacks "${expected}"`)
        }
      })

      step('ship only serena with enabled guidance and no static adapter', () => {
        assertSerenaComposition(dump.stdout, 'fresh profile')
      })

      const overlay = (name: string, text: string): string => {
        const path = join(home, name)
        writeFileSync(path, text, 'utf8')
        return path
      }
      const staleEnable = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay('upgrade-enable.yml', '- id: dsh-setup-serena\n  disabled: false\n'),
          '--dump-config',
        ],
        env,
      )
      step('compose a stale static-row override as a no-op', () => {
        if (staleEnable.status !== 0) throw failure(staleEnable)
        if (rowBlock(staleEnable.stdout, 'dsh-setup-serena') !== '') {
          throw new Error('the removed static row reappeared from a profile override')
        }
        assertSerenaComposition(staleEnable.stdout, 'stale override profile')
      })

      const optOut = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay('upgrade-optout.yml', '- id: dsh-studio-mcp-lazy\n  config:\n    servers: []\n'),
          '--dump-config',
        ],
        env,
      )
      step('compose the documented opt-out with an empty lazy list', () => {
        if (optOut.status !== 0) throw failure(optOut)
        assertLazyOptOutComposition(optOut.stdout, 'opt-out profile')
      })

      const issueTriageDisabled = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay('issue-triage-disabled.yml', '- id: dsh-studio-issue-triage\n  disabled: true\n'),
          '--dump-config',
        ],
        env,
      )
      step('compose the issue-triage row disabled by a profile patch', () => {
        if (issueTriageDisabled.status !== 0) throw failure(issueTriageDisabled)
        const row = rowBlock(issueTriageDisabled.stdout, 'dsh-studio-issue-triage')
        if (!rowHasLine(row, 'disabled: true')) {
          throw new Error('profile disabled:true did not disable the issue-triage row')
        }
        if (row.includes('config:')) throw new Error('the disabled row carries configuration')
      })

      step('compose the Hindsight row with local defaults', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-hindsight')
        if (row === '') throw new Error('Hindsight row is missing')
        if (rowHasLine(row, 'disabled: true')) throw new Error('Hindsight row is disabled')
        for (const expected of [
          'serverMode: self-hosted',
          'apiUrl: http://127.0.0.1:8888',
          'autostart: true',
        ]) {
          if (!rowHasLine(row, expected)) throw new Error(`Hindsight row lacks "${expected}"`)
        }
      })

      step('resolve the exact pinned Hindsight runtime dependency', () => {
        const setupManifest = readJson<PackageManifest>(
          join(profileDir, 'node_modules', '@dsh-studio', 'setup', 'package.json'),
        )
        const declared = setupManifest.dependencies?.[HINDSIGHT_PACKAGE]
        if (declared === undefined || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(declared)) {
          throw new Error(`setup dependency is not an exact pin: ${String(declared)}`)
        }
        const installedPath = findPackageManifest(profileDir, HINDSIGHT_PACKAGE)
        if (installedPath === undefined) {
          throw new Error(`${HINDSIGHT_PACKAGE} is not installed in the profile`)
        }
        const installed = readJson<{ version?: string }>(installedPath)
        if (installed.version !== declared) {
          throw new Error(`installed ${String(installed.version)} does not match ${declared}`)
        }
      })

      step('ship no absolute machine path in the setup package', () => {
        const problems = scanMachinePaths(setupPackageFiles())
        if (problems.length > 0) {
          throw new Error(
            problems.map((problem) => `${problem.path}: ${problem.message}`).join('; '),
          )
        }
      })
    } else if (failures.length === 0) {
      failures.push('initialize a ci profile: profile package.json was not created')
      console.error('  FAIL initialize a ci profile: profile package.json was not created')
    }
  } finally {
    if (keep) {
      console.log(`validate-composition: kept temporary Harness home at ${relative(rootDir, home)}`)
    } else {
      rmSync(home, { recursive: true, force: true })
    }
    if (existsSync(tmpRoot) && readdirSync(tmpRoot).length === 0)
      rmSync(tmpRoot, { recursive: true })
  }

  if (failures.length > 0) {
    console.error(`validate-composition: ${failures.length} failing check(s)`)
    for (const problem of failures) console.error(`  ${problem}`)
    return 1
  }
  console.log(`validate-composition: setup bundle composes on DSH ${base}`)
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
