import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import type { Dirent } from 'node:fs'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkCli, cliSpawnLine, quoteShellArgument, resolveDshCli } from './lib/cli.ts'
import {
  assertDevHome,
  classifyArtifacts,
  cliDisplay,
  DEV_PROFILE,
  devProfilePaths,
  findPlugin,
  hostArgs,
  initArgs,
  installArgs,
  linkSpec,
  managedNames,
  mirrorDependencyRemovals,
  mirroredInstallSpec,
  mirrorPlan,
  PROFILE_MANAGED_FILES,
  parseDevArgs,
  patchBaseText,
  patchText,
  profileRelativeSpec,
  ROOT_SETTING_DIRS,
  ROOT_SETTING_FILES,
  recompositionTrigger,
  reconcilePlan,
  removeArgs,
  resolveDevHome,
  resolveHome,
  runHoldsHostUpdate,
  setupRowIds,
  staleRowTargets,
  withPinnedBundles,
  workspaceDevPlugins,
} from './lib/dev-loop.ts'
import { dependencyNameBySpec } from './lib/install-bundles.ts'
import {
  listPluginPackages,
  readDshVersions,
  readJson,
  rootDir,
  SETUP_PACKAGE_NAME,
  setupDir,
  type WorkspacePackage,
} from './lib/workspace.ts'

/**
 * Development host runner.
 *
 * See `dev-loop.ts` for every pure decision. This module owns the processes and
 * the profile files: one CLI launcher, one build watcher, one host child, the
 * vendored refresh in setup mode, and cleanup by verified ownership only.
 */

const POLL_INTERVAL_MS = 500
const GEN_DEBOUNCE_MS = 300
/** How often a pending Host update rechecks the recorded review state. */
const REVIEW_RECHECK_MS = 1000

/** One child the runner started, with its observed exit state. */
interface OwnedChild {
  child: ChildProcess
  label: string
  pid: number | undefined
  exited: boolean
  exitCode: number | null
  /** Set when the runner asked this child to stop; its exit is then expected. */
  requested: boolean
}

/** Options the runner needs; every path is injectable for the tests. */
export interface DevRunOptions {
  argv: readonly string[]
  env: NodeJS.ProcessEnv
  cwd: string
  home?: string
  /** Test seam: the dedicated development home; defaults to `resolveDevHome`. */
  devHome?: string
  packages?: WorkspacePackage[]
  runtimeVersion?: string
  setupPackageDir?: string
  genCommand?: string
  watcherCommand?: string
  log?: (line: string) => void
  signal?: AbortSignal
  /** Set false in tests: a real run runs the installer's Hindsight phase before the host. */
  hindsight?: boolean
  /** Commit-pinned third-party bundles to ensure in the dev profile; defaults to dsh.json. */
  gitBundles?: readonly string[]
  /** Test seam: called after the review gate passes, immediately before the trigger write. */
  beforeTriggerWrite?: () => void
}

/** The inputs of the installer's Hindsight phase; every process seam is injectable. */
export interface HindsightSetupOptions {
  scriptPath: string
  home: string
  platform?: NodeJS.Platform
  interactive?: boolean
  shell?: string
  run?: (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => number | null
  log: (line: string) => void
}

/**
 * Run the installer's Hindsight-only phase, so the development host gets the
 * same memory setup prompt as `install.ps1`: a healthy runtime is skipped
 * without a prompt, and anything missing is asked for by the installer. A
 * piped run prints the command instead, because the secure key prompt needs a
 * terminal. The host starts either way; memory is optional.
 */
export function runHindsightSetup(options: HindsightSetupOptions): void {
  if ((options.platform ?? process.platform) !== 'win32') return
  const shell = options.shell ?? 'powershell.exe'
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    options.scriptPath,
    '-HindsightOnly',
    '-DshHome',
    options.home,
  ]
  const commandLine = [shell, ...args].map(quoteShellArgument).join(' ')
  const interactive =
    options.interactive ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY))
  if (!interactive) {
    options.log(`Hindsight setup needs an interactive terminal; run: ${commandLine}`)
    return
  }
  options.log('running the Hindsight phase from install.ps1 before the host starts')
  // PowerShell 7's module path must not reach Windows PowerShell 5.1: 5.1 then
  // auto-loads the incompatible PowerShell 7 Security module and Get-Acl fails.
  const childEnv: NodeJS.ProcessEnv = { ...process.env }
  delete childEnv.PSModulePath
  const run =
    options.run ??
    ((command: string, argv: readonly string[], env: NodeJS.ProcessEnv) =>
      spawnSync(command, [...argv], { stdio: 'inherit', env }).status)
  const status = run(shell, args, childEnv)
  if (status !== 0) {
    options.log(`Hindsight phase exited with ${String(status)}; the host starts without memory`)
  }
}

/**
 * Copy the allow-listed live-home settings into the development home. Files
 * removed from the live home are removed from the development copy too, so a
 * moved credential or instruction file does not linger. The user-level skills
 * directory is copied additively; it is never a source of session data.
 */
export function copyRootSettings(liveHome: string, devHome: string): void {
  mkdirSync(devHome, { recursive: true })
  for (const name of ROOT_SETTING_FILES) {
    const source = join(liveHome, name)
    const target = join(devHome, name)
    if (existsSync(source)) {
      copyFileSync(source, target)
    } else if (existsSync(target)) {
      rmSync(target, { force: true })
    }
  }
  for (const name of ROOT_SETTING_DIRS) {
    const source = join(liveHome, name)
    if (existsSync(source)) {
      cpSync(source, join(devHome, name), { recursive: true, force: true })
    }
  }
}

const PROFILE_MANAGED = new Set<string>(PROFILE_MANAGED_FILES)

/**
 * Copy the Desktop profile's configuration files into the development profile.
 * The manifest, patch, and lockfile are owned by the runner or the package
 * manager; dependency directories and plugin-manager runtime state are never
 * copied.
 */
export function copyProfileSettings(desktopDir: string, profileDir: string): void {
  if (!existsSync(desktopDir)) return
  mkdirSync(profileDir, { recursive: true })
  for (const entry of readdirSync(desktopDir, { withFileTypes: true })) {
    if (!entry.isFile() || PROFILE_MANAGED.has(entry.name)) continue
    copyFileSync(join(desktopDir, entry.name), join(profileDir, entry.name))
  }
}

interface CommandResult {
  status: number | null
  stdout: string
  stderr: string
}

function runCommand(line: string, cwd: string, env: NodeJS.ProcessEnv): CommandResult {
  const result = spawnSync(line, {
    shell: true,
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function detail(result: CommandResult): string {
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
  const line = text
    .split('\n')
    .filter((entry) => entry.trim() !== '')
    .slice(-1)[0]
  return line === undefined ? `exit ${String(result.status)}` : line
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Timestamps of every build artifact under one package's `lib`, at any depth. */
export function artifactSnapshot(packages: readonly WorkspacePackage[]): Map<string, number> {
  const snapshot = new Map<string, number>()
  const collect = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) {
        collect(file)
        continue
      }
      if (!entry.name.endsWith('.js') && !entry.name.endsWith('.d.ts')) continue
      try {
        snapshot.set(file, statSync(file).mtimeMs)
      } catch {
        // A file that disappeared between the listing and the stat is simply absent.
      }
    }
  }
  for (const pkg of packages) collect(join(pkg.dir, 'lib'))
  return snapshot
}

/** Files whose timestamp or presence changed between two snapshots. */
export function changedArtifacts(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): string[] {
  const changed: string[] = []
  for (const [file, mtime] of after) {
    if (before.get(file) !== mtime) changed.push(file)
  }
  return changed
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Reviews that hold a Host update in this checkout, plus the first record that
 * could not be read or classified. Only ids are returned; the records are a
 * scheduling signal, never approval evidence.
 */
export interface ReviewActivity {
  readonly hold: boolean
  readonly runs: readonly string[]
  readonly problem?: string
}

function readRunRecord(
  directory: string,
  id: string,
): { readonly record?: unknown; readonly problem?: string } {
  const file = join(directory, `${id}.json`)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    // A record that another pass published or removed is simply gone.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    return { problem: `${file} (${errorText(error)})` }
  }
  try {
    const record: unknown = JSON.parse(text)
    if (typeof record !== 'object' || record === null) {
      return { problem: `${file} (not a workflow run record)` }
    }
    return { record }
  } catch (error) {
    return { problem: `${file} (${errorText(error)})` }
  }
}

/**
 * Read the review runs in one checkout's `.dsh/workflows/runs`. An absent
 * directory is normal; a run that disappears is ignored. With known ids, only
 * those records are re-read and a full scan happens once they all clear, so a
 * long hold does not parse the run history on every poll.
 */
export function reviewActivity(cwd: string, known: readonly string[] = []): ReviewActivity {
  const directory = join(cwd, '.dsh', 'workflows', 'runs')
  const inspect = (ids: readonly string[]): ReviewActivity => {
    const runs: string[] = []
    let problem: string | undefined
    for (const id of ids) {
      const read = readRunRecord(directory, id)
      if (read.problem !== undefined) {
        // An unreadable record keeps holding: it may have been a live review.
        problem ??= read.problem
        continue
      }
      if (read.record !== undefined && runHoldsHostUpdate(read.record, cwd)) runs.push(id)
    }
    return problem === undefined ? { hold: runs.length > 0, runs } : { hold: true, runs, problem }
  }
  if (known.length > 0) {
    const rechecked = inspect(known)
    if (rechecked.hold) return rechecked
    // Every known run cleared: a review may have started since the last scan.
  }
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hold: false, runs: [] }
    return { hold: true, runs: [], problem: `${directory} (${errorText(error)})` }
  }
  return inspect(
    names
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .sort(),
  )
}

function killTree(owned: OwnedChild): boolean {
  const pid = owned.pid
  if (owned.exited || pid === undefined) return false
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    return result.status === 0
  }
  try {
    process.kill(-pid, 'SIGKILL')
    return true
  } catch {
    return false
  }
}

/** Run the development loop until the host exits or the caller aborts. */
export async function runDev(options: DevRunOptions): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line))
  const env = options.env
  const cwd = options.cwd
  const parsed = parseDevArgs(options.argv)
  const liveHome = resolve(options.home ?? resolveHome(env))
  const devHome =
    options.devHome === undefined
      ? resolveDevHome(env, liveHome)
      : assertDevHome(liveHome, options.devHome)
  const paths = devProfilePaths(devHome)
  const packages = options.packages ?? listPluginPackages()
  const plugins = workspaceDevPlugins(packages)
  const managed = managedNames(plugins)
  const runtimeVersion = options.runtimeVersion ?? readDshVersions().runtime
  const setupPackageDir = options.setupPackageDir ?? setupDir
  const genCommand = options.genCommand ?? 'pnpm gen'
  const watcherCommand = options.watcherCommand ?? 'pnpm build:watch'
  // Every profile command and the host itself run against the development
  // home. Inherited profile markers from a running Desktop shell would
  // otherwise name the live profile in child diagnostics or plugin state.
  const devEnv: NodeJS.ProcessEnv = { ...env, DSH_HOME: devHome }
  delete devEnv.DSH_PROFILE
  delete devEnv.DSH_PROFILE_DIR

  const target =
    parsed.mode === 'plugin'
      ? (() => {
          const plugin = findPlugin(plugins, parsed.plugin ?? '')
          return { name: plugin.name, spec: linkSpec(plugin.dir) }
        })()
      : { name: SETUP_PACKAGE_NAME, spec: linkSpec(setupPackageDir) }
  const pinnedGitBundles = options.gitBundles ?? readDshVersions().installBundles.git

  // A wrapping CLI writes its shim below the development home, never the live one.
  mkdirSync(devHome, { recursive: true })
  const cli = resolveDshCli(runtimeVersion, { home: devHome, env })
  const probe = checkCli(cli, (line) => {
    const result = runCommand(line, cwd, devEnv)
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  })
  if (!probe.ok) {
    log(probe.message)
    return 1
  }
  log(cliDisplay(cli, probe.version))
  log(`development home: ${devHome}`)

  const desktopDir = join(liveHome, 'profiles', 'desktop')
  const desktopManifestPath = join(desktopDir, 'package.json')
  const desktopPatchPath = join(desktopDir, 'cordis.patch.yml')
  const setupPatchPath = join(setupPackageDir, 'cordis.patch.yml')
  const readProfileText = (path: string): string | undefined =>
    existsSync(path) ? readFileSync(path, 'utf8') : undefined

  // Check the patch source before the development profile is initialized: a
  // refused launch must not create the development profile or write its patch.
  // A Desktop profile's current patch (or its absence = empty) is the source on
  // every start; without one the existing development patch is the fallback.
  const desktopExists = existsSync(desktopManifestPath)
  const desktopPatch = readProfileText(desktopPatchPath)
  const desktopPatchSeed = desktopExists ? (desktopPatch ?? '[]\n') : undefined
  const refuseStaleTargets = (base: string | undefined): boolean => {
    const stale = staleRowTargets(base, setupRowIds(readProfileText(setupPatchPath) ?? ''))
    for (const staleTarget of stale) {
      log(
        `the ${DEV_PROFILE} patch still targets the stale row "${staleTarget.id}"; retarget it to "${staleTarget.retarget}" or remove it from the profile patch`,
      )
    }
    return stale.length > 0
  }
  if (refuseStaleTargets(patchBaseText(readProfileText(paths.patchPath), desktopPatchSeed)))
    return 1

  copyRootSettings(liveHome, devHome)
  if (desktopExists) log(`mirroring Desktop settings from ${liveHome} (read-only)`)

  const manifestExists = existsSync(paths.manifestPath)
  if (!manifestExists || parsed.refresh) {
    if (manifestExists) log(`replacing the ${DEV_PROFILE} profile from the shipped template`)
    const init = runCommand(cliSpawnLine(cli, initArgs()), cwd, devEnv)
    if (init.status !== 0) {
      log(`cannot create the ${DEV_PROFILE} profile: ${detail(init)}`)
      return 1
    }
  }
  copyProfileSettings(desktopDir, paths.profileDir)

  const manifest = readJson<{
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    devDependencies?: Record<string, string>
    dsh?: { profile?: { bundles?: string[] } }
  }>(paths.manifestPath)
  const plan = reconcilePlan(manifest, manifest.dsh?.profile?.bundles, target.name, managed)
  if (plan.bundleRemovals.length > 0) {
    for (const name of plan.bundleRemovals) {
      log(`dropping ${name} from the ${DEV_PROFILE} profile bundles`)
    }
    const dropped = new Set(plan.bundleRemovals)
    manifest.dsh = manifest.dsh ?? {}
    manifest.dsh.profile = manifest.dsh.profile ?? {}
    manifest.dsh.profile.bundles = (manifest.dsh.profile.bundles ?? []).filter(
      (name) => !dropped.has(name),
    )
    writeFileSync(paths.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }
  for (const name of plan.removals) {
    log(`removing ${name} from the ${DEV_PROFILE} profile`)
    const removal = runCommand(cliSpawnLine(cli, removeArgs(DEV_PROFILE, name)), cwd, devEnv)
    if (removal.status !== 0) {
      log(`cannot remove ${name}: ${detail(removal)}`)
      return 1
    }
  }

  log(`linking ${target.name} from the checkout`)
  const install = runCommand(cliSpawnLine(cli, installArgs(DEV_PROFILE, target.spec)), cwd, devEnv)
  if (install.status !== 0) {
    log(`cannot link ${target.name}: ${detail(install)}`)
    return 1
  }

  // Mirror the Desktop profile's selection on every start so the Web host
  // mounts the current Desktop bundles. The Desktop profile is read only.
  const desktop = desktopExists
    ? readJson<{
        dependencies?: Record<string, string>
        dsh?: { profile?: { bundles?: string[] } }
      }>(desktopManifestPath)
    : undefined

  // The development host does not run the installer, and the Desktop profile
  // may be stale. Resolve or install the installer's pinned third-party bundles
  // in the development home, then include them in the mirrored desired state so
  // the Desktop-authoritative reconciliation does not remove them on the next
  // start. A failed optional fetch warns and leaves development usable.
  let devDependencies = readJson<{
    dependencies?: Record<string, string>
  }>(paths.manifestPath)
  const pinned: Array<{ name: string; spec: string }> = []
  for (const spec of pinnedGitBundles) {
    let name =
      dependencyNameBySpec(devDependencies.dependencies, spec) ??
      dependencyNameBySpec(desktop?.dependencies, spec)
    if (name === undefined) {
      log(`installing pinned bundle ${spec} into the ${DEV_PROFILE} profile`)
      const added = runCommand(cliSpawnLine(cli, installArgs(DEV_PROFILE, spec)), cwd, devEnv)
      if (added.status !== 0) {
        log(`cannot install pinned bundle ${spec}: ${detail(added)}`)
        continue
      }
      devDependencies = readJson(paths.manifestPath)
      name = dependencyNameBySpec(devDependencies.dependencies, spec)
      if (name === undefined) {
        log(
          `pinned bundle ${spec} was installed but the profile does not record that spec; selection skipped`,
        )
        continue
      }
    }
    pinned.push({ name, spec })
  }

  const current = readJson<{
    dependencies?: Record<string, string>
    dsh?: { profile?: { bundles?: string[] } }
  }>(paths.manifestPath)
  const baseMirror = mirrorPlan(desktop, target.name, managed)
  const mirror =
    baseMirror === undefined ? undefined : withPinnedBundles(baseMirror, pinned, target.name)
  if (mirror !== undefined) {
    // A Desktop profile is authoritative: remove development-only
    // dependencies the previous run installed or selected, except the pinned
    // third-party bundles above. Managed packages were already reconciled, so
    // only the remaining stale names need another CLI removal.
    const stale = mirrorDependencyRemovals(current, mirror, target.name).filter(
      (name) => !managed.includes(name),
    )
    let refreshed = current
    for (const name of stale) {
      log(`removing ${name} from the ${DEV_PROFILE} profile`)
      const removal = runCommand(cliSpawnLine(cli, removeArgs(DEV_PROFILE, name)), cwd, devEnv)
      if (removal.status !== 0) {
        log(`cannot remove ${name}: ${detail(removal)}`)
        return 1
      }
    }
    if (stale.length > 0) {
      refreshed = readJson<typeof current>(paths.manifestPath)
    }
    log(`mirroring the desktop profile selection (${String(mirror.bundles.length)} bundles)`)
    refreshed.dsh = refreshed.dsh ?? {}
    refreshed.dsh.profile = refreshed.dsh.profile ?? {}
    refreshed.dsh.profile.bundles = mirror.bundles
    writeFileSync(paths.manifestPath, `${JSON.stringify(refreshed, null, 2)}\n`, 'utf8')
    for (const entry of mirror.installs) {
      const spec = mirroredInstallSpec(entry.name, profileRelativeSpec(entry.spec, desktopDir))
      if (refreshed.dependencies?.[entry.name] === entry.spec) continue
      if (refreshed.dependencies?.[entry.name] === spec) continue
      const added = runCommand(cliSpawnLine(cli, installArgs(DEV_PROFILE, spec)), cwd, devEnv)
      if (added.status !== 0) {
        log(`cannot install ${entry.name}: ${detail(added)}`)
        return 1
      }
    }
  } else if (pinned.length > 0) {
    // Without a Desktop profile the existing development selections are user
    // state; add only the pinned bundles, ahead of the requested target.
    current.dsh = current.dsh ?? {}
    current.dsh.profile = current.dsh.profile ?? {}
    const names = new Set(pinned.map((entry) => entry.name))
    const bundles = (current.dsh.profile.bundles ?? []).filter(
      (name) => name !== target.name && !names.has(name),
    )
    current.dsh.profile.bundles = [...bundles, ...pinned.map((entry) => entry.name), target.name]
    writeFileSync(paths.manifestPath, `${JSON.stringify(current, null, 2)}\n`, 'utf8')
  }

  const existingPatch = readProfileText(paths.patchPath)
  // The current Desktop patch is the base on every start; page-written
  // development entries are not preserved when a Desktop profile exists.
  const patchBase = patchBaseText(existingPatch, desktopPatchSeed)
  // A refresh may have replaced the patch after the pre-init check.
  if (refuseStaleTargets(patchBase)) return 1
  const patch =
    parsed.mode === 'plugin' ? patchText(patchBase, 'plugin') : patchText(patchBase, 'setup')
  if (patch !== existingPatch) writeFileSync(paths.patchPath, patch, 'utf8')

  if (parsed.mode === 'setup') {
    // The linked setup loads the vendored tree, so refresh it before the host boots.
    const gen = runCommand(genCommand, cwd, env)
    if (gen.status !== 0) {
      log(`pnpm gen failed: ${detail(gen)}`)
      return 1
    }
  }

  if (options.hindsight !== false) {
    // Hindsight is a machine-level daemon; its readiness and export config live
    // in the live home, so the existing provisioning phase keeps that target.
    runHindsightSetup({ scriptPath: join(rootDir, 'install.ps1'), home: liveHome, log })
  }

  const children: OwnedChild[] = []
  let host: OwnedChild | undefined
  let hostExit: number | null | undefined
  let stopped = false
  let interrupted = false
  let restarting = false
  let genTimer: ReturnType<typeof setTimeout> | undefined
  let resolveDone: () => void = () => {}
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  const start = (line: string, label: string, childEnv: NodeJS.ProcessEnv = env): OwnedChild => {
    const child = spawn(line, {
      shell: true,
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const owned: OwnedChild = {
      child,
      label,
      pid: child.pid,
      exited: false,
      exitCode: null,
      requested: false,
    }
    let stdoutBuffer = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      const lines = stdoutBuffer.split('\n')
      stdoutBuffer = lines.pop() ?? ''
      for (const line_ of lines) {
        if (line_.trim() === '') continue
        log(`${label}: ${line_}`)
        const url = /dsh web: (http\S+)/u.exec(line_)
        if (url !== null) log(`development page: ${url[1] ?? ''}`)
      }
    })
    child.stdout?.on('end', () => {
      if (stdoutBuffer.trim() !== '') log(`${label}: ${stdoutBuffer}`)
      stdoutBuffer = ''
    })
    let stderrBuffer = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrBuffer += chunk
      const lines = stderrBuffer.split('\n')
      stderrBuffer = lines.pop() ?? ''
      for (const line_ of lines) {
        if (line_.trim() !== '') log(`${label}: ${line_}`)
      }
    })
    child.on('exit', (code) => {
      owned.exited = true
      owned.exitCode = code
      if (owned === host && !restarting && hostExit === undefined) {
        stopped = true
        hostExit = code
        resolveDone()
      }
    })
    children.push(owned)
    return owned
  }

  const startHost = (): void => {
    host = start(cliSpawnLine(cli, hostArgs()), 'host', devEnv)
  }

  const restartHost = (): void => {
    if (stopped) return
    const previous = host
    if (previous !== undefined && !previous.exited) {
      restarting = true
      previous.requested = true
      const killed = killTree(previous)
      restarting = false
      if (!killed) {
        previous.requested = false
        log(
          `cannot terminate the previous host (pid ${String(previous.pid)}); keeping it and not starting a replacement`,
        )
        return
      }
    }
    startHost()
  }

  startHost()
  start(watcherCommand, 'build')

  const onAbort = (): void => {
    if (stopped) return
    interrupted = true
    stopped = true
    resolveDone()
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })

  let snapshot = artifactSnapshot(packages)
  let pendingHost = false
  let pendingClient = false
  let pendingNeedsGen = false
  let holdingRuns: string[] = []
  let deferredDetail: string | undefined
  let genProblem: string | undefined
  let lastGenAt = 0
  let lastGateAt = 0

  const runGen = (): boolean => {
    lastGenAt = Date.now()
    const gen = runCommand(genCommand, cwd, env)
    if (gen.status === 0) {
      genProblem = undefined
      return true
    }
    const problem = detail(gen)
    if (genProblem !== problem) {
      genProblem = problem
      log(`pnpm gen failed: ${problem}`)
    }
    return false
  }

  const applyPending = (): void => {
    if (stopped) return
    const wasDeferred = deferredDetail !== undefined
    options.beforeTriggerWrite?.()
    if (stopped) return
    try {
      const current = readFileSync(paths.patchPath, 'utf8')
      writeFileSync(paths.patchPath, recompositionTrigger(current), 'utf8')
      pendingHost = false
      pendingNeedsGen = false
      holdingRuns = []
      deferredDetail = undefined
      log(
        wasDeferred
          ? 'deferred host rebuild applied; the profile recomposition applies the latest host output in place'
          : 'host rebuild detected; the profile recomposition applies it in place',
      )
    } catch (error) {
      // A review can start between the gate and this write: check once more
      // before replacing the host that review is running in.
      const fresh = reviewActivity(cwd, holdingRuns)
      holdingRuns = [...fresh.runs]
      if (fresh.hold) {
        deferredDetail =
          fresh.problem === undefined
            ? `review ${fresh.runs.join(', ')} is live in this checkout`
            : `cannot read review state (${fresh.problem})`
        log(
          `cannot trigger the profile recomposition (${errorText(error)}); ${deferredDetail}, so the development host is not restarted`,
        )
        return
      }
      log(
        `cannot trigger the profile recomposition (${errorText(error)}); restarting the development host`,
      )
      pendingHost = false
      pendingNeedsGen = false
      holdingRuns = []
      deferredDetail = undefined
      restartHost()
    }
  }

  /** Apply generated and Host work; a quiet poll rechecks at a modest interval. */
  const flushWork = (force: boolean): void => {
    if (stopped || (!pendingHost && !pendingClient)) return
    if (parsed.mode === 'setup' && (pendingClient || pendingNeedsGen)) {
      if (!force && Date.now() - lastGenAt < REVIEW_RECHECK_MS) return
      if (!runGen()) return
      pendingNeedsGen = false
    }
    if (pendingClient) {
      pendingClient = false
      log('client bundle refreshed; the open page swaps without a restart')
    }
    if (!pendingHost) return
    if (!force && Date.now() - lastGateAt < REVIEW_RECHECK_MS) return
    lastGateAt = Date.now()
    const activity = reviewActivity(cwd, holdingRuns)
    holdingRuns = [...activity.runs]
    if (activity.hold) {
      const problem =
        activity.problem === undefined
          ? `review ${activity.runs.join(', ')} is live in this checkout`
          : `cannot read review state (${activity.problem})`
      if (deferredDetail !== problem) {
        deferredDetail = problem
        log(`host rebuild deferred: ${problem}; the latest host output applies when it settles`)
      }
      return
    }
    applyPending()
  }

  const poll = async (): Promise<void> => {
    while (!stopped) {
      await delay(POLL_INTERVAL_MS)
      if (stopped) break
      const next = artifactSnapshot(packages)
      const changed = changedArtifacts(snapshot, next)
      if (changed.length === 0) {
        if (pendingHost || pendingClient) flushWork(false)
        continue
      }
      snapshot = next
      const kind = classifyArtifacts(changed)
      // Accumulate both halves independently: a later declaration-only or
      // Client-only batch must not erase pending Host work.
      if (kind === 'host' || kind === 'both') {
        pendingHost = true
        if (parsed.mode === 'setup') pendingNeedsGen = true
      }
      if (kind === 'client' || kind === 'both') pendingClient = true
      if (kind === 'none') continue
      if (genTimer !== undefined) clearTimeout(genTimer)
      genTimer = setTimeout(() => {
        genTimer = undefined
        if (!stopped) flushWork(true)
      }, GEN_DEBOUNCE_MS)
    }
  }
  void poll()

  await done
  stopped = true
  if (genTimer !== undefined) {
    clearTimeout(genTimer)
    genTimer = undefined
  }

  let unconfirmed = false
  for (const owned of children) {
    const pid = String(owned.pid)
    if (owned.exited) {
      if (!owned.requested) {
        unconfirmed = true
        log(
          `${owned.label} (pid ${pid}) had already exited; its process tree could not be confirmed terminated`,
        )
      }
      continue
    }
    owned.requested = true
    if (!killTree(owned)) {
      unconfirmed = true
      log(`could not terminate ${owned.label} (pid ${pid})`)
    }
  }

  for (const owned of children) {
    owned.child.stdout?.destroy()
    owned.child.stderr?.destroy()
    owned.child.unref()
  }

  if (interrupted) {
    log(
      unconfirmed
        ? 'development host stopped with unconfirmed cleanup'
        : 'development host stopped',
    )
    return 130
  }

  log(`the host exited with code ${String(hostExit)}`)
  return 1
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => controller.abort())
  }
  try {
    process.exitCode = await runDev({
      argv: process.argv.slice(2),
      env: process.env,
      cwd: rootDir,
      signal: controller.signal,
    })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }
}
