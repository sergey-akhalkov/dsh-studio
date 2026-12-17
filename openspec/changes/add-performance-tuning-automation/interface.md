# Interface contract

mockup: none

No user interface is added: the job's public surface is a GitHub issue and its graph is the existing
backlog tool surface. Every command below is a CLI or a Host tool that already exists unless this change
extends it.

## Scheduled task

- Task title: `Backlog: performance-tuning`.
- Delivery: `target: new`, `create.cwd` = the automation checkout; rrule from `.dsh/backlog.json`.
- Prompt shape: `Run the "backlog-performance-tuning" skill in this checkout for the backlog job
  "performance-tuning". …` plus the private task marker and the evidence root, as the retro job already
  receives its main-checkout root.
- Enabled: `false` by default in the registry defaults; the setup installs no task.

## Registry keys

```json
{
  "jobs": [
    {
      "id": "performance-tuning",
      "kind": "discovery",
      "skill": "backlog-performance-tuning",
      "enabled": false,
      "rrule": "DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY",
      "cap": 1
    }
  ]
}
```

An unknown key, an unknown kind, an invalid rrule, or a cap outside 1-100 fails with the exact key, as the
loader already does. `labels` stays unchanged: the finding passes `performance-optimization` as a draft
label, so no `LabelMap` key is added.

## Host tool: performance evidence

- Name: `performance_evidence` (read-only, no write path, no state mutation).
- Input: `window: "current" | "previous" | "recent" | "historical"`, `root` (the main project checkout),
  optional `exclude` session ids (the job's own sessions).
- Output: `{ window: { from, to, label }, mode: "confirmed" | "estimated" | "insufficient", candidates:
  [...], sources: [...], coverage: {...}, missing: [...] }` where each candidate carries its stable id,
  type (`optimization` | `measurement-gap`), component, occurrences, independent samples, affected tasks,
  distributions (`p50`, `p90`, `p95` or `unknown`), measured excess, baseline and its source, the three
  impacts or `unknown`, native `unit`, evidence quality, cause confidence, suspicion of shared root
  cause, and the evidence reference for every value. Only `unit: "ms"` enters latency ranking; tokens
  and tool calls remain separate `impact.resources` observations with unknown optimized savings.
- Production sources: session evidence from the bound main project, paired workflow phase spans,
  Workflow review records with the matching run step's `requestedAt`/`verdictAt`/`settledAt` phases
  (publication time alone leaves completion unknown), and recorded local Vitest JSON timings; absent
  producers stay `unavailable` and empty distributions/incomplete percentile samples are named in
  `missing`. Research exclusions (all window-claim attempt sessions/history, current caller, and
  descendants) apply to every source. Raw repeated durations may record only measurable excess over
  the fastest attained comparable run (at most a measured/signal candidate); they never become
  verified without dependencies, mechanism evidence, critical-path impact and verification. Missing
  baseline stays a private signal until D8 conditions are demonstrated (substantial cost, concrete
  blocked decision, no equivalent source, bounded acceptance); insubstantial observations such as a
  single 1ms sample produce no gap and select nothing. Marker/window extraction uses the real
  ToolRunContext SessionEvent `user/message` and `session.header.createdAt` contract.
- Failure shapes: a missing or unreadable root, an unsupported window, or a source that cannot be read
  returns `ok: false` with the reason and a path-free remedy line; partial reads return `ok: true`
  with coverage limitations; the tool never invents a value and never returns zero for an absent
  sample.
- Bounds: one bundle per call; the compact JSON used for the size check is exactly the serialized
  response text, and diagnostics are shortened/reduced when the cap cannot fit them. The bundle
  carries counts rather than event dumps.

## Host tool: performance window

- Name: `performance_window` (bound to the enabled performance job). Actions: `claim`, `freeze`,
  `complete`, `recover`, `read`.
- States: `claimed -> pending (frozen) -> published`, `claimed -> quiet`, and `pending -> rejected`.
  `freeze` atomically records the window bounds (`from`/`to`/`label`), mode, finding type, stable id,
  canonical trimmed title, fingerprint, occurrence bound to the window key, logical run identity,
  publication intent (`create`/`comment`/`reopen`), body/metadata digests, and the verified safe body
  and draft labels so a fresh session can replay using only private state; it is idempotent for the
  same digest and refuses a different one, a trailing-space title, missing/invalid digests, or
  unpublishable/owner-conflicting labels while keeping `claimed`. `complete(published)` is owner-only
  from `pending` after a confirmed publisher result; `quiet` is only `claimed -> quiet`. A sanitizer
  refusal before any external write moves `pending -> rejected`, keeps the frozen selection and
  rejection reason, and advances the recurrence cursor without publishing. Rejection matching uses the
  verified pending selection's occurrence and logical run id, while the publisher keeps the Host
  session id as the shared cap run; a failed rejection write is reported instead of silently leaving
  pending. Research sessions of every claim attempt are retained in `researchSessions` across lease
  handoff and completion. Each window stores the recurrence grid that owned it (`schedule`), so a
  DTSTART or INTERVAL change keeps old completed windows valid history and recovery follows the
  active grid after the newest legacy boundary (including DAILY/INTERVAL=2/DAILY cycles). A live
  attempt belongs to its claiming session even when two sessions share a run id; expired leases may
  hand off. Freeze rejects label values with comma/quote, owner conflicts, and reserved publisher
  markers while leaving the window claimed.
- `recover` refuses while a claimed or pending window exists or on ambiguity, and atomically writes
  `discarded` cursor marks for missed instants strictly between the last active-grid completed or
  discarded boundary and the latest occurred recurrence without touching `published`, `quiet`,
  `rejected`, or `discarded` records. Published/quiet/rejected journals advance normally; pending is
  a separate refusal. Records from a previous schedule grid (old DTSTART or INTERVAL) remain valid
  history. One parser at registry load accepts only one UTC `DTSTART:...Z` plus
  `FREQ=DAILY[;INTERVAL=N]` with a single positive INTERVAL; non-UTC DTSTART, duplicate parameters
  and unsupported RRULEs are refused before any registry copy or schedule create/update, preserving
  the old configuration. `discarded` moves only the cursor and publishes nothing. `read` never writes.

## Host tool: publication record

- The existing `backlog_publish(job: "performance-tuning", title, body, labels: ["performance-optimization"],
  occurrence, runId)` performs every public write; the job never calls `gh issue` directly. Before any
  token or GitHub call the Host checks that a matching frozen intent exists for `performance-tuning`.
- A repeated run reuses the frozen record and publishes nothing a second time for the same window. One
  occurrence comment is added only for a new unconfirmed occurrence; a confirmed or reconciled occurrence
  adds no comment.
- Failure shapes: a sanitizer rejection publishes nothing, keeps the associated frozen selection, and
  records the terminal `rejected` window state/reason; a GitHub failure leaves the record `pending`
  and the next run retries the same candidate instead of choosing another. The required draft label
  must be the exact lower-case `performance-optimization`; its case-insensitive conflict with
  `labels.approval`, `labels.explore`, `labels.propose`, or `labels.apply`, and any draft carrying one
  of those owner labels, is refused before any token or GitHub call. A frozen publication stores the
  exact body and labels with the digests so a fresh session replays the stored draft rather than
  re-formatting it. Publisher presence checks distinguish a confirmed foreign author from incomplete
  author data; an unlabelled marker with unknown author stops preserving pending and never duplicates
  the create. Reconciliation confirms missing interval/acceptance fields from issue/PR body text;
  active changes and private records require explicit confirmed links and criteria, full coverage is
  checked before partial remainders regardless of order, and a noncanonical app-authored equivalent
  issue is private coverage rather than a comment target so selection moves to the next candidate.
  Selected remainders expose their mechanism and acceptance. Equivalent numeric follow-up minima
  (`≥5`, `>=5`, `5+`, `samples >= 5`, `5 or more independent observations`, `minimum 3 observations`,
  word numbers, reversed phrasing) all apply and the largest wins.

## Private state and report

- State: the automation checkout's `.dsh/backlog/` (window records, selected finding, outcome), git-ignored.
- Report: the full candidate register, every factor value with its evidence reference, rejected
  candidates and reasons, the coverage statement, and the missing-measurement list stay in the private run
  report; only the winner, its evidence, and a short anonymous comparison reach the issue.

## Public issue shape

Title forms:

- `[Performance][Optimize] <component> - <stable mechanism>`
- `[Performance][Measure] <component> - <the missing measurement>`

The single separator is ASCII space-hyphen-space (` - `), identical to the publisher canonical
title and freeze validation. Both documented examples (`Workflows - eliminate repeated history
verification`, `Workflows - measure review request-to-admission latency`) pass freeze unchanged.

Body sections, in order: expected daily impact table (owner, engineering, compute, ranks, evidence and
cause confidence), why this bottleneck was selected with the anonymous candidate table, evidence
(window, samples, coverage, baseline and its source, the formula with substituted values), root cause and
reproduction, optimization direction or required measurement, acceptance criteria, guardrails, related
work (issues and active changes).

A recurrence comment carries the previous and current metrics, the delta, and the affected-task change,
in the same section order.

## Round-four/five interface additions

- `performance_evidence` input adds optional `confirmations: InvestigationConfirmation[]`, keyed by measured
  `candidateId`; fields `baseline`, `baselineSamples`, `claim`, `ownerWaits`, `taskGraphs`, `factors`,
  `verification`, `coverage`, `tasks`, `interval`, `acceptance`, `resources`, `gap`. Evidence factors and
  observations are merged before `candidateOf`; unknown ids produce a private missing diagnostic. Optional
  `D8` gap confirmation requires explicit `blockedDecision`, `missingMeasurement`, non-blank
  `checkedSources`/`acceptance`; exposure is derived from measured duration sum. Shared export
  `SUBSTANTIVE_GAP_MS = 300000` is the single floor for raw and ready gaps.
- Each `OwnerWait` carries optional `taskId` naming an `EngineeringTask` in `taskGraphs`. Before owner-wait
  intervals are unioned, its recoverable bounds are capped by that task's proven `taskRecoverableMs` for the
  candidate; a missing or unmatched `taskId` contributes no owner saving and adds an unknown marker.
- `performance_evidence` evidence sources: review records resolve runs by runId; Vitest reports expose
  optional `sessionId`/`dshSessionId`/`session` and `runId`; session hierarchy errors mark workflow/review
  sources unavailable with no observations, never silently unexcluded.
- `performance_window` freeze: canonical title structure validation (letter-bearing component and mechanism,
  no date-only parts, canonical spacing); label set equality for idempotent freeze, stored label order for
  publication; each external publisher write rechecks owner/lease/caller session/logical runId through
  `performancePublishGuard`/`performanceOperationGuard`. `PublishToolDeps`/`PublishInput` optionally accept
  a deterministic `now` clock seam; `draftLabels` restores frozen labels.
- Reconciliation/publication: full coverage from PRs/private/active changes precedes partial remainders and
  remainders re-reconcile against existing issues/work; PR same-fingerprint criteria conflicts covered/none;
  numeric/token boundaries; equal significant mechanism tokens; app login forms via `isAppLogin`; pending
  create notes are retained per entry when app title matches without marker; publisher preserves pending
  comments with incomplete author data.

## Round-six interface additions

- `PublishInput.guardNow` is a `() => number` clock function (not a number); `authorizeWrite` evaluates it
  for every operation, and `PublishToolDeps.now` supplies the same function to the tool guard.
- `InvestigationConfirmation` interval/acceptance merge into the candidate, retaining the confirmation's
  values with explicit conflict unknowns/gates; confirmation owner waits are clipped to the window; confirmation gap
  exposure/known-duration numbers are discarded (0) and replaced only by the measured duration sum when
  present. A dependency-unsupported/zero-engineering impact gates optimization as
  `critical-path-unproven`; `impact.unknown` carries interval-conflict/acceptance-conflict and gate
  `criteria-conflict`. Current-window confirmed baselines count direct repeats from the seven-day source.
- `performance_evidence` registered tool passes expanded research exclusions to Vitest test measurements;
  unknown-origin reports stay skipped when exclusions exist. Freeze rejects date/version/percent/rate/#rank
  tokens in either title part; documented canonical examples use the publisher's ASCII ` - ` separator and
  pass freeze unchanged. Decimal-aware token boundaries compare criteria; remainder reconciliation updates
  gap missingMeasurement/acceptance; minimum parsing admits alphanumeric modifiers E2E/p95 but not
  standalone numerals.

## Section3 follow-through interface notes

- `withoutAbsentMarker` and the unlabelled current-pending guard preserve a pending create whose stored
  title matches an app or unknown author issue without a marker; only confirmed foreign authors are
  ignored. `updateDraft` treats a pendingOccurrence comment with missing body or unknown marker author as
  an incomplete read: journal updates keep pendingEvents and throw before duplicate comment.
- `remainderCovered` updates `gap.missingMeasurement`/`gap.acceptance` and checks issues (including foreign
  canonical measurement issues), pullRequests, full active changes, and full private records.
- Freeze's `hasMutableTitleToken` covers dates/years, ISO versions/v-prefixed versions, percentages,
  durations with units, `#rank` and rank/top/number words in either title part. Mixed operator minimum
  parsing supports shared prefix and coordinated digits/words (minimum/at least/no fewer than/not less
  than) and takes the maximum.

## Final section3 interface notes

- `completeAuthorLogin` treats empty/slash-only/`app/`-without-name logins as unknown. Comments expose
  optional `viewerDidAuthor`; `commentAuthorState` uses it (true → app for bare original GraphQL login),
  otherwise recognized app login evidence, with bare app-slug login without evidence → unknown (pending
  preserved) and other logins → foreign. Issue and comment pending guards preserve unknown authors.
- Window claim reconciliation merges `researchSessions` before confirmed-published return, retains
  `request.report ?? existing.report`, and publish/quiet terminal results keep request or prior report.
- `remainderCovered` checks canonical conflicts and full coverage across issues (including foreign
  canonical measurement issues), pull requests, full active changes and full private records without
  recursing into partial remainders; `remainderSuitable` requires every acceptance criterion non-blank and
  re-runs `measurementGapQualifies` on the selected measurement. Minimum grammar accepts
  `minimum:`, `no fewer than`, `not less than` with digits and words one..ten, shared prefix and mixed
  coordinated counts; rank/duration/sample suffix tokens are rejected in canonical titles.

## Checks

- `openspec validate add-performance-tuning-automation --strict`
- `pnpm design:mockups:check add-performance-tuning-automation` (passes with `mockup: none`)
- `pnpm gen:check`, `pnpm validate:repo` after the registry defaults and the bundle row change.
