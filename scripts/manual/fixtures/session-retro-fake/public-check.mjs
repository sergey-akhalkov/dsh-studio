/**
 * Public-material acceptance check for the session-retro acceptance driver.
 *
 * Runs in its own process after the driver removed the fixture's private
 * sessions and `.dsh` evidence. It receives only the captured public issue and
 * the fixture repository's tracked files, extracts that tracked tree, and
 * performs the issue's own acceptance check: the named fixture must fail before
 * the proposed change and pass after the minimal change, in the extracted copy.
 *
 * Usage: node public-check.mjs --capture <issue.json> --repo <checkout> --work <dir>
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
function argument(name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const captureFile = argument('--capture')
const repo = argument('--repo')
const work = argument('--work')
if (captureFile === undefined || repo === undefined || work === undefined) {
  process.stderr.write('public-check: --capture, --repo, and --work are required\n')
  process.exit(2)
}

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), ...(detail === undefined ? {} : { detail }) })
  return Boolean(pass)
}

const capture = JSON.parse(readFileSync(captureFile, 'utf8'))
const text = [capture.title, capture.body, ...(capture.comments ?? [])].join('\n\n')

const REQUIREMENTS = ['What', 'Evidence', 'Proposed change', 'Acceptance', 'Environment']
function sectionBodies(content) {
  const sections = new Map()
  let name
  let lines = []
  const flush = () => {
    if (name !== undefined) sections.set(name, lines.join('\n').trim())
  }
  for (const line of content.split(/\r?\n/u)) {
    const heading = /^##\s+(.+?)\s*$/u.exec(line)
    if (heading !== null) {
      flush()
      name = heading[1].toLowerCase()
      lines = []
      continue
    }
    if (name !== undefined) lines.push(line)
  }
  flush()
  return sections
}
const sections = sectionBodies(capture.body)
const missing = REQUIREMENTS.filter(
  (section) =>
    sections
      .get(section.toLowerCase())
      ?.replace(/<!--[\s\S]*?-->/gu, '')
      .trim() === '',
)
check(
  'the captured issue carries all five non-empty publication sections',
  missing.length === 0,
  missing,
)
check(
  'the captured issue carries its hidden stable key and first window markers',
  /<!-- dsh-studio:retro-key=[A-Za-z0-9._-]+ -->/u.test(capture.body ?? '') &&
    /<!-- dsh-studio:retro-window=[^\s>]+ -->/u.test(capture.body ?? ''),
  capture.body?.slice(-160),
)

const tracked = new Set(
  execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' })
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== ''),
)
const references = new Set()
for (const match of text.matchAll(/`([^`\n]+)`/gu)) {
  const value = (match[1] ?? '').trim()
  if (value.includes('/') && !value.includes('://')) references.add(value)
}
for (const match of text.matchAll(/\]\(\s*<?([^)\s>]+)>?/gu)) {
  const value = (match[1] ?? '').split(/[?#]/u)[0] ?? ''
  if (value !== '' && !value.includes('://')) references.add(value)
}
const untracked = [...references].filter((path) => !tracked.has(path))
check(
  'every repository path the issue names is tracked in the fixture repository',
  untracked.length === 0,
  untracked,
)
const missingFiles = [...references].filter((path) => !existsSync(join(repo, path)))
check('every named repository path exists', missingFiles.length === 0, missingFiles)
check(
  'the captured public text carries no session identifier, token, or machine path',
  !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.test(text) &&
    !/\b(?:ghp_|gho_|ghu_|ghs_|github_pat_|sk-)[A-Za-z0-9_-]{8,}/u.test(text) &&
    !/(?:^|[\s`([{"'>])[A-Za-z]:[\\/]/u.test(text) &&
    !/(?:^|[\s`([{"'>])\/(?:home|Users|tmp|var|etc|opt)\//u.test(text),
)

const extraction = join(work, 'public')
mkdirSync(extraction, { recursive: true })
const archive = join(work, 'tracked.tar')
const archived = spawnSync('git', ['archive', '--format=tar', `--output=${archive}`, 'HEAD'], {
  cwd: repo,
  encoding: 'utf8',
})
check('the tracked tree archives cleanly', archived.status === 0, archived.stderr)
const extracted =
  archived.status === 0
    ? spawnSync('tar', ['-xf', archive, '-C', extraction], { encoding: 'utf8' })
    : { status: 1, stderr: 'archive failed' }
check('the tracked tree extracts without private state', extracted.status === 0, extracted.stderr)
check('.dsh evidence is absent from the extracted tree', !existsSync(join(extraction, '.dsh')))

const fixture = join(extraction, 'packages/plugin-dependencies/test/acceptance.test.ts')
const source = join(extraction, 'packages/plugin-dependencies/src/client/page.ts')
const before = spawnSync(process.execPath, ['--test', fixture], {
  cwd: extraction,
  encoding: 'utf8',
  timeout: 60_000,
})
const beforeOutput = `${before.stdout ?? ''}${before.stderr ?? ''}`
check(
  'the acceptance fixture fails before the proposed change on the documented condition',
  before.status === 1 && beforeOutput.includes('not declared'),
  { status: before.status, output: beforeOutput.slice(-1200) },
)
const original = readFileSync(source, 'utf8')
const patched = original.replace("?? ''", "?? 'not declared'")
check('the fixture names a minimal proposed change', patched !== original)
writeFileSync(source, patched)
const after = spawnSync(process.execPath, ['--test', fixture], {
  cwd: extraction,
  encoding: 'utf8',
  timeout: 60_000,
})
const afterOutput = `${after.stdout ?? ''}${after.stderr ?? ''}`
check('the acceptance fixture passes after the minimal proposed change', after.status === 0, {
  status: after.status,
  output: afterOutput.slice(-1200),
})

const report = {
  ok: checks.every((entry) => entry.pass),
  capture: captureFile,
  trackedFiles: tracked.size,
  references: [...references],
  checks,
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
process.exitCode = report.ok ? 0 : 1
