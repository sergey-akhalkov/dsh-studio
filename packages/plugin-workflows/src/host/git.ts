import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

/**
 * The bounded git seam shared by the trigger condition's worktree digest and
 * the review snapshot. The shell is never used: arguments are fixed and no
 * user text is interpolated.
 */

/** One fixed-argument git invocation; output is raw bytes so diffs stay lossless. */
export type GitRunner = (
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
  /** Extra environment, merged over `process.env`; used for `GIT_INDEX_FILE`. */
  env?: Record<string, string>,
  /** Bytes written to the child's stdin and closed; used for `--stdin` path lists. */
  stdin?: string | Buffer,
) => Promise<Buffer>

export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode?: number | null,
  ) {
    super(message)
    this.name = 'GitError'
  }
}

/** A cancelled signal must reject, never read as an unreadable/absent git result. */
function rethrowIfAborted(error: unknown, signal?: AbortSignal): void {
  const code = (error as { code?: unknown } | undefined)?.code
  if (
    signal?.aborted === true ||
    (error instanceof Error && error.name === 'AbortError') ||
    code === 'ABORT_ERR'
  ) {
    throw error
  }
}

/** The production runner: spawn git with the fixed argument list. */
export function defaultGit(
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
  env?: Record<string, string>,
  stdin?: string | Buffer,
): Promise<Buffer> {
  return new Promise<Buffer>((done, failed) => {
    const child = spawn('git', [...args], {
      cwd,
      signal,
      windowsHide: true,
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    })
    const chunks: Buffer[] = []
    let stderr = ''
    let stdinFailure: Error | undefined
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2_000) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      failed(new GitError(`git ${args[0] ?? 'command'} failed: ${error.message}`))
    })
    child.on('close', (code) => {
      if (code === 0) {
        if (stdinFailure === undefined) {
          done(Buffer.concat(chunks))
          return
        }
        failed(
          new GitError(
            `git ${args[0] ?? 'command'} could not receive stdin: ${stdinFailure.message}`,
          ),
        )
        return
      }
      const detail = stderr.trim().replace(/\s+/g, ' ').slice(0, 300)
      failed(
        new GitError(
          `git ${args[0] ?? 'command'} failed (exit ${code ?? 'unknown'})${detail ? `: ${detail}` : ''}`,
          code,
        ),
      )
    })
    child.stdin.on('error', (error: Error) => {
      stdinFailure = error
    })
    child.stdin.end(stdin)
  })
}

/** Path entries and diff bytes, ignoring the engine's own state and scratch. */
export function ignoredForDigest(path: string): boolean {
  // Git reports forward-slash paths; the comparison is case-insensitive because
  // Windows treats `.DSH` and `.dsh` as the same directory.
  const first = path.split('/')[0]?.toLowerCase()
  return first === '.dsh' || first === '.tmp' || first === '.tmp-workspace'
}

interface StatusEntry {
  readonly code: string
  readonly path: string
}

function parseStatus(raw: Buffer): StatusEntry[] {
  const entries: StatusEntry[] = []
  const tokens = raw.toString('utf8').split('\0')
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string
    if (token.length < 4) continue
    const code = token.slice(0, 2)
    const path = token.slice(3)
    entries.push({ code, path })
    if (code.startsWith('R') || code.startsWith('C')) index += 1
  }
  return entries
}

function hashParts(parts: ReadonlyArray<string | Buffer>): string {
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex')
}

export async function repositoryRoot(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string> {
  return (await repositoryRootStrict(cwd, runGit, signal)) ?? cwd
}

/** The repository root, or undefined when Git cannot prove it. */
export async function repositoryRootStrict(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const raw = (await runGit(['rev-parse', '--show-toplevel'], cwd, signal))
      .toString('utf8')
      .trim()
    return raw === '' ? undefined : resolve(raw)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
}

/** Files that count as implementation work rather than documentation/plan state. */
function isImplementationPath(path: string): boolean {
  if (ignoredForDigest(path)) return false
  if (path === 'docs' || path.startsWith('docs/')) return false
  if (path === 'openspec' || path.startsWith('openspec/')) return false
  if (path === 'market' || path.startsWith('market/')) return false
  return !/\.(?:md|mdx)$/iu.test(path)
}

/**
 * The committed implementation state: every tracked implementation file's tree
 * entry at HEAD. A clean status cannot see an edit that was committed before the
 * close, while a documentation-only commit leaves this identity unchanged.
 * Undefined when HEAD has no tree (unborn) or git cannot read it.
 */
async function committedImplementationState(
  root: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  let raw: Buffer
  try {
    raw = await runGit(['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], root, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const entries: string[] = []
  for (const record of raw.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const path = record.slice(tab + 1)
    if (isImplementationPath(path)) entries.push(record)
  }
  entries.sort()
  return hashParts(entries)
}

/**
 * The implementation-state fingerprint: every dirty implementation file's
 * status code and content plus HEAD's committed implementation tree. Unlike a
 * write observation it sees a shell edit, so a turn-start/close comparison
 * cannot miss one, whether the edit is dirty or already committed. Undefined
 * when git cannot read the tree; the caller then falls back to the write
 * observations.
 */
export async function implementationFingerprint(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const root = await repositoryRoot(cwd, runGit, signal)
  let status: Buffer
  try {
    status = await runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const entries = parseStatus(status).filter((entry) => isImplementationPath(entry.path))
  const parts: Array<string | Buffer> = ['implementation-v1']
  for (const entry of entries.sort((left, right) => left.path.localeCompare(right.path))) {
    signal?.throwIfAborted()
    parts.push(`${entry.code} ${entry.path}`)
    try {
      parts.push(
        await readFile(resolve(root, entry.path), signal === undefined ? undefined : { signal }),
      )
    } catch (error) {
      // A user stop rejects the read instead of counting as a deleted file.
      if (signal?.aborted) throw error
      parts.push('[deleted]')
    }
  }
  // The marker keeps an unborn HEAD distinct from a committed history whose
  // implementation identity is only discovered at the close.
  parts.push((await committedImplementationState(root, runGit, signal)) ?? '[no-head]')
  return hashParts(parts)
}

/**
 * The worktree content digest: tracked diffs plus untracked files, ignoring the
 * engine's own `.dsh` and `.tmp` state. Undefined when git cannot read the tree.
 */
export async function worktreeDigest(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const root = await repositoryRoot(cwd, runGit, signal)
  let status: Buffer
  try {
    status = await runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd, signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const entries = parseStatus(status)
  const visible = entries.filter((entry) => !ignoredForDigest(entry.path))
  const parts: Array<string | Buffer> = ['worktree-v1']
  for (const entry of visible.sort((left, right) => left.path.localeCompare(right.path))) {
    parts.push(`${entry.code} ${entry.path}`)
    if (entry.code === '??') {
      try {
        parts.push(await readFile(resolve(root, entry.path)))
      } catch {
        parts.push('[unreadable]')
      }
    }
  }
  try {
    // Include the committed tree identity: a clean checkout's status is empty,
    // so two different revisions would otherwise hash identically.
    parts.push(await runGit(['rev-parse', 'HEAD'], cwd, signal))
  } catch (error) {
    rethrowIfAborted(error, signal)
    // An unborn HEAD has no committed tree; the working status still identifies it.
  }
  try {
    parts.push(await runGit(['diff', '--binary', 'HEAD'], cwd, signal))
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  return hashParts(parts)
}

/** A commit id in either the SHA-1 or the SHA-256 object format. */
export const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

/** One commit's identity: its parent ids and its tree id. */
export interface CommitIdentity {
  readonly id: string
  readonly parents: readonly string[]
  readonly tree: string
}

/** Resolve one non-empty reference to its commit id; undefined when unreadable. */
export async function resolveCommit(
  cwd: string,
  ref: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (ref.trim() === '') return undefined
  try {
    const raw = (await runGit(['rev-parse', '--verify', `${ref}^{commit}`], cwd, signal))
      .toString('utf8')
      .trim()
    return COMMIT_ID.test(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

/** One commit's parents and tree; undefined when the commit cannot be read. */
export async function commitIdentity(
  cwd: string,
  commit: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<CommitIdentity | undefined> {
  if (!COMMIT_ID.test(commit)) return undefined
  try {
    const raw = (await runGit(['cat-file', 'commit', commit], cwd, signal)).toString('utf8')
    const header = raw.slice(0, raw.indexOf('\n\n') < 0 ? raw.length : raw.indexOf('\n\n'))
    const parents: string[] = []
    let tree: string | undefined
    for (const line of header.split('\n')) {
      if (line.startsWith('tree ')) tree = line.slice('tree '.length).trim()
      if (line.startsWith('parent ')) parents.push(line.slice('parent '.length).trim())
    }
    if (tree === undefined || !COMMIT_ID.test(tree)) return undefined
    return { id: commit, parents, tree }
  } catch {
    return undefined
  }
}

/**
 * Whether `ancestor` is contained in `descendant`'s history. False for a proven
 * non-ancestor; undefined when git cannot decide (missing objects, bad refs).
 */
export async function isAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<boolean | undefined> {
  if (!COMMIT_ID.test(ancestor) || !COMMIT_ID.test(descendant)) return undefined
  try {
    await runGit(['merge-base', '--is-ancestor', ancestor, descendant], cwd, signal)
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // `merge-base --is-ancestor` exits 1 for the ordinary "not an ancestor"
    // answer; any other failure is an unreadable comparison.
    return /exit 1\b/u.test(message) ? false : undefined
  }
}

/** The paths Git reports as unmerged in the index; undefined when unreadable. */
export async function unmergedPaths(
  cwd: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  let raw: Buffer
  try {
    raw = await runGit(['ls-files', '-u', '-z'], cwd, signal)
  } catch {
    return undefined
  }
  const paths = new Set<string>()
  for (const record of raw.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t')
    if (tab !== -1) paths.add(record.slice(tab + 1))
  }
  return [...paths]
}

/**
 * The tree Git produces by merging `left` and `right` automatically. Undefined
 * when the automatic merge conflicts or cannot be computed: the caller refuses
 * rather than reading a partial result.
 */
export async function automaticMergeTree(
  cwd: string,
  left: string,
  right: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const outcome = await automaticMergeOutcome(cwd, left, right, runGit, signal)
  return outcome.kind === 'tree' ? outcome.tree : undefined
}

/** The automatic merge result: a tree, a confirmed conflict, or unavailability. */
export type AutomaticMergeOutcome =
  | { readonly kind: 'tree'; readonly tree: string }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'unavailable' }

export async function automaticMergeOutcome(
  cwd: string,
  left: string,
  right: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<AutomaticMergeOutcome> {
  if (!COMMIT_ID.test(left) || !COMMIT_ID.test(right)) return { kind: 'unavailable' }
  try {
    const raw = (await runGit(['merge-tree', '--write-tree', left, right], cwd, signal))
      .toString('utf8')
      .trim()
    const tree = raw.split(/\s+/u)[0] ?? ''
    return COMMIT_ID.test(tree) ? { kind: 'tree', tree } : { kind: 'unavailable' }
  } catch (error) {
    rethrowIfAborted(error, signal)
    // `merge-tree --write-tree` exits 1 only for a conflict; any other exit
    // means the comparison itself could not be computed.
    return error instanceof GitError && error.exitCode === 1
      ? { kind: 'conflict' }
      : { kind: 'unavailable' }
  }
}

/** One changed path between two commits: its status letter and path. */
export interface CommitChange {
  readonly status: string
  readonly path: string
}

/** The committed changes between two commits, without rename detection. */
export async function commitChanges(
  cwd: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<CommitChange[] | undefined> {
  if (!COMMIT_ID.test(from) || !COMMIT_ID.test(to)) return undefined
  let raw: Buffer
  try {
    // Rename detection is off deliberately: the archive move must be visible as
    // a deletion plus an addition so its content can be compared path by path.
    raw = await runGit(['diff', '--name-status', '-z', '--no-renames', from, to], cwd, signal)
  } catch {
    return undefined
  }
  const tokens = raw.toString('utf8').split('\0')
  const changes: CommitChange[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const status = tokens[index] ?? ''
    if (status === '') continue
    const path = tokens[index + 1] ?? ''
    if (path === '') return undefined
    changes.push({ status: status[0] ?? '', path })
    index += 1
  }
  return changes
}

/** One path's blob id in a commit's tree. */
export interface TreeBlob {
  readonly path: string
  readonly blob: string
}

/** The regular blobs under an optional pathspec in one commit's tree. */
export async function treeBlobs(
  cwd: string,
  commit: string,
  pathspec: readonly string[],
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<TreeBlob[] | undefined> {
  if (!COMMIT_ID.test(commit)) return undefined
  if (pathspec.some((path) => path === '' || path.startsWith('-') || path.includes('\0'))) {
    return undefined
  }
  let raw: Buffer
  try {
    raw = await runGit(
      ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...pathspec],
      cwd,
      signal,
    )
  } catch (error) {
    rethrowIfAborted(error, signal)
    return undefined
  }
  const blobs: TreeBlob[] = []
  for (const record of raw.toString('utf8').split('\0')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const meta = record.slice(0, tab).split(' ')
    // A symlink is not regular file content; the digest walk skips it too.
    if (meta[1] !== 'blob' || meta[0] === '120000') continue
    const blob = meta[2] ?? ''
    if (!COMMIT_ID.test(blob)) return undefined
    blobs.push({ path: record.slice(tab + 1), blob })
  }
  return blobs
}

/** The bytes of one blob; undefined when it cannot be read. */
export async function readBlob(
  cwd: string,
  blob: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<Buffer | undefined> {
  try {
    return await runGit(['cat-file', 'blob', blob], cwd, signal)
  } catch {
    return undefined
  }
}

/** The first-parent commits from `from` (exclusive) to `to` (inclusive). */
export async function firstParentCommits(
  cwd: string,
  from: string,
  to: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  if (!COMMIT_ID.test(from) || !COMMIT_ID.test(to)) return undefined
  try {
    const raw = (
      await runGit(['rev-list', '--first-parent', '--reverse', `${from}..${to}`], cwd, signal)
    )
      .toString('utf8')
      .trim()
    if (raw === '') return []
    const ids = raw.split('\n').map((line) => line.trim())
    return ids.every((id) => COMMIT_ID.test(id)) ? ids : undefined
  } catch {
    return undefined
  }
}
