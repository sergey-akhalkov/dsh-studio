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
  impacts or `unknown`, evidence quality, cause confidence, suspicion of shared root cause, and the
  evidence reference for every value.
- Production sources: session evidence from the bound main project, paired workflow phase spans,
  Workflow review records with the matching run step's `requestedAt`/`verdictAt`/`settledAt` phases
  (publication time alone leaves completion unknown), and recorded local Vitest JSON timings; absent
  producers stay `unavailable` and empty distributions/incomplete percentile samples are named in
  `missing`. Research exclusions (previous window-claim sessions, current caller, and descendants)
  apply to every source. Raw repeated durations are assessed into an evidence-backed estimated
  optimization (fastest attained comparable execution as baseline) or a bounded measurement gap.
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
  same digest and refuses a different one or a trailing-space title. `complete(published)` is owner-only
  from `pending` after a confirmed publisher result; `quiet` is only `claimed -> quiet`. A sanitizer
  refusal before any external write moves `pending -> rejected`, keeps the frozen selection and
  rejection reason, and advances the recurrence cursor without publishing.
- `recover` refuses while a claimed or pending window exists or on ambiguity, and atomically writes
  `discarded` cursor marks for missed instants strictly between the last active-grid completed or
  discarded boundary and the latest occurred recurrence without touching `published`, `quiet`,
  `rejected`, or `discarded` records. Published/quiet/rejected journals advance normally; pending is
  a separate refusal. Records before a changed schedule's DTSTART remain valid history on the old
  grid. The performance RRULE accepts FREQ=DAILY with optional positive INTERVAL from DTSTART;
  unsupported parameters are refused before task creation/update. `discarded` moves only the cursor
  and publishes nothing. `read` never writes.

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
  re-formatting it.

## Private state and report

- State: the automation checkout's `.dsh/backlog/` (window records, selected finding, outcome), git-ignored.
- Report: the full candidate register, every factor value with its evidence reference, rejected
  candidates and reasons, the coverage statement, and the missing-measurement list stay in the private run
  report; only the winner, its evidence, and a short anonymous comparison reach the issue.

## Public issue shape

Title forms:

- `[Performance][Optimize] <component> — <stable mechanism>`
- `[Performance][Measure] <component> — <the missing measurement>`

Body sections, in order: expected daily impact table (owner, engineering, compute, ranks, evidence and
cause confidence), why this bottleneck was selected with the anonymous candidate table, evidence
(window, samples, coverage, baseline and its source, the formula with substituted values), root cause and
reproduction, optimization direction or required measurement, acceptance criteria, guardrails, related
work (issues and active changes).

A recurrence comment carries the previous and current metrics, the delta, and the affected-task change,
in the same section order.

## Checks

- `openspec validate add-performance-tuning-automation --strict`
- `pnpm design:mockups:check add-performance-tuning-automation` (passes with `mockup: none`)
- `pnpm gen:check`, `pnpm validate:repo` after the registry defaults and the bundle row change.
