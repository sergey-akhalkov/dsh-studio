import { execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maxSatisfying, minVersion, valid } from 'semver'
import { readPublishedDshVersions, resolveLatestDshVersion } from './dsh-releases.ts'

/** Versions and ranges one DSH refresh writes into every owning document. */
export interface DshUpdateTarget {
  readonly dshVersion: string
  /** Open compatibility floor: newer DSH releases are accepted without a setup release. */
  readonly enginesDsh: string
  readonly cordisVersion: string
  readonly cordisRange: string
  readonly nodeRange: string
}

interface NpmDshManifest {
  readonly dependencies?: Record<string, unknown>
  readonly engines?: Record<string, unknown>
}

function readNpmJson(spec: string): unknown {
  const output = execSync(`npm view ${spec} --json`, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  })
  return JSON.parse(output)
}

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} is not an object`)
  }
  return value as Record<string, unknown>
}

function readPublishedVersions(packageName: string): readonly string[] {
  const parsed = readNpmJson(`${packageName} versions`)
  if (typeof parsed === 'string') return [parsed]
  if (Array.isArray(parsed) && parsed.every((version) => typeof version === 'string')) {
    return parsed
  }
  throw new Error(`${packageName}: registry versions response is not a string array`)
}

/**
 * Resolve the DSH release to sync to and the versions/ranges its manifest owns.
 *
 * The suite version comes from `@deepseek-ai/dsh`, never from a subpackage's
 * dist-tag: those tags lag behind the CLI's released suite.
 */
export function readDshUpdateTarget(range: string, explicitVersion?: string): DshUpdateTarget {
  const dshVersion =
    explicitVersion !== undefined && explicitVersion.trim() !== ''
      ? explicitVersion.trim()
      : resolveLatestDshVersion(range, readPublishedDshVersions)
  if (valid(dshVersion) === null) throw new Error(`invalid DSH version: ${dshVersion}`)

  const manifestValue = readNpmJson(`@deepseek-ai/dsh@${dshVersion}`)
  const manifest = recordOf(
    Array.isArray(manifestValue) && manifestValue.length === 1 ? manifestValue[0] : manifestValue,
    `@deepseek-ai/dsh@${dshVersion}`,
  ) as NpmDshManifest
  const dependencies = recordOf(
    manifest.dependencies,
    `@deepseek-ai/dsh@${dshVersion} dependencies`,
  )
  const cordisRange = dependencies['@deepseek-ai/cordis']
  if (typeof cordisRange !== 'string' || cordisRange.trim() === '') {
    throw new Error(`@deepseek-ai/dsh@${dshVersion} has no @deepseek-ai/cordis dependency`)
  }
  const cordisVersion = maxSatisfying(
    readPublishedVersions('@deepseek-ai/cordis'),
    cordisRange.trim(),
  )
  if (cordisVersion === null) {
    throw new Error(`no published @deepseek-ai/cordis satisfies ${cordisRange}`)
  }

  const engines = recordOf(manifest.engines, `@deepseek-ai/dsh@${dshVersion} engines`)
  const nodeRange = engines.node
  if (typeof nodeRange !== 'string' || nodeRange.trim() === '') {
    throw new Error(`@deepseek-ai/dsh@${dshVersion} has no engines.node range`)
  }
  const nodeFloor = minVersion(nodeRange.trim())
  if (nodeFloor === null) {
    throw new Error(
      `@deepseek-ai/dsh@${dshVersion} has an invalid engines.node range: ${nodeRange}`,
    )
  }

  return {
    dshVersion,
    enginesDsh: `>=${dshVersion}`,
    cordisVersion,
    cordisRange: cordisRange.trim(),
    nodeRange: `>=${nodeFloor.version} <${nodeFloor.major + 1}`,
  }
}

function updateManifest(
  root: string,
  relativePath: string,
  target: DshUpdateTarget,
  changed: string[],
): void {
  const file = join(root, relativePath)
  const before = readFileSync(file, 'utf8')
  const manifest = recordOf(JSON.parse(before), relativePath)
  const engines = manifest.engines
  if (typeof engines === 'object' && engines !== null && !Array.isArray(engines)) {
    const targetEngines = engines as Record<string, unknown>
    if (typeof targetEngines.dsh === 'string') targetEngines.dsh = target.enginesDsh
    if (typeof targetEngines.node === 'string') targetEngines.node = target.nodeRange
  }
  for (const sectionName of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    const section = manifest[sectionName]
    if (typeof section !== 'object' || section === null || Array.isArray(section)) continue
    const dependencies = section as Record<string, unknown>
    for (const name of Object.keys(dependencies)) {
      if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
        if (typeof dependencies[name] === 'string') dependencies[name] = target.dshVersion
      } else if (name === '@deepseek-ai/cordis' && typeof dependencies[name] === 'string') {
        dependencies[name] =
          sectionName === 'peerDependencies' ? target.cordisRange : target.cordisVersion
      }
    }
  }
  const after = `${JSON.stringify(manifest, null, 2)}\n`
  if (after !== before) {
    writeFileSync(file, after, 'utf8')
    changed.push(relativePath)
  }
}

function updateInventory(root: string, target: DshUpdateTarget, changed: string[]): void {
  const relativePath = 'packages/plugin-dependencies/dependencies.yml'
  const file = join(root, relativePath)
  const before = readFileSync(file, 'utf8')
  let row = ''
  const lines = before.split('\n').map((line) => {
    const id = /^ {2}- id: (.+)$/u.exec(line)?.[1]
    if (id !== undefined) row = id
    if (row === 'dsh-engine') {
      if (/^ {4}range: ".*"$/u.test(line)) return `    range: "${target.enginesDsh}"`
      if (/^ {6}"@deepseek-ai\/dsh[^"]*": /u.test(line)) {
        return line.replace(/: .+$/u, `: ${target.dshVersion}`)
      }
    }
    if (row === 'node' && /^ {4}range: ".*"$/u.test(line)) return `    range: "${target.nodeRange}"`
    return line
  })
  const after = lines.join('\n')
  if (after !== before) {
    writeFileSync(file, after, 'utf8')
    changed.push(relativePath)
  }
}

/**
 * Write the resolved DSH suite version, Open compatibility floor, Cordis peer,
 * and Node floor into every owning source document. Generated setup output is
 * refreshed by the caller through `pnpm build` and `pnpm gen`.
 *
 * @returns every relative file rewritten by this call.
 */
export function applyDshUpdate(root: string, target: DshUpdateTarget): string[] {
  const changed: string[] = []
  const manifests = ['package.json']
  const packagesDir = join(root, 'packages')
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && (entry.name.startsWith('plugin-') || entry.name === 'mesh-core')) {
        const relativePath = `packages/${entry.name}/package.json`
        if (existsSync(join(root, relativePath))) manifests.push(relativePath)
      }
    }
  }
  for (const manifest of manifests) updateManifest(root, manifest, target, changed)

  const dshJsonPath = 'dsh.json'
  const dshJsonFile = join(root, dshJsonPath)
  const beforeDshJson = readFileSync(dshJsonFile, 'utf8')
  const dshJson = recordOf(JSON.parse(beforeDshJson), dshJsonPath)
  let afterDshJson = beforeDshJson
  for (const [key, nextValue] of [
    ['runtime', target.dshVersion],
    ['enginesDsh', target.enginesDsh],
  ] as const) {
    const currentValue = dshJson[key]
    if (typeof currentValue !== 'string') {
      throw new Error(`${dshJsonPath}: ${key} is missing or is not a string`)
    }
    const find = `"${key}": ${JSON.stringify(currentValue)}`
    const replace = `"${key}": ${JSON.stringify(nextValue)}`
    if (!afterDshJson.includes(find)) {
      throw new Error(`${dshJsonPath}: could not find ${find}`)
    }
    afterDshJson = afterDshJson.replace(find, replace)
  }
  if (afterDshJson !== beforeDshJson) {
    writeFileSync(dshJsonFile, afterDshJson, 'utf8')
    changed.push(dshJsonPath)
  }

  const installPath = 'install.ps1'
  const installFile = join(root, installPath)
  const beforeInstall = readFileSync(installFile, 'utf8')
  if (!/\$DshEngineRange\s*=\s*'[^']*'/u.test(beforeInstall)) {
    throw new Error('install.ps1: $DshEngineRange was not found')
  }
  const afterInstall = beforeInstall.replace(
    /(\$DshEngineRange\s*=\s*')[^']*(')/u,
    `$1${target.enginesDsh}$2`,
  )
  if (afterInstall !== beforeInstall) {
    writeFileSync(installFile, afterInstall, 'utf8')
    changed.push(installPath)
  }

  updateInventory(root, target, changed)
  return changed.sort((left, right) => left.localeCompare(right))
}
