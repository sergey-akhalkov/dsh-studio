import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { valid } from 'semver'

/** Run one CLI, routing Windows `.cmd` shims through `cmd.exe /c`. */
export function runCli(
  command: string,
  args: readonly string[],
  options: Parameters<typeof execFileSync>[2],
): string {
  if (process.platform !== 'win32') {
    return execFileSync(command, [...args], options) as string
  }
  const line = `${command} ${args.map((arg) => `"${arg.replaceAll('"', '""')}"`).join(' ')}`
  const windowsOptions: Parameters<typeof execFileSync>[2] & {
    windowsVerbatimArguments: boolean
  } = {
    ...options,
    windowsVerbatimArguments: true,
  }
  return execFileSync(
    process.env.ComSpec ?? 'cmd.exe',
    ['/d', '/s', '/c', line],
    windowsOptions,
  ) as string
}

/** Upstream files the fork patches; every one is three-way merged before any write. */
export const CODEX_FORK_FILES = [
  'lib/index.js',
  'lib/types/index.d.ts',
  'lib/types/run.d.ts',
  'lib/types/wire.d.ts',
] as const

const PACKAGE_DIR = 'packages/plugin-codex-subagent'
const NOTICE = `${PACKAGE_DIR}/NOTICE`
const INVENTORY = 'packages/plugin-dependencies/dependencies.yml'

export interface UpdateCodexForkInput {
  readonly root: string
  readonly current: string
  readonly target: string
  /** Load one upstream package's files keyed by package-relative path. */
  readonly fetchPackage?: (version: string) => Promise<Readonly<Record<string, string>> | undefined>
  /** Run the fork test suite; zero means pass. */
  readonly runTests?: (root: string) => Promise<number> | number
}

export interface UpdateCodexForkResult {
  readonly ok: boolean
  readonly changed: readonly string[]
  readonly reason?: string
  readonly testExitCode?: number
}

function validVersion(version: string, label: string): void {
  if (valid(version) !== version) {
    throw new Error(`${label} "${version}" is not an exact version`)
  }
}

/** Default upstream loader: npm pack + tar extract into a temporary directory. */
async function packUpstream(
  version: string,
): Promise<Readonly<Record<string, string>> | undefined> {
  const directory = mkdtempSync(join(tmpdir(), 'codex-fork-'))
  try {
    const spec = `@deepseek-ai/dsh-subagent-codex@${version}`
    const tarball = String(
      runCli('npm', ['pack', spec, '--pack-destination', directory], {
        encoding: 'utf8',
        cwd: directory,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    )
      .trim()
      .split(/\r?\n/u)
      .at(-1)
    if (tarball === undefined || tarball === '') return undefined
    execFileSync('tar', ['-xzf', tarball, '-C', directory], {
      cwd: directory,
      stdio: 'ignore',
    })
    const files: Record<string, string> = {}
    for (const path of CODEX_FORK_FILES) {
      const full = join(directory, 'package', path)
      if (existsSync(full)) files[path] = readFileSync(full, 'utf8')
    }
    return files
  } catch {
    return undefined
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Merge one file with git's three-way merge; a conflict returns undefined. */
function threeWayMerge(local: string, base: string, target: string): string | undefined {
  const directory = mkdtempSync(join(tmpdir(), 'codex-merge-'))
  try {
    const localFile = join(directory, 'local')
    const baseFile = join(directory, 'base')
    const targetFile = join(directory, 'target')
    writeFileSync(localFile, local, 'utf8')
    writeFileSync(baseFile, base, 'utf8')
    writeFileSync(targetFile, target, 'utf8')
    const result = execFileSync('git', ['merge-file', '-p', localFile, baseFile, targetFile], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return result
  } catch (error) {
    const status = (error as { status?: unknown }).status
    // git merge-file exits with the number of conflicts; it only writes to stdout.
    if (typeof status === 'number' && status > 0) return undefined
    throw error
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function replaceRowPin(text: string, target: string): string {
  const marker = '  - id: codex-fork\n'
  const start = text.indexOf(marker)
  if (start === -1) throw new Error('dependencies.yml has no codex-fork row')
  const next = text.indexOf('\n  - id: ', start + marker.length)
  const end = next === -1 ? text.length : next + 1
  const block = text.slice(start, end)
  const updated = block.replace(/^ {4}pinned: .+$/mu, `    pinned: ${target}`)
  if (updated === block) throw new Error('dependencies.yml codex-fork row has no pinned value')
  return text.slice(0, start) + updated + text.slice(end)
}

function updateNotice(text: string, current: string, target: string): string {
  if (!text.includes(`\`${current}\``)) {
    throw new Error('NOTICE does not carry the current upstream version')
  }
  return text.replace(/version\n`[^`]+`/u, `version\n\`${target}\``)
}

/**
 * Rebase the Codex fork onto an upstream release. Every fork file is merged
 * against the upstream base and target before anything is written; a conflict,
 * missing file, or failed fork test leaves the tree byte-identical.
 */
export async function updateCodexFork(input: UpdateCodexForkInput): Promise<UpdateCodexForkResult> {
  validVersion(input.current, 'current')
  validVersion(input.target, 'target')
  const fetchPackage = input.fetchPackage ?? packUpstream
  const [base, target] = await Promise.all([
    fetchPackage(input.current),
    fetchPackage(input.target),
  ])
  if (base === undefined || target === undefined) {
    return { ok: false, changed: [], reason: 'the upstream npm package could not be fetched' }
  }
  const originals = new Map<string, string>()
  const merged = new Map<string, string>()
  for (const path of CODEX_FORK_FILES) {
    const localPath = join(input.root, PACKAGE_DIR, path)
    if (!existsSync(localPath)) {
      return { ok: false, changed: [], reason: `the fork file ${path} is missing` }
    }
    const local = readFileSync(localPath, 'utf8')
    const upstreamBase = base[path]
    const upstreamTarget = target[path]
    if (upstreamBase === undefined || upstreamTarget === undefined) {
      return { ok: false, changed: [], reason: `the upstream package is missing ${path}` }
    }
    const result = threeWayMerge(local, upstreamBase, upstreamTarget)
    if (result === undefined) {
      return { ok: false, changed: [], reason: `the three-way merge of ${path} conflicted` }
    }
    originals.set(localPath, local)
    merged.set(localPath, result)
  }
  let notice: string
  let inventory: string
  try {
    notice = updateNotice(
      readFileSync(join(input.root, NOTICE), 'utf8'),
      input.current,
      input.target,
    )
  } catch (error) {
    return {
      ok: false,
      changed: [],
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  try {
    inventory = replaceRowPin(readFileSync(join(input.root, INVENTORY), 'utf8'), input.target)
  } catch (error) {
    return {
      ok: false,
      changed: [],
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  originals.set(join(input.root, NOTICE), readFileSync(join(input.root, NOTICE), 'utf8'))
  originals.set(join(input.root, INVENTORY), readFileSync(join(input.root, INVENTORY), 'utf8'))
  const writes: Array<[string, string]> = [
    ...[...merged],
    [join(input.root, NOTICE), notice],
    [join(input.root, INVENTORY), inventory],
  ]
  for (const [path, text] of writes) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, 'utf8')
  }
  const testExitCode = input.runTests
    ? await input.runTests(input.root)
    : await runForkTests(input.root)
  if (testExitCode !== 0) {
    for (const [path, text] of originals) writeFileSync(path, text, 'utf8')
    return {
      ok: false,
      changed: [],
      reason: 'the codex fork tests failed after the rebase; the tree was restored',
      testExitCode,
    }
  }
  return {
    ok: true,
    changed: writes.map(([path]) => path.slice(input.root.length + 1).replaceAll('\\', '/')).sort(),
  }
}

async function runForkTests(root: string): Promise<number> {
  try {
    runCli('pnpm', ['exec', 'vitest', 'run', 'packages/plugin-codex-subagent/test'], {
      cwd: root,
      stdio: 'inherit',
    })
    return 0
  } catch (error) {
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' ? status : 1
  }
}

function argumentValue(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const current = argumentValue(args, '--current') ?? ''
  const target = argumentValue(args, '--target') ?? ''
  const root = argumentValue(args, '--root') ?? process.cwd()
  updateCodexFork({ root, current, target })
    .then((result) => {
      console.log(JSON.stringify(result))
      process.exitCode = result.ok ? 0 : 1
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
