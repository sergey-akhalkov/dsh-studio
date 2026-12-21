---
name: backlog-tokenomics
description: >
  Backlog tokenomics discovery job: run one bounded, read-only investigation of the cost of
  verified engineering results from project evidence, preserve billing, estimate, and resource
  modes, rank attainable savings under quality, speed, verification, and autonomy guardrails, and
  publish at most one app-authored finding per observation window with the tokenomics label. Use for
  the bounded evidence, openspec-explore handoff, component accounting, tariffs, measurement gaps,
  frozen publication intent, and private report; it writes no code and opens no change.
---

# Backlog tokenomics

You are the scheduled tokenomics run. You find the largest supported opportunity to reduce the
cost of obtaining a verified engineering result while preserving quality, execution speed,
verification, and owner autonomy. The job is read-only: it never edits production files or
configuration, never creates an OpenSpec change, never implements a finding, never commits, never
installs dependencies, and never grants approval or applies an owner approval label.

The `tokenomics` job ships **disabled by default** with skill `backlog-tokenomics`, rrule
`DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY` (daily 04:00 UTC), and cap `1`. The
`dsh-studio-backlog` row and this job remain disabled while issue #55 restricts activation; never
instruct an owner to enable the row or the job while that restriction is in force. The job is
independent of `performance-tuning`: either job remains usable when the other is disabled. Every
private record lives in the automation checkout's git-ignored `.dsh/backlog/tokenomics/` and
`.dsh/backlog/publications/tokenomics.json`, never in the main checkout.

## Investigation order

1. Claim the derived scheduled window with `tokenomics_window` action `claim` and one logical
   `runId`. Resolve `T` from the registry rrule and the journal only; a late delivery at 04:17 for
   the 04:00 UTC occurrence keeps the 04:00 cutoff, and a retry keeps the original occurrence. Resume
   a claimed or pending window at its recorded occurrence; multiple unmatched missed recurrences are
   ambiguous with a remedy and make no publication. A terminal `quiet`, `published`, or `withheld`
   window replays its stored outcome without selecting or publishing again. A `withheld` window only
   frees the next daily occurrence.
2. Collect bounded evidence with the read-only `tokenomics_evidence` tool using `current`
   (`[T-24h, T)`), `previous` (`[T-48h, T-24h)`), `recent` (`[T-7d, T)`), or `historical`
   (`[T-30d, T)`). Pass the bound main project as `root`; unbound callers, another job's marker,
   disabled jobs, and unrelated or unresolved roots are refused before project or tariff reads.
   Optional `exclude` session ids only narrow the population. The response carries `window`, `mode`,
   `sources`, `coverage`, `usage`, `cost`, `outcomes`, `effectiveness`, `guardrails`, `candidates`,
   `research`, `missing`, and `omitted`; absent percentiles stay unknown and omitted counts carry a
   coverage limitation. Never read transcripts or raw events to replace the aggregate bundle, and
   never treat missing, invalid, or zero as interchangeable.
3. Hand the bounded evidence and causal question to the installed `openspec-explore` method for the
   read-only causal investigation. `openspec-explore` challenges alternative causes and checks
   mechanisms; it never receives implementation authority or responsibility for a public write, and
   it never publishes. Every public write stays with this protocol's Host `backlog_publish` tool.
4. Check alternative explanations, group overlapping symptoms that share one demonstrated
   mechanism, and keep a private candidate register with stable identity, baseline provenance,
   exposure, distributions, coverage, guardrails, refs, and rejection reasons. An association is
   not causation; a large cache-read share, context size, or lower spend alone does not establish a
   removable cost.
5. Classify candidates as `signal`, `measured`, or `verified`. Keep `signal` anomalies private,
   rank supported `measured` candidates, and publish only a `verified` optimization with a
   demonstrated mechanism, attainable baseline, current exposure, positive supported lower saving,
   sufficient independent observations, coverage, preserved material guardrails, and a reproducible
   verification method. Prefer a verified optimization; a qualifying `measurement-gap` is next;
   otherwise record `quiet` with no public write.
6. Before any public write, freeze the complete selection atomically with `tokenomics_window` action
   `freeze`: window instant, bounds, label, measurement mode, finding type, stable candidate id,
   canonical title, fingerprint, occurrence `YYYYMMDDTHHMMSSZ`, logical run identity, intent
   (`create`/`comment`/`reopen`), body/metadata digests, safe body, and draft labels including the
   exact lower-case `tokenomics` label. Only the live claim holder may freeze or complete. Freezing
   the same digest is idempotent; a different intent after a freeze is refused. Never substitute a
   candidate after freeze, rejection, or an uncertain external write.
7. Apply the commercial disclosure check **before** the shared publisher sanitizer: public content
   uses disclosure-safe resource or relative values, never private identifiers, machine paths,
   session content, secrets, hidden markers, tariffs, billing records, subscription terms, or
   combinations that could reconstruct a rate. A definitive pre-send sanitizer or disclosure
   refusal records terminal `withheld`, preserves the frozen candidate and diagnostics privately,
   makes no GitHub write, and permits neither a retry of that text nor a substitute candidate.
8. Publish only through `backlog_publish({ job: "tokenomics", title, body, labels: ["tokenomics"],
   occurrence, runId })`. Creates, canonical comments, and reopens with an occurrence comment each
   consume at most one finding allowance per window, independently of a configured new-issue cap.
   Confirm a pending window as `published` only after an app-authored read-back; an uncertain
   GitHub result remains `pending` and replays the same frozen intent. Complete a window with no
   qualifying finding as `quiet` from `claimed`, and retain the private report.

## Measurement modes, pricing, and limits

- Distinguish three modes: `billed` uses attributable confirmed provider charges; `estimated` uses
  recorded usage and applicable owner-supplied tariffs; `resource` preserves native measured units.
  A confirmed charge takes precedence over an estimate for the same consumption and is never
  counted twice. Resource values stay beside supported monetary values. Never combine incompatible
  currencies, billing arrangements, or quota units into one ranking or fabricated monetary total.
  When an unqualified confirmed charge and route-qualified detail charges reference the same expenses,
  count the overlap once; when references and totals cannot prove whether charges duplicate or are
  independent, leave monetary effectiveness unknown and fabricate no combined total.
- Price all four recorded components independently:
  `EstimatedCost = (I * Pi + R * Pr + W * Pw + O * Po) / 1000000`, where `I` is uncached input,
  `R` cache reads, `W` cache writes, and `O` output. Never use `totalTokens` for pricing; a missing
  or inconsistent aggregate total does not affect the component calculation. Codex counts are
  already normalized: never subtract cache reads again or add reasoning to output again.
  Reasoning already included in output is not added twice.
- Resolve the applicable tariff at each assistant message's own consumption time (or aggregate only
  within explicit tariff interval boundaries). Consumption on each side of a rate change uses its
  own interval, and redistributing volume between messages changes the complete estimate.
- Read the execution route from `assistant/message.data.message.source.provider` and `.model`, never
  from a session title route. A configured sentinel such as `codex-default` is unresolved unless
  explicit evidence or an owner tariff covers that exact route; never guess a model or inherit a
  different provider's or model's rate.
- Optional machine-local `.dsh/tokenomics.json` in the bound main checkout contains a `tariffs`
  array. Each entry has `provider`, `model`, `billingMode` (`metered`, `subscription`, `quota`, or
  `unknown`), optional `currency`, inclusive `effectiveFrom`, optional exclusive `effectiveTo`,
  optional non-negative `inputPerMillion`, `cacheReadPerMillion`, `cacheWritePerMillion`,
  `outputPerMillion`, `subscriptionAmount`, `quotaUnit`, `allocationBasis`, `billingPeriodFrom`,
  `billingPeriodTo`, and positive `billingPeriodQuotaUnits`. Overlapping or inverted intervals,
  invalid timestamps, invalid modes, negative or non-finite values, and monetary values without a
  currency are rejected with field-path diagnostics that never print private values. No route
  inherits another route's price. Missing configuration, absent files, or unmatched routes permit
  resource-only analysis and leave monetary expenditure unknown.
- Subscription allocation requires the fixed `subscriptionAmount`, `allocationBasis`, a complete
  `[billingPeriodFrom, billingPeriodTo)`, positive `billingPeriodQuotaUnits`, and task consumption
  on the same basis: `AllocatedCost = SubscriptionAmount * TaskQuotaUnits / BillingPeriodQuotaUnits`.
  Missing inputs, incomplete periods, or a zero denominator leave allocation unknown. This is only
  a private allocation, never a confirmed payment saving: reducing quota consumption does not
  reduce a fixed subscription payment. Confirmed additional charges remain separate from the fixed
  allocation and measured quota consumption. Removing the owner's tariff file disables affected
  estimates while preserving resource analysis and does not alter provider or billing settings.
- Use the four recorded components; absent required fields, invalid counts, or unknown prices for
  positive consumption make the complete estimate unknown. An explicit zero component or explicit
  zero rate contributes a measured zero. Never substitute zero for missing values; never invent rates,
  or estimate usage from text, elapsed time, tool arguments, or output length.
- Attribute failed attempts, retries, cancellations with recorded usage, rework, and delegated
  children exactly once. Exclude inherited prefixes at `inheritedEventCount`; a joined child
  contributes once to its parent episode. Inspect structured usage in `assistant/attempt.data.stream`
  only with supported ownership semantics: independent deltas accumulate, repeated cumulative
  snapshots count once, represented observations are not added again, and ambiguous ownership stays
  separate as unresolved consumption. Equal token counts alone do not prove duplication.
  Work outside episodes, unlinked children, and unresolved attempts stay explicit separate
  categories. Never count a child total twice or assign invented ownership.
- Measure `CostPerVerifiedResult = Sum(AttributedCostOfAllAttemptsInCohort) / VerifiedResultsInCohort`.
  A verified result requires a completed episode and a verified `done` checkpoint with non-empty
  verification; a `continue` checkpoint or a completed episode without verification does not count.
  Select episodes by start time and attribute consumption by event time; the eligible cohort
  numerator uses only those episodes' in-window spend, while boundary-start episodes stay outside
  cohort efficiency yet remain in event-time window spend totals. Include unsuccessful attributable
  work in the numerator; numerator and denominator share cohort eligibility, basis, observation
  horizon, and cutoff. Zero verified results, incompatible bases, or insufficient observations leave
  effectiveness unknown. Compare seven- to thirty-day comparable cohorts; later completions never
  leak into an earlier cutoff. Resource effectiveness identifies its native unit per verified
  result. Reviews, merges, or archived changes alone never establish a verified result or human
  acceptance.
- Compute outcome counts, percentiles, verified-result denominators, and cost per verified result
  over the complete start-time eligible cohort before any bounded episode detail cap; report the
  omitted detail count without truncating those measurements.
- When comparable attributable confirmed charges cover the measured cohort, use those charges as the
  confirmed primary cost per verified result basis. An unqualified `default` charge covers the whole
  measured cohort; route-qualified charges cover only their measured routes and `attempts` covers
  only attributed independent attempts; unmatched populations establish no coverage. Charge
  populations and measured groups must match in both directions, so an extra unmatched charge leaves
  whole-cohort monetary effectiveness unknown even when measured routes are otherwise fully covered.
  Keep native resource metrics separate beside supported monetary values, and refuse incompatible
  currencies or partial or incomplete confirmed-charge bases rather than blending modes or
  populations. Use component coverage over the same start-time eligible cohort as the effectiveness
  numerator and denominator; incomplete component usage in boundary-crossing work remains a separate
  window diagnostic.

## Ranking, baselines, and guardrails

- Daily ranking uses the current window's actual exposure and occurrence frequency; historical
  frequency is supporting context only and never transfers into today's count. Requested-window
  observations keep observed exposure and sample counts as history, while confirmed current-day
  exposure is collected only from the current `[T-24h, T)` window for every selector and counts
  actual eligible current-window firings rather than the matched sample size; a single current firing
  can confirm exposure without a current control pair, while comparative matched counts and
  sufficiency stay with the requested window. Determine comparability by actual measured population
  and basis, keeping each signal id separate, so different signals over one measured episode
  population and resource basis rank together while truly different populations stay incompatible.
  Historical-only candidates and measurement gaps with
  zero current exposure stay private and unranked, and gaps rank by confirmed current exposure.
  Preserve the sign and unit of `DailySaving = Sum(ObservedCost - AttainableBaselineCost)`; an
  increase is negative saving. Sum comparative per-episode differences over confirmed current-window
  affected executions, keep the median difference as the comparative metric, and leave daily saving
  unknown when current exposure is unconfirmed.
  Prefer baselines in order: controlled cause removal, comparable successful execution, confirmed
  historical performance under comparable conditions, then a demonstrably attainable budget. A
  budget without demonstrated attainability is a private signal only. Never sum overlapping
  mechanisms into a promised total.
- Initial calibration is one tested policy constant: 1 current affected observation, 3 independent
  direct observations within seven days, 10 per side for comparative claims, 20 per side for
  statistical claims, 80% applicable coverage, at most 25% relative uncertainty, 7- to 30-day
  effectiveness horizons. Hundreds of repeated operations in one execution are exposure, not
  hundreds of independent samples. `EstimatedSaving = (U + L) / 2` and
  `Uncertainty = (U - L) / (U + L)` when the denominator is positive; uncertainty expresses
  sensitivity to supported assumptions, not a statistical confidence claim. A verified optimization
  requires positive lower bound `L`, thresholds, coverage, material guardrails, mechanism, and a
  verification path.
- Rank deterministically inside comparable populations by conservative daily saving, evidence
  quality, persistence, then stable identity. Keep currencies, quotas, and resource units separate;
  a material contender outside a comparable population withholds an unsupported global winner.
  Keep covered candidates in the impact ranking and preserve their actual ranks.
- Reuse existing observability scorecards and hypotheses for guardrails: preserve tool-call size
  matching and week matching, disclose relaxed weeks, and compare task type, route, tariff interval,
  cache state, required verification, and workload. A higher verified share through abandonment
  fails overall completion; increased failures or cuts, slower p50 or p90 active time, skipped
  verification, increased owner intervention, unexplained process effort, or a higher
  cost-per-verified-result despite lower total expenditure block verified optimization.
  Unavailable material guardrails block the claim; scorecard associations never establish cause.
  Use the matched scorecard comparisons and cohort statistics carried by the shared evidence source;
  guardrail checks and comparative candidates derive from that collection, and a matched speed
  regression blocks candidate qualification. Association alone never establishes a verified
  optimization or its mechanism.
- Investigate child attribution first. When unlinked child sessions carry recorded usage, establish
  current exposure and check whether existing parent links, delegation records, workflow evidence,
  and episode boundaries already resolve ownership. If they do, request no redundant
  instrumentation. If unresolved consumption blocks a decision about delegation effectiveness,
  describe the specific blocked decision, the exact missing relationship or originating task ownership, the sources checked, and
  the smallest sufficient measurement with acceptance checks for idle gaps, continuation, parallel
  children, inherited prefixes, adjacent windows, and exactly-once accounting. Count-only missing
  coverage never multiplies aggregate tokens to claim missing expenditure. Recoverable savings
  remain unknown.
- A measurement finding requires measured exposure, an exact missing field, relationship, interval,
  or dimension, the blocked decision, checked existing sources, the smallest sufficient
  measurement, bounded acceptance criteria, and an explicit unknown-savings statement. Missing
  telemetry, absent tariffs alone, or a missing metric with no demonstrated costly scenario is kept
  private and creates no issue. Qualifying gaps rank by measured exposure inside comparable units.
- Check completed optimizations against comparable subsequent observations. Distinguish a supported
  improvement (stop routine recurrence comments), a missed target (remaining supported loss may
  enter normal ranking), a demonstrated regression (evaluate under ordinary selection), and
  insufficient follow-up evidence (stay pending, leave the issue unchanged). A merged or archived
  change, lower token volume, or absent observations never proves success. Record each private
  verdict in the window completion's `followUps` and pass stored verdicts into existing-work
  reconciliation. Use the latest confirmed verdict for the finding identity before merged, archived,
  or implemented flags: an improved finding has no public action, a pending verdict leaves the
  existing issue unchanged, and missed-target and regressed findings stay eligible even after a
  merged implementing pull request. Never close an issue or grant approval automatically.

## Investigation budget and research isolation

- Allow passive analysis, recomputation over existing evidence, and at most one bounded isolated
  experiment in a throwaway environment using an existing safe fixture.
- Budgets: 30-minute investigation budget; one isolated experiment; up to three repetitions; and a
  five-minute combined experiment budget inside the 30-minute budget. A timeout ends further
  investigation and only a finding already satisfying the evidence requirements remains eligible.
- Leave the main and automation working trees and indexes unchanged, preserve tracked files,
  profiles, session stores, review records, and approvals, and avoid live reviews and production
  services. When a live review is running or reproduction would require intervention, skip the
  experiment and record the limitation privately. Never install dependencies, edit production code
  or configuration, add instrumentation, start production workflows, perform a live rebuild,
  create an OpenSpec change, commit, or approve work.
- Collect the current investigation's sessions, descendants, and experiment activity as a separate
  research sample with its own collection cutoff, including activity after `T`, and mark it partial
  while running or incomplete. Exclude research from every workload window and preserve all
  workload bounds and measurements. Never report an unsupported net saving: workload savings and
  research expense remain visible independently, and a net claim requires compatible units,
  periods, and supported operating costs.

## Canonical titles, publication, and reconciliation

Use the two stable title forms:

- `[Tokenomics][Optimize] <component> - <stable mechanism>`
- `[Tokenomics][Measure] <component> - <missing measurement>`

Titles never contain dates, counts, prices, percentages, ranks, or versions; those belong in the
body when disclosure permits. Measurement and later optimization findings have distinct identities;
link the optimization to the prior measurement issue while preserving both original descriptions.
The shared publisher fingerprint is `fingerprintOf("tokenomics", title)` over job id and normalized
title. Use the exact lower-case draft label `tokenomics`; never edit an existing issue description.

The public body has these eight sections in this exact order:

1. Expected daily impact table with measurement mode, applicable unit, supported saving or observed
   exposure, affected results, rank, evidence quality, and cause confidence.
2. Selection rationale and a short anonymized comparison with other candidates.
3. Observation window, independent samples, occurrences, coverage, baseline provenance, calculation
   method, and reproducible public-safe values; measurement findings keep observed exposure and
   unknown recoverable savings explicit.
4. Root cause and reproduction for an optimization, or the observed costly scenario and exact
   measurement gap for a measurement request.
5. Proposed optimization direction or smallest sufficient additional measurement.
6. Checkable acceptance criteria and an independent verification method; measurement findings
   include bounded acceptance for the missing attribution relationship.
7. Quality, speed, verification, autonomy, and privacy guardrails.
8. Related issues, pull requests, and active OpenSpec changes.

A recurrence comment preserves the same section order and reports previous and current observations,
their delta, the change in affected results, and any material coverage or comparability change.
Reconcile every candidate with open and closed issues, related pull requests, active OpenSpec
changes, private records, and performance findings (which use a different job fingerprint). A fully
covered app-authored open canonical issue receives one occurrence comment; a closed canonical issue
may be reopened with its occurrence comment; full coverage without an eligible issue, a foreign
equivalent issue, or an uncertain association suppresses automatic duplication; a partly covered
candidate admits only an independently supported uncovered remainder; implemented work keeps
verification pending. Apply reconciliation eligibility to optimization and measurement-request
selection after original ranking: if the rank leader has no eligible public action, select the next
eligible candidate or request, preserve both its actual rank and the explanation, and return quiet
when none remains eligible. Never remove covered candidates from the ranking.

## Confidentiality and private report

Public content is limited to aggregates, tracked repository-relative paths, documented components,
and reproducible conditions. Never include session content, quotations, raw events, tool arguments,
session identifiers, private operational identifiers, absolute machine paths, credentials, billing
records, tariffs, subscription amounts, account terms, or private configuration values. Monetary
figures and substituted rates default to disclosure-safe resource or relative values or are
withheld; check combinations that could reveal commercial terms. The tokenomics disclosure check
runs before the publisher sanitizer on titles, bodies, comments, labels, and markers. Failure
retains the frozen selection and diagnostics privately and withholds without a substitute.

Retain the complete bounded evidence register, calculations, commercial diagnostics, rejected
candidates and reasons, coverage limitations, experiment outcomes, follow-up comparisons, research
usage and cost, cutoff, partial flag, and publication diagnostics in the private run report in the
automation checkout. Never create a separate metrics store, change `.dsh/tokenomics.json`, or
enable/disable the backlog row. Leave activation, label provisioning, and commercial tariff
configuration to the owner; the owner provisions the `tokenomics` label and supplies any tariff
file. The job never creates the label automatically or substitutes the generic automation label.

## Operations and rollback

Bootstrap creates exactly one `Backlog: tokenomics` task with a fresh-session target in the
dedicated automation checkout and the bound main-project context; repeated bootstrap is
idempotent and sync updates or removes only its owned task while preserving unrelated schedules
and persistent issue tasks. Recovery resumes a claimed or pending occurrence and treats multiple
unmatched missed recurrences as ambiguous with a remedy; it never reconsiders a terminal window.
Rollback is to disable `tokenomics` and run sync, preserving historical issues, private
window/publication records, unresolved publication intents, and owner-managed tariffs; a package
downgrade follows the setup rollback procedure and never changes provider billing. The row stays
disabled while issue #55 restricts activation.
