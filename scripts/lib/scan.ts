import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { rootDir } from './workspace.ts'

/** Text extensions this repository reviews; binaries and generated market files stay out of scans. */
const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.yml',
  '.yaml',
  '.md',
  '.svg',
  '.toml',
  '.ps1',
])

const FORBIDDEN_FILENAMES = new Set([
  '.credentials.yaml',
  '.credentials.yml',
  'id_rsa',
  'id_ed25519',
])

const PRIVATE_KEY_MARKER = /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/

/** Package-relative directory of the vendored answer-page assets. */
const ANSWER_PAGE_PACKAGE_DIR = 'packages/plugin-answer-page'

/** Directory of the generated setup copy of the answer-page assets. */
const ANSWER_PAGE_VENDORED_DIR = 'packages/setup/node_modules/@dsh-studio/plugin-answer-page'

const ANSWER_PAGE_LOCK_FILE = join(rootDir, ANSWER_PAGE_PACKAGE_DIR, 'answer-page.lock.json')

/**
 * Paths whose machine-path text is upstream-owned and pinned by the answer-page
 * provenance lock (the vendored prompt carries one Windows example path).
 * Only the exact lock-listed files, in the source package and in the generated
 * setup copy, are exempt from the machine-path check; secret scanning still
 * runs on them, and a machine path anywhere else still fails.
 */
function answerPageVendoredPaths(): ReadonlySet<string> {
  const lockStat = statSync(ANSWER_PAGE_LOCK_FILE, { throwIfNoEntry: false })
  if (lockStat === undefined) return new Set()
  const lock = JSON.parse(readFileSync(ANSWER_PAGE_LOCK_FILE, 'utf8')) as {
    files?: Array<{ path?: unknown }>
  }
  const paths = new Set<string>()
  for (const file of lock.files ?? []) {
    if (typeof file.path !== 'string' || file.path.trim() === '') continue
    paths.add(`${ANSWER_PAGE_PACKAGE_DIR}/${file.path}`)
    paths.add(`${ANSWER_PAGE_VENDORED_DIR}/${file.path}`)
  }
  return paths
}

/** Windows drive, UNC, and POSIX home paths that name one machine. */
const MACHINE_PATH_PATTERNS = [
  { label: 'windows drive path', pattern: /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:\\(?:[^\\\s"'`]*\\)?/ },
  { label: 'windows drive path', pattern: /(?:^|[^A-Za-z0-9+.-])[A-Za-z]:\/(?![\\/])/ },
  { label: 'UNC path', pattern: /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/ },
  { label: 'user home path', pattern: /\/Users\/[A-Za-z0-9._-]+\// },
  { label: 'user home path', pattern: /\/home\/[A-Za-z0-9._-]+\// },
]

export interface RepositoryFile {
  path: string
  content: string
}

export interface ScanProblem {
  path: string
  message: string
}

function isTextFile(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot !== -1 && TEXT_EXTENSIONS.has(path.slice(dot).toLowerCase())
}

/**
 * Load every reviewed text file in the repository: tracked files plus
 * untracked files Git does not ignore. Ignored local state (worktrees, skill
 * output, scratch) stays out without duplicating `.gitignore` here.
 */
export function readRepositoryFiles(root: string = rootDir): RepositoryFile[] {
  let output: string
  try {
    output = execFileSync(
      'git',
      ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
  } catch (error) {
    throw new Error(
      `cannot list repository files with git in ${root}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const files: RepositoryFile[] = []
  const seen = new Set<string>()
  for (const path of output.split('\0')) {
    if (path === '' || seen.has(path)) continue
    seen.add(path)
    if (path === 'openspec' || path.startsWith('openspec/')) continue
    if (!isTextFile(path)) continue
    const absolute = join(root, path)
    if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) continue
    files.push({ path, content: readFileSync(absolute, 'utf8') })
  }
  return files
}

/** Report absolute machine paths embedded in reviewed files. */
export function scanMachinePaths(files: RepositoryFile[]): ScanProblem[] {
  const exempt = answerPageVendoredPaths()
  const problems: ScanProblem[] = []
  for (const file of files) {
    if (exempt.has(file.path)) continue
    for (const { label, pattern } of MACHINE_PATH_PATTERNS) {
      const match = pattern.exec(file.content)
      if (match !== null) {
        problems.push({ path: file.path, message: `${label}: ${match[0].trim()}` })
        break
      }
    }
  }
  return problems
}

/** Report credential-looking files and private key material. */
export function scanSecrets(files: RepositoryFile[]): ScanProblem[] {
  const problems: ScanProblem[] = []
  for (const file of files) {
    const name = file.path.slice(file.path.lastIndexOf('/') + 1)
    if (FORBIDDEN_FILENAMES.has(name)) {
      problems.push({ path: file.path, message: 'credential file must not be committed' })
    } else if (PRIVATE_KEY_MARKER.test(file.content)) {
      problems.push({ path: file.path, message: 'private key material must not be committed' })
    }
  }
  return problems
}
