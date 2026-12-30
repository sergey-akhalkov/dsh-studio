/** Generate the effective upstream Hindsight config before the client module loads. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const CONNECTION_KEYS = new Set([
  'serverMode',
  'apiUrl',
  'apiPort',
  'apiToken',
  'daemonIdleTimeout',
  'embedVersion',
  'embedPackagePath',
  'daemonProfile',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneJson(value: unknown): unknown {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value)) as unknown
}

function parseLoopbackGateway(gatewayUrl: string): { url: string; port: number } {
  let parsed: URL
  try {
    parsed = new URL(gatewayUrl)
  } catch {
    throw new Error('Hindsight gateway URL is invalid')
  }
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error('Hindsight gateway URL must be an http://127.0.0.1:<port> loopback URL')
  }
  const port = parsed.port === '' ? 80 : Number(parsed.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error('Hindsight gateway port is invalid')
  }
  return { url: `http://127.0.0.1:${port}`, port }
}

function forceConnectionFields(
  input: Record<string, unknown>,
  gateway: { url: string; port: number },
): Record<string, unknown> {
  const output = cloneJson(input) as Record<string, unknown>
  for (const key of CONNECTION_KEYS) delete output[key]
  return {
    ...output,
    serverMode: 'self-hosted',
    apiUrl: gateway.url,
    apiPort: gateway.port,
    daemonIdleTimeout: 0,
    autoUpdate: false,
  }
}

function forceNamedSections(
  value: unknown,
  gateway: { url: string; port: number },
): Record<string, unknown> {
  if (!isRecord(value)) return {}
  const output: Record<string, unknown> = {}
  for (const [name, section] of Object.entries(value)) {
    output[name] = isRecord(section) ? forceConnectionFields(section, gateway) : cloneJson(section)
  }
  return output
}

/**
 * Preserve every non-connection preference while forcing all connection layers
 * (top level, harnesses.dsh, paths and banks) to the loopback gateway. This is
 * pure so tests and callers can inspect the exact effective file contents.
 */
export function buildEffectiveHindsightConfig(
  raw: unknown,
  gatewayUrl: string,
): Record<string, unknown> {
  const gateway = parseLoopbackGateway(gatewayUrl)
  const source = isRecord(raw) ? raw : {}
  const top = forceConnectionFields(source, gateway)
  const harnesses = isRecord(source.harnesses) ? source.harnesses : {}
  const nextHarnesses: Record<string, unknown> = {}
  for (const [name, section] of Object.entries(harnesses)) {
    if (name === 'dsh' && isRecord(section)) {
      const forced = forceConnectionFields(section, gateway)
      if (isRecord(section.paths)) forced.paths = forceNamedSections(section.paths, gateway)
      if (isRecord(section.banks)) forced.banks = forceNamedSections(section.banks, gateway)
      nextHarnesses[name] = forced
    } else {
      nextHarnesses[name] = cloneJson(section)
    }
  }
  return {
    ...top,
    harnesses: nextHarnesses,
    paths: forceNamedSections(source.paths, gateway),
    banks: forceNamedSections(source.banks, gateway),
  }
}

export interface WriteEffectiveConfigOptions {
  readonly gatewayUrl: string
  readonly outputPath: string
  /** Existing legacy file to read before replacing HINDSIGHT_CONFIG. */
  readonly sourcePath?: string
  readonly raw?: unknown
  readonly env?: NodeJS.ProcessEnv
}

export interface EffectiveConfigResult {
  readonly path: string
  readonly config: Record<string, unknown>
}

function readExistingConfig(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return {}
  }
}

/**
 * Write the effective config atomically and point HINDSIGHT_CONFIG at it before
 * the upstream module is dynamically imported.
 */
export function writeEffectiveHindsightConfig(
  options: WriteEffectiveConfigOptions,
): EffectiveConfigResult {
  const env = options.env ?? process.env
  const outputPath = resolve(options.outputPath)
  const sourcePath =
    options.sourcePath ?? env.HINDSIGHT_CONFIG ?? join(homedir(), '.hindsight', 'coding-agent.json')
  let raw: unknown
  if (options.raw !== undefined) raw = options.raw
  else if (existsSync(sourcePath)) raw = readExistingConfig(sourcePath)
  else raw = {}
  const config = buildEffectiveHindsightConfig(raw, options.gatewayUrl)
  mkdirSync(dirname(outputPath), { recursive: true })
  const temporary = `${outputPath}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, outputPath)
  env.HINDSIGHT_CONFIG = outputPath
  return { path: outputPath, config }
}

/** Default path of the plugin-generated config; machine-local and never replicated. */
export function effectiveConfigPath(dataRoot: string): string {
  return join(resolve(dataRoot), 'effective-config.json')
}
