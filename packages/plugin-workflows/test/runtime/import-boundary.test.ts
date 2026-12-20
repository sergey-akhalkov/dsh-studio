import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'

const RUNTIME_DIR = resolve(fileURLToPath(new URL('../../src/host/runtime', import.meta.url)))
const WORKER_ENTRY = resolve(RUNTIME_DIR, 'worker-entry.ts')

// The heavy worker is the one deliberate boundary that may load pure host
// kernels (recovery, adoption verification, trigger evaluation, Git/digest,
// evidence and review input preparation). Host handlers, the plugin index,
// tools, registries, run/host storage and authority modules stay forbidden.
const WORKER_PURE_HOST_IMPORTS = new Set([
  '../execution/recovery.js',
  '../adoption.js',
  '../triggers.js',
  '../git.js',
  '../evidence.js',
  '../review-snapshot.js',
  '../review/reviewer-efficiency.js',
  '../review/preparation.js',
  '../review/snapshot-cache.js',
])

// The live protected-action integration module owns the Host-side two-phase
// guard; ProtectedExecutionHost itself stays outside runtime and is pointed at
// the same runtime leases/projections.
const INTEGRATION_PROTECTED = resolve(RUNTIME_DIR, 'integration-protected.ts')
const INTEGRATION_PROTECTED_HOST_IMPORTS = new Set(['../protected-execution-host.js'])

const REQUIRED_RUNTIME_MODULES = [
  'contracts.ts',
  'scheduler.ts',
  'journal.ts',
  'leases.ts',
  'event-intake.ts',
  'projections.ts',
  'singleflight.ts',
  'coordinator.ts',
  'host-bridge.ts',
  'worker-runtime.ts',
  'worker-entry.ts',
  'owner-intake.ts',
  'projection-exchange.ts',
  'shadow.ts',
  'execution-metrics.ts',
  'run-acceleration.ts',
  'verified-history.ts',
  'integration-worker.ts',
] as const

interface ModuleReference {
  readonly specifier: string
  readonly line: number
}

function collectRuntimeSources(directory: string): string[] {
  const files: string[] = []
  const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )
  for (const entry of entries) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...collectRuntimeSources(path))
    else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(path)
  }
  return files
}

function moduleReferences(sourceText: string, fileName: string): ModuleReference[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const references: ModuleReference[] = []
  const record = (node: ts.Node, specifier: string): void => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    references.push({ specifier, line: line + 1 })
  }
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, node.moduleSpecifier.text)
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      record(node.moduleReference.expression, node.moduleReference.expression.text)
    } else if (ts.isCallExpression(node)) {
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (isImport || isRequire) {
        const argument = node.arguments[0]
        if (argument !== undefined && ts.isStringLiteralLike(argument)) {
          record(argument, argument.text)
        } else {
          record(node, '<computed>')
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return references
}

function boundaryViolation(importer: string, reference: ModuleReference): string | undefined {
  const { specifier, line } = reference
  const location = `${relative(RUNTIME_DIR, importer).split(sep).join('/')}:${line}`
  if (isBuiltin(specifier)) return undefined
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return `${location} imports non-builtin module '${specifier}'`
  }
  const target = resolve(dirname(importer), specifier)
  const sourceTarget = specifier.endsWith('.js') ? `${target.slice(0, -3)}.ts` : target
  if (importer === WORKER_ENTRY && WORKER_PURE_HOST_IMPORTS.has(specifier)) {
    if (!existsSync(sourceTarget) || !statSync(sourceTarget).isFile()) {
      return `${location} imports unresolved pure host module '${specifier}'`
    }
    return undefined
  }
  if (importer === INTEGRATION_PROTECTED && INTEGRATION_PROTECTED_HOST_IMPORTS.has(specifier)) {
    if (!existsSync(sourceTarget) || !statSync(sourceTarget).isFile()) {
      return `${location} imports unresolved protected-host module '${specifier}'`
    }
    return undefined
  }
  if (!sourceTarget.startsWith(`${RUNTIME_DIR}${sep}`)) {
    return `${location} imports outside runtime: '${specifier}'`
  }
  if (!existsSync(sourceTarget) || !statSync(sourceTarget).isFile()) {
    return `${location} imports unresolved runtime-local module '${specifier}'`
  }
  return undefined
}

describe('runtime import boundary', () => {
  it('keeps runtime sources on Node builtins and runtime-local modules, except pure worker-entry host kernels', () => {
    const files = collectRuntimeSources(RUNTIME_DIR)
    const names = files.map((file) => relative(RUNTIME_DIR, file).split(sep).join('/'))
    for (const required of REQUIRED_RUNTIME_MODULES) expect(names).toContain(required)
    const violations: string[] = []
    for (const file of files) {
      for (const reference of moduleReferences(readFileSync(file, 'utf8'), file)) {
        const violation = boundaryViolation(file, reference)
        if (violation !== undefined) violations.push(violation)
      }
    }
    expect(violations).toEqual([])
  })

  it('detects host-internal, external-package, escaping, and computed imports', () => {
    const importer = resolve(RUNTIME_DIR, 'sample.ts')
    const source = [
      "import { join } from 'node:path'",
      "import { RuntimeScheduler } from './scheduler.js'",
      "import { handler } from '../tools.js'",
      "export { registry } from '../registry.js'",
      "const index = import('../index.js')",
      "const external = require('yaml')",
      'const computed = import(specifier)',
    ].join('\n')
    const violations = moduleReferences(source, importer)
      .map((reference) => boundaryViolation(importer, reference))
      .filter((violation): violation is string => violation !== undefined)
    expect(violations).toEqual([
      "sample.ts:3 imports outside runtime: '../tools.js'",
      "sample.ts:4 imports outside runtime: '../registry.js'",
      "sample.ts:5 imports outside runtime: '../index.js'",
      "sample.ts:6 imports non-builtin module 'yaml'",
      "sample.ts:7 imports non-builtin module '<computed>'",
    ])
  })

  it('lets worker-entry load only pure heavy-task host modules and refuses handlers, registries, storage and authority', () => {
    const workerSource = [
      "import { recoverExecution } from '../execution/recovery.js'",
      "import { worktreeDigest } from '../git.js'",
      "import { open } from './journal.js'",
      "const adoption = import('../adoption.js')",
      "import { handler } from '../index.js'",
      "import { tool } from '../tools.js'",
      "import { registry } from '../execution/registry.js'",
      "import { writeRun } from '../runs.js'",
      "import { HostAuth } from '../host-auth.js'",
      "import { approve } from '../approval-store.js'",
      "import { authorizeMerge } from '../merge-authorization.js'",
      "import { issueAdoptionReceipt } from '../receipts.js'",
      "const dynamic = import('../execution/manager.js')",
      'const computed = import(specifier)',
    ].join('\n')
    const violations = moduleReferences(workerSource, WORKER_ENTRY)
      .map((reference) => boundaryViolation(WORKER_ENTRY, reference))
      .filter((violation): violation is string => violation !== undefined)
    expect(violations).toEqual([
      "worker-entry.ts:5 imports outside runtime: '../index.js'",
      "worker-entry.ts:6 imports outside runtime: '../tools.js'",
      "worker-entry.ts:7 imports outside runtime: '../execution/registry.js'",
      "worker-entry.ts:8 imports outside runtime: '../runs.js'",
      "worker-entry.ts:9 imports outside runtime: '../host-auth.js'",
      "worker-entry.ts:10 imports outside runtime: '../approval-store.js'",
      "worker-entry.ts:11 imports outside runtime: '../merge-authorization.js'",
      "worker-entry.ts:12 imports outside runtime: '../receipts.js'",
      "worker-entry.ts:13 imports outside runtime: '../execution/manager.js'",
      "worker-entry.ts:14 imports non-builtin module '<computed>'",
    ])
  })

  it('imports worker-entry safely outside a worker thread', () => {
    const entry = pathToFileURL(resolve(RUNTIME_DIR, 'worker-entry.ts')).href
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `await import(${JSON.stringify(entry)}); process.stdout.write('ok')`,
      ],
      { cwd: RUNTIME_DIR, encoding: 'utf8', timeout: 30_000 },
    )
    expect(result.error).toBeUndefined()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('ok')
  })
})
