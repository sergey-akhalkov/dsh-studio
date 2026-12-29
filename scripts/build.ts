import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  type BuildOptions,
  build as esbuild,
  context as esbuildContext,
  type Plugin,
} from 'esbuild'
import {
  listPluginPackages,
  readDshVersions,
  rootDir,
  type WorkspacePackage,
} from './lib/workspace.ts'

/** Imports the browser module table always provides; never bundled into a client half. */
const BASELINE_CLIENT_EXTERNALS = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
]

/** Client entry candidates, in preference order. */
const CLIENT_ENTRY_CANDIDATES = [
  'src/client/index.tsx',
  'src/client/index.ts',
  'src/client/index.jsx',
  'src/client/index.js',
]

const CLIENT_OUTPUT = join('lib', 'client.js')

const WATCH = process.argv.includes('--watch')

function findClientEntry(pkg: WorkspacePackage): string | undefined {
  for (const candidate of CLIENT_ENTRY_CANDIDATES) {
    const file = join(pkg.dir, candidate)
    if (existsSync(file)) return file
  }
  return undefined
}

/** Emit the browser module-loader registration the Harness client expects. */
function wrapClientModule(
  id: string,
  code: string,
  stylesheets: Readonly<Record<string, string>> = {},
): string {
  const indented = code
    .trimEnd()
    .split('\n')
    .map((line) => (line.length === 0 ? '' : `    ${line}`))
    .join('\n')
  const entries = Object.entries(stylesheets)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, css]) => `${JSON.stringify(path)}: { text: () => ${JSON.stringify(css)} }`)
    .join(', ')
  const meta = entries === '' ? '' : `  meta: () => ({ stylesheets: { ${entries} } }),\n`
  return `window.__ModuleLoader__.load({
  id: ${JSON.stringify(id)},
${meta}  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${indented}
    return module.exports;
  },
});
`
}

function writeClientOutput(
  pkg: WorkspacePackage,
  code: string,
  stylesheets: Readonly<Record<string, string>> = {},
): void {
  const target = join(pkg.dir, CLIENT_OUTPUT)
  mkdirSync(join(pkg.dir, 'lib'), { recursive: true })
  writeFileSync(target, wrapClientModule(pkg.manifest.name, code, stylesheets), 'utf8')
}

interface CssModuleState {
  stylesheets: Record<string, string>
}

/** Scope CSS-module class selectors and collect the stylesheet text for module meta. */
function cssModulePlugin(pkgDir: string, state: CssModuleState): Plugin {
  return {
    name: 'dsh-css-modules',
    setup(build) {
      build.onStart(() => {
        state.stylesheets = {}
      })
      build.onResolve({ filter: /\.module\.css$/ }, (args) => ({
        path: resolve(args.resolveDir, args.path),
      }))
      build.onLoad({ filter: /\.module\.css$/ }, (args) => {
        const source = readFileSync(args.path, 'utf8')
        const rel = relative(pkgDir, args.path).replaceAll('\\', '/')
        const prefix =
          'ra' +
          createHash('sha256')
            .update(`${rel}\0${source}`)
            .digest('base64url')
            .replace(/^[^A-Za-z]+/, '')
            .slice(0, 4)
        const keyframes = new Set(
          [...source.matchAll(/@keyframes\s+([A-Za-z_][\w-]*)/g)].map((match) => match[1]!),
        )
        const classes: Record<string, string> = {}
        const scoped = (local: string): string => {
          const existing = classes[local]
          if (existing !== undefined) return existing
          const created = `${prefix}_${local}`
          classes[local] = created
          return created
        }
        let css = source.replace(/:global\(([^()]*)\)/g, '$1')
        css = css.replace(
          /@keyframes\s+([A-Za-z_][\w-]*)/g,
          (_match, name: string) => `@keyframes ${prefix}-${name}`,
        )
        css = css.replace(
          /\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g,
          (_match, name: string) => `.${scoped(name)}`,
        )
        css = css.replace(
          /(animation(?:-name)?\s*:\s*)([^;{}]+)/g,
          (_match, head: string, body: string) =>
            head +
            body.replace(/\b([A-Za-z_][\w-]*)\b/g, (token) =>
              keyframes.has(token) ? `${prefix}-${token}` : token,
            ),
        )
        state.stylesheets[rel] = css
        return { contents: `export default ${JSON.stringify(classes)};\n`, loader: 'js' }
      })
    },
  }
}

/** Local shims vendored beside a client plugin's native-workspaces adapter. */
function clientAliases(pkg: WorkspacePackage): Record<string, string> | undefined {
  const shims = join(pkg.dir, 'src', 'client', 'native-workspaces', 'shims')
  if (!existsSync(shims)) return undefined
  return {
    clsx: join(shims, 'clsx.ts'),
    '@deepseek-ai/dsh-util-text-search': join(shims, 'text-search.ts'),
    '@deepseek-ai/dsh-util-values': join(shims, 'values.ts'),
    '@deepseek-ai/dsh-util-workspace-path': join(shims, 'workspace-path.ts'),
    '@deepseek-ai/dsh-api-workspace-controller/default-workspace': join(
      shims,
      'default-workspace.ts',
    ),
    '@deepseek-ai/dsh-api-session-controller/client': join(shims, 'empty.ts'),
  }
}

function clientBuildOptions(pkg: WorkspacePackage, state: CssModuleState): BuildOptions {
  const client = pkg.manifest.dsh?.client
  if (client === undefined) throw new Error(`${pkg.relativeDir}: no dsh.client manifest`)
  const entry = findClientEntry(pkg)
  if (entry === undefined) {
    throw new Error(
      `${pkg.relativeDir}: declares dsh.client but has no client entry (looked for ${CLIENT_ENTRY_CANDIDATES.join(', ')})`,
    )
  }
  const aliases = clientAliases(pkg)
  return {
    entryPoints: [entry],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    write: false,
    sourcemap: false,
    logLevel: 'silent',
    external: [...new Set([...BASELINE_CLIENT_EXTERNALS, ...(client.external ?? [])])],
    ...(aliases === undefined ? {} : { alias: aliases }),
    plugins: [cssModulePlugin(pkg.dir, state)],
  }
}

function tscBinary(): string {
  const tscBin = join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc')
  if (!existsSync(tscBin)) throw new Error('typescript is not installed; run pnpm install first')
  return tscBin
}

async function buildOnce(packages: WorkspacePackage[]): Promise<void> {
  if (packages.length > 0) {
    execFileSync(process.execPath, [tscBinary(), '-b'], { cwd: rootDir, stdio: 'inherit' })
  }
  let clients = 0
  for (const pkg of packages) {
    if (pkg.manifest.dsh?.client === undefined) continue
    const state: CssModuleState = { stylesheets: {} }
    const result = await esbuild(clientBuildOptions(pkg, state))
    const output = result.outputFiles?.[0]
    if (output === undefined) throw new Error(`${pkg.relativeDir}: client build produced no output`)
    writeClientOutput(pkg, output.text, state.stylesheets)
    clients += 1
  }
  console.log(`build: ${clients} client bundle(s) written`)
}

async function watch(packages: WorkspacePackage[]): Promise<void> {
  const tsc = spawn(process.execPath, [tscBinary(), '-b', '--watch', '--preserveWatchOutput'], {
    cwd: rootDir,
    stdio: 'inherit',
  })
  const clients = packages.filter((pkg) => pkg.manifest.dsh?.client !== undefined)
  const contexts = await Promise.all(
    clients.map((pkg) => {
      const state: CssModuleState = { stylesheets: {} }
      const options = clientBuildOptions(pkg, state)
      return esbuildContext({
        ...options,
        plugins: [
          ...(options.plugins ?? []),
          {
            name: 'dsh-client-output',
            setup(build) {
              build.onEnd((result) => {
                if (result.errors.length > 0) return
                const output = result.outputFiles?.[0]
                if (output === undefined) return
                writeClientOutput(pkg, output.text, state.stylesheets)
                console.log(
                  `build: rewrote ${pkg.relativeDir}/${CLIENT_OUTPUT.replaceAll('\\', '/')}`,
                )
              })
            },
          },
        ],
      })
    }),
  )
  await Promise.all(contexts.map(async (ctx) => ctx.watch()))
  console.log(`build: watching ${clients.length} client bundle(s); Ctrl+C to stop`)

  const shutdown = async (): Promise<void> => {
    tsc.kill()
    await Promise.all(contexts.map(async (ctx) => ctx.dispose()))
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
}

const packages = listPluginPackages()
const versions = readDshVersions()
console.log(`build: ${packages.length} workspace package(s), DSH ${versions.runtime}`)
if (WATCH) await watch(packages)
else await buildOnce(packages)
