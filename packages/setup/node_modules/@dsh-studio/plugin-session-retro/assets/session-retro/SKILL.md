---
name: session-retro
description: >
  Session retrospective: turns evidence from completed repository sessions into
  durable, testable process improvement issues. Opt-in and scheduled; one bounded
  Host digest, one synthesis, at most three new issues per window. Needs the gh
  CLI and the OpenSpec CLI.
---

# Session retrospective

A run looks back at sessions that are already over and asks one question: where could an earlier
intervention have prevented rework, a wrong turn, or avoidable token and elapsed-time cost? It writes
at most three public issues, keeps an existing issue as the canonical home for a recurring idea, and
closes an idea only after four fully observed windows without recurrence.

It never implements a fix, never opens an OpenSpec change, never edits review policy, and never
publishes a report anywhere. The owner controls activation and cadence.

## When to use it

Use it when the scheduled task runs (the backlog `retro` job, or the owner's own Harness task for
this repository) and the run starts in a fresh session, or when the owner explicitly asks for a
retrospective window.

Do not use it to fix an issue, triage the open backlog (that is `issue-triage`), review a change, or
run interactively mid-task. One run is one window.

## Preflight

Call the bundled publisher tool:

```text
session_retro_publish(action: "preflight", root: <the owner's main checkout when this session runs in another checkout>)
```

Stop before any public write when it reports a failure, and print its one-line remedy verbatim. The
tool throws that remedy and sends no write; a successful preflight returns JSON with the frozen
window:

- `ok`, `window: { from, to }`, `firstRun`, `pending`, and `processed` in the success JSON;
- one remedy line when a prerequisite is missing.

It verifies the repository identity, `gh` authentication, the OpenSpec root, and the three labels
`retro`, `retro:repeat`, and `retro:hot`, and freezes the window. The publisher ships with this
bundle, so no checkout needs a copied `scripts/session-retro.ts`; the repository is the one the
checkout reports through `gh repo view --json nameWithOwner`, never a hardcoded slug.

Every read and write is authored by the GitHub App, not the owner: the tool mints a short-lived
installation token from the `app` settings in `.dsh/backlog.json` and the private key in the profile
secret that registry names, and passes it to `gh` through the child environment. When the token
cannot be obtained (no registry, no app id or installation id, no secret, or a refused request), the
tool refuses the call with that one remedy and sends nothing; never fall back to the owner's `gh`
login.

The evidence tool `session_retro_evidence` must also be available in this session. If it is not,
stop: the `dsh-studio-session-retro` row is disabled, and the owner enables it in the profile patch
(`disabled: false`) and starts a fresh session.

Preflight writes nothing to GitHub and no tracked file, but it freezes the pending window in the
private progress (`.dsh/session-retro/progress.json`). Rerunning it returns that same window, not a
new one.

## The window

- The first run covers all retained eligible history. `from` is absent.
- Every later run covers `[previous window's upper cutoff, now - 24 hours)`. A session whose last
  activity is at or after `now - 24 hours` is too recent and belongs to the next window.
- A failed or interrupted run keeps its pending window. `preflight` returns that same pending window;
  never widen or move it on a retry.
- A missed invocation extends the next window. It does not create extra quiet weeks.
- Private progress lives under `.dsh/session-retro/`: cutoffs, the pending window, processed event
  positions, and recent window boundaries. It never holds candidate text or an idea backlog; the
  publisher deletes the plan file after a successful publication.

## Evidence

Call the tool once per window. On the first run omit `since`, because `window.from` is null; on every
later run pass `window.from` as `since`. Always pass `window.to` as `until`, the `processed` map that
preflight returned, and the same `root` you passed to preflight:

```text
session_retro_evidence(since: <window.from>, until: <window.to>, processed: <preflight processed>, root: <main checkout>)
```

The tool returns the bounded digest. It also stores the event positions this window examined in a
window-keyed file under `.dsh/session-retro/`; publication records them when it commits the window,
so the positions never enter the model text and the plan needs no `processed` map. Neither is an
input: the tool input took preflight's map.

The digest is the only session evidence you receive. It is indented JSON bounded at 32 KiB in total.
It has these fields:

- `window` — the frozen window;
- `complete` and `gaps` — whether every source was readable and joinable;
- `coverage` — per source (`sessions`, `reviews`, `checkpoints`, `changes`): examined, empty,
  missing, unreadable, omitted, and, for checkpoints, unbound records and for reviews, undated ones;
- `sessions` — selection counters, skipped inherited and processed events, recorded usage;
- `ownerFeedback` — bounded direct-owner excerpts with an opaque session reference;
- `injectedMessages` — non-owner messages counted, never quoted;
- `toolErrors` — failed tool calls linked by call id, with a bounded per-tool count;
- `findings` — review-finding classes with counts and bounded distinct examples carrying the change,
  the review phase, evidence, and fix;
- `checkpoints` — session reference, outcome, bottleneck action, remedy targets, and turn;
- `changes` — active and archived changes with `Fixes`, active scope, and review completeness;
- `omitted` — examples dropped by the 32 KiB bound.

Read it once. Do not search the session corpus yourself, do not ask for a transcript, and do not treat
one finding class as a cause: `missing-test (142)` is not a proposal until the evidence shows the
shared trigger, the intervention, and what could have caught it earlier.

The public Evidence section may contain only aggregate counts, repository facts, and a synthetic
example. Never put a session quote in it. The publisher rejects any paired quotation — straight or
curly, in prose or in a blockquote, however short — because a quote has no verifiable public
provenance; use a paraphrase or a backticked synthetic label instead.

A partial digest does not stop positive evidence from supporting a recommendation. It does stop a
quiet-window close: pass `fullyObserved: false` in the plan whenever `complete` is `false`.

## Synthesis

One synthesis over the whole digest. For each candidate, state:

1. the observed breakdown and its downstream effect;
2. the earliest practical intervention, its trigger, and the repository component it touches;
3. an acceptance check — a fixture or action and its expected result — including the case that
   previously escaped.

Drop a candidate whose public facts cannot be established without local sessions, review records, or
`.dsh` state: withhold it and report it privately. A finding class, a shared file, or a count alone
never justifies a proposal; the evidence must show the cause the intervention addresses.

Merge candidates with the same cause and intervention. Rank them by observed user impact,
independent support, and avoidable rework. Use time or token figures only when the digest recorded
them; label anything else as an expectation, not an observation.

## Existing ideas and ownership

Before synthesis writes anything public, read the canonical inventory:

```text
session_retro_publish(action: "inventory", root: <main checkout>)
```

It returns every open and closed issue, including issues without `retro`, with labels, bodies, and
comments. When `complete` is `false`, stop: a truncated inventory blocks every create.

Match by hidden key and by meaning, across titles, bodies, and comments:

- the hidden key is `<!-- dsh-studio:retro-key=<key> -->`; a different wording may keep the same key;
- a match in an existing issue body **or comment** — a comment-only match — prevents creation; use
  that issue;
- compare the cause, the intervention, and the acceptance condition; a shared broad class or file is
  not a match;
- a differently worded match keeps the canonical issue and key.

Check active changes with `openspec list --json`, read each change's proposal and tasks, and resolve
`Fixes #<n>` lines. A `Refs` line alone does not establish ownership.

- A candidate an active change already covers is not created. When that change names a matching
  issue in `Fixes #<n>`, post one marked `tracked in <change>` comment there for this window.
- When the owning change has no matching issue that can receive the comment, report the ownership
  privately and create no public destination. Creating a duplicate issue is forbidden.
- When several active changes name the candidate ambiguously, withhold it.

## The issue template

Every new issue carries these five sections plus hidden markers. The publisher appends the markers; do
not add them yourself.

| Field            | Sufficient public content                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| What             | The observed behavior, its consequence, and the intended behavior.                                                               |
| Evidence         | Sanitized observations, their scope and counts, and a reproducible repository condition or a safe synthetic example.            |
| Proposed change  | The earliest intervention, its trigger, and the affected repository component.                                                   |
| Acceptance       | A fixture or action and its expected result, including the case that previously escaped.                                         |
| Environment      | Relevant public versions, configuration assumptions, and tracked repository-relative paths.                                      |

Use this skeleton:

```markdown
## What

<observed behavior, consequence, intended behavior>

## Evidence

<scope and counts; a repository condition or a synthetic example>

## Proposed change

<earliest intervention, trigger, component>

## Acceptance

<fixture or action and expected result>

## Environment

<Node/pnpm/DSH versions and tracked repository-relative paths>
```

Every fact must be implementable and testable from the issue and the tracked repository alone. Name
only paths that exist in the tracked checkout. Use synthetic examples for session material; never
quote a real session or name a foreign project.

A complete synthetic example — aggregates, a repository condition, and a synthetic fixture only:

```markdown
## What

The dependency panel renders a blank range cell when a package manifest declares no Node runtime
window, so a reader cannot tell an undeclared window from an unloaded panel.

## Evidence

Two completed windows and three review findings of class `missing-test` name the same trigger. The
synthetic condition: a manifest without an `engines.node` field renders the blank cell.

## Proposed change

Render `not declared` when the manifest has no `engines.node` field; the change belongs in
`packages/plugin-dependencies/src/client/page.tsx`, where the row's range cell is rendered.

## Acceptance

The fixture `packages/plugin-dependencies/test/acceptance.test.ts` gains a manifest without an
`engines.node` field and expects `not declared`; the fixture fails before the change and passes after
it.

## Environment

DSH 0.2.2-rc.2, Node 24.18.1, pnpm 11.28.5; all named paths are tracked in the repository.
```

## Unsafe or underspecified ideas

Withhold a candidate instead of publishing when any of these is true:

- the public facts require a session quote, a session identifier, an absolute machine path, a
  credential or token, a foreign project name, or an untracked path;
- the acceptance cannot be observed from the repository;
- the cause or intervention is ambiguous, and resolving it would need private evidence.

Report withheld candidates and the reason in the private run report. Sanitizing a candidate by
deleting the facts needed to implement it is not publishing it.

## Publication

One bundled entry point owns every public write:

```text
session_retro_publish(action: "publish", root: <main checkout>, plan: <the complete plan JSON>)
```

The tool stages the plan privately and the publisher consumes it; the last accepted plan for a
pending window stays in `.dsh/session-retro/plan.json` while a retry is reconciled. Write the plan
with the JSON shape the publisher documents. Every public create, comment, label, close, and reopen
goes through this publisher; never call `gh issue create`, `gh issue comment`, `gh issue edit`,
`gh issue close`, or `gh issue reopen` yourself. The evidence tool stored this window's event
positions privately; publication reads them, so the plan needs no `processed` map. A repeat
collection that loses unpublished events drops their positions and marks the window incomplete.

The publisher refuses a create whose body lacks a non-empty What, Evidence, Proposed change,
Acceptance, or Environment section, re-runs preflight, re-reads the whole inventory and active
changes, validates the exact outgoing title, body, hidden markers, and comments with
`scanMachinePaths`, `scanSecrets`, and the additional session-identifier, credential, absolute-path,
traversal, untracked-path, and foreign-project rules, then applies one change at a time. A failed
validation sends no write and prints only the failing rule, never the rejected value.

Publication outcomes:

- `created` — issues created in this window;
- `commented`, `labeled`, `reopened`, `closed` — lifecycle actions, one per issue and window;
- `withheld` — overflow, ambiguous ownership, or unverified public provenance;
- `quiet` — per-issue quiet-window state.

The publisher reads the stored issue and comment back after every write and compares the full stored
title, body, and marked comment text with the approved plan; a difference keeps the plan and the
pending window instead of recording the window as successful. Replaying a completed window creates no
issue and posts no second comment.

After the publisher reports success, read each created issue once and verify that all five sections
are complete, that the acceptance check runs from the issue and the tracked checkout alone, and that
no fact depends on a local session or `.dsh` state. Report a gap in the private report; never edit the
issue with `gh` to repair it.

## Recurrence and priority

- The first observation opens or matches an issue labeled `retro`.
- A second distinct observation window adds `retro:repeat` and one comment carrying the window marker
  `<!-- dsh-studio:retro-window=<window> -->`.
- The third distinct window also adds `retro:hot` and retains `retro:repeat`.
- Several sessions in one window strengthen the evidence but count as one occurrence.
- Each later recurrence contributes at most one comment per issue and window.
- A closed issue that recurs is reopened with one marked evidence comment that records the new
  occurrence and its earned labels.
- Resolve recurrences before applying the three-create cap, and never create a second issue for an
  idea that already has a canonical issue.

## Quiet windows

After four consecutive fully observed windows without recurrence, the run closes the open `retro`
issue with one comment containing `retro:one-off` and records the quiet state privately.

- Only a successful window with `fullyObserved: true` can establish a quiet absence.
- An empty successful window counts as quiet when the digest is complete.
- An interrupted run, a coverage gap, a missed scheduled invocation, or a window with incomplete
  coverage (including positions lost by a repeat collection) cannot close an issue and does not
  count as a quiet window.
- An open issue awaiting backlog release closeout is not counted as quiet or closed automatically.
  Pending release is determined from the configured completion label or a confirmed implementation
  merge recorded by backlog automation, including an interrupted label update. The exclusion ends
  once release closeout completes; a released issue reopened by a later recurrence returns to
  ordinary quiet-window accounting.
- Replaying a window preserves its counts; it does not add another `retro:one-off` comment.

## The cap and overflow

At most the configured job cap of new issues per window, and never more than three, including
retries: the publisher applies the smaller of `retro.cap` in `.dsh/backlog.json` and that global
ceiling. The cap is frozen with the pending window at preflight, so an edit during the run applies
only to the next window. Count issues already created in the pending window against the cap. Process
recurrences and lifecycle updates first, then the highest-ranked new ideas. Report every remaining
candidate privately; never exceed the cap and never publish an overflow report.

## Report

End with a private report, not a public one:

- the window (`from`, `to`, first run or pending retry) and the digest's coverage gaps;
- the public actions the publisher performed, with issue numbers;
- candidates withheld for safety, ambiguity, ownership, or the cap;
- the quiet-window state and any issue due to close or reopen.

One table with the action, issue number, labels, and reason is enough.

## Recovery

- A failed validation or write leaves the pending window in place. Fix the cause, then rerun
  `publish` with the same plan; it reconciles what already landed.
- An ambiguous `gh` create response may still have created the issue. Rerun; the inventory finds the
  issue by its hidden key and window marker, and no second create is sent.
- An interruption between a comment, a label, and a state update is reconciled on rerun: the window
  marker prevents a duplicate comment, and the publisher adds the missing labels and corrects the state.
- A stale publisher lock is a real overlap. Wait for the other run or stop it; do not delete the lock
  while a publisher may still be alive. The publisher prints the exact lock path and the removal
  command.
- If the private progress is lost, GitHub retains the backlog and occurrence history. Rebuild coverage
  from the retained corpus and collect four verifiable quiet windows before closing anything.

## Safety

- The only public write scope is retro issues and their comments, labels, and open/closed state in
  the checkout's own repository.
- Never create an OpenSpec change, implement a recommendation, publish a report elsewhere, or maintain
  a local or Hindsight idea backlog.
- Never put a session identifier, a session quote, an absolute path, a machine path, a credential, a
  token, a foreign project name, or an untracked path — including a bare root-level file name — into
  public content, including hidden HTML comments. A quote has no verifiable public provenance, so the
  publisher rejects every paired quotation, wherever it appears and however short. The publisher
  validates hidden markers too.
- The owner controls activation and cadence. To stop future runs, disable the scheduled backlog retro
  job (or the owner's own Harness task) and the `dsh-studio-session-retro` row.
