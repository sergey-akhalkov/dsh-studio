import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CommandRunner } from './command.js'
import { commandInvocation } from './command.js'
import type { BacklogConfig } from './config.js'
import {
  appAccountOf,
  appTokenEnv,
  type CredentialReader,
  type GithubApi,
  mintInstallationToken,
  readPrivateKey,
} from './github.js'
import { performanceLabelConflict } from './performance-publication.js'
import { tokenomicsLabelConflict } from './tokenomics-window.js'

/**
 * The one-pass preflight: every prerequisite the automation needs is checked
 * before a task or a write, and the first missing one stops the run with
 * exactly one remedy line. The check itself writes nothing.
 */

export interface PreflightInput {
  /** The checkout the automation runs in. */
  readonly root: string
  readonly config: BacklogConfig
  readonly credentials: CredentialReader
  readonly api: GithubApi
  readonly gh: CommandRunner
  readonly openspec: CommandRunner
  /** The Host tool registry; an enabled retro job needs both retro tools. */
  readonly tools?: { get(name: string): unknown }
  /** The Host skill registry; an enabled retro job needs the bundled skill. */
  readonly skills?: { list(request: { readonly cwd: string }): Promise<readonly unknown[]> }
  readonly now?: number
  readonly signal?: AbortSignal
}

export type PreflightResult =
  | {
      readonly ok: true
      readonly repository: string
      readonly ownerLogin: string
      readonly appLogin: string
      readonly appAccountId?: number | string
    }
  | { readonly ok: false; readonly remedy: string }

function failure(remedy: string): PreflightResult {
  return { ok: false, remedy }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function firstLine(text: string): string {
  return text.split('\n')[0]?.trim() ?? ''
}

function jsonOf<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

/** Repository path of the inventory the dependency job checks. */
const DEPENDENCY_INVENTORY = 'packages/plugin-dependencies/dependencies.yml'

/** Run every missing-prerequisite check; the first failure owns the one remedy line. */
export async function runPreflight(input: PreflightInput): Promise<PreflightResult> {
  const signal = input.signal

  if (input.config.tracker !== 'github') {
    return failure(
      `Configure tracker "github" in .dsh/backlog.json; no adapter exists for "${input.config.tracker}"`,
    )
  }
  // The approval-label collision is a configuration error: fail before any gh
  // inventory call or label suggestion.
  const labelConflict = performanceLabelConflict(input.config)
  if (labelConflict !== undefined) return failure(labelConflict)
  const tokenomicsConflict = tokenomicsLabelConflict(input.config)
  if (tokenomicsConflict !== undefined) return failure(tokenomicsConflict)

  const auth = await input.gh.run('gh', ['auth', 'status'], { signal })
  if (auth.exitCode !== 0) {
    return failure(
      `Run \`gh auth login\` as the repository owner; \`gh auth status\` failed: ${firstLine(auth.stderr)}`,
    )
  }
  // `gh api` has no `--json` flag; the REST response already names the login.
  const owner = await input.gh.run('gh', ['api', 'user'], { signal })
  const ownerLogin = jsonOf<{ login?: unknown }>(owner.stdout)?.login
  if (owner.exitCode !== 0 || typeof ownerLogin !== 'string' || ownerLogin.trim() === '') {
    return failure('Run `gh auth login` as the repository owner; the owner login could not be read')
  }

  if (input.config.app.appId === '' || input.config.app.installationId === '') {
    return failure(
      'Set app.appId and app.installationId in .dsh/backlog.json to the installed GitHub App values',
    )
  }

  let privateKey: string
  try {
    privateKey = await readPrivateKey(input.credentials, input.config.app.privateKeySecret)
  } catch (error) {
    return failure(messageOf(error))
  }

  let token: string
  try {
    token = (
      await mintInstallationToken({
        appId: input.config.app.appId,
        installationId: input.config.app.installationId,
        privateKey,
        api: input.api,
        ...(input.now === undefined ? {} : { now: input.now }),
        ...(signal === undefined ? {} : { signal }),
      })
    ).token
  } catch (error) {
    return failure(messageOf(error))
  }

  let appLogin: string
  let appAccountId: number | string | undefined
  try {
    const account = await appAccountOf({
      appId: input.config.app.appId,
      privateKey,
      api: input.api,
      ...(input.now === undefined ? {} : { now: input.now }),
      ...(signal === undefined ? {} : { signal }),
    })
    appLogin = account.login
    appAccountId = account.id
  } catch (error) {
    return failure(messageOf(error))
  }

  let repository: string
  if (input.config.repository !== undefined) {
    repository = input.config.repository
  } else {
    const view = await input.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
      cwd: input.root,
      env: appTokenEnv(token),
      signal,
    })
    const name = jsonOf<{ nameWithOwner?: unknown }>(view.stdout)?.nameWithOwner
    if (view.exitCode !== 0 || typeof name !== 'string' || name.trim() === '') {
      return failure(
        'Run `gh repo view --json nameWithOwner` in the automation checkout; the target repository could not be read',
      )
    }
    repository = name
  }

  // The installation list is paginated (100 per page) and its failure is a
  // preflight failure like any other, never a thrown `fetch failed`.
  let installed = false
  try {
    for (let page = 1; ; page += 1) {
      const installations = await input.api.request<{
        repositories?: ReadonlyArray<{ full_name?: unknown }>
      }>({
        method: 'GET',
        path: `/installation/repositories?per_page=100&page=${String(page)}`,
        token,
        ...(signal === undefined ? {} : { signal }),
      })
      if (installations.status !== 200) {
        return failure(
          `Check the GitHub App installation on ${repository}; listing its repositories was refused (HTTP ${String(installations.status)})`,
        )
      }
      const repositories = installations.data.repositories ?? []
      if (
        repositories.some(
          (entry) => String(entry.full_name).toLowerCase() === repository.toLowerCase(),
        )
      ) {
        installed = true
        break
      }
      if (repositories.length < 100) break
    }
  } catch (error) {
    return failure(
      `Check the GitHub App installation on ${repository}; the installation repository list could not be read: ${firstLine(messageOf(error))}`,
    )
  }
  if (!installed) {
    return failure(
      `Install the GitHub App on ${repository} with contents, issues, and pull-request write access, then retry`,
    )
  }

  const invocation = commandInvocation('openspec', ['list', '--json'])
  const openspec = await input.openspec.run(invocation.command, invocation.args, {
    cwd: input.root,
    signal,
  })
  const openspecRoot = jsonOf<{ root?: unknown }>(openspec.stdout)?.root
  if (openspec.exitCode !== 0 || openspecRoot === undefined || openspecRoot === null) {
    return failure('Run `openspec init` in the automation checkout; no OpenSpec root was found')
  }

  const labels = await input.gh.run('gh', ['label', 'list', '--limit', '100', '--json', 'name'], {
    cwd: input.root,
    env: appTokenEnv(token),
    signal,
  })
  const labelNames = (jsonOf<Array<{ name?: unknown }>>(labels.stdout) ?? [])
    .map((entry) => (typeof entry.name === 'string' ? entry.name : ''))
    .filter((name) => name !== '')
  if (labels.exitCode !== 0) {
    return failure(
      'Run `gh label list` with the app installation token; the label inventory could not be read',
    )
  }
  for (const label of [
    input.config.labels.approval,
    input.config.labels.automation,
    input.config.labels.exploratory,
    input.config.labels.refactoring,
    input.config.labels.explore,
    input.config.labels.exploreDone,
    input.config.labels.propose,
    input.config.labels.proposeDone,
    input.config.labels.changeProposal,
    input.config.labels.applyReady,
    input.config.labels.apply,
    input.config.labels.changeApplying,
    input.config.labels.applyDone,
  ]) {
    if (!labelNames.includes(label)) {
      return failure(`Create the missing label "${label}" with \`gh label create "${label}"\``)
    }
  }

  // The dependency job ships disabled, so its label and inventory are required
  // only once the owner enables a job of that kind.
  if (input.config.jobs.some((job) => job.kind === 'dependency-update' && job.enabled)) {
    const label = input.config.labels.dependencies
    if (!labelNames.includes(label)) {
      return failure(`Create the missing label "${label}" with \`gh label create "${label}"\``)
    }
    let inventory = ''
    try {
      inventory = await readFile(join(input.root, DEPENDENCY_INVENTORY), { encoding: 'utf8' })
    } catch {
      inventory = ''
    }
    if (inventory.trim() === '') {
      return failure(
        `Restore ${DEPENDENCY_INVENTORY} in the automation checkout; the dependency inventory could not be read`,
      )
    }
  }

  const retro = input.config.jobs.find((job) => job.id === 'retro')
  if (retro?.enabled === true) {
    const missing = ['session_retro_evidence', 'session_retro_publish'].filter(
      (name) => input.tools?.get(name) === undefined,
    )
    if (input.skills !== undefined) {
      let listed = false
      try {
        listed = (await input.skills.list({ cwd: input.root })).some(
          (entry) => isRecord(entry) && entry.name === 'session-retro',
        )
      } catch {
        listed = false
      }
      if (!listed) missing.push('session-retro skill')
    } else {
      missing.push('session-retro skill')
    }
    if (missing.length > 0) {
      return failure(
        `Enable the dsh-studio-session-retro row in the profile and start a fresh session for the enabled retro job (missing: ${missing.join(', ')})`,
      )
    }
  }

  const performance = input.config.jobs.find((job) => job.id === 'performance-tuning')
  if (performance?.enabled === true) {
    const requiredLabel = 'performance-optimization'
    if (!labelNames.includes(requiredLabel)) {
      const renamed = labelNames.some((name) => name.toLowerCase() === requiredLabel)
      return failure(
        renamed
          ? `Rename the label "${requiredLabel}" to the exact lower-case "${requiredLabel}" used by the publisher`
          : `Create the missing label "${requiredLabel}" with \`gh label create "${requiredLabel}"\``,
      )
    }
    const missing = ['performance_evidence', 'performance_window', 'backlog_publish'].filter(
      (name) => input.tools?.get(name) === undefined,
    )
    if (input.skills !== undefined) {
      let names: string[] = []
      try {
        names = (await input.skills.list({ cwd: input.root })).flatMap((entry) =>
          isRecord(entry) && typeof entry.name === 'string' ? [entry.name] : [],
        )
      } catch {
        names = []
      }
      for (const skill of ['backlog-performance-tuning', 'openspec-explore']) {
        if (!names.includes(skill)) missing.push(skill)
      }
    } else {
      missing.push('backlog-performance-tuning', 'openspec-explore')
    }
    if (missing.length > 0) {
      return failure(
        `Enable the dsh-studio-backlog row with the observability evidence service and the installed openspec-explore skill, then start a fresh session for the enabled performance-tuning job (missing: ${missing.join(', ')})`,
      )
    }
  }

  const tokenomics = input.config.jobs.find((job) => job.id === 'tokenomics')
  if (tokenomics?.enabled === true) {
    const requiredLabel = 'tokenomics'
    if (!labelNames.includes(requiredLabel)) {
      const renamed = labelNames.some((name) => name.toLowerCase() === requiredLabel)
      return failure(
        renamed
          ? `Rename the label "${requiredLabel}" to the exact lower-case "${requiredLabel}" used by the publisher`
          : `Create the missing label "${requiredLabel}" with \`gh label create "${requiredLabel}"\`; the tokenomics automation never creates labels automatically`,
      )
    }
    const missing = ['tokenomics_evidence', 'tokenomics_window', 'backlog_publish'].filter(
      (name) => input.tools?.get(name) === undefined,
    )
    if (input.skills !== undefined) {
      let names: string[] = []
      try {
        names = (await input.skills.list({ cwd: input.root })).flatMap((entry) =>
          isRecord(entry) && typeof entry.name === 'string' ? [entry.name] : [],
        )
      } catch {
        names = []
      }
      for (const skill of ['backlog-tokenomics', 'openspec-explore']) {
        if (!names.includes(skill)) missing.push(skill)
      }
    } else {
      missing.push('backlog-tokenomics', 'openspec-explore')
    }
    if (missing.length > 0) {
      return failure(
        `Enable the dsh-studio-backlog row with the observability evidence service and the installed openspec-explore skill, then start a fresh session for the enabled tokenomics job (missing: ${missing.join(', ')})`,
      )
    }
  }

  return {
    ok: true,
    repository,
    ownerLogin,
    appLogin,
    ...(appAccountId === undefined ? {} : { appAccountId }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
