# Backlog automation

[`packages/plugin-backlog`](../packages/plugin-backlog) is the opt-in loop that turns the owner's
issues into reviewed OpenSpec change pull requests, and merged changes into implementation pull
requests, with one configuration, one dedicated checkout, one board, and one monitor. It ships in the
setup as the `dsh-studio-backlog` row **disabled**: nothing runs, no skill or tool is listed, and no
task exists until the owner activates it. Activation creates no schedule either; the bootstrap is an
explicit owner action.

The plugin owns the universal job registry, the GitHub App identity, the dedicated automation
checkout and its lock, the issue publisher, the job skills, the proposal and implementation
pull-request protocols, the owner board, and the monitor. It writes no review verdict: the `workflows`
engine decides reviews, and the automation starts and waits. The setup no longer ships the Workflows
plugin; automation paths that rely on its review, receipt, or merge-gate services stop with a remedy.

> **Do not enable this row yet.** The automation flow still carries open defects in its publication
> journal and its owner-approval binding, tracked in
> [issue #55](https://github.com/sergey-akhalkov/dsh-studio/issues/55). Until that issue is closed
> and its four mandatory regressions are verified — approval freshness, coverage of the dispatched
> review, classification of removed requirements, and app identity — enabling `dsh-studio-backlog`
> can act on a pull request the app did not author and can record a publication it never confirmed.
> Activation also requires the integrated acceptance criteria and recorded evidence in
> [acceptance.md](../openspec/changes/add-backlog-automation/acceptance.md), which still records
> incomplete integration coverage where noted. The row ships disabled for this reason, and the
> guidance below describes the intended behaviour, not a certified one.

> **Still-open neighbour defects keep the row disabled.** The prerequisite hold above remains
> [issue #55](https://github.com/sergey-akhalkov/dsh-studio/issues/55). The dependency-update Host path
> still writes the owner's checkout and loses state across a re-check
> ([issue #62](https://github.com/sergey-akhalkov/dsh-studio/issues/62)) and its report write is not
> compare-and-set ([issue #63](https://github.com/sergey-akhalkov/dsh-studio/issues/63)); the Pages
> deployment race remains [issue #21](https://github.com/sergey-akhalkov/dsh-studio/issues/21). The
> earlier #58/#59/#60 defects are closed and removed from this notice. The row and the daily release
> job stay disabled until the owner resolves the hold and verifies the prerequisite.

## Prerequisites

- A GitHub App installed on the repository, with contents, issues, and pull-request write access plus
  metadata and checks read. The app authors every automation write; the owner's account stays the
  reviewer and approver, so the app can never approve its own pull request.
- The app's private key in a profile secret, never in the repository. The default secret key is
  `dsh-studio-backlog/github-app`, a credentials record of the form
  `{ "kind": "grant", "payload": { "privateKey": "<PEM>" } }`. The app id and installation id go into
  the machine-local registry (below); a short-lived installation token is minted for each operation
  and never stored.
- The `gh` CLI authenticated as the owner (the preflight checks `gh auth status`), the `openspec` CLI
  with a root in the automation checkout, and the configured labels created once.
- The Workflows host services formerly supplied by the removed `dsh-studio-workflows` row: the
  proposal gate reads the whole-spec review status through its read-only service.
- For an enabled `retro` job, the `dsh-studio-session-retro` row enabled and a fresh session: its
  evidence tool and bundled publisher tool must be listed. The preflight stops with that row as the
  remedy.
- One designated scheduling machine serves every schedule of the repository: run `bootstrap` and
  `sync` only there. A second machine with its own checkout and local journal is not supported,
  because live job leases and issue dispatches assume the single designated machine.

## The automation checkout

The proposal, implementation, and monitor sessions run in one dedicated clean clone beside the main
checkout (default `<main checkout>-automation`, configurable with `checkout`). It is a plain clone,
never a linked worktree, so the worktree sweep never removes it. The bootstrap creates it from the
main checkout's `origin`, and copies the machine-local registry into it; the main checkout's working
tree and index are never written.

The automation checkout's `.dsh` holds the proposal whole-spec review records, the signed proposal
receipts, and the backlog state; each dedicated change worktree's `.dsh` holds that change's
whole-spec `PASS` and H1 adoption receipt. The retro job is the exception: it reads the owner's sessions and keeps the publisher
progress in the **main** checkout's `.dsh/session-retro`, so the saved cutoff, positions, and pending
window survive the move to the scheduled job.

One checkout lock (`backlog_lock`) serializes the HEAD and index work of the proposal, implementation,
and monitor sessions. A waiting job checks the expected branch after it acquires the lock. Lane
worktrees are independent and never take it.

## The registry

The owner edits `<main checkout>/.dsh/backlog.json`; it is git-ignored and never committed. The
bootstrap and sync copy it into the automation checkout, where every job reads the same values.
Configuration is read at each invocation; a running job keeps the values it started with.

```json
{
  "tracker": "github",
  "repository": "owner/name",
  "checkout": "../name-automation",
  "app": {
    "appId": "123",
    "installationId": "456",
    "privateKeySecret": "dsh-studio-backlog/github-app"
  },
  "labels": {
    "approval": "approved for work",
    "automation": "automation",
    "exploratory": "exploratory testing",
    "refactoring": "refactoring",
    "priorityPrefix": "priority:"
  },
  "jobs": [
    { "id": "proposal", "enabled": true, "rrule": "DTSTART:20260101T033000Z\nRRULE:FREQ=DAILY" }
  ]
}
```

`jobs` merges by `id` over the shipped defaults; a field present in the file wins, a new `id` is
appended, and an omitted job keeps its default. Exactly one monitor entry is required. Every job has a
`kind` (`proposal`, `discovery`, `implementation`, `dependency-update`, `monitor`, `release`), a
`skill`, an `enabled` flag, an rrule (one `DTSTART` line and one `RRULE` line from the supported
subset), and a `cap`.

| Job                  | Kind              | Default cadence           | Default cap | Default skill                |
| -------------------- | ----------------- | ------------------------- | ----------- | ---------------------------- |
| `proposal`           | proposal          | daily 03:30 UTC           | 1           | `backlog-proposal`           |
| `exploratory`        | discovery         | daily 02:00 UTC           | 3           | `backlog-exploratory`        |
| `refactoring`        | discovery         | daily 02:30 UTC           | 3           | `backlog-refactoring`        |
| `retro`              | discovery         | daily 01:00 UTC, disabled | 3           | `backlog-retro`              |
| `performance-tuning` | discovery         | daily 03:00 UTC, disabled | 1           | `backlog-performance-tuning` |
| `tokenomics`         | discovery         | daily 04:00 UTC, disabled | 1           | `backlog-tokenomics`         |
| `implementation`     | implementation    | daily 05:00 UTC           | 2           | `backlog-implementation`     |
| `dependency-update`  | dependency-update | daily 00:00 UTC, disabled | 1           | `backlog-dependency-update`  |
| `release`            | release           | daily 06:15 UTC, disabled | 1           | `backlog-release`            |
| `monitor`            | monitor           | every 30 minutes          | 1           | `backlog-monitor`            |

`repository` defaults to `gh repo view --json nameWithOwner` in the checkout; `checkout` defaults to a
sibling `<main>-automation`. `labels.approval` is the owner's selection gate: the automation never
sets it. An enabled `retro` job also requires the session-retro row.

## Bootstrap and sync

Both run through `backlog_admin` from a normal session in the main checkout on the one designated
scheduling machine. Never bootstrap the same registry from another machine: it would create a second
set of schedules with independent local state.

- `action: "checkout"` provisions or reuses the dedicated checkout and copies the registry.
- `action: "preflight"` is read-only: it verifies `gh auth status`, the app installation and token,
  the OpenSpec root, the configured labels, and the retro row for an enabled retro job, and stops
  with one remedy line.
- `action: "bootstrap"` provisions the checkout, preflights it, records the app and owner identities,
  and creates one Harness task per enabled job plus exactly one monitor task. A task is a new-session
  task in the automation checkout titled `Backlog: <job id>` and carries the private registry marker.
- `action: "sync"` applies a cadence, cap, or enablement edit: it updates a task in place and deletes
  the task of a disabled or removed job. It never creates a second task.

The setup creates no task at install, and the main checkout's working tree stays unchanged.

## The jobs

All four discovery/proposal jobs are nightly fresh sessions (`target: new`) in the automation
checkout; each ends at an owner gate.

- **Proposal** (`backlog-proposal`): the nightly run selects open issues carrying the approval label,
  excluding issues owned by a live proposal pull request, an active change's `Fixes #<n>` on the
  target branch, or an archived change whose release has not closed it, and reports every skip. An
  authenticated owner `openspec-propose` label event supplies its own selection authority without
  the approval label; other explicit owner requests and recorded label-driven waits take precedence
  over nightly selection for their issue, and the most advanced applicable request wins. In
  particular, `openspec-apply` enters the direct implementation path instead of this proposal job; a
  completed exploration does not implicitly request a proposal; and after a label-driven proposal
  merges, implementation waits for an explicit owner `openspec-apply` request, with the nightly
  implementation job deferring that issue while continuing independent nightly-only issues. Both
  proposal paths share the same preparation, review, deduplication, and publication protocol. The
  proposal job creates
  `automation/change/<name>` with `.openspec.yaml` carrying the plan's `created` date, writes the plan
  with one standalone `Fixes #<n>` line per resolved issue, runs `openspec validate <name> --strict`,
  starts the whole-spec review through `workflows` and waits for its current `PASS`, and opens one
  app-authored pull request per change with the `automation` label and a `Refs #<n>` body. The body
  never carries `Fixes`, the pull request carries no code, archive, or version change, and a failing
  review opens nothing.
- **Exploratory** (`backlog-exploratory`): one bounded, read-only exploration; files at most the cap
  of app-authored issues labeled `exploratory testing` with a `priority:` label through
  `backlog_publish`, and reports the rest privately. It writes no working-tree file and opens no
  change.
- **Refactoring** (`backlog-refactoring`): one bounded, read-only audit; ranks candidate paths with
  evidence, risk, and the proposed class, and files at most the cap of app-authored `refactoring`
  issues. It makes no production edit and opens no change.
- **Retro** (`backlog-retro`): runs the existing `session-retro` method on the configured cadence from
  the owner main checkout (see below).

The implementation and monitor jobs are the second half of the loop: the implementation job selects
merged changes whose signed receipt digest matches the current whole-spec `PASS` (and supports direct
`openspec-apply` entry without an earlier proposal or receipt, while deferring label-driven issues
that await the owner's explicit `openspec-apply` request), composes uncapped conflict-aware
batches with bounded lane concurrency in lane worktrees, starts each due review explicitly, opens one
app-authored implementation pull request per change on `automation/impl/<name>` with the
`openspec-change-applying` label, archives through the standard gate, and merges on green; the
monitor processes every open automation pull request and owner issue label events, handles remarks
and conflicts without force-push, and escalates once per stall or repeated failed check attempt.

## Tokenomics discovery and optional tariffs

The `tokenomics` job is a discovery job shipped **disabled by default** with skill
`backlog-tokenomics`, rrule `DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY` (daily 04:00 UTC), and cap
`1`. The `dsh-studio-backlog` row remains disabled while the activation restriction associated with
issue #55 is in force; do not enable the row or the job while that restriction remains, and never
close issue #55 from this automation. The job is independent of `performance-tuning` and other
optional discovery jobs: either remains available when the other is disabled, and a disabled
tokenomics job imposes no label, skill, tool, or tariff prerequisites on unrelated jobs.

Enabling tokenomics requires the owner-provisioned exact lower-case `tokenomics` label, the
`backlog-tokenomics` skill, the installed `openspec-explore` method, the `tokenomics_evidence`,
`tokenomics_window`, and `backlog_publish` tools, and the observability evidence service through
the supported plugin boundary. The automation never creates the label or substitutes the generic
automation label. Preflight is read-only and fails with a provisioning remedy when the label is
missing, reports a case variant as a rename, and stops with the registry configuration as the
remedy when `labels.approval`, `labels.explore`, `labels.propose`, or `labels.apply` equals
`tokenomics` case-insensitively. The existing label map, job keys, and registry schema are
unchanged; unsupported tokenomics-specific label, job, or tariff keys in `.dsh/backlog.json` are
rejected with their location. An omitted registry entry keeps the disabled default and creates no
task.

Bootstrap creates exactly one `Backlog: tokenomics` task with a fresh-session target in the
dedicated automation checkout, the exact registered recurrence, the private job marker, and the
bound main-project context. Repeating bootstrap is idempotent and retains ownership; sync updates
a changed cadence or removes only the owned task when disabled, preserving persistent issue tasks,
unrelated schedules, private records, and approvals. Enabled collection is bound to that
scheduled-job marker, enabled job, registry, and automation checkout; another job, an ordinary
caller, a disabled job, or an unrelated/unresolved root is refused before project or tariff reads.
Additional exclusions only narrow the population. The read-only investigation uses passive
analysis, recomputation, and at most one isolated throwaway experiment with up to three
repetitions and a five-minute combined budget inside the 30-minute investigation budget; it must
not disturb live reviews or production services, install dependencies, edit production code or
configuration, add instrumentation, start production workflows, perform a live rebuild, create a
change, commit, or approve work. Research sessions, descendants, and experiment activity stay
outside every workload window and are accounted separately with their own cutoff and partial flag.

All three measurement modes are kept explicit: `billed` uses attributable confirmed provider
charges, `estimated` uses recorded usage and applicable owner tariffs, and `resource` preserves
native measured units. Confirmed charges take precedence over estimates for the same consumption,
and incompatible currencies, quota units, or billing arrangements remain separate with no blended
total. Four components are priced independently with
`(I * Pi + R * Pr + W * Pw + O * Po) / 1000000`; `totalTokens` is never a pricing input. Missing
or invalid components and unknown prices for positive usage leave the complete estimate unknown,
while explicit zeros are preserved. Each assistant message is priced at its own consumption time, so
tariff changes apply separately on each side of an interval boundary. Routes come from the assistant message's execution source,
not title generation, and sentinels such as `codex-default` remain unresolved without explicit
applicability. Failed attempts, retries, cancellations with reported usage, rework, and attributed
children count exactly once; ambiguous attempts, inherited prefixes, unlinked children, and work
outside episodes remain separate. Effectiveness is `CostPerVerifiedResult` over comparable
seven- to thirty-day cohorts; a verified result needs a completed episode and verified `done`
checkpoint, and zero verified results or incompatible bases remain unknown. Outcome counts, cohort
spend, and cost per verified result cover the full eligible start-time cohort even when the returned
episode detail list is capped at 200, and the response reports the omitted count. Event-time window
spend stays separate from start-time cohort efficiency: boundary-start episodes remain in window
spend totals and are reported outside the eligible cohort without invalidating an otherwise complete
cohort. Cohort resource completeness uses component coverage of the same start-time eligible messages
as its numerator and denominator, while incomplete crossing work remains a separate window diagnostic.
When comparable confirmed billed charges cover the measured cohort, cost per verified result uses
those charges: an unqualified `default` charge covers the whole cohort, while route- and
attempts-qualified charges must cover every measured population in one compatible currency. Charge
populations and measured groups must match in both directions, so an extra unmatched charge
invalidates whole-cohort monetary effectiveness even when other charges cover every measured route.
Native resource metrics stay separate; route-partial or unmatched charge populations leave monetary
effectiveness unknown, as do incompatible confirmed charges. When an unqualified confirmed charge and
route-qualified detail charges reference the same expenses, count the overlap once; when references
and totals cannot prove whether charges duplicate or are independent, leave monetary effectiveness
unknown and fabricate no combined total.

Ranking uses current daily exposure, attainable baselines in controlled, comparable, historical,
then demonstrably attainable budget precedence, and conservative daily saving inside comparable
populations. Requested-window observations supply observed exposure and evidence samples, while
confirmed current-day exposure comes only from the current `[T-24h, T)` window for every selector and
counts actual eligible firings rather than the matched sample size; a single current firing can
confirm exposure without a current control pair, while comparative sufficiency and matched counts
stay with the requested window. Historical-only candidates and measurement gaps have zero confirmed
current exposure, stay private, and cannot enter daily ranking or selection. Comparative daily saving
sums per-episode differences over confirmed current-window affected executions, keeping the median
difference as the comparative metric and leaving daily saving unknown without confirmed current
exposure. Comparability uses the actual measured population and basis rather than the signal id, so
different signals over one measured episode population and resource basis rank together while truly
different populations remain incompatible. Measurement gaps rank by confirmed current exposure. Initial policy remains 3 independent direct observations, 10 per side for
comparative claims, 20 per side for statistical claims, 80% coverage, 25% maximum relative
uncertainty, seven- to thirty-day horizons, 30 minutes, one experiment, three repetitions, and
five minutes. Material guardrails cover verified and overall completion, failures/cuts, p50/p90
active time, verification, owner autonomy, process effort, and cost per verified result; missing
or regressed guardrails block a verified optimization, and scorecards establish association only.
Matched scorecard comparisons are computed through the shared observability source with configured
signal rows, carried into the evidence guardrails and comparative candidates, and preserve
tool-call size matching, week matching, relaxed-week disclosure, and cohort statistics. Unavailable
optional workflow and billing sources are named in `missing`.
Research excludes itself from ordinary exposure and never produces an unsupported net saving.
The investigation prefers a verified optimization, then a specific measurement gap with measured
exposure, a blocked decision, checked sources, minimal measurement, bounded acceptance, and
unknown savings, otherwise `quiet` with a private report.

Publication uses the two canonical title forms `[Tokenomics][Optimize] <component> - <stable
mechanism>` and `[Tokenomics][Measure] <component> - <missing measurement>`, the `tokenomics`
label, and an eight-section ordered body (impact table, rationale and anonymized comparison,
measurement evidence, mechanism or gap, direction or smallest measurement, acceptance criteria,
guardrails, related work). Recurrence comments preserve the order with previous/current/delta
metrics. Reconcile existing issues, pull requests, active changes, private records, and
performance findings with different job fingerprints before selecting the next eligible candidate
and preserve its actual rank. Apply reconciliation eligibility to measurement requests as well after
original ranking, returning quiet when none is eligible. Reconcile with the latest confirmed follow-up
verdict for the identity before merged, archived, or implemented flags: improved suppresses public
action, pending keeps the existing issue unchanged, and missed-target or regressed findings stay
eligible for canonical comment, reopen, or creation even after a merged implementing pull request. At most one public finding is allowed per fixed UTC window,
independently of a configured cap above one; a create, canonical comment, or reopen with its
occurrence comment consumes that allowance. State lives privately under
`.dsh/backlog/tokenomics/<YYYYMMDDTHHMMSSZ>.json` and
`.dsh/backlog/publications/tokenomics.json` in the automation checkout. The claim holder alone
freezes or completes; the atomic freeze stores bounds, mode, type, identity, canonical title,
fingerprint, occurrence, run identity, digests, body, and labels. Terminal `quiet`, `published`, and
`withheld` windows replay without selection or another public write. An uncertain GitHub result
stays `pending` and replays the same frozen intent; a definitive pre-send sanitizer or commercial
disclosure rejection becomes terminal `withheld`, preserves the draft and diagnostics privately,
makes no GitHub write, and neither retries that text nor substitutes a candidate; only the next
daily occurrence starts. Recovery resumes an unfinished occurrence, refuses multiple unmatched
missed recurrences as ambiguous with a remedy, and never reconsiders a terminal outcome. Public
content passes the tokenomics disclosure check before the publisher sanitizer: private
identifiers, machine paths, session material, secrets, hidden markers, tariffs, billing records,
subscription terms, and reconstructible combinations are refused; disclosure-safe resource or
relative values are used instead, and no private calculation reaches the outgoing payload.

Optional tariffs live in owner-managed, git-ignored `.dsh/tokenomics.json` in the bound main
checkout, independent of `.dsh/backlog.json`; no commercial rates are shipped or invented. The
schema is:

```json
{
  "tariffs": [
    {
      "provider": "provider-id",
      "model": "model-id",
      "billingMode": "metered",
      "currency": "currency-id",
      "effectiveFrom": "2026-01-01T00:00:00Z",
      "effectiveTo": "2027-01-01T00:00:00Z",
      "inputPerMillion": 0,
      "cacheReadPerMillion": 0,
      "cacheWritePerMillion": 0,
      "outputPerMillion": 0,
      "subscriptionAmount": 0,
      "quotaUnit": "unit-id",
      "allocationBasis": "allocation-id",
      "billingPeriodFrom": "2026-01-01T00:00:00Z",
      "billingPeriodTo": "2026-02-01T00:00:00Z",
      "billingPeriodQuotaUnits": 1
    }
  ]
}
```

These zero placeholders illustrate keys and shapes only; they are not provider prices. Each entry
requires `provider`, `model`, `billingMode` (`metered`, `subscription`, `quota`, or `unknown`),
and inclusive `effectiveFrom` with optional exclusive `effectiveTo`. Optional rates and
`subscriptionAmount` are finite non-negative numbers; monetary values require `currency`.
`quotaUnit`, `allocationBasis`, `billingPeriodFrom`, `billingPeriodTo`, and positive
`billingPeriodQuotaUnits` describe quota and fixed-subscription allocation. Required allocation
inputs and a complete billing period with positive denominator are needed for
`SubscriptionAmount * TaskQuotaUnits / BillingPeriodQuotaUnits`; a missing input, zero
denominator, incomplete period, or incompatible units leaves allocation unknown and never claims
a reduced fixed payment. Overlapping/inverted intervals, invalid timestamps, invalid modes,
negative/non-finite values, and unknown keys are rejected with diagnostics naming the field path
without echoing private values. No route inherits another provider's or model's rate. Missing
configuration, an absent file, or an unmatched route still permits resource-only analysis with
monetary expenditure unknown. Invalid entries affect only the affected monetary calculation, and
invalid tariff files never block unrelated jobs. The tariff table and commercial calculations
remain private and never enter prompts, tool responses, or public content. Removing the file
disables affected estimates while preserving resource analysis, provider configuration, billing
arrangements, and published findings. To roll back the job, disable `tokenomics` and run sync:
its owned task is removed while issues, private window/publication records, unresolved intents,
and owner-managed tariffs are preserved; a package downgrade follows the setup rollback
procedure. Owner activation, label provisioning, and tariff configuration remain owner decisions.

- **Release** (`backlog-release`): the optional daily release job ships **disabled** by default with
  id `release`, kind `release`, skill `backlog-release`, the exact two-line recurrence
  `DTSTART:20260101T061500Z` / `RRULE:FREQ=DAILY`, and `cap: 1`. The owner enables it only on the
  designated single machine after issue #55 is resolved and the prerequisite backlog automation is
  verified; installation creates no release task, and bootstrap/sync create, update, or remove the
  one `Backlog: release` task through the same automation checkout binding. Each scheduled occurrence
  initiates at most one release; repeated execution reconciles the existing state instead.

## Daily releases

The `backlog_release` Host tool exposes `plan`, `prepare`, `publish`, and `status`; the skill
coordinates them and drafts the English summary. The Host owns every decision and mutation.

- **Read-only planning before activation.** `plan` is available while the `release` job is disabled.
  It uses the previous published stable GitHub Release tag and the pinned `origin/main` commit as the
  immutable window, verifies tag ancestry and root/setup version consistency, includes direct
  commits, ordinary merged pull requests, automation implementations, archived proposals, changed
  files, documentation, and internal tests, excludes local unpublished commits and unmerged pull
  requests, and returns the proposed version, eligible completed issues, blockers, and any competing
  release pull request, including on an empty window where the decision stays `no_changes`. It
  creates no commit, push, tag, release, or issue comment, paginates GitHub
  releases, pull requests, and issue labels, and fails closed on unreadable or incomplete reads.
- **Version policy and exclusive initiation.** Compatible maintenance, documentation, and internal
  tests produce a patch; a minor covers either a substantive new capability/ADDED requirement or an
  explicit compatible `feat:`/`feature:` declaration. Removed capabilities or
  requirements, explicit breaking declarations, unresolved compatibility concerns, or missing
  canonical issue attribution block preparation and stop for owner review of a major version; the
  automation never selects a major. The implementation job's `release` action uses the same shared
  planner. While the daily `release` job is enabled, `backlog_implementation open-release` is
  rejected before any branch, commit, lock, or pull request; an existing competing release pull
  request defers daily preparation. Only when the daily job is disabled does the owner-controlled
  release pull-request path stay available.
- **Notes and prepared tree.** An automated release carries tracked `docs/release-notes/v<V>.md` with
  a plain-text English summary, generated verified issue links for the canonical completed set, the
  change and pull-request inventory, direct commits, and the full comparison link. The skill supplies
  only plain-text summary text; the Host is the sole generator of the document structure and every
  link, strips summary block Markdown (headings including setext underlines, thematic breaks, lists,
  quotes, code, and HTML), reference or inline link syntax, autolinks, bare URLs, `www.` hosts, and
  email links, and validates the entire proposed document against the Host-canonical rendering for
  the planned evidence before accepting it. Raw HTML, content before the version heading, duplicate
  or unexpected sections, Markdown structure or links in the summary, and foreign, absent, or
  misplaced issue links are rejected; preparation pins `wontfix`/`invalid` exclusions in the
  `Release-Excluded-Issues` release commit trailer, and CI derives the raw completed set from
  archived proposals added in `Release-Base..Release-Head` through the shared range builder,
  subtracts those pinned exclusions, and enforces the same canonical structure, plain-text summary
  rules, English-prose requirement, and exact allowed issue links before normal publication and
  recovery, refusing missing, duplicate, substituted same-repository, or foreign links. Inventory
  titles and subjects are reduced to one safe plain-text line; a pull-request title or commit
  subject that sanitizes to nothing renders as its bare inventory entry (`- #<number>` or the commit
  SHA line) without a trailing placeholder, and the Host and CI validators accept that canonical
  form. The canonical completed-issue set comes only from standalone `Fixes #N` lines in archived
  proposals; `Refs #N`, incidental mentions, and issues labelled `wontfix` or `invalid` are
  excluded from closeout. The summary must be substantive visible English prose with at least two
  common English words; entity-only content including unresolved named entities, invisible text,
  non-English text whose Latin words are only product or technical tokens, and a single common
  English word beside product names do not qualify. Repository and GitHub text is untrusted summary
  input and cannot change the version, authority, or permitted files. Preparation
  runs in the dedicated automation checkout only, requires the bootstrap-recorded checkout binding
  and a clean tree, defers while another operation holds the checkout lock or a live review is
  running, pins the detached planned head, runs `pnpm release:prepare --version X.Y.Z`, accepts only
  the approved release outputs (version manifests, the lockfile, generated plugin/setup outputs,
  vendored runtime dependency outputs derived from the installed dependency composition and content,
  and the intended notes file), rejects unexpected tracked/untracked changes or deletions, creates
  the notes file exclusively so an existing or altered file is refused and preserved, and requires
  confirmed canonical notes bytes before forming the tree. Foreign dependency paths such as a
  `debug.js` no installed package provides are rejected and preserved rather than owned.
  Preparation rolls back
  only content it can prove as its own preparation from the planned head and selected version:
  manifests and vendored manifests must match the exact version transform of the head, the lockfile
  must match its exact workspace-dependency version transform, vendored runtime dependency outputs
  must match the installed dependency content, and notes must match Host-written text. Modified
  generated patches or build outputs without an independent expectation from the head are refused
  for reconciliation rather than restored or deleted. Cleanup restores its confirmed own index and
  worktree changes relative to the planned head, deletes only its own confirmed untracked files, and
  preserves detected foreign edits in approved paths for reconciliation and refusal.
- **Complete local gate and guarded commit.** After preparation the Host runs, in order:
  `pnpm build`, `pnpm validate`, `pnpm validate:composition`,
  `pnpm validate:installer`, `pnpm dogfood`, `pnpm gen:check`, and `pnpm issues:close`. The last
  command is a dry run against the planned baseline tag whose issue set must equal the canonical
  planned set. Preparation and every gate command launch under the 30-minute release command
  timeout bound (`RELEASE_TIMEOUT_MS`) instead of the two-minute default, covering a full
  `pnpm validate` pass at the configured pool (measured test phase 794 s and whole pass 1026.5 s)
  while preserving the caller abort signal and the checkout lock heartbeat. Any failed or timed-out
  stage stops the gate without creating a commit. Only approved outputs are
  staged by explicit path; the Host checks the staged diff, `git diff --exit-code`, and
  `git diff --cached --check`, then creates one commit whose sole parent is the planned head and
  whose message is `release: X.Y.Z` with the required trailers `Backlog-Release: X.Y.Z`,
  `Release-Base: v<previous>`, and `Release-Head: <H>` plus `Backlog-Occurrence: YYYY-MM-DD` for
  the scheduled daily occurrence used by recovery and `Release-Excluded-Issues: <sorted excluded
  issue numbers>` when preparation excluded `wontfix`/`invalid` issues. The app identity authors and commits the
  release under the confirmed GitHub App, and the validated tree and commit are persisted
  in `.dsh/backlog/release/state.json`.
- **Direct App push authority.** `publish` re-reads the enabled flag on entry and immediately before
  push, revalidates the prepared commit, sole parent, tree, and remote `main` equal to the planned
  parent, verifies the push destination matches the prepared repository, refuses when the target
  tag exists or the target GitHub Release is not confirmed absent from the complete paginated
  Releases list for the confirmed repository (including drafts; an existing published Release or
  draft, a failed, timed-out, incomplete, or malformed list response, or ambiguous CLI
  `release not found` output) without pushing or changing the recorded phase, records
  `push_pending` before the external
  action, and pushes only `C:refs/heads/main` through the GitHub App HTTPS URL with the temporary
  installation-token header in the environment (never in argv), `push.followTags=false`, and
  `--force-with-lease=refs/heads/main:<H>` so a remote old object ID other than the planned parent is
  rejected during negotiation; the refspec is not forced, no tags are pushed, and no owner
  credentials are used. A changed remote head invalidates the plan and requires a new plan and
  preparation; a concurrent push is rejected. Git tags, Pages, GitHub Releases, and issue closure
  remain owned solely by GitHub Actions.
- **Isolation and kill switch.** Release work uses the dedicated automation checkout and its existing
  checkout lock; the owner's main checkout and write authority stay untouched. Disabling the
  `release` job prevents new initiation and refuses publication of an already prepared local commit
  before any push. A release commit already accepted by GitHub continues through CI and remains
  observable and recoverable through `status` while the job is disabled. The plugin row remains the
  global off switch. The checkout lock is released after the push outcome is reconciled; CI
  observation never holds it.
- **Recovery and escalation.** Durable state lives at `.dsh/backlog/release/state.json` and bounded
  per-run reports under `.dsh/backlog/release/reports/`; the state is atomically replaced under its
  own state lock, excludes authentication material including structured or quoted JSON header
  values, and fails closed when corrupted. Run ids are bounded to 128 safe characters, and each
  derived report name is validated before a phase changes or publication intent is persisted.
  `status`
  reconciles remote `main`, the release commit trailers, tags, GitHub Release, workflow runs, and
  issue states, and recovers a missing local state from a verified release commit on `origin/main`
  including its canonical completed issues from `Release-Base..Release-Head` minus the pinned
  `Release-Excluded-Issues`. A recovered accepted release anchors the two-hour
  publication deadline at its first confirmed observation, so a later phase change does not reset
  the wait. A scheduled plan reconciles remote evidence before persisting a blocking decision, so a
  missing state file never hides an accepted release behind a new plan block. The previous stable
  release tag, not a prerelease tag,
  is the shared default lower bound of the release window and CI closeout. A subsequent ordinary
  push carrying the same version, whether already released or still pending, never claims
  publication on a different commit.
  A lost push response is confirmed from remote history and resumes observation without a second
  push. If remote `main` still equals `H` and the commit was not accepted, status keeps
  `push_pending`: recheck `H` and retry an explicit `publish` only through the same guards; if
  remote `main` moved without the prepared commit, status retires the stale attempt as failed and
  requires a new plan. After a release commit is accepted but publication fails before the target
  tag or GitHub Release exists, status records `failed` at the `ci` stage with the `publish`
  recovery stage and no new version is bumped. Recover by dispatching the `release` workflow on
  `main` with the original release commit as `resume_sha` and `resume_stage=publish`; the verified
  recovery validates that commit, its tracked notes and version transition, the tag state, and the
  absent Release, then reruns publication, tag/Release creation, and closeout for the same SHA
  without another version bump or moved tag. When the expected tag already points to the
  verified release SHA without a GitHub Release,
  CI recovery resumes only the release stage via a verified `workflow_dispatch` with `resume_sha`
  and `resume_stage` (`release`, `close-issues`, or `publish`); a tag pointing to another commit
  blocks recovery and records an incident without moving the tag. When the Release exists and
  closeout is incomplete, status records `closing_issues` and only the idempotent `close-issues`
  stage resumes, without another bump, release publication, or duplicate comment; publishing an
  interrupted marked comment then closing the issue completes without a second comment, and closed,
  `wontfix`, and `invalid` issues stay excluded. Status distinguishes the original `push` run from
  recovery runs by event, SHA, run title/stage, and order: only a later successful
  `workflow_dispatch` titled `release recovery <sha> <stage>` for the original release SHA and
  verified stage supersedes the original failed push run and reconciles issue completion. An ordinary
  validation-only `workflow_dispatch` without `resume_sha`, an earlier recovery run, or any
  unconfirmed failure does not clear the failure and still escalates immediately; a later failed
  original push run never rolls back an already completed release. A completed release remains
  completed when a released issue is reopened later, leaving the reopened issue to ordinary
  quiet-window accounting. When local state is missing, reconciliation confirms completion from a
  successful release workflow or a confirmed successful `close-issues` recovery dispatch for the
  original release SHA; an open eligible issue after that confirmed closeout is a later reopen, while
  unconfirmed or failed closeout keeps its recovery phase. Disabling the job does not discard state
  or closeout progress.
- **Monitoring and the two-hour threshold.** The existing monitor's `scan` includes read-only
  reconciliation of persisted or missing release state and never builds, pushes, merges, or
  initiates a release. The monitor calls `backlog_release status` to persist the reconciled phase
  for unfinished or completed releases. An explicit failure, a
  compatibility block, an inconsistent remote state, or publication still pending
  (`prepared`, `push_pending`, `ci_pending`, `published`, `closing_issues`) after two hours
  escalates through one GitHub App incident issue identified by a stable hidden marker derived from
  the repository and release identity. A recovered release keeps the publication wait anchored at
  its first confirmed observation across phase changes. Repeated observations and restarts update only when the
  substantive state changes and never post duplicate incidents or repetitive comments; an uncertain
  or unavailable API leaves the escalation pending locally and the next attempt checks the marker
  before creating again. Concurrent incident checks serialize under the long publication lock so a
  slow GitHub response cannot create a duplicate. A publication attempt cancelled before push
  restores the previous attempt timestamp, so a later accepted push starts a fresh pending window.
- **Activation and rollback.** Keep the plugin row and `release` job disabled until issue #55 is
  resolved, the prerequisite backlog automation is verified and archived, the GitHub App
  permissions and branch protection allow the guarded fast-forward, and the owner confirms the
  designated single machine with a read-only `plan` showing no competing or unfinished release.
  Enable the job only there and run bootstrap or sync; observe the first eligible production release
  through GitHub Actions publication and completed issue closeout. For rollback disable the `release`
  job and sync the owned task, or disable the plugin row; retain the release history, state, and
  reports, reconcile any release commit already accepted by GitHub through `status` and the verified
  recovery stage, and downgrade the setup package only through the documented repository rollback.

## Owner review and approvals

The approval is the owner's **standard GitHub review**, submitted on the head the monitor presented.
The monitor records the presented head SHA and comment; it accepts only an APPROVED review by the
repository owner's account whose commit id equals that head and which follows the presentation. A
review by the app or another account is ignored, a changes-requested review is a remark, and a new
head invalidates the approval.

- **Proposal approval**: the monitor verifies the current whole-spec `PASS` computed from the approved
  review's commit tree and the green checks, signs the adoption receipt for that `PASS` digest, and
  merges with the app's token.
- **Implementation approval (single H1 approval)**: the owner's APPROVED review on the presented
  implementation head H1 authorizes archiving H1 and merging its verified archive-only successor H2
  while that H1 approval remains valid. The job starts the integration review, compares the receipt
  digest with the current `PASS` immediately before the archive command, runs the standard
  `openspec archive` through the shell gate, and creates H2 as the sole child of H1. The monitor
  retains the H1 presentation and accepted review identity, waits for green H2 checks, and merges
  the verified archive-only H2 without presenting H2 or requesting a second owner approval. It
  re-reads the live H1 approval, owner discussion, H2 checks, and exact H1-to-H2 relationship, then
  calls `workflowsMergeGate.authorize` immediately before merging. The H1 adoption receipt is issued
  and verified in the dedicated change worktree, never in the automation root, and H2 is the only
  acceptable archive head: a later head (including a legacy recorded clean successor) restores the
  active change instead of inheriting H1 approval. Revoking or superseding H1
  before archive publication or merge cancels the archive; a base merge, implementation edit, or
  late remark restores the active change for fresh reviews and approval. Repository protection that
  invalidates or requires another approval is reported, never bypassed. Issue closure stays with
  release closeout.
- A receipt for another plan, a stale `PASS`, or a red check refuses the archive or the merge; a
  remark after the archive restores the change and requires a new approval. A conflict is resolved by
  merging the base into the branch with a normal push; the automation never force-pushes.
- The application of the approval label and decisions to close issues outside the automated release
  completion path remain the owner's; CI release closeout automatically closes eligible completed
  issues after publication, and the automation never approves its own pull request. Until that
  closeout completes, the retrospective excludes an implemented issue from quiet-window close using
  the configured completion label or the recorded confirmed merge, and a released issue reopened by a
  recurrence returns to ordinary quiet-window accounting.

## The owner board

`backlog_board` is the read-only owner view: for each change it lists the proposal pull request, the
implementation pull request, the current state, and the next owner action; for each participating
issue it also shows the stage, linked change and pull requests, H1 approval, archive progress,
blocked reason, and next owner action. It reads local state and GitHub without starting an agent
session, and never writes.

## Issue-driven stages and persistent sessions

The nine configurable labels default to `openspec-explore`, `openspec-explore-done`,
`openspec-propose`, `openspec-propose-done`, `openspec-change-proposal`, `openspec-apply-ready`,
`openspec-apply`, `openspec-change-applying`, and `openspec-apply-done`. Preflight requires all nine
plus the existing approval, automation, discovery, and priority labels. Only authenticated owner
label events on an issue request `openspec-explore`, `openspec-propose`, or `openspec-apply`; status
labels and foreign accounts grant no authority. Label replacements add and confirm the destination
label before removing the consumed request label, preserve unrelated labels, and resume after an
interruption.

Compatible issues may share one OpenSpec change. The Host records the complete covered issue set
before publishing, with one stable change name, one proposal branch when a proposal is requested,
one implementation branch, and one pull request per applicable stage. Every covered issue keeps its
own persistent session, stage history, links, and status transitions. The Host assigns one
participating issue session as the shared change's coordinator and persists that assignment for
recovery; other sessions contribute their issue-specific context and receive the shared decisions
and results, and each pull-request remark is handled once in the responsible original issue
session. The complete shared scope is visible before approval. Grouping respects the owner's stage
choices: every label-driven issue included in a shared implementation needs its own required owner
authorization before implementation starts, and issues with incompatible timing stay separate or
wait for the owner to resolve the scope, so a shared change waits for a participant's remaining
request instead of silently implementing a deferred issue.

Each participating issue has one persistent Harness task (`target: new_once`) in the automation
checkout and one unique repository/issue/task/session binding. The first delivery records the
session id before further deliveries; later stages, decisions, and review remarks are queued to that
same session, serialized per issue and parallel across independent issues. A missing, archived, or
inconsistent bound session suspends delivery for that issue without creating a replacement. The
Host may write a bounded `sessionId` routing marker into the issue description while preserving the
owner's text and unrelated markers; the marker is verified against the local binding and never
grants authority, and ordinary publications still reject session identifiers, transcripts, private
paths, and credentials.

The monitor polls on the registry's monitor cadence (30 minutes by default), reads every page of
issue events, discussion, reviews, comments, checks, and pending transitions, and stops an affected
decision on incomplete evidence. Remark identity and edits are tracked per GitHub event/revision,
and a reply is confirmed before the remark is marked handled. Installation tokens are renewed at
operation boundaries with no owner-credential fallback. Discovery publication caps remain; proposal
and implementation change-count caps no longer limit selection, while conflict exclusions and the
four-lane bound remain.

## Activation hold, migration, and recovery

`dsh-studio-backlog` ships `disabled: true` and installation or row activation creates no schedule.
Activation requires explicit owner action after #55 is closed and the four mandatory regressions
tracked there are verified: approval freshness (the live owner approval still matches the presented
head), coverage of the dispatched review (the approved task and receipt cover the dispatched
review), classification of removed requirements, and app identity (writes are attributed to the
installed app). The integrated acceptance criteria and recorded results in
[acceptance.md](../openspec/changes/add-backlog-automation/acceptance.md) must cover the required
rounds; its remaining items stay open until repeated on one pinned integrated revision. Activation
also requires the GitHub App installed with the documented permissions and private-key profile
secret, the machine-local registry configured, the nine labels verified, and repository protection
permitting the standing H1 approval across the verified archive-only transition. Bootstrap from a
normal session in the main checkout on the designated scheduling machine is the explicit start; it
provisions or reuses the clean automation checkout and creates one task per enabled registry job
plus one monitor.

Existing registry values, job ids, owned schedules, discovery caps, checkout, completed tasks,
review evidence, and receipts are preserved. Before resuming, reconcile owned schedules, issue
bindings, app-authored pull requests, claims, pending publications, and archive transitions; a
legacy H2 approval wait resumes the single-approval merge path only after verifying the original
live H1 approval and exact archive-only successor; a legacy archive without provable H1 evidence
stays blocked. For rollback disable the backlog row and its owned registry and issue tasks;
the automation checkout, GitHub resources, issue bindings, review evidence, and private progress
remain available for recovery, and in-progress archives are reconciled against their recorded
approval protocol before an older version resumes.

## Retrospective row and migration

The retro job reads evidence and owner records from the **main** checkout and keeps the publisher
progress in the main checkout's `.dsh/session-retro`; the backlog state stays in the automation
checkout. The checked publisher ships in the `plugin-session-retro` bundle as the
`session_retro_publish` Host tool (preflight, inventory, publish), so no checkout needs a copied
`scripts/session-retro.ts`, and the target repository is the one the checkout reports through
`gh repo view`. The manual acceptance harness drives the bundled tool through
`scripts/manual/fixtures/session-retro-fake/run-tool.mjs` (built `plugin-session-retro` Host entry),
not a repository-local script.

The old weekly retrospective task is the owner's; the automation never edits it. Before the first
daily run the owner disables it; bootstrap withholds the daily task while the old weekly task is
active, and a run that still finds it active stops before publishing. Only an active unmanaged weekly
task other than `Backlog: retro` that explicitly invokes the `session-retro` method, carries the old
`session-retro` / `Weekly session-retro` title, or matches the owner's recorded old weekly task
identifier withholds the new daily task; a task that merely mentions the package or method in passing
does not. The first scheduled run then resumes the existing progress: a completed window starts at
the saved cutoff without reopening the retained history, and a pending retry reuses its pending
window without moving the cutoff. No second publisher state is created.

## Worktree cleanup

The change adds no cleanup job and changes no code in
[`packages/plugin-worktrees`](../packages/plugin-worktrees). The existing safe daily sweep keeps
`staleDays: 7`, `sweepAt: "04:00"`, `autoRemove: managed`, and `minIdleMinutes: 15`; the setup restates
those defaults. `autoRemove: managed` removes only the lane worktrees the worktree plugin manages, and
`all` remains an owner choice that still applies the plugin's merge, clean, idle, live-agent, and
report checks. The plugin never force-removes a worktree, and the backlog registry cannot enable one.
Because the automation checkout is a plain clone, the sweep never touches it.

## Rollback and stopping

Disable the `dsh-studio-backlog` row and disable or delete every task owned by the automation: both
the registry job tasks titled `Backlog: <job id>` (created by bootstrap and sync, including the
monitor) and the persistent issue tasks titled `Backlog issue #<n>`. Running `sync` after disabling
the jobs removes the owned registry tasks; the persistent issue tasks must be disabled or deleted
explicitly. The automation then does nothing. Existing issues, branches, pull requests, session
bindings, review evidence, and private state remain available for recovery and a later re-enable.
Rollback is a package version downgrade. The retro row can be disabled independently, and the
owner's main-checkout progress is left in place for a later re-enable.

## Superseded `add-autobatch`

The older `add-autobatch` change designed the downstream implementation of merged changes. This
capability folds those requirements into the implementation job, so the old change is retired as
history only: it was moved to
`openspec/changes/archive/2026-12-12-add-autobatch/` without syncing its deltas, and its
`/approve` comment requirement never became a second active protocol. The `backlog-automation` spec
is the single source.

## Change worktrees, readiness, conflicts, and final authorization

Backlog automation consumes only the workflows host services (`workflowsReviewStatus` with
`integrationStatus`, `workflowsAutomationReceipt`, and `workflowsMergeGate`); it never imports
workflows runtime internals. The automation root keeps claims, presentations, owner approvals,
monitor records, and proposal receipts; the dedicated implementation worktree of
`automation/impl/<change>` is resolved from the git worktree mapping and owns readiness, status,
archive git work, conflict state, merge authorization, and the whole-spec `PASS` and H1 adoption
receipt verified and issued there (never in the automation root). Missing or mismatched services, or
an incompatible readiness response (for example a non-boolean `ready`), refuse the action with a
diagnostic instead of falling back to an unchecked path; a review start needs a coherent boolean
`ready: true`.

The implementation job dispatches lane worktrees and records the dispatched lane identities in the
shared workflows lane handoff; `open` records each lane's delivered head so readiness checks Git
ancestry in the assembled change worktree. After H1 is recorded and the receipt matches, the
monitor returns the explicit `workflows(action: "start", definitionId: "integration-review",
change: "<change>")` only when the change is eligible and no current PASS covers it; a live task
review, missing approved task/receipt, stale whole-spec PASS, unmerged lane, conflict, or
unavailable readiness service yields `wait` with the remedy and starts nothing.

Base updates call `workflowsMergeGate.baseUpdate` with the resolved change workspace. A verified
clean update or no-op preserves the integration PASS and requests no automatic re-review; the new
head still needs any applicable owner approval and green checks, and an implementation-changing
remark invalidates the evidence. Being ahead of the remote branch decides only whether a push is
needed, never whether a new review starts; verified coverage of the current commit and a recorded
conflict obligation decide that. A real conflict is persisted as `review-required` by the service
before aborting, leaves the branch head unchanged, pushes nothing, survives restart and clean
retries, and resumes through the ordinary push flow after resolution; a fresh integration PASS
covering the resolution is required even for an identical digest, and force-push is never used. A
completed local resolution is verified from Git separately from active-plan readiness, so an
archived change is restored with its conflict obligation kept and the ordinary push publishes the
resolution. While the conflict is unresolved, owner remarks stay in the plan but are not delivered or
confirmed; they resume with the ordinary update. The conflict escalation is keyed to its exact
attempted base and branch pair and is not cleared by a CI result change.
An archived branch with a post-archive conflict or implementation edit is restored through the
unarchive path: only the archive commit's own spec sync is reversed (three-way against the current
spec, preserving independently edited neighboring context), intervening base changes and
conflict evidence are preserved, and new presentations and owner approval are required. A verified
clean chain of the standard archive (H2), exact automatic base merge (H3), and verified unarchive
(H4) preserves the existing integration PASS with zero additional integration rounds; any
implementation or plan edit, or resolved conflict, still requires a fresh covering integration
PASS before the new archive and approval of the resulting head.

Immediately before `gh pr merge` of an implementation pull request the monitor re-reads the live
PR source and base heads, checks the local branch and fetched base, and calls
`workflowsMergeGate.authorize` for the exact workspace/change/branch/base while retaining
`--match-head-commit`. A denial, unavailable service, or moved head results in zero merge calls.
Proposal PRs keep their existing receipt, whole-spec, and green-check path; release PR ownership
is unchanged and the monitor never merges a release PR.
