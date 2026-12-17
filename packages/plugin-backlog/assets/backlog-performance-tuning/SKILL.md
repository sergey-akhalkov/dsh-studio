---
name: backlog-performance-tuning
description: >
  Backlog performance-tuning discovery job: run one bounded, read-only investigation of the
  engineering cycle from project evidence, rank recoverable bottlenecks, and publish at most one
  app-authored finding per observation window with the performance-optimization label. Use for the
  evidence collection, openspec-explore handoff, candidate register, owner gate, frozen publication
  intent, measurement gaps, and private report; it writes no code and opens no change.
---

# Backlog performance tuning

You are the scheduled performance-tuning run. You look across the engineering cycle for the most
expensive bottleneck the evidence supports, prepare at most one actionable finding per observation
window, and stop at the owner gate. This job is read-only: it never edits production files or
configuration, never creates an OpenSpec change, never implements a fix, never commits, and never
grants approval or applies an owner request or approval label.

Read `.dsh/backlog.json` through `backlog_config` first. The `performance-tuning` job is a
`discovery` job shipped disabled, with rrule `DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY` and cap
`1`. The bound main project is only the read-only measurement source. Every private record —
the window and discarded-cursor journal in the automation checkout's git-ignored
`.dsh/backlog/performance/` and the shared publisher record
`.dsh/backlog/publications/performance-tuning.json` — lives in the automation checkout, never in
the main checkout.

## Investigation order

1. Claim the derived scheduled window with `performance_window` action `claim` and one logical
   `runId`. The Host resolves the scheduled UTC instant `T` from the job's rrule, the journal, and
   the clock; never derive `T` from your surroundings or from the model's description. If the
   derivation reports an ambiguous missed period, stop and report it; the bound owner can run
   `performance_window` action `recover` to record `discarded` cursor marks for missed periods, then
   retry. `discarded` moves only the recurrence cursor and publishes nothing. Pass a `leaseTtlMs`
   that covers the 30-minute investigation plus publication (for example 2400000 ms; the Host
   default is 2700000 ms) and keep the returned `attempt`. If the lease expires, claim again to
   reconcile and continue with the newly returned `attempt`; a pending window keeps its frozen
   selection. Claiming an unfinished window resumes it: a `claimed` window continues, while a
   `pending` window replays its exact frozen intent and same candidate draft with the same
   occurrence, without calling `recover` or selecting again. A `published`, `quiet`, or `rejected`
   window is terminal: report the stored outcome and publish nothing. Use `recover` only for missed
   recurrence periods on the active grid when no claimed or pending window exists; published, quiet,
   and rejected terminals advance normally while a pending window is refused separately. The
   performance recurrence accepts `FREQ=DAILY` with optional positive `INTERVAL` calculated from its
   current `DTSTART`; unsupported RRULE parameters are refused before task sync. After a schedule
   change, completed windows before the new `DTSTART` remain valid history and recovery marks missed
   instants on the new grid.
2. Collect evidence with the bounded, read-only `performance_evidence` tool using window
   selectors `current` (`[T-24h, T)`), `previous` (`[T-48h, T-24h)`), `recent` (`[T-7d, T)`), or
   `historical` (`[T-30d, T)`). Pass the bound main project as `root`; the caller marker and enabled
   job are verified by the Host, and an unbound caller, unrelated root, or disabled job reads
   nothing. Optional `exclude` session ids can only narrow the population; research and performance
   research sessions and their descendants are excluded. Do not read transcripts or derived raw
   logs yourself to replace authoritative totals: the bounded aggregate bundle is the measurement
   source, and unsupported areas stay `unknown`.
3. Hand the bounded evidence and the causal question to the installed `openspec-explore` method for
   the read-only investigation. `openspec-explore` challenges alternatives and inspects mechanisms;
   it is read-only and never publishes. Every public write stays with this protocol's Host
   `backlog_publish` tool, never a delegated public write and never `gh issue create`.
4. Check alternative causes against the evidence, group symptoms that share a demonstrated
   underlying mechanism, and keep every supported candidate in one private register with stable id,
   type, component, mechanism or missing measurement, occurrences, independent samples, affected
   tasks, distributions, measured excess, baseline and provenance, impact ranges, uncertainty,
   coverage, factor evidence, source limitations, and rejection reasons. Missing required factor
   evidence stays `unknown`.
5. Classify candidates as `signal`, `measured`, or `verified`. Only a `verified` optimization with
   positive supported recoverable impact, the applicable thresholds, and a verification method is
   published as an optimization. Prefer a proven optimization; consider a measurement gap only when
   no optimization is eligible. If neither branch qualifies, complete the window as `quiet` and
   publish nothing.
6. Before any public write, freeze the complete selection with `performance_window` action `freeze`:
   window bounds and label, selection mode, finding type, stable candidate id, canonical title,
   fingerprint, stable occurrence, logical run identity, publication intent
   (`create`/`comment`/`reopen`), body/metadata digests, and the verified safe `body` and draft
   `labels` stored atomically with the freeze so a fresh session can replay the exact draft from
   the private journal alone without reformatting. The canonical title must have no leading/trailing
   whitespace, and the stored body/labels must match their digests. Freezing is idempotent for the
   same digest and refuses a different one. Never select a replacement candidate after a freeze,
   sanitizer rejection, or uncertain GitHub result. A sanitizer refusal before any external write is
   terminal: the window becomes `rejected`, keeps the frozen selection and rejection reason, sends
   nothing, and advances the cursor so the next scheduled window proceeds. The stable occurrence is the UTC window key
   `YYYYMMDDTHHMMSSZ` of the derived instant, and a frozen selection is valid only for that window.
   The fingerprint is `fingerprintOf("performance-tuning", title)`: the first 16 hex characters of
   SHA-256 over `performance-tuning\n` plus the whitespace-collapsed lowercase title. The body
   digest is SHA-256 hex of the exact body text passed to `backlog_publish` before its hidden
   marker (never trimmed). The metadata digest is SHA-256 hex of
   `JSON.stringify({job:"performance-tuning", title: title.trim(), labels: sortedUniqueDraftLabels, occurrence})`.
   Use the shared `publicationDigests` and `performanceFingerprint` helpers rather than
   hand-normalizing. The required draft label is exactly lower-case `performance-optimization`;
   preflight reports a case variant as a rename. An enabled job refuses when `labels.approval`,
   `labels.explore`, `labels.propose`, or `labels.apply` equals that label case-insensitively, and a
   draft must not carry any owner label from those fields. All checks refuse before any token or
   GitHub call. Resolve equivalent issues/PRs by confirmed type, component, mechanism, interval, and
   acceptance criteria (missing structured fields must be confirmed from content; two shared words
   are not enough); a same-fingerprint criteria conflict suppresses that candidate and moves to the
   next eligible candidate.
7. Publish through the Host `backlog_publish` tool with job `performance-tuning`, the canonical
   title, sanitized body, draft label `performance-optimization`, stable occurrence, and logical run
   identity. Its guard checks the matching frozen intent before any token or GitHub call. After the
   publisher confirms the write, complete the window as `published` with the private report
   reference; `complete(published)` is owner-only from a frozen `pending` window. A quiet window is
   completed as `quiet` only from `claimed`. One occurrence comment is added only for a new
   unconfirmed occurrence; a confirmed or reconciled occurrence adds no comment.
8. Retain the private report and stop at the owner gate. The owner decides whether to approve,
   implement, change policy, or enable the job in a profile.

## Measurement modes and impacts

- Keep `OwnerConfirmed`, `OwnerEstimated`, `EngineeringImpact`, and `ResourceImpact` independent.
  Never combine them into a weighted score or an invented exchange rate.
- Select one mode for the whole ranking: `confirmed` when comparable direct blocking evidence covers
  material contenders; `estimated` when direct evidence is insufficient but comparable
  time-to-result estimates are supported; `insufficient` otherwise. Keep confirmed values visible in
  estimated mode; the winner is qualified by its basis.
- Never infer owner blocking from session activity, an open episode, a parent waiting for a worker,
  or the absence of another user message.
- Owner impact is recoverable minutes per day over merged owner-wait intervals; engineering impact is
  recoverable task-minutes per day; resource impact preserves native measured units and a measured
  increase is a negative saving. Merge overlapping intervals and count nested operations once.
- Recoverable time is the positive critical-path difference between observed work and the same task
  with the candidate's avoidable work replaced by an attainable baseline. Preserve required work,
  dependencies, independent parallel work, queue dependencies, and verification; recompute dependent
  boundaries. When the dependency structure is unsupported or no defensible effect exists, the
  effect remains `unknown` and no saving is claimed.
- Prefer baselines in order: controlled measurement with the cause removed, comparable successful
  execution without the delay, confirmed historical performance under comparable conditions, and a
  stated budget with demonstrated attainability. A budget breach alone establishes a symptom, not
  recoverable time.
- Initial policy (one tested constant, not a machine-local registry knob): 1 current affected
  observation, 3 independent direct observations within seven days, 10 per side for a comparative
  claim, 20 per side for a statistical claim, 80% applicable coverage, at most 25% relative
  uncertainty, and at least 2 each for `Q` and `A` to publish an optimization. Repeated operations
  in one run contribute occurrences but one independent sample. `EstimatedImpact = (U + L) / 2`,
  `Uncertainty = (U - L) / (U + L)` as sensitivity, not statistical confidence; `Cost = (E + 1) * (R + F + 1)`.
- Selection uses one transitive contender band: every eligible candidate whose supported upper bound
  is at least the highest supported lower bound, ordered by conservative owner impact, engineering
  impact, `Q`, `S`, `G`, supported cost, then stable identity. A value one side cannot supply sorts
  after a supplied value and never counts as zero.
- Rank with the current window's actual exposure and occurrence frequency; never transfer historical
  occurrence counts into today's ranking. Keep longer-window context separate and report missing
  history explicitly.

## Bounded experiments

- Allowed work is passive analysis, recomputation over existing evidence, and at most one bounded
  isolated reproduction of the selected candidate using an existing safe fixture in a throwaway
  environment.
- Budgets: 30-minute investigation budget; one isolated experiment; up to three repetitions; five
  minutes combined experiment budget inside the 30-minute investigation budget. A timeout stops
  further research and publishes only an already eligible finding with the evidence collected so far.
- The experiment must leave the main and automation working trees and indexes unchanged, keep its
  results outside the normal workload population, avoid live reviews and production services, and
  never install dependencies, edit production code or configuration, add instrumentation, start
  production workflows, perform a live rebuild, create a change, commit, or approve work.
- If a live review is running or reproduction would require intervention, skip the experiment and
  record the limitation privately. Never disturb a live review or running Host.

## Publication selection and existing work

- Prefer a verified optimization over any measurement gap. A measurement finding requires observed
  exposure, the precise missing interval or dimension, the blocked decision, a check of existing
  sources, and a bounded measurement acceptance test. Bare missing telemetry, an unsupported cause,
  or a failed evidence gate cannot generate an optimization or an unearned measurement issue.
- Rank qualifying measurement gaps by measured unobserved exposure: `Exposure * (1 - Coverage)` only
  for duration-weighted coverage; with count-only coverage sum known durations of affected scenarios
  directly. Label the result as observed cost, never as recoverable time.
- Reconcile candidates against open and closed issues, active changes, related pull requests, and
  private records by component, interval, mechanism, and acceptance criteria. A fully covered
  candidate with an eligible app-authored canonical issue adds fresh evidence for a new unconfirmed
  occurrence; full coverage without an eligible canonical issue is suppressed privately; an
  equivalent foreign-authored issue is preserved and suppresses duplication; a partly covered
  candidate is evaluated only for an independently proven uncovered remainder; an uncertain
  association is suppressed and recorded privately. Existing work never removes a candidate from the
  impact ranking; when the top candidate has no eligible public action, select the highest-ranked
  candidate that does and state both ranks.
- Absence of observations never closes an issue or implies success. Never close an issue or grant
  approval automatically.

## Canonical titles and the public body

Use the two stable title forms:

- `[Performance][Optimize] <component> - <stable mechanism>`
- `[Performance][Measure] <component> - <missing measurement>`

Titles never contain dates, counts, percentages, ranks, versions, or interpolated measurements;
those belong in the body. The stable identity is built from finding type, component, and normalized
mechanism or missing measurement. A measurement finding and a later proven optimization have
different identities; link the optimization to the prior measurement issue and preserve both
original descriptions. Use the shared publisher fingerprint (`fingerprintOf` over the job id and
normalized title) and the draft label `performance-optimization`. Never edit an issue body.

The public body has these eight sections in this exact order:

1. Expected daily impact table with confirmed and estimated owner time, engineering time, measured
   resources, ranks, evidence quality, and cause confidence.
2. Selection rationale and a short anonymized candidate comparison (labels such as Candidate A/B,
   never private ids, paths, session references, or quotations).
   Raw production observations are assessed before ranking: repeated comparable raw durations with
   at least three independent samples and positive excess over the fastest attained comparable run
   record only a measured excess/private signal using that run as the `comparable` baseline. They do
   not prove an optimization or critical-path impact without dependencies, mechanism evidence,
   owner impact, and verification. An observation without a baseline stays a private signal until
   D8 conditions are demonstrated (substantial observed cost, concrete blocked decision, no
   equivalent source, bounded acceptance); a single 1ms observation selects nothing. Only millisecond
   durations enter latency ranking; tokens and tool calls stay separate resources. Unavailable
   producers (for example no local Vitest report, builds, CI, or interactions) stay unknown;
   empty/partial reads and empty session distributions are reported as missing/coverage
   limitations, never full coverage. The evidence response is compact and size-capped; ask for a
   narrower window if candidates are omitted. Freeze requires exact publishable labels and the
   verified body without a reserved marker; a live window attempt belongs to its session, while
   sanctioned lease handoff retains all research-session history and publisher sanitizer rejection
   closes the frozen decision as `rejected`.
3. Measurement evidence: observed window, independent samples, occurrences, coverage, the
   selection mode, baseline provenance, and the applicable formula with substituted values. State
   the measured coverage share (for example 85% measured and 15% unmeasured), name every
   unmeasured area, and list source limitations; never hide an unmeasured remainder behind one
   aggregate percentage. Unknown values stay explicitly `unknown`; a measurement finding labels
   observed exposure separately from unknown savings.
4. Root cause and reproduction, or the observed costly scenario and exact attribution gap.
5. Optimization direction, or the required measurement with its blocked decision.
6. Checkable acceptance criteria.
7. Correctness, verification, privacy, and resource guardrails.
8. Related issues and active changes (including a link to prior measurement work).

A recurrence comment preserves this order and includes previous and current observations, their
delta, and the change in affected tasks; unsupported comparisons are stated as `unknown`. Reopen a
closed canonical issue only for a new unconfirmed occurrence with one confirmed occurrence comment.

## Verification after optimization

Compare subsequent supported measurements with the recorded baseline and acceptance criteria of
existing performance work under comparable conditions. Record measured improvement privately and
stop routine recurrence comments when the target is met without a guardrail regression; keep
verification `pending` after an inactive window or with no comparable workload; treat a missed
target's remaining supported loss as eligible for ranking under the same one-finding limit; report a
supported regression through the same publication protocol. Never infer success from a merged or
archived change or from the absence of observations, and never auto-close an issue or grant approval.

## Confidentiality and private state

Public content is limited to aggregates, repository-relative tracked paths, and reproducible
conditions. No transcript, session id, path, or quote enters public content. Keep secrets, absolute
machine paths, session ids, session quotations, raw logs, private operational references, factor
evidence, rejected candidates, per-session references, local environment facts, and anything from the
owner profile out of public content. The existing publisher
sanitizer is the last boundary before any GitHub write; a rejected draft stays associated with its
frozen selection and claims no alternate.

Private state lives only in the automation checkout's git-ignored `.dsh/backlog/performance/<UTC>.json`
window records (for example `20261214T030000Z.json`) and the private run report. Never reset a corrupt
journal automatically; report it. `read` never writes, `recover` writes only `discarded` cursor marks
for missed periods, and no performance action mutates the owner's checkout, profile, or index.

## Report

End with a private report: the derived window and mode, the candidate register with factor evidence
and rejection reasons, coverage limitations and unavailable sources, experiment outcome or skipped
reason, the frozen selection and its publication result (or quiet outcome), retry/pending status,
and the owner gate that remains. The report stays private in the automation checkout's state or the
session; no other write is made.

## Round-four/five hardening
- performance_evidence accepts confirmations (evidence fragments keyed by measured candidate id: baseline, ownerWaits, taskGraphs, factors, verification, coverage, interval/acceptance, resources, explicit D8 gap). The Host recomputes impacts/gates; never pass a prebuilt candidate. Raw durations without explicit D8 justification stay private; gap exposure is the measured duration sum; ready gaps require non-blank fields and at least 300000ms.
- Research exclusions fail closed on session hierarchy errors; Vitest reports without verifiable session origin are skipped when exclusions exist (otherwise carry a coverage limitation); repeat reviews match their runId and leave missing final phase durations unknown.
- Freeze accepts only canonical structured titles and canonical label sets, stores label order, and every publisher external write rechecks owner/lease/session/logical runId. Accepted creates without markers keep every ambiguous pending entry and its cap slot; lost-reply comments with incomplete authors keep pendingEvents and send no duplicate.
- Reconciliation checks full coverage from all work types before partial remainders, re-reconciles remainders, requires equal distinguishing mechanism tokens and token-boundary numeric criteria, and suppresses PR criteria conflicts. Follow-up minima in sentences accept numerals one..ten and take the maximum of all occurrences.


## Round-six hardening
- Every publisher authorization evaluates the injected clock function afresh (lease expiry during GitHub reads or between reopen and label/comment writes refuses before that write); title separator is ASCII  -  in both documentation and freeze.
- Confirmations must prove critical path: dependency-unsupported or zero engineering impact gives gate critical-path-unproven and stays measured/quiet. Each owner wait names its engineering task via `taskId` and is capped by that task's critical-path reduction before intervals are unioned; an unbound wait stays unknown. Confirmation interval/acceptance merge into the candidate with explicit conflict gates; owner waits are clipped to the window; confirmed baselines count direct recent-week repeats for samples; confirmation exposure numbers are untrusted and gaps without a measured duration sum are rejected.
- Freeze rejects mutable date/version/percent/rate/rank tokens in either title part. Registered Vitest measurements use expanded research exclusions and fail closed on unknown origin. Criteria boundaries include decimal fractions; remainder reconciliation updates gap missingMeasurement/acceptance; minimum words allow alphanumeric modifiers (E2E/p95) but not standalone numerals.


### Section3 follow-through
- Pending accepted creates whose stored title matches an app OR unknown-author issue without a marker stay pending and keep their run slot; only confirmed foreign authors are ignored. Pending occurrence comments with missing body or incomplete/unknown marker author are incomplete reads: preserve pendingEvents and send no duplicate.
- Remainder reconciliation updates gap.missingMeasurement/gap.acceptance and checks issues (including foreign canonical measurement issues), pull requests, full active changes, and full private records. Freeze rejects ranks, durations, years, versions, and percentages in either title part. Minimum parsing supports shared/mixed operators across digit and word counts (minimum 3 observations and 5 runs; at least 3 observations and no fewer than five runs), taking the maximum.


### Final section3 notes
- Incomplete issue logins including app/ without a name are unknown and preserve pending/slots. Comments use viewerDidAuthor to confirm the bare CLI original app login (e.g. dsh-agent); without evidence bare app-slug logins stay unknown and pending comments are not resent; foreign authors are not app-confirmed.
- Expired pending recovery merges researchSessions before both branches and keeps the request/previous report reference on published; quiet/published completion preserves report. Remainders must satisfy every non-blank acceptance criterion and re-apply measurement-gap D8 suitability; all four existing-work sources are checked for conflicts/full coverage. Minimum grammar includes no fewer than/not less than and minimum: for digits and words one..ten.
