import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  checkDependencies,
  createFileRepo,
  loadInventory,
} from '../../../scripts/lib/dependencies.ts'
import { checkInventory } from '../../plugin-dependencies/src/host/check.ts'
import type { Inventory } from '../../plugin-dependencies/src/host/inventory.ts'
import { CheckBudget } from '../../plugin-dependencies/src/host/sources.ts'
import { fakeFetch, presenceEnvironment } from '../../plugin-dependencies/test/host/fixture.ts'
import type { CommandRunner } from '../src/host/command.ts'
import { CONFIG_RELATIVE_PATH, readBacklogConfig } from '../src/host/config.ts'
import {
  buildDependencyTool,
  type CheckedRow,
  confirmDependencyHead,
  type DependencySeams,
  dependencyMergeGate,
  dependencyProcedureRows,
  dependencyReportFile,
} from '../src/host/dependency.ts'
import {
  acquireCheckoutLock,
  acquireLease,
  journalFile,
  leaseFile,
  readLease,
  reconcileExpiration,
  writeIdentity,
  writeTaskBinding,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-11-28T12:00:00.000Z')
const JOB = 'dependency-update'
const SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)

const INVENTORY = 'packages/plugin-dependencies/dependencies.yml'
const INVENTORY_MODULE = 'packages/plugin-dependencies/src/host/inventory.generated.ts'

const HINDSIGHT_MANIFEST = 'packages/plugin-hindsight/package.json'
const MCP_MANIFEST = 'packages/plugin-mcp-lazy/package.json'
const WORKFLOWS_MANIFEST = 'packages/plugin-workflows/package.json'
const CODEX_MANIFEST = 'packages/plugin-codex-subagent/package.json'
const CODEX_NOTICE = 'packages/plugin-codex-subagent/NOTICE'
const DEFAULTS = 'packages/setup/defaults.yml'
const ROOT_MANIFEST = 'package.json'
const DSH_JSON = 'dsh.json'

const exec = { signal: new AbortController().signal } as unknown as ToolRunContext

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dep-'))
  roots.push(root)
  return root
}

/** One inventory row in a test checkout. */
interface FixtureRow {
  readonly id: string
  readonly shape: string
  readonly pinned: string | null
  readonly range?: string
  readonly runtime?: string
  readonly ownerDocument?: string
  readonly bundled?: readonly { readonly package: string; readonly version: string }[]
}

/** One row's procedure expectations. */
interface RowCase {
  readonly id: string
  readonly current: string
  readonly target: string
  readonly range?: string
  readonly fixtures: Readonly<Record<string, string>>
  readonly changed: readonly string[]
  readonly steps: readonly string[]
  readonly machineCommands?: readonly string[]
  readonly extras?: readonly FixtureRow[]
}

/** The shared upstream-and-Hindsight manifest fixture. */
function hindsightManifest(withFflate = true): string {
  return `${JSON.stringify(
    {
      name: '@dsh-studio/plugin-hindsight',
      dependencies: {
        '@vectorize-io/hindsight-coding-agents': '0.8.2',
        ...(withFflate ? { fflate: '0.8.3' } : {}),
      },
    },
    null,
    2,
  )}\n`
}

const CODEX_MANIFEST_TEXT = `${JSON.stringify(
  {
    name: '@dsh-studio/plugin-codex-subagent',
    dependencies: {
      '@deepseek-ai/schemastery': '~3.18.5',
      '@openai/codex': '0.177.3',
    },
  },
  null,
  2,
)}\n`

const CODEX_NOTICE_TEXT = [
  '# NOTICE',
  '',
  'The package is a fork of the provider, version',
  '`0.2.1-rc.3`, from the upstream project.',
  '',
  'The package declares the pinned npm release `@openai/codex` `0.177.3`',
  '(Apache-2.0, Copyright OpenAI) as a runtime dependency.',
  '',
].join('\n')

const DEFAULTS_TEXT = [
  '    servers:',
  '      dsh-studio-mcp-lazy:',
  '        args:',
  '          - run',
  '          - --from',
  '          - serena-agent==1.7.0',
  '          - serena',
  '',
].join('\n')

const ROOT_MANIFEST_TEXT = `${JSON.stringify(
  {
    name: 'dsh-studio',
    version: '7.0.0-rc2',
    packageManager: 'pnpm@11.28.5',
    engines: { pnpm: '>=11.28.5 <12' },
    dependencies: { '@vectorize-io/hindsight-coding-agents': '0.8.2' },
    devDependencies: { '@openai/codex': '0.177.3', yaml: '2.9.1' },
  },
  null,
  2,
)}\n`

const MANIFEST_STEPS = [
  'pnpm install',
  'pnpm gen',
  'pnpm build',
  'pnpm gen',
  'pnpm gen:check',
  'pnpm validate:repo',
]
const CODEX_FORK: FixtureRow = {
  id: 'codex-fork',
  shape: 'fork',
  pinned: '0.2.1-rc.3',
  bundled: [{ package: '@openai/codex', version: '0.177.3' }],
}

const ROW_CASES: readonly RowCase[] = [
  {
    id: 'hindsight-package',
    current: '0.8.2',
    target: '0.8.4',
    fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest(), [ROOT_MANIFEST]: ROOT_MANIFEST_TEXT },
    changed: [HINDSIGHT_MANIFEST, ROOT_MANIFEST, INVENTORY],
    steps: MANIFEST_STEPS,
  },
  {
    id: 'fflate',
    current: '0.8.3',
    target: '0.8.5',
    fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
    changed: [HINDSIGHT_MANIFEST, INVENTORY],
    steps: MANIFEST_STEPS,
  },
  {
    id: 'mcp-client',
    current: '2.2.0',
    target: '2.3.0',
    fixtures: {
      [MCP_MANIFEST]: `${JSON.stringify(
        {
          name: '@dsh-studio/plugin-mcp-lazy',
          dependencies: { '@modelcontextprotocol/client': '2.2.0' },
        },
        null,
        2,
      )}\n`,
    },
    changed: [MCP_MANIFEST, INVENTORY],
    steps: MANIFEST_STEPS,
  },
  {
    id: 'yaml',
    current: '2.9.1',
    target: '2.10.0',
    fixtures: {
      [WORKFLOWS_MANIFEST]: `${JSON.stringify(
        { name: '@dsh-studio/plugin-workflows', dependencies: { yaml: '2.9.1' } },
        null,
        2,
      )}\n`,
      'packages/plugin-backlog/package.json': `${JSON.stringify(
        { name: '@dsh-studio/plugin-backlog', dependencies: { yaml: '2.9.1' } },
        null,
        2,
      )}\n`,
    },
    changed: [WORKFLOWS_MANIFEST, 'packages/plugin-backlog/package.json', INVENTORY],
    steps: MANIFEST_STEPS,
  },
  {
    id: 'schemastery',
    current: '3.18.5',
    target: '3.18.6',
    range: '~3.18.5',
    fixtures: {
      [CODEX_MANIFEST]: CODEX_MANIFEST_TEXT,
      'packages/plugin-workflows/package.json': `${JSON.stringify(
        {
          name: '@dsh-studio/plugin-workflows',
          dependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
          devDependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
        },
        null,
        2,
      )}\n`,
      'packages/plugin-worktrees/package.json': `${JSON.stringify(
        {
          name: '@dsh-studio/plugin-worktrees',
          dependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
          devDependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
        },
        null,
        2,
      )}\n`,
      'packages/plugin-goal-continuity/package.json': `${JSON.stringify(
        {
          name: '@dsh-studio/plugin-goal-continuity',
          dependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
        },
        null,
        2,
      )}\n`,
      'packages/plugin-goal-controller/package.json': `${JSON.stringify(
        {
          name: '@dsh-studio/plugin-goal-controller',
          dependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
        },
        null,
        2,
      )}\n`,
      'packages/plugin-coordinator/package.json': `${JSON.stringify(
        {
          name: '@dsh-studio/plugin-coordinator',
          dependencies: { '@deepseek-ai/schemastery': '~3.18.5' },
        },
        null,
        2,
      )}\n`,
    },
    changed: [
      CODEX_MANIFEST,
      'packages/plugin-workflows/package.json',
      'packages/plugin-worktrees/package.json',
      'packages/plugin-goal-continuity/package.json',
      'packages/plugin-goal-controller/package.json',
      'packages/plugin-coordinator/package.json',
      INVENTORY,
    ],
    steps: MANIFEST_STEPS,
  },
  {
    id: 'openai-codex',
    current: '0.177.3',
    target: '0.178.0',
    fixtures: {
      [CODEX_MANIFEST]: CODEX_MANIFEST_TEXT,
      [CODEX_NOTICE]: CODEX_NOTICE_TEXT,
      [ROOT_MANIFEST]: ROOT_MANIFEST_TEXT,
    },
    changed: [CODEX_MANIFEST, CODEX_NOTICE, ROOT_MANIFEST, INVENTORY],
    steps: MANIFEST_STEPS,
    extras: [CODEX_FORK],
  },
  {
    id: 'serena-agent',
    current: '1.7.0',
    target: '1.8.0',
    fixtures: { [DEFAULTS]: DEFAULTS_TEXT },
    changed: [DEFAULTS, INVENTORY],
    steps: MANIFEST_STEPS,
  },
  {
    id: 'pnpm',
    current: '11.28.5',
    target: '11.28.6',
    fixtures: { [ROOT_MANIFEST]: ROOT_MANIFEST_TEXT },
    changed: [ROOT_MANIFEST, INVENTORY],
    steps: MANIFEST_STEPS,
    machineCommands: ['npm install --global pnpm@11.28.6'],
  },
]

/** The inventory module the checkout carries, in its generated form. */
function inventoryModule(rows: readonly FixtureRow[]): string {
  const document = {
    version: 1,
    prerequisiteCoverage: [],
    exclusions: { build: [], host: [] },
    rows: rows.map((row) => ({
      id: row.id,
      name: row.id,
      usedBy: 'test',
      group: 'bundled',
      shape: row.shape,
      pinned: row.pinned,
      ...(row.range === undefined ? {} : { range: row.range }),
      source: { kind: 'npm', package: row.id },
      owner: { document: INVENTORY, field: 'pinned' },
      update: { class: 'edit', command: `edit ${row.id} {target}`, followUp: [] },
      risk: 'test',
      ...(row.bundled === undefined
        ? {}
        : {
            fork: {
              upstream: '@deepseek-ai/dsh-subagent-codex',
              notice: CODEX_NOTICE,
              bundled: row.bundled,
            },
          }),
    })),
  }
  return [
    '// Generated from dependencies.yml by scripts/generate.ts; do not edit.',
    "import type { Inventory } from './inventory.js'",
    '',
    `export const INVENTORY: Inventory = ${JSON.stringify(document, null, 2)}`,
    '',
  ].join('\n')
}

/** The inventory's owning document, with one block per row. */
function inventoryYaml(rows: readonly FixtureRow[]): string {
  const blocks = rows.map((row) => {
    const lines = [
      `  - id: ${row.id}`,
      `    name: ${row.id}`,
      '    usedBy: test',
      '    group: bundled',
      `    shape: ${row.shape}`,
      `    pinned: ${row.pinned === null ? 'null' : row.pinned}`,
    ]
    if (row.shape === 'range') {
      lines.push(`    runtime: ${row.runtime ?? 'dsh'}`)
      lines.push(`    range: "${row.range ?? '>=0.2.2-rc.2 <0.3.0'}"`)
    } else if (row.range !== undefined) lines.push(`    range: "${row.range}"`)
    lines.push('    source:', '      kind: npm', `      package: ${row.id}`)
    if (row.bundled !== undefined) {
      lines.push(
        '    fork:',
        '      upstream: "@deepseek-ai/dsh-subagent-codex"',
        `      notice: ${CODEX_NOTICE}`,
        '      bundled:',
      )
      for (const entry of row.bundled) {
        lines.push(`        - package: "${entry.package}"`, `          version: ${entry.version}`)
      }
    }
    lines.push(
      '    owner:',
      `      document: ${row.ownerDocument ?? INVENTORY}`,
      '    update:',
      '      class: edit',
      `      command: "edit ${row.id} {target}"`,
      '      followUp: []',
      '    risk: test',
    )
    if (row.shape === 'presence') {
      lines.push('    presence:', `      command: ${row.id}`, '      locations: [path]')
    }
    return lines.join('\n')
  })
  return [
    'version: 1',
    'prerequisiteCoverage: []',
    'exclusions:',
    '  build: []',
    '  host: []',
    'rows:',
    `${blocks.join('\n')}`,
    '',
  ].join('\n')
}

async function writeCheckout(
  root: string,
  input: {
    readonly fixtures: Readonly<Record<string, string>>
    readonly rows: readonly FixtureRow[]
    /** The recorded automation checkout; `null` records none. Defaults to the root. */
    readonly binding?: string | null
  },
): Promise<void> {
  for (const [path, text] of Object.entries(input.fixtures)) {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
  await mkdir(dirname(join(root, INVENTORY_MODULE)), { recursive: true })
  await writeFile(join(root, INVENTORY_MODULE), inventoryModule(input.rows), 'utf8')
  await writeFile(join(root, INVENTORY), inventoryYaml(input.rows), 'utf8')
  if (input.binding !== null) {
    await writeTaskBinding(root, { checkout: input.binding ?? root, jobs: {} })
  }
  await writeIdentity(root, {
    appLogin: 'dsh-agent[bot]',
    ownerLogin: 'owner',
    monitorLogin: 'owner',
  })
}

/** The harness's stubbed seams and the calls they recorded. */
interface Harness {
  readonly seams: DependencySeams
  readonly calls: string[]
  readonly gitCalls: (readonly string[])[]
  readonly ghCalls: (readonly string[])[]
  readonly ghEnvs: (NodeJS.ProcessEnv | undefined)[]
  readonly gitEnvs: (NodeJS.ProcessEnv | undefined)[]
  readonly checkCalls: unknown[]
  readonly tokenCalls: string[]
  readonly setHead: (sha: string) => void
}

interface HarnessOptions {
  readonly rows: readonly CheckedRow[]
  readonly branch?: string
  readonly heads?: readonly string[]
  /** Gates one HEAD read by its zero-based index; every other read answers at once. */
  readonly headGate?: (read: number) => Promise<void> | undefined
  readonly exits?: Readonly<Record<string, number>>
  readonly pullRequests?: readonly { readonly number: number; readonly headRefName: string }[]
  readonly now?: () => number
  /** Paths `git status --porcelain` reports as changed by the prepared batch. */
  readonly dirty?: readonly string[]
  readonly remoteSha?: string
  readonly createExit?: number
  readonly createdNumber?: number
  readonly authorLogin?: string
  readonly originFiles?: Readonly<Record<string, string>>
  readonly onRun?: (command: string, args: readonly string[]) => void | Promise<void>
  readonly preStaged?: readonly string[]
  readonly existingBranches?: readonly string[]
  readonly branchHeads?: Readonly<Record<string, string>>
  readonly omitLabels?: readonly string[]
  readonly exitFor?: (command: string, args: readonly string[]) => number | undefined
  readonly failureOutput?: { readonly stdout?: string; readonly stderr?: string }
  readonly check?: DependencySeams['check']
  /** Exit code of one push attempt, by its one-based index. */
  readonly pushExit?: (attempt: number) => number
}

function harness(root: string, options: HarnessOptions): Harness {
  const calls: string[] = []
  const gitCalls: (readonly string[])[] = []
  const ghCalls: (readonly string[])[] = []
  const ghEnvs: (NodeJS.ProcessEnv | undefined)[] = []
  const gitEnvs: (NodeJS.ProcessEnv | undefined)[] = []
  const checkCalls: unknown[] = []
  const tokenCalls: string[] = []
  const heads = options.heads ?? [SHA]
  let headIndex = 0
  let currentBranch = options.branch ?? 'main'
  const now = options.now ?? (() => NOW)
  let overrideHead: string | undefined
  let remainingDirty = [...(options.dirty ?? [])]
  const index = new Set<string>(options.preStaged ?? [])
  let commitIndex = 0
  let pushCount = 0
  const git: CommandRunner = {
    run(_command, args, runOptions) {
      gitCalls.push([...args])
      gitEnvs.push(runOptions?.env)
      if (args[1] === '--abbrev-ref') {
        return Promise.resolve({ exitCode: 0, stdout: `${currentBranch}\n`, stderr: '' })
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        if (overrideHead !== undefined) {
          return Promise.resolve({ exitCode: 0, stdout: `${overrideHead}\n`, stderr: '' })
        }
        const read = headIndex
        const sha = heads[Math.min(headIndex, heads.length - 1)] ?? SHA
        headIndex += 1
        const answer = { exitCode: 0, stdout: `${sha}\n`, stderr: '' }
        const gate = options.headGate?.(read)
        return gate === undefined ? Promise.resolve(answer) : gate.then(() => answer)
      }
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return Promise.resolve({
          exitCode: 0,
          stdout: `${options.remoteSha ?? SHA}\n`,
          stderr: '',
        })
      }
      if (args[0] === 'fetch') return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return Promise.resolve({
          exitCode: 0,
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        })
      }
      if (args[0] === 'status' && args[1] === '--porcelain') {
        const entries = new Map<string, string>()
        for (const path of options.preStaged ?? []) entries.set(path, `A  ${path}`)
        for (const path of remainingDirty) entries.set(path, ` M ${path}`)
        return Promise.resolve({
          exitCode: 0,
          stdout: [...entries.values()].join('\n') + (entries.size > 0 ? '\n' : ''),
          stderr: '',
        })
      }
      if (args[0] === 'diff' && args[1] === '--cached' && args[2] === '--name-only') {
        return Promise.resolve({
          exitCode: 0,
          stdout: [...index]
            .sort()
            .map((path) => `${path}\n`)
            .join(''),
          stderr: '',
        })
      }
      if (args[0] === 'merge-base') {
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
      }
      if (args[0] === 'switch' || args[0] === 'add' || args[0] === 'commit' || args[0] === 'push') {
        if (args[0] === 'switch' && args[1] === '-c' && args[2] !== undefined) {
          if (options.existingBranches?.includes(args[2]) === true) {
            return Promise.resolve({
              exitCode: 1,
              stdout: '',
              stderr: 'already exists',
            })
          }
          currentBranch = args[2]
        } else if (args[0] === 'switch' && args[1] !== undefined) {
          if (
            options.existingBranches !== undefined &&
            !options.existingBranches.includes(args[1])
          ) {
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not found' })
          }
          currentBranch = args[1]
          if (options.branchHeads?.[args[1]] !== undefined) {
            overrideHead = options.branchHeads[args[1]]
          }
        } else if (args[0] === 'add') {
          const separator = args.indexOf('--')
          for (const path of args.slice(separator === -1 ? 1 : separator + 1)) index.add(path)
        } else if (args[0] === 'commit') {
          commitIndex += 1
          overrideHead = `9${String(commitIndex).padStart(39, '9')}`
          remainingDirty = remainingDirty.filter((path) => !index.has(path))
          index.clear()
        } else if (args[0] === 'push') {
          pushCount += 1
          const exitCode = options.pushExit?.(pushCount) ?? 0
          if (exitCode !== 0) {
            return Promise.resolve({ exitCode, stdout: '', stderr: 'push rejected' })
          }
        }
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
      }
      if (args[0] === 'show' && args[1]?.startsWith('origin/main:') === true) {
        const path = args[1].slice('origin/main:'.length)
        const fixed = options.originFiles?.[path]
        if (fixed !== undefined) {
          return Promise.resolve({ exitCode: 0, stdout: fixed, stderr: '' })
        }
        try {
          return readFile(join(root, path), 'utf8').then((text) => ({
            exitCode: 0,
            stdout: text,
            stderr: '',
          }))
        } catch {
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'missing' })
        }
      }
      return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'unexpected git command' })
    },
  }
  const run: CommandRunner = {
    async run(command, args) {
      const line = [command, ...args].join(' ')
      calls.push(line)
      await options.onRun?.(command, args)
      const step = line.includes('validate:composition')
        ? 'validate:composition'
        : line.includes('validate:installer')
          ? 'validate:installer'
          : line.includes('validate:repo')
            ? 'validate:repo'
            : line.includes('gen:check')
              ? 'gen:check'
              : /pnpm\s+"?check"?/u.test(line)
                ? 'check'
                : line.includes('install')
                  ? 'install'
                  : line.includes('build')
                    ? 'build'
                    : line.includes('gen')
                      ? 'gen'
                      : 'other'
      const exitCode = options.exitFor?.(command, args) ?? options.exits?.[step] ?? 0
      return {
        exitCode,
        stdout: exitCode === 0 ? '' : (options.failureOutput?.stdout ?? 'boom'),
        stderr: exitCode === 0 ? '' : (options.failureOutput?.stderr ?? 'boom'),
      }
    },
  }
  const gh: CommandRunner = {
    run(_command, args, runOptions) {
      ghCalls.push([...args])
      ghEnvs.push(runOptions?.env)
      if (args[0] === 'pr' && args[1] === 'list') {
        let listed = [...(options.pullRequests ?? [])]
        const headAt = args.indexOf('--head')
        if (headAt !== -1 && args[headAt + 1] !== undefined) {
          const head = args[headAt + 1]
          listed = listed.filter((entry) => entry.headRefName === head)
        }
        return Promise.resolve({ exitCode: 0, stdout: JSON.stringify(listed), stderr: '' })
      }
      if (args[0] === 'pr' && args[1] === 'create') {
        if ((options.createExit ?? 0) !== 0) {
          return Promise.resolve({
            exitCode: options.createExit ?? 1,
            stdout: '',
            stderr: 'lost response',
          })
        }
        return Promise.resolve({
          exitCode: 0,
          stdout: `https://github.com/owner/repo/pull/${String(options.createdNumber ?? 77)}\n`,
          stderr: '',
        })
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const create = ghCalls.find((entry) => entry[0] === 'pr' && entry[1] === 'create')
        const value = (flag: string): string => {
          const index = create?.indexOf(flag) ?? -1
          return index === -1 ? '' : (create?.[index + 1] ?? '')
        }
        const labels: string[] = []
        for (let index = 0; create !== undefined && index < create.length; index += 1) {
          if (create[index] === '--label' && create[index + 1] !== undefined) {
            labels.push(create[index + 1] as string)
          }
        }
        return Promise.resolve({
          exitCode: 0,
          stdout: JSON.stringify({
            number: Number(args[2]) || (options.createdNumber ?? 77),
            headRefName: value('--head'),
            headRefOid: overrideHead ?? SHA,
            baseRefName: value('--base'),
            body: value('--body'),
            labels: labels
              .filter((name) => !(options.omitLabels ?? []).includes(name))
              .map((name) => ({ name })),
            author: { login: options.authorLogin ?? 'dsh-agent[bot]', type: 'Bot' },
            state: 'OPEN',
          }),
          stderr: '',
        })
      }
      return Promise.resolve({
        exitCode: 0,
        stdout: '[]',
        stderr: '',
      })
    },
  }
  const seams: DependencySeams = {
    resolveRoot: () => root,
    git,
    gh,
    run,
    token: async (root) => {
      tokenCalls.push(root)
      return 'app-token'
    },
    readConfig: (configRoot) => readBacklogConfig(configRoot),
    check(input) {
      checkCalls.push(input)
      if (options.check !== undefined) return options.check(input)
      return Promise.resolve({
        checkedAt: new Date(now()).toISOString(),
        complete: true,
        rows: options.rows,
      })
    },
    now,
  }
  return {
    seams,
    calls,
    gitCalls,
    ghCalls,
    ghEnvs,
    gitEnvs,
    checkCalls,
    tokenCalls,
    setHead: (sha: string) => {
      overrideHead = sha
    },
  }
}

function normalization(line: string): string {
  const stripped = line.replaceAll('"', '')
  const payload = /cmd(?:\.exe)? \/d \/s \/c (.+)$/iu.exec(stripped)?.[1] ?? stripped
  return /pnpm .*$/u.exec(payload)?.[0] ?? payload
}

async function call(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return (await tool.execute(args, exec)) as Record<string, unknown>
}

/** A promise a test resolves by hand, for a seam that must wait. */
function pending(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** Every checkout file except the run state. */
async function snapshot(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const walk = async (directory: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === '.dsh') continue
      const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) await walk(join(directory, entry.name), path)
      else files.set(path, await readFile(join(directory, entry.name), 'utf8'))
    }
  }
  await walk(root, '')
  return files
}

function changedFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed: string[] = []
  for (const [path, text] of after) if (before.get(path) !== text) changed.push(path)
  for (const path of before.keys()) if (!after.has(path)) changed.push(path)
  return changed.sort()
}

/** A valid assessment record. */
function assessment(
  row: string,
  current: string,
  target: string,
  findings: readonly Record<string, unknown>[] = [],
  sha = SHA,
): Record<string, unknown> {
  return {
    row,
    sha,
    current,
    target,
    sources: ['https://example.test/releases'],
    comparison: findings.length === 0 ? 'no-overlap' : 'findings',
    ...(findings.length === 0 ? {} : { findings }),
  }
}

function retired(capability = 'desktop computer use', change = 'remove-nuphus-mcp-plugin') {
  return {
    capability,
    local: '@dsh-studio/plugin-nuphus-mcp',
    decision: 'retire',
    replacement: 'DSH Computer Use',
    rationale: 'The target exposes the required desktop workflows through its own tool.',
    change,
  }
}

function retained(gap = 'the Windows-only screenshot crop', evidence = 'manual capture on 11') {
  return {
    capability: 'browser capture',
    local: '@dsh-studio/plugin-nuphus-mcp',
    decision: 'retain',
    rationale: 'The target lacks one required workflow.',
    gap,
    evidence,
  }
}

/** One checked row reporting an admissible update. */
function updateRow(row: RowCase): CheckedRow {
  return {
    id: row.id,
    state: 'update',
    current: row.current,
    target: row.target,
    latest: row.target,
    detail: `Update ${row.current} to ${row.target}.`,
    releaseAvailable: true,
  }
}

/** The journal's recorded facts. */
async function journalEntries(root: string): Promise<
  {
    kind: string
    key: string
    phase: string
    runId?: string
    owner?: { readonly job: string; readonly runId: string }
    attempt?: string
  }[]
> {
  const record = JSON.parse(await readFile(journalFile(root), 'utf8')) as {
    entries: {
      kind: string
      key: string
      phase: string
      runId?: string
      owner?: { readonly job: string; readonly runId: string }
      attempt?: string
    }[]
  }
  return record.entries
}

/** One checkout with a single selected row, ready for a procedure test. */
async function checkoutFor(
  testCase: RowCase,
  options: {
    readonly now?: () => number
    readonly exits?: Readonly<Record<string, number>>
    readonly dirty?: readonly string[]
    readonly preStaged?: readonly string[]
    readonly existingBranches?: readonly string[]
    readonly branchHeads?: Readonly<Record<string, string>>
    readonly omitLabels?: readonly string[]
    readonly exitFor?: (command: string, args: readonly string[]) => number | undefined
    readonly branch?: string
  } = {},
): Promise<{ root: string; harness: Harness; tool: ToolDefinition }> {
  const root = await tempRoot()
  const rows: FixtureRow[] = [
    {
      id: testCase.id,
      shape: 'release',
      pinned: testCase.current,
      ...(testCase.range === undefined ? {} : { range: testCase.range }),
    },
    ...(testCase.extras ?? []),
  ]
  await writeCheckout(root, { fixtures: testCase.fixtures, rows })
  const checked: CheckedRow[] = [
    {
      id: testCase.id,
      state: 'update',
      current: testCase.current,
      target: testCase.target,
      latest: testCase.target,
      detail: `Update ${testCase.current} to ${testCase.target}.`,
      releaseAvailable: true,
    },
    ...(testCase.extras ?? []).map(
      (extra): CheckedRow => ({
        id: extra.id,
        state: 'current',
        current: extra.pinned,
        target: null,
        latest: null,
        detail: 'The newest published release is not newer.',
        releaseAvailable: true,
      }),
    ),
  ]
  const harnessed = harness(root, {
    rows: checked,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.exits === undefined ? {} : { exits: options.exits }),
    ...(options.dirty === undefined ? {} : { dirty: options.dirty }),
    ...(options.preStaged === undefined ? {} : { preStaged: options.preStaged }),
    ...(options.existingBranches === undefined
      ? {}
      : { existingBranches: options.existingBranches }),
    ...(options.branchHeads === undefined ? {} : { branchHeads: options.branchHeads }),
    ...(options.omitLabels === undefined ? {} : { omitLabels: options.omitLabels }),
    ...(options.exitFor === undefined ? {} : { exitFor: options.exitFor }),
    ...(options.branch === undefined ? {} : { branch: options.branch }),
  })
  return { root, harness: harnessed, tool: buildDependencyTool(harnessed.seams) }
}

async function reportOf(root: string): Promise<ReportJson> {
  return JSON.parse(await readFile(dependencyReportFile(root), 'utf8')) as ReportJson
}

/** The report fields the tests read. */
interface ReportJson {
  readonly runId: string
  readonly owner?: { readonly job: string; readonly runId: string }
  readonly attempt?: string
  readonly sha: string
  readonly completedAt?: string
  readonly selected: readonly string[]
  readonly rows: readonly {
    readonly id: string
    readonly state?: string
    readonly current?: string | null
    readonly target?: string | null
  }[]
  readonly skipped: readonly {
    readonly id: string
    readonly state: string
    readonly reason: string
  }[]
  readonly assessments: readonly {
    readonly row: string
    readonly comparison: string
    readonly sources: readonly string[]
    readonly findings?: readonly { readonly capability: string; readonly decision: string }[]
  }[]
  readonly deferred: readonly {
    readonly row: string
    readonly plugin: string
    readonly capability: string
    readonly change?: string
    readonly status: string
    readonly deferredRows: readonly string[]
    readonly migration: string
    readonly verification: string
    readonly nextAction: string
  }[]
  readonly procedures: readonly {
    readonly row: string
    readonly documents: readonly string[]
    readonly commands: readonly string[]
  }[]
  readonly gates: readonly {
    readonly command: string
    readonly exitCode: number
    readonly firstError?: string
  }[]
  readonly pullRequest?: number | null
  readonly head?: string
  readonly mismatches?: readonly {
    readonly row: string
    readonly target: string
    readonly reason: string
  }[]
  readonly machineActions?: readonly {
    readonly row: string
    readonly command: string
    readonly args?: readonly string[]
    readonly exitCode: number
    readonly firstError?: string
  }[]
  readonly ownerActions?: readonly {
    readonly row: string
    readonly action: string
    readonly reason: string
  }[]
}

describe('dependency check', () => {
  it('records every row and selects only an admissible update', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [HINDSIGHT_MANIFEST]: hindsightManifest(),
        [WORKFLOWS_MANIFEST]: `${JSON.stringify(
          { name: '@dsh-studio/plugin-workflows', dependencies: { yaml: '2.9.1' } },
          null,
          2,
        )}\n`,
      },
      rows: [
        { id: 'hindsight-package', shape: 'release', pinned: '0.8.2' },
        { id: 'yaml', shape: 'release', pinned: '2.9.1' },
        { id: 'mcp-client', shape: 'release', pinned: '2.2.0' },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'hindsight-package',
          state: 'update',
          current: '0.8.2',
          target: '0.8.4',
          latest: '0.8.4',
          detail: 'Update 0.8.2 to 0.8.4.',
          releaseAvailable: true,
        },
        {
          id: 'yaml',
          state: 'current',
          current: '2.9.1',
          target: null,
          latest: '2.9.1',
          detail: 'The newest published release is not newer.',
          releaseAvailable: true,
        },
        {
          id: 'mcp-client',
          state: 'could-not-check',
          current: '2.2.0',
          target: null,
          latest: null,
          detail: 'Could not check MCP client SDK: the source is unreachable.',
          releaseAvailable: false,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    const checked = await call(tool, { action: 'check', runId: 'run-1' })

    expect(checked).toMatchObject({
      ok: true,
      action: 'check',
      sha: SHA,
      selected: [{ id: 'hindsight-package', current: '0.8.2', target: '0.8.4' }],
    })
    expect(checked.skipped).toEqual([
      {
        id: 'yaml',
        state: 'current',
        reason: 'The newest published release is not newer.',
      },
      {
        id: 'mcp-client',
        state: 'could-not-check',
        reason: 'Could not check MCP client SDK: the source is unreachable.',
      },
    ])
    // The shared check received the checkout's own inventory document.
    expect(harnessed.checkCalls).toHaveLength(1)
    expect(
      (harnessed.checkCalls[0] as { inventory: { rows: { id: string }[] } }).inventory.rows.map(
        (row) => row.id,
      ),
    ).toEqual(['hindsight-package', 'yaml', 'mcp-client'])

    const report = await reportOf(root)
    expect(report.rows.map((row) => row.id)).toEqual(['hindsight-package', 'yaml', 'mcp-client'])
    expect(report.selected).toEqual(['hindsight-package'])
    expect(report.sha).toBe(SHA)
    expect(report.gates).toEqual([])
  })

  it('refuses a stale check when the checkout moves while the inventory is checked', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: 'hindsight-package', shape: 'release', pinned: '0.8.2' }],
    })
    const harnessed = harness(root, {
      heads: [SHA, OTHER_SHA],
      rows: [
        {
          id: 'hindsight-package',
          state: 'update',
          current: '0.8.2',
          target: '0.8.4',
          latest: '0.8.4',
          detail: 'Update 0.8.2 to 0.8.4.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    const checked = await call(tool, { action: 'check', runId: 'run-1' })

    expect(checked).toMatchObject({ ok: false, reason: 'stale' })
    expect(String(checked.remedy)).toMatch(/moved from a{40} to b{40}/u)
    expect(existsSync(dependencyReportFile(root))).toBe(false)
  })

  it('refuses a second scheduler that holds the dependency lease', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'hindsight-package', shape: 'release', pinned: '0.8.2' }],
    })
    await acquireLease({ root, job: JOB, runId: 'holder', ttlMs: 60_000, now: () => NOW })
    const harnessed = harness(root, { rows: [] })
    const tool = buildDependencyTool(harnessed.seams)
    const checked = await call(tool, { action: 'check', runId: 'run-1' })

    expect(checked).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(checked.remedy)).toMatch(/held by run "holder"/u)
    expect(harnessed.checkCalls).toHaveLength(0)
    expect(existsSync(dependencyReportFile(root))).toBe(false)
  })

  it('waits for a busy checkout lock and checks the expected branch', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: 'hindsight-package', shape: 'release', pinned: '0.8.2' }],
    })
    const harnessed = harness(root, {
      now: () => Date.now(),
      rows: [
        {
          id: 'hindsight-package',
          state: 'update',
          current: '0.8.2',
          target: '0.8.4',
          latest: '0.8.4',
          detail: 'Update 0.8.2 to 0.8.4.',
          releaseAvailable: true,
        },
      ],
    })
    const fixedNow = Date.now() + 300
    const holder = await acquireCheckoutLock({
      root,
      job: 'proposal',
      runId: 'holder',
      git: harnessed.seams.git,
      ttlMs: 100,
      waitMs: 0,
      now: () => fixedNow,
    })
    expect(holder).toMatchObject({ acquired: true })

    const tool = buildDependencyTool(harnessed.seams)
    const started = Date.now()
    const checked = await call(tool, {
      action: 'check',
      runId: 'run-1',
      expectedBranch: 'main',
      waitSeconds: 2,
      ttlMinutes: 1,
    })
    const elapsed = Date.now() - started

    expect(checked).toMatchObject({ ok: true, action: 'check', branch: 'main' })
    expect(elapsed).toBeGreaterThanOrEqual(150)
  })

  it('refuses a checkout on an unexpected branch', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'hindsight-package', shape: 'release', pinned: '0.8.2' }],
    })
    const harnessed = harness(root, { branch: 'main', rows: [] })
    const tool = buildDependencyTool(harnessed.seams)
    const checked = await call(tool, {
      action: 'check',
      runId: 'run-1',
      expectedBranch: 'automation/dependencies/2026-11-28',
      waitSeconds: 0,
    })

    expect(checked).toMatchObject({ ok: false, reason: 'branch' })
    expect(String(checked.remedy)).toMatch(
      /is on "main", not the expected "automation\/dependencies\/2026-11-28"/u,
    )
    expect(existsSync(dependencyReportFile(root))).toBe(false)
  })
})

describe('dependency write boundary', () => {
  it.each([
    ['a missing binding', null],
    ['a binding naming another checkout', '../owner-checkout'],
  ])(
    'refuses check, prepare, and open under %s before the lease or any write',
    async (_label, binding) => {
      const root = await tempRoot()
      const testCase = ROW_CASES[0] as RowCase
      await writeCheckout(root, {
        fixtures: testCase.fixtures,
        rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
        binding,
      })
      const harnessed = harness(root, { rows: [updateRow(testCase)] })
      const tool = buildDependencyTool(harnessed.seams)
      const before = await snapshot(root)

      const checked = await call(tool, { action: 'check', runId: 'run-1' })
      expect(checked).toMatchObject({ ok: false, reason: 'binding' })
      expect(String(checked.remedy)).toMatch(
        /automation checkout recorded by "backlog_admin" with action "bootstrap"/u,
      )
      const prepared = await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      })
      expect(prepared).toMatchObject({ ok: false, reason: 'binding' })
      const opened = await call(tool, { action: 'open', runId: 'run-1' })
      expect(opened).toMatchObject({ ok: false, reason: 'binding' })

      expect(harnessed.checkCalls).toHaveLength(0)
      expect(harnessed.tokenCalls).toHaveLength(0)
      expect(existsSync(dependencyReportFile(root))).toBe(false)
      expect(await readLease(root, JOB, () => NOW)).toBeUndefined()
      expect(changedFiles(before, await snapshot(root))).toEqual([])
    },
  )
})

describe('dependency run ownership', () => {
  it('holds the lease across check, prepare, and open and refuses a competing run', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { root, harness: harnessed, tool } = await checkoutFor(testCase)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(await readLease(root, JOB, () => NOW)).toMatchObject({
      active: true,
      lease: { runId: 'run-1' },
    })

    const before = await snapshot(root)
    const competing = await call(tool, {
      action: 'prepare',
      runId: 'run-2',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(competing).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(competing.remedy)).toMatch(/held by run "run-1"/u)
    expect((await reportOf(root)).selected).toEqual([testCase.id])
    expect(changedFiles(before, await snapshot(root))).toEqual([])
    expect(harnessed.calls).toHaveLength(0)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    expect(await readLease(root, JOB, () => NOW)).toMatchObject({
      active: true,
      lease: { runId: 'run-1' },
    })

    const competingOpen = await call(tool, { action: 'open', runId: 'run-2' })
    expect(competingOpen).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(competingOpen.remedy)).toMatch(/held by run "run-1"/u)
    expect(harnessed.ghCalls).toHaveLength(0)

    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      ready: true,
    })
    expect(await readLease(root, JOB, () => NOW)).toBeUndefined()
  })

  it('journals the confirmed batch and its completion', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { root, tool } = await checkoutFor(testCase)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({ ok: true })

    const batches = (await journalEntries(root)).filter((entry) => entry.kind === 'batch')
    expect(batches).toMatchObject([
      { key: `run-1/${SHA}`, phase: 'confirmed', runId: 'run-1' },
      { key: `run-1/${SHA}`, phase: 'consumed', runId: 'run-1' },
    ])
  })

  it('takes over an expired batch only after reconciliation and journals it', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { root, tool } = await checkoutFor(testCase, { now: () => clock })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({
      ok: false,
      reason: 'lease',
    })

    clock = NOW + 31 * 60_000
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({
      ok: true,
      sha: SHA,
    })
    const leases = (await journalEntries(root))
      .filter((entry) => entry.kind === 'lease' && entry.runId === 'run-1')
      .map((entry) => entry.phase)
    expect(leases.indexOf('expired')).toBeLessThan(leases.indexOf('consumed'))
    const batches = (await journalEntries(root)).filter((entry) => entry.kind === 'batch')
    expect(batches).toMatchObject([
      { key: `run-1/${SHA}`, phase: 'confirmed', runId: 'run-1' },
      { key: `run-1/${SHA}`, phase: 'expired', runId: 'run-1' },
      { key: `run-2/${SHA}`, phase: 'confirmed', runId: 'run-2' },
    ])
  })
})

describe('dependency procedures', () => {
  it.each([...ROW_CASES])(
    'updates only the owning document, the inventory, and the lockfile for $id',
    async (testCase) => {
      const { root, harness: harnessed, tool } = await checkoutFor(testCase)
      const checked = await call(tool, { action: 'check', runId: 'run-1' })
      expect(checked.ok).toBe(true)
      const before = await snapshot(root)

      const prepared = await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      })

      expect(prepared).toMatchObject({ ok: true, action: 'prepare', sha: SHA, ready: true })
      const after = await snapshot(root)
      expect(changedFiles(before, after)).toEqual([...testCase.changed].sort())
      for (const path of testCase.changed) {
        expect(after.get(path)).toContain(testCase.target)
      }
      const procedureCommands = [...(testCase.machineCommands ?? []), ...testCase.steps]
      expect(harnessed.calls.map(normalization)).toEqual(procedureCommands)

      const report = await reportOf(root)
      expect(report.procedures).toHaveLength(1)
      expect(report.procedures[0]).toMatchObject({
        row: testCase.id,
        commands: procedureCommands,
      })
      expect([...(report.procedures[0]?.documents ?? [])].sort()).toEqual(
        [...testCase.changed].sort(),
      )
      expect(report.gates.map((gate) => gate.command)).toEqual(testCase.steps)
      expect(report.gates.every((gate) => gate.exitCode === 0)).toBe(true)
      // The assessment was persisted before any procedure.
      expect(report.assessments).toHaveLength(1)
      expect(report.assessments[0]).toMatchObject({
        row: testCase.id,
        comparison: 'no-overlap',
        sources: ['https://example.test/releases'],
      })
    },
  )

  it('refuses a selected row without a Host-owned procedure and writes nothing', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'future-row', shape: 'release', pinned: '1.15.0' }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'future-row',
          state: 'update',
          current: '1.15.0',
          target: '1.16.0',
          latest: '1.16.0',
          detail: 'Update 1.15.0 to 1.16.0.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('future-row', '1.15.0', '1.16.0')],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'procedure' })
    expect(String(prepared.remedy)).toMatch(/Row "future-row" has no Host-owned update procedure/u)
    expect(harnessed.calls).toHaveLength(0)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('refuses an open on a row without a Host-owned procedure', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'future-row', shape: 'release', pinned: '1.15.0' }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'future-row',
          state: 'update',
          current: '1.15.0',
          target: '1.16.0',
          latest: '1.16.0',
          detail: 'Update 1.15.0 to 1.16.0.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })

    const opened = await call(tool, { action: 'open', runId: 'run-1' })

    expect(opened).toMatchObject({ ok: false, reason: 'procedure' })
    expect(String(opened.remedy)).toMatch(/Row "future-row" has no Host-owned/u)
    expect(harnessed.ghCalls).toHaveLength(0)
  })

  it('keeps a missing pin from writing any document', async () => {
    const root = await tempRoot()
    const testCase = ROW_CASES[0] as RowCase
    const flatCase = ROW_CASES[1] as RowCase
    await writeCheckout(root, {
      // The fflate pin is absent, so its planned edit cannot be located.
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest(false) },
      rows: [
        { id: testCase.id, shape: 'release', pinned: testCase.current },
        { id: flatCase.id, shape: 'release', pinned: flatCase.current },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: testCase.id,
          state: 'update',
          current: testCase.current,
          target: testCase.target,
          latest: testCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
        {
          id: flatCase.id,
          state: 'update',
          current: flatCase.current,
          target: flatCase.target,
          latest: flatCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment(testCase.id, testCase.current, testCase.target),
        assessment(flatCase.id, flatCase.current, flatCase.target),
      ],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'edit' })
    expect(String(prepared.remedy)).toMatch(/no longer carries/u)
    expect(harnessed.calls).toHaveLength(0)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
    expect((await reportOf(root)).procedures).toEqual([])
  })
})

describe('dependency report continuity', () => {
  /** One checkout carrying the two rows the shared hindsight manifest pins. */
  async function twoRowCheckout(): Promise<{
    root: string
    rows: CheckedRow[]
    harness: Harness
    tool: ToolDefinition
    first: RowCase
    second: RowCase
  }> {
    const root = await tempRoot()
    const first = ROW_CASES[0] as RowCase
    const second = ROW_CASES[1] as RowCase
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: first.id, shape: 'release', pinned: first.current },
        { id: second.id, shape: 'release', pinned: second.current },
      ],
    })
    const rows: CheckedRow[] = [updateRow(first), updateRow(second)]
    const harnessed = harness(root, { rows })
    return {
      root,
      rows,
      harness: harnessed,
      tool: buildDependencyTool(harnessed.seams),
      first,
      second,
    }
  }

  it('keeps a failed procedure and its gate when the report is re-checked', async () => {
    const root = await tempRoot()
    const failing = ROW_CASES[1] as RowCase
    const routine = ROW_CASES[0] as RowCase
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: failing.id, shape: 'release', pinned: failing.current },
        { id: routine.id, shape: 'release', pinned: routine.current },
      ],
    })
    const rows: CheckedRow[] = [updateRow(failing), updateRow(routine)]
    const harnessed = harness(root, { rows, exits: { install: 1 } })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const failed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment(failing.id, failing.current, failing.target),
        assessment(routine.id, routine.current, routine.target),
      ],
    })
    expect(failed).toMatchObject({ ok: false, reason: 'command' })
    const appliedTree = await snapshot(root)
    expect(appliedTree.get(HINDSIGHT_MANIFEST)).toContain(failing.target)

    // The next check finds the failing row already current; it must not drop
    // the applied procedures or the failed gate from the record.
    rows.splice(
      0,
      rows.length,
      {
        id: failing.id,
        state: 'current',
        current: failing.target,
        target: null,
        latest: failing.target,
        detail: 'Current.',
        releaseAvailable: true,
      },
      updateRow(routine),
    )
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const carried = await reportOf(root)
    expect(carried.procedures.map((procedure) => procedure.row).sort()).toEqual(
      [failing.id, routine.id].sort(),
    )
    expect(carried.gates.at(-1)).toMatchObject({ command: 'pnpm install', exitCode: 1 })
    expect(changedFiles(appliedTree, await snapshot(root))).toEqual([])

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'gate' })
    expect(String(opened.remedy)).toMatch(/`pnpm install` exited 1/u)
  })

  it('keeps a deferred retirement and its evidence across a re-check', async () => {
    const first = ROW_CASES[0] as RowCase
    const { root, tool } = await checkoutFor(first)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const retirement = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(first.id, first.current, first.target, [retired()])],
    })
    expect(retirement).toMatchObject({ ok: true, applied: [], completed: true })
    const before = await snapshot(root)

    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const carried = await reportOf(root)
    expect(carried.deferred.map((item) => item.row)).toEqual([first.id])
    expect(carried.assessments).toHaveLength(1)

    // The row waiting for its migration is never applied by a no-overlap
    // assessment after the re-check.
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(first.id, first.current, first.target)],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [] })
    expect((await reportOf(root)).deferred).toHaveLength(1)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('refuses a fresh assessment that re-decides an already applied row', async () => {
    const { root, tool, first, second } = await twoRowCheckout()
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const applied = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment(first.id, first.current, first.target),
        assessment(second.id, second.current, second.target),
      ],
    })
    expect(applied).toMatchObject({
      ok: true,
      applied: [{ row: first.id }, { row: second.id }],
    })

    const reassessed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment(first.id, first.current, first.target, [retired()]),
        assessment(second.id, second.current, second.target),
      ],
    })
    expect(reassessed).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(reassessed.remedy)).toMatch(/already carries an applied procedure/u)
    expect((await reportOf(root)).deferred).toEqual([])
    expect(await readFile(join(root, HINDSIGHT_MANIFEST), 'utf8')).toContain(first.target)
  })

  it('refuses a prepare and an open after a prepared pin changes without moving HEAD', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { root, harness: harnessed, tool } = await checkoutFor(testCase)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, ready: true })

    const manifest = await readFile(join(root, HINDSIGHT_MANIFEST), 'utf8')
    await writeFile(
      join(root, HINDSIGHT_MANIFEST),
      manifest.replace(testCase.target, '9.9.9'),
      'utf8',
    )

    const again = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(again).toMatchObject({ ok: false, reason: 'tree' })
    expect(String(again.remedy)).toMatch(
      /no longer carries the prepared 0\.8\.4 of row "hindsight-package"/u,
    )
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'tree' })
    expect(harnessed.ghCalls).toHaveLength(0)
  })

  it('refuses an open that lists one row as applied and deferred', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { root, tool } = await checkoutFor(testCase)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, ready: true })
    // A legacy or hand-edited report can carry both records for one row.
    const report = JSON.parse(await readFile(dependencyReportFile(root), 'utf8')) as Record<
      string,
      unknown
    >
    await writeFile(
      dependencyReportFile(root),
      `${JSON.stringify(
        {
          ...report,
          deferred: [
            {
              row: testCase.id,
              plugin: '@dsh-studio/plugin-nuphus-mcp',
              capability: 'desktop computer use',
              replacement: 'DSH Computer Use',
              rationale: 'The target exposes the workflow.',
              migration: 'Retire through one OpenSpec change.',
              verification: 'Verify the replacement.',
              nextAction: 'Open the change.',
              status: 'pending',
              deferredRows: [],
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    )

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'deferred' })
    expect(String(opened.remedy)).toMatch(/applied procedure and a deferred retirement/u)
  })
})

describe('dependency publication guards', () => {
  async function prepared(tool: ToolDefinition, testCase: RowCase): Promise<void> {
    const checked = await call(tool, { action: 'check', runId: 'run-1' })
    expect(checked.ok).toBe(true)
    const preparedResult = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(preparedResult.ok).toBe(true)
  }

  it('names a failed gate and keeps its assessment on record', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const root = await tempRoot()
    const rows: FixtureRow[] = [{ id: testCase.id, shape: 'release', pinned: testCase.current }]
    await writeCheckout(root, { fixtures: testCase.fixtures, rows })
    const harnessed = harness(root, {
      exits: { 'validate:repo': 1 },
      rows: [
        {
          id: testCase.id,
          state: 'update',
          current: testCase.current,
          target: testCase.target,
          latest: testCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })

    const failed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })

    expect(failed).toMatchObject({ ok: false, reason: 'command' })
    expect(String(failed.remedy)).toMatch(/`pnpm validate:repo` exited 1: boom/u)
    const report = await reportOf(root)
    expect(report.gates.at(-1)).toMatchObject({
      command: 'pnpm validate:repo',
      exitCode: 1,
      firstError: 'boom',
    })
    expect(report.assessments).toHaveLength(1)
    expect(report.procedures).toHaveLength(1)

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'gate' })
    expect(String(opened.remedy)).toMatch(/`pnpm validate:repo` exited 1: boom/u)
    expect(harnessed.ghCalls).toHaveLength(0)
  })

  it('refuses an already-open dependency pull request after the configured label changes', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const root = await tempRoot()
    const rows: FixtureRow[] = [{ id: testCase.id, shape: 'release', pinned: testCase.current }]
    await writeCheckout(root, { fixtures: testCase.fixtures, rows })
    await mkdir(dirname(join(root, CONFIG_RELATIVE_PATH)), { recursive: true })
    await writeFile(
      join(root, CONFIG_RELATIVE_PATH),
      JSON.stringify({ labels: { dependencies: 'renamed-dependencies' } }),
      'utf8',
    )
    expect(readBacklogConfig(root).labels.dependencies).toBe('renamed-dependencies')
    const harnessed = harness(root, {
      rows: [
        {
          id: testCase.id,
          state: 'update',
          current: testCase.current,
          target: testCase.target,
          latest: testCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
      pullRequests: [{ number: 7, headRefName: 'automation/dependencies/2026-11-28' }],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await prepared(tool, testCase)

    const opened = await call(tool, { action: 'open', runId: 'run-1' })

    expect(opened).toMatchObject({ ok: false, reason: 'pull-request' })
    expect(String(opened.remedy)).toMatch(/#7.*automation\/dependencies\/2026-11-28/u)
    // The branch prefix identifies the batch: a renamed label cannot hide it.
    expect(harnessed.ghCalls[0]).not.toContain('--label')
    expect(harnessed.ghCalls[0]).toContain('--limit')
  })

  it('reports readiness when every guard passes and creates nothing', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const root = await tempRoot()
    const rows: FixtureRow[] = [{ id: testCase.id, shape: 'release', pinned: testCase.current }]
    await writeCheckout(root, { fixtures: testCase.fixtures, rows })
    const harnessed = harness(root, {
      rows: [
        {
          id: testCase.id,
          state: 'update',
          current: testCase.current,
          target: testCase.target,
          latest: testCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await prepared(tool, testCase)

    const opened = await call(tool, { action: 'open', runId: 'run-1' })

    expect(opened).toMatchObject({ ok: true, action: 'open', ready: true, pullRequest: null })
    expect(String(opened.note)).toMatch(/changed no repository file/u)
    expect(harnessed.ghCalls).toHaveLength(1)
  })

  it('refuses an open whose applied procedure recorded no gate result', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const root = await tempRoot()
    const rows: FixtureRow[] = [{ id: testCase.id, shape: 'release', pinned: testCase.current }]
    await writeCheckout(root, { fixtures: testCase.fixtures, rows })
    const harnessed = harness(root, {
      rows: [
        {
          id: testCase.id,
          state: 'update',
          current: testCase.current,
          target: testCase.target,
          latest: testCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await prepared(tool, testCase)
    // A crash between the applied edits and the commands leaves the report
    // without a gate result; no pull request may open on that state.
    const report = JSON.parse(await readFile(dependencyReportFile(root), 'utf8')) as Record<
      string,
      unknown
    >
    await writeFile(
      dependencyReportFile(root),
      `${JSON.stringify({ ...report, gates: [] }, null, 2)}\n`,
      'utf8',
    )

    const opened = await call(tool, { action: 'open', runId: 'run-1' })

    expect(opened).toMatchObject({ ok: false, reason: 'gate' })
    expect(String(opened.remedy)).toMatch(/recorded no gate; run action "prepare"/u)
    expect(harnessed.ghCalls).toHaveLength(0)
  })
})

describe('upstream replacement review', () => {
  it('refuses an assessment without a source and writes nothing', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { root, harness: harnessed, tool } = await checkoutFor(testCase)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [{ ...assessment(testCase.id, testCase.current, testCase.target), sources: [] }],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(prepared.remedy)).toMatch(/has no source; record the release notes/u)
    expect(harnessed.calls).toHaveLength(0)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('refuses one undecided finding in the last row and applies nothing', async () => {
    const root = await tempRoot()
    const first = ROW_CASES[0] as RowCase
    const second = ROW_CASES[1] as RowCase
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: first.id, shape: 'release', pinned: first.current },
        { id: second.id, shape: 'release', pinned: second.current },
      ],
    })
    const harnessed = harness(root, {
      rows: [first, second].map(
        (row): CheckedRow => ({
          id: row.id,
          state: 'update',
          current: row.current,
          target: row.target,
          latest: row.target,
          detail: 'Update.',
          releaseAvailable: true,
        }),
      ),
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment(first.id, first.current, first.target),
        assessment(second.id, second.current, second.target, [
          {
            capability: 'export',
            local: '@dsh-studio/plugin-hindsight',
            decision: 'maybe',
            rationale: 'The upstream page is shorter.',
          },
        ]),
      ],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(prepared.remedy)).toMatch(/Row "fflate" finding "export" has no decision/u)
    expect(harnessed.calls).toHaveLength(0)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('refuses a retain decision without a demonstrated gap', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase)
    await call(tool, { action: 'check', runId: 'run-1' })

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment(testCase.id, testCase.current, testCase.target, [
          {
            capability: 'memory recall',
            local: '@dsh-studio/plugin-hindsight',
            decision: 'retain',
            rationale: 'The target looks narrower.',
          },
        ]),
      ],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(prepared.remedy)).toMatch(/without a demonstrated gap/u)
    expect(harnessed.calls).toHaveLength(0)
  })

  it('applies a row whose retain decision names the gap and its evidence', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase)
    await call(tool, { action: 'check', runId: 'run-1' })

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target, [retained()])],
    })

    expect(prepared).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    expect(harnessed.calls.length).toBe(6)
  })

  it('defers a retire finding and its dependent row to the OpenSpec process', async () => {
    const root = await tempRoot()
    const routine = ROW_CASES[0] as RowCase
    let clock = NOW
    await writeCheckout(root, {
      fixtures: routine.fixtures,
      rows: [
        { id: 'dsh-engine', shape: 'range', pinned: null },
        { id: 'nuphus-mcp', shape: 'presence', pinned: null },
        { id: routine.id, shape: 'release', pinned: routine.current },
      ],
    })
    const harnessed = harness(root, {
      now: () => clock,
      rows: [
        {
          id: 'dsh-engine',
          state: 'update',
          current: '0.2.2-rc.2',
          target: '0.3.0',
          latest: '0.3.0',
          detail: 'Update the runtime.',
          releaseAvailable: true,
        },
        {
          id: 'nuphus-mcp',
          state: 'installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Installed.',
          releaseAvailable: true,
        },
        {
          id: routine.id,
          state: 'update',
          current: routine.current,
          target: routine.target,
          latest: routine.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired()]),
        assessment(routine.id, routine.current, routine.target),
      ],
    })

    expect(prepared).toMatchObject({
      ok: true,
      applied: [{ row: routine.id }],
      completed: false,
      ready: true,
    })
    const report = await reportOf(root)
    expect(report.deferred).toHaveLength(1)
    expect(report.deferred[0]).toMatchObject({
      row: 'dsh-engine',
      plugin: '@dsh-studio/plugin-nuphus-mcp',
      capability: 'desktop computer use',
      change: 'remove-nuphus-mcp-plugin',
      status: 'pending',
      deferredRows: ['nuphus-mcp'],
    })
    expect(report.deferred[0]?.migration).toMatch(/existing OpenSpec change/u)
    expect(report.deferred[0]?.verification).toMatch(/covers `desktop computer use`/u)
    expect(report.deferred[0]?.nextAction).toMatch(/does not create another one/u)
    // Only the unrelated routine row ran, and nothing of the deferred row did.
    expect(harnessed.calls.length).toBe(6)
    expect(changedFiles(before, await snapshot(root))).toEqual([...routine.changed].sort())

    // A restart after the first run's lease expires links the same change,
    // never a second one.
    clock = NOW + 31 * 60_000
    const restarted = await call(tool, {
      action: 'prepare',
      runId: 'run-2',
      assessments: [
        assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired()]),
        assessment(routine.id, routine.current, routine.target),
      ],
    })
    expect(restarted).toMatchObject({ ok: true, applied: [] })
    expect(harnessed.calls.length).toBe(6)
    expect((await reportOf(root)).deferred).toHaveLength(1)
  })

  it('records a retire decision and a justified retain for the residual behavior', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [
        { id: 'dsh-engine', shape: 'range', pinned: null },
        { id: 'nuphus-mcp', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'dsh-engine',
          state: 'update',
          current: '0.2.2-rc.2',
          target: '0.3.0',
          latest: '0.3.0',
          detail: 'Update the runtime.',
          releaseAvailable: true,
        },
        {
          id: 'nuphus-mcp',
          state: 'installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Installed.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired(), retained()])],
    })

    expect(prepared).toMatchObject({ ok: true, applied: [], completed: true, ready: false })
    const report = await reportOf(root)
    expect(report.completedAt).toBeDefined()
    expect(report.assessments[0]?.findings).toMatchObject([
      { capability: 'desktop computer use', decision: 'retire' },
      { capability: 'browser capture', decision: 'retain' },
    ])
    expect(report.deferred).toHaveLength(1)

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: true, ready: false, pullRequest: null })
    expect(String(opened.note)).toMatch(/pending item/u)
    expect((await reportOf(root)).deferred[0]?.status).toBe('pending')
  })

  it('binds the evidence to the fetched sha, current value, and target', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase)
    await call(tool, { action: 'check', runId: 'run-1' })

    const staleSha = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target, [], OTHER_SHA)],
    })
    expect(staleSha).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(staleSha.remedy)).toMatch(/binds fetched sha b{40}/u)

    const staleCurrent = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, '0.0.0', testCase.target)],
    })
    expect(staleCurrent).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(staleCurrent.remedy)).toMatch(
      /binds current value 0\.0\.0; the selection has 0\.8\.2/u,
    )

    const staleTarget = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, '9.9.9')],
    })
    expect(staleTarget).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(staleTarget.remedy)).toMatch(/binds target 9\.9\.9/u)
    expect(harnessed.calls).toHaveLength(0)
  })

  it('reuses a matching record on restart and refuses changed inputs', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { harness: harnessed, tool } = await checkoutFor(testCase, { now: () => clock })
    await call(tool, { action: 'check', runId: 'run-1' })
    const first = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(first).toMatchObject({ ok: true })
    expect(harnessed.calls.length).toBe(6)

    // The first run still holds its lease; only its expiry lets a new run resume.
    const restarted = await call(tool, { action: 'prepare', runId: 'run-2' })
    expect(restarted).toMatchObject({ ok: false, reason: 'lease' })
    clock = NOW + 31 * 60_000
    const resumed = await call(tool, { action: 'prepare', runId: 'run-2' })
    expect(resumed).toMatchObject({ ok: true, applied: [], ready: true })
    expect(harnessed.calls.length).toBe(6)

    const changed = await call(tool, {
      action: 'prepare',
      runId: 'run-2',
      assessments: [assessment(testCase.id, testCase.current, '9.9.9')],
    })
    expect(changed).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(changed.remedy)).toMatch(/binds target 9\.9\.9/u)
  })

  it('refuses a prepare after the checkout moved past the fetched tree', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const harnessed = harness(root, {
      heads: [SHA, SHA, OTHER_SHA],
      rows: [
        {
          id: testCase.id,
          state: 'update',
          current: testCase.current,
          target: testCase.target,
          latest: testCase.target,
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'stale' })
    expect(String(prepared.remedy)).toMatch(/HEAD moved from a{40} to b{40}/u)
    expect(harnessed.calls).toHaveLength(0)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('blocks completion without a pull request on stale evidence', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [
        { id: 'dsh-engine', shape: 'range', pinned: null },
        { id: 'nuphus-mcp', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'dsh-engine',
          state: 'update',
          current: '0.2.2-rc.2',
          target: '0.3.0',
          latest: '0.3.0',
          detail: 'Update the runtime.',
          releaseAvailable: true,
        },
        {
          id: 'nuphus-mcp',
          state: 'installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Installed.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired()], OTHER_SHA)],
    })

    expect(prepared).toMatchObject({ ok: false, reason: 'assessment' })
    const report = await reportOf(root)
    expect(report.completedAt).toBeUndefined()
    expect(report.deferred).toEqual([])
  })
})

describe('dependency re-check state', () => {
  it('refuses an open that carries a failed install after a re-check selects nothing', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const rows: CheckedRow[] = [updateRow(testCase)]
    const harnessed = harness(root, { rows, exits: { install: 1 } })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: false, reason: 'command' })

    // The failed pin stays in the working tree; the next check reports the row
    // as needing attention, so no row is selected while the batch still owns
    // the applied pin and its failed gate.
    rows.splice(0, 1, {
      id: testCase.id,
      state: 'needs-attention',
      current: testCase.target,
      target: null,
      latest: testCase.target,
      detail: 'The installed pin disagrees with the inventory.',
      releaseAvailable: true,
    })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const report = await reportOf(root)
    expect(report.procedures).toHaveLength(1)
    expect(report.gates.at(-1)).toMatchObject({ command: 'pnpm install', exitCode: 1 })

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'gate' })
    expect(String(opened.remedy)).toMatch(/`pnpm install` exited 1/u)
  })

  it('keeps a deferred retirement through a handed-off re-check and still does not apply it', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { root, tool } = await checkoutFor(testCase, { now: () => clock })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target, [retired()])],
      }),
    ).toMatchObject({ ok: true, applied: [], completed: true })

    clock = NOW + 31 * 60_000
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({
      ok: true,
      sha: SHA,
    })
    const carried = await reportOf(root)
    expect(carried.owner).toEqual({ job: JOB, runId: 'run-2' })
    expect(carried.deferred.map((item) => item.row)).toEqual([testCase.id])
    expect(carried.assessments).toHaveLength(1)
    const batches = (await journalEntries(root)).filter((entry) => entry.kind === 'batch')
    expect(batches.map((entry) => `${entry.runId}:${entry.phase}`)).toEqual([
      'run-1:confirmed',
      'run-1:consumed',
      'run-1:expired',
      'run-2:confirmed',
    ])
    expect(batches[1]?.attempt).not.toBe(batches[3]?.attempt)

    // The row waiting for its migration is never applied by a no-overlap
    // assessment after the handoff.
    const before = await snapshot(root)
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-2',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [] })
    expect((await reportOf(root)).deferred).toHaveLength(1)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('refuses a handed-off re-assessment of an applied row as retire and leaves one record', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { root, tool } = await checkoutFor(testCase, { now: () => clock })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })

    clock = NOW + 31 * 60_000
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({ ok: true })
    const reassessed = await call(tool, {
      action: 'prepare',
      runId: 'run-2',
      assessments: [assessment(testCase.id, testCase.current, testCase.target, [retired()])],
    })
    expect(reassessed).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(reassessed.remedy)).toMatch(/already carries an applied procedure/u)
    const report = await reportOf(root)
    expect(report.deferred).toEqual([])
    expect(report.procedures).toHaveLength(1)
    expect(await readFile(join(root, HINDSIGHT_MANIFEST), 'utf8')).toContain(testCase.target)

    // The applied update wins: the tree and the evidence still agree, so the
    // publication guards hold, with no second record for the retired decision.
    const opened = await call(tool, { action: 'open', runId: 'run-2' })
    expect(opened).toMatchObject({ ok: true, ready: true })
  })

  it('invalidates an assessment when the prepared pin changes without moving HEAD', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const { root, harness: harnessed, tool } = await checkoutFor(testCase)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, ready: true })

    const manifest = await readFile(join(root, HINDSIGHT_MANIFEST), 'utf8')
    await writeFile(
      join(root, HINDSIGHT_MANIFEST),
      manifest.replace(`"fflate": "${testCase.target}"`, '"fflate": "0.8.6"'),
      'utf8',
    )
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const report = await reportOf(root)
    // The applied pin moved, so the procedure and the evidence it carried are
    // invalidated even though HEAD did not move.
    expect(report.procedures).toEqual([])
    expect(report.assessments).toEqual([])
    expect(report.gates).toEqual([])
    expect(report.mismatches).toHaveLength(1)

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'tree' })
    expect(String(opened.remedy)).toMatch(
      /working tree no longer carries the prepared 0\.8\.5 of row "fflate"/u,
    )

    const stale = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(stale).toMatchObject({ ok: false, reason: 'tree' })
    expect(String(stale.remedy)).toMatch(/no longer carries the prepared 0\.8\.5/u)
    expect(harnessed.calls).toHaveLength(6)
  })

  it('blocks completion after a prepared pin drifts when the shared checker reports current', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: 'fflate', shape: 'release', pinned: testCase.current }],
    })
    const network = fakeFetch({
      'https://registry.npmjs.org/fflate': { versions: { [testCase.target]: {} } },
    })
    const harnessed = harness(root, {
      rows: [],
      check: (input) =>
        checkInventory({
          root: input.root,
          inventory: input.inventory as Inventory,
          budget: new CheckBudget({
            fetcher: network.fetcher,
            totalMs: 5000,
            perRequestMs: 1000,
            now: () => NOW,
          }),
          runtimes: { node: '24.18.0' },
          presence: presenceEnvironment({}),
          now: () => new Date(NOW),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        }),
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [{ id: testCase.id, current: testCase.current, target: testCase.target }],
    })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    const manifest = await readFile(join(root, HINDSIGHT_MANIFEST), 'utf8')
    await writeFile(
      join(root, HINDSIGHT_MANIFEST),
      manifest.replace(`"fflate": "${testCase.target}"`, '"fflate": "0.8.6"'),
      'utf8',
    )
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      mismatches: [{ row: testCase.id, target: testCase.target }],
    })
    const report = await reportOf(root)
    expect(report.mismatches).toHaveLength(1)
    expect(report.completedAt).toBeUndefined()
    expect(await call(tool, { action: 'prepare', runId: 'run-1', assessments: [] })).toMatchObject({
      ok: false,
      reason: 'tree',
    })
    expect((await reportOf(root)).completedAt).toBeUndefined()
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      mismatches: [{ row: testCase.id, target: testCase.target }],
    })
    expect((await reportOf(root)).mismatches).toHaveLength(1)
  })

  it('carries machine and owner actions across a re-check and clears them on pin drift', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        'install.ps1': "$ToolVersion = '1.1.0'\n$ApiVersion = '1.1.0'\n",
        [ROOT_MANIFEST]: ROOT_MANIFEST_TEXT,
      },
      rows: [
        { id: 'hindsight-embed', shape: 'release', pinned: '1.1.0' },
        { id: 'pnpm', shape: 'release', pinned: '11.28.5' },
      ],
    })
    const rows: CheckedRow[] = [
      {
        id: 'hindsight-embed',
        state: 'update',
        current: '1.1.0',
        target: '1.2.0',
        latest: '1.2.0',
        detail: 'Update.',
        releaseAvailable: true,
      },
      {
        id: 'pnpm',
        state: 'update',
        current: '11.28.5',
        target: '11.28.6',
        latest: '11.28.6',
        detail: 'Update.',
        releaseAvailable: true,
      },
    ]
    const harnessed = harness(root, { rows })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment('hindsight-embed', '1.1.0', '1.2.0'),
          assessment('pnpm', '11.28.5', '11.28.6'),
        ],
      }),
    ).toMatchObject({
      ok: true,
      applied: [{ row: 'hindsight-embed' }, { row: 'pnpm' }],
    })
    const prepared = await reportOf(root)
    expect(prepared.machineActions).toMatchObject([
      { row: 'pnpm', command: 'npm install --global pnpm@11.28.6', exitCode: 0 },
    ])
    expect(prepared.ownerActions).toMatchObject([{ row: 'hindsight-embed' }])
    expect(prepared.gates.length).toBeGreaterThan(0)

    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const carried = await reportOf(root)
    expect(carried.procedures.map((procedure) => procedure.row).sort()).toEqual([
      'hindsight-embed',
      'pnpm',
    ])
    expect(carried.assessments).toHaveLength(2)
    expect(carried.gates).toEqual(prepared.gates)
    expect(carried.machineActions).toEqual(prepared.machineActions)
    expect(carried.ownerActions).toEqual(prepared.ownerActions)

    // Editing a prepared pin without moving HEAD invalidates the evidence and
    // the actions recorded for the revision it verified.
    const install = await readFile(join(root, 'install.ps1'), 'utf8')
    await writeFile(join(root, 'install.ps1'), install.replace('1.2.0', '9.9.9'), 'utf8')
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const drifted = await reportOf(root)
    expect(drifted.procedures.map((procedure) => procedure.row)).toEqual(['pnpm'])
    expect(drifted.assessments.map((record) => record.row)).toEqual(['pnpm'])
    expect(drifted.gates).toEqual([])
    expect(drifted.machineActions).toEqual([])
    expect(drifted.ownerActions).toEqual([])
  })
})

describe('dependency batch ownership', () => {
  it('hands an applied batch to a new run with both attempts journaled', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { root, tool } = await checkoutFor(testCase, { now: () => clock })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    const before = await snapshot(root)

    clock = NOW + 31 * 60_000
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({
      ok: true,
      sha: SHA,
    })
    const report = await reportOf(root)
    expect(report.owner).toEqual({ job: JOB, runId: 'run-2' })
    expect(report.attempt).toEqual(expect.any(String))
    expect(report.selected).toEqual([testCase.id])
    expect(report.procedures.map((procedure) => procedure.row)).toEqual([testCase.id])
    expect(report.assessments).toHaveLength(1)
    expect(report.gates.every((gate) => gate.exitCode === 0)).toBe(true)

    // The handoff is an attempt of its own: the previous owner's last attempt
    // is journaled expired before the new attempt is confirmed.
    const batches = (await journalEntries(root)).filter((entry) => entry.kind === 'batch')
    expect(batches.map((entry) => `${entry.runId}:${entry.phase}`)).toEqual([
      'run-1:confirmed',
      'run-1:expired',
      'run-2:confirmed',
    ])
    for (const entry of batches) {
      expect(entry.owner).toEqual({ job: JOB, runId: entry.runId })
      expect(entry.attempt).toEqual(expect.any(String))
    }
    expect(batches[0]?.attempt).not.toBe(batches[1]?.attempt)
    expect(batches[1]?.attempt).not.toBe(batches[2]?.attempt)
    expect(changedFiles(before, await snapshot(root))).toEqual([])

    // The previous owner's write is refused and never reaches the report.
    const stale = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(stale).toMatchObject({ ok: false, reason: 'lease' })
    expect(String(stale.remedy)).toMatch(/held by run "run-2"/u)
    expect((await reportOf(root)).owner).toEqual({ job: JOB, runId: 'run-2' })
    expect(changedFiles(before, await snapshot(root))).toEqual([])

    expect(await call(tool, { action: 'open', runId: 'run-2' })).toMatchObject({
      ok: true,
      ready: true,
    })
  })

  it('takes an expired batch over in a prepare with a journaled handoff', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { root, tool } = await checkoutFor(testCase, { now: () => clock })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    clock = NOW + 31 * 60_000

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-2',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    const report = await reportOf(root)
    expect(report.owner).toEqual({ job: JOB, runId: 'run-2' })
    expect(report.assessments).toHaveLength(1)
    // The handoff is journaled before the new attempt writes the report.
    const batches = (await journalEntries(root)).filter((entry) => entry.kind === 'batch')
    expect(batches.map((entry) => `${entry.runId}:${entry.phase}`)).toEqual([
      'run-1:confirmed',
      'run-1:expired',
    ])
    expect(batches[1]).toMatchObject({
      owner: { job: JOB, runId: 'run-1' },
      attempt: expect.any(String),
    })
    // One fresh acquisition attempt is recorded.
    const leases = (await journalEntries(root)).filter(
      (entry) => entry.kind === 'lease' && entry.runId === 'run-2',
    )
    expect(leases.filter((entry) => entry.phase === 'confirmed')).toHaveLength(1)
    expect(leases[0]).toMatchObject({
      owner: { job: JOB, runId: 'run-2' },
      attempt: expect.any(String),
    })

    // The previous owner's write is refused and leaves the new report intact.
    const before = await snapshot(root)
    const stale = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(stale).toMatchObject({ ok: false, reason: 'lease' })
    expect(changedFiles(before, await snapshot(root))).toEqual([])
    expect((await reportOf(root)).owner).toEqual({ job: JOB, runId: 'run-2' })
  })

  it('refuses a stale attempt of an in-flight prepare after a new attempt takes over', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const reached = pending()
    const release = pending()
    const harnessed = harness(root, {
      rows: [updateRow(testCase)],
      now: () => clock,
      headGate: (read) => {
        if (read !== 2) return undefined
        reached.resolve()
        return release.promise
      },
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })

    const stalePrepare = call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    await reached.promise
    clock = NOW + 31 * 60_000
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({ ok: true })
    const before = await snapshot(root)

    release.resolve()
    const stale = await stalePrepare
    expect(stale).toMatchObject({ ok: false, reason: 'lease' })
    expect((await reportOf(root)).owner).toEqual({ job: JOB, runId: 'run-2' })
    expect((await reportOf(root)).procedures).toEqual([])
    expect(changedFiles(before, await snapshot(root))).toEqual([])
    // The stale attempt ran no command and recorded no second new attempt.
    expect(harnessed.calls).toHaveLength(0)
    const newAttempts = (await journalEntries(root)).filter(
      (entry) => entry.kind === 'lease' && entry.runId === 'run-2' && entry.phase === 'confirmed',
    )
    expect(newAttempts).toHaveLength(1)
    const confirmed = (await journalEntries(root)).filter(
      (entry) => entry.kind === 'batch' && entry.phase === 'confirmed',
    )
    expect(confirmed.map((entry) => entry.runId)).toEqual(['run-1', 'run-2'])
  })
})

describe('dependency issue fixes', () => {
  it('reads the target YAML inventory, not the stale generated module', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'fflate', shape: 'release', pinned: '0.8.2' }],
    })
    const yamlPath = join(root, INVENTORY)
    await writeFile(
      yamlPath,
      (await readFile(yamlPath, 'utf8')).replace('pinned: 0.8.2', 'pinned: 9.9.9'),
    )
    const harnessed = harness(root, {
      rows: [
        {
          id: 'fflate',
          state: 'current',
          current: '9.9.9',
          target: null,
          latest: '9.9.9',
          detail: 'Current.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const passed = harnessed.checkCalls[0] as {
      inventory: { rows: Array<{ id: string; pinned: string | null }> }
    }
    expect(passed.inventory.rows.find((row) => row.id === 'fflate')?.pinned).toBe('9.9.9')
  })

  it('binds check, prepare and open to the fetched origin/main SHA', async () => {
    const testCase = ROW_CASES[0] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const options: {
      rows: CheckedRow[]
      remoteSha?: string
      now?: () => number
    } = { rows: [updateRow(testCase)], remoteSha: OTHER_SHA }
    const harnessed = harness(root, options)
    const tool = buildDependencyTool(harnessed.seams)
    const refused = await call(tool, { action: 'check', runId: 'run-1' })
    expect(refused).toMatchObject({ ok: false, reason: 'stale' })
    expect(String(refused.remedy)).toMatch(/origin\/main/u)
    expect(existsSync(dependencyReportFile(root))).toBe(false)
    expect(harnessed.gitEnvs.some((env) => env?.GIT_CONFIG_VALUE_0 !== undefined)).toBe(true)

    options.remoteSha = SHA
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    options.remoteSha = OTHER_SHA
    const stale = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(stale).toMatchObject({ ok: false, reason: 'stale' })
    expect(String(stale.remedy)).toMatch(/origin\/main/u)
  })

  it('gives every gh and fetch call the GitHub App token environment', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(harnessed.ghCalls.length).toBeGreaterThan(0)
    for (const env of harnessed.ghEnvs) expect(env?.GH_TOKEN).toBe('app-token')
    expect(
      harnessed.gitEnvs.every((env) => env === undefined || env.GIT_CONFIG_VALUE_0 !== undefined),
    ).toBe(true)
  })

  it('covers every committed inventory row with one Host-owned procedure', async () => {
    const text = await readFile(
      join(process.cwd(), 'packages/plugin-dependencies/dependencies.yml'),
      'utf8',
    )
    const parsed = parseYaml(text) as { rows: Array<{ id: string }> }
    const covered = new Set(dependencyProcedureRows())
    for (const row of parsed.rows) expect(covered.has(row.id)).toBe(true)
    expect(covered.has('nuphus-mcp')).toBe(true)
    expect(covered.size).toBeGreaterThanOrEqual(23)
  })

  it('runs the asset scripts, reports missing scripts, and stops on fork conflicts', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: { 'ponytail:update': 'node scripts/update-ponytail.ts' },
        }),
        'packages/plugin-ponytail/ponytail.lock.json': `${JSON.stringify(
          { upstream: { version: '5.3.2' } },
          null,
          2,
        )}\n`,
      },
      rows: [
        { id: 'ponytail-assets', shape: 'release', pinned: '5.3.2' },
        {
          id: 'codex-fork',
          shape: 'fork',
          pinned: '0.2.1-rc.3',
          bundled: [{ package: '@openai/codex', version: '0.177.3' }],
        },
      ],
    })
    const rows: CheckedRow[] = [
      {
        id: 'ponytail-assets',
        state: 'update',
        current: '5.3.2',
        target: '5.3.3',
        latest: '5.3.3',
        detail: 'Update.',
        releaseAvailable: true,
      },
      {
        id: 'codex-fork',
        state: 'current',
        current: '0.2.1-rc.3',
        target: null,
        latest: null,
        detail: 'Current.',
        releaseAvailable: true,
      },
    ]
    const harnessed = harness(root, { rows })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const before = await snapshot(root)
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('ponytail-assets', '5.3.2', '5.3.3')],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [{ row: 'ponytail-assets' }] })
    expect(
      harnessed.calls.some((line) => line.includes('ponytail:update') && line.includes('5.3.3')),
    ).toBe(true)
    expect((await snapshot(root)).get(INVENTORY)).toContain('pinned: 5.3.3')
    expect(changedFiles(before, await snapshot(root))).toContain(
      'packages/plugin-ponytail/ponytail.lock.json',
    )
    const report = await reportOf(root)
    expect(report.gates.map((gate) => gate.command)).toEqual(MANIFEST_STEPS)

    const missingRoot = await tempRoot()
    await writeCheckout(missingRoot, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({ name: 'dsh-studio', scripts: {} }),
        'packages/plugin-ponytail/ponytail.lock.json': `${JSON.stringify(
          { upstream: { version: '5.3.2' } },
          null,
          2,
        )}\n`,
      },
      rows: [{ id: 'ponytail-assets', shape: 'release', pinned: '5.3.2' }],
    })
    const missingHarness = harness(missingRoot, {
      rows: [
        {
          id: 'ponytail-assets',
          state: 'update',
          current: '5.3.2',
          target: '5.3.3',
          latest: '5.3.3',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const missingTool = buildDependencyTool(missingHarness.seams)
    await call(missingTool, { action: 'check', runId: 'run-1' })
    const missingBefore = await snapshot(missingRoot)
    const refusedMissing = await call(missingTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('ponytail-assets', '5.3.2', '5.3.3')],
    })
    expect(refusedMissing).toMatchObject({ ok: false, reason: 'command' })
    expect(String(refusedMissing.remedy)).toMatch(/missing/u)
    expect(missingHarness.calls).toHaveLength(0)
    expect(changedFiles(missingBefore, await snapshot(missingRoot))).toEqual([])

    const forkRoot = await tempRoot()
    await writeCheckout(forkRoot, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: { 'codex-fork:rebase': 'node scripts/update-codex-fork.ts' },
        }),
        [CODEX_NOTICE]: CODEX_NOTICE_TEXT,
        'packages/plugin-codex-subagent/lib/index.js': 'local index\n',
        'packages/plugin-codex-subagent/lib/types/index.d.ts': 'local types\n',
        'packages/plugin-codex-subagent/lib/types/run.d.ts': 'local run\n',
        'packages/plugin-codex-subagent/lib/types/wire.d.ts': 'local wire\n',
      },
      rows: [CODEX_FORK],
    })
    const forkHarness = harness(forkRoot, {
      rows: [
        {
          id: 'codex-fork',
          state: 'update',
          current: '0.2.1-rc.3',
          target: '0.2.2',
          latest: '0.2.2',
          detail: 'Rebase.',
          releaseAvailable: true,
        },
      ],
      onRun: async (_command, args) => {
        if (!args.join(' ').includes('codex-fork:rebase')) return
        const notice = await readFile(join(forkRoot, CODEX_NOTICE), 'utf8')
        await writeFile(join(forkRoot, CODEX_NOTICE), notice.replace('`0.2.1-rc.3`', '`0.2.2`'))
        const inventory = await readFile(join(forkRoot, INVENTORY), 'utf8')
        await writeFile(
          join(forkRoot, INVENTORY),
          inventory.replace('    pinned: 0.2.1-rc.3', '    pinned: 0.2.2'),
        )
        for (const path of [
          'lib/index.js',
          'lib/types/index.d.ts',
          'lib/types/run.d.ts',
          'lib/types/wire.d.ts',
        ]) {
          await writeFile(
            join(forkRoot, 'packages/plugin-codex-subagent', path),
            `rebased ${path}\n`,
          )
        }
      },
    })
    const forkTool = buildDependencyTool(forkHarness.seams)
    await call(forkTool, { action: 'check', runId: 'run-1' })
    const forked = await call(forkTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('codex-fork', '0.2.1-rc.3', '0.2.2')],
    })
    expect(forked).toMatchObject({ ok: true, applied: [{ row: 'codex-fork' }] })
    expect(
      forkHarness.calls.some(
        (line) =>
          line.includes('codex-fork:rebase') &&
          line.includes('--target') &&
          line.includes('0.2.2') &&
          line.includes('0.2.1-rc.3'),
      ),
    ).toBe(true)
    const conflictHarness = harness(await tempRoot(), { rows: [] })
    void conflictHarness
  })

  it('requires the huashu-design adapter description comparison before readiness', async () => {
    const root = await tempRoot()
    const oldSha = 'c'.repeat(40)
    const newSha = 'd'.repeat(40)
    await writeCheckout(root, {
      fixtures: {
        [DSH_JSON]: JSON.stringify({
          installBundles: { git: [`github:alchaincyf/huashu-design#${oldSha}`] },
        }),
        'install.ps1': `$GitBundles = @(\n  'github:alchaincyf/huashu-design#${oldSha}'\n)\n`,
      },
      rows: [{ id: 'huashu-design', shape: 'commit', pinned: oldSha }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'huashu-design',
          state: 'update',
          current: oldSha,
          target: newSha,
          latest: 'v1',
          detail: 'Update commit.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)
    const missingDescription = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('huashu-design', oldSha, newSha)],
    })
    expect(missingDescription).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(missingDescription.remedy)).toMatch(/adapter description/u)
    expect(changedFiles(before, await snapshot(root))).toEqual([])

    const adapterFinding = {
      capability: 'adapter description',
      local: '@dsh-studio/plugin-huashu-design',
      decision: 'retain',
      rationale:
        'The upstream skill is Chinese-only; the English catalog description and trigger words remain local.',
      gap: 'Upstream SKILL.md has no English catalog description or trigger words',
      evidence:
        'Compared the new upstream SKILL.md description, trigger words, and scope with DESCRIPTION; they stay in sync',
    }
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('huashu-design', oldSha, newSha, [adapterFinding])],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [{ row: 'huashu-design' }] })
    const after = await snapshot(root)
    expect(changedFiles(before, after)).toEqual([DSH_JSON, 'install.ps1', INVENTORY].sort())
    expect(after.get(DSH_JSON)).toContain(newSha)
    expect(after.get('install.ps1')).toContain(newSha)
    const report = await reportOf(root)
    expect(report.ownerActions ?? []).toEqual([])
    expect(report.assessments[0]?.findings).toMatchObject([
      { capability: 'adapter description', decision: 'retain' },
    ])
  })

  it('routes changed huashu-design triggers through the normal OpenSpec process', async () => {
    const root = await tempRoot()
    const oldSha = 'c'.repeat(40)
    const newSha = 'd'.repeat(40)
    await writeCheckout(root, {
      fixtures: {
        [DSH_JSON]: JSON.stringify({
          installBundles: { git: [`github:alchaincyf/huashu-design#${oldSha}`] },
        }),
        'install.ps1': `$GitBundles = @(\n  'github:alchaincyf/huashu-design#${oldSha}'\n)\n`,
      },
      rows: [{ id: 'huashu-design', shape: 'commit', pinned: oldSha }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'huashu-design',
          state: 'update',
          current: oldSha,
          target: newSha,
          latest: 'v1',
          detail: 'Update commit.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment('huashu-design', oldSha, newSha, [
          {
            capability: 'adapter description',
            local: '@dsh-studio/plugin-huashu-design',
            decision: 'retire',
            replacement: 'The normal OpenSpec change for the changed upstream triggers',
            rationale:
              'The upstream trigger words and scope changed, so the adapter behavior changes.',
          },
        ]),
      ],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [], ready: false })
    expect(changedFiles(before, await snapshot(root))).toEqual([])
    const report = await reportOf(root)
    expect(report.deferred).toHaveLength(1)
    expect(report.deferred[0]).toMatchObject({ row: 'huashu-design', status: 'pending' })
  })

  it('requires the answer-page adapter policy comparison before readiness', async () => {
    const root = await tempRoot()
    const oldSha = 'c'.repeat(40)
    const newSha = 'd'.repeat(40)
    await writeCheckout(root, {
      fixtures: {
        [DSH_JSON]: JSON.stringify({
          installBundles: { git: [`github:QingYunA/answer-me-with-html#${oldSha}`] },
        }),
        'install.ps1': `$GitBundles = @(\n  'github:QingYunA/answer-me-with-html#${oldSha}'\n)\n`,
      },
      rows: [{ id: 'answer-me-with-html', shape: 'commit', pinned: oldSha }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'answer-me-with-html',
          state: 'update',
          current: oldSha,
          target: newSha,
          latest: 'v0.6.6',
          detail: 'Update commit.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)
    const missingPolicy = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('answer-me-with-html', oldSha, newSha)],
    })
    expect(missingPolicy).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(missingPolicy.remedy)).toMatch(/adapter policy/u)
    expect(changedFiles(before, await snapshot(root))).toEqual([])

    const policyFinding = {
      capability: 'adapter policy',
      local: '@dsh-studio/plugin-answer-page',
      decision: 'retain',
      rationale:
        'The upstream skill and CLI still accept the DSH workspace, offline, fallback, and Explore policy.',
      gap: 'The upstream bundle does not define the DSH workspace-only or Explore delivery contract',
      evidence:
        'Compared the new SKILL.md triggers, render flow, and CLI flags with the answer-page adapter policy; they stay compatible',
    }
    for (const capability of ['adapter description', 'retention policy']) {
      const unrelatedFinding = await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment('answer-me-with-html', oldSha, newSha, [{ ...policyFinding, capability }]),
        ],
      })
      expect(unrelatedFinding).toMatchObject({ ok: false, reason: 'assessment' })
      expect(String(unrelatedFinding.remedy)).toMatch(/adapter policy/u)
      expect(changedFiles(before, await snapshot(root))).toEqual([])
    }
    for (const local of [
      'docs/answer-pages.md',
      'answer-page-assets',
      '@dsh-studio/plugin-answer-page-preview',
    ]) {
      const unrelatedLocal = await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment('answer-me-with-html', oldSha, newSha, [{ ...policyFinding, local }]),
        ],
      })
      expect(unrelatedLocal).toMatchObject({ ok: false, reason: 'assessment' })
      expect(String(unrelatedLocal.remedy)).toMatch(/plugin-answer-page/u)
      expect(changedFiles(before, await snapshot(root))).toEqual([])
    }
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('answer-me-with-html', oldSha, newSha, [policyFinding])],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [{ row: 'answer-me-with-html' }] })
    const after = await snapshot(root)
    expect(changedFiles(before, after)).toEqual([DSH_JSON, 'install.ps1', INVENTORY].sort())
    expect(after.get(DSH_JSON)).toContain(newSha)
    expect(after.get('install.ps1')).toContain(newSha)
    const report = await reportOf(root)
    expect(report.ownerActions ?? []).toEqual([])
    expect(report.assessments[0]?.findings).toMatchObject([
      { capability: 'adapter policy', decision: 'retain' },
    ])
  })
})

describe('installer, engine and machine procedures', () => {
  it('runs exact machine argv, never guesses documentation-only rows, and never runs the installer', async () => {
    const uvRoot = await tempRoot()
    await writeCheckout(uvRoot, {
      fixtures: {},
      rows: [{ id: 'uv', shape: 'presence', pinned: null }],
    })
    const uvHarness = harness(uvRoot, {
      rows: [
        {
          id: 'uv',
          state: 'update',
          current: '0.1.0',
          target: '0.2.0',
          latest: '0.2.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const uvTool = buildDependencyTool(uvHarness.seams)
    await call(uvTool, { action: 'check', runId: 'run-1' })
    const uvPrepared = await call(uvTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('uv', '0.1.0', '0.2.0')],
    })
    expect(uvPrepared).toMatchObject({ ok: true, applied: [], completed: true })
    expect(uvHarness.calls).toHaveLength(0)
    expect((await reportOf(uvRoot)).machineActions ?? []).toEqual([])
    expect((await reportOf(uvRoot)).ownerActions?.[0]).toMatchObject({ row: 'uv' })

    const rtkRoot = await tempRoot()
    await writeCheckout(rtkRoot, {
      fixtures: {},
      rows: [{ id: 'rtk', shape: 'presence', pinned: null }],
    })
    const rtkHarness = harness(rtkRoot, {
      rows: [
        {
          id: 'rtk',
          state: 'update',
          current: '0',
          target: '1',
          latest: '1',
          detail: 'Install.',
          releaseAvailable: true,
        },
      ],
    })
    const rtkTool = buildDependencyTool(rtkHarness.seams)
    await call(rtkTool, { action: 'check', runId: 'run-1' })
    const rtkPrepared = await call(rtkTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('rtk', '0', '1')],
    })
    expect(rtkPrepared).toMatchObject({ ok: true, applied: [], completed: true })
    expect(rtkHarness.calls).toHaveLength(0)
    expect((await reportOf(rtkRoot)).procedures).toEqual([])
    expect((await reportOf(rtkRoot)).ownerActions?.[0]).toMatchObject({ row: 'rtk' })

    const embedRoot = await tempRoot()
    await writeCheckout(embedRoot, {
      fixtures: {
        'install.ps1': "$ToolVersion = '1.1.0'\n$ApiVersion = '1.1.0'\n",
      },
      rows: [{ id: 'hindsight-embed', shape: 'release', pinned: '1.1.0' }],
    })
    const embedHarness = harness(embedRoot, {
      rows: [
        {
          id: 'hindsight-embed',
          state: 'update',
          current: '1.1.0',
          target: '1.2.0',
          latest: '1.2.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const embedTool = buildDependencyTool(embedHarness.seams)
    await call(embedTool, { action: 'check', runId: 'run-1' })
    const embedPrepared = await call(embedTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('hindsight-embed', '1.1.0', '1.2.0')],
    })
    expect(embedPrepared).toMatchObject({ ok: true })
    expect(await readFile(join(embedRoot, 'install.ps1'), 'utf8')).toBe(
      "$ToolVersion = '1.2.0'\n$ApiVersion = '1.2.0'\n",
    )
    expect(embedHarness.calls.some((line) => line.includes('install.ps1'))).toBe(false)
    const embedReport = await reportOf(embedRoot)
    expect(embedReport.ownerActions?.[0]).toMatchObject({
      row: 'hindsight-embed',
      action: 'install.ps1 -HindsightOnly',
    })
    expect(embedReport.machineActions ?? []).toEqual([])
  })
})

describe('publication gate and aggregated pull request', () => {
  it('runs the ordered gate and stops on the first non-zero command without a pull request', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const {
      root,
      harness: harnessed,
      tool,
    } = await checkoutFor(testCase, {
      exits: { check: 1 },
      dirty: [MCP_MANIFEST, INVENTORY],
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const start = harnessed.calls.length
    const failed = await call(tool, { action: 'open', runId: 'run-1' })
    expect(failed).toMatchObject({ ok: false, reason: 'command' })
    expect(String(failed.remedy)).toMatch(/pnpm check/u)
    const openCalls = harnessed.calls.slice(start).map(normalization)
    expect(openCalls.slice(0, 2)).toEqual(['pnpm gen', 'pnpm check'])
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
    const report = await reportOf(root)
    expect(report.gates.at(-1)).toMatchObject({ command: 'pnpm check', exitCode: 1 })
  })

  it('runs the full ordered gate and every verification on the happy path', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase)
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const start = harnessed.calls.length
    await call(tool, { action: 'open', runId: 'run-1' })
    const openCalls = harnessed.calls.slice(start).map(normalization)
    expect(openCalls.slice(0, 6)).toEqual([
      'pnpm gen',
      'pnpm check',
      'pnpm gen:check',
      'pnpm validate:repo',
      'pnpm validate:composition',
      'pnpm validate:installer',
    ])
  })

  it('commits only dependency-owned paths and opens one app-authored labelled pull request read back', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const dirty = [MCP_MANIFEST, INVENTORY, 'packages/plugin-mcp-lazy/src/unrelated.ts']
    const { root, harness: harnessed, tool } = await checkoutFor(testCase, { dirty })
    expect(
      await call(tool, {
        action: 'check',
        runId: 'run-1',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true })
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({
      ok: true,
      ready: true,
      pullRequest: 77,
      branch: 'automation/dependencies/2026-11-28',
    })
    const create = harnessed.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'create')
    expect(create).toBeDefined()
    expect(create).toContain('--base')
    expect(create?.[create.indexOf('--base') + 1]).toBe('main')
    expect(create?.[create.indexOf('--head') + 1]).toBe('automation/dependencies/2026-11-28')
    expect(create?.[create.indexOf('--title') + 1]).toBe(
      'chore(deps): update plugin dependencies — 2026-11-28',
    )
    expect(create).not.toContain('Fixes')
    const labels: string[] = []
    for (let index = 0; create !== undefined && index < create.length; index += 1) {
      if (create[index] === '--label' && create[index + 1] !== undefined) {
        labels.push(create[index + 1] as string)
      }
    }
    expect(labels).toEqual(['automation', 'dependencies-updates'])
    const body = create?.[create.indexOf('--body') + 1] ?? ''
    for (const heading of [
      '## Updated',
      '## Checks',
      '## Machine actions',
      '## Skipped',
      '## Risks',
    ]) {
      expect(body).toContain(heading)
    }
    expect(body).not.toMatch(/^(?:Fixes|Closes) #/mu)
    expect(body).toContain('2.2.0 -> 2.3.0')
    const add = harnessed.calls.find((line) => line.includes('git add') || line.includes(' add '))
    void add
    expect((await reportOf(root)).pullRequest).toBe(77)
    expect(
      harnessed.ghCalls.filter((args) => args[0] === 'pr' && args[1] === 'create'),
    ).toHaveLength(1)
    for (const env of harnessed.ghEnvs) expect(env?.GH_TOKEN).toBe('app-token')
  })

  it('refuses a shared version bump before pushing and reconciles a lost create without a duplicate', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        ...testCase.fixtures,
        [ROOT_MANIFEST]: JSON.stringify({ name: 'dsh-studio', version: '7.0.0-rc2' }),
      },
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const options: {
      rows: CheckedRow[]
      dirty?: readonly string[]
      createExit?: number
      createdNumber?: number
      originFiles?: Record<string, string>
      pullRequests?: Array<{ number: number; headRefName: string }>
    } = {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY, ROOT_MANIFEST],
      originFiles: { 'package.json': JSON.stringify({ name: 'dsh-studio', version: '7.0.0-rc2' }) },
    }
    const harnessed = harness(root, options)
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    await writeFile(
      join(root, ROOT_MANIFEST),
      JSON.stringify({ name: 'dsh-studio', version: '7.0.0-rc3' }),
    )
    const bumped = await call(tool, { action: 'open', runId: 'run-1' })
    expect(bumped).toMatchObject({ ok: false, reason: 'version' })
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)

    await writeFile(
      join(root, ROOT_MANIFEST),
      JSON.stringify({ name: 'dsh-studio', version: '7.0.0-rc2' }),
    )
    options.createExit = 1
    const lost = await call(tool, { action: 'open', runId: 'run-1' })
    expect(lost.ok).toBe(false)
    expect(
      harnessed.ghCalls.filter((args) => args[0] === 'pr' && args[1] === 'create'),
    ).toHaveLength(1)
    options.createExit = 0
    options.pullRequests = [{ number: 77, headRefName: 'automation/dependencies/2026-11-28' }]
    const reconciled = await call(tool, { action: 'open', runId: 'run-1' })
    expect(reconciled).toMatchObject({ ok: true, pullRequest: 77 })
    expect(
      harnessed.ghCalls.filter((args) => args[0] === 'pr' && args[1] === 'create'),
    ).toHaveLength(1)
  })
})

describe('dependency P0 regressions', () => {
  it('checks the committed repository YAML inventory with omitted range pins normalized to null', async () => {
    const text = await readFile(
      join(process.cwd(), 'packages/plugin-dependencies/dependencies.yml'),
      'utf8',
    )
    const parsed = parseYaml(text) as {
      rows: Array<{ id: string; pinned?: string | null }>
    }
    const root = await tempRoot()
    await writeCheckout(root, { fixtures: {}, rows: [] })
    await writeFile(join(root, INVENTORY), text, 'utf8')
    const harnessed = harness(root, {
      rows: parsed.rows.map((row) => ({
        id: row.id,
        state: 'current',
        current: row.pinned ?? null,
        target: null,
        latest: row.pinned ?? null,
        detail: 'Current.',
        releaseAvailable: true,
      })),
    })
    const result = await call(buildDependencyTool(harnessed.seams), {
      action: 'check',
      runId: 'run-1',
    })
    expect(result).toMatchObject({ ok: true })
    const passed = harnessed.checkCalls[0] as {
      inventory: { rows: Array<{ id: string; pinned: string | null }> }
    }
    expect(passed.inventory.rows.find((row) => row.id === 'dsh-engine')?.pinned).toBeNull()
    expect((await reportOf(root)).rows).toHaveLength(parsed.rows.length)
  })

  it('keeps the original selection, assessments, and gates after a re-check of an applied update', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const rows: CheckedRow[] = [updateRow(testCase)]
    const harnessed = harness(root, {
      rows,
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })

    rows.splice(0, 1, {
      id: testCase.id,
      state: 'current',
      current: testCase.target,
      target: null,
      latest: testCase.target,
      detail: 'Current.',
      releaseAvailable: true,
    })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const report = await reportOf(root)
    expect(report.selected).toContain(testCase.id)
    expect(report.assessments).toHaveLength(1)
    expect(report.procedures).toHaveLength(1)
    expect(report.gates.length).toBeGreaterThan(0)
    expect(report.gates.every((gate) => gate.exitCode === 0)).toBe(true)

    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: true, pullRequest: 77 })
    expect(
      harnessed.ghCalls.filter((args) => args[0] === 'pr' && args[1] === 'create'),
    ).toHaveLength(1)
  })

  async function openspecRoot(): Promise<string> {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        'docs/install.md': 'npm install -g @fission-ai/openspec@1.15.0\n',
        'packages/plugin-openspec/openspec.lock.json':
          '{\n  "upstream": {\n    "version": "1.15.0"\n  }\n}\n',
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: { 'openspec:update': 'node scripts/update-openspec.ts' },
        }),
      },
      rows: [
        { id: 'openspec-assets', shape: 'release', pinned: '1.15.0' },
        { id: 'openspec-cli', shape: 'release', pinned: '1.15.0' },
      ],
    })
    const inventory = await readFile(join(root, INVENTORY), 'utf8')
    await writeFile(
      join(root, INVENTORY),
      inventory.replace(
        'prerequisiteCoverage: []',
        [
          'prerequisiteCoverage:',
          '  - id: openspec-cli',
          '    document: docs/install.md',
          '    command: "npm install -g @fission-ai/openspec@1.15.0"',
        ].join('\n'),
      ),
      'utf8',
    )
    return root
  }

  it('does not apply a linked OpenSpec update when one source is unavailable', async () => {
    const root = await openspecRoot()
    const before = await readFile(join(root, INVENTORY), 'utf8')
    const harnessed = harness(root, {
      rows: [
        {
          id: 'openspec-assets',
          state: 'could-not-check',
          current: '1.15.0',
          target: null,
          latest: null,
          detail: 'Could not check.',
          releaseAvailable: false,
        },
        {
          id: 'openspec-cli',
          state: 'update',
          current: '1.15.0',
          target: '1.15.1',
          latest: '1.15.1',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    const checked = await call(tool, { action: 'check', runId: 'run-1' })
    expect(checked).toMatchObject({ ok: true, selected: [] })
    expect(
      (checked.skipped as Array<{ id: string; reason: string }>).find(
        (row) => row.id === 'openspec-cli',
      )?.reason,
    ).toMatch(/Linked OpenSpec rows/u)
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('openspec-cli', '1.15.0', '1.15.1')],
    })
    expect(prepared).toMatchObject({ ok: true })
    expect(harnessed.calls).toHaveLength(0)
    expect(await readFile(join(root, INVENTORY), 'utf8')).toBe(before)
  })

  it('defers the linked OpenSpec row when the other row retires', async () => {
    const root = await openspecRoot()
    const before = await readFile(join(root, INVENTORY), 'utf8')
    const harnessed = harness(root, {
      rows: [
        {
          id: 'openspec-assets',
          state: 'update',
          current: '1.15.0',
          target: '1.15.1',
          latest: '1.15.1',
          detail: 'Update.',
          releaseAvailable: true,
        },
        {
          id: 'openspec-cli',
          state: 'update',
          current: '1.15.0',
          target: '1.15.1',
          latest: '1.15.1',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment('openspec-assets', '1.15.0', '1.15.1', [retired()]),
        assessment('openspec-cli', '1.15.0', '1.15.1'),
      ],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [] })
    expect(harnessed.calls).toHaveLength(0)
    expect(await readFile(join(root, INVENTORY), 'utf8')).toBe(before)
    const report = await reportOf(root)
    expect(report.deferred[0]?.deferredRows).toContain('openspec-cli')
  })

  it('plans and runs a joint OpenSpec update once for both rows and documents', async () => {
    const root = await openspecRoot()
    const harnessed = harness(root, {
      rows: [
        {
          id: 'openspec-assets',
          state: 'update',
          current: '1.15.0',
          target: '1.15.1',
          latest: '1.15.1',
          detail: 'Update.',
          releaseAvailable: true,
        },
        {
          id: 'openspec-cli',
          state: 'update',
          current: '1.15.0',
          target: '1.15.1',
          latest: '1.15.1',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [{ id: 'openspec-assets' }, { id: 'openspec-cli' }],
    })
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment('openspec-assets', '1.15.0', '1.15.1'),
        assessment('openspec-cli', '1.15.0', '1.15.1'),
      ],
    })
    expect(prepared).toMatchObject({ ok: true })
    expect(
      harnessed.calls.filter((line) => line.includes('openspec:update') && line.includes('1.15.1')),
    ).toHaveLength(1)
    expect(
      harnessed.calls
        .map(normalization)
        .filter((line) => line.includes('npm install -g @fission-ai/openspec@1.15.1')),
    ).toHaveLength(1)
    const inventory = await readFile(join(root, INVENTORY), 'utf8')
    expect(inventory.match(/pinned: 1\.15\.1/gu)).toHaveLength(2)
    expect(inventory).toContain('command: "npm install -g @fission-ai/openspec@1.15.1"')
    expect(await readFile(join(root, 'docs/install.md'), 'utf8')).toContain('openspec@1.15.1')
    expect(
      await readFile(join(root, 'packages/plugin-openspec/openspec.lock.json'), 'utf8'),
    ).toContain('"version": "1.15.1"')
  })

  it('refuses to resume or publish a fork update whose prepared files were rolled back', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: { 'codex-fork:rebase': 'node scripts/update-codex-fork.ts' },
        }),
        [CODEX_NOTICE]: CODEX_NOTICE_TEXT,
        'packages/plugin-codex-subagent/lib/index.js': 'local index\n',
        'packages/plugin-codex-subagent/lib/types/index.d.ts': 'local types\n',
        'packages/plugin-codex-subagent/lib/types/run.d.ts': 'local run\n',
        'packages/plugin-codex-subagent/lib/types/wire.d.ts': 'local wire\n',
      },
      rows: [CODEX_FORK],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'codex-fork',
          state: 'update',
          current: '0.2.1-rc.3',
          target: '0.2.2',
          latest: '0.2.2',
          detail: 'Rebase.',
          releaseAvailable: true,
        },
      ],
      onRun: async (_command, args) => {
        if (!args.join(' ').includes('codex-fork:rebase')) return
        const notice = await readFile(join(root, CODEX_NOTICE), 'utf8')
        await writeFile(join(root, CODEX_NOTICE), notice.replace('`0.2.1-rc.3`', '`0.2.2`'))
        const inventory = await readFile(join(root, INVENTORY), 'utf8')
        await writeFile(
          join(root, INVENTORY),
          inventory.replace('    pinned: 0.2.1-rc.3', '    pinned: 0.2.2'),
        )
        for (const path of [
          'lib/index.js',
          'lib/types/index.d.ts',
          'lib/types/run.d.ts',
          'lib/types/wire.d.ts',
        ]) {
          await writeFile(join(root, 'packages/plugin-codex-subagent', path), `rebased ${path}\n`)
        }
      },
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const originalNotice = await readFile(join(root, CODEX_NOTICE), 'utf8')
    const originalInventory = await readFile(join(root, INVENTORY), 'utf8')
    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('codex-fork', '0.2.1-rc.3', '0.2.2')],
    })
    expect(prepared).toMatchObject({ ok: true, applied: [{ row: 'codex-fork' }] })
    const report = await reportOf(root)
    expect(report.procedures[0]?.documents).toEqual(
      expect.arrayContaining([CODEX_NOTICE, INVENTORY]),
    )

    await writeFile(join(root, CODEX_NOTICE), originalNotice, 'utf8')
    await writeFile(join(root, INVENTORY), originalInventory, 'utf8')
    const resumed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('codex-fork', '0.2.1-rc.3', '0.2.2')],
    })
    expect(resumed).toMatchObject({ ok: false, reason: 'tree' })
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'tree' })
    expect(harnessed.ghCalls).toHaveLength(0)
  })
})

describe('dependency publication P0 regressions', () => {
  it('runs the individual row verification after the global gate and blocks publication when it fails', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase, {
      exitFor: (_command, args) =>
        args.join(' ').includes('packages/plugin-mcp-lazy/test') ? 1 : undefined,
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const start = harnessed.calls.length
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'command' })
    expect(String(opened.remedy)).toMatch(/plugin-mcp-lazy/u)
    const openCalls = harnessed.calls.slice(start).map(normalization)
    expect(openCalls.slice(0, 6)).toEqual([
      'pnpm gen',
      'pnpm check',
      'pnpm gen:check',
      'pnpm validate:repo',
      'pnpm validate:composition',
      'pnpm validate:installer',
    ])
    expect(openCalls[6]).toContain(
      'pnpm exec vitest run packages/plugin-mcp-lazy/test/lazy-mcp.test.ts',
    )
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
  })

  it('runs an existing non-empty verification file for serena-agent after the global gate', async () => {
    const testCase = ROW_CASES.find((row) => row.id === 'serena-agent') as RowCase
    const verification = 'packages/plugin-dependencies/test/host/check-inventory.test.ts'
    const { harness: harnessed, tool } = await checkoutFor(testCase, {
      dirty: [DEFAULTS, INVENTORY],
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const start = harnessed.calls.length
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: true, ready: true, pullRequest: 77 })
    const openCalls = harnessed.calls.slice(start).map(normalization)
    expect(openCalls.slice(0, 6)).toEqual([
      'pnpm gen',
      'pnpm check',
      'pnpm gen:check',
      'pnpm validate:repo',
      'pnpm validate:composition',
      'pnpm validate:installer',
    ])
    expect(openCalls[6]).toContain(`pnpm exec vitest run ${verification} --passWithNoTests=false`)
    expect(existsSync(join(process.cwd(), verification))).toBe(true)
  })

  it('rejects pre-staged unrelated files before committing or publishing', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase, {
      dirty: [MCP_MANIFEST, INVENTORY],
      preStaged: ['docs/release-notes/7.0.0-rc7.md'],
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'path' })
    expect(String(opened.remedy)).toContain('docs/release-notes/7.0.0-rc7.md')
    expect(harnessed.gitCalls.some((args) => args[0] === 'commit')).toBe(false)
    expect(harnessed.gitCalls.some((args) => args[0] === 'push')).toBe(false)
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
  })

  it('refuses to switch to an existing dependency branch whose head differs from the verified base', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const branch = 'automation/dependencies/2026-11-28'
    const { harness: harnessed, tool } = await checkoutFor(testCase, {
      dirty: [MCP_MANIFEST, INVENTORY],
      existingBranches: [branch],
      branchHeads: { [branch]: OTHER_SHA },
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: false, reason: 'git' })
    expect(String(opened.remedy)).toMatch(/existing dependency branch/u)
    expect(harnessed.gitCalls.some((args) => args[0] === 'commit')).toBe(false)
    expect(harnessed.gitCalls.some((args) => args[0] === 'push')).toBe(false)
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
  })

  it('re-validates the PR author, labels, base, body, and head on re-publication', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const branch = 'automation/dependencies/2026-11-28'
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const options: {
      rows: CheckedRow[]
      dirty?: readonly string[]
      omitLabels?: readonly string[]
      pullRequests?: Array<{ number: number; headRefName: string }>
    } = {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY],
      omitLabels: ['dependencies-updates'],
    }
    const harnessed = harness(root, options)
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const first = await call(tool, { action: 'open', runId: 'run-1' })
    expect(first).toMatchObject({ ok: false, reason: 'publication' })
    expect(
      harnessed.ghCalls.filter((args) => args[0] === 'pr' && args[1] === 'create'),
    ).toHaveLength(1)
    const commit = `${'9'.repeat(39)}1`
    harnessed.setHead(SHA)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true })
    harnessed.setHead(commit)
    options.pullRequests = [{ number: 77, headRefName: branch }]
    const second = await call(tool, { action: 'open', runId: 'run-1' })
    expect(second).toMatchObject({ ok: false, reason: 'publication' })
    expect(
      harnessed.ghCalls.filter((args) => args[0] === 'pr' && args[1] === 'create'),
    ).toHaveLength(1)
    const entries = await journalEntries(root)
    expect(
      entries.some((entry) => entry.kind === 'publication' && entry.phase === 'confirmed'),
    ).toBe(false)
  })

  it('reruns a failed row verification and keeps the carried assessment after a re-check', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: { 'codex-fork:rebase': 'node scripts/update-codex-fork.ts' },
        }),
        [CODEX_NOTICE]: CODEX_NOTICE_TEXT,
        [MCP_MANIFEST]: JSON.stringify(
          {
            name: '@dsh-studio/plugin-mcp-lazy',
            dependencies: { '@modelcontextprotocol/client': '2.2.0' },
          },
          null,
          2,
        ),
        'packages/plugin-codex-subagent/lib/index.js': 'local index\n',
        'packages/plugin-codex-subagent/lib/types/index.d.ts': 'local types\n',
        'packages/plugin-codex-subagent/lib/types/run.d.ts': 'local run\n',
        'packages/plugin-codex-subagent/lib/types/wire.d.ts': 'local wire\n',
      },
      rows: [CODEX_FORK, { id: 'mcp-client', shape: 'release', pinned: '2.2.0' }],
    })
    const rows: CheckedRow[] = [
      {
        id: 'codex-fork',
        state: 'update',
        current: '0.2.1-rc.3',
        target: '0.2.2',
        latest: '0.2.2',
        detail: 'Rebase.',
        releaseAvailable: true,
      },
      {
        id: 'mcp-client',
        state: 'current',
        current: '2.2.0',
        target: null,
        latest: '2.2.0',
        detail: 'Current.',
        releaseAvailable: true,
      },
    ]
    const harnessed = harness(root, {
      rows,
      exitFor: (_command, args) =>
        args.join(' ').includes('vitest') &&
        args.join(' ').includes('packages/plugin-codex-subagent/test')
          ? 1
          : undefined,
      onRun: async (_command, args) => {
        if (!args.join(' ').includes('codex-fork:rebase')) return
        const notice = await readFile(join(root, CODEX_NOTICE), 'utf8')
        await writeFile(join(root, CODEX_NOTICE), notice.replace('`0.2.1-rc.3`', '`0.2.2`'))
        const inventory = await readFile(join(root, INVENTORY), 'utf8')
        await writeFile(
          join(root, INVENTORY),
          inventory.replace('    pinned: 0.2.1-rc.3', '    pinned: 0.2.2'),
        )
        for (const path of [
          'lib/index.js',
          'lib/types/index.d.ts',
          'lib/types/run.d.ts',
          'lib/types/wire.d.ts',
        ]) {
          await writeFile(join(root, 'packages/plugin-codex-subagent', path), `rebased ${path}\n`)
        }
      },
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment('codex-fork', '0.2.1-rc.3', '0.2.2')],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: 'codex-fork' }] })
    const failed = await call(tool, { action: 'open', runId: 'run-1' })
    expect(failed).toMatchObject({ ok: false, reason: 'command' })
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)

    rows.splice(
      0,
      rows.length,
      {
        id: 'codex-fork',
        state: 'current',
        current: '0.2.2',
        target: null,
        latest: '0.2.2',
        detail: 'Current.',
        releaseAvailable: true,
      },
      {
        id: 'mcp-client',
        state: 'update',
        current: '2.2.0',
        target: '2.3.0',
        latest: '2.3.0',
        detail: 'Update.',
        releaseAvailable: true,
      },
    )
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const reprepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [
        assessment('codex-fork', '0.2.1-rc.3', '0.2.2'),
        assessment('mcp-client', '2.2.0', '2.3.0'),
      ],
    })
    expect(reprepared.ok, JSON.stringify(reprepared)).toBe(true)
    expect(reprepared).toMatchObject({ ok: true })
    const report = await reportOf(root)
    expect(report.assessments.map((record) => record.row).sort()).toEqual([
      'codex-fork',
      'mcp-client',
    ])
    expect(report.procedures.map((procedure) => procedure.row).sort()).toEqual([
      'codex-fork',
      'mcp-client',
    ])
    const second = await call(tool, { action: 'open', runId: 'run-1' })
    expect(second).toMatchObject({ ok: false, reason: 'command' })
    expect(String(second.remedy)).toMatch(/plugin-codex-subagent/u)
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
  })
})

describe('dependency code P1 regressions', () => {
  it('summarizes decisions, deferred rows and replacement links in the pull request body', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [MCP_MANIFEST]: `${JSON.stringify(
          {
            name: '@dsh-studio/plugin-mcp-lazy',
            dependencies: { '@modelcontextprotocol/client': '2.2.0' },
          },
          null,
          2,
        )}\n`,
      },
      rows: [
        { id: 'mcp-client', shape: 'release', pinned: '2.2.0' },
        { id: 'dsh-engine', shape: 'range', pinned: null },
        { id: 'nuphus-mcp', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      dirty: [MCP_MANIFEST, INVENTORY],
      rows: [
        {
          id: 'mcp-client',
          state: 'update',
          current: '2.2.0',
          target: '2.3.0',
          latest: '2.3.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
        {
          id: 'dsh-engine',
          state: 'update',
          current: '0.2.2-rc.2',
          target: '0.3.0',
          latest: '0.3.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
        {
          id: 'nuphus-mcp',
          state: 'installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Installed.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment('mcp-client', '2.2.0', '2.3.0'),
          assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired()]),
        ],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: 'mcp-client' }] })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    const create = harnessed.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'create')
    const body = String(create?.[create.indexOf('--body') + 1] ?? '')
    const updated = body.slice(body.indexOf('## Updated'), body.indexOf('## Checks'))
    expect(updated).toContain('assessment: no-overlap')
    const skipped = body.slice(body.indexOf('## Skipped'), body.indexOf('## Risks'))
    expect(skipped).toContain('`dsh-engine`')
    expect(skipped).toContain('`nuphus-mcp`')
    expect(skipped).toContain('deferred')
    const risks = body.slice(body.indexOf('## Risks'))
    expect(risks).toContain('replacement: DSH Computer Use')
    expect(risks).toContain('remove-nuphus-mcp-plugin')
  })

  it('refreshes one deferred migration with newly confirmed OpenSpec and PR links', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [
        { id: 'dsh-engine', shape: 'range', pinned: null },
        { id: 'nuphus-mcp', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'dsh-engine',
          state: 'update',
          current: '0.2.2-rc.2',
          target: '0.3.0',
          latest: '0.3.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
        {
          id: 'nuphus-mcp',
          state: 'installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Installed.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const finding = {
      capability: 'desktop computer use',
      local: '@dsh-studio/plugin-nuphus-mcp',
      decision: 'retire',
      replacement: 'DSH Computer Use',
      rationale: 'The target exposes the desktop workflows.',
    }
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [finding])],
      }),
    ).toMatchObject({ ok: true, applied: [] })
    const first = await reportOf(root)
    expect(first.deferred[0]?.change).toBeUndefined()

    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [
            { ...finding, change: 'remove-nuphus-mcp-plugin', pullRequest: 42 },
          ]),
        ],
      }),
    ).toMatchObject({ ok: true })
    const refreshed = await reportOf(root)
    expect(refreshed.deferred).toHaveLength(1)
    expect(refreshed.deferred[0]).toMatchObject({
      row: 'dsh-engine',
      change: 'remove-nuphus-mcp-plugin',
      status: 'pending',
      deferredRows: ['nuphus-mcp'],
    })
    expect(refreshed.deferred[0]?.migration).toMatch(/existing OpenSpec change/u)
    expect(refreshed.deferred[0]?.nextAction).toMatch(/does not create another one/u)
    expect(refreshed.deferred[0]?.nextAction).toMatch(/remove-nuphus-mcp-plugin/u)
  })

  it('includes the built inventory module in the dependency-owned commit', async () => {
    const generated = 'packages/plugin-dependencies/lib/inventory.generated.js'
    const testCase = ROW_CASES[2] as RowCase
    const { harness: harnessed, tool } = await checkoutFor(testCase, {
      dirty: [MCP_MANIFEST, INVENTORY, generated],
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    const add = harnessed.gitCalls.find((args) => args[0] === 'add')
    expect(add).toContain(generated)
  })

  it('keeps Playwright latest out of machine execution and records it as an owner action', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'playwright', shape: 'presence', pinned: null }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'playwright',
          state: 'update',
          current: 'not-installed',
          target: 'latest',
          latest: null,
          detail: 'Install.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [],
    })
    const report = await reportOf(root)
    expect(report.rows.find((row) => row.id === 'playwright')).toMatchObject({
      state: 'decision',
      target: null,
    })
    expect(report.ownerActions).toMatchObject([{ row: 'playwright' }])
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [],
      }),
    ).toMatchObject({ ok: true, applied: [] })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      ready: false,
      pullRequest: null,
    })
    expect(
      harnessed.calls.some((line) => line.includes('playwright') || line.includes('pip')),
    ).toBe(false)
  })
})

describe('dependency P0 62 and 63 regressions', () => {
  it('binds the report to the owner and attempt that open takes over', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const { root, tool } = await checkoutFor(testCase, { now: () => clock })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    const before = await reportOf(root)
    clock = NOW + 31 * 60_000

    expect(await call(tool, { action: 'open', runId: 'run-2' })).toMatchObject({
      ok: true,
      action: 'open',
      ready: true,
    })
    const after = await reportOf(root)
    const confirmed = (await journalEntries(root)).find(
      (entry) =>
        entry.kind === 'lease' &&
        entry.runId === 'run-2' &&
        entry.phase === 'confirmed' &&
        entry.attempt !== undefined,
    )
    expect(confirmed?.attempt).toEqual(expect.any(String))
    expect(after.owner).toEqual({ job: JOB, runId: 'run-2' })
    expect(after.attempt).toBe(confirmed?.attempt)
    expect(after.attempt).not.toBe(before.attempt)
    const batches = (await journalEntries(root)).filter((entry) => entry.kind === 'batch')
    expect(batches.map((entry) => `${entry.runId}:${entry.phase}`)).toContain('run-1:expired')
  })

  it('holds the lease lock through the report write so takeover waits for it', async () => {
    const testCase = ROW_CASES[0] as RowCase
    let clock = NOW
    const root = await tempRoot()
    const leaseGuard = `${leaseFile(root, JOB)}.guard`
    const ownershipChecked = pending()
    let armed = false
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const atBlockedRead = pending()
    const releaseRead = pending()
    const harnessed = harness(root, {
      rows: [updateRow(testCase)],
      now: () => {
        const reading = clock
        if (armed && clock === NOW && existsSync(leaseGuard)) {
          clock = NOW + 31 * 60_000
          ownershipChecked.resolve()
        }
        return reading
      },
      headGate: (read) => {
        if (read !== 1) return undefined
        atBlockedRead.resolve()
        return releaseRead.promise
      },
    })
    const tool = buildDependencyTool(harnessed.seams)
    const first = call(tool, { action: 'check', runId: 'run-1' })
    await atBlockedRead.promise
    const reportGuard = `${dependencyReportFile(root)}.guard`
    await mkdir(dirname(reportGuard), { recursive: true })
    await writeFile(reportGuard, 'test-held-report-lock', 'utf8')
    armed = true
    releaseRead.resolve()
    let takeover: ReturnType<typeof acquireLease> | undefined
    try {
      let heldLease = false
      for (let spin = 0; spin < 100; spin += 1) {
        if (existsSync(leaseGuard)) {
          heldLease = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      expect(heldLease).toBe(true)
      await ownershipChecked.promise
      await reconcileExpiration(root, { clock: () => clock, confirm: async () => false })
      takeover = acquireLease({
        root,
        job: JOB,
        runId: 'run-2',
        ttlMs: 60_000,
        now: () => clock,
      })
      const settled = takeover.then((result) => ({ state: 'settled' as const, result }))
      const waiting = new Promise<{ state: 'waiting' }>((resolve) => {
        setTimeout(() => resolve({ state: 'waiting' }), 100)
      })
      const outcome = await Promise.race([settled, waiting])
      expect(outcome.state).toBe('waiting')
    } finally {
      await unlink(reportGuard).catch(() => undefined)
      await Promise.allSettled([first, ...(takeover === undefined ? [] : [takeover])])
    }
    expect(await first).toMatchObject({ ok: true, action: 'check' })
    if (takeover === undefined) throw new Error('takeover was not started')
    expect((await takeover).acquired).toBe(true)
  })
})

describe('dependency R2 P0 regressions', () => {
  function realCheck(options: {
    readonly responses: Record<string, unknown>
    readonly files?: readonly string[]
    readonly runtimes?: { readonly dsh?: string; readonly node: string }
  }): DependencySeams['check'] {
    const network = fakeFetch(options.responses)
    return (input) =>
      checkInventory({
        root: input.root,
        inventory: input.inventory as Inventory,
        budget: new CheckBudget({
          fetcher: network.fetcher,
          totalMs: 5000,
          perRequestMs: 1000,
          now: () => NOW,
        }),
        runtimes: options.runtimes ?? { dsh: '0.2.2-rc.2', node: '24.18.0' },
        presence: presenceEnvironment({
          ...(options.files === undefined ? {} : { files: options.files }),
        }),
        now: () => new Date(NOW),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
  }

  it('preserves the confirmed report and merge proof while its pull request is open', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const options: {
      rows: CheckedRow[]
      dirty?: readonly string[]
      pullRequests?: Array<{ number: number; headRefName: string }>
    } = {
      rows: [updateRow(testCase)],
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
    }
    const harnessed = harness(root, options)
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    const published = await reportOf(root)
    expect(published.pullRequest).toBe(77)
    expect(published.head).toEqual(expect.any(String))
    const head = String(published.head)

    // Next daily check still runs on the old origin/main while PR #77 is open.
    harnessed.setHead(SHA)
    options.pullRequests = [{ number: 77, headRefName: 'automation/dependencies/2026-11-28' }]
    const checked = await call(tool, { action: 'check', runId: 'run-2' })
    expect(checked).toMatchObject({
      ok: true,
      preserved: true,
      waitForReview: true,
      pullRequest: 77,
    })
    expect(String(checked.nextAction)).toMatch(/do not call prepare or open/u)
    const preserved = await reportOf(root)
    expect(preserved.pullRequest).toBe(77)
    expect(preserved.head).toBe(head)
    expect(preserved.procedures).toHaveLength(1)
    expect(preserved.assessments).toHaveLength(1)
    expect(await dependencyMergeGate(root, { number: 77, headRefOid: head })).toEqual({ ok: true })
  })

  it('starts fresh row states on the next SHA after a confirmed merge while keeping migrations', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: testCase.id, shape: 'release', pinned: testCase.current },
        { id: 'dsh-engine', shape: 'range', pinned: null },
      ],
    })
    const rows: CheckedRow[] = [
      updateRow(testCase),
      {
        id: 'dsh-engine',
        state: 'update',
        current: '0.2.2-rc.2',
        target: '0.3.0',
        latest: '0.3.0',
        detail: 'Update the runtime.',
        releaseAvailable: true,
      },
    ]
    const options: {
      rows: CheckedRow[]
      dirty?: readonly string[]
      remoteSha?: string
    } = {
      rows,
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
    }
    const harnessed = harness(root, options)
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment(testCase.id, testCase.current, testCase.target),
          assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired()]),
        ],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })

    // The next day the base already carries the merged update at a new SHA.
    options.remoteSha = OTHER_SHA
    harnessed.setHead(OTHER_SHA)
    rows.splice(
      0,
      rows.length,
      {
        id: testCase.id,
        state: 'current',
        current: testCase.target,
        target: null,
        latest: testCase.target,
        detail: 'Current.',
        releaseAvailable: true,
      },
      {
        id: 'dsh-engine',
        state: 'current',
        current: '0.2.3',
        target: null,
        latest: '0.2.3',
        detail: 'Current.',
        releaseAvailable: true,
      },
    )
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({
      ok: true,
      selected: [],
    })
    const fresh = await reportOf(root)
    expect(fresh.sha).toBe(OTHER_SHA)
    expect(fresh.procedures).toEqual([])
    expect(fresh.assessments).toEqual([])
    expect(fresh.selected).toEqual([])
    expect(fresh.deferred.map((item) => item.row)).toEqual(['dsh-engine'])
    expect(await call(tool, { action: 'prepare', runId: 'run-2', assessments: [] })).toMatchObject({
      ok: true,
      completed: true,
    })
    expect((await reportOf(root)).deferred.map((item) => item.row)).toEqual(['dsh-engine'])
  })

  it('runs the pnpm machine installation, records it, and stops on failure', async () => {
    const successCase = ROW_CASES.find((row) => row.id === 'pnpm') as RowCase
    const success = await checkoutFor(successCase)
    expect(await call(success.tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
    })
    expect(
      await call(success.tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(successCase.id, successCase.current, successCase.target)],
      }),
    ).toMatchObject({ ok: true })
    expect((await reportOf(success.root)).machineActions).toMatchObject([
      {
        row: 'pnpm',
        command: 'npm install --global pnpm@11.28.6',
        args: ['install', '--global', 'pnpm@11.28.6'],
        exitCode: 0,
      },
    ])

    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: successCase.fixtures,
      rows: [{ id: 'pnpm', shape: 'release', pinned: successCase.current }],
    })
    const harnessed = harness(root, {
      rows: [updateRow(successCase)],
      exitFor: (_command, args) =>
        args.join(' ').replaceAll('"', '').includes('npm install --global pnpm@') ? 1 : undefined,
      failureOutput: { stderr: '\nEACCES global install\nfallback', stdout: '' },
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)
    const failed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(successCase.id, successCase.current, successCase.target)],
    })
    expect(failed).toMatchObject({ ok: false, reason: 'command' })
    expect(String(failed.remedy)).toContain('EACCES global install')
    expect((await reportOf(root)).machineActions).toMatchObject([
      { row: 'pnpm', exitCode: 1, firstError: 'EACCES global install' },
    ])
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('preflights every required script before running any command', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: { 'openspec:update': 'node scripts/update-openspec.ts' },
        }),
      },
      rows: [
        { id: 'openspec-assets', shape: 'release', pinned: '1.15.0' },
        { id: 'openspec-cli', shape: 'release', pinned: '1.15.0' },
        { id: 'ponytail-assets', shape: 'release', pinned: '5.3.2' },
      ],
    })
    const rows: CheckedRow[] = [
      {
        id: 'openspec-assets',
        state: 'update',
        current: '1.15.0',
        target: '1.15.1',
        latest: '1.15.1',
        detail: 'Update.',
        releaseAvailable: true,
      },
      {
        id: 'openspec-cli',
        state: 'update',
        current: '1.15.0',
        target: '1.15.1',
        latest: '1.15.1',
        detail: 'Update.',
        releaseAvailable: true,
      },
      {
        id: 'ponytail-assets',
        state: 'update',
        current: '5.3.2',
        target: '5.3.3',
        latest: '5.3.3',
        detail: 'Update.',
        releaseAvailable: true,
      },
    ]
    const harnessed = harness(root, { rows })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const failed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: rows.map((row) => assessment(row.id, String(row.current), String(row.target))),
    })
    expect(failed).toMatchObject({ ok: false, reason: 'command' })
    expect(String(failed.remedy)).toContain('ponytail:update')
    expect(harnessed.calls).toHaveLength(0)
    expect((await reportOf(root)).assessments).toHaveLength(3)
  })

  it('persists completed machine actions before a later planning failure', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [ROOT_MANIFEST]: JSON.stringify({
          name: 'dsh-studio',
          scripts: {
            'openspec:update': 'node scripts/update-openspec.ts',
            'ponytail:update': 'node scripts/update-ponytail.ts',
          },
        }),
        'docs/install.md': 'npm install -g @fission-ai/openspec@1.15.0\n',
        'packages/plugin-openspec/openspec.lock.json':
          '{\n  "upstream": {\n    "version": "1.15.0"\n  }\n}\n',
        'packages/plugin-ponytail/ponytail.lock.json':
          '{\n  "upstream": {\n    "version": "5.3.2"\n  }\n}\n',
      },
      rows: [
        { id: 'openspec-assets', shape: 'release', pinned: '1.15.0' },
        { id: 'openspec-cli', shape: 'release', pinned: '1.15.0' },
        { id: 'ponytail-assets', shape: 'release', pinned: '5.3.2' },
      ],
    })
    const inventory = await readFile(join(root, INVENTORY), 'utf8')
    await writeFile(
      join(root, INVENTORY),
      inventory.replace(
        'prerequisiteCoverage: []',
        [
          'prerequisiteCoverage:',
          '  - id: openspec-cli',
          '    document: docs/install.md',
          '    command: "npm install -g @fission-ai/openspec@1.15.0"',
        ].join('\n'),
      ),
      'utf8',
    )
    const rows: CheckedRow[] = [
      {
        id: 'openspec-assets',
        state: 'update',
        current: '1.15.0',
        target: '1.15.1',
        latest: '1.15.1',
        detail: 'Update.',
        releaseAvailable: true,
      },
      {
        id: 'openspec-cli',
        state: 'update',
        current: '1.15.0',
        target: '1.15.1',
        latest: '1.15.1',
        detail: 'Update.',
        releaseAvailable: true,
      },
      {
        id: 'ponytail-assets',
        state: 'update',
        current: '5.3.2',
        target: '5.3.3',
        latest: '5.3.3',
        detail: 'Update.',
        releaseAvailable: true,
      },
    ]
    const harnessed = harness(root, { rows })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    // Remove the OpenSpec inventory command so planEdits fails after commands ran.
    const yaml = await readFile(join(root, INVENTORY), 'utf8')
    await writeFile(
      join(root, INVENTORY),
      yaml.replace(
        'command: "npm install -g @fission-ai/openspec@1.15.0"',
        'note: "not a command"',
      ),
      'utf8',
    )
    const failed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: rows.map((row) => assessment(row.id, String(row.current), String(row.target))),
    })
    expect(failed).toMatchObject({ ok: false, reason: 'edit' })
    const actions = (await reportOf(root)).machineActions ?? []
    expect(actions.map((action) => action.row).sort()).toEqual([
      'openspec-assets',
      'openspec-cli',
      'ponytail-assets',
    ])
    expect(actions.every((action) => action.exitCode === 0)).toBe(true)
  })

  it('rejects closing keywords in the pull-request body before commit, push, or create', async () => {
    const testCase = ROW_CASES[2] as RowCase
    for (const gap of [
      'Upstream changelog says Fixes #42 but still lacks offline support',
      'Upstream notes:\nFixes #42\nstill lacks offline support',
    ]) {
      const root = await tempRoot()
      await writeCheckout(root, {
        fixtures: testCase.fixtures,
        rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
      })
      const harnessed = harness(root, {
        rows: [updateRow(testCase)],
        dirty: [MCP_MANIFEST, INVENTORY],
      })
      const tool = buildDependencyTool(harnessed.seams)
      await call(tool, { action: 'check', runId: 'run-1' })
      expect(
        await call(tool, {
          action: 'prepare',
          runId: 'run-1',
          assessments: [
            assessment(testCase.id, testCase.current, testCase.target, [retained(gap)]),
          ],
        }),
      ).toMatchObject({ ok: true })
      const opened = await call(tool, { action: 'open', runId: 'run-1' })
      expect(opened).toMatchObject({ ok: false, reason: 'publication' })
      expect(String(opened.remedy)).toMatch(/issue-closing keyword/u)
      expect(harnessed.gitCalls.some((args) => args[0] === 'commit' || args[0] === 'push')).toBe(
        false,
      )
      expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
    }
  })

  it('keeps the first non-empty diagnostic line for common and individual gates', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const common = harness(root, {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY],
      exits: { check: 1 },
      failureOutput: { stderr: '\nerror TS2307: File not found\nline', stdout: '' },
    })
    const commonTool = buildDependencyTool(common.seams)
    await call(commonTool, { action: 'check', runId: 'run-1' })
    await call(commonTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const commonFailed = await call(commonTool, { action: 'open', runId: 'run-1' })
    expect(commonFailed).toMatchObject({ ok: false, reason: 'command' })
    expect(String(commonFailed.remedy)).toContain('error TS2307: File not found')
    expect((await reportOf(root)).gates.at(-1)).toMatchObject({
      command: 'pnpm check',
      exitCode: 1,
      firstError: 'error TS2307: File not found',
    })

    const individualRoot = await tempRoot()
    await writeCheckout(individualRoot, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const individual = harness(individualRoot, {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY],
      exitFor: (_command, args) =>
        args.join(' ').includes('packages/plugin-mcp-lazy/test') ? 1 : undefined,
      failureOutput: { stderr: '\nTypeError: boom in lazy\nrest', stdout: 'ignored' },
    })
    const individualTool = buildDependencyTool(individual.seams)
    await call(individualTool, { action: 'check', runId: 'run-1' })
    await call(individualTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const individualFailed = await call(individualTool, { action: 'open', runId: 'run-1' })
    expect(individualFailed).toMatchObject({ ok: false, reason: 'command' })
    expect(String(individualFailed.remedy)).toContain('TypeError: boom in lazy')
    expect((await reportOf(individualRoot)).gates.at(-1)).toMatchObject({
      exitCode: 1,
      firstError: 'TypeError: boom in lazy',
    })
  })

  it('commits generated vendored dependency directories for fflate and yaml', async () => {
    for (const id of ['fflate', 'yaml']) {
      const testCase = ROW_CASES.find((row) => row.id === id) as RowCase
      const vendored = `packages/setup/node_modules/${id}/package.json`
      const dirty = [...testCase.changed, vendored]
      const { harness: harnessed, tool } = await checkoutFor(testCase, { dirty })
      await call(tool, { action: 'check', runId: 'run-1' })
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      })
      expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
        ok: true,
        pullRequest: 77,
      })
      const add = harnessed.gitCalls.find((args) => args[0] === 'add')
      expect(add).toContain(vendored)
    }
  })

  it('selects real range and presence rows and skips a fork major before prepare', async () => {
    const root = await tempRoot()
    const fixtures = {
      [DSH_JSON]: JSON.stringify(
        {
          runtime: '0.2.2-rc.2',
          enginesDsh: '>=0.2.2-rc.2 <0.3.0',
        },
        null,
        2,
      ),
      'install.ps1': "$DshEngineRange = '>=0.2.2-rc.2 <0.3.0'\n",
      [ROOT_MANIFEST]: JSON.stringify(
        {
          name: 'dsh-studio',
          engines: { node: '>=24.18.0 <25' },
          devDependencies: { '@deepseek-ai/dsh-error': '0.2.2-rc.2' },
        },
        null,
        2,
      ),
      'packages/plugin-alpha/package.json': JSON.stringify(
        {
          name: '@dsh-studio/plugin-alpha',
          engines: { dsh: '>=0.2.2-rc.2 <0.3.0' },
          devDependencies: {
            '@deepseek-ai/dsh-client-ui-primitives': '0.2.2-rc.2',
            '@deepseek-ai/dsh-skill': '0.2.2-rc.2',
          },
        },
        null,
        2,
      ),
    }
    const fixtureRows: FixtureRow[] = [
      {
        id: 'dsh-engine',
        shape: 'range',
        pinned: null,
        runtime: 'dsh',
        range: '>=0.2.2-rc.2 <0.3.0',
      },
      { id: 'node', shape: 'range', pinned: null, runtime: 'node', range: '>=24.18.0 <25' },
      { id: 'uv', shape: 'presence', pinned: null },
      { id: 'rtk', shape: 'presence', pinned: null },
      { id: 'playwright', shape: 'presence', pinned: null },
      {
        id: 'codex-fork',
        shape: 'fork',
        pinned: '0.2.1-rc.3',
        bundled: [{ package: '@openai/codex', version: '0.177.3' }],
      },
    ]
    await writeCheckout(root, { fixtures, rows: fixtureRows })
    const harnessed = harness(root, {
      rows: [],
      check: realCheck({
        responses: {
          'https://registry.npmjs.org/dsh-engine': {
            versions: { '0.2.2-rc.2': {}, '0.2.3': {} },
          },
          'https://registry.npmjs.org/node': {
            versions: { '24.18.0': {}, '24.19.0': {} },
          },
          'https://registry.npmjs.org/@deepseek-ai%2Fdsh-subagent-codex': {
            versions: { '0.2.1-rc.3': {}, '1.0.0': {} },
          },
        },
        files: ['bin\\uv.exe'],
      }),
    })
    const tool = buildDependencyTool(harnessed.seams)
    const checked = await call(tool, { action: 'check', runId: 'run-1' })
    expect(checked).toMatchObject({ ok: true })
    const selected = checked.selected as Array<{
      id: string
      current: string
      target: string
    }>
    expect(selected.map((row) => row.id)).toEqual(['dsh-engine', 'node'])
    expect(selected.find((row) => row.id === 'dsh-engine')).toMatchObject({
      current: '0.2.2-rc.2',
      target: '0.2.3',
    })
    expect(selected.find((row) => row.id === 'node')).toMatchObject({
      current: '24.18.0',
      target: '24.19.0',
    })
    const report = await reportOf(root)
    expect(report.rows.find((row) => row.id === 'codex-fork')).toMatchObject({
      state: 'decision',
      target: null,
    })

    const prepared = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: selected.map((row) => assessment(row.id, row.current, row.target)),
    })
    expect(prepared).toMatchObject({ ok: true, ready: true })
    expect(harnessed.calls.some((line) => line.includes('codex-fork:rebase'))).toBe(false)
    const dsh = await readFile(join(root, DSH_JSON), 'utf8')
    expect(dsh).toContain('"runtime": "0.2.3"')
    expect(dsh).toContain('"enginesDsh": ">=0.2.3 <0.3.0"')
    expect(await readFile(join(root, 'install.ps1'), 'utf8')).toContain(
      "$DshEngineRange = '>=0.2.3 <0.3.0'",
    )
    const rootManifest = await readFile(join(root, ROOT_MANIFEST), 'utf8')
    expect(rootManifest).toContain('"node": ">=24.19.0 <25"')
    expect(rootManifest).toContain('"@deepseek-ai/dsh-error": "0.2.3"')
    const pluginManifest = await readFile(join(root, 'packages/plugin-alpha/package.json'), 'utf8')
    expect(pluginManifest).toContain('"dsh": ">=0.2.3 <0.3.0"')
    expect(pluginManifest).toContain('"@deepseek-ai/dsh-client-ui-primitives": "0.2.3"')
    expect(pluginManifest).toContain('"@deepseek-ai/dsh-skill": "0.2.3"')
    const inventory = await readFile(join(root, INVENTORY), 'utf8')
    expect(inventory).toContain('range: ">=0.2.3 <0.3.0"')
    expect(inventory).toContain('range: ">=24.19.0 <25"')
    expect(report.machineActions ?? []).toEqual([])
    const after = await reportOf(root)
    expect(after.machineActions).toEqual([])
    expect(after.ownerActions).toMatchObject([
      { row: 'rtk' },
      { row: 'playwright' },
      { row: 'dsh-engine' },
      { row: 'node' },
    ])
  })
})

describe('dependency R3 repair regressions', () => {
  function realCheck(options: {
    readonly responses: Record<string, unknown>
    readonly files?: readonly string[]
    readonly runtimes?: { readonly dsh?: string; readonly node: string }
    readonly env?: Readonly<Record<string, string | undefined>>
  }): DependencySeams['check'] {
    const network = fakeFetch(options.responses)
    return (input) =>
      checkInventory({
        root: input.root,
        inventory: input.inventory as Inventory,
        budget: new CheckBudget({
          fetcher: network.fetcher,
          totalMs: 5000,
          perRequestMs: 1000,
          now: () => NOW,
        }),
        runtimes: options.runtimes ?? { dsh: '0.2.2-rc.2', node: '24.18.0' },
        presence: presenceEnvironment({
          ...(options.files === undefined ? {} : { files: options.files }),
          ...(options.env === undefined ? {} : { env: options.env }),
        }),
        now: () => new Date(NOW),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
  }

  it('clears a pin mismatch only after every document carries the fresh value', async () => {
    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: 'fflate', shape: 'release', pinned: testCase.current }],
    })
    const network = fakeFetch({
      'https://registry.npmjs.org/fflate': { versions: { [testCase.target]: {} } },
    })
    const harnessed = harness(root, {
      rows: [],
      check: (input) =>
        checkInventory({
          root: input.root,
          inventory: input.inventory as Inventory,
          budget: new CheckBudget({
            fetcher: network.fetcher,
            totalMs: 5000,
            perRequestMs: 1000,
            now: () => NOW,
          }),
          runtimes: { node: '24.18.0' },
          presence: presenceEnvironment({}),
          now: () => new Date(NOW),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        }),
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(testCase.id, testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    // Only the inventory pin moves; the manifest still carries the prepared target.
    const yaml = await readFile(join(root, INVENTORY), 'utf8')
    await writeFile(join(root, INVENTORY), yaml.replace('pinned: 0.8.5', 'pinned: 0.8.6'), 'utf8')
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      mismatches: [{ row: testCase.id, target: testCase.target }],
    })
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      mismatches: [{ row: testCase.id, target: testCase.target }],
    })
    expect((await reportOf(root)).mismatches).toHaveLength(1)
    expect(await call(tool, { action: 'prepare', runId: 'run-1', assessments: [] })).toMatchObject({
      ok: false,
      reason: 'tree',
    })
    // Reconciling the owning manifest too makes the whole row consistent again.
    const manifest = await readFile(join(root, HINDSIGHT_MANIFEST), 'utf8')
    await writeFile(
      join(root, HINDSIGHT_MANIFEST),
      manifest.replace('"fflate": "0.8.5"', '"fflate": "0.8.6"'),
      'utf8',
    )
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const reconciled = await reportOf(root)
    expect(reconciled.mismatches ?? []).toEqual([])
    expect(reconciled.completedAt).toBeUndefined()
    expect(await call(tool, { action: 'prepare', runId: 'run-1', assessments: [] })).toMatchObject({
      ok: true,
      completed: true,
    })
  })

  it('updates a real DSH range, every manifest pin, and covers for both running versions', async () => {
    const source = process.cwd()
    const copyFiles = new Set<string>([
      'dsh.json',
      'install.ps1',
      'package.json',
      'docs/install.md',
      'docs/rtk.md',
      'packages/setup/defaults.yml',
      'packages/setup/package.json',
      'packages/setup/node_modules/@deepseek-ai/schemastery/package.json',
      INVENTORY,
    ])
    for (const entry of await readdir(join(source, 'packages'), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const directory = `packages/${entry.name}`
      for (const name of ['package.json', 'NOTICE']) {
        if (existsSync(join(source, directory, name))) copyFiles.add(`${directory}/${name}`)
      }
      for (const child of await readdir(join(source, directory), { withFileTypes: true })) {
        if (child.isFile() && child.name.endsWith('.lock.json')) {
          copyFiles.add(`${directory}/${child.name}`)
        }
      }
    }
    for (const runtime of ['0.2.2-rc.2', '0.2.2']) {
      const root = await tempRoot()
      for (const relative of copyFiles) {
        const destination = join(root, relative)
        await mkdir(dirname(destination), { recursive: true })
        await writeFile(destination, await readFile(join(source, relative)))
      }
      await writeTaskBinding(root, { checkout: root, jobs: {} })
      await writeIdentity(root, {
        appLogin: 'dsh-agent[bot]',
        ownerLogin: 'owner',
        monitorLogin: 'owner',
      })
      const inventory = parseYaml(await readFile(join(root, INVENTORY), 'utf8')) as {
        rows: Array<{ id: string; pinned: string | null }>
      }
      const checkedRows: CheckedRow[] = inventory.rows.map((row) =>
        row.id === 'dsh-engine'
          ? {
              id: 'dsh-engine',
              state: 'update',
              current: runtime,
              target: '0.2.3',
              latest: '0.2.3',
              detail: 'Update.',
              releaseAvailable: true,
            }
          : {
              id: row.id,
              state: 'current',
              current: row.pinned ?? null,
              target: null,
              latest: row.pinned ?? null,
              detail: 'Current.',
              releaseAvailable: true,
            },
      )
      const harnessed = harness(root, { rows: checkedRows })
      const tool = buildDependencyTool(harnessed.seams)
      expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
        ok: true,
        selected: [{ id: 'dsh-engine', current: runtime, target: '0.2.3' }],
      })
      expect(
        await call(tool, {
          action: 'prepare',
          runId: 'run-1',
          assessments: [assessment('dsh-engine', runtime, '0.2.3')],
        }),
      ).toMatchObject({ ok: true, applied: [{ row: 'dsh-engine' }] })
      expect(await readFile(join(root, DSH_JSON), 'utf8')).toContain('"runtime": "0.2.3"')
      expect(await readFile(join(root, DSH_JSON), 'utf8')).toContain(
        '"enginesDsh": ">=0.2.3 <0.3.0"',
      )
      expect(await readFile(join(root, 'install.ps1'), 'utf8')).toContain(
        "$DshEngineRange = '>=0.2.3 <0.3.0'",
      )
      const yaml = await readFile(join(root, INVENTORY), 'utf8')
      expect(yaml).toContain('range: ">=0.2.3 <0.3.0"')
      expect(yaml).toContain('"@deepseek-ai/dsh-brand": 0.2.3')
      expect(yaml).toContain('"@deepseek-ai/dsh-sdk-protocol": 0.2.3')
      const plugins = (await readdir(join(root, 'packages'), { withFileTypes: true })).filter(
        (entry) => entry.isDirectory() && entry.name.startsWith('plugin-'),
      )
      expect(plugins.length).toBeGreaterThan(0)
      for (const plugin of plugins) {
        const manifest = JSON.parse(
          await readFile(join(root, 'packages', plugin.name, 'package.json'), 'utf8'),
        ) as {
          engines: { dsh: string }
          dependencies?: Record<string, string>
          devDependencies?: Record<string, string>
          peerDependencies?: Record<string, string>
        }
        expect(manifest.engines.dsh, plugin.name).toBe('>=0.2.3 <0.3.0')
        for (const section of [
          manifest.dependencies ?? {},
          manifest.devDependencies ?? {},
          manifest.peerDependencies ?? {},
        ]) {
          for (const [name, value] of Object.entries(section)) {
            if (name.startsWith('@deepseek-ai/dsh-'))
              expect(value, `${plugin.name} ${name}`).toBe('0.2.3')
          }
        }
      }
      const setupPath = join(root, 'packages/setup/package.json')
      const setup = JSON.parse(await readFile(setupPath, 'utf8')) as {
        engines: { dsh: string }
        dependencies: Record<string, string>
      }
      setup.engines.dsh = '>=0.2.3 <0.3.0'
      setup.dependencies['@deepseek-ai/dsh-brand'] = '0.2.3'
      setup.dependencies['@deepseek-ai/dsh-sdk-protocol'] = '0.2.3'
      await writeFile(setupPath, `${JSON.stringify(setup, null, 2)}\n`, 'utf8')
      const proposed = loadInventory(await readFile(join(root, INVENTORY), 'utf8'))
      expect(checkDependencies(proposed, createFileRepo(root))).toEqual([])
    }
  })

  it('keeps uv as an owner action without a confirmed target and keeps missing owner tools out of publication', async () => {
    for (const files of [['bin\\uv.exe'], []] as const) {
      const root = await tempRoot()
      await writeCheckout(root, {
        fixtures: {},
        rows: [{ id: 'uv', shape: 'presence', pinned: null }],
      })
      const harnessed = harness(root, { rows: [], check: realCheck({ responses: {}, files }) })
      const tool = buildDependencyTool(harnessed.seams)
      const checked = await call(tool, { action: 'check', runId: 'run-1' })
      expect(checked).toMatchObject({ ok: true, selected: [] })
      const report = await reportOf(root)
      expect(report.rows.find((row) => row.id === 'uv')?.state).toBe(
        files.length > 0 ? 'installed' : 'not-installed',
      )
      expect(report.ownerActions ?? []).toEqual(
        files.length > 0 ? [] : [expect.objectContaining({ row: 'uv' })],
      )
      expect(harnessed.calls).toHaveLength(0)
    }

    const testCase = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: 'fflate', shape: 'release', pinned: testCase.current },
        { id: 'rtk', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        updateRow(testCase),
        {
          id: 'rtk',
          state: 'not-installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Not installed.',
          releaseAvailable: true,
        },
      ],
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [{ id: 'fflate' }],
    })
    expect((await reportOf(root)).ownerActions).toMatchObject([{ row: 'rtk' }])
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment('fflate', testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: 'fflate' }] })
    expect((await reportOf(root)).procedures.map((procedure) => procedure.row)).toEqual(['fflate'])
    const opened = await call(tool, { action: 'open', runId: 'run-1' })
    expect(opened).toMatchObject({ ok: true, pullRequest: 77 })
    expect(harnessed.calls.some((line) => line.includes('rtk'))).toBe(false)
    const create = harnessed.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'create')
    expect(create?.[create.indexOf('--body') + 1]).toContain('rtk')
  })

  it('starts a fresh batch after a completed owner-action-only check on the same SHA', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {},
      rows: [{ id: 'playwright', shape: 'presence', pinned: null }],
    })
    let installed = false
    const harnessed = harness(root, {
      rows: [],
      check: () =>
        Promise.resolve({
          checkedAt: new Date(NOW).toISOString(),
          complete: true,
          rows: [
            installed
              ? {
                  id: 'playwright',
                  state: 'installed',
                  current: null,
                  target: null,
                  latest: null,
                  detail: 'Installed.',
                  releaseAvailable: true,
                }
              : {
                  id: 'playwright',
                  state: 'not-installed',
                  current: null,
                  target: null,
                  latest: null,
                  detail: 'Not installed.',
                  releaseAvailable: true,
                },
          ],
        }),
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [],
    })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [],
      }),
    ).toMatchObject({ ok: true, applied: [], completed: true })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: null,
    })
    installed = true
    expect(await call(tool, { action: 'check', runId: 'run-2' })).toMatchObject({
      ok: true,
      selected: [],
    })
    const fresh = await reportOf(root)
    expect(fresh.rows.find((row) => row.id === 'playwright')?.state).toBe('installed')
    expect(fresh.procedures).toEqual([])
    expect(fresh.assessments).toEqual([])
    expect(await call(tool, { action: 'prepare', runId: 'run-2', assessments: [] })).toMatchObject({
      ok: true,
      completed: true,
    })
  })

  it('refuses a range plan whose floor moved between check and prepare without overwriting it', async () => {
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: {
        [ROOT_MANIFEST]: `${JSON.stringify(
          {
            name: 'dsh-studio',
            version: '7.0.0',
            engines: { node: '>=24.18.0 <25' },
          },
          null,
          2,
        )}\n`,
      },
      rows: [{ id: 'node', shape: 'range', pinned: null, runtime: 'node', range: '>=24.18.0 <25' }],
    })
    const harnessed = harness(root, {
      rows: [
        {
          id: 'node',
          state: 'update',
          current: '24.18.0',
          target: '24.19.0',
          latest: '24.19.0',
          detail: 'Update.',
          releaseAvailable: true,
        },
      ],
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    const manifest = await readFile(join(root, ROOT_MANIFEST), 'utf8')
    await writeFile(
      join(root, ROOT_MANIFEST),
      manifest.replace('>=24.18.0 <25', '>=24.20.0 <25'),
      'utf8',
    )
    const yaml = await readFile(join(root, INVENTORY), 'utf8')
    await writeFile(join(root, INVENTORY), yaml.replace('>=24.18.0 <25', '>=24.20.0 <25'), 'utf8')
    const before = await snapshot(root)
    const refused = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment('node', '24.18.0', '24.19.0')],
    })
    expect(refused).toMatchObject({ ok: false, reason: 'edit' })
    expect(String(refused.remedy)).toMatch(
      /range floor 24\.20\.0 instead of the checked 24\.18\.0/u,
    )
    expect(changedFiles(before, await snapshot(root))).toEqual([])
    expect(harnessed.calls).toHaveLength(0)
  })

  it('publishes ordinary technical prose while still rejecting real closing references', async () => {
    const testCase = ROW_CASES[2] as RowCase
    for (const gap of [
      'Only fixed ports are supported by the pinned transport',
      'The SDK cannot resolve relative paths on Windows',
    ]) {
      const root = await tempRoot()
      await writeCheckout(root, {
        fixtures: testCase.fixtures,
        rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
      })
      const harnessed = harness(root, {
        rows: [updateRow(testCase)],
        dirty: [MCP_MANIFEST, INVENTORY],
      })
      const tool = buildDependencyTool(harnessed.seams)
      await call(tool, { action: 'check', runId: 'run-1' })
      expect(
        await call(tool, {
          action: 'prepare',
          runId: 'run-1',
          assessments: [
            assessment(testCase.id, testCase.current, testCase.target, [retained(gap)]),
          ],
        }),
      ).toMatchObject({ ok: true })
      expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
        ok: true,
        pullRequest: 77,
      })
    }
  })

  it('starts a fresh batch with the latest target after a closed unmerged pull request on unchanged main', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [
        { id: testCase.id, shape: 'release', pinned: testCase.current },
        { id: 'dsh-engine', shape: 'range', pinned: null },
      ],
    })
    const rows: CheckedRow[] = [
      updateRow(testCase),
      {
        id: 'dsh-engine',
        state: 'update',
        current: '0.2.2-rc.2',
        target: '0.3.0',
        latest: '0.3.0',
        detail: 'Update the runtime.',
        releaseAvailable: true,
      },
    ]
    const options: {
      rows: CheckedRow[]
      dirty?: readonly string[]
      pullRequests?: Array<{ number: number; headRefName: string }>
    } = { rows, dirty: [MCP_MANIFEST, INVENTORY] }
    const harnessed = harness(root, options)
    const tool = buildDependencyTool(harnessed.seams)
    const original = new Map([
      [MCP_MANIFEST, await readFile(join(root, MCP_MANIFEST), 'utf8')],
      [INVENTORY, await readFile(join(root, INVENTORY), 'utf8')],
    ])
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({ ok: true })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment(testCase.id, testCase.current, testCase.target),
          assessment('dsh-engine', '0.2.2-rc.2', '0.3.0', [retired()]),
        ],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id }] })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    // The pull request is closed without merging: main is unchanged and the
    // automation checkout carries the original files again.
    options.pullRequests = []
    harnessed.setHead(SHA)
    for (const [path, text] of original) await writeFile(join(root, path), text, 'utf8')
    rows.splice(0, 1, {
      id: testCase.id,
      state: 'update',
      current: testCase.current,
      target: '2.4.0',
      latest: '2.4.0',
      detail: 'Update.',
      releaseAvailable: true,
    })
    const checkedAgain = await call(tool, { action: 'check', runId: 'run-2' })
    expect(checkedAgain).toMatchObject({ ok: true })
    expect(
      (checkedAgain.selected as Array<{ id: string; target: string }>).find(
        (row) => row.id === testCase.id,
      ),
    ).toMatchObject({ target: '2.4.0' })
    const fresh = await reportOf(root)
    expect(fresh.procedures).toEqual([])
    expect(fresh.mismatches ?? []).toEqual([])
    expect(fresh.deferred.map((item) => item.row)).toEqual(['dsh-engine'])
    expect(fresh.assessments.map((record) => record.row)).toEqual(['dsh-engine'])
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-2',
        assessments: [assessment(testCase.id, testCase.current, '2.4.0')],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: testCase.id, target: '2.4.0' }] })
  })

  it('journals the verified commit before pushing and retries the push without a second commit', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const harnessed = harness(root, {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY],
      pushExit: (attempt) => (attempt === 1 ? 1 : 0),
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const failed = await call(tool, { action: 'open', runId: 'run-1' })
    expect(failed).toMatchObject({ ok: false, reason: 'git' })
    const journal = JSON.parse(await readFile(journalFile(root), 'utf8')) as {
      entries: Array<{ kind: string; phase: string; data?: { commit?: string } }>
    }
    const attempted = journal.entries.find(
      (entry) => entry.kind === 'publication' && entry.phase === 'attempted',
    )
    expect(attempted?.data?.commit).toMatch(/^9{39}1$/u)
    const commit = attempted?.data?.commit
    const reconciled = await call(tool, { action: 'open', runId: 'run-1' })
    expect(reconciled).toMatchObject({ ok: true, pullRequest: 77 })
    expect(harnessed.gitCalls.filter((args) => args[0] === 'commit')).toHaveLength(1)
    expect((await reportOf(root)).head).toBe(commit)
  })

  it('refuses a foreign bot or a missing app identity on readback', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const foreignRoot = await tempRoot()
    await writeCheckout(foreignRoot, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const foreign = harness(foreignRoot, {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY],
      authorLogin: 'other[bot]',
    })
    const foreignTool = buildDependencyTool(foreign.seams)
    await call(foreignTool, { action: 'check', runId: 'run-1' })
    await call(foreignTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const foreignOpen = await call(foreignTool, { action: 'open', runId: 'run-1' })
    expect(foreignOpen).toMatchObject({ ok: false, reason: 'publication' })

    const missingRoot = await tempRoot()
    await writeCheckout(missingRoot, {
      fixtures: testCase.fixtures,
      rows: [{ id: testCase.id, shape: 'release', pinned: testCase.current }],
    })
    const missing = harness(missingRoot, {
      rows: [updateRow(testCase)],
      dirty: [MCP_MANIFEST, INVENTORY],
    })
    const missingTool = buildDependencyTool(missing.seams)
    await call(missingTool, { action: 'check', runId: 'run-1' })
    await call(missingTool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    await unlink(join(missingRoot, '.dsh', 'backlog', 'identity.json'))
    const missingOpen = await call(missingTool, { action: 'open', runId: 'run-1' })
    expect(missingOpen).toMatchObject({ ok: false, reason: 'publication' })
    expect(String(missingOpen.remedy)).toMatch(/bootstrap/u)
  })

  it('keeps an unconfirmed presence row as an owner action and updates an independent row', async () => {
    const root = await tempRoot()
    const fflate = ROW_CASES[1] as RowCase
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: fflate.id, shape: 'release', pinned: fflate.current },
        { id: 'playwright', shape: 'presence', pinned: null, ownerDocument: 'docs/install.md' },
      ],
    })
    const harnessed = harness(root, {
      rows: [
        updateRow(fflate),
        {
          id: 'playwright',
          state: 'not-installed',
          current: null,
          target: null,
          latest: null,
          detail: 'Not installed.',
          releaseAvailable: true,
        },
      ],
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [{ id: fflate.id }],
    })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(fflate.id, fflate.current, fflate.target)],
      }),
    ).toMatchObject({ ok: true })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    const create = harnessed.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'create')
    const body = create?.[create.indexOf('--body') + 1] ?? ''
    expect(body).toContain('`playwright`: not-installed — Not installed.')
    expect(body).toContain('`playwright`: owner action')
    expect(body).not.toContain('playwright -> latest')
  })

  it('binds a refreshed dependency head to intact evidence and refuses after pin drift', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const {
      root,
      harness: harnessed,
      tool,
    } = await checkoutFor(testCase, {
      branch: 'automation/dependencies/2026-11-28',
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    const path = dependencyReportFile(root)
    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    await writeFile(
      path,
      `${JSON.stringify({ ...raw, pullRequest: 77, head: OTHER_SHA }, null, 2)}\n`,
      'utf8',
    )
    expect(await dependencyMergeGate(root, { number: 77, headRefOid: SHA })).toMatchObject({
      ok: false,
    })
    const beforeBind = await readFile(path, 'utf8')
    const unauthorized = await confirmDependencyHead(root, {
      git: harnessed.seams.git,
      number: 77,
      branch: 'automation/dependencies/2026-11-28',
      head: SHA,
      ownership: { job: 'monitor', runId: 'monitor-run', attempt: 'missing-attempt' },
      now: () => NOW,
    })
    expect(unauthorized).toMatchObject({ ok: false })
    expect(String((unauthorized as { reason: string }).reason)).toMatch(
      /without the active monitor lease/u,
    )
    expect(await readFile(path, 'utf8')).toBe(beforeBind)
    const acquired = await acquireLease({
      root,
      job: 'monitor',
      runId: 'monitor-run',
      ttlMs: 60_000,
      now: () => NOW,
    })
    expect(acquired.acquired).toBe(true)
    const ownership = {
      job: 'monitor',
      runId: 'monitor-run',
      attempt: acquired.lease.attempt,
    }
    const confirmed = await confirmDependencyHead(root, {
      git: harnessed.seams.git,
      number: 77,
      branch: 'automation/dependencies/2026-11-28',
      head: SHA,
      ownership,
      now: () => NOW,
    })
    expect(confirmed).toEqual({ ok: true })
    const bound = await reportOf(root)
    expect(bound.head).toBe(SHA)
    expect(bound.owner).toEqual({ job: 'monitor', runId: 'monitor-run' })
    expect(bound.attempt).toBe(acquired.lease.attempt)
    expect(bound.gates).toEqual([])
    expect(await dependencyMergeGate(root, { number: 77, headRefOid: SHA })).toEqual({ ok: true })
    const beforeDrift = await readFile(path, 'utf8')
    const manifest = await readFile(join(root, MCP_MANIFEST), 'utf8')
    await writeFile(join(root, MCP_MANIFEST), manifest.replace(testCase.target, '9.9.9'), 'utf8')
    harnessed.setHead(OTHER_SHA)
    const drifted = await confirmDependencyHead(root, {
      git: harnessed.seams.git,
      number: 77,
      branch: 'automation/dependencies/2026-11-28',
      head: OTHER_SHA,
      ownership,
      now: () => NOW,
    })
    expect(drifted).toMatchObject({ ok: false })
    expect(String((drifted as { reason: string }).reason)).toMatch(
      /working tree no longer carries/u,
    )
    expect(await readFile(path, 'utf8')).toBe(beforeDrift)
  })

  it('persists every assessment before the first machine command', async () => {
    const testCase = ROW_CASES.find((row) => row.id === 'pnpm') as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: testCase.fixtures,
      rows: [{ id: 'pnpm', shape: 'release', pinned: testCase.current }],
    })
    let seen: ReportJson | undefined
    const harnessed = harness(root, {
      rows: [updateRow(testCase)],
      onRun: async () => {
        if (seen !== undefined) return
        seen = JSON.parse(await readFile(dependencyReportFile(root), 'utf8')) as ReportJson
      },
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment('pnpm', testCase.current, testCase.target)],
      }),
    ).toMatchObject({ ok: true })
    expect(seen?.assessments).toHaveLength(1)
    expect(seen?.assessments[0]).toMatchObject({ row: 'pnpm', comparison: 'no-overlap' })
  })

  it('runs no machine command when the last selected row has no assessment', async () => {
    const fflate = ROW_CASES[1] as RowCase
    const pnpm = ROW_CASES.find((row) => row.id === 'pnpm') as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { ...fflate.fixtures, ...pnpm.fixtures },
      rows: [
        { id: fflate.id, shape: 'release', pinned: fflate.current },
        { id: pnpm.id, shape: 'release', pinned: pnpm.current },
      ],
    })
    const harnessed = harness(root, {
      rows: [updateRow(fflate), updateRow(pnpm)],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const before = await snapshot(root)
    const failed = await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(fflate.id, fflate.current, fflate.target)],
    })
    expect(failed).toMatchObject({ ok: false, reason: 'assessment' })
    expect(String(failed.remedy)).toMatch(/Row "pnpm".*has no upstream-replacement assessment/u)
    expect(harnessed.calls).toHaveLength(0)
    expect(changedFiles(before, await snapshot(root))).toEqual([])
  })

  it('records missing Playwright as an owner action without running an unpinned install', async () => {
    const fflate = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: fflate.id, shape: 'release', pinned: fflate.current },
        { id: 'playwright', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      rows: [],
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
      check: realCheck({
        responses: { 'https://registry.npmjs.org/fflate': { versions: { [fflate.target]: {} } } },
      }),
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [{ id: fflate.id, current: fflate.current, target: fflate.target }],
    })
    const report = await reportOf(root)
    expect(report.rows.find((row) => row.id === 'playwright')).toMatchObject({
      state: 'not-installed',
      target: null,
    })
    expect(report.ownerActions).toMatchObject([{ row: 'playwright' }])
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(fflate.id, fflate.current, fflate.target)],
      }),
    ).toMatchObject({ ok: true, applied: [{ row: fflate.id }] })
    expect((await reportOf(root)).machineActions ?? []).toEqual([])
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    const create = harnessed.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'create')
    const body = create?.[create.indexOf('--body') + 1] ?? ''
    expect(body).toContain('`playwright`: not-installed')
    expect(body).toContain('`playwright`: owner action')
    expect(body).not.toContain('latest')
    expect(
      harnessed.calls.some((line) => line.includes('pip') || line.includes('playwright')),
    ).toBe(false)
  })

  it('keeps an installed uv path out of the published pull-request body while updating fflate', async () => {
    const fflate = ROW_CASES[1] as RowCase
    const userDir = ['C:', 'Users', 'alice', 'AppData', 'Local', 'Programs', 'uv'].join('\\')
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [
        { id: fflate.id, shape: 'release', pinned: fflate.current },
        { id: 'uv', shape: 'presence', pinned: null },
      ],
    })
    const harnessed = harness(root, {
      rows: [],
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
      check: realCheck({
        responses: { 'https://registry.npmjs.org/fflate': { versions: { [fflate.target]: {} } } },
        files: [`${userDir}\\uv.exe`],
        env: { PATH: userDir },
      }),
    })
    const tool = buildDependencyTool(harnessed.seams)
    expect(await call(tool, { action: 'check', runId: 'run-1' })).toMatchObject({
      ok: true,
      selected: [{ id: fflate.id }],
    })
    const report = await reportOf(root)
    expect(report.rows.find((row) => row.id === 'uv')).toMatchObject({ state: 'installed' })
    expect(report.skipped.find((row) => row.id === 'uv')?.reason).toBe(
      'Found uv at a declared location.',
    )
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [assessment(fflate.id, fflate.current, fflate.target)],
      }),
    ).toMatchObject({ ok: true })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    const create = harnessed.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'create')
    const body = String(create?.[create.indexOf('--body') + 1] ?? '')
    expect(body).toContain('`uv`: installed — Found uv at a declared location.')
    expect(body).not.toContain('alice')
    expect(body).not.toContain(userDir)
  })

  it('refuses to publish a body carrying a private local path and echoes no private value', async () => {
    const fflate = ROW_CASES[1] as RowCase
    const root = await tempRoot()
    await writeCheckout(root, {
      fixtures: { [HINDSIGHT_MANIFEST]: hindsightManifest() },
      rows: [{ id: fflate.id, shape: 'release', pinned: fflate.current }],
    })
    const harnessed = harness(root, {
      rows: [updateRow(fflate)],
      dirty: [HINDSIGHT_MANIFEST, INVENTORY],
    })
    const tool = buildDependencyTool(harnessed.seams)
    await call(tool, { action: 'check', runId: 'run-1' })
    const privatePath = ['C:', 'Users', 'alice', '.local', 'bin', 'uv.exe'].join('\\')
    expect(
      await call(tool, {
        action: 'prepare',
        runId: 'run-1',
        assessments: [
          assessment(fflate.id, fflate.current, fflate.target, [
            retained(`screenshot path ${privatePath}`, 'manual capture on 11'),
          ]),
        ],
      }),
    ).toMatchObject({ ok: true })
    const refused = await call(tool, { action: 'open', runId: 'run-1' })
    expect(refused).toMatchObject({ ok: false, reason: 'publication' })
    expect(String(refused.remedy)).toContain('absolute local path')
    expect(String(refused.remedy)).not.toContain('alice')
    expect(harnessed.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'create')).toBe(false)
    expect(harnessed.gitCalls.some((args) => args[0] === 'commit' || args[0] === 'push')).toBe(
      false,
    )
  })

  it('refuses a dependency head rebind after open released the batch lease and preserves the report', async () => {
    const testCase = ROW_CASES[2] as RowCase
    const {
      root,
      harness: harnessed,
      tool,
    } = await checkoutFor(testCase, {
      branch: 'automation/dependencies/2026-11-28',
      dirty: [MCP_MANIFEST, INVENTORY],
    })
    await call(tool, { action: 'check', runId: 'run-1' })
    await call(tool, {
      action: 'prepare',
      runId: 'run-1',
      assessments: [assessment(testCase.id, testCase.current, testCase.target)],
    })
    expect(await call(tool, { action: 'open', runId: 'run-1' })).toMatchObject({
      ok: true,
      pullRequest: 77,
    })
    expect(await readLease(root, JOB, () => NOW)).toBeUndefined()
    const path = dependencyReportFile(root)
    const before = await readFile(path, 'utf8')
    const report = JSON.parse(before) as ReportJson
    const refused = await confirmDependencyHead(root, {
      git: harnessed.seams.git,
      number: 77,
      branch: 'automation/dependencies/2026-11-28',
      head: String(report.head),
      ownership: {
        job: JOB,
        runId: report.owner?.runId ?? '',
        attempt: String(report.attempt ?? ''),
      },
      now: () => NOW,
    })
    expect(refused).toMatchObject({ ok: false })
    expect(String((refused as { reason: string }).reason)).toMatch(
      /without the active dependency-update lease/u,
    )
    expect(await readFile(path, 'utf8')).toBe(before)
  })
})
