/**
 * Fake `gh` for the session-retro acceptance driver. Installed behind a small
 * `gh.exe` launcher on Windows (and a shell shim elsewhere) so the shipped
 * `scripts/session-retro.ts` spawns it exactly as it spawns the real CLI.
 *
 * State is one JSON file under `DSH_FAKE_GH_DIR`; every invocation appends its
 * argv to `calls.jsonl` before it runs, so the driver can assert the exact
 * public write surface even when a command fails. The read shapes match what
 * the script asks `gh` for; the fake never talks to GitHub.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const directory = process.env.DSH_FAKE_GH_DIR
if (directory === undefined || directory === '') {
  process.stderr.write('fake-gh: DSH_FAKE_GH_DIR is not set\n')
  process.exit(2)
}
const statePath = join(directory, 'state.json')
const callsPath = join(directory, 'calls.jsonl')
const args = process.argv.slice(2)
appendFileSync(callsPath, `${JSON.stringify({ at: Date.now(), args })}\n`)

const DEFAULT_STATE = {
  labels: ['retro', 'retro:repeat', 'retro:hot'],
  issues: [],
  nextNumber: 100,
  control: { lostCreateOnce: false },
}

function load() {
  if (!existsSync(statePath)) return structuredClone(DEFAULT_STATE)
  return JSON.parse(readFileSync(statePath, 'utf8'))
}

function save(state) {
  const temporary = `${statePath}.${String(process.pid)}.tmp`
  writeFileSync(temporary, `${JSON.stringify(state)}\n`, 'utf8')
  renameSync(temporary, statePath)
}

function option(name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

function optionAll(name) {
  const values = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name && args[index + 1] !== undefined) values.push(args[index + 1])
  }
  return values
}

function issueOf(state, number) {
  return state.issues.find((entry) => entry.number === number)
}

function reply(state, status, stdout = '', stderr = '') {
  if (state !== undefined) save(state)
  if (stdout !== '') process.stdout.write(stdout)
  if (stderr !== '') process.stderr.write(stderr)
  process.exit(status)
}

const state = load()
const [group, action, ...rest] = args

if (group === 'repo' && action === 'view') {
  reply(state, 0, `${JSON.stringify({ nameWithOwner: 'sergey-akhalkov/dsh-studio' })}\n`)
}
if (group === 'auth' && action === 'status') {
  reply(state, 0, 'Logged in to github.com\n')
}
if (group === 'label' && action === 'list') {
  reply(state, 0, `${JSON.stringify(state.labels.map((name) => ({ name })))}\n`)
}
if (group === 'api' && action === '--jq') {
  const query = rest[1] ?? ''
  const page = Number(/[?&]page=(\d+)/u.exec(query)?.[1] ?? '1')
  const start = (page - 1) * 100
  const entries = state.issues.slice(start, start + 100).map((issue) => ({
    number: issue.number,
    pull_request: null,
  }))
  reply(state, 0, `${JSON.stringify(entries)}\n`)
}
if (group === 'issue' && action === 'view') {
  const issue = issueOf(state, Number(rest[0]))
  if (issue === undefined) reply(state, 1, '', `no issue ${String(rest[0])}\n`)
  reply(
    state,
    0,
    `${JSON.stringify({
      number: issue.number,
      title: issue.title,
      state: issue.state,
      labels: issue.labels.map((name) => ({ name })),
      body: issue.body,
      comments: issue.comments.map((body) => ({ body })),
    })}\n`,
  )
}
if (group === 'issue' && action === 'create') {
  const title = option('--title') ?? ''
  const body = option('--body') ?? ''
  const labels = optionAll('--label')
  const number = state.nextNumber
  state.nextNumber += 1
  state.issues.push({ number, title, state: 'OPEN', labels, body, comments: [] })
  if (state.control.lostCreateOnce === true) {
    // The issue landed; the client saw an ambiguous failure.
    state.control.lostCreateOnce = false
    reply(state, 1, '', 'connection reset\n')
  }
  reply(state, 0, `https://github.com/sergey-akhalkov/dsh-studio/issues/${String(number)}\n`)
}
if (group === 'issue' && action === 'comment') {
  const issue = issueOf(state, Number(rest[0]))
  if (issue === undefined) reply(state, 1, '', `no issue ${String(rest[0])}\n`)
  issue.comments.push(option('--body') ?? '')
  reply(
    state,
    0,
    `https://github.com/sergey-akhalkov/dsh-studio/issues/${String(issue.number)}#issuecomment-1\n`,
  )
}
if (group === 'issue' && action === 'edit') {
  const issue = issueOf(state, Number(rest[0]))
  if (issue === undefined) reply(state, 1, '', `no issue ${String(rest[0])}\n`)
  issue.labels.push(...optionAll('--add-label'))
  reply(state, 0, 'edited\n')
}
if (group === 'issue' && action === 'close') {
  const issue = issueOf(state, Number(rest[0]))
  if (issue === undefined) reply(state, 1, '', `no issue ${String(rest[0])}\n`)
  issue.state = 'CLOSED'
  reply(state, 0, 'closed\n')
}
if (group === 'issue' && action === 'reopen') {
  const issue = issueOf(state, Number(rest[0]))
  if (issue === undefined) reply(state, 1, '', `no issue ${String(rest[0])}\n`)
  issue.state = 'OPEN'
  reply(state, 0, 'reopened\n')
}
reply(state, 1, '', `fake-gh: unsupported gh ${args.join(' ')}\n`)
