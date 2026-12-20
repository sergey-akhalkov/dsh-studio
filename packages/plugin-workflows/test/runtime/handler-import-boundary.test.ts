import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'

const HANDLERS_DIR = resolve(fileURLToPath(new URL('../../src/host/handlers', import.meta.url)))
const PURE_BUILTINS = new Set(['node:crypto', 'node:path'])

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
  if (isBuiltin(specifier)) {
    if (PURE_BUILTINS.has(specifier)) return undefined
    return `${location} imports forbidden filesystem/process builtin '${specifier}'`
  }
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return `${location} imports non-builtin module '${specifier}'`
  }
  const target = resolve(dirname(importer), specifier)
  const sourceTarget = specifier.endsWith('.js') ? `${target.slice(0, -3)}.ts` : target
  if (!sourceTarget.startsWith(`${HANDLERS_DIR}${sep}`)) {
    return `${location} imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '${specifier}'`
  }
  if (!existsSync(sourceTarget) || !statSync(sourceTarget).isFile()) {
    return `${location} imports unresolved handler module '${specifier}'`
  }
  return undefined
}

describe('host handler import boundary', () => {
  it('keeps extracted handler modules free of filesystem, Git, admission, storage, verification and review-preparation imports', () => {
    const files = collectHandlerSources(HANDLERS_DIR)
    const names = files.map((file) => relative(HANDLERS_DIR, file).split(sep).join('/'))
    for (const required of [
      'tool-result.ts',
      'close-state.ts',
      'worker-payload.ts',
      'guard-keys.ts',
    ]) {
      expect(names).toContain(required)
    }
    const violations: string[] = []
    for (const file of files) {
      for (const reference of moduleReferences(readFileSync(file, 'utf8'), file)) {
        const violation = boundaryViolation(file, reference)
        if (violation !== undefined) violations.push(violation)
      }
    }
    expect(violations).toEqual([])
  })

  it('detects fs, Git, admission, storage, verification and review-preparation imports', () => {
    const importer = resolve(HANDLERS_DIR, 'sample.ts')
    const source = [
      "import { readFile } from 'node:fs/promises'",
      "import { spawnSync } from 'node:child_process'",
      "import { defaultGit } from '../git.js'",
      "import { acquireFileLock } from '../admission-lock.js'",
      "import { writeRun } from '../runs.js'",
      "import { verifyEvidence } from '../evidence.js'",
      "import { prepareReviewInputs } from '../review/preparation.js'",
      "export { journal } from '../journal.js'",
      "const index = import('../index.js')",
      "const external = require('yaml')",
      'const computed = import(specifier)',
    ].join('\n')
    const violations = moduleReferences(source, importer)
      .map((reference) => boundaryViolation(importer, reference))
      .filter((violation): violation is string => violation !== undefined)
    expect(violations).toEqual([
      "sample.ts:1 imports forbidden filesystem/process builtin 'node:fs/promises'",
      "sample.ts:2 imports forbidden filesystem/process builtin 'node:child_process'",
      "sample.ts:3 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../git.js'",
      "sample.ts:4 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../admission-lock.js'",
      "sample.ts:5 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../runs.js'",
      "sample.ts:6 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../evidence.js'",
      "sample.ts:7 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../review/preparation.js'",
      "sample.ts:8 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../journal.js'",
      "sample.ts:9 imports outside handlers (filesystem/Git/admission/storage/verification/review-preparation forbidden): '../index.js'",
      "sample.ts:10 imports non-builtin module 'yaml'",
      "sample.ts:11 imports non-builtin module '<computed>'",
    ])
  })
})
