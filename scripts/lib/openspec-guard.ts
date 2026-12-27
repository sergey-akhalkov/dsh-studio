import { parse } from 'yaml'
import type { RepositoryFile } from './scan.ts'

export interface PolicyProblem {
  readonly path: string
  readonly message: string
}

const HISTORICAL_FILES = new Set([
  'docs/openspec-status.md',
  'docs/exploratory-testing-acceptance.md',
  'docs/issue-triage-acceptance.md',
])

const REMOVED_WORKFLOWS_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'call', pattern: /\bworkflows\s*\(/u },
  { label: 'run path', pattern: /\.dsh\/workflows\b/u },
  { label: 'review service', pattern: /\bworkflowsReviewStatus\b/u },
  { label: 'archive service', pattern: /\bworkflowsArchiveGate\b/u },
  { label: 'JSON approval', pattern: /reviews\/[A-Za-z0-9_.-]+\.json\b/u },
]

const REMOVED_BACKLOG_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'package', pattern: /@dsh-studio\/plugin-backlog\b/u },
  { label: 'package path', pattern: /packages\/plugin-backlog\b/u },
  {
    label: 'setup row',
    pattern: /(?:^|[^A-Za-z0-9_/-])dsh\x2dstudio\x2dbacklog(?![A-Za-z0-9_/-])/u,
  },
  { label: 'automation document', pattern: /backlog\x2dautomation\b/u },
  {
    label: 'tool',
    pattern:
      /\b(?:backlog\x5frelease|backlog\x5fimplementation|backlog\x5fadmin|backlog\x5fpublish)\b/u,
  },
]

/** Directory names that must stay absent from the live tree. */
export const REMOVED_BACKLOG_DIRS = [
  ['packages', 'plugin-backlog'].join('/'),
  ['packages', 'setup', 'node_modules', '@dsh-studio', 'plugin-backlog'].join('/'),
] as const

/** Test files whose only removed-policy mentions are bounded absence/ignore checks. */
const BOUNDED_NEGATIVE_TEST_FILES = new Set([
  'packages/plugin-issue-triage/test/skill-content.test.ts',
  'packages/plugin-openspec/test/archive-route.test.ts',
  'packages/plugin-openspec/test/change-detail.test.ts',
  'packages/plugin-openspec/test/change-list.test.ts',
  'packages/plugin-session-retro/test/evidence.test.ts',
  'packages/plugin-session-retro/test/publisher.test.ts',
  'packages/plugin-working-principles/test/budget.test.ts',
  'packages/plugin-working-principles/test/skill-provider.test.ts',
  'scripts/test/openspec.test.ts',
])

const PLUGIN_POLICY_MARKERS: ReadonlyArray<{ label: string; marker: string }> = [
  { label: 'Explore collaboration block', marker: 'dsh-studio:openspec-explore' },
  { label: 'Explore collaboration heading', marker: '## DSH Explore collaboration' },
  { label: 'Explore two-draft policy', marker: 'Two independent drafts' },
  { label: 'delivery guidance policy', marker: 'OpenSpec delivery guidance' },
  { label: 'spec review policy', marker: 'Model spec review before the human' },
  { label: 'lane review policy', marker: 'Lane review task in every implementation lane' },
  { label: 'review records policy', marker: 'Durable review records and currentness' },
  { label: 'final delivery policy', marker: 'Final conformance, integration review, GIF and PR' },
  { label: 'lane review task label', marker: 'N.x Lane review' },
]

function normalized(path: string): string {
  return path.replaceAll('\\', '/')
}

/** Historical records and explicitly bounded negative fixtures stay outside the live scan. */
export function isPolicyRecordOrFixture(path: string): boolean {
  const value = normalized(path)
  if (value.startsWith('openspec/')) return true
  if (value.startsWith('docs/release-notes/')) return true
  if (HISTORICAL_FILES.has(value)) return true
  if (BOUNDED_NEGATIVE_TEST_FILES.has(value)) return true
  return /(?:^|\/)test\/fixtures\/negative\//u.test(value)
}

function scanRemovedContent(path: string, content: string): PolicyProblem[] {
  const problems: PolicyProblem[] = []
  for (const { label, pattern } of REMOVED_WORKFLOWS_PATTERNS) {
    if (pattern.test(content)) {
      problems.push({
        path,
        message: `removed Workflows ${label} reference; remove the dependency or keep it only in a bounded negative test`,
      })
    }
  }
  for (const { label, pattern } of REMOVED_BACKLOG_PATTERNS) {
    if (pattern.test(content)) {
      problems.push({
        path,
        message: `removed Backlog ${label} reference; remove the package, row or tool reference`,
      })
    }
  }
  return problems
}

/** Active files must not regain a removed Workflows or Backlog dependency. */
export function scanRemovedDependencies(files: readonly RepositoryFile[]): PolicyProblem[] {
  const problems: PolicyProblem[] = []
  for (const file of files) {
    const path = normalized(file.path)
    if (isPolicyRecordOrFixture(path)) continue
    problems.push(...scanRemovedContent(path, file.content))
  }
  return problems
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasGuidance(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value))
    return value.some((item) => typeof item === 'string' && item.trim() !== '')
  return value !== undefined && value !== null
}

/** `openspec/config.yaml` owns repository facts, not the plugin's policy copies. */
export function scanOpenSpecConfigPolicy(text: string): PolicyProblem[] {
  const problems = scanRemovedContent('openspec/config.yaml', text)
  const lower = text.toLowerCase()
  for (const { label, marker } of PLUGIN_POLICY_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      problems.push({
        path: 'openspec/config.yaml',
        message: `plugin-owned ${label} marker (${marker}) must stay in the plugin asset, not in repository config`,
      })
    }
  }
  try {
    const parsed: unknown = parse(text)
    if (isRecord(parsed) && isRecord(parsed.operations)) {
      for (const operation of ['apply', 'archive']) {
        const entry = parsed.operations[operation]
        if (isRecord(entry) && hasGuidance(entry.guidance)) {
          problems.push({
            path: 'openspec/config.yaml',
            message: `operations.${operation}.guidance duplicates plugin-owned delivery policy; keep the rule in the plugin asset`,
          })
        }
      }
    }
  } catch (error) {
    problems.push({
      path: 'openspec/config.yaml',
      message: `cannot parse OpenSpec repository config: ${error instanceof Error ? error.message : String(error)}`,
    })
  }
  return problems
}
