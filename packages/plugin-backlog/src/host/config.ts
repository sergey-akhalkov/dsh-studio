import { readFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/**
 * The machine-local backlog registry. `.dsh/backlog.json` is never tracked, so
 * this module owns the one place a job list, cadence, app identity, and label
 * map come from, and fails loudly on a bad key before any task or write.
 */

/** Repository-relative path of the registry document. */
export const CONFIG_RELATIVE_PATH = join('.dsh', 'backlog.json')

/** The six job kinds; a monitor is one registry entry of its own kind. */
export const JOB_KINDS = [
  'proposal',
  'discovery',
  'implementation',
  'dependency-update',
  'monitor',
  'release',
] as const

export type JobKind = (typeof JOB_KINDS)[number]

/** One configured job; the scheduler, publisher, and monitor share its rules. */
export interface JobConfig {
  readonly id: string
  readonly kind: JobKind
  readonly skill: string
  readonly enabled: boolean
  readonly rrule: string
  readonly cap: number
}

/** GitHub App identity; the private key stays in the profile secret it names. */
export interface AppSettings {
  readonly appId: string
  readonly installationId: string
  readonly privateKeySecret: string
}

/** The labels the automation reads or applies; it never applies the approval label. */
export interface LabelMap {
  readonly approval: string
  readonly automation: string
  readonly dependencies: string
  readonly exploratory: string
  readonly refactoring: string
  readonly priorityPrefix: string
  readonly explore: string
  readonly exploreDone: string
  readonly propose: string
  readonly proposeDone: string
  readonly changeProposal: string
  readonly applyReady: string
  readonly apply: string
  readonly changeApplying: string
  readonly applyDone: string
}

/** The resolved registry: defaults already merged with the machine-local file. */
export interface BacklogConfig {
  readonly tracker: string
  readonly repository?: string
  readonly checkoutPath: string
  readonly app: AppSettings
  readonly labels: LabelMap
  readonly jobs: readonly JobConfig[]
}

/** Default labels; a file may override any of them. */
export const DEFAULT_LABELS: LabelMap = {
  approval: 'approved for work',
  automation: 'automation',
  dependencies: 'dependencies-updates',
  exploratory: 'exploratory testing',
  refactoring: 'refactoring',
  priorityPrefix: 'priority:',
  explore: 'openspec-explore',
  exploreDone: 'openspec-explore-done',
  propose: 'openspec-propose',
  proposeDone: 'openspec-propose-done',
  changeProposal: 'openspec-change-proposal',
  applyReady: 'openspec-apply-ready',
  apply: 'openspec-apply',
  changeApplying: 'openspec-change-applying',
  applyDone: 'openspec-apply-done',
}

/** Default profile secret that carries the GitHub App private key PEM. */
export const DEFAULT_SECRET_KEY = 'dsh-studio-backlog/github-app'

/** Suffix of the default automation checkout, a sibling of the main checkout. */
export const DEFAULT_CHECKOUT_SUFFIX = '-automation'

/**
 * Proposed defaults, one entry per job. A job entry in `.dsh/backlog.json`
 * overrides matching fields by id; a new id is appended. Disable a default job
 * with `"enabled": false`.
 */
export const DEFAULT_JOBS: readonly JobConfig[] = [
  {
    id: 'proposal',
    kind: 'proposal',
    skill: 'backlog-proposal',
    enabled: true,
    rrule: 'DTSTART:20260101T033000Z\nRRULE:FREQ=DAILY',
    cap: 1,
  },
  {
    id: 'exploratory',
    kind: 'discovery',
    skill: 'backlog-exploratory',
    enabled: true,
    rrule: 'DTSTART:20260101T020000Z\nRRULE:FREQ=DAILY',
    cap: 3,
  },
  {
    id: 'refactoring',
    kind: 'discovery',
    skill: 'backlog-refactoring',
    enabled: true,
    rrule: 'DTSTART:20260101T023000Z\nRRULE:FREQ=DAILY',
    cap: 3,
  },
  {
    id: 'retro',
    kind: 'discovery',
    skill: 'backlog-retro',
    enabled: false,
    rrule: 'DTSTART:20260101T010000Z\nRRULE:FREQ=DAILY',
    cap: 3,
  },
  {
    id: 'performance-tuning',
    kind: 'discovery',
    skill: 'backlog-performance-tuning',
    enabled: false,
    rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
    cap: 1,
  },
  {
    id: 'tokenomics',
    kind: 'discovery',
    skill: 'backlog-tokenomics',
    enabled: false,
    rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY',
    cap: 1,
  },
  {
    id: 'implementation',
    kind: 'implementation',
    skill: 'backlog-implementation',
    enabled: true,
    rrule: 'DTSTART:20260101T050000Z\nRRULE:FREQ=DAILY',
    cap: 2,
  },
  {
    id: 'monitor',
    kind: 'monitor',
    skill: 'backlog-monitor',
    enabled: true,
    rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=MINUTELY;INTERVAL=30',
    cap: 1,
  },
  {
    id: 'dependency-update',
    kind: 'dependency-update',
    skill: 'backlog-dependency-update',
    enabled: false,
    rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY',
    cap: 1,
  },
  {
    id: 'release',
    kind: 'release',
    skill: 'backlog-release',
    enabled: false,
    rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
    cap: 1,
  },
]

const JOB_ID = /^[a-z][a-z0-9-]{0,63}$/u
const REPOSITORY = /^[^/\s]+\/[^/\s]+$/u
/** One parser for the performance schedule, used before config copy and before schedule sync. */
export function parsePerformanceRrule(
  rrule: string,
): { readonly first: number; readonly intervalMs: number } | undefined {
  const lines = rrule
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.length !== 2) return undefined
  const start = lines.find((line) => line.startsWith('DTSTART:'))
  const rule = lines.find((line) => line.startsWith('RRULE:'))
  if (start === undefined || rule === undefined) return undefined
  const match = /^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u.exec(start)
  if (match === null) return undefined
  const params = new Map<string, string>()
  for (const part of rule.slice('RRULE:'.length).split(';')) {
    const separator = part.indexOf('=')
    if (separator <= 0) return undefined
    const key = part.slice(0, separator).toUpperCase()
    const value = part.slice(separator + 1).toUpperCase()
    if (params.has(key)) return undefined
    params.set(key, value)
  }
  if (params.get('FREQ') !== 'DAILY') return undefined
  if ([...params.keys()].some((key) => key !== 'FREQ' && key !== 'INTERVAL')) return undefined
  const intervalText = params.get('INTERVAL') ?? '1'
  if (!/^[1-9]\d{0,2}$/u.test(intervalText)) return undefined
  const interval = Number(intervalText)
  if (!Number.isSafeInteger(interval) || interval < 1) return undefined
  const [, year, month, day, hour, minute, second] = match
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return undefined
  }
  const first = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  )
  const date = new Date(first)
  if (
    !Number.isFinite(first) ||
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    return undefined
  }
  return { first, intervalMs: 24 * 60 * 60 * 1000 * interval }
}

const RRULE_START =
  /^DTSTART(?:;TZID=[A-Za-z0-9_+/-]+)?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/u
const RRULE_RULE =
  /^RRULE:FREQ=(?:MINUTELY|HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z][A-Z0-9_]*=[^;\s]+)*$/u
const SECRET_KEY = /^[^/\s]+\/[^/\s]+$/u

const TOP_KEYS = new Set(['tracker', 'repository', 'checkout', 'app', 'labels', 'jobs'])
const APP_KEYS = new Set(['appId', 'installationId', 'privateKeySecret'])
const LABEL_KEYS = new Set([
  'approval',
  'automation',
  'dependencies',
  'exploratory',
  'refactoring',
  'priorityPrefix',
  'explore',
  'exploreDone',
  'propose',
  'proposeDone',
  'changeProposal',
  'applyReady',
  'apply',
  'changeApplying',
  'applyDone',
])
const JOB_KEYS = new Set(['id', 'kind', 'skill', 'enabled', 'rrule', 'cap'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string): never {
  throw new Error(`backlog registry: ${message}`)
}

function requireRecord(value: unknown, key: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`"${key}" must be an object`)
  return value
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  key: string,
): void {
  for (const name of Object.keys(record)) {
    if (!allowed.has(name)) fail(`unknown key "${key === '' ? name : `${key}.${name}`}"`)
  }
}

function nonEmptyString(value: unknown, key: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(`"${key}" must be a non-empty string`)
  return value.trim()
}

/** Accept a numeric id as well as its decimal string form. */
function idString(value: unknown, key: string): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return nonEmptyString(value, key)
}

/** Resolve the automation checkout: absolute as given, or relative to the main checkout. */
export function resolveCheckoutPath(root: string, configured?: string): string {
  const value = configured?.trim() ?? ''
  if (value === '') return join(dirname(root), `${basename(root)}${DEFAULT_CHECKOUT_SUFFIX}`)
  return isAbsolute(value) ? value : resolve(root, value)
}

/** Validate one registry rrule: one DTSTART line and one RRULE line from the supported subset. */
function validateRrule(value: unknown, key: string): string {
  if (typeof value !== 'string') fail(`"${key}" must be a string`)
  const lines = value.split('\n')
  if (lines.length !== 2 || lines[0] === undefined || lines[1] === undefined) {
    fail(`"${key}" must contain one DTSTART line and one RRULE line`)
  }
  const start = RRULE_START.exec(lines[0])
  if (start === null) fail(`"${key}" has an invalid DTSTART line`)
  if (!RRULE_RULE.test(lines[1])) fail(`"${key}" has an invalid RRULE line`)
  const parts = start.slice(1, 7).map(Number)
  const [year, month, day, hour, minute, second] = parts
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    fail(`"${key}" has an invalid DTSTART line`)
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    fail(`"${key}" has an invalid DTSTART date or time`)
  }
  for (const parameter of lines[1].slice('RRULE:'.length).split(';')) {
    const separator = parameter.indexOf('=')
    if (separator === -1) continue
    const name = parameter.slice(0, separator)
    const parameterValue = parameter.slice(separator + 1)
    if (
      (name === 'INTERVAL' || name === 'COUNT') &&
      (!/^[1-9]\d*$/u.test(parameterValue) || !Number.isSafeInteger(Number(parameterValue)))
    ) {
      fail(`"${key}" has an invalid ${name} value`)
    }
  }
  return value
}

/** Validate and normalize one merged job entry, naming the exact key on failure. */
function validateJob(job: JobConfig): JobConfig {
  const key = `jobs.${job.id}`
  if (!JOB_ID.test(job.id)) fail(`"jobs.${job.id}.id" must match ${JOB_ID.source}`)
  if (!JOB_KINDS.includes(job.kind)) {
    fail(`"${key}.kind" is "${job.kind}"; accepted kinds: ${JOB_KINDS.join(', ')}`)
  }
  if (typeof job.enabled !== 'boolean') fail(`"${key}.enabled" must be a boolean`)
  if (job.skill.trim() === '') {
    fail(`"${key}.skill" must be a non-empty string`)
  }
  if (
    typeof job.cap !== 'number' ||
    !Number.isSafeInteger(job.cap) ||
    job.cap < 1 ||
    job.cap > 100
  ) {
    fail(`"${key}.cap" must be an integer between 1 and 100`)
  }
  const rrule = validateRrule(job.rrule, `${key}.rrule`)
  if (
    (job.id === 'performance-tuning' || job.id === 'tokenomics') &&
    parsePerformanceRrule(rrule) === undefined
  ) {
    fail(
      `"${key}.rrule" supports only one UTC DTSTART:...Z line and RRULE:FREQ=DAILY with at most one optional positive INTERVAL; fix it before copying or syncing the ${job.id} job`,
    )
  }
  return {
    id: job.id,
    kind: job.kind,
    skill: job.skill.trim(),
    enabled: job.enabled,
    rrule,
    cap: job.cap,
  }
}

/** Parse the registry; `undefined` means no file, so the proposed defaults apply. */
export function parseBacklogConfig(text: string | undefined, root: string): BacklogConfig {
  let raw: Record<string, unknown> = {}
  if (text !== undefined && text.trim() !== '') {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      fail(
        `${CONFIG_RELATIVE_PATH} is not valid JSON (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    raw = requireRecord(parsed, CONFIG_RELATIVE_PATH)
  }
  rejectUnknownKeys(raw, TOP_KEYS, '')

  const tracker = raw.tracker === undefined ? 'github' : nonEmptyString(raw.tracker, 'tracker')
  const repository =
    raw.repository === undefined ? undefined : nonEmptyString(raw.repository, 'repository')
  if (repository !== undefined && !REPOSITORY.test(repository)) {
    fail('"repository" must be "owner/name"')
  }
  const checkout = raw.checkout === undefined ? undefined : nonEmptyString(raw.checkout, 'checkout')

  const rawLabels = raw.labels === undefined ? {} : requireRecord(raw.labels, 'labels')
  rejectUnknownKeys(rawLabels, LABEL_KEYS, 'labels')
  const labelValue = (name: keyof LabelMap): string => {
    const value = rawLabels[name]
    return value === undefined ? DEFAULT_LABELS[name] : nonEmptyString(value, `labels.${name}`)
  }
  const labels: LabelMap = {
    approval: labelValue('approval'),
    automation: labelValue('automation'),
    dependencies: labelValue('dependencies'),
    exploratory: labelValue('exploratory'),
    refactoring: labelValue('refactoring'),
    priorityPrefix: labelValue('priorityPrefix'),
    explore: labelValue('explore'),
    exploreDone: labelValue('exploreDone'),
    propose: labelValue('propose'),
    proposeDone: labelValue('proposeDone'),
    changeProposal: labelValue('changeProposal'),
    applyReady: labelValue('applyReady'),
    apply: labelValue('apply'),
    changeApplying: labelValue('changeApplying'),
    applyDone: labelValue('applyDone'),
  }

  const rawApp = raw.app === undefined ? {} : requireRecord(raw.app, 'app')
  rejectUnknownKeys(rawApp, APP_KEYS, 'app')
  const secret = rawApp.privateKeySecret
  if (secret !== undefined && !SECRET_KEY.test(nonEmptyString(secret, 'app.privateKeySecret'))) {
    fail('"app.privateKeySecret" must be a "<scope>/<id>" credentials record key')
  }
  const app: AppSettings = {
    appId: rawApp.appId === undefined ? '' : idString(rawApp.appId, 'app.appId'),
    installationId:
      rawApp.installationId === undefined
        ? ''
        : idString(rawApp.installationId, 'app.installationId'),
    privateKeySecret:
      secret === undefined ? DEFAULT_SECRET_KEY : nonEmptyString(secret, 'app.privateKeySecret'),
  }

  const overrides = new Map<string, Partial<JobConfig>>()
  if (raw.jobs !== undefined) {
    if (!Array.isArray(raw.jobs)) fail('"jobs" must be an array')
    raw.jobs.forEach((entry: unknown, index: number) => {
      const key = `jobs[${index}]`
      const record = requireRecord(entry, key)
      rejectUnknownKeys(record, JOB_KEYS, key)
      if (typeof record.id !== 'string' || !JOB_ID.test(record.id)) {
        fail(`"${key}.id" must match ${JOB_ID.source}`)
      }
      if (overrides.has(record.id)) fail(`"${key}.id" "${record.id}" is declared twice`)
      const partial: Record<string, unknown> = {}
      if (record.kind !== undefined) {
        if (!JOB_KINDS.includes(record.kind as JobKind)) {
          fail(`"${key}.kind" is "${String(record.kind)}"; accepted kinds: ${JOB_KINDS.join(', ')}`)
        }
        partial.kind = record.kind
      }
      if (record.skill !== undefined) partial.skill = nonEmptyString(record.skill, `${key}.skill`)
      if (record.enabled !== undefined) {
        if (typeof record.enabled !== 'boolean') fail(`"${key}.enabled" must be a boolean`)
        partial.enabled = record.enabled
      }
      if (record.rrule !== undefined) partial.rrule = validateRrule(record.rrule, `${key}.rrule`)
      if (record.cap !== undefined) partial.cap = record.cap
      overrides.set(record.id, partial as Partial<JobConfig>)
    })
  }

  const jobs: JobConfig[] = []
  const newJob = (id: string, override: Record<string, unknown>): JobConfig => {
    if (override.kind === undefined) fail(`"jobs.${id}.kind" is required for a new job`)
    return validateJob({
      id,
      kind: override.kind as JobKind,
      skill: '',
      enabled: override.kind !== 'release',
      rrule: '',
      cap: 1,
      ...override,
    })
  }
  for (const base of DEFAULT_JOBS) {
    const override = overrides.get(base.id)
    overrides.delete(base.id)
    if (base.id === 'release' && override?.kind !== undefined && override.kind !== base.kind) {
      // Before the release kind existed, a custom job named "release" was a
      // new job; keep its new-job defaults (enabled=true) when its kind differs.
      jobs.push(newJob(base.id, override))
    } else {
      // Standard ids keep field-merge behavior, except a kind change to release
      // needs explicit enabled: true instead of inheriting the old enabled flag.
      jobs.push(
        validateJob({
          ...base,
          ...(base.kind !== 'release' &&
          override?.kind === 'release' &&
          override.enabled === undefined
            ? { enabled: false }
            : {}),
          ...override,
        }),
      )
    }
  }
  for (const [id, override] of overrides) {
    jobs.push(newJob(id, override))
  }

  if (jobs.filter((job) => job.kind === 'monitor').length !== 1) {
    fail('"jobs" must contain exactly one entry of kind "monitor"')
  }

  return {
    tracker,
    ...(repository === undefined ? {} : { repository }),
    checkoutPath: resolveCheckoutPath(root, checkout),
    app,
    labels,
    jobs,
  }
}

/** Read the registry from `<root>/.dsh/backlog.json`; an absent file means defaults. */
export function readBacklogConfig(root: string): BacklogConfig {
  let text: string | undefined
  try {
    text = readFileSync(join(root, CONFIG_RELATIVE_PATH), 'utf8')
  } catch {
    text = undefined
  }
  return parseBacklogConfig(text, root)
}

/**
 * The one remedy line when the configured tracker has no adapter. The tracker
 * boundary is checked before any token mint or tracker call.
 */
export function trackerBoundaryError(config: Pick<BacklogConfig, 'tracker'>): string | undefined {
  if (config.tracker === 'github') return undefined
  return `Configure tracker "github" in .dsh/backlog.json; no adapter exists for "${config.tracker}"`
}

/**
 * Copy the machine-local registry into the automation checkout, whose `.dsh/`
 * is not tracked and so is not cloned. The copy is private runtime data; the
 * main checkout stays the place the owner edits. Returns whether a copy exists.
 */
export async function copyRegistryToCheckout(mainRoot: string, checkout: string): Promise<boolean> {
  if (resolve(mainRoot) === resolve(checkout)) {
    try {
      return (
        readFileSync(join(mainRoot, CONFIG_RELATIVE_PATH), { encoding: 'utf8' }).trim().length > 0
      )
    } catch {
      return false
    }
  }
  const target = join(checkout, CONFIG_RELATIVE_PATH)
  let text: string
  try {
    text = await readFile(join(mainRoot, CONFIG_RELATIVE_PATH), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // Removing a stale copy keeps a registry deletion effective in the checkout.
    await rm(target, { force: true })
    return false
  }
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return true
}

/** The one job with this id, or undefined. */
export function jobById(config: BacklogConfig, id: string): JobConfig | undefined {
  return config.jobs.find((job) => job.id === id)
}

/** Every enabled job, in registry order. */
export function enabledJobs(config: BacklogConfig): JobConfig[] {
  return config.jobs.filter((job) => job.enabled)
}
