/**
 * Dependency dashboard Host half: one read-only Fetch route serving the bundled
 * inventory and the once-per-run update check. The page needs no session and no
 * workspace, and this module never writes a pin, installs a package, or runs a
 * process at render time.
 *
 * The check is also exposed as the shared `checkInventory` contract, which takes
 * a checkout root and the inventory read from it, so another plugin can check a
 * fetched target tree against its own pins instead of this bundle's.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { type CheckOutcome, checkInventory } from './check.js'
import type { Inventory } from './inventory.js'
import type { PresenceResult } from './presence.js'
import { systemPresenceEnvironment } from './presence.js'
import {
  createDependenciesRoute,
  DEPENDENCIES_ROUTE,
  type DependenciesRouteOptions,
  type FetchRoute,
} from './routes.js'
import { CheckBudget, type Fetcher } from './sources.js'
import { validVersionText } from './version.js'

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-dependencies'

export type { CheckOutcome, CheckRow, InventoryCheckOptions } from './check.js'
/** The shared read-only check contract and its per-row outcome types. */
export { checkInventory } from './check.js'
/** The shared inventory structure validation and normalization. */
export { readInventory } from './inventory.js'

/** One target-checkout check over a parsed inventory document. */
export interface CheckCheckoutInput {
  readonly root: string
  readonly inventory: unknown
  readonly signal?: AbortSignal
  readonly fetcher?: Fetcher
  readonly now?: () => number
}

/**
 * Run the shared check over a parsed target-checkout inventory with the real
 * request budget, runtime versions, and machine presence environment.
 */
export async function checkCheckout(input: CheckCheckoutInput): Promise<CheckOutcome> {
  const fetcher: Fetcher =
    input.fetcher ??
    ((url, init) => {
      const signal = input.signal
      return fetch(url, {
        ...init,
        ...(signal === undefined ? {} : { signal }),
      })
    })
  const now = input.now ?? (() => Date.now())
  const budget = new CheckBudget({ fetcher, now })
  return checkInventory({
    root: input.root,
    inventory: input.inventory as Inventory | undefined,
    budget,
    runtimes: {
      node: process.versions.node,
      ...(resolveRuntimeVersion() === undefined ? {} : { dsh: resolveRuntimeVersion() }),
    },
    presence: systemPresenceEnvironment(),
    now: () => new Date(now()),
  })
}

/** The one read-only route the Client reads and refreshes. */
export { DEPENDENCIES_ROUTE }

interface FetchRegistry {
  register(route: FetchRoute): () => void
}

interface ConnectionService {
  readonly fetch?: FetchRegistry
}

/**
 * Resolve the running DSH version best-effort. The client also sends the boot
 * graph's release version; this fallback keeps the range row local when the
 * Host can read the app-boot manifest (the dev checkout), and reports
 * could-not-check when it cannot.
 */
export function resolveRuntimeVersion(): string | undefined {
  const fromEnvironment = process.env.DSH_VERSION
  if (fromEnvironment !== undefined && validVersionText(fromEnvironment)) return fromEnvironment
  try {
    const require = createRequire(import.meta.url)
    const manifestPath = require.resolve('@deepseek-ai/dsh-app-boot/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown }
    if (typeof manifest.version === 'string' && validVersionText(manifest.version)) {
      return manifest.version
    }
  } catch {
    // The app's internal packages are not resolvable from a profile install.
  }
  return undefined
}

function registerRoute(ctx: Context, options: DependenciesRouteOptions): boolean {
  const connection = ctx.get('connection') as ConnectionService | undefined
  const registry = connection?.fetch
  if (registry === undefined || typeof registry.register !== 'function') return false
  const host = createDependenciesRoute({
    runtimeVersion: resolveRuntimeVersion(),
    ...options,
    ...(options.managedRuntime === undefined
      ? { managedRuntime: () => observeOpenSpecRuntime(ctx) }
      : {}),
  })
  if (typeof ctx.effect === 'function') ctx.effect(() => registry.register(host.route))
  else registry.register(host.route)
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Observe only the selected runtime service. This never starts a download,
 * refresh, version check, PATH change, or project-context synchronization.
 */
function observeOpenSpecRuntime(ctx: Context): PresenceResult {
  const service = ctx.get('openspecRuntime') as { readonly status?: () => unknown } | undefined
  if (service === undefined || typeof service.status !== 'function') {
    return {
      state: 'could-not-check',
      detail:
        'The OpenSpec runtime service is unavailable. Enable the OpenSpec plugin and retry the check.',
    }
  }
  let status: unknown
  try {
    status = service.status()
  } catch (error: unknown) {
    return {
      state: 'could-not-check',
      detail: `The OpenSpec runtime service could not be observed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }
  }
  if (!isRecord(status)) {
    return {
      state: 'could-not-check',
      detail: 'The OpenSpec runtime service returned no readable status. Retry the check.',
    }
  }
  const selection = isRecord(status.selection) ? status.selection : undefined
  if (
    selection !== undefined &&
    typeof selection.version === 'string' &&
    typeof selection.executable === 'string'
  ) {
    const source = selection.source === 'external' ? 'external' : 'managed'
    const warning =
      typeof status.lastError === 'string' && status.lastError !== ''
        ? ` Update warning: ${status.lastError}`
        : ''
    return {
      state: 'installed',
      path: selection.executable,
      version: selection.version,
      source,
      detail: `OpenSpec ${selection.version} is available (${
        source === 'external' ? 'external executable override' : 'plugin-managed private runtime'
      }).${warning} Dashboard observation never installs or updates it.`,
    }
  }
  const phase = typeof status.phase === 'string' ? status.phase : 'unavailable'
  const lastError =
    typeof status.lastError === 'string' && status.lastError !== '' ? status.lastError : undefined
  let detail: string
  if (phase === 'starting' || phase === 'installing' || phase === 'updating') {
    detail = `The OpenSpec runtime is ${phase}. Retry after it becomes ready; the dashboard does not install it.`
  } else if (phase === 'configuration-error') {
    detail = `The OpenSpec runtime configuration is invalid${
      lastError === undefined ? '' : `: ${lastError}`
    }. Fix the runtime configuration and retry.`
  } else if (phase === 'unsupported') {
    detail = `The OpenSpec runtime does not support this platform${
      lastError === undefined ? '' : `: ${lastError}`
    }. Configure a native executable override or use a supported platform.`
  } else {
    detail = `No usable OpenSpec runtime is selected${
      lastError === undefined ? '' : `: ${lastError}`
    }. Configure or retry the OpenSpec runtime; the dashboard does not install or update it.`
  }
  return { state: 'not-installed', detail }
}

/**
 * Register the list route once the Host Connection service exists. A CLI, TUI,
 * or ACP host keeps the row inert; a Web host waits through cordis `inject`.
 * @param ctx - the Host plugin context.
 * @param options - test seams forwarded to the route factory.
 */
export function apply(ctx: Context, options: DependenciesRouteOptions = {}): void {
  if (registerRoute(ctx, options)) return
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (serviceCtx) => {
    registerRoute(serviceCtx, options)
  })
}
