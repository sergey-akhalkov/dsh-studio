# Design

## Context

The backlog automation already owns the machine-local job registry, bootstrap, sync, scheduled sessions,
dedicated automation checkout, GitHub App identity, job leases, publication records, and owner board.

The existing discovery methods investigate one bounded area and publish evidence without implementing a
fix. The refactoring and exploratory-testing methods require evidence for ranking factors and retain
rejected candidates. Performance tuning adopts that discipline and expresses the value of an optimization
in recoverable time.

The observability plugin derives episodes, merged intervals, distributions, parallel width, worker
activity, failure groups, and coverage from existing session trajectories. Workflows records paired
pre-step phases and review evidence. Test runtime measurements and some build and CI timings are
available when their producers have recorded them. UI rendering, actual owner attention, and complete
cross-session dependencies are only partially observable.

The performance job must distinguish those limitations from measured zero values.

## Goals / Non-Goals

**Goals**

- Find the most expensive defensible bottleneck across the engineering cycle each day.
- Compare candidates using recoverable owner waiting time and retain a separate throughput ranking.
- Produce one actionable public finding at most per observation window.
- Turn a demonstrated measurement limitation into a bounded measurement request when it prevents a
  performance decision.
- Detect recurrence and verify the effect of completed work.
- Preserve the existing owner approval and backlog publication boundaries.

**Non-goals**

- Implementing fixes, editing production files, creating OpenSpec changes, or granting approval.
- Scheduling a second automation system or creating an independent GitHub publisher.
- Instrumenting every component before the first useful investigation.
- Adding a performance dashboard, continuous profiler, mandatory benchmark, or persisted metrics log.
- Inferring human attention, causation, or compute consumption from elapsed time alone.

## Decisions

### D1. Add one backlog discovery job

Register the following default in `DEFAULT_JOBS`.

| Field | Value |
| --- | --- |
| `id` | `performance-tuning` |
| `kind` | `discovery` |
| `skill` | `backlog-performance-tuning` |
| `enabled` | `false` |
| `rrule` | `DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY` |
| `cap` | `1` |

The existing registry applies machine-local overrides by id. Bootstrap creates
`Backlog: performance-tuning` with `target: new` and the automation checkout as `create.cwd`.
Sync retains its existing ownership and removal rules.

The skill invokes the installed `openspec-explore` method for the investigation. The surrounding
performance protocol owns evidence collection, selection, and publication after exploration returns.

The prompt carries the private registry marker and the main evidence root through shared discovery
context. The scheduled delivery exposes no per-delivery occurrence time, so the window instant comes
from the job's rrule and the recorded windows, never from the model's description of its surroundings.

The enabled job requires the performance skill, exploration method, evidence tool, publisher, and
`performance-optimization` label. Pass the label as a draft label. Keep the existing `LabelMap` and
the shared publisher's label selection unchanged. Because the shared publisher drops a draft label that
equals the configured approval label, an enabled job stops with the configuration as the remedy when the
configured approval label equals `performance-optimization` case-insensitively, rather than publishing
without its required label.

A standalone plugin would duplicate scheduling, identity, checkout ownership, and publication.
Extending refactoring would combine two different selection criteria and acceptance contracts.

### D2. Measure recoverable critical-path time

A task is an independently identifiable engineering result. Operations, tool calls, worker sessions,
and nested steps belong to the result they help produce.

For each candidate, reconstruct the supported dependencies of the affected task. Replace only the
candidate's demonstrated avoidable work with an attainable baseline and recompute dependent operation
boundaries.

`RecoverableTime = max(0, criticalPath(observed) - criticalPath(candidateFixed))`

For example, a 12-minute review and a 10-minute test run execute in parallel. Reducing the review to
six minutes returns two minutes to the result.

Merge overlapping intervals before measuring owner wait. Preserve necessary work, independent parallel
operations, queue dependencies, and required verification. Exclude waits for the owner's own decision.

When the dependency structure supports only a lower bound, report that bound and its assumptions.
When no defensible effect can be established, the effect remains `unknown`.

Group symptoms that share a demonstrated underlying mechanism. Evaluate each candidate against the same
observed state. Never add independent candidate estimates into a promised total when their effects overlap.

### D3. Maintain three independent impacts

| Metric | Unit | Calculation |
| --- | --- | --- |
| `OwnerImpact` | minutes per day | Reduction in the union of applicable owner-wait intervals |
| `EngineeringImpact` | task-minutes per day | Sum of recoverable time across independent affected tasks |
| `ResourceImpact` | native measured units | Observed consumption minus supported optimized consumption |

Each observation and candidate carries its native `unit`. Only millisecond durations enter latency
ranking; tokens and tool calls are retained as separate resource observations whose optimized saving
remains explicitly unknown unless supported.

For a window of `D` days, calculate owner impact as the difference between the durations of the observed
and optimized interval unions divided by `D`. Each `OwnerWait` names the engineering task (`taskId`) whose
required result it waits for. Before combining intervals, bound each wait's recoverable range by the
proven reduction of that task's critical path for the candidate; a wait with no matching task in the
candidate's dependency graph contributes no owner saving and records an unknown. Apply this per-wait
bound to confirmed and estimated waits separately, then union each capped set.

Calculate engineering impact as the sum of task-level recoverable time divided by `D`. Count nested
operations once within their owning task.

Preserve CPU time, runner-minutes, tokens, and other supported resource units independently. Preserve a
measured resource increase as a negative saving.

The primary ranking uses owner impact. A second ordering of the same register uses engineering impact.
Resource consumption provides context and regression guardrails.

A blended score would introduce an arbitrary exchange rate between human waiting, task duration, and
compute resources.

### D4. Select one owner-wait mode for the whole ranking

Keep two owner measurements.

- `OwnerConfirmed` uses intervals with direct evidence that the owner was blocked by the result.
- `OwnerEstimated` uses the supported reduction in time to an independently identified required result.

The selection mode applies to the complete comparison.

| Mode | Selection rule |
| --- | --- |
| `confirmed` | Comparable direct blocking evidence covers the material contenders. |
| `estimated` | Direct evidence is insufficient, but comparable time-to-result estimates are supported. |
| `insufficient` | Neither basis supports a defensible ranking. |

A material contender is a measured candidate whose supported range could affect the winner. Missing
owner evidence for such a candidate prevents a confirmed comparison.

Keep confirmed values visible in estimated mode. Exclude ungrounded candidates from the comparison with
an explicit reason. State the unmeasured surface and qualify the winner accordingly.

Session activity, an open episode, a parent waiting for a worker, and the absence of another user message
do not establish human blocking. Background work contributes to engineering impact when measurable.

### D5. Anchor observation windows to scheduled delivery

Use the scheduled occurrence instant `T` in UTC.

| Selector | Half-open window | Purpose |
| --- | --- | --- |
| `current` | `[T - 24h, T)` | Current exposure and winner |
| `previous` | `[T - 48h, T - 24h)` | Previous equal-window comparison |
| `recent` | `[T - 7d, T)` | Independent repetitions and stability |
| `historical` | `[T - 30d, T)` | Historical context and degradation |

`T` is resolved in one deterministic order, never from the model's surroundings:

1. A recorded window that is claimed, pending, or otherwise unfinished resumes that same instant.
2. Otherwise the instant is the most recent recurrence not later than the run start and later than the
   last completed or discarded window instant; more than one such instant means a missed period and
   stops the run with one remedy naming the `recover` action.
3. With an empty journal the instant is the most recent recurrence not later than the run start, and the
   first run measures only that window without inventing earlier periods.
4. A replay of a completed window publishes nothing and reports the stored outcome.

A 03:00 occurrence delivered at 03:17 and retried at 09:00 both resolve to 03:00, because the interrupted
claim is resumed by rule 1 before rule 2 is applied.

The Host's `performance_window` tool exposes an explicit `recover` action for the missed-period stop.
Only a caller bound to the enabled performance job may call it; it refuses while a claimed or pending
window exists and refuses an ambiguous journal. It atomically writes `discarded` cursor marks for every
missed recurrence instant strictly between the last completed or already discarded boundary and the
latest recurrence that has occurred, without touching `published`, `quiet`, or `pending` records. A
`discarded` mark only advances the recurrence cursor: it is not a window outcome and publishes nothing.
The next run then resolves the latest instant as `next` and publishes it normally.

Use explicit window boundaries with the existing trajectory reader. The dashboard's local-hour and
local-day buckets remain unchanged.

Clip intervals at boundaries and count each event once. Derive longer-window context from comparable
observations. The daily ranking uses the current window's actual exposure and frequency.

Separate growth in occurrence count from growth in per-occurrence latency. A first run can publish with
sufficient current evidence even when longer history is unavailable.

### D6. Gate evidence before ranking

Each candidate records its stable identity, component, loss class, affected surface, occurrences,
independent samples, affected tasks, distributions, measured excess, coverage, baseline, impact range,
source limitations, and evidence references.

Occurrences count observed events, while independent samples count only separate executions with a
finite measured duration. An unfinished review, or a review known only by its publication time,
contributes occurrences and no independent sample.

Use the following evidence levels.

| Level | Meaning |
| --- | --- |
| `signal` | An anomaly worth investigating, retained privately. |
| `measured` | Repeatable observations and a comparable baseline support ranking. |
| `verified` | Evidence establishes the mechanism, a reachable saving, and a verification path. |

Use seven evidence-referenced factors on a 0-3 scale.

| Factor | Meaning | 0 | 3 |
| --- | --- | --- | --- |
| `Q` | Measurement quality | Unsupported | Controlled, reproducible measurement |
| `A` | Cause confidence | Unknown mechanism | Isolated mechanism |
| `S` | Persistence | Isolated event | Consistent recurrence |
| `G` | Growth | No supported growth | Reproduced degradation with load |
| `E` | Effort | Small local change | Broad architectural change |
| `R` | Regression risk | Isolated behavior | Critical cross-component contracts |
| `F` | Verification difficulty | Ready measurement | Difficult verification environment |

Intermediate scores cite the evidence supporting their position between the anchors. An unavailable
factor remains `unknown`. A calculation requiring that factor is unavailable until evidence exists.

Initial calibration values are as follows.

| Criterion | Starting value |
| --- | ---: |
| Current affected observation | 1 |
| Independent direct observations within seven days | 3 |
| Comparative observations on each side | 10 |
| Statistical hypothesis observations on each side | 20 |
| Applicable measurement coverage | 80% |
| Maximum relative uncertainty | 25% |
| Minimum `Q` and `A` for optimization publication | 2 each |

Apply the sample requirement appropriate to the claim. Repeated operations inside a single independent
run contribute to exposure while providing one independent run sample.

For supported lower and upper impact bounds `L` and `U`, use
`EstimatedImpact = (U + L) / 2` and `Uncertainty = (U - L) / (U + L)` when the denominator is positive.
This is sensitivity to the supported assumptions. It makes no statistical confidence claim.

A verified optimization requires positive supported recoverable impact, the applicable evidence
thresholds, and a verification method. A missing required factor or an unsupported bound prevents the
corresponding claim.

Ordering is transitive and therefore reproducible. Form the contender band from every eligible candidate
whose supported upper bound is at least the highest supported lower bound, then order that band
lexicographically by conservative owner impact, engineering impact, evidence quality `Q`, persistence
`S`, growth `G`, supported cost, and finally the stable candidate identity. A candidate outside the band
cannot displace a band member, so no permutation of the input changes the winner; the previous
pairwise "overlapping ranges" comparison did not hold that property.

A value one side cannot supply sorts after a supplied value and never counts as a measured zero; the
comparison then continues with the next criterion. Cost and ROI are computed only when every cost factor
is available for that candidate, and an unavailable cost never ranks a candidate as cheapest, so a
candidate with an unknown growth factor cannot outrank one whose growth is measured at one.

`Cost = (E + 1) * (R + F + 1)`

`OwnerROI = OwnerImpact / Cost`

`EngineeringROI = EngineeringImpact / Cost`

ROI is supporting evidence for comparable candidates. A cheap low-impact optimization cannot displace
a clearly higher-impact candidate merely because its implementation is easier.

Calibrate these initial thresholds against representative observations. Keep the initial policy in one
tested location without expanding the machine-local registry with tuning knobs.

### D7. Require an attainable baseline

Prefer the following sources in order.

1. Controlled measurement with the suspected cause removed.
2. Comparable successful execution without the delay.
3. Confirmed historical performance under comparable conditions.
4. A stated budget with demonstrated attainability.

Record revision, workload, cache conditions, concurrency, and relevant environment differences when
available. Explain exclusions and comparisons that remain uncertain.

A budget breach establishes a symptom. The recoverable portion requires separate evidence.

### D8. Publish two finding types through one label

An `optimization` finding describes a verified loss. Its title begins with `[Performance][Optimize]`.

A `measurement-gap` finding describes a demonstrated inability to make a performance decision about a
measured costly scenario. Its title begins with `[Performance][Measure]`.

Both use `performance-optimization`.

A measurement finding requires observed exposure, the precise missing interval or dimension, the
blocked decision, a check of existing sources, and a bounded measurement acceptance test. Missing
telemetry alone is insufficient: a raw observation without a baseline stays a private signal until all
these conditions are demonstrated. An insubstantial single observation (for example 1ms) creates no
measurement request; the initial materiality floor is five observed minutes, recorded as a calibration
shortcut rather than a new registry knob.

Rank qualifying gaps by measured unobserved exposure. When coverage is duration-weighted,
`UnmeasuredExposure = Exposure * (1 - Coverage)`. With count-only coverage, sum known durations of
affected scenarios directly. Keep recoverable time unknown until supported.

Select an eligible optimization before considering a measurement gap. A publisher error cannot trigger
a switch to the other finding type.

### D9. Preserve one canonical identity per finding

Use a stable identity built from finding type, component, and normalized mechanism or missing
measurement. Resolve known equivalent findings before selecting the canonical title.

Examples of canonical titles are:

- `[Performance][Optimize] Workflows - eliminate repeated history verification`
- `[Performance][Measure] Workflows - measure review request-to-admission latency`

Dates, counts, percentages, ranks, and versions belong in the body.

Reuse `fingerprintOf` from the backlog publisher. It hashes the job id, a newline, and the trimmed,
whitespace-normalized, lowercase title with SHA-256 and retains the first 16 hexadecimal characters.

A measurement finding and a later proven optimization have different identities. Link the optimization
to the measurement issue. Preserve both original descriptions.

The existing publisher updates an open canonical issue once per occurrence and reopens a proven closed
recurrence. It verifies the app author and hidden marker before adopting an existing issue.

### D10. Separate ranking from publication eligibility

Retain every supported candidate in the register. Compare finding type, component, mechanism, interval,
and acceptance criteria against existing issues, active changes, related pull requests, and private
records. Missing structured fields are confirmed from the record's body for content-bearing issues and
PRs; active changes and private records must carry explicit confirmed links and compatible criteria.
Missing fields are never a wildcard when the candidate states criteria; a same-fingerprint body-text
criteria conflict suppresses that candidate rather than commenting on the canonical issue. All full-
coverage matches are checked before any partial remainder regardless of input order. An app-authored
equivalent issue with a noncanonical title is recorded as covered without a public action, so selection
continues to the next candidate. The selected uncovered remainder carries its own mechanism and
acceptance criteria in the selection result, including for measurement gaps.

| Existing work | Publication behavior |
| --- | --- |
| Fully covered with an eligible canonical issue | Add fresh evidence to that issue for a new unconfirmed occurrence. |
| Fully covered without an eligible canonical issue | Retain the association privately and suppress a duplicate. |
| Partly covered | Evaluate only the independently proven uncovered remainder. |
| Equivalent issue owned by another author | Preserve the issue and suppress automatic duplication. |
| Implemented with insufficient follow-up evidence | Keep verification pending. |
| Verified improvement | Record the comparison privately and stop recurrence comments. |
| Proven recurrence after closure | Reopen the canonical issue with fresh evidence. |

When the highest-ranked candidate has no eligible public action, select the highest-ranked candidate
that does. Preserve its actual rank and explain the selection.

The initial related-work inventory includes `reduce-review-start-latency`,
`improve-session-responsiveness`, and `speed-up-openspec-panel`. Discover active changes from the
project on every run instead of hardcoding those names into selection.

Absence of observations never closes an issue automatically.

### D11. Keep collection deterministic and investigation read-only

The backlog Host registers the read-only `performance_evidence` tool. Its inputs are `window`, `root`,
and optional `exclude` session ids.

The window selector accepts `current`, `previous`, `recent`, and `historical`. Resolve its bounds from
the trusted scheduled occurrence. Resolve `root` against the bound main project.

A successful response contains `window` with `from`, `to`, and `label`, `mode`, `candidates`, `sources`,
`coverage`, and `missing`.

Each candidate includes its stable id, type, component, occurrence and independent sample counts,
affected tasks, supported p50/p90/p95 values, measured excess, baseline and source, owner estimates,
engineering and resource impacts, quality and cause-confidence evidence, possible shared mechanisms,
and evidence references.

Return one size-capped aggregate bundle per call using the same compact serialization for the size
check and the model-facing output. Report truncation and omitted counts. When diagnostics alone exceed
the cap, shorten or reduce diagnostics; never let indentation or source diagnostics overflow the cap.
Never return a transcript, raw event dump, or invented zero for a missing sample.

Production adapters read available project records: session evidence, Workflow phases and review
records (with the final phase completion), and local Vitest JSON timings. Sources without an available
producer remain unavailable/unknown. Distinguish a successfully read empty journal from an unavailable
directory error and from partial reading with skipped corrupt entries (reported as coverage
limitations). Empty distributions and incomplete percentile samples are reported in `missing` instead
of silently disappearing.

### Raw-observation assessment

The register assesses raw production observations before ranking. Repeated raw durations with at least
three independent samples and a positive excess over the fastest attained comparable execution may
record that fastest run as a `comparable` baseline and the measurable excess. This is only a measured
signal: it does not establish critical-path impact, mechanism confidence, owner impact, or verification
and MUST NOT become a verified optimization from durations alone. Raw observations without a comparable
baseline stay private signals until D8 is demonstrated (substantial observed cost, concrete blocked
decision, no equivalent source, bounded acceptance); insubstantial single observations select nothing.
No missing baseline, factor, owner impact, or calibration threshold is fabricated.

A missing or unreadable root, unsupported window, or failed required source returns `ok: false` with
a reason and one remedy line. An unavailable optional source contributes a coverage limitation and
unknown measurements. Collection never mutates investigation or publisher state.

Reuse existing observability calculations behind an internal source boundary. Keep the public
observability report, configurations, event semantics, and in-memory caching contract intact.
The performance tool and its multi-source interpretation belong to the backlog job.

The model investigates causal mechanisms, challenges alternatives, and prepares a finding from the
bounded evidence. It does not derive authoritative totals from raw logs.

### D12. Bind measurement to the main project

The automation checkout contains the job's private state. The scheduled investigation reads the main
project population explicitly.

Bind the main root to the bootstrap registry and validate it before collection. Refuse an unrelated
root. Never fall back to every workspace when a project cannot be resolved.

Exclude the current investigation, its child sessions, and previously identified performance research
sessions from measured work. Previously identified research sessions are the calling sessions recorded
by earlier performance window claims in the private journal. Caller-provided exclusions can narrow the
population further. The same expanded exclusion set (including descendants from the session query)
applies to every source: sessions, workflow phases, review records, and test measurements, not only to
the session aggregate.

Reuse the project's session query and available workflow data without advancing session-retrospective
positions or changing the owner's checkout. Review publication `settledAt` is not completion: use the
matching Workflow run step's `phases.requestedAt`, `phases.verdictAt`, and `phases.settledAt` for the
duration, and leave the duration unknown when the final phase boundary is absent. Clip interval
duration to window boundaries while attributing the occurrence to the single window containing the
event's start/request boundary.

A valid root identifies the project, not the caller. The evidence tool SHALL also require a caller bound
to the scheduled job: the calling session's opening prompt carries the
`[dsh-studio:backlog-task ...]` marker for the `performance-tuning` job of the bound registry and
checkout. A session in the same checkout without that marker, and any call while the job is disabled,
receives `ok: false` and reads nothing. The marker is read from the first non-context real
`user/message` SessionEvent and the window start from the real `session.header.createdAt`; a typed
fixture against the ToolRunContext/SessionEvent/SessionHeader contract pins this integration. Remedy
text never interpolates an absolute project root, including the empty-project refusal. Claim history
(`researchSessions`) retains every attempt's session across lease handoff and completion, and window
records store their recurrence schedule so DTSTART/INTERVAL changes keep old completed windows valid.

### D13. Bound experiments and preserve the owner gate

Allow passive analysis, recomputation over existing evidence, and a bounded isolated reproduction.

Start with a 30-minute investigation budget. Allow one isolated experiment for the selected candidate,
up to three repetitions, with a combined five-minute experiment budget inside the investigation budget.

An experiment uses an existing safe fixture in a throwaway environment. It must leave the main and
automation working trees and indexes unchanged, avoid live reviews and production services, and keep
its results outside the normal workload population.

The job never installs dependencies, edits production code or configuration, adds instrumentation,
starts production workflows, performs a live rebuild, creates a change, commits, or approves work.

When reproduction requires intervention, retain the limitation and evaluate the applicable finding
contract. A timeout ends the investigation with the evidence collected so far.

### D14. Start with existing telemetry and enforce one durable window decision

Read available session trajectories, workflow phases, review records, build and test measurements,
authorized CI timing, and existing interaction evidence. Keep unavailable areas explicit. A scheduled
job does not require universal instrumentation.

Use the existing backlog lease and git-ignored journal. Store one window record under
`.dsh/backlog/performance/`, keyed by the UTC scheduled instant in a filesystem-safe form such as
`20261214T030000Z.json`.

The window states are `claimed -> pending (frozen) -> published`, `claimed -> quiet`, and
`pending -> rejected` for a terminal local refusal before any external write. Create the window
ownership record with `claim` before publication work. `pending` is created only by the new atomic
`freeze` action, never by `complete(pending)`. `freeze` accepts the complete publication intent: window
bounds `from`/`to`/`label`, selection mode, finding type, stable candidate id, canonical title (trimmed;
a trailing-space title is refused), fingerprint, stable occurrence bound to the window key, logical run
identity, the publication intent (`create`, `comment`, or `reopen`), the digests, and the safe verified
body and labels stored atomically with the freeze so a fresh session can replay the exact draft from
the private record alone. It is idempotent for the same digest and refuses a different intent. `quiet`
is allowed only as `claimed -> quiet`. `complete(published)` is allowed only for the claim holder from
`pending` after the publisher confirmed the write; `pending` stays after an indeterminate response and
is replayed with the same frozen intent.

The publication path accepts only the frozen selection. A sanitizer refusal before any external write
is terminal: the record moves to `rejected`, retains the frozen selection and rejection reason, forbids
substitution, and advances the recurrence cursor so the next window can proceed; the following day's
claim selects the next recurrence instead of reopening the rejected window. A rejected record is not
published, not commentable, and does not block `recover`. For `performance-tuning`, `backlog_publish`
checks the draft labels and a matching frozen intent before it obtains a token or makes any GitHub
call, and checks the concrete operation kind before each external write. The required label is the
exact lower-case `performance-optimization`; it conflicts case-insensitively with `labels.approval`,
`labels.explore`, `labels.propose`, or `labels.apply`, and a draft may not carry any owner label from
those fields. The shared publisher receives no ranking logic; the shared cap counts new issues per run
while the performance window decision also covers comments and reopens. Published, quiet, and rejected
windows are terminal. A window record stores the recurrence grid that claimed or marked it; records
from a previous schedule (including an INTERVAL change with the same DTSTART) stay valid history and
are not required to lie on the new grid. Recovery marks missed instants on the active grid strictly
after the newest legacy boundary. The freeze requires non-empty verified body and exact lower-case
publishable labels with matching digests and no config owner-label conflict; a missing or
unpublishable intent is refused without changing `claimed`.

Performance recurrence accepts `FREQ=DAILY` with optional positive `INTERVAL`, calculated from the
current DTSTART by the single parser in config.ts; non-UTC DTSTART, duplicate parameters, and
unsupported RRULE parameters are refused during registry validation before any copy or schedule
create/update, preserving the old configuration. Window records retain their schedule membership and
research-session history across lease handoff; recovery starts after the newer of the active cursor
and the newest legacy boundary, so DAILY -> INTERVAL=2 -> DAILY cycles recover without blocking.
A live claim belongs to its owning session even when two sessions share a run id; freeze also refuses
label values containing comma/quote, owner labels, and the reserved publisher marker while keeping
claimed. Rejection matching uses a uniquely matched frozen occurrence (or logical run id), so a
session-id fallback or omitted explicit run id cannot leave pending stranded.

Retry the same intent after interruption. Never select a replacement finding for a window with an
existing publication intent. Keep the shared publisher, scheduler, and monitor independent of
performance-specific ranking logic.

The full candidate register, evidence references, rejected candidates, coverage limitations, and
publication diagnostics stay in the private run report.

### D15. The window decision is a Host record, not a publication

Add the `performance_window` Host tool with `claim`, `freeze`, `complete`, `recover`, and `read`. The
job claims the derived window before ranking, freezes its full publication intent with `freeze` before
the first public write, and completes it once as `quiet` or `published` plus the private report
reference. Completion and freeze are atomic, only the claim holder may freeze or complete its attempt,
`claimed -> quiet` is the only quiet transition, and `complete(published)` requires the frozen
`pending` state and a confirmed publisher result. `recover` is the bound-caller-only action that records
`discarded` cursor marks for missed recurrences; `read` never writes. `published`, `quiet`, and
`rejected` are terminal, while `pending` stays replayable with its frozen intent. `recover` advances
the cursor over journals containing `published`, `quiet`, or `rejected` records; a claimed or pending
window is refused separately and never modified. A pending window therefore cannot be both present
and recoverable.

`backlog_publish` requires a non-empty title and body and therefore cannot record a quiet window. Without
this tool a replay would select a candidate for a window that already ended without publication, which
the one-finding contract forbids.

### D16. Publication record durability belongs to this change

The shared publisher's baseline writes an unfinished-create note before the external write and keeps
that note on every indeterminate `gh` result; no transport flag is added to `CommandResult` or
`command.ts`. A saved canonical issue number is authoritative for its fingerprint and is verified by
number first (author, marker, and labels), so losing a label or paging beyond the list cannot hide or
duplicate it. Without a saved number, the publisher searches open and closed issues first by the
labelled record scope and then, to prove absence before a create, by a complete **unlabelled
marker-only** issue search across the repository; the label is a scope hint, never the finding
identity. Absence is proven only by a complete search (a bounded full page does not prove it), and only
then clears the pending note under the publication lock (`withoutAbsentMarker`). Missing author data is
treated as `unknown`, never as a confirmed foreign author: a marker-bearing issue with incomplete
author data preserves pending and stops with a private diagnostic, while a confirmed foreign author is
not the app's publication. Confirmation of the create or that complete proof clear the note; a surviving
unfinished-create marker is confirmed rather than adopted from the list, so a retry counts once and adds
no comment. This change owns the tests and
documentation for that path because its one-finding contract depends on it, and closes the lost-answer
and new-occurrence behavior with the existing publisher suite. The fix MUST NOT change the fingerprint,
label, cap, or read-back contracts.

## Public issue contract

Use the following section order for both finding types.

1. Expected daily impact table with confirmed and estimated owner time, engineering time, measured
   resources, ranks, evidence quality, and cause confidence.
2. Selection rationale and a short anonymized candidate comparison.
3. Observed window, independent samples, occurrences, coverage, baseline provenance, and applicable
   formula with substituted values.
4. Root cause and reproduction, or the observed costly scenario and exact attribution gap.
5. Optimization direction or required measurement.
6. Checkable acceptance criteria.
7. Correctness, verification, privacy, and resource guardrails.
8. Related issues and active changes.

A recurrence comment preserves this order and includes previous and current observations, their delta,
and the change in affected tasks. Only a new unconfirmed occurrence adds an occurrence comment; a
confirmed occurrence and a lost-answer create reconciliation add no comment. Unsupported values remain
explicitly unknown.

Every public write passes the existing publisher sanitizer. Public evidence uses repository-relative
tracked paths and reproducible conditions. Keep secrets, local machine paths, session ids, quotations,
raw logs, and private operational references out of public content.

## Risks / Trade-offs

- Direct owner blocking may be unavailable. Estimated mode keeps the distinction visible.
- Missing dependencies can inflate recoverable-time estimates. Require a supported path or lower bound.
- Historical workloads can differ. Record comparison conditions and reject unsupported baselines.
- The initial thresholds can suppress rare problems or admit noisy ones. Calibrate with representative
  fixtures and observed workload distributions.
- A measurement gap can become an unbounded instrumentation request. Require observed cost and a
  specific blocked decision.
- A repeated delivery can reach GitHub after an interrupted write. Freeze one intent and reconcile it
  before retrying.
- The publication contract is shared by every backlog job. Keep the existing pending note, reconcile it
  on retry without changing the fingerprint, label, cap, or read-back contracts, and cover the
  lost-answer and new-occurrence cases in the publisher suite.
- Concurrent backlog changes modify the registry requirement. Reconcile their accepted requirements
  before synchronization and preserve unrelated scenarios.

## Risk posture

The change adds no credential, no external account, and no public write surface: publication reuses the
existing GitHub App installation token and the existing publisher. The new trust boundary is read access
to the owner's project session population. It is granted only to the scheduled job, scoped to the bound
main project and fixed windows, returns aggregates and counts, excludes research sessions, and never
returns a transcript, message text, tool arguments, a credential, or an absolute path.

Deployment model: one installation per machine, the automation checkout running the scheduled job, the
main checkout read-only, and private window records in the automation checkout's git-ignored
`.dsh/backlog/performance/`. No service, timer, dashboard, or second publisher is added, and the setup row
plus the job ship disabled.

Data-loss criteria: the only state this change writes is the window record. It is recreatable from the
next window's observations and never holds the only copy of a published finding, and no repository file,
profile, session store, or checkout is mutated.

Disclosure criteria: public content is limited to aggregates, relative tracked paths, and reproducible
conditions. The candidate register, factor evidence, rejected candidates, per-session references, and
local environment facts stay private, and the existing publisher sanitizer is the last boundary before
any GitHub write.

Correctness criteria: an unavailable measurement stays `unknown`, an unsupported dependency produces no
claimed saving, and an ungrounded candidate is excluded with a stated reason. The plan therefore cannot
silently invent a benefit, and the owner approval boundary is unchanged.

Review posture: this revision resolves the P1 findings of the prior whole-spec review and issue #57:
explicit missed-window recovery, an atomic frozen publication intent, one comment only for a new
unconfirmed occurrence, and the publisher durability baseline without a transport flag. None of them
changed the value model, the publication boundary, or the owner gate, so they are hardening rather than
a P0. A P0 would require a reproduction of a rubric class: an automation write without the owner review,
an approval label set by the automation, mutation of a profile or checkout, or an unbounded content
dump.

## Validation

The plan is checked by two intake-gate commands, each run once as a standalone foreground command
(the gate compares the command text exactly, so no pipe, suffix, or compound form qualifies):

```text
openspec validate add-performance-tuning-automation --strict
pnpm design:mockups:check add-performance-tuning-automation
```

The mockup check passes because `interface.md` records `mockup: none` and the change adds no user
interface. The strict validation must exit zero; the archive itself stays blocked until the parent
`add-backlog-automation` capability exists in the main specs, because this change's
`backlog-automation` delta modifies requirements the parent introduces.

## Migration / Rollback

Ship the new job disabled. Existing registry files retain their behavior. The owner provisions the
single required label, enables the job, and uses the existing backlog bootstrap or sync operation.

Disable the job and sync to remove its owned schedule. Preserve historical issues, private publication
records, pending evidence, and unrelated schedules. A package downgrade follows the setup's existing
rollback procedure.

Sync the backlog delta after the parent capability exists in the main specs. Reconcile any intervening
registry additions before applying the complete modified requirements.

## Round-four/five hardening (D3, D8, D10, D11, D12, D14, D16)

- **D3/D8 investigation confirmations**: `performance_evidence` accepts `confirmations` keyed by a measured
  candidate id. A confirmation supplies evidence fragments only — baseline, task-bound ownerWaits, task dependency
  graphs, evidence-referenced factors, verification, coverage, interval/acceptance, resources, or explicit
  D8 gap justification. The Host merges them with production observations, recomputes impact/gates, and
  rejects unmatched ids; it never accepts a prebuilt candidate, title, or verified status. A five-minute
  raw duration alone is never a gap. Gap exposure uses the sum of measured durations when available,
  never percentile × occurrences; ready gaps share the trimmed-field and 300000ms materiality floor.
- **D11/D12 evidence boundaries**: repeated reviews are matched by `record.runId` to the same run id even
  when that run has no final phase (duration stays unknown); no fallback to an earlier run. Vitest reports
  carry verifiable `sessionId`/`dshSessionId` origin; excluded origins/descendants are skipped, and a
  report without origin is skipped when exclusions exist or carries an explicit coverage limitation.
  Failure to list sessions for descendant exclusions fails workflows/reviews closed with zero
  observations and a diagnostic.
- **D14 schedule and window ownership**: claim and recover share the active-grid boundary after max(new
  DTSTART, newest boundary of active/previous schedules); empty recovery still leaves the first new
  recurrence claimable and far DTSTART shifts discard only active missed periods. Recovery uses the
  attempt's runStart. Freeze validates canonical title structure (non-empty letter-bearing component and
  mechanism, no date-only part), rejects non-publishable labels, and compares label sets canonically while
  preserving stored order for publication. Every external write during updateDraft (reopen, label edit,
  comment) and create rechecks the current owner, lease, caller session, and frozen logical run id before
  writing.
- **D16 reconciliation/publication identity**: full coverage is checked across issues, PRs, active changes,
  and private records before any partial remainder; a remainder is re-reconciled against existing work
  (including foreign-authored issues). Mechanisms require equal distinguishing significant tokens (generic
  `latency` ignored); intervals and numeric acceptance criteria compare at token boundaries so `7d` does
  not match `17d` and `samples>=5` not `samples>=50`; empty acceptance lists are missing fields, not
  wildcards. Canonical PRs with conflicting criteria suppress like issues; app ownership uses both
  `isAppLogin` forms. Unlabelled issue searches require complete title/body data; every pending entry being
  cleared keeps ambiguous app-authored title-without-marker evidence and its run slot; retry stops instead
  of duplicating. Lost-reply comments with incomplete authors preserve pendingEvents and send no duplicate.
- **D10/D14 verification and time**: word minima accept only numeral vocabulary (one..ten) and take the
  maximum across all numeric/word occurrences in sentence forms (`Collect five samples or more`,
  `minimum 3 observations and 5 runs or more`). Publisher tests inject a clock seam (`now`) rather than
  depending on Date.now/calendar date; production defaults to the real clock.

## Round-six hardening (D3, D8, D10, D11, D12, D14, D16)

- **D14 fresh clock at every authorization**: the publisher carries the `guardNow` clock function, not a
  frozen timestamp. Each `authorizeWrite` invocation evaluates it again, so lease expiry during GitHub
  list/read calls or between reopen and the next label/comment write refuses the operation before that
  write. The tool guard also evaluates `now()` on entry; direct `publishDraft` callers default to the real
  clock. Deterministic tests advance a mutable clock through fake reads.
- **D3/D8 confirmed critical path and criteria**: confirmations supply evidence fragments, and the Host
  gates an optimization as `critical-path-unproven` when its dependency graph is missing, empty, or unsupported, or its
  computed engineering impact is zero (for example a mandatory parallel operation dominates); such a
  candidate stays measured/quiet even with positive owner wait. Confirmation interval/acceptance are
  merged so the confirmation's interval/acceptance values are preserved, and differing values from another
  observation add explicit interval/acceptance conflicts and the `criteria-conflict` gate.
  Measurement-gap confirmations cannot
  supply trusted exposure numbers: `exposureMs`/`knownDurationsMs` from a confirmation are reset to zero
  and only measured durations may replace them by their sum; with no measured sum the gap is rejected.
- **D3 current-window repeats and clipping**: a confirmed baseline is also the baseline against which
  direct raw repeats from the seven-day recent source are counted, so one current observation plus two
  earlier direct observations yield samples=3 and can be verified in `current`. Confirmation owner waits
  pass through `clipObservation` with the window bounds; waits entirely before the window are removed and
  intersecting waits keep only their in-window recoverable tail.
- **D10/D14 title, criteria, and minimum boundaries**: freeze rejects mutable date/version/percent/rate/#rank
  tokens in either the component or mechanism while accepting the documented hyphen-separated examples;
  the interface and skill use the publisher's ASCII ` - ` separator consistently. Numeric criteria match at
  alphanumeric and decimal-fraction boundaries (`p95 <= 5` does not match `p95 <= 5.5`). Canonical PR
  criteria conflicts are checked before an eligible canonical issue comment/reopen. `remainderCovered`
  updates `gap.missingMeasurement` and `gap.acceptance` on the derived remainder candidate. Minimum phrases
  allow alphanumeric modifiers (`E2E`, `p95`) while rejecting standalone numerals/number words as modifiers
  and taking the maximum across occurrences.
- **D11 Vitest and hierarchy**: the index passes `expandExclusions(query)` to `readVitestMeasurements`, so
  descendant research sessions excluded via `sessionQuery` are skipped just like workflow/review records;
  unknown report origin remains fail-closed when exclusions exist. Missing session hierarchy still fails
  workflows/reviews closed with no observations.
- **D14/D16 section3 follow-through**: an app-authored or unknown-author issue with the stored unfinished
  create title but no marker keeps pending for each cleared entry; only confirmed foreign authorship is
  excluded. A pending occurrence comment whose matching app comment has no body is an incomplete read:
  pendingEvents is preserved and no duplicate is sent. `remainderCovered` checks all sources (issues
  including foreign canonical measurement issues, pullRequests, full active changes, full private
  records) using the remainder's own mechanism/missingMeasurement and acceptance, updating
  `gap.missingMeasurement` and `gap.acceptance`. Freeze additionally rejects ranks, durations, years, and
  version/percent tokens in either title part while preserving `claimed`. Minimum parsing handles shared
  introductory operators and mixed digit/word coordinated counts (`minimum 3 observations and 5 runs`,
  `at least 3 observations and no fewer than five runs`) taking the maximum (4 pending, 5 improved).
- **D16/D14 final section3 additions**: `completeAuthorLogin` classifies empty, malformed, slash-ended and
  `app/` without a name as unknown, so marker-lost pending creates survive GitHub CLI 2.97 incomplete
  author responses. Comment authorization uses `commentAuthorState`: bare original GraphQL app login
  (`dsh-agent`) is confirmed only with `viewerDidAuthor:true` (or otherwise recognized app identity);
  without that evidence a bare app-slug login stays unknown and a pending comment is not resent, while a
  confirmed foreign author is not app-authored. Terminal window transitions (including expired-pending
  reconciliation to published on a new claim) retain the request/previous `report` reference and merge
  `researchSessions` before both recovery branches so the second session is never lost. Remainder
  suitability requires non-blank mechanism and every acceptance criterion, and re-applies
  `measurementGapQualifies` to the selected remainder measurement for active changes and private records;
  remainder coverage conflicts reuse all-source canonical issue/PR checks. Operators `no fewer than` /
  `not less than` and `minimum:`/colon forms participate in the shared digit/word count grammar, as do
  reverse colon forms (`Samples: >= 5`, `runs: ≥5`) alongside lower minima (`at least 3 samples`), taking
  the maximum so four observations stay pending and five improve. Pending occurrence comments with an
  unreadable body and possible app authorship preserve pendingEvents; marker-lost creates with absent
  author remain unknown and pending too.
