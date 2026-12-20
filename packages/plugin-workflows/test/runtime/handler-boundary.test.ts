import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'

const HANDLERS_DIR = resolve(fileURLToPath(new URL('../../src/host/handlers', import.meta.url)))
const HOST_INDEX = resolve(fileURLToPath(new URL('../../src/host/index.ts', import.meta.url)))

const REQUIRED_HANDLER_MODULES = ['close-state.ts', 'tool-result.ts', 'worker-payload.ts'] as const
const ALLOWED_PURE_BUILTINS = new Set([
  'node:buffer',
  'node:crypto',
  'node:path',
  'node:url',
  'node:util',
])
const FORBIDDEN_PATTERNS = [
  /(?:^|\/|:)(?:fs|fs\/[^/]+)(?:\.js)?$/u,
  /(?:^|\/|:)child[-_]?process/u,
  /(?:^|\/)admission-lock/u,
  /(?:^|\/)git(?:\.js)?$/u,
  /(?:^|\/)runs(?:-store)?(?:\.js)?$/u,
  /(?:^|\/)evidence(?:\.js)?$/u,
  /(?:^|\/)review(?:[-/]|\.js$)/u,
  /(?:^|\/)approval-store/u,
  /(?:^|\/)parity(?:\.js)?$/u,
  /(?:^|\/)execution\//u,
  /(?:^|\/)lane-roots(?:\.js)?$/u,
  /(?:^|\/)merge-authorization/u,
  /(?:^|\/|:)worker_threads/u,
] as const

interface ModuleReference {
  readonly specifier: string
  readonly line: number
}

function collectHandlerSources(directory: string): string[] {
  const files: string[] = []
  const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )
  for (const entry of entries) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...collectHandlerSources(path))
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
  const location = `${relative(HANDLERS_DIR, importer).split(sep).join('/')}:${line}`
  if (FORBIDDEN_PATTERNS.some((pattern) => pattern.test(specifier))) {
    return `${location} imports forbidden work module '${specifier}'`
  }
  if (specifier.startsWith('node:')) {
    if (!ALLOWED_PURE_BUILTINS.has(specifier)) {
      return `${location} imports non-pure builtin '${specifier}'`
    }
    return undefined
  }
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return `${location} imports external module '${specifier}'`
  }
  const target = resolve(dirname(importer), specifier)
  const sourceTarget = specifier.endsWith('.js') ? `${target.slice(0, -3)}.ts` : target
  if (!sourceTarget.startsWith(`${HANDLERS_DIR}${sep}`)) {
    return `${location} imports outside handlers: '${specifier}'`
  }
  if (!existsSync(sourceTarget) || !statSync(sourceTarget).isFile()) {
    return `${location} imports unresolved handler-local module '${specifier}'`
  }
  return undefined
}

describe('host handler import boundary', () => {
  it('keeps extracted handler modules free of filesystem, Git, admission, storage, verification and review modules', () => {
    const files = collectHandlerSources(HANDLERS_DIR)
    const names = files.map((file) => relative(HANDLERS_DIR, file).split(sep).join('/'))
    for (const required of REQUIRED_HANDLER_MODULES) expect(names).toContain(required)
    const violations: string[] = []
    for (const file of files) {
      for (const reference of moduleReferences(readFileSync(file, 'utf8'), file)) {
        const violation = boundaryViolation(file, reference)
        if (violation !== undefined) violations.push(violation)
      }
    }
    expect(violations).toEqual([])
  })

  it('wires the extracted handler modules into the live host index', () => {
    const source = readFileSync(HOST_INDEX, 'utf8')
    for (const moduleName of ['close-state.js', 'tool-result.js', 'worker-payload.js']) {
      expect(source).toContain(`'./handlers/${moduleName}'`)
    }
  })

  it('detects filesystem, Git, admission, storage, verification, review and external handler imports', () => {
    const importer = resolve(HANDLERS_DIR, 'sample.ts')
    const source = [
      "import { readFile } from 'node:fs/promises'",
      "import { execFile } from 'node:child_process'",
      "import { acquireFileLock } from '../admission-lock.js'",
      "import { defaultGit } from '../git.js'",
      "import { writeRun } from '../runs.js'",
      "import { verifyEvidence } from '../evidence.js'",
      "import { reviewDigest } from '../review.js'",
      "import { executionService } from '../execution/manager.js'",
      "import { reserveLaneRoot } from '../lane-roots.js'",
      "import { runManagedBaseUpdate } from '../merge-authorization.js'",
      "import { HandlerLatencyRecorder } from '../runtime/spans.js'",
      "import { z } from 'zod'",
      'const computed = import(specifier)',
    ].join('\n')
    const violations = moduleReferences(source, importer)
      .map((reference) => boundaryViolation(importer, reference))
      .filter((violation): violation is string => violation !== undefined)
    expect(violations).toEqual([
      "sample.ts:1 imports forbidden work module 'node:fs/promises'",
      "sample.ts:2 imports forbidden work module 'node:child_process'",
      "sample.ts:3 imports forbidden work module '../admission-lock.js'",
      "sample.ts:4 imports forbidden work module '../git.js'",
      "sample.ts:5 imports forbidden work module '../runs.js'",
      "sample.ts:6 imports forbidden work module '../evidence.js'",
      "sample.ts:7 imports forbidden work module '../review.js'",
      "sample.ts:8 imports forbidden work module '../execution/manager.js'",
      "sample.ts:9 imports forbidden work module '../lane-roots.js'",
      "sample.ts:10 imports forbidden work module '../merge-authorization.js'",
      "sample.ts:11 imports outside handlers: '../runtime/spans.js'",
      "sample.ts:12 imports external module 'zod'",
      "sample.ts:13 imports external module '<computed>'",
    ])
  })
})
