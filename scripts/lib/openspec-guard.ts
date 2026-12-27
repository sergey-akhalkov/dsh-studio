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

/**
 * Bounded negative assertions/fixtures encoded as exact trimmed lines. Every
 * other line in these files is still scanned; base64 avoids the guard matching
 * its own allowlist literals.
 */
const BOUNDED_NEGATIVE_LINES_B64: Readonly<Record<string, readonly string[]>> = {
  'packages/plugin-issue-triage/test/skill-content.test.ts': [
    'ZXhwZWN0KHNraWxsKS5ub3QudG9Db250YWluKCcuZHNoL3dvcmtmbG93cy9kcmFmdHMnKQ==',
  ],
  'packages/plugin-openspec/test/archive-route.test.ts': [
    'aWYgKG5hbWUgPT09ICd3b3JrZmxvd3NBcmNoaXZlR2F0ZScgfHwgbmFtZSA9PT0gJ3dvcmtmbG93c1Jldmlld1N0YXR1cycpIHs=',
    'cGF0aHM6IFt7IHBhdGg6ICdvcGVuc3BlYy9jaGFuZ2VzL2FkZC1hdXRoL3Jldmlld3MvMDEyMzQ1Njc4OWFiY2RlZi5qc29uJyB9XSw=',
  ],
  'packages/plugin-openspec/test/change-detail.test.ts': [
    'aWYgKG5hbWUgPT09ICd3b3JrZmxvd3NSZXZpZXdTdGF0dXMnIHx8IG5hbWUgPT09ICd3b3JrZmxvd3NBcmNoaXZlR2F0ZScpIHs=',
  ],
  'packages/plugin-openspec/test/change-list.test.ts': [
    'aWYgKG5hbWUgPT09ICd3b3JrZmxvd3NSZXZpZXdTdGF0dXMnIHx8IG5hbWUgPT09ICd3b3JrZmxvd3NBcmNoaXZlR2F0ZScpIHs=',
  ],
  'packages/plugin-session-retro/test/evidence.test.ts': [
    'J29wZW5zcGVjL2NoYW5nZXMvY2hhbmdlLWEvcmV2aWV3cy9wYXNzLmpzb24nLA==',
    'Jy5kc2gvd29ya2Zsb3dzL3JlY29yZHMvdGFzay1yZXZpZXcvY2hhbmdlLWEvdGFza3MvZmluZGluZy5qc29uJyw=',
    'Jy5kc2gvd29ya2Zsb3dzL3JlY29yZHMvdGFzay1yZXZpZXcvY2hhbmdlLWEvdGFza3MvYnJva2VuLmpzb24nLA==',
    'YXdhaXQgd3JpdGVSZXBvRmlsZShyb290LCAnb3BlbnNwZWMvY2hhbmdlcy9jaGFuZ2UtYS9yZXZpZXdzL2Jyb2tlbi5qc29uJywgJ3sgbm90IGpzb24nKQ==',
  ],
  'packages/plugin-session-retro/test/publisher.test.ts': [
    'J29wZW5zcGVjL2NoYW5nZXMvY2hhbmdlLWEvcmV2aWV3cy9hcHByb3ZhbC5qc29uJyw=',
    'Jy5kc2gvd29ya2Zsb3dzL3JlY29yZHMvdGFzay1yZXZpZXcvY2hhbmdlLWEvdGFza3MvZmluZGluZy5qc29uJyw=',
  ],
  'packages/plugin-working-principles/test/budget.test.ts': [
    'ZXhwZWN0KGNvbnRyYWN0KS5ub3QudG9Db250YWluKCd3b3JrZmxvd3MoJyk=',
  ],
  'packages/plugin-working-principles/test/skill-provider.test.ts': [
    'ZXhwZWN0KHRleHQpLm5vdC50b0NvbnRhaW4oJ3dvcmtmbG93cygnKQ==',
  ],
  'scripts/test/openspec.test.ts': [
    'J1J1biBgd29ya2Zsb3dzKHsgYWN0aW9uOiAic3RhcnQiIH0pYCBhbmQgcmVhZCBgLmRzaC93b3JrZmxvd3MvcnVuc2AuXG4nLA==',
    'ImV4cG9ydCBjb25zdCByZXZpZXdQYXRoID0gJy5kc2gvd29ya2Zsb3dzL3J1bnMnXG4iLA==',
    'J3BhY2thZ2VzL3BsdWdpbi1iYWNrbG9nJyw=',
    'J3BhY2thZ2VzL3NldHVwL25vZGVfbW9kdWxlcy9AZHNoLXN0dWRpby9wbHVnaW4tYmFja2xvZycs',
    'd2l0aEZpbGUocGF0aCwgYCR7b3JpZ2luYWx9LSBpZDogZHNoLXN0dWRpby1iYWNrbG9nXG4gIGRpc2FibGVkOiB0cnVlXG5gLCAoKSA9PiB7',
    'd2l0aEZpbGUocGF0aCwgYCR7b3JpZ2luYWx9XG4jIHdvcmtmbG93cyh7IGFjdGlvbjogInN0YXJ0IiB9KVxuIyAuZHNoL3dvcmtmbG93cy9ydW5zXG5gLCAoKSA9PiB7',
    'ImltcG9ydCAnQGRzaC1zdHVkaW8vcGx1Z2luLWJhY2tsb2cnXG5leHBvcnQgY29uc3QgcGF0aCA9ICcuZHNoL3dvcmtmbG93cy9ydW5zJ1xuIiw=',
    'ImV4cGVjdCh0ZXh0KS5ub3QudG9Db250YWluKCcuZHNoL3dvcmtmbG93cy9ydW5zJylcbmV4cGVjdChyb3cpLm5vdC50b0JlKCdkc2gtc3R1ZGlvLWJhY2tsb2cnKVxuIiw=',
    'YCR7b3JpZ2luYWx9XG53b3JrZmxvd3MoeyBhY3Rpb246ICJzdGFydCIgfSlcbi5kc2gvd29ya2Zsb3dzL3J1bnNcbmRzaC1zdHVkaW8tYmFja2xvZ1xuQGRzaC1zdHVkaW8vcGx1Z2luLWJhY2tsb2dcbmAs',
  ],
}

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
    const encoded = BOUNDED_NEGATIVE_LINES_B64[path]
    if (encoded === undefined) {
      problems.push(...scanRemovedContent(path, file.content))
      continue
    }
    const allowedLines = new Set(
      encoded.map((line) => Buffer.from(line, 'base64').toString('utf8')),
    )
    const lines = file.content.split(/\r?\n/u)
    for (const [index, line] of lines.entries()) {
      const trimmed = line.trim()
      if (trimmed === '' || allowedLines.has(trimmed)) continue
      for (const problem of scanRemovedContent(path, trimmed)) {
        problems.push({ path, message: `${problem.message} (line ${String(index + 1)})` })
      }
    }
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
