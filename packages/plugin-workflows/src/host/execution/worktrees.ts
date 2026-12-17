import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { CHANGE_NAME } from '../command-parse.js'
import { reserveLaneRoot } from '../lane-roots.js'
import { LANE_ID } from '../lanes.js'
import { resolveGitCommonDir } from './registry.js'

/**
 * Sibling worktree preparation for continuous execution. Identifiers become
 * one bounded sibling directory and one branch; existing destinations are
 * verified and reused only when they are clean, belong to the same repository,
 * carry the expected branch and sit at the authorized base revision. Anything
 * foreign, dirty or mismatched is preserved and reported, never reset or
 * removed. A prepared root is reserved through the existing lane-root guard
 * before the caller may activate a writer in it.
 */

const EXECUTION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

function foldPath(value: string): string {
  const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function runGit(
  cwd: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { windowsHide: true, timeout: 15_000 },
      (error, stdout, stderr) => {
        const code =
          error === null
            ? 0
            : typeof (error as { code?: unknown }).code === 'number'
              ? (error as { code: number }).code
              : 1
        done({
          code,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
        })
      },
    )
  })
}

function shortReason(stderr: string): string {
  const normalized = stderr.trim().replace(/\s+/gu, ' ').slice(0, 400)
  return normalized === '' ? 'git worktree command failed' : normalized
}

export interface RepositoryWorktreeContext {
  /** Canonical main worktree root, used as the repository identity. */
  readonly repositoryRoot: string
  /** Canonical root of the worktree the starting session is running in. */
  readonly callerRoot: string
  readonly commonDir: string
  /** Canonical parent directory holding the repository and its siblings. */
  readonly parent: string
  readonly repositoryId: string
}

export interface ExecutionWorktreeRequest {
  readonly workspace: string
  readonly executionId: string
  readonly laneId: string
  readonly baseRevision: string
}

export interface ExecutionWorktreeSpec {
  readonly context: RepositoryWorktreeContext
  /** Folded canonical root identity used by the lane-root guard and assignments. */
  readonly root: string
  /** Native canonical filesystem path used for Git and child setup. */
  readonly path: string
  readonly branch: string
  /** Resolved full commit identity of the authorized base revision. */
  readonly baseRevision: string
}

export type WorktreeFailureCode =
  | 'INVALID_IDENTIFIER'
  | 'INVALID_BASE_REVISION'
  | 'PATH_CONFLICT'
  | 'FOREIGN_WORKTREE'
  | 'DIRTY_WORKTREE'
  | 'BRANCH_CONFLICT'
  | 'BASE_REVISION_MISMATCH'
  | 'ROOT_RESERVED'
  | 'PREPARATION_FAILED'

export interface WorktreeFailure {
  readonly ok: false
  readonly code: WorktreeFailureCode
  readonly reason: string
  readonly root?: string
  readonly branch?: string
  readonly baseRevision?: string
  readonly preserved?: boolean
}

export type WorktreeSpecResult =
  | { readonly ok: true; readonly spec: ExecutionWorktreeSpec }
  | WorktreeFailure

export type WorktreeVerification =
  | {
      readonly ok: true
      readonly root: string
      readonly path: string
      readonly branch: string
      readonly baseRevision: string
      readonly reused: true
    }
  | WorktreeFailure

export interface PrepareExecutionWorktreeRequest extends ExecutionWorktreeRequest {
  readonly callId: string
  readonly laneKey: string
  readonly session: string
}

export type WorktreePreparation =
  | {
      readonly ok: true
      readonly root: string
      readonly path: string
      readonly branch: string
      readonly baseRevision: string
      readonly created: boolean
      readonly reused: boolean
      readonly callId: string
      readonly laneKey: string
      readonly session: string
      readonly laneRootStatus: 'pending'
    }
  | WorktreeFailure

async function resolveContext(workspace: string): Promise<RepositoryWorktreeContext> {
  let workspaceReal: string
  try {
    workspaceReal = await realpath(workspace)
  } catch (error) {
    throw new Error(`the workspace path cannot be resolved: ${String(error)}`)
  }
  const top = await runGit(workspaceReal, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || top.stdout === '') {
    throw new Error(`the workspace is not inside a git worktree: ${shortReason(top.stderr)}`)
  }
  const workspaceRoot = await realpath(top.stdout)
  const commonDir = await resolveGitCommonDir(workspaceRoot)
  const listed = await runGit(workspaceRoot, ['worktree', 'list', '--porcelain'])
  if (listed.code !== 0) {
    throw new Error(`the repository worktrees could not be listed: ${shortReason(listed.stderr)}`)
  }
  const first = listed.stdout
    .split(/\r?\n/u)
    .find((line) => line.startsWith('worktree '))
    ?.slice('worktree '.length)
    .trim()
  if (first === undefined || first === '') {
    throw new Error('the repository has no main worktree')
  }
  let repositoryRoot: string
  try {
    repositoryRoot = await realpath(first)
  } catch (error) {
    throw new Error(`the main repository root cannot be resolved: ${String(error)}`)
  }
  return {
    repositoryRoot,
    callerRoot: workspaceRoot,
    commonDir,
    parent: dirname(repositoryRoot),
    repositoryId: foldPath(commonDir),
  }
}

function sameOrNestedPath(candidate: string, root: string): boolean {
  const left = foldPath(candidate)
  const right = foldPath(root)
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

function validateRequest(request: ExecutionWorktreeRequest): WorktreeFailure | undefined {
  if (
    typeof request.workspace !== 'string' ||
    request.workspace.trim() === '' ||
    typeof request.baseRevision !== 'string' ||
    request.baseRevision.trim() === ''
  ) {
    return { ok: false, code: 'INVALID_BASE_REVISION', reason: 'the base revision is missing' }
  }
  if (
    typeof request.executionId !== 'string' ||
    !EXECUTION_ID.test(request.executionId) ||
    request.executionId.includes('..') ||
    typeof request.laneId !== 'string' ||
    !LANE_ID.test(request.laneId) ||
    `wt-${request.executionId}-${request.laneId}`.length > 200
  ) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      reason: 'the execution or lane identifier is not valid for a sibling worktree',
    }
  }
  return undefined
}

/**
 * Resolve the canonical destination, branch and full base commit without
 * creating anything. Path containment is checked against the canonical parent.
 */
export async function planExecutionWorktree(
  request: ExecutionWorktreeRequest,
): Promise<WorktreeSpecResult> {
  const invalid = validateRequest(request)
  if (invalid !== undefined) return invalid
  const context = await resolveContext(request.workspace)
  const branch = `lane/${request.executionId}/${request.laneId}`
  const refCheck = await runGit(context.repositoryRoot, ['check-ref-format', '--branch', branch])
  if (refCheck.code !== 0) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      reason: `the generated branch "${branch}" is not a valid Git branch`,
    }
  }
  const revision = request.baseRevision.trim()
  const resolved = await runGit(context.callerRoot, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${revision}^{commit}`,
  ])
  if (resolved.code !== 0 || !/^[0-9a-f]{40,64}$/iu.test(resolved.stdout)) {
    return {
      ok: false,
      code: 'INVALID_BASE_REVISION',
      reason: `the authorized base revision "${request.baseRevision}" is not a commit in this repository`,
    }
  }
  const baseRevision = resolved.stdout.toLowerCase()
  const name = `wt-${request.executionId}-${request.laneId}`
  const lexical = join(context.parent, name)
  const parentReal = await realpath(context.parent)
  const rel = relative(parentReal, lexical)
  if (
    rel === '' ||
    rel === '..' ||
    rel.startsWith('../') ||
    rel.startsWith('..\\') ||
    rel.includes('/') ||
    rel.includes('\\') ||
    foldPath(join(parentReal, rel)) !== foldPath(lexical)
  ) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason: 'the generated destination is not a direct sibling of the repository',
    }
  }
  if (
    sameOrNestedPath(lexical, context.repositoryRoot) ||
    sameOrNestedPath(lexical, context.commonDir) ||
    sameOrNestedPath(lexical, context.callerRoot)
  ) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason: 'the generated destination collides with the repository or the caller worktree',
    }
  }
  let target = lexical
  try {
    const info = await lstat(lexical)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return {
        ok: false,
        code: 'PATH_CONFLICT',
        reason: 'the destination exists but is not a real directory; it was preserved',
        root: foldPath(lexical),
        branch,
        baseRevision,
        preserved: true,
      }
    }
    target = await realpath(lexical)
    if (foldPath(target) !== foldPath(lexical)) {
      return {
        ok: false,
        code: 'PATH_CONFLICT',
        reason: 'the destination resolves through an alias outside its canonical sibling path',
        root: foldPath(target),
        branch,
        baseRevision,
        preserved: true,
      }
    }
    if (
      sameOrNestedPath(target, context.repositoryRoot) ||
      sameOrNestedPath(target, context.commonDir) ||
      sameOrNestedPath(target, context.callerRoot)
    ) {
      return {
        ok: false,
        code: 'PATH_CONFLICT',
        reason: 'the destination resolves to the repository or caller worktree itself',
        root: foldPath(target),
        branch,
        baseRevision,
        preserved: true,
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      return {
        ok: false,
        code: 'PREPARATION_FAILED',
        reason: `the destination could not be inspected: ${String(error)}`,
      }
    }
  }
  const root = foldPath(target)
  return {
    ok: true,
    spec: {
      context,
      root,
      path: target,
      branch,
      baseRevision,
    },
  }
}

interface ListedWorktree {
  readonly path: string
  readonly branch?: string
}

async function listWorktrees(context: RepositoryWorktreeContext): Promise<ListedWorktree[]> {
  const listed = await runGit(context.repositoryRoot, ['worktree', 'list', '--porcelain'])
  if (listed.code !== 0) {
    throw new Error(`the repository worktrees could not be listed: ${shortReason(listed.stderr)}`)
  }
  const entries: ListedWorktree[] = []
  let path: string | undefined
  let branch: string | undefined
  const commit = (): void => {
    if (path !== undefined) {
      entries.push({ path, ...(branch === undefined ? {} : { branch }) })
    }
    path = undefined
    branch = undefined
  }
  for (const line of listed.stdout.split(/\r?\n/u)) {
    if (line === '') {
      commit()
      continue
    }
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length).trim()
    else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim()
  }
  commit()
  return entries
}

async function verifyExisting(spec: ExecutionWorktreeSpec): Promise<WorktreeVerification> {
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(spec.path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        ok: false,
        code: 'PATH_CONFLICT',
        reason: 'the expected worktree destination does not exist',
        root: spec.root,
        branch: spec.branch,
        baseRevision: spec.baseRevision,
      }
    }
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `the worktree destination could not be inspected: ${String(error)}`,
    }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason: 'the destination is not a real directory; it was preserved',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  let real: string
  try {
    real = await realpath(spec.path)
  } catch (error) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `the destination cannot be resolved: ${String(error)}`,
    }
  }
  if (foldPath(real) !== spec.root) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason:
        'the destination resolves to an alias outside its canonical sibling path; it was preserved',
      root: foldPath(real),
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  if (
    spec.root === foldPath(spec.context.repositoryRoot) ||
    sameOrNestedPath(spec.root, spec.context.callerRoot)
  ) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason:
        'the destination is the repository main or caller worktree; a write lane needs its own sibling',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  const top = await runGit(real, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || top.stdout === '') {
    return {
      ok: false,
      code: 'FOREIGN_WORKTREE',
      reason: 'the destination exists but is not a Git worktree; it was preserved',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  let topReal: string
  try {
    topReal = await realpath(top.stdout)
  } catch {
    return {
      ok: false,
      code: 'FOREIGN_WORKTREE',
      reason: 'the destination worktree root cannot be resolved; it was preserved',
      root: spec.root,
      preserved: true,
    }
  }
  if (foldPath(topReal) !== spec.root) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason: 'the destination is a subdirectory rather than the worktree root; it was preserved',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  let common: string
  try {
    common = await resolveGitCommonDir(real)
  } catch {
    return {
      ok: false,
      code: 'FOREIGN_WORKTREE',
      reason: 'the destination repository relationship cannot be verified; it was preserved',
      root: spec.root,
      preserved: true,
    }
  }
  if (foldPath(common) !== foldPath(spec.context.commonDir)) {
    return {
      ok: false,
      code: 'FOREIGN_WORKTREE',
      reason: 'the destination belongs to a different repository; it was preserved',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  const headBranch = await runGit(real, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (headBranch.code !== 0 || headBranch.stdout !== spec.branch) {
    return {
      ok: false,
      code: 'BRANCH_CONFLICT',
      reason: `the worktree is on a different branch than "${spec.branch}"; it was preserved`,
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  const head = await runGit(real, ['rev-parse', '--verify', 'HEAD^{commit}'])
  if (head.code !== 0 || head.stdout.toLowerCase() !== spec.baseRevision) {
    return {
      ok: false,
      code: 'BASE_REVISION_MISMATCH',
      reason: `the worktree revision is not the authorized base "${spec.baseRevision}"; it was preserved`,
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  const status = await runGit(real, ['status', '--porcelain=v1', '--untracked-files=all'])
  if (status.code !== 0) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `the worktree status could not be verified: ${shortReason(status.stderr)}`,
    }
  }
  if (status.stdout !== '') {
    return {
      ok: false,
      code: 'DIRTY_WORKTREE',
      reason: 'the worktree contains uncommitted or untracked work; it was preserved',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  return {
    ok: true,
    root: spec.root,
    path: spec.path,
    branch: spec.branch,
    baseRevision: spec.baseRevision,
    reused: true,
  }
}

/** Verify that an existing sibling is clean, on its branch and at the authorized base. */
export async function verifyExecutionWorktree(
  request: ExecutionWorktreeRequest,
): Promise<WorktreeVerification> {
  const planned = await planExecutionWorktree(request)
  if (!planned.ok) return planned
  return verifyExisting(planned.spec)
}

async function targetExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function createWorktree(
  spec: ExecutionWorktreeSpec,
): Promise<{ readonly created: boolean } | WorktreeFailure> {
  const exists = await targetExists(spec.path)
  if (exists) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason: 'the destination appeared before preparation could create it; it was preserved',
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  const worktrees = await listWorktrees(spec.context)
  const branchRef = `refs/heads/${spec.branch}`
  if (worktrees.some((entry) => entry.branch === branchRef)) {
    return {
      ok: false,
      code: 'BRANCH_CONFLICT',
      reason: `branch "${spec.branch}" is already checked out in another worktree`,
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
    }
  }
  const branchExists = await runGit(spec.context.repositoryRoot, [
    'show-ref',
    '--verify',
    '--quiet',
    branchRef,
  ])
  if (branchExists.code !== 0 && branchExists.code !== 1) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `branch existence could not be verified: ${shortReason(branchExists.stderr)}`,
    }
  }
  let add: { readonly code: number; readonly stdout: string; readonly stderr: string }
  if (branchExists.code === 0) {
    const branchHead = await runGit(spec.context.repositoryRoot, [
      'rev-parse',
      '--verify',
      `${branchRef}^{commit}`,
    ])
    if (branchHead.code !== 0 || branchHead.stdout.toLowerCase() !== spec.baseRevision) {
      return {
        ok: false,
        code: 'BRANCH_CONFLICT',
        reason: `branch "${spec.branch}" already exists at a different revision`,
        root: spec.root,
        branch: spec.branch,
        baseRevision: spec.baseRevision,
      }
    }
    add = await runGit(spec.context.repositoryRoot, ['worktree', 'add', spec.path, spec.branch])
  } else {
    add = await runGit(spec.context.repositoryRoot, [
      'worktree',
      'add',
      '-b',
      spec.branch,
      spec.path,
      spec.baseRevision,
    ])
  }
  if (add.code !== 0) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `the sibling worktree could not be created: ${shortReason(add.stderr)}`,
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: await targetExists(spec.path),
    }
  }
  return { created: true }
}

/**
 * Prepare or reuse the authorized sibling and obtain the existing lane-root
 * reservation. Failure never reserves the root and never removes contents.
 */
export async function prepareExecutionWorktree(
  request: PrepareExecutionWorktreeRequest,
): Promise<WorktreePreparation> {
  const invalid = validateRequest(request)
  if (invalid !== undefined) return invalid
  if (
    typeof request.callId !== 'string' ||
    request.callId.trim() === '' ||
    typeof request.laneKey !== 'string' ||
    request.laneKey.trim() === '' ||
    typeof request.session !== 'string' ||
    request.session.trim() === ''
  ) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      reason: 'a lane-root reservation requires callId, laneKey and session',
    }
  }
  const planned = await planExecutionWorktree(request)
  if (!planned.ok) return planned
  const spec = planned.spec
  let created = false
  let reused = false
  const existing = await targetExists(spec.path)
  if (existing) {
    const checked = await verifyExisting(spec)
    if (!checked.ok) return checked
    reused = checked.reused
  } else {
    const made = await createWorktree(spec)
    if ('ok' in made) return made
    created = made.created
    const checked = await verifyExisting(spec)
    if (!checked.ok) {
      return {
        ...checked,
        code: checked.code === 'PATH_CONFLICT' ? 'PREPARATION_FAILED' : checked.code,
      }
    }
  }
  try {
    const reserved = await reserveLaneRoot(
      request.workspace,
      {
        root: spec.root,
        callId: request.callId,
        laneKey: request.laneKey,
        session: request.session,
      },
      { storeRoot: spec.context.commonDir },
    )
    if (!reserved.ok) {
      return {
        ok: false,
        code: 'ROOT_RESERVED',
        reason: `the lane root could not be reserved before activation: ${reserved.reason}; nothing was started`,
        root: spec.root,
        branch: spec.branch,
        baseRevision: spec.baseRevision,
        preserved: true,
      }
    }
  } catch (error) {
    return {
      ok: false,
      code: 'ROOT_RESERVED',
      reason: `the lane root reservation could not be stored: ${String(error)}; nothing was started`,
      root: spec.root,
      branch: spec.branch,
      baseRevision: spec.baseRevision,
      preserved: true,
    }
  }
  return {
    ok: true,
    root: spec.root,
    path: spec.path,
    branch: spec.branch,
    baseRevision: spec.baseRevision,
    created,
    reused,
    callId: request.callId,
    laneKey: request.laneKey,
    session: request.session,
    laneRootStatus: 'pending',
  }
}

export interface ChangeLeadWorktreeRequest {
  /** Any worktree of the repository; used only to resolve its shared context. */
  readonly workspace: string
  readonly change: string
  readonly baseRevision?: string
  readonly branch?: string
  /** Optional explicit canonical worktree destination. */
  readonly path?: string
}

export interface ChangeLeadWorktreeVerified {
  readonly ok: true
  /** Native canonical filesystem path of the canonical change workspace. */
  readonly path: string
  /** Folded canonical root identity used for ownership equality. */
  readonly root: string
  readonly branch: string
  readonly baseRevision: string
  readonly head: string
  readonly created: boolean
  readonly reused: boolean
  readonly dirty: boolean
}

export type ChangeLeadWorktreeResult = ChangeLeadWorktreeVerified | WorktreeFailure

/**
 * Resolve or create the one canonical workspace of a change. Existing progress
 * on the canonical branch is preserved and reported; foreign paths, other
 * branches and branch conflicts are refused without resetting anything.
 */
export async function prepareChangeLeadWorkspace(
  request: ChangeLeadWorktreeRequest,
): Promise<ChangeLeadWorktreeResult> {
  if (!CHANGE_NAME.test(request.change)) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      reason: `"${request.change.slice(0, 60)}" is not a valid change name`,
    }
  }
  const branch = request.branch ?? `change/${request.change}`
  const branchCheck = await runGit(request.workspace, [
    'check-ref-format',
    '--branch',
    branch,
  ]).catch(() => ({ code: 1, stdout: '', stderr: 'the workspace is unavailable' }))
  if (branchCheck.code !== 0) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      reason: `the canonical branch "${branch}" is not a valid Git branch`,
      branch,
    }
  }
  let context: RepositoryWorktreeContext
  try {
    context = await resolveContext(request.workspace)
  } catch (error) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  const baseInput = request.baseRevision ?? 'HEAD'
  const resolved = await runGit(context.callerRoot, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${baseInput}^{commit}`,
  ])
  if (resolved.code !== 0 || !/^[0-9a-f]{40,64}$/iu.test(resolved.stdout)) {
    return {
      ok: false,
      code: 'INVALID_BASE_REVISION',
      reason: `the authorized base revision "${baseInput}" is not a commit in this repository`,
      branch,
    }
  }
  const baseRevision = resolved.stdout.toLowerCase()
  const lexical = request.path ?? join(context.parent, `wt-${request.change}`)
  let parentReal: string
  try {
    parentReal = await realpath(dirname(resolve(lexical)))
  } catch (error) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `the canonical workspace parent cannot be resolved: ${String(error)}`,
      branch,
      baseRevision,
    }
  }
  const lexicalPath = join(parentReal, relative(dirname(resolve(lexical)), resolve(lexical)))
  if (
    sameOrNestedPath(lexicalPath, context.repositoryRoot) ||
    sameOrNestedPath(lexicalPath, context.commonDir) ||
    sameOrNestedPath(lexicalPath, context.callerRoot)
  ) {
    return {
      ok: false,
      code: 'PATH_CONFLICT',
      reason: 'the canonical workspace collides with the repository or caller worktree',
      branch,
      baseRevision,
    }
  }
  const root = foldPath(lexicalPath)
  const existingPath = await targetExists(lexicalPath)
  if (existingPath) {
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(lexicalPath)
    } catch (error) {
      return {
        ok: false,
        code: 'PREPARATION_FAILED',
        reason: `the canonical workspace cannot be inspected: ${String(error)}`,
        branch,
        baseRevision,
      }
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return {
        ok: false,
        code: 'PATH_CONFLICT',
        reason:
          'the canonical workspace destination exists but is not a real directory; it was preserved',
        root,
        branch,
        baseRevision,
        preserved: true,
      }
    }
    let real: string
    try {
      real = await realpath(lexicalPath)
    } catch (error) {
      return {
        ok: false,
        code: 'PREPARATION_FAILED',
        reason: `the canonical workspace cannot be resolved: ${String(error)}`,
        branch,
        baseRevision,
      }
    }
    if (foldPath(real) !== root) {
      return {
        ok: false,
        code: 'PATH_CONFLICT',
        reason: 'the canonical workspace resolves through an alias; it was preserved',
        root,
        branch,
        baseRevision,
        preserved: true,
      }
    }
    const top = await runGit(real, ['rev-parse', '--show-toplevel'])
    if (top.code !== 0 || top.stdout === '') {
      return {
        ok: false,
        code: 'FOREIGN_WORKTREE',
        reason: 'the canonical workspace exists but is not a Git worktree; it was preserved',
        root,
        branch,
        baseRevision,
        preserved: true,
      }
    }
    let common: string
    try {
      common = await resolveGitCommonDir(real)
    } catch {
      return {
        ok: false,
        code: 'FOREIGN_WORKTREE',
        reason:
          'the canonical workspace repository relationship cannot be verified; it was preserved',
        root,
        branch,
        baseRevision,
        preserved: true,
      }
    }
    if (foldPath(common) !== foldPath(context.commonDir)) {
      return {
        ok: false,
        code: 'FOREIGN_WORKTREE',
        reason: 'the canonical workspace belongs to a different repository; it was preserved',
        root,
        branch,
        baseRevision,
        preserved: true,
      }
    }
    const headBranch = await runGit(real, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (headBranch.code !== 0 || headBranch.stdout !== branch) {
      return {
        ok: false,
        code: 'BRANCH_CONFLICT',
        reason: `the canonical workspace is on a different branch than "${branch}"; it was preserved`,
        root,
        branch,
        baseRevision,
        preserved: true,
      }
    }
    const head = await runGit(real, ['rev-parse', '--verify', 'HEAD^{commit}'])
    if (head.code !== 0 || !/^[0-9a-f]{40,64}$/iu.test(head.stdout)) {
      return {
        ok: false,
        code: 'PREPARATION_FAILED',
        reason: 'the canonical workspace revision cannot be resolved',
        root,
        branch,
        baseRevision,
      }
    }
    const status = await runGit(real, ['status', '--porcelain=v1', '--untracked-files=all'])
    if (status.code !== 0) {
      return {
        ok: false,
        code: 'PREPARATION_FAILED',
        reason: `the canonical workspace status could not be verified: ${shortReason(status.stderr)}`,
        root,
        branch,
        baseRevision,
      }
    }
    return {
      ok: true,
      path: real,
      root,
      branch,
      baseRevision,
      head: head.stdout.toLowerCase(),
      created: false,
      reused: true,
      dirty: status.stdout !== '',
    }
  }
  const worktrees = await listWorktrees(context)
  const branchRef = `refs/heads/${branch}`
  if (worktrees.some((entry) => entry.branch === branchRef)) {
    return {
      ok: false,
      code: 'BRANCH_CONFLICT',
      reason: `branch "${branch}" is already checked out in another worktree`,
      root,
      branch,
      baseRevision,
    }
  }
  const branchExists = await runGit(context.repositoryRoot, [
    'show-ref',
    '--verify',
    '--quiet',
    branchRef,
  ])
  if (branchExists.code !== 0 && branchExists.code !== 1) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `branch existence could not be verified: ${shortReason(branchExists.stderr)}`,
      root,
      branch,
      baseRevision,
    }
  }
  let add: { readonly code: number; readonly stdout: string; readonly stderr: string }
  if (branchExists.code === 0) {
    const branchHead = await runGit(context.repositoryRoot, [
      'rev-parse',
      '--verify',
      `${branchRef}^{commit}`,
    ])
    if (branchHead.code !== 0 || branchHead.stdout.toLowerCase() !== baseRevision) {
      return {
        ok: false,
        code: 'BRANCH_CONFLICT',
        reason: `branch "${branch}" already exists at a different revision`,
        root,
        branch,
        baseRevision,
      }
    }
    add = await runGit(context.repositoryRoot, ['worktree', 'add', lexicalPath, branch])
  } else {
    add = await runGit(context.repositoryRoot, [
      'worktree',
      'add',
      '-b',
      branch,
      lexicalPath,
      baseRevision,
    ])
  }
  if (add.code !== 0) {
    return {
      ok: false,
      code: 'PREPARATION_FAILED',
      reason: `the canonical workspace could not be created: ${shortReason(add.stderr)}`,
      root,
      branch,
      baseRevision,
      preserved: await targetExists(lexicalPath),
    }
  }
  const real = await realpath(lexicalPath)
  const head = await runGit(real, ['rev-parse', '--verify', 'HEAD^{commit}'])
  return {
    ok: true,
    path: real,
    root: foldPath(real),
    branch,
    baseRevision,
    head: head.code === 0 ? head.stdout.toLowerCase() : baseRevision,
    created: true,
    reused: false,
    dirty: false,
  }
}
