import { execFileSync } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const packageDir = resolve(import.meta.dirname, '..', '..')
const worktreeRoot = resolve(packageDir, '..', '..')

const HOST_ENTRY = [
  'import {',
  '  CONTINUOUS_EXECUTION_DEFAULTS,',
  '  executionIdFor,',
  '  resolveContinuousExecutionConfig,',
  '  type ExecutionAction,',
  '  type ExecutionHandoffRecord,',
  '  type ExecutionHandoffReport,',
  '  type ExecutionReservation,',
  '  type ChangeLeadAssignment,',
  '  type ChangeDependency,',
  '  type IntegrationBatchRecord,',
  '  type ContinuationDecision,',
  '  type ContinuationRequest,',
  '  type LeadContinuationDecision,',
  '  type LeadContinuationRequest,',
  "} from './execution/contracts.js'",
  '',
  'export type FrozenContracts = {',
  '  reservation: ExecutionReservation',
  '  continuation: ContinuationRequest',
  '  continuationDecision: ContinuationDecision',
  '  leadContinuation: LeadContinuationRequest',
  '  leadContinuationDecision: LeadContinuationDecision',
  '  handoffReport: ExecutionHandoffReport',
  '  handoffRecord: ExecutionHandoffRecord',
  '  changeLead: ChangeLeadAssignment',
  '  changeDependency: ChangeDependency',
  '  integrationBatch: IntegrationBatchRecord',
  '  action: ExecutionAction',
  '}',
  '',
  'export const loaded = {',
  '  defaults: CONTINUOUS_EXECUTION_DEFAULTS,',
  '  resolved: resolveContinuousExecutionConfig(undefined),',
  "  executionId: executionIdFor({ authorizationId: 'auth-probe' }),",
  '}',
  '',
].join('\n')

export interface IsolatedContractsResult {
  readonly tsconfigUnchanged: boolean
  readonly emittedEntry: boolean
  readonly emittedDeclarations: boolean
  readonly loaded: {
    readonly defaults: {
      readonly enabled: boolean
      readonly maxWriteLanes: number
      readonly assessmentIntervalSeconds: number
    }
    readonly resolved: unknown
    readonly executionId: string
  }
  cleanup(): Promise<void>
}

/**
 * Copy the package tsconfig unchanged into a sibling directory, compile a
 * minimal Host that imports `./execution/contracts.js`, and load its output.
 */
export async function compileAndLoadContractsIsolated(): Promise<IsolatedContractsResult> {
  const root = await mkdtemp(join(tmpdir(), 'contracts-sibling-'))
  const fixturePackage = join(root, 'packages', 'plugin-workflows')
  let linked = false
  try {
    await mkdir(join(fixturePackage, 'src', 'host', 'execution'), { recursive: true })
    await copyFile(join(worktreeRoot, 'tsconfig.base.json'), join(root, 'tsconfig.base.json'))
    await copyFile(join(packageDir, 'tsconfig.json'), join(fixturePackage, 'tsconfig.json'))
    await copyFile(join(packageDir, 'package.json'), join(fixturePackage, 'package.json'))
    await copyFile(
      join(packageDir, 'src', 'host', 'execution', 'contracts.ts'),
      join(fixturePackage, 'src', 'host', 'execution', 'contracts.ts'),
    )
    await writeFile(join(fixturePackage, 'src', 'host', 'index.ts'), HOST_ENTRY, 'utf8')
    await symlink(
      join(worktreeRoot, 'node_modules'),
      join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    linked = true
    const tsconfig = join(fixturePackage, 'tsconfig.json')
    const tsc = join(worktreeRoot, 'node_modules', 'typescript', 'bin', 'tsc')
    try {
      execFileSync(process.execPath, [tsc, '-p', tsconfig], {
        cwd: fixturePackage,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      const failure = error as { readonly stdout?: unknown; readonly stderr?: unknown }
      throw new Error(
        `isolated contracts compile failed: ${String(failure.stdout ?? '')} ${String(failure.stderr ?? '')}`,
      )
    }
    const tsconfigUnchanged =
      (await readFile(tsconfig, 'utf8')) ===
      (await readFile(join(packageDir, 'tsconfig.json'), 'utf8'))
    const emittedEntry = await readFile(join(fixturePackage, 'lib', 'index.js'), 'utf8')
      .then(() => true)
      .catch(() => false)
    const emittedDeclarations = await readFile(
      join(fixturePackage, 'lib', 'execution', 'contracts.d.ts'),
      'utf8',
    )
      .then((text) => text.includes('ExecutionReservation'))
      .then(async (includes) =>
        includes
          ? (
              await readFile(join(fixturePackage, 'lib', 'execution', 'contracts.d.ts'), 'utf8')
            ).includes('ChangeLeadAssignment')
          : false,
      )
      .catch(() => false)
    const module = (await import(
      `${pathToFileURL(join(fixturePackage, 'lib', 'index.js')).href}?probe=${String(Date.now())}`
    )) as { loaded: IsolatedContractsResult['loaded'] }
    return {
      tsconfigUnchanged,
      emittedEntry,
      emittedDeclarations,
      loaded: module.loaded,
      cleanup: async () => {
        if (linked) {
          await unlink(join(root, 'node_modules')).catch(() => undefined)
          linked = false
        }
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
      },
    }
  } catch (error) {
    if (linked) await unlink(join(root, 'node_modules')).catch(() => undefined)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    throw error
  }
}
