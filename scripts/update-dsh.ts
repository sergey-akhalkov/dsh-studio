import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyDshUpdate, readDshUpdateTarget } from './lib/dsh-update.ts'
import { readDshVersions, rootDir } from './lib/workspace.ts'

const USAGE = `usage: node scripts/update-dsh.ts [--version <version>] [--install] [--build] [--gen] [--force]

Resolve the newest published stable or rc @deepseek-ai/dsh inside the current
engines range (or the explicit --version), then rewrite the repository pins.
--install updates the lockfile and node_modules, --build compiles the plugin
output against the resolved types, and --gen refreshes the vendored setup.
The hook skips in CI unless --force is passed; explicit local runs always work.`

interface Options {
  readonly version?: string
  readonly install: boolean
  readonly build: boolean
  readonly gen: boolean
  readonly force: boolean
}

function parseArgs(argv: readonly string[]): Options {
  let version: string | undefined
  let install = false
  let build = false
  let gen = false
  let force = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--install') install = true
    else if (arg === '--build') build = true
    else if (arg === '--gen') gen = true
    else if (arg === '--force') force = true
    else if (arg === '--version') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--version needs a value')
      version = value
      index += 1
    } else if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${String(arg)}\n${USAGE}`)
    }
  }
  return { ...(version === undefined ? {} : { version }), install, build, gen, force }
}

function runPnpm(args: readonly string[]): number {
  const execPath = process.env.npm_execpath
  const env = { ...process.env, DSH_SKIP_UPDATE: '1' }
  const result =
    execPath !== undefined && execPath !== ''
      ? spawnSync(process.execPath, [execPath, ...args], {
          cwd: rootDir,
          env,
          stdio: 'inherit',
        })
      : spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args, {
          cwd: rootDir,
          env,
          stdio: 'inherit',
          shell: process.platform === 'win32',
        })
  return result.status ?? 1
}

function runScript(relativePath: string): number {
  const result = spawnSync(process.execPath, [join(rootDir, relativePath)], {
    cwd: rootDir,
    env: { ...process.env, DSH_SKIP_UPDATE: '1' },
    stdio: 'inherit',
  })
  return result.status ?? 1
}

function main(): number {
  const options = parseArgs(process.argv.slice(2))
  if (!options.force && (process.env.CI === 'true' || process.env.DSH_SKIP_UPDATE === '1')) {
    return 0
  }
  const current = readDshVersions()
  let target: ReturnType<typeof readDshUpdateTarget>
  try {
    target = readDshUpdateTarget(current.enginesDsh, options.version)
  } catch (error) {
    if (options.force) throw error
    const detail = error instanceof Error ? error.message : String(error)
    console.warn(
      `update-dsh: latest DSH check skipped; using pinned baseline ${current.runtime}: ${detail}`,
    )
    return 0
  }
  const changed = applyDshUpdate(rootDir, target)
  if (changed.length === 0) {
    console.log(`DSH ${target.dshVersion} is already the pinned latest compatible release`)
    return 0
  }
  console.log(`DSH ${current.runtime} -> ${target.dshVersion}; updated ${changed.join(', ')}`)
  if (options.install) {
    const status = runPnpm(['install', '--no-frozen-lockfile'])
    if (status !== 0) return status
  }
  if (options.build) {
    const status = runScript('scripts/build.ts')
    if (status !== 0) return status
  }
  if (options.gen) {
    const status = runScript('scripts/generate.ts')
    if (status !== 0) return status
  }
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`update-dsh: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
