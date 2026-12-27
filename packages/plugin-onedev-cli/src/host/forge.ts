/** OneDev change-request provider for the DSH forge registry. */

import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type {
  ChangeRequestBrief,
  ChangeRequestCheck,
  ChangeRequestKey,
  ChangeRequestRef,
  ChangeRequestReviewer,
  ChangeRequestSnapshot,
  CheckState,
  ChecksRollup,
  ForgeActionFailure,
  ForgeActionProvider,
  ForgeCodeProvider,
  ForgeFailure,
  ForgeProvider,
  ForgeReadiness,
  ForgeRepository,
  ForgeStatusProvider,
  MergeMethod,
  MergeRequest,
  ReviewDecision,
} from '@deepseek-ai/dsh-experimental-forge/types'
import type {
  ForgeCommandArguments,
  ForgeCommandRule,
  ForgeCommandSelection,
} from '@deepseek-ai/dsh-experimental-forge-session'
import {
  normalizeServerOrigin,
  type TodCredentialSettings,
  type TodCredentialsProvider,
} from './config.js'

const FORGE = 'onedev'
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_DIFF_BYTES = 8 * 1024 * 1024
const MAX_STATS_BYTES = 1024 * 1024
const HEAD_LOOKUP_PAGE_SIZE = 100
const HEAD_LOOKUP_MAX_PAGES = 10
const MAX_ERROR_CHARS = 500
const HOST = /^[a-z0-9.-]+(?::\d+)?$/i
const FULL_SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i
const PULL_PATH = /^https?:\/\/[^\s"'<>]+\/~pulls\/[1-9]\d*(?:[/?#][^\s"'<>]*)?$/i

type RecordValue = Record<string, unknown>

function recordOf(value: unknown): RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : {}
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function failure(code: ForgeFailure['code'], message: string): ForgeFailure {
  return { code, message: message.slice(0, MAX_ERROR_CHARS) }
}

function isFailure(value: unknown): value is ForgeFailure {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { code?: unknown; message?: unknown }
  return typeof candidate.code === 'string' && typeof candidate.message === 'string'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function abortError(): Error {
  const error = new Error('OneDev request cancelled')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError()
}

function projectPathOf(repository: Pick<ForgeRepository, 'owner' | 'name'>): string {
  return repository.owner === '' ? repository.name : `${repository.owner}/${repository.name}`
}

function referenceOf(ref: ChangeRequestRef): string {
  return `${projectPathOf(ref.repository)}#${ref.number}`
}

function keyOf(ref: ChangeRequestRef): ChangeRequestKey {
  const { forge, host, owner, name } = ref.repository
  return `${forge}:${host}/${owner}/${name}#${ref.number}`.toLowerCase() as ChangeRequestKey
}

function encodePath(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function hostOfOrigin(origin: string): string | undefined {
  try {
    const url = new URL(origin)
    return hostOfUrl(url)
  } catch {
    return undefined
  }
}

function hostOfUrl(url: URL): string {
  return url.host.toLowerCase()
}

function bareHost(host: string): string {
  return host.replace(/:\d+$/u, '').toLowerCase()
}

function parseRemote(url: string, expectedHost: string): ForgeRepository | undefined {
  const value = url.trim()
  if (value === '') return undefined
  let host: string | undefined
  let pathname: string | undefined
  const scp = /^[^@\s]+@([^:/\s]+):(.+)$/u.exec(value)
  if (scp !== null && !value.includes('://')) {
    host = scp[1]?.toLowerCase()
    pathname = scp[2]
  } else {
    try {
      const parsed = new URL(value)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        host = hostOfUrl(parsed)
      } else if (parsed.protocol === 'ssh:' || parsed.protocol === 'git:') {
        host = parsed.hostname.toLowerCase()
      } else {
        return undefined
      }
      pathname = parsed.pathname
    } catch {
      return undefined
    }
  }
  if (host === undefined || pathname === undefined) return undefined
  const transport = value.includes('://') ? value.slice(0, value.indexOf(':')).toLowerCase() : 'ssh'
  const remoteHostMatches =
    transport === 'http' || transport === 'https'
      ? host === expectedHost.toLowerCase()
      : host === bareHost(expectedHost)
  if (!remoteHostMatches) return undefined
  let path: string
  try {
    path = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  const segments = path.replace(/^\/+|\/+$/gu, '').split('/')
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  )
    return undefined
  const last = segments.length - 1
  const name = segments[last]?.replace(/\.git$/iu, '')
  if (name === undefined || name === '') return undefined
  segments[last] = name
  return {
    forge: FORGE,
    host: expectedHost.toLowerCase(),
    owner: segments.slice(0, -1).join('/'),
    name,
  }
}

function parsePullRequestUrl(url: string, expectedHost: string): ChangeRequestRef | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (hostOfUrl(parsed) !== expectedHost.toLowerCase()) return undefined
  let path: string
  try {
    path = decodeURIComponent(parsed.pathname)
  } catch {
    return undefined
  }
  const segments = path.replace(/^\/+|\/+$/gu, '').split('/')
  const marker = segments.indexOf('~pulls')
  if (marker < 1) return undefined
  const numberText = segments[marker + 1]
  if (numberText === undefined || !/^[1-9]\d*$/u.test(numberText)) return undefined
  const number = Number(numberText)
  if (!Number.isSafeInteger(number)) return undefined
  const project = segments.slice(0, marker)
  if (project.some((segment) => segment === '' || segment === '.' || segment === '..'))
    return undefined
  const name = project[project.length - 1]
  if (name === undefined) return undefined
  return {
    repository: {
      forge: FORGE,
      host: expectedHost.toLowerCase(),
      owner: project.slice(0, -1).join('/'),
      name,
    },
    number,
  }
}

function methodOf(strategy: unknown): MergeMethod {
  if (strategy === 'SQUASH_SOURCE_BRANCH_COMMITS') return 'squash'
  if (strategy === 'REBASE_SOURCE_BRANCH_COMMITS') return 'rebase'
  return 'merge'
}

function escapeQuery(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function isPullRequestUrl(value: string): boolean {
  return PULL_PATH.test(value)
}

function pullRequestUrlsFromText(text: string, allowAny: boolean): string[] {
  const urls = new Set<string>()
  const trimmed = text.trim()
  if (trimmed !== '') {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const add = (value: unknown): void => {
        if (typeof value === 'string' && isPullRequestUrl(value)) urls.add(value)
      }
      if (Array.isArray(parsed)) {
        for (const item of parsed) add(recordOf(item).link)
      } else {
        add(recordOf(parsed).link)
      }
    } catch {
      // Plain text output is read below.
    }
    for (const line of trimmed.split(/\r?\n/u)) {
      const match = /^(?:url:\s+)?(https?:\/\/\S+)\s*$/iu.exec(line.trim())
      if (match?.[1] !== undefined && isPullRequestUrl(match[1])) urls.add(match[1])
    }
    if (allowAny) {
      for (const match of text.matchAll(/https?:\/\/[^\s"'<>]+/gu)) {
        if (isPullRequestUrl(match[0])) urls.add(match[0])
      }
    }
  }
  return [...urls]
}

export interface TodCommandResultLike {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly cancelled: boolean
  readonly stdout: string
  readonly stderr: string
}

/** Change-request URLs a successful tod command reports for itself. */
export function todOutputPullRequestUrls(
  argv: readonly string[],
  output: TodCommandResultLike,
): string[] {
  if (output.exitCode !== 0 || output.timedOut || output.cancelled) return []
  if (argv[0] !== 'pr' || argv[1] === undefined) return []
  const allowAny = argv[1] === 'create' || argv[1] === 'new'
  if (
    !allowAny &&
    ![
      'get',
      'edit',
      'checkout',
      'merge',
      'discard',
      'approve',
      'request-changes',
      'get-patch',
      'get-diff',
      'get-comments',
      'get-code-comments',
    ].includes(argv[1])
  )
    return []
  return pullRequestUrlsFromText(`${output.stdout}\n${output.stderr}`, allowAny)
}

function selectTodPullRequest(
  command: ForgeCommandArguments,
  environment: Readonly<Record<string, string>>,
): ForgeCommandSelection | undefined {
  if (command.kind === 'api-request') return undefined
  const [selector] = command.operands
  if (selector === undefined) return undefined
  if (/^https?:\/\//iu.test(selector)) {
    return /\/~pulls\/[1-9]\d*(?:[/?#]|$)/u.test(selector) ? { url: selector } : undefined
  }
  const server = environment.ONEDEV_SERVER_URL?.trim()
  const origin = server === undefined ? undefined : normalizeServerOrigin(server)
  const match = /^([^\s#]+)#([1-9]\d*)$/u.exec(selector)
  if (origin === undefined || match === null) return undefined
  return { url: `${origin}/${match[1]}/~pulls/${match[2]}` }
}

/** The `tod` shell commands that bind OneDev pull requests to a Session. */
export const TOD_COMMAND_RULE: ForgeCommandRule = {
  id: 'tod',
  version: 1,
  executable: 'tod',
  creates: [
    ['pr', 'create'],
    ['pr', 'new'],
  ],
  references: {
    subcommands: [
      ['pr', 'get'],
      ['pr', 'edit'],
      ['pr', 'checkout'],
      ['pr', 'merge'],
      ['pr', 'discard'],
      ['pr', 'approve'],
      ['pr', 'request-changes'],
      ['pr', 'get-patch'],
      ['pr', 'get-diff'],
      ['pr', 'get-comments'],
      ['pr', 'get-code-comments'],
    ],
    valueOptions: [
      '--working-dir',
      '--title',
      '--description',
      '--description-file',
      '--assignee',
      '--reviewer',
      '--label',
      '--attach',
      '--merge-strategy',
      '--source-branch',
      '--target-branch',
      '--source-project',
      '--target-project',
      '--add-reviewer',
      '--remove-reviewer',
      '--auto-merge-commit-message',
      '--commit-message',
      '--summary',
      '--summary-file',
      '--comment',
      '--comment-file',
      '--since-update',
      '--until-update',
    ],
    flagOptions: ['--auto-merge', '--for-code-review', '--for-write', '--help', '-h'],
  },
  apiRequests: { subcommands: [], valueOptions: [], flagOptions: [] },
  changeRequestPath: String.raw`\/~pulls\/[1-9]\d*`,
  urlMembers: ['link'],
  select: selectTodPullRequest,
}

export interface ForgeHttpOptions {
  readonly url: string
  readonly token: string
  readonly signal: AbortSignal
  readonly method?: 'GET' | 'POST'
  readonly body?: string
  readonly contentType?: string
  readonly accept?: string
  readonly caFile?: string
  readonly maxBytes?: number
}

/** One failed OneDev HTTP call, with whether the request may have reached the server. */
export class OneDevHttpError extends Error {
  readonly status: number | undefined
  readonly code: ForgeFailure['code']
  readonly sent: boolean
  readonly timedOut: boolean

  constructor(
    message: string,
    options: {
      status?: number
      code?: ForgeFailure['code']
      sent?: boolean
      timedOut?: boolean
    } = {},
  ) {
    super(message.slice(0, MAX_ERROR_CHARS))
    this.name = 'OneDevHttpError'
    this.status = options.status
    this.code = options.code ?? 'unavailable'
    this.sent = options.sent ?? false
    this.timedOut = options.timedOut ?? false
  }
}

export async function oneDevHttpRequest(options: ForgeHttpOptions): Promise<string> {
  throwIfAborted(options.signal)
  let url: URL
  try {
    url = new URL(options.url)
  } catch {
    throw new OneDevHttpError('OneDev produced an invalid request URL', { code: 'unavailable' })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new OneDevHttpError('OneDev URL must use http or https', { code: 'unavailable' })
  let ca: Buffer | undefined
  if (url.protocol === 'https:' && options.caFile !== undefined) {
    try {
      ca = await readFile(options.caFile)
    } catch {
      throw new OneDevHttpError('OneDev trust-certs file could not be read', {
        code: 'unavailable',
      })
    }
  }
  throwIfAborted(options.signal)
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.token}`,
    accept: options.accept ?? 'application/json',
    'user-agent': 'dsh-studio-onedev-forge',
  }
  if (options.body !== undefined) {
    headers['content-type'] = options.contentType ?? 'application/json'
    headers['content-length'] = String(Buffer.byteLength(options.body))
  }
  return await new Promise<string>((resolve, reject) => {
    let settled = false
    let sent = false
    let timedOut = false
    const finish = (error: Error | undefined, value?: string): void => {
      if (settled) return
      settled = true
      options.signal.removeEventListener('abort', onAbort)
      if (error === undefined) resolve(value ?? '')
      else reject(error)
    }
    const onAbort = (): void => {
      timedOut = true
      req.destroy(new Error('OneDev request cancelled'))
    }
    const transport = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = transport(
      url,
      {
        method: options.method ?? 'GET',
        headers,
        ...(ca === undefined ? {} : { ca }),
      },
      (response) => {
        const status = response.statusCode ?? 0
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            response.destroy()
            finish(
              new OneDevHttpError('OneDev response exceeds the size limit', {
                status,
                code: 'too-large',
                sent,
              }),
            )
            return
          }
          chunks.push(chunk)
        })
        response.on('error', (error) => {
          finish(
            new OneDevHttpError(`OneDev response failed: ${error.message}`, {
              status,
              sent,
            }),
          )
        })
        response.on('end', () => {
          if (settled) return
          const text = Buffer.concat(chunks).toString('utf8')
          if (status >= 400) {
            const detail = text.replace(/\s+/gu, ' ').trim().slice(0, MAX_ERROR_CHARS)
            const code: ForgeFailure['code'] =
              status === 401 || status === 403
                ? 'unauthenticated'
                : status === 404
                  ? 'not-found'
                  : status === 413
                    ? 'too-large'
                    : status === 429
                      ? 'rate-limited'
                      : 'unavailable'
            finish(
              new OneDevHttpError(
                `OneDev returned HTTP ${status}${detail === '' ? '' : `: ${detail}`}`,
                { status, code, sent },
              ),
            )
            return
          }
          finish(undefined, text)
        })
      },
    )
    req.on('finish', () => {
      sent = true
    })
    req.on('error', (error) => {
      const timeout = timedOut || options.signal.aborted
      finish(
        new OneDevHttpError(
          timeout ? 'OneDev request was cancelled' : `OneDev request failed: ${error.message}`,
          { code: 'unavailable', sent, timedOut: timeout },
        ),
      )
    })
    options.signal.addEventListener('abort', onAbort, { once: true })
    if (options.signal.aborted) {
      onAbort()
      return
    }
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

interface OneDevConnection {
  readonly origin: string
  readonly token: string
  readonly caFile?: string
}

export interface OneDevForgeProviderOptions {
  readonly origin: string
  readonly host: string
  readonly credentials: TodCredentialsProvider
  readonly request?: (options: ForgeHttpOptions) => Promise<string>
  readonly log?: (message: string) => void
}

interface Detail {
  readonly raw: RecordValue
  readonly headSha: string
}

/** DSH forge provider backed by OneDev's REST and tod helper endpoints. */
export class OneDevForgeProvider implements ForgeProvider {
  readonly forge = FORGE
  readonly label = 'OneDev'
  readonly changeRequestNoun = 'pull-request' as const
  readonly hosts: readonly string[]
  readonly #origin: string
  readonly #host: string
  readonly #credentials: TodCredentialsProvider
  readonly #request: (options: ForgeHttpOptions) => Promise<string>
  readonly #log: (message: string) => void
  readonly #stats = new Map<string, StatsCacheEntry>()
  readonly #statReads = new Map<string, Promise<StatsCounts>>()
  readonly #statDesired = new Map<string, { tupleKey: string; generation: number }>()
  readonly #projects = new Map<string, number>()
  readonly status: ForgeStatusProvider
  readonly actions: ForgeActionProvider
  readonly code: ForgeCodeProvider

  constructor(options: OneDevForgeProviderOptions) {
    const origin = normalizeServerOrigin(options.origin)
    const host = options.host.toLowerCase()
    if (origin === undefined || !HOST.test(host))
      throw new Error('OneDev forge provider requires a valid http(s) origin and host')
    this.#origin = origin
    this.#host = host
    this.hosts = [host]
    this.#credentials = options.credentials
    this.#request = options.request ?? oneDevHttpRequest
    this.#log = options.log ?? (() => {})
    this.status = {
      fetch: async (refs, signal) => await this.#fetchSnapshots(refs, signal),
      snapshotBatchSize: 4,
      briefs: {
        fetchBriefs: async (refs, signal) => await this.#fetchBriefs(refs, signal),
        briefBatchSize: 8,
      },
    }
    this.actions = {
      markReady: async (ref, signal) => await this.#markReady(ref, signal),
      merge: async (ref, request, signal) => await this.#merge(ref, request, signal),
    }
    this.code = {
      diff: async (ref, headSha, signal) => await this.#diff(ref, headSha, signal),
      fileText: async (ref, commit, path, signal) =>
        await this.#fileText(ref, commit, path, signal),
      fileUrl: (ref, commit, path) => this.#fileUrl(ref, commit, path),
    }
  }

  repositoryFromRemote(url: string): ForgeRepository | undefined {
    return parseRemote(url, this.#host)
  }

  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    return parsePullRequestUrl(url, this.#host)
  }

  changeRequestUrl(ref: ChangeRequestRef): string {
    return `${this.#origin}/${encodePath(projectPathOf(ref.repository))}/~pulls/${ref.number}`
  }

  async findByHead(
    repository: ForgeRepository,
    branch: string,
    signal: AbortSignal,
  ): Promise<readonly ChangeRequestRef[] | ForgeFailure> {
    if (repository.forge !== FORGE || repository.host.toLowerCase() !== this.#host)
      return failure('unavailable', `OneDev does not serve ${repository.host}`)
    const project = projectPathOf(repository)
    try {
      const projectDetail = await this.#json(
        `/tod/get-project?project=${encodeURIComponent(project)}`,
        signal,
      )
      if (stringOf(recordOf(projectDetail).defaultBranch) === branch) return []
      const query = `open and "Source Branch" is "${escapeQuery(branch)}"`
      const refs: ChangeRequestRef[] = []
      const seenNumbers = new Set<number>()
      const seenRawKeys = new Set<string>()
      for (let page = 0; page < HEAD_LOOKUP_MAX_PAGES; page += 1) {
        const offset = page * HEAD_LOOKUP_PAGE_SIZE
        const result = await this.#json(
          `/tod/query-pull-requests?query=${encodeURIComponent(query)}&offset=${offset}&count=${HEAD_LOOKUP_PAGE_SIZE}`,
          signal,
        )
        if (!Array.isArray(result))
          return failure('unavailable', 'OneDev returned an invalid pull-request list')
        const rawKeys = result.map((item) => {
          const row = recordOf(item)
          const number = row.number
          return typeof number === 'number' && Number.isSafeInteger(number) && number > 0
            ? `n:${number}`
            : `r:${JSON.stringify(item)}`
        })
        const hasNewRaw = rawKeys.some((key) => !seenRawKeys.has(key))
        for (const key of rawKeys) seenRawKeys.add(key)
        for (const item of result) {
          const row = recordOf(item)
          const number = row.number
          if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) continue
          if (stringOf(row.sourceBranch) !== branch) continue
          if (stringOf(row.sourceProject) !== project || stringOf(row.targetProject) !== project)
            continue
          const status = stringOf(row.status)
          if (status !== undefined && !status.toUpperCase().startsWith('OPEN')) continue
          if (seenNumbers.has(number)) continue
          seenNumbers.add(number)
          refs.push({
            repository: { ...repository, owner: repository.owner, name: repository.name },
            number,
          })
        }
        if (result.length < HEAD_LOOKUP_PAGE_SIZE || !hasNewRaw) break
      }
      return refs
    } catch (error) {
      throwIfCancelled(error, signal)
      return failureOfHttp(error)
    }
  }

  async readiness(host: string, signal: AbortSignal): Promise<ForgeReadiness> {
    if (host.toLowerCase() !== this.#host)
      return {
        state: 'unavailable',
        message: `OneDev is configured for ${this.#host}, not ${host}.`,
        signIn: null,
      }
    const connection = await this.#connection(signal)
    if (isFailure(connection)) {
      return {
        state: connection.code === 'unauthenticated' ? 'unauthenticated' : 'unavailable',
        message: connection.message,
        signIn: null,
      }
    }
    try {
      await this.#request({
        url: `${connection.origin}/~api/tod/get-login-name`,
        token: connection.token,
        ...(connection.caFile === undefined ? {} : { caFile: connection.caFile }),
        signal,
        maxBytes: 16 * 1024,
      })
      return { state: 'ready', message: null, signIn: null }
    } catch (error) {
      throwIfCancelled(error, signal)
      const failed = failureOfHttp(error)
      return {
        state: failed.code === 'unauthenticated' ? 'unauthenticated' : 'unavailable',
        message: failed.message,
        signIn: null,
      }
    }
  }

  async #connection(signal: AbortSignal): Promise<OneDevConnection | ForgeFailure> {
    throwIfAborted(signal)
    let settings: TodCredentialSettings
    try {
      settings = await this.#credentials()
    } catch (error) {
      return failure('unavailable', errorMessage(error))
    }
    throwIfAborted(signal)
    const origin =
      settings.serverUrl === undefined ? undefined : normalizeServerOrigin(settings.serverUrl)
    if (origin === undefined || origin !== this.#origin)
      return failure(
        'unavailable',
        'OneDev server URL is not configured in Settings → Plugins → OneDev CLI for this provider.',
      )
    if (settings.accessToken === undefined)
      return failure(
        'unauthenticated',
        'OneDev access token is not configured. Open Settings → Plugins → OneDev CLI and save a token.',
      )
    return {
      origin,
      token: settings.accessToken,
      ...(settings.trustCertsFile === undefined ? {} : { caFile: settings.trustCertsFile }),
    }
  }

  async #apiText(
    path: string,
    signal: AbortSignal,
    maxBytes?: number,
    accept = 'application/json',
  ): Promise<string> {
    const connection = await this.#connection(signal)
    if (isFailure(connection))
      throw new OneDevHttpError(connection.message, { code: connection.code })
    try {
      return await this.#request({
        url: `${connection.origin}/~api${path}`,
        token: connection.token,
        ...(connection.caFile === undefined ? {} : { caFile: connection.caFile }),
        accept,
        signal,
        ...(maxBytes === undefined ? {} : { maxBytes }),
      })
    } catch (error) {
      throwIfCancelled(error, signal)
      throw error
    }
  }

  async #apiPost(
    path: string,
    body: string,
    contentType: string,
    signal: AbortSignal,
  ): Promise<string> {
    const connection = await this.#connection(signal)
    if (isFailure(connection))
      throw new OneDevHttpError(connection.message, { code: connection.code })
    return await this.#request({
      url: `${connection.origin}/~api${path}`,
      token: connection.token,
      ...(connection.caFile === undefined ? {} : { caFile: connection.caFile }),
      method: 'POST',
      body,
      contentType,
      signal,
    })
  }

  async #patch(ref: ChangeRequestRef, signal: AbortSignal, maxBytes: number): Promise<string> {
    const reference = encodeURIComponent(referenceOf(ref))
    try {
      return await this.#apiText(
        `/tod/get-pull-request-diff?reference=${reference}`,
        signal,
        maxBytes,
        'text/plain',
      )
    } catch (error) {
      if (!isOneDevHttpError(error) || error.status !== 404) throw error
    }
    // OneDev versions before get-pull-request-diff serve a patch by download.
    const info = recordOf(
      await this.#json(`/tod/get-pull-request-patch-info?reference=${reference}`, signal),
    )
    const projectId = info.projectId
    const oldCommit = stringOf(info.oldCommitHash)
    const newCommit = stringOf(info.newCommitHash)
    if (
      (typeof projectId !== 'string' && typeof projectId !== 'number') ||
      oldCommit === undefined ||
      newCommit === undefined
    )
      throw new OneDevHttpError('OneDev returned incomplete patch information', {
        code: 'unavailable',
      })
    return await this.#download(
      `${this.#origin}/~downloads/projects/${encodeURIComponent(String(projectId))}/patch?` +
        `old-commit=${encodeURIComponent(oldCommit)}&new-commit=${encodeURIComponent(newCommit)}` +
        '&for-code-review=false',
      signal,
      maxBytes,
    )
  }

  async #download(url: string, signal: AbortSignal, maxBytes: number): Promise<string> {
    const connection = await this.#connection(signal)
    if (isFailure(connection))
      throw new OneDevHttpError(connection.message, { code: connection.code })
    try {
      return await this.#request({
        url,
        token: connection.token,
        ...(connection.caFile === undefined ? {} : { caFile: connection.caFile }),
        accept: 'text/plain',
        signal,
        maxBytes,
      })
    } catch (error) {
      throwIfCancelled(error, signal)
      throw error
    }
  }

  async #json(path: string, signal: AbortSignal): Promise<unknown> {
    const text = await this.#apiText(path, signal)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new OneDevHttpError('OneDev returned an invalid JSON response', { code: 'unavailable' })
    }
  }

  async #detail(ref: ChangeRequestRef, signal: AbortSignal): Promise<Detail> {
    const raw = await this.#json(
      `/tod/get-pull-request?reference=${encodeURIComponent(referenceOf(ref))}`,
      signal,
    )
    const object = recordOf(raw)
    const headSha = stringOf(object.headCommitHash)
    if (headSha === undefined)
      throw new OneDevHttpError('OneDev returned no pull-request head commit', {
        code: 'unavailable',
      })
    return { raw: object, headSha }
  }

  async #snapshot(
    ref: ChangeRequestRef,
    signal: AbortSignal,
    withStats: boolean,
  ): Promise<ChangeRequestSnapshot> {
    const { raw, headSha } = await this.#detail(ref, signal)
    const status = stringOf(raw.status) ?? 'OPEN'
    const upper = status.toUpperCase()
    const state: ChangeRequestSnapshot['state'] = upper.startsWith('MERGED')
      ? 'merged'
      : upper.startsWith('DISCARDED')
        ? 'closed'
        : 'open'
    const draft = raw.workInProgress === true
    const hasMergeConflicts = raw.hasMergeConflicts === true
    const mergeability: ChangeRequestSnapshot['mergeability'] = hasMergeConflicts
      ? 'conflicting'
      : state === 'open' && /preview not calculated/iu.test(status)
        ? 'unknown'
        : 'mergeable'
    const mergeReady =
      state === 'open' &&
      !draft &&
      (upper === 'OPEN' || /\(ready to merge\)/u.test(status.toLowerCase()))
    const mergeStrategy = raw.mergeStrategy
    const mergeMethods: readonly MergeMethod[] = [methodOf(mergeStrategy)]
    const updates = Array.isArray(raw.updates) ? raw.updates.map(recordOf) : []
    const reviews = Array.isArray(raw.reviews) ? raw.reviews.map(recordOf) : []
    const reviewers: ChangeRequestReviewer[] = []
    for (const review of reviews) {
      const login = stringOf(review.reviewer)
      if (login === undefined) continue
      const reviewStatus = stringOf(review.status) ?? 'PENDING'
      if (reviewStatus === 'EXCLUDED') continue
      const verdict =
        reviewStatus === 'APPROVED'
          ? 'approved'
          : reviewStatus === 'REQUESTED_FOR_CHANGES'
            ? 'changes-requested'
            : null
      const updateNumber = review.updateNumber
      const update =
        typeof updateNumber === 'number'
          ? updates.find((entry) => entry.number === updateNumber)
          : undefined
      const reviewedSha = stringOf(update?.headCommitHash) ?? null
      reviewers.push({
        kind: 'user',
        login,
        avatarUrl: null,
        requested: reviewStatus === 'PENDING',
        codeOwner: false,
        verdict,
        reviewedSha,
      })
    }
    const reviewDecision: ReviewDecision = reviewers.some(
      (entry) => entry.verdict === 'changes-requested',
    )
      ? 'changes-requested'
      : reviewers.some((entry) => entry.requested)
        ? 'review-required'
        : reviewers.some((entry) => entry.verdict === 'approved')
          ? 'approved'
          : 'none'
    const builds = Array.isArray(raw.builds) ? raw.builds : []
    const checks: ChangeRequestCheck[] = []
    for (const entry of builds) {
      if (typeof entry !== 'string') continue
      const match = /^(.+)#([1-9]\d*) \(job: (.*), status: ([A-Z_]+)\)$/u.exec(entry)
      if (match === null) {
        checks.push({
          name: entry,
          state: 'neutral',
          url: null,
          workflow: null,
          startedAt: null,
          completedAt: null,
          rerun: null,
        })
        continue
      }
      const project = match[1] ?? ''
      const number = match[2] ?? ''
      const job = match[3] ?? 'build'
      const buildStatus = match[4] ?? ''
      const checkState: CheckState =
        buildStatus === 'SUCCESSFUL'
          ? 'success'
          : buildStatus === 'FAILED' || buildStatus === 'TIMED_OUT'
            ? 'failure'
            : buildStatus === 'CANCELLED'
              ? 'cancelled'
              : 'pending'
      checks.push({
        name: job,
        state: checkState,
        url: `${this.#origin}/${encodePath(project)}/~builds/${number}`,
        workflow: null,
        startedAt: null,
        completedAt: null,
        rerun: null,
      })
    }
    const checksRollup: ChecksRollup =
      checks.length === 0
        ? 'none'
        : checks.some((check) => check.state === 'pending')
          ? 'pending'
          : checks.some((check) => check.state === 'failure' || check.state === 'cancelled')
            ? 'failure'
            : 'success'
    const stats = withStats
      ? await this.#statsFor(ref, headSha, targetIdentityOf(raw), signal)
      : { additions: 0, deletions: 0 }
    const autoMerge = recordOf(raw.autoMerge)
    const baseSha = stringOf(raw.baseCommitHash)
    const submitter = stringOf(raw.submitter)
    const updatedAt =
      stringOf(raw.lastActivityDate) ??
      stringOf(raw.submitDate) ??
      stringOf(raw.closeDate) ??
      new Date().toISOString()
    const snapshot: ChangeRequestSnapshot = {
      ref,
      url: this.changeRequestUrl(ref),
      title: stringOf(raw.title) ?? `#${ref.number}`,
      state,
      draft,
      author: submitter ?? null,
      headBranch: stringOf(raw.sourceBranch) ?? '',
      headSha,
      baseBranch: stringOf(raw.targetBranch) ?? '',
      ...(baseSha !== undefined && FULL_SHA.test(baseSha) ? { baseSha } : {}),
      additions: stats.additions,
      deletions: stats.deletions,
      mergeability,
      mergeReady,
      mergeMethods,
      ...(typeof autoMerge.enabled === 'boolean'
        ? {
            autoMerge: {
              enabled: autoMerge.enabled,
              method: methodOf(mergeStrategy),
              enabledBy: null,
              canEnable: false,
              canDisable: false,
            },
          }
        : {}),
      branchUpdates: [],
      reviewDecision,
      reviewers,
      reviewersTruncated: false,
      canRequestReviews: false,
      checks,
      checksRollup,
      checksTruncated: false,
      canRerunChecks: false,
      unresolvedThreads: 0,
      threadsTruncated: false,
      closingIssues: [],
      closingIssuesTruncated: false,
      updatedAt,
      closedAt: stringOf(raw.closeDate) ?? null,
    }
    return snapshot
  }

  async #fetchSnapshots(
    refs: readonly ChangeRequestRef[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>> {
    const results = new Map<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>()
    for (const ref of refs) {
      try {
        results.set(keyOf(ref), await this.#snapshot(ref, signal, true))
      } catch (error) {
        throwIfCancelled(error, signal)
        results.set(keyOf(ref), failureOfHttp(error))
      }
    }
    return results
  }

  async #fetchBriefs(
    refs: readonly ChangeRequestRef[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestBrief | ForgeFailure>> {
    const results = new Map<ChangeRequestKey, ChangeRequestBrief | ForgeFailure>()
    for (const ref of refs) {
      try {
        const snapshot = await this.#snapshot(ref, signal, false)
        const brief: ChangeRequestBrief = {
          ref: snapshot.ref,
          url: snapshot.url,
          title: snapshot.title,
          state: snapshot.state,
          draft: snapshot.draft,
          mergeability: snapshot.mergeability,
          reviewDecision: snapshot.reviewDecision,
          checksRollup: snapshot.checksRollup,
        }
        results.set(keyOf(ref), brief)
      } catch (error) {
        throwIfCancelled(error, signal)
        results.set(keyOf(ref), failureOfHttp(error))
      }
    }
    return results
  }

  async #statsFor(
    ref: ChangeRequestRef,
    headSha: string,
    targetIdentity: string,
    signal: AbortSignal,
  ): Promise<{ additions: number; deletions: number }> {
    const refKey = keyOf(ref)
    const tupleKey = `${headSha}|${targetIdentity}`
    const desired = this.#statDesired.get(refKey)
    let generation: number
    if (desired?.tupleKey === tupleKey) {
      generation = desired.generation
    } else {
      generation = (desired?.generation ?? 0) + 1
      this.#statDesired.set(refKey, { tupleKey, generation })
      if (this.#stats.get(refKey)?.tupleKey !== tupleKey) this.#stats.delete(refKey)
    }
    const cached = this.#stats.get(refKey)
    if (cached?.tupleKey === tupleKey) return cached
    const readKey = `${refKey}@${tupleKey}#${generation}`
    const running = this.#statReads.get(readKey)
    if (running !== undefined) return await running
    const read = this.#readStats(ref, refKey, tupleKey, generation, signal)
    this.#statReads.set(readKey, read)
    try {
      return await read
    } finally {
      if (this.#statReads.get(readKey) === read) this.#statReads.delete(readKey)
    }
  }

  async #readStats(
    ref: ChangeRequestRef,
    refKey: string,
    tupleKey: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<StatsCounts> {
    try {
      const patch = await this.#patch(ref, signal, MAX_STATS_BYTES)
      const counts = countPatchLines(patch)
      this.#commitStats(refKey, tupleKey, generation, { ...counts, overCap: false })
      return counts
    } catch (error) {
      throwIfCancelled(error, signal)
      const zero = { additions: 0, deletions: 0 }
      if (isOneDevHttpError(error) && error.code === 'too-large')
        this.#commitStats(refKey, tupleKey, generation, { ...zero, overCap: true })
      this.#log(
        `OneDev Forge: pull request #${ref.number} diff statistics are unavailable: ${errorMessage(error)}`,
      )
      return zero
    }
  }

  #commitStats(
    refKey: string,
    tupleKey: string,
    generation: number,
    entry: StatsCounts & { overCap: boolean },
  ): void {
    const desired = this.#statDesired.get(refKey)
    if (desired?.generation !== generation || desired.tupleKey !== tupleKey) return
    this.#stats.set(refKey, { tupleKey, ...entry })
  }

  async #diff(
    ref: ChangeRequestRef,
    headSha: string,
    signal: AbortSignal,
  ): Promise<string | ForgeFailure> {
    try {
      const before = await this.#detail(ref, signal)
      if (before.headSha !== headSha) return failure('stale', 'The OneDev pull request head moved')
      const patch = await this.#patch(ref, signal, MAX_DIFF_BYTES)
      const after = await this.#detail(ref, signal)
      if (after.headSha !== headSha) return failure('stale', 'The OneDev pull request head moved')
      return patch
    } catch (error) {
      throwIfCancelled(error, signal)
      return failureOfHttp(error)
    }
  }

  async #projectId(ref: ChangeRequestRef, signal: AbortSignal): Promise<number | ForgeFailure> {
    const cacheKey = keyOf(ref)
    const cached = this.#projects.get(cacheKey)
    if (cached !== undefined) return cached
    try {
      const { raw } = await this.#detail(ref, signal)
      const id = raw.sourceProjectId ?? raw.targetProjectId
      if (typeof id !== 'number' || !Number.isSafeInteger(id))
        return failure('unavailable', 'OneDev returned no project id for the pull request')
      this.#projects.set(cacheKey, id)
      return id
    } catch (error) {
      throwIfCancelled(error, signal)
      return failureOfHttp(error)
    }
  }

  async #fileText(
    ref: ChangeRequestRef,
    commit: string,
    path: string,
    signal: AbortSignal,
  ): Promise<string | ForgeFailure> {
    if (!FULL_SHA.test(commit)) return failure('not-found', 'A full commit hash is required')
    const projectId = await this.#projectId(ref, signal)
    if (typeof projectId === 'object') return projectId
    try {
      const result = await this.#json(
        `/repositories/${projectId}/files?revision=${encodeURIComponent(commit)}&file=${encodeURIComponent(path)}`,
        signal,
      )
      const file = recordOf(result)
      if (file.isPartial === true)
        return failure('too-large', 'OneDev returned only part of the file')
      const content = stringOf(file.base64Content) ?? (file.base64Content === '' ? '' : undefined)
      if (content === undefined) return failure('unavailable', 'OneDev returned no file content')
      return Buffer.from(content, 'base64').toString('utf8')
    } catch (error) {
      throwIfCancelled(error, signal)
      return failureOfHttp(error)
    }
  }

  #fileUrl(ref: ChangeRequestRef, commit: string, path: string): string {
    return `${this.#origin}/${encodePath(projectPathOf(ref.repository))}/~files/${encodeURIComponent(commit)}/${encodePath(path)}`
  }

  async #merge(
    ref: ChangeRequestRef,
    request: MergeRequest,
    signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    let detail: Detail
    try {
      detail = await this.#detail(ref, signal)
    } catch (error) {
      throwIfCancelled(error, signal)
      return actionFailure(error)
    }
    if (detail.headSha !== request.headSha)
      return {
        code: 'stale',
        message: 'The OneDev pull request head moved before it could be merged',
      }
    const token = stringOf(detail.raw.mergePlanToken)
    const query =
      `reference=${encodeURIComponent(referenceOf(ref))}` +
      (token === undefined ? '' : `&mergePlanToken=${encodeURIComponent(token)}`)
    try {
      await this.#apiPost(
        `/tod/merge-pull-request?${query}`,
        '',
        'text/plain; charset=utf-8',
        signal,
      )
      return undefined
    } catch (error) {
      if (isOneDevHttpError(error) && (error.status === 409 || error.status === 412))
        return { code: 'stale', message: error.message }
      return actionFailure(error)
    }
  }

  async #markReady(
    ref: ChangeRequestRef,
    signal: AbortSignal,
  ): Promise<ForgeActionFailure | undefined> {
    try {
      const query = `"Number" is "${escapeQuery(referenceOf(ref))}"`
      const found = await this.#json(
        `/pulls?query=${encodeURIComponent(query)}&offset=0&count=1`,
        signal,
      )
      const first = Array.isArray(found) ? recordOf(found[0]) : {}
      const id = first.id
      if (typeof id !== 'number' || !Number.isSafeInteger(id))
        return { code: 'failed', message: 'OneDev pull request was not found' }
      await this.#apiPost(`/pulls/${id}/work-in-progress`, 'false', 'application/json', signal)
      return undefined
    } catch (error) {
      return actionFailure(error)
    }
  }
}

function isOneDevHttpError(error: unknown): error is OneDevHttpError {
  return error instanceof OneDevHttpError
}

function failureOfHttp(error: unknown): ForgeFailure {
  if (isOneDevHttpError(error)) return failure(error.code, error.message)
  return failure('unavailable', errorMessage(error))
}

function actionFailure(error: unknown): ForgeActionFailure {
  if (isOneDevHttpError(error)) {
    if (error.code === 'unauthenticated') return { code: 'unauthenticated', message: error.message }
    if (error.sent && (error.timedOut || error.status === undefined || error.status >= 500))
      return { code: 'unknown', message: error.message }
    return { code: 'failed', message: error.message }
  }
  return { code: 'failed', message: errorMessage(error) }
}

function throwIfCancelled(error: unknown, signal: AbortSignal): void {
  if (signal.aborted) throw abortError()
  if (isOneDevHttpError(error) && error.timedOut) throw error
}

function countPatchLines(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  let inHunk = false
  for (const line of patch.split(/\r?\n/u)) {
    if (line.startsWith('diff --git ')) {
      inHunk = false
      continue
    }
    if (line.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('+')) additions += 1
    else if (line.startsWith('-')) deletions += 1
  }
  return { additions, deletions }
}

interface StatsCounts {
  readonly additions: number
  readonly deletions: number
}

interface StatsCacheEntry extends StatsCounts {
  readonly tupleKey: string
  readonly overCap: boolean
}

function targetIdentityOf(raw: RecordValue): string {
  const branch = stringOf(raw.targetBranch) ?? ''
  const base = (stringOf(raw.baseCommitHash) ?? '').toLowerCase()
  const updates = Array.isArray(raw.updates) ? raw.updates : []
  const latest = recordOf(updates[updates.length - 1])
  const targetHead = (stringOf(latest.targetHeadCommitHash) ?? '').toLowerCase()
  return `${branch}|${base}|${targetHead}`
}

export { countPatchLines, hostOfOrigin, parsePullRequestUrl, parseRemote }
