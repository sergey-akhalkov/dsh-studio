import type { ReleaseWindowPlan } from './release.js'

/**
 * Tracked release notes for an automated release.
 *
 * The Host builds the evidence from the plan, the release skill drafts the
 * summary, and this module renders the one tracked file: generated issue links,
 * a generated comparison link, and a Host-built inventory of every contribution
 * path. Repository and GitHub text is summary input only, so it cannot select a
 * version, link an unverified issue, or name another file.
 */

/** The directory and file the release commit carries. */
export const RELEASE_NOTES_DIRECTORY = 'docs/release-notes'

/** A runaway or hostile draft cannot bloat the tracked file. */
const MAX_SUMMARY_LINES = 200
const MAX_SUMMARY_LINE_LENGTH = 400

/** Every direct commit a notes file lists; a longer window summarizes the rest by count. */
const MAX_LISTED_COMMITS = 100

const VERSION = /^\d+\.\d+\.\d+$/u
const REPOSITORY = /^[^/\s]+\/[^/\s]+$/u

export interface ReleaseNotesEvidence {
  readonly version: string
  readonly repository: string
  readonly baseline: {
    readonly tag: string
    readonly commit: string
    readonly version: string
  }
  readonly head: string
  readonly changes: readonly {
    readonly name: string
    readonly directory: string
    readonly issues: readonly number[]
    readonly summary: string
  }[]
  readonly pullRequests: readonly {
    readonly number: number
    readonly title: string
    readonly automation: boolean
  }[]
  readonly commits: readonly {
    readonly sha: string
    readonly subject: string
    readonly path: 'direct' | 'pull-request' | 'automation'
  }[]
  readonly changedFiles: readonly string[]
  readonly filesTruncated: boolean
  readonly issues: readonly number[]
}

function fail(message: string): never {
  throw new Error(`backlog release notes: ${message}`)
}

/** The repository-relative path of one release's notes. */
export function releaseNotesPath(version: string): string {
  if (!VERSION.test(version)) fail(`"${version}" is not a stable X.Y.Z version`)
  return `${RELEASE_NOTES_DIRECTORY}/v${version}.md`
}

export function issueUrl(repository: string, issue: number): string {
  if (!REPOSITORY.test(repository)) fail(`"${repository}" is not an owner/name repository`)
  return `https://github.com/${repository}/issues/${String(issue)}`
}

export function compareUrl(repository: string, baselineTag: string, head: string): string {
  if (!REPOSITORY.test(repository)) fail(`"${repository}" is not an owner/name repository`)
  return `https://github.com/${repository}/compare/${baselineTag}...${head}`
}

/** The structured evidence the Host supplies to the release skill. */
export function releaseEvidence(plan: ReleaseWindowPlan, repository: string): ReleaseNotesEvidence {
  if (plan.decision !== 'planned' || plan.version === undefined || plan.baseline === undefined) {
    fail('only a planned release carries release evidence')
  }
  if (!REPOSITORY.test(repository)) fail(`"${repository}" is not an owner/name repository`)
  return {
    version: plan.version,
    repository,
    baseline: plan.baseline,
    head: plan.head,
    changes: plan.changes.map((change) => ({
      name: change.name,
      directory: change.directory,
      issues: change.issues,
      summary: change.summary,
    })),
    pullRequests: plan.pullRequests.map((pullRequest) => ({
      number: pullRequest.number,
      title: pullRequest.title,
      automation: pullRequest.automation,
    })),
    commits: plan.commits.map((commit) => ({
      sha: commit.sha,
      subject: commit.subject,
      path: commit.path,
    })),
    changedFiles: plan.changedFiles,
    filesTruncated: plan.filesTruncated,
    issues: plan.issues,
  }
}

/** The direct commits a notes file lists, in the window's reverse-chronological order. */
export function listedCommits(evidence: ReleaseNotesEvidence): ReleaseNotesEvidence['commits'] {
  return evidence.commits.filter((commit) => commit.path === 'direct').slice(0, MAX_LISTED_COMMITS)
}

/** Markdown characters that could change links, code, HTML, table structure, or emphasis. */
const MARKDOWN_SYNTAX = /[`~[\]<>\\|*_]/u
const MARKDOWN_CONTROL = /[`~[\]<>\\|]/gu
const MARKDOWN_EMPHASIS = /[*_]/gu
/** Automatic links that GitHub Markdown turns into anchors without explicit link syntax. */
const SUMMARY_LINK =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\bgithub\.com\/|\bmailto:|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b)/iu
const SUMMARY_LINKS =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]+|\bwww\.[^\s<>]+|\bgithub\.com\/[^\s<>]+|\bmailto:[^\s<>]+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b)/giu
/** Real GitHub issue links, never repository paths such as fixtures/issues/123.json. */
const GITHUB_ISSUE_LINK =
  /(?:https?:\/\/(?:www\.)?|www\.|(?<![\w./-]))github\.com\/([^/\s)>`]+)\/([^/\s)>`]+)\/issues\/(\d+)(?!\w)/giu
const INVISIBLE =
  /\p{Cc}|\p{Cf}|\u034F|\u115F|\u1160|\u17B4|\u17B5|[\u180B-\u180F]|\u3164|[\uFE00-\uFE0F]|\uFEFF|\uFFA0/gu

/** Common HTML entities whose rendered characters matter to visible prose. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  nonbreakingspace: '\u00A0',
  zwnj: '\u200C',
  zwj: '\u200D',
  lrm: '\u200E',
  rlm: '\u200F',
  shy: '\u00AD',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  bull: '\u2022',
  middot: '\u00B7',
  times: '\u00D7',
  divide: '\u00F7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  deg: '\u00B0',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  laquo: '\u00AB',
  raquo: '\u00BB',
  colon: ':',
  comma: ',',
  period: '.',
  excl: '!',
  quest: '?',
  sol: '/',
  bsol: '\\',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  num: '#',
  percnt: '%',
  plus: '+',
  equals: '=',
  lowbar: '_',
  verbar: '|',
  grave: '`',
  tilde: '~',
  ast: '*',
  commat: '@',
}

function codePoint(value: number, fallback: string): string {
  if (
    !Number.isInteger(value) ||
    value <= 0 ||
    value > 0x10ffff ||
    (value >= 0xd800 && value <= 0xdfff)
  ) {
    return fallback
  }
  return String.fromCodePoint(value)
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/gu,
    (match, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (decimal !== undefined) return codePoint(Number.parseInt(decimal, 10), match)
      if (hex !== undefined) return codePoint(Number.parseInt(hex, 16), match)
      if (name !== undefined) {
        const key = name.toLowerCase()
        return Object.hasOwn(NAMED_ENTITIES, key) ? (NAMED_ENTITIES[key] ?? match) : match
      }
      return match
    },
  )
}

interface IssueLink {
  readonly repository: string
  readonly number: number
}

function issueLinksIn(text: string): IssueLink[] {
  const links: IssueLink[] = []
  for (const match of text.matchAll(GITHUB_ISSUE_LINK)) {
    const number = Number(match[3])
    if (!Number.isSafeInteger(number)) continue
    links.push({
      repository: `${match[1] ?? ''}/${match[2] ?? ''}`,
      number,
    })
  }
  return links
}

/** The visible prose a Markdown renderer shows after HTML entities and invisible characters are resolved. */
function visibleText(text: string): string {
  return decodeEntities(text)
    .replace(/&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/gu, ' ')
    .replace(/<\/?[A-Za-z][A-Za-z0-9]*(?:\s[^>]*)?\/?>/gu, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Render one plain text line: entities and HTML resolve, then links, URLs, and structural Markdown are removed. */
function plainText(text: string): string {
  return decodeEntities(text)
    .replace(/<\/?[A-Za-z][A-Za-z0-9]*(?:\s[^>]*)?\/?>/gu, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(SUMMARY_LINKS, ' ')
    .replace(INVISIBLE, '')
    .replace(MARKDOWN_CONTROL, ' ')
    .replace(MARKDOWN_EMPHASIS, '')
}

/** Markdown setext, thematic-break, and table rules that can turn or split prose into structure. */
function isMarkdownRule(line: string): boolean {
  const compact = line.replace(/[ \t]/gu, '')
  return compact !== '' && (/^[-=]+$/u.test(compact) || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(compact))
}

function stripSummaryPrefixes(text: string): string {
  let current = text.trim()
  for (;;) {
    const next = current
      .replace(/^(?:>\s*)+/u, '')
      .replace(/^(?:[-+*]|\d+[.)])(?:\s+|$)/u, '')
      .trim()
    if (next === current) return current
    current = next
  }
}

function canonicalSummaryLine(line: string): string {
  const cleaned = stripSummaryPrefixes(plainText(line.trim()))
  if (cleaned === '' || /^#{1,6}(?:\s|$)/u.test(cleaned) || isMarkdownRule(cleaned)) {
    return ''
  }
  return cleaned.replace(/\s+/gu, ' ').trim().slice(0, MAX_SUMMARY_LINE_LENGTH).trimEnd()
}

/**
 * Reduce the skill's draft to plain summary lines. Headings, comments, reference
 * definitions, list markers, links, and structural Markdown are removed: the
 * note's identity, links, and sections are generated from the evidence only.
 */
function summaryLines(draft: string): string[] {
  return draft
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== '' &&
        !/^#{1,6}(?:\s|$)/u.test(line) &&
        !line.includes('<!--') &&
        !/^\s{0,3}\[[^\]]+\]:/u.test(line) &&
        !isMarkdownRule(line),
    )
    .map(canonicalSummaryLine)
    .filter((line) => line !== '' && visibleText(line) !== '')
    .slice(0, MAX_SUMMARY_LINES)
}

/**
 * One line of repository or GitHub text: a title or subject can carry a
 * newline, an HTML comment, or a link, but it can never add structure.
 */
function oneLine(text: string): string {
  return plainText(
    text
      .replace(/<!--[\s\S]*?-->/gu, '')
      .replace(/<!--|-->/gu, '')
      .replace(/\s+/gu, ' '),
  )
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_SUMMARY_LINE_LENGTH)
    .trimEnd()
}

/** Inventory text is canonical only when oneLine leaves it unchanged. */
function isCanonicalInventoryText(text: string): boolean {
  return oneLine(text) === text
}

function changeLine(change: { readonly name: string; readonly directory: string }): string {
  return `- \`${oneLine(change.name)}\` (\`${oneLine(change.directory)}\`)`
}

function pullRequestLine(pullRequest: { readonly number: number; readonly title: string }): string {
  const title = oneLine(pullRequest.title)
  return title === ''
    ? `- #${String(pullRequest.number)}`
    : `- #${String(pullRequest.number)} ${title}`
}

function directCommitLine(commit: { readonly sha: string; readonly subject: string }): string {
  const subject = oneLine(commit.subject)
  const prefix = `- \`${commit.sha.slice(0, 12)}\``
  return subject === '' ? prefix : `${prefix} ${subject}`
}

/**
 * Render the tracked notes file from verified evidence and the skill's summary.
 * The function is deterministic: the same evidence and draft render the same bytes.
 */
export function renderReleaseNotes(evidence: ReleaseNotesEvidence, draft: string): string {
  const lines = [`# dsh-studio ${evidence.version}`, '']
  const summary = summaryLines(draft)
  if (summary.length > 0) lines.push(...summary, '')
  if (evidence.issues.length > 0) {
    lines.push('## Completed issues', '')
    for (const issue of evidence.issues) {
      lines.push(`- [#${String(issue)}](${issueUrl(evidence.repository, issue)})`)
    }
    lines.push('')
  }
  if (evidence.changes.length > 0 || evidence.pullRequests.length > 0) {
    lines.push('## Changes', '')
    for (const change of evidence.changes) {
      lines.push(changeLine(change))
    }
    for (const pullRequest of evidence.pullRequests) {
      lines.push(pullRequestLine(pullRequest))
    }
    lines.push('')
  }
  const direct = listedCommits(evidence)
  if (direct.length > 0) {
    lines.push('## Direct commits', '')
    for (const commit of direct) {
      lines.push(directCommitLine(commit))
    }
    lines.push('')
  }
  lines.push(
    '## Comparison',
    '',
    `[${evidence.baseline.tag}...${evidence.head.slice(0, 12)}](${compareUrl(
      evidence.repository,
      evidence.baseline.tag,
      evidence.head,
    )})`,
    '',
  )
  return lines.join('\n')
}

function summaryOf(text: string): string[] {
  const lines = text.replace(/\r\n/gu, '\n').split('\n')
  const title = lines.findIndex((line) => /^#\s+/u.test(line))
  const start = title === -1 ? 1 : title + 1
  const end = lines.findIndex((line, index) => index >= start && /^##\s+/u.test(line))
  return lines.slice(start, end === -1 ? lines.length : end)
}

function isPlainSummaryLine(line: string): boolean {
  const text = line.trim()
  return (
    line === text &&
    !MARKDOWN_SYNTAX.test(text) &&
    !/^(?:#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|\d+[.)](?:\s|$))/u.test(text) &&
    !isMarkdownRule(text) &&
    canonicalSummaryLine(line) === line
  )
}

/** Frequent English prose words; product names and technical tokens are not evidence of English. */
const ENGLISH_WORDS = new Set(
  `
  a able about above accept accepted accepts accepting access accessibility according account across
  action actions active activity actual actually add added adding addition additional adds address
  addressed after again against agent agents all allow allowed allowing allows almost alone along
  already also alternative although always am among amount an and another answer any anything
  append applied applies apply approach appropriate archive archived are area around array as ask
  asked at attempt attempts available avoid avoided avoiding away back based basic be because
  become been before begin behavior behaviour being below best better between beyond both break
  breaking bring brought bug bugs build building builds built but by call called calling calls can
  cannot case cases catch caught cause caused certain change changed changes changing check checked
  checking checks choice choose chose chosen clean cleanup clear cleared close closed closes closing
  code codes combine combined comes coming command commands commit committed committing commits
  common compare compatibility compatible complete completed completes completing component
  components config configuration configurations confirm confirmed conflict conflicts connect
  connected consider consistent contain contains content context continue continued continues
  contract control copy core correct corrected correcting correction correctly could count cover
  covered covering create created creates creating creation current currently custom damage data
  date day days deal decide decision decisions default defaults defer deferred deferring define
  defined definition delete deleted dependencies dependency depend dependent describe described
  describes design designed detail details detect detected determine developer developers
  development did differ difference different directory disabled disables disabling discard
  discarded display displayed displaying doc docs document documentation documented documenting does
  doesn't doing done down draft drafted drafting drafts drop dropped dropping due during each early
  edge edit edited editing effect effective either else empty enable enabled enables enabling end
  ends ensure ensured ensures ensuring enter entire entry environment environments error errors
  escape escaped especially even event events ever every example exclude excluded excludes
  excluding existing exit expect expected explicit extend extended extending extends external
  extra fail failed failing fails failure failures fall fallback fast feature features fetch
  fetched fewer field fields file files fill filter filtered filtering filters final finally find
  fine finish first fix fixed fixes fixing flow focus follow followed following for force forced
  form format formatted formatting forward found free from full fully function functions further
  future gate gates general generate generated generates generating get gets getting give given
  global go goes going good got grant granted grants group grouped grouping groups guard guarded
  guards had handle handled handles handling happen has have haven't having head header help her
  here hers herself high him himself his history hold host hosts hot how however i id idea if
  ignore ignored ignores ignoring implement implementation implemented implementing implements
  import imported importing imports improve improved improves improving in include included
  includes including increase increased increases increasing increment independent index indicate
  info information initial initially input insert inserted inside install installed installing installer installers
  instance instead integration integrations interface internal internally into introduce
  introduced introduces introducing invalid is isn't issue issued issues it it's item items its
  itself job jobs join joined just keep kept keeping key keys kind known label labels language
  large last late later latest layer lead leave left length less let level library life like limit
  limited limiting limits line lines link linked linking list listed lists little live load loaded
  loading local lock locked locking long look loop low made main maintain maintained maintainer
  maintainers maintaining maintains major make makes making man manage managed management manager
  many mark marked match matched matches matching material matter may maybe me mean means measure
  mechanism media meet member members memory merge merged merges merging message messages method
  methods might migration migrations minor minute miss missing mode model models modern modernize
  modernized modernizing modify modified modifies module modules more most move moved moves moving
  much multiple must my name named names naming need needed needs never new newer next no none nor
  normal not note noted notes noting nothing notice now number numbers object of off offer offset
  old on once one only open opened opening opens operate operation operations option optional
  options or order ordered ordering orders organize original other otherwise our ours ourselves out
  outer output outputs over overall override overridden own owned owner owners owning package
  packages page pages parallel parse parsed parser parsers parsing part parts pass passed passes
  passing password path paths pattern patterns pending per perform performance perhaps period
  persist persisted persisting persists place plan planned planning plans platform platforms
  please plugin plugins point policy poll pool poor port position possible post preserve preserved
  preserves preserving prevent prevented preventing prevents previous primary print printed
  private probably problem problems process processed processes processing produce produced product
  products program progress project projects prompt proper property protect protected provide
  provided provides providing public publish published publishes publishing pull purpose push
  pushed pushes pushing put query question queue quick quickly raise range rate reach read readable
  reading ready real reason receive received recent recognize record recorded recording records
  recover recovered recovering recovers reduce reduced reduces reducing refer reference references
  refactor refactored refactoring refactors refresh refreshed refreshing refuse refused refuses
  refusing regarding register registered registering reject rejected rejecting rejects relate
  related relative release released releases releasing relevant remain remaining remove removed
  removes removing rename renamed renaming render rendered rendering renders reorder repeat
  replaced replaces replacing report reported reporting reports repository request requested
  requesting requests require required requires requiring reset resolved resource resources respect
  respond response rest restore restored restores restoring restrict restricted result results
  resume resumed resumes resuming retain retained retaining return returned returning returns reuse
  reusable review reviewed reviewing reviews revert reverted rewrite rewrote rewritten right run
  running runs safe safety same sample sanitize sanitized sanitizing save saved saves saving say
  schedule scheduled schedules scheduling schema schemas script scripts search second section
  sections security see seem select selected selecting selection send sent separate sequence
  serialize serialized server servers service services session sessions set sets setting settings
  several shall share shared shares short should show showed showing shown shows side sign signal
  simple simpler simply since single site size skip skipped skipping skips small so some something
  sometimes soon sort sorted sorting source sources special specific split stable stack stage
  stages standalone standard start started starting starts state states status stay step steps still
  stop stopped stopping stops storage store stored stores storing straightforward strategy strict
  string strong structure structured structures style subject submit submitted subscribe succeed succeeds succeeded success
  successful successfully such summary summaries support supported supporting supports sure switch
  switched switching symbol syntax system systems table tags take taken takes taking task tasks
  tell temporary terminal test tested testing tests text than thank that that's the their theirs
  them themselves then there there's these they they're they've thing things think this those
  though thought three through throw threw thrown time times title titles to today together too
  tool tools top total track tracked tracking trait transition translate treat trigger triggered
  triggers true try trying turn type types under underlying understand unexpected unfortunately
  unified unique unit unless unsafe unstable until up update updated updates updating upgrade
  upgraded upgrades upgrading upload upward usage use used useful user users uses using usual
  usually valid validate validated validates validating value values variable variables verify
  verified verifies verifying version versions via view visible visit wait waited waiting want
  warning warnings was wasn't way we we've weak web week weight well were weren't what when where
  whether which while who whole whom whose why will window windows with within without won't word
  wording words work worked working works would wouldn't write writes writing written wrong wrote
  yes yet you you're your yours yourself zero
  authentication authenticate authenticated encrypt encrypted encryption decrypt decrypted decryption
  login logins logout signin signout token tokens credentials credential certificate certificates
  export exports exported exporting importer importers download downloads downloaded downloading
  upload uploads uploaded uploading folder folders widget widgets layout layouts panel panels dialog
  dialogs modal modals tab tabs button buttons menu menus toolbar toolbars header headers footer
  footers sidebar sidebars icon icons image images chart charts graph graphs column columns row rows
  cell cells card cards grid grids font fonts color colors theme themes dark light preview previews
  previewed previewing notification notifications alert alerts banner banners scroll scrolling
  scrollable drag dragged dragging tap tapped hover hovered focus focused focusing keyboard shortcut
  shortcuts mouse pointer pointers cursor cursors client clients browser browsers desktop mobile
  device devices screen screens database databases cache caches cached workflow workflows pipeline
  pipelines automation automate automates automated automating deploy deployed deploying deployment
  deployments retry retries retried retrying timeout timeouts cancel cancels canceled cancelled
  cancelling abort aborted aborting pause paused pausing reload reloaded reloading restart restarted
  restarting sync synced syncing synchronize synchronized synchronizing log logs logged logging audit
  audits audited debugging debug regression regressions crash crashes crashed crashing leak leaks
  leaked deadlock deadlocks hang hangs hung freeze freezes froze frozen stale duplicate duplicates
  duplicated deduplicate deduplicated incorrect broken breakage robust reliable gracefully automatic
  automatically manual manually implicit advanced complex nested recursive recursion sequential
  incremental partial partially incomplete encode encoded encoding decode decoded decoding normalize
  normalized normalizing trim trimmed trimming rebase rebased rebasing stash stashed branch branches
  branched tag tags tagged tagging clone cloned cloning checkout checkouts repo repos approve
  approved approves approving approval approvals comment comments commented commenting template
  templates guide guides examples sentence sentences heading headings paragraph paragraphs
  deprecated deprecate deprecates deprecating obsolete expose exposed exposes exposing hide hides
  hidden hiding align aligns aligned aligning position positions positioned resize resized resizing
  rotate rotated rotating zoom zoomed zooming toggle toggles toggled toggling expand expands expanded
  expanding collapse collapses collapsed collapsing rollback rollbacks ship ships shipped shipping
  bump bumps bumped bumping startup speed speedup speedups latency throughput memory cpu disk network
  responses tests test docs docs
  `
    .split(/\s+/u)
    .filter((word) => word !== ''),
)

function commonEnglishWord(word: string): boolean {
  return ENGLISH_WORDS.has(word.toLowerCase().replace(/’/gu, "'"))
}

/** Closed-class English words that connect prose but carry no release content. */
const FUNCTION_WORDS = new Set(
  `
  a an the this that these those my your his her its our their whose which what whatever whichever whoever whomever
  some any all both each every either neither no none much many more most few fewer fewest little less least several such another other others own
  i me myself we us ourselves you yourself yourselves he him himself she hers herself it itself they them themselves who whom
  be am is are was were been being have has had having do does did doing done will would shall should can could may might must ought
  and or but nor for yet so because although though while whereas if unless until till when whenever where wherever whether than since as lest once
  about above across after against along amid amidst among amongst around at before behind below beneath beside besides between beyond by despite down during except from in inside into like near of off on onto out outside over past per round through throughout to toward towards under underneath until up upon via with within without
  not also only just too very then
  `
    .split(/\s+/u)
    .filter((word) => word !== ''),
)

/** Closed-class determiners, pronouns, and auxiliaries that can introduce a product name. */
const SENTENCE_LEADING_FUNCTION_WORDS = new Set(
  `
  a an the this that these those your his her its our their whose which what whatever whichever whoever whomever
  some any all both each every either neither no none much many more most few fewer fewest little less least several such another other others own
  i me myself we us ourselves you yourself yourselves he him himself she hers herself it itself they them themselves who whom
  be am is are was were been being have has had having do does did doing done will would shall should can could may might must ought
  `
    .split(/\s+/u)
    .filter((word) => word !== ''),
)

/**
 * Curated forms of common release-change verbs that can introduce a product
 * name (`Added Windows Server`). Product-name words such as `Advanced`,
 * `Build`, `Windows` and `My` are deliberately absent.
 */
const SENTENCE_LEADING_VERBS = new Set(
  `
  add adds added adding
  allow allows allowed allowing
  apply applies applied applying
  archive archives archived archiving
  avoid avoids avoided avoiding
  bump bumps bumped bumping
  cancel cancels canceled cancelled canceling cancelling
  change changes changed changing
  check checks checked checking
  clean cleans cleaned cleaning
  close closes closed closing
  configure configures configured configuring
  correct corrects corrected correcting
  create creates created creating
  decode decodes decoded decoding
  defer defers deferred deferring
  delete deletes deleted deleting
  detect detects detected detecting
  disable disables disabled disabling
  download downloads downloaded downloading
  drop drops dropped dropping
  enable enables enabled enabling
  encode encodes encoded encoding
  ensure ensures ensured ensuring
  exclude excludes excluded excluding
  export exports exported exporting
  extend extends extended extending
  fetch fetches fetched fetching
  filter filters filtered filtering
  finish finishes finished finishing
  fix fixes fixed fixing
  format formats formatted formatting
  generate generates generated generating
  handle handles handled handling
  hide hides hidden hiding hid
  ignore ignores ignored ignoring
  implement implements implemented implementing
  import imports imported importing
  improve improves improved improving
  include includes included including
  increase increases increased increasing
  install installs installed installing
  introduce introduces introduced introducing
  invalidate invalidates invalidated invalidating
  limit limits limited limiting
  load loads loaded loading
  lock locks locked locking
  log logs logged logging
  make makes made making
  manage manages managed managing
  mark marks marked marking
  match matches matched matching
  merge merges merged merging
  migrate migrates migrated migrating
  modernize modernizes modernized modernizing
  move moves moved moving
  normalize normalizes normalized normalizing
  open opens opened opening
  optimize optimizes optimized optimizing
  organize organizes organized organizing
  parse parses parsed parsing
  prevent prevents prevented preventing
  print prints printed printing
  process processes processed processing
  protect protects protected protecting
  provide provides provided providing
  publish publishes published publishing
  push pushes pushed pushing
  record records recorded recording
  recover recovers recovered recovering
  reduce reduces reduced reducing
  refactor refactors refactored refactoring
  refresh refreshes refreshed refreshing
  register registers registered registering
  reject rejects rejected rejecting
  release releases released releasing
  remove removes removed removing
  rename renames renamed renaming
  render renders rendered rendering
  reorder reorders reordered reordering
  replace replaces replaced replacing
  report reports reported reporting
  request requests requested requesting
  require requires required requiring
  reset resets resetting
  resolve resolves resolved resolving
  restart restarts restarted restarting
  restore restores restored restoring
  restrict restricts restricted restricting
  resume resumes resumed resuming
  retain retains retained retaining
  return returns returned returning
  reuse reuses reused reusing
  revert reverts reverted reverting
  review reviews reviewed reviewing
  rewrite rewrites rewrote rewritten rewriting
  run runs running ran
  sanitize sanitizes sanitized sanitizing
  save saves saved saving
  schedule schedules scheduled scheduling
  serialize serializes serialized serializing
  set sets setting
  share shares shared sharing
  show shows showed shown showing
  skip skips skipped skipping
  sort sorts sorted sorting
  split splits splitting
  start starts started starting
  stop stops stopped stopping
  store stores stored storing
  submit submits submitted submitting
  support supports supported supporting
  switch switches switched switching
  sync syncs synced syncing
  take takes took taken taking
  test tests tested testing
  track tracks tracked tracking
  translate translates translated translating
  trim trims trimmed trimming
  trigger triggers triggered triggering
  try tries tried trying
  upgrade upgrades upgraded upgrading
  upload uploads uploaded uploading
  use uses used using
  validate validates validated validating
  verify verifies verified verifying
  write writes wrote written writing
  `
    .split(/\s+/u)
    .filter((word) => word !== ''),
)

/**
 * A sentence-leading closed-class word or release-change verb can introduce a
 * product name (`The Windows Server`, `Added Windows Server`) without being
 * part of the product span itself.
 */
function sentenceLeadingProse(word: string): boolean {
  const lower = word.toLowerCase().replace(/’/gu, "'")
  return SENTENCE_LEADING_FUNCTION_WORDS.has(lower) || SENTENCE_LEADING_VERBS.has(lower)
}

function meaningfulEnglishSummary(summary: readonly string[]): boolean {
  const text = visibleText(summary.join(' '))
  const words = [...text.matchAll(/[\p{L}]+(?:['’][\p{L}]+)*/gu)]
  const productWords = new Set<number>()
  const capitalizedLatin = (word: string): boolean =>
    /^\p{Lu}\p{Script=Latin}*(?:['’]\p{Script=Latin}+)*$/u.test(word)
  for (let start = 0; start < words.length; ) {
    let end = start + 1
    while (
      end < words.length &&
      capitalizedLatin(words[end - 1]?.[0] ?? '') &&
      capitalizedLatin(words[end]?.[0] ?? '') &&
      /^\s+$/u.test(
        text.slice(
          (words[end - 1]?.index ?? 0) + (words[end - 1]?.[0].length ?? 0),
          words[end]?.index ?? 0,
        ),
      )
    ) {
      end += 1
    }
    if (end - start >= 2) {
      let productStart = start
      const lead = words[productStart]?.[0] ?? ''
      const leadStart = words[productStart]?.index ?? 0
      const sentenceStart = start === 0 || /[.!?;:]\s*$/u.test(text.slice(0, leadStart))
      if (sentenceStart && sentenceLeadingProse(lead)) productStart += 1
      for (let index = productStart; index < end; index += 1) productWords.add(index)
    }
    start = end
  }
  let foreignLetters = 0
  let proseLetters = 0
  let commonWords = 0
  let substantiveWords = 0
  let previousEnd = 0
  for (const [index, match] of words.entries()) {
    const word = match[0]
    const start = match.index ?? 0
    const before = text.slice(previousEnd, start)
    const sentenceStart = previousEnd === 0 || /[.!?;:]\s*$/u.test(before)
    previousEnd = start + word.length
    if (productWords.has(index)) continue
    if (!/^\p{Script=Latin}+(?:['’]\p{Script=Latin}+)*$/u.test(word)) {
      foreignLetters += word.replace(/[^\p{L}]/gu, '').length
      continue
    }
    const letters = word.replace(/[^\p{L}]/gu, '')
    const startsUpper = /^\p{Lu}/u.test(word)
    const allUpper = word.length >= 2 && letters === letters.toUpperCase() && /[A-Z]/u.test(letters)
    if (allUpper || (startsUpper && !sentenceStart && word.length > 1)) {
      continue
    }
    proseLetters += letters.length
    if (commonEnglishWord(word)) commonWords += 1
    if (
      word === word.toLowerCase() &&
      !FUNCTION_WORDS.has(word.toLowerCase().replace(/’/gu, "'"))
    ) {
      substantiveWords += 1
    }
  }
  if (commonWords < 2 || substantiveWords === 0) return false
  if (foreignLetters > 0) return proseLetters > foreignLetters
  return true
}

function sectionLines(lines: readonly string[], heading: string): string[] | undefined {
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start === -1) return undefined
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^##\s+/u.test(line)) break
    if (line.trim() !== '') body.push(line)
  }
  return body
}

const KNOWN_HEADINGS = [
  '## Completed issues',
  '## Changes',
  '## Direct commits',
  '## Comparison',
] as const

/** The planned release facts a canonical notes document is bound to. */
export interface ReleaseNotesDocumentExpectations {
  readonly version: string
  readonly baselineTag: string
  readonly head: string
  readonly repository?: string
  /** The exact eligible completed issue set the document must link. */
  readonly issues?: readonly number[]
}

/**
 * Require the document's issue links to match the eligible completed set
 * exactly. Both the Host and CI use this rule so a substituted, omitted,
 * duplicated, foreign, or misplaced link is refused before publication.
 */
function validateExpectedIssueLinks(
  normalized: string,
  lines: readonly string[],
  expected: ReleaseNotesDocumentExpectations,
  problems: string[],
): void {
  if (expected.issues === undefined) return
  const repository = expected.repository?.trim()
  const wanted = new Set(expected.issues)
  const canonicalLines = new Set<string>()
  if (repository !== undefined && repository !== '') {
    for (const issue of wanted) {
      canonicalLines.add(`- [#${String(issue)}](${issueUrl(repository, issue)})`)
    }
  }
  const isCanonicalWanted = (line: string): boolean => {
    if (canonicalLines.size > 0) return canonicalLines.has(line)
    const issue = canonicalIssueNumber(line, repository)
    return issue !== undefined && wanted.has(issue)
  }
  const issueSection = sectionLines(lines, '## Completed issues') ?? []
  const linked = new Map<number, number>()
  for (const line of issueSection) {
    const issue = canonicalIssueNumber(line, repository)
    if (issue !== undefined) {
      if (!wanted.has(issue)) {
        problems.push(`the notes link an unexpected issue #${String(issue)}`)
      } else {
        linked.set(issue, (linked.get(issue) ?? 0) + 1)
      }
      continue
    }
    const referenced = issueLinksIn(line)[0]
    if (referenced !== undefined && !wanted.has(referenced.number)) {
      problems.push(`the notes link an unexpected issue #${String(referenced.number)}`)
    } else {
      problems.push('the completed-issues section carries an unexpected line')
    }
  }
  const totalIssueLines = lines.filter(isCanonicalWanted).length
  const sectionIssueLines = issueSection.filter(isCanonicalWanted).length
  if (totalIssueLines !== sectionIssueLines) {
    problems.push('the notes link a completed issue outside the completed-issues list')
  }
  for (const line of lines) {
    if (isCanonicalWanted(line)) continue
    for (const link of issueLinksIn(line)) {
      if (
        (repository !== undefined && repository !== '' && link.repository !== repository) ||
        !wanted.has(link.number)
      ) {
        problems.push(`the notes link an unexpected issue #${String(link.number)}`)
      } else {
        problems.push(
          `the notes link issue #${String(link.number)} outside the completed-issues list`,
        )
      }
    }
  }
  for (const issue of wanted) {
    const count = linked.get(issue) ?? 0
    if (count === 0) problems.push(`the notes omit the eligible issue #${String(issue)}`)
    else if (count > 1) problems.push(`the notes link issue #${String(issue)} more than once`)
  }
  if (wanted.size === 0 && issueLinksIn(normalized).length > 0) {
    problems.push('the notes link an issue although the release completed none')
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function canonicalIssueNumber(line: string, repository: string | undefined): number | undefined {
  const match =
    /^- \[#(\d+)\]\(https:\/\/github\.com\/([^/\s)]+)\/([^/\s)]+)\/issues\/(\d+)\)$/u.exec(line)
  if (match === null) return undefined
  const number = match[1] ?? ''
  const owner = match[2] ?? ''
  const name = match[3] ?? ''
  const urlNumber = match[4] ?? ''
  if (number !== urlNumber || String(Number(number)) !== number || Number(number) <= 0) {
    return undefined
  }
  if (repository !== undefined && repository !== '' && `${owner}/${name}` !== repository) {
    return undefined
  }
  return Number(number)
}

function isCanonicalComparisonLine(
  line: string,
  expected: ReleaseNotesDocumentExpectations,
): boolean {
  const label = `${expected.baselineTag}...${expected.head.slice(0, 12)}`
  const repository =
    expected.repository === undefined || expected.repository === ''
      ? '[^/\\s)]+/[^/\\s)]+'
      : escapeRegExp(expected.repository)
  const pattern = new RegExp(
    `^\\[${escapeRegExp(label)}\\]\\(https://github\\.com/${repository}/compare/${escapeRegExp(expected.baselineTag)}\\.\\.\\.${escapeRegExp(expected.head)}\\)$`,
    'u',
  )
  return pattern.test(line)
}

function isCanonicalChangeLine(line: string): boolean {
  const match = /^- `([^`]+)` \(`([^`]+)`\)$/u.exec(line)
  if (match === null) return false
  return isCanonicalInventoryText(match[1] ?? '') && isCanonicalInventoryText(match[2] ?? '')
}

function isCanonicalPullRequestLine(line: string): boolean {
  const match = /^- #\d+(?: (\S.*))?$/u.exec(line)
  return match !== null && (match[1] === undefined || isCanonicalInventoryText(match[1]))
}

function isCanonicalDirectLine(line: string): boolean {
  const match = /^- `[0-9a-f]{12}`(?: (\S.*))?$/u.exec(line)
  return match !== null && (match[1] === undefined || isCanonicalInventoryText(match[1]))
}

function validateSectionBody(
  heading: (typeof KNOWN_HEADINGS)[number],
  body: readonly string[],
  expected: ReleaseNotesDocumentExpectations,
  problems: string[],
): void {
  if (heading === '## Completed issues') {
    if (expected.issues !== undefined && expected.issues.length === 0) {
      problems.push(
        'the notes carry a completed-issues section although the release completed none',
      )
      return
    }
    if (body.length === 0) {
      problems.push('the completed-issues section carries no issue links')
      return
    }
    const seen = new Set<number>()
    for (const line of body) {
      const issue = canonicalIssueNumber(line, expected.repository)
      if (issue === undefined) {
        problems.push('the completed-issues section carries an unexpected line')
        continue
      }
      if (seen.has(issue)) problems.push(`the notes link issue #${String(issue)} more than once`)
      seen.add(issue)
    }
    return
  }
  if (heading === '## Changes') {
    if (body.length === 0) {
      problems.push('the changes section carries no entries')
      return
    }
    for (const line of body) {
      if (!isCanonicalChangeLine(line) && !isCanonicalPullRequestLine(line)) {
        problems.push('the changes section carries an unexpected line')
      }
    }
    return
  }
  if (heading === '## Direct commits') {
    if (body.length === 0) {
      problems.push('the direct-commits section carries no entries')
      return
    }
    for (const line of body) {
      if (!isCanonicalDirectLine(line)) {
        problems.push('the direct-commits section carries an unexpected line')
      }
    }
    return
  }
  if (body.length === 0) {
    problems.push('the notes omit the full comparison link')
    return
  }
  if (body.some((line) => !isCanonicalComparisonLine(line, expected))) {
    problems.push('the notes omit the full comparison link')
  }
  if (body.length > 1) problems.push('the comparison section carries an unexpected line')
}

/**
 * Validate the entire notes document against the canonical Host layout for the
 * release facts. No content may precede the version heading, and every section
 * and issue link must have its canonical shape.
 */
export function validateReleaseNotesDocument(
  text: string,
  expected: ReleaseNotesDocumentExpectations,
): string[] {
  const problems: string[] = []
  const normalized = text.replace(/\r\n/gu, '\n')
  if (normalized.includes('\r')) problems.push('the notes carry a lone carriage return')
  const lines = normalized.split('\n')
  const title = `# dsh-studio ${expected.version}`
  if (lines[0] !== title) {
    if (lines.includes(title)) {
      problems.push('the notes carry content before the release version heading')
    } else {
      problems.push(`the notes do not name the release version ${expected.version}`)
    }
  }
  if (lines.filter((line) => line === title).length > 1) {
    problems.push('the notes repeat the release version heading')
  }
  if (normalized.includes('<!--')) problems.push('the notes carry an HTML comment')
  if (/[<>]/u.test(normalized)) problems.push('the notes carry raw HTML')
  if (lines.some((line) => /^\s{0,3}(?:`{3,}|~{3,})/u.test(line))) {
    problems.push('the notes carry a Markdown code fence')
  }
  if (lines.some((line) => /^\s{0,3}\[[^\]]+\]:/u.test(line))) {
    problems.push('the notes carry a Markdown reference definition')
  }
  for (const line of lines) {
    if (
      /^#{1,6}\s/u.test(line) &&
      line !== title &&
      !(KNOWN_HEADINGS as readonly string[]).includes(line)
    ) {
      problems.push(`the notes carry an unexpected section "${line.trim()}"`)
    }
  }
  for (const heading of KNOWN_HEADINGS) {
    if (lines.filter((line) => line === heading).length > 1) {
      problems.push(`the notes repeat the section "${heading}"`)
    }
  }
  for (const line of lines) {
    if (KNOWN_HEADINGS.includes(line as (typeof KNOWN_HEADINGS)[number])) continue
    if (canonicalIssueNumber(line, expected.repository) !== undefined) continue
    if (issueLinksIn(line).length > 0) {
      problems.push('the notes link an issue outside the completed-issues list')
    }
  }
  const rawSummary = summaryOf(normalized)
  if (rawSummary.some((line) => line.trim() !== '' && !isPlainSummaryLine(line))) {
    problems.push('the notes carry Markdown structure in the summary')
  }
  if (rawSummary.some((line) => SUMMARY_LINK.test(visibleText(line)))) {
    problems.push('the notes carry a link in the summary')
  }
  if (!meaningfulEnglishSummary(summaryLines(rawSummary.join('\n')))) {
    problems.push('the notes omit a meaningful English summary')
  }
  const titleIndex = lines.indexOf(title)
  if (titleIndex === -1) return problems
  let index = titleIndex + 1
  const layoutProblem = 'the notes do not follow the canonical release-notes structure'
  if (lines[index] === '') index += 1
  else problems.push(layoutProblem)
  const summary: string[] = []
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line === '' || /^#{1,6}\s/u.test(line)) break
    summary.push(line)
    index += 1
  }
  if (summary.length > 0) {
    if (lines[index] === '') index += 1
    else problems.push(layoutProblem)
  }
  if (summary.some((line) => line.trim() === '')) problems.push(layoutProblem)
  const seenHeadings: string[] = []
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line === '') {
      problems.push(layoutProblem)
      index += 1
      continue
    }
    if (!/^#{1,6}\s/u.test(line)) {
      problems.push(layoutProblem)
      index += 1
      continue
    }
    const known = (KNOWN_HEADINGS as readonly string[]).includes(line)
      ? (line as (typeof KNOWN_HEADINGS)[number])
      : undefined
    if (known !== undefined) {
      if (!seenHeadings.includes(known)) {
        const order = KNOWN_HEADINGS.indexOf(known)
        if (
          seenHeadings.some(
            (previous) =>
              KNOWN_HEADINGS.indexOf(previous as (typeof KNOWN_HEADINGS)[number]) > order,
          )
        ) {
          problems.push('the notes list the sections out of canonical order')
        }
        seenHeadings.push(known)
      }
    }
    index += 1
    if (lines[index] === '') index += 1
    else problems.push(layoutProblem)
    const body: string[] = []
    while (index < lines.length) {
      const bodyLine = lines[index] ?? ''
      if (bodyLine === '' || /^#{1,6}\s/u.test(bodyLine)) break
      body.push(bodyLine)
      index += 1
    }
    if (known !== undefined) validateSectionBody(known, body, expected, problems)
    if (lines[index] === '') index += 1
    else problems.push(layoutProblem)
  }
  if (!seenHeadings.includes('## Comparison')) {
    problems.push('the tracked release notes omit the comparison section')
  }
  validateExpectedIssueLinks(normalized, lines, expected, problems)
  return problems
}
/**
 * Check one notes file against the planned release. It returns the problems, so
 * the caller refuses a tree it cannot bind to the plan; an empty list accepts it.
 */
export function validateReleaseNotes(text: string, evidence: ReleaseNotesEvidence): string[] {
  const problems = validateReleaseNotesDocument(text, {
    version: evidence.version,
    baselineTag: evidence.baseline.tag,
    head: evidence.head,
    repository: evidence.repository,
    issues: evidence.issues,
  })
  const normalized = text.replace(/\r\n/gu, '\n')
  const lines = normalized.split('\n')

  const changeSection = sectionLines(lines, '## Changes') ?? []
  const changeSet = new Set(changeSection)
  const expectedChanges = new Set<string>()
  for (const change of evidence.changes) {
    const line = changeLine(change)
    expectedChanges.add(line)
    if (!changeSet.has(line)) problems.push(`the notes omit the change ${change.name}`)
  }
  for (const pullRequest of evidence.pullRequests) {
    const line = pullRequestLine(pullRequest)
    expectedChanges.add(line)
    if (!changeSet.has(line)) {
      problems.push(`the notes omit the pull request #${String(pullRequest.number)}`)
    }
  }
  for (const line of changeSection) {
    if (!expectedChanges.has(line)) problems.push('the changes section carries an unexpected line')
  }
  const directSection = sectionLines(lines, '## Direct commits') ?? []
  const directSet = new Set(directSection)
  const expectedDirect = new Set<string>()
  for (const commit of listedCommits(evidence)) {
    const line = directCommitLine(commit)
    expectedDirect.add(line)
    if (!directSet.has(line)) {
      problems.push(`the notes omit the direct commit ${commit.sha.slice(0, 12)}`)
    }
  }
  for (const line of directSection) {
    if (!expectedDirect.has(line)) {
      problems.push('the direct-commits section carries an unexpected line')
    }
  }
  const title = `# dsh-studio ${evidence.version}`
  const titleIndex = lines.indexOf(title)
  if (titleIndex !== -1) {
    const firstHeading = lines.findIndex(
      (line, index) => index > titleIndex && /^#{1,6}\s/u.test(line),
    )
    const summary = lines.slice(titleIndex + 1, firstHeading === -1 ? lines.length : firstHeading)
    const canonical = renderReleaseNotes(evidence, summary.join('\n'))
    if (normalized !== canonical) {
      problems.push('the notes do not match the canonical release-notes document')
    }
  }
  return problems
}
