# Tasks

Before dispatch, coordinate with `add-performance-tuning-automation` and freeze the shared evidence
source, observation-window identity, research exclusions, usage field-presence representation,
candidate vocabulary, and publication decision contract. Commit the change artifacts, shared types,
and synthetic fixture shapes together. Keep the tokenomics-specific contracts in
`packages/plugin-backlog/src/host/tokenomics-contract.ts` and shared tokenomics fixtures under
`packages/plugin-backlog/test/fixtures/tokenomics/`. Agree on a single owner for the common
observability source and durable window mechanism, consuming an existing committed implementation
where available. Independent lanes consume these committed contracts. The serial integration tail
owns shared Host registration, package delivery, and generated output.

## 1. Shared project-scoped evidence source — `packages/plugin-observability/src/host/`, `packages/plugin-observability/test/`

- [x] 1.1 Coordinate the internal evidence boundary with `add-performance-tuning-automation`. Expose or
      reuse the project-scoped trajectory reader in `packages/plugin-observability/src/host/reader.ts`
      and the existing episode and metric calculations. Add contract tests demonstrating identical
      common measurements for identical authorized populations and explicit bounds. Verify that neither
      investigation requires the other scheduled job to be enabled.
- [x] 1.2 Preserve original usage component presence and assistant execution-route metadata in the
      internal evidence source using `packages/plugin-observability/src/host/records.ts`. Add tests in
      `packages/plugin-observability/test/records.test.ts` for absent usage, absent individual fields,
      explicit zeros, invalid counts, missing aggregate totals, mismatched totals, conflicting title
      routes, and unresolved model sentinels. Preserve each assistant message's consumption time in
      the shared route evidence so tariffs resolve at the message instant, or aggregate by explicit
      tariff interval boundaries. Verify existing public report normalization is unchanged.
- [x] 1.3 Extract supported structured usage observations from `assistant/attempt.data.stream` without
      retaining message content. Add synthetic fixtures under `packages/plugin-observability/test/`
      for independent attempt deltas, repeated cumulative snapshots, attempts already represented by
      committed messages, identical counts on independent executions, and ambiguous ownership. Verify
      that unresolved observations stay distinguishable from attributable consumption.
- [x] 1.4 Reuse `inheritedEventCount`, ancestor reconstruction, and child joins in
      `packages/plugin-observability/src/host/reader.ts` and
      `packages/plugin-observability/src/host/episodes.ts`. Extend `reader.test.ts` and
      `episodes.test.ts` with inherited prefixes, parallel children, nested descendants, missing
      parents, existing parents without temporal overlap, idle gaps, continuations, and unlinked
      children. Assert exactly-once ownership and explicit unresolved consumption.
- [x] 1.5 Exercise explicit current, previous, recent, and historical bounds through the shared source.
      Extend `packages/plugin-observability/test/metrics.test.ts` and `episodes.test.ts` with events
      exactly on both boundaries, crossing activity, parent activity preceding the window, incomplete
      history, and completion after a baseline cutoff. Verify adjacent consumption totals reconcile
      and later outcomes cannot leak into an earlier comparison. Separate event-time window totals
      from start-time eligible-cohort outcomes, denominators, distributions, and cohort spend; keep
      boundary-start episodes out of cohort efficiency while retaining their in-window consumption.
      Compute these cohort aggregates before the 200-episode detail cap and report omissions without
      truncating them. Compute cohort component coverage over the same start-time eligible assistant
      messages as the cohort numerator and denominator, keeping incomplete crossing work visible as
      a separate event-time window diagnostic.
- [x] 1.6 Add project and research population tests in `packages/plugin-observability/test/reader.test.ts`.
      Verify that an unrelated or unresolved root cannot broaden collection, additional exclusions only
      narrow the population, investigation descendants remain outside ordinary workload evidence, and
      unaffected project sessions remain available.
- [x] 1.7 Expose the existing scorecard, hypothesis, active-time, outcome, and coverage calculations
      through the internal source where needed. Carry bounded matched scorecard comparisons, their
      tool-call size and week matching and relaxed-week disclosure, through the registered source
      with the configured signal rows. Run the affected reader, record, episode, metric,
      scorecard, hypothesis, report, route, and cache suites. Verify that collection writes no files,
      public report shapes and fixed dashboard ranges remain unchanged, and no separate metrics store
      or public configuration field is introduced.

## 2. Tokenomics evidence, tariffs, and accounting — `packages/plugin-backlog/src/host/tokenomics-evidence.ts`, `packages/plugin-backlog/src/host/tokenomics-tariffs.ts`, `packages/plugin-backlog/src/host/tokenomics-accounting.ts`, `packages/plugin-backlog/test/tokenomics-evidence.test.ts`, `packages/plugin-backlog/test/tokenomics-tariffs.test.ts`, `packages/plugin-backlog/test/tokenomics-accounting.test.ts`

- [x] 2.1 Implement the bounded `tokenomics_evidence` contract in `tokenomics-evidence.ts` using the
      committed source and window interfaces. Add tests in `tokenomics-evidence.test.ts` for the
      scheduler-origin reminder and bound task proof, registry and checkout binding, disabled job,
      ordinary caller, a copied marker, another job's marker or task, unrelated root, unavailable
      required source, unsupported window, and optional exclusions. Assert refusal precedes project
      and tariff reads.
- [x] 2.2 Implement the optional `.dsh/tokenomics.json` reader in `tokenomics-tariffs.ts` against the
      bound main checkout. Validate the `tariffs` array, route identifiers, supported billing modes,
      ISO timestamps, currency applicability, finite non-negative rates, subscription amounts, and
      quota units. Add `tokenomics-tariffs.test.ts` cases for absent configuration, malformed records,
      invalid values, and diagnostics that identify fields without exposing private values.
- [x] 2.3 Implement provider, model, and consumption-time tariff resolution in `tokenomics-tariffs.ts`.
      Test inclusive starts, exclusive ends, exact adjacent boundaries, open-ended intervals, historical
      rate changes, inverted and overlapping intervals, unmatched routes, unknown prices, and unresolved
      model sentinels. Resolve and price each assistant message at its own consumption time so
      redistributing volume across a tariff boundary changes the total. Verify no route inherits a
      different provider's or model's rate.
- [x] 2.4 Implement four-component estimated cost in `tokenomics-accounting.ts` with synthetic rates.
      Test uncached input, cache reads, cache writes, and output independently and together. Include
      missing `totalTokens`, an inconsistent aggregate total, already normalized Codex counts, and
      reasoning included in output. Assert the estimate is invariant under changes to `totalTokens`
      alone and agrees with independent fixture arithmetic.
- [x] 2.5 Preserve the distinction between absent and explicitly zero components and prices in
      `tokenomics-accounting.ts`. Add tests for an absent required component, zero consumption without
      a component price, an explicit zero price, positive consumption with an unknown price, invalid
      counts, and absent usage. Verify partial coverage remains visible and no complete unsupported
      monetary value is returned.
- [x] 2.6 Implement `billed`, `estimated`, and `resource` accounting with separately identified
      populations, units, and coverage. Test attributable confirmed-charge precedence, simultaneous
      charge and estimate evidence, mixed currencies, incomplete pricing, incompatible quota units,
      confirmed additional subscription charges, and resource-only operation. Assert incompatible
      populations cannot produce a fabricated monetary total.
- [x] 2.7 Implement conditional private subscription allocation in `tokenomics-accounting.ts`. Test
      the path from loading `.dsh/tokenomics.json` in `tokenomics-tariffs.ts` through the allocation
      result with `allocationBasis`, `billingPeriodFrom`, `billingPeriodTo`, and positive confirmed
      `billingPeriodQuotaUnits`. Verify unknown allocation for each missing field, a zero denominator,
      an incomplete billing period, or incompatible allocation units. Test incomplete quota observations
      and unchanged fixed payments after a quota reduction. Verify allocated cost cannot establish a
      confirmed payment saving.
- [x] 2.8 Implement exactly-once consumption accounting for attributable failed attempts, retries,
      cancellations, rework, and child sessions using the committed evidence representation. Exercise
      the `assistant/attempt` fixtures from lane 1, copied prefixes, separately recorded child totals,
      unresolved attempts, work outside episodes, and unlinked child consumption. Assert supported
      contributions occur once and unresolved populations remain separate.
- [x] 2.9 Implement `CostPerVerifiedResult` and cohort effectiveness in `tokenomics-accounting.ts`.
      Test completed episodes with and without a verified `done` checkpoint, `continue` checkpoints,
      failed and open work, zero verified completions, incompatible bases, insufficient observations,
      and seven- and thirty-day horizons. Verify the numerator includes attributable unsuccessful work
      and the denominator uses only verified results from the same cohort and cutoff. Tie the primary
      evidence basis to the D4 accounting result: use full comparable confirmed charges for the
      cohort when billed evidence covers it, keep resource metrics separate, and refuse unsupported
      mixed-currency or mixed-mode comparisons. Establish confirmed-charge coverage relative to the
      measured cohort: an unqualified whole-cohort population, route- and attempts-qualified
      populations, and exclusion of unmatched populations; partial or unmatched coverage leaves
      monetary effectiveness unknown while resource metrics remain separate. Require confirmed charge
      populations and measured routes or attributed attempts to match in both directions, so an extra
      unmatched charge invalidates whole-cohort monetary efficiency even when the measured routes are
      otherwise fully covered. Compute the effectiveness numerator from the eligible start-time
      cohort's in-window spend and threshold resource completeness by cohort component coverage over
      the same start-time eligible messages. Verify the bounded 200-episode detail cap does not
      truncate cohort outcomes, verified results, or cost per verified result.
- [x] 2.10 Complete the bounded evidence response in `tokenomics-evidence.ts`. Test every response
      field, source provenance, component and attempt coverage, per-route aggregation, absent
      percentiles, omitted counts, required-source failure, and optional-source degradation.
      Carry the bounded matched scorecard comparisons into guardrail checks and comparative
      candidates, and name unavailable optional workflow and billing sources in `missing`. Carry
      requested-window observed exposure and evidence samples separately from confirmed current-day
      exposure for every selector, using actual current-window eligible firing counts rather than the
      matched current sample size, failing closed when current-window observations are unavailable.
      Keep comparative sample sufficiency and matched historical counts separate from that confirmed
      firing count. Verify the response contains no transcripts, raw events, tool arguments, private
      tariff table, credentials, or private machine paths.
- [x] 2.11 Implement separate research consumption accounting through the authorized evidence source.
      Test investigation descendants, isolated experiment activity, incomplete research coverage, and
      incompatible operating-cost units. Simulate a late run with activity after `T` and verify the
      confirmed run binding selects its research sessions and descendants through the collection
      cutoff with a partial-coverage flag. Assert all workload bounds and measurements remain unchanged,
      research is excluded from every workload window, and no unsupported net saving is returned.
      Run all three tokenomics evidence, tariff, and accounting suites.

## 3. Ranking, window ownership, and publication — `packages/plugin-backlog/src/host/tokenomics-ranking.ts`, `packages/plugin-backlog/src/host/tokenomics-window.ts`, `packages/plugin-backlog/src/host/tokenomics-publication.ts`, `packages/plugin-backlog/src/host/publisher.ts`, `packages/plugin-backlog/test/tokenomics-ranking.test.ts`, `packages/plugin-backlog/test/tokenomics-window.test.ts`, `packages/plugin-backlog/test/tokenomics-publication.test.ts`, `packages/plugin-backlog/test/publisher.test.ts`

- [x] 3.1 Implement or reuse the shared occurrence derivation in `tokenomics-window.ts` with independent
      tokenomics state. Test an empty journal, a late 04:00 UTC delivery, a retry at a later actual
      time, a resumed claimed or pending window, multiple missed recurrences, terminal replay, and
      four exact half-open observation windows. Assert that the trusted registry and recorded
      occurrences determine the cutoff.
- [x] 3.2 Implement attainable baseline selection and `DailySaving` in `tokenomics-ranking.ts`.
      Add `tokenomics-ranking.test.ts` cases for controlled cause removal, comparable successful
      executions, historical baselines, unattainable budgets, negative savings, changed cache conditions,
      overlapping mechanisms, and different current and historical frequencies. Verify every supported
      estimate preserves its unit and baseline provenance.
- [x] 3.3 Implement the evidence register and initial qualification policy in `tokenomics-ranking.ts`.
      Test `signal`, `measured`, and `verified` classifications, independent execution counts,
      the 3/10/20 sample boundaries, 80% coverage, 25% relative uncertainty, missing bounds, non-positive
      lower savings, and material attribution or pricing gaps. Verify unsupported evidence cannot
      receive a verified classification.
- [x] 3.4 Implement deterministic ordering by conservative daily saving, evidence quality,
      persistence, and stable identity. Test input permutations, ties, different currencies, quota
      and monetary candidates, unknown factors, and excluded material contenders. Verify separate
      comparable populations retain their rankings and an unsupported global winner is withheld. For
      association-derived comparative candidates, sum per-episode cost differences over confirmed
      current-window affected executions through `DailySaving`, keep the median per-episode
      difference as the comparative metric, and leave daily saving unknown when current exposure is
      unconfirmed; test equal unit cost with different current frequency.
- [x] 3.5 Connect the committed scorecard and hypothesis evidence to the guardrail checks in
      `tokenomics-ranking.ts`. Test matched and relaxed weeks, workload differences, comparable
      routing interventions, lower expenditure with higher cost per verified result, increased
      abandonment despite improved verified share, failure and interruption regressions, slower p50
      or p90 active time, increased owner intervention, skipped verification, and unavailable material
      guardrails. Consume the comparisons and cohorts carried through the shared evidence source so
      one synthetic history yields comparison checks and comparative candidates, and an opposite
      speed change is blocked by the active-time guardrail. Verify an association alone cannot
      establish cause.
- [x] 3.6 Implement optimization-first selection, measurement-gap fallback, and `quiet` in
      `tokenomics-ranking.ts`. Test missing telemetry without measured exposure, absent tariffs alone,
      count-only coverage, unavailable current exposure, simultaneous qualifying finding types, and
      independently supported exposure ordering by confirmed current exposure. Assert measurement
      findings preserve unknown savings. Verify historical-only gaps and comparative candidates with
      zero current exposure across all four selectors stay private, keep requested-window exposure as
      supporting history, and cannot enter daily selection or ranking. Verify a single confirmed
      current firing without a current control pair qualifies for daily ranking from actual current
      frequency while comparative samples remain matched historical counts.
- [x] 3.7 Add a synthetic child-attribution investigation to `tokenomics-ranking.test.ts` representing
      the observed class of 53 unlinked children, 49 with recorded usage and 252,148,939 recorded
      tokens. Verify that an existing supported relationship avoids unnecessary instrumentation,
      unresolved attribution identifies a specific blocked decision, and historical exposure alone
      cannot generate a new daily finding. Keep the historical values in fixtures or explanatory
      evidence rather than production selection logic.
- [x] 3.8 Implement canonical titles and existing-work reconciliation in `tokenomics-publication.ts`.
      Test both title prefixes, normalized fingerprints, changing dates and measurements, equivalent
      open and closed issues, foreign-authored findings, related pull requests, active OpenSpec
      changes, performance findings with different job fingerprints, partial coverage, and a
      measurement issue followed by a distinct optimization. Verify the next eligible candidate
      retains its actual rank.
- [x] 3.9 Implement the durable claim, freeze, read, and completion operations in `tokenomics-window.ts`
      using the coordinated shared lease and atomic record mechanisms under
      `.dsh/backlog/tokenomics/`. Test competing holders, expired ownership, interrupted selection,
      frozen occurrence and run identity, private report association, `quiet`, `pending`, `published`,
      `withheld`, and replay in a fresh session. Verify only the claim holder can freeze or complete
      a decision. Assert a terminal `withheld` window permits the next daily occurrence to start.
- [x] 3.10 Enforce the frozen selection in `tokenomics-publication.ts` before the shared publisher
      accepts a tokenomics draft. Test creates, canonical comments, reopens with occurrence comments,
      terminal quiet windows, increased registry caps, changed titles or run identities, and an
      attempted second candidate. Test definitive pre-send sanitizer and commercial disclosure
      rejections. Assert `withheld`, private retention of the candidate and diagnostics, no GitHub
      write, no retry of the rejected text, and no substitute candidate. Verify uncertain external
      writes remain `pending`. Assert every accepted public action consumes at most one finding
      allowance per window.
- [x] 3.11 Verify the unfinished-create durability contract in `publisher.ts` and
      `publisher.test.ts` against the parent backlog and performance changes. Reuse their fix where
      present and supply any missing behavior once in the shared path. Stub an accepted create with a
      lost GitHub response, a proven never-sent request, an authoritative absence, and an inconclusive
      lookup. Assert one confirmed create, one cap increment, no duplicate occurrence comment, and
      retention of unresolved intent. Test comment read-back and reconciliation with a matching
      marker but a missing or mismatched comment author. Assert the intent remains `pending` in
      both cases.
- [x] 3.12 Implement the public evidence and commercial disclosure checks in
      `tokenomics-publication.ts`. Test the ordered issue sections, safe relative or native values,
      direct and reconstructible tariff disclosure, private identifiers, machine paths, session
      content, secrets, and hidden markers. Verify rejection preserves the selected intent and no
      private calculation reaches the outgoing publisher payload.
- [x] 3.13 Implement private follow-up verification in `tokenomics-ranking.ts` and
      `tokenomics-publication.ts`. Test a supported improvement, missed target, regression, changed
      tariff interval or workload, absent follow-up observations, and a merge without measurement.
      Verify successful follow-up stops routine recurrence comments, pending verification creates no
      unsupported success claim, and the job never closes an issue or grants approval.
- [x] 3.14 Run the tokenomics ranking, window, publication, and shared publisher suites. Verify the
      existing author, marker, fingerprint, label, read-back, approval, per-job cap, and owner-edited
      issue-description contracts remain intact for unrelated discovery jobs.

## 4. Investigation skill and operating guide — `packages/plugin-backlog/assets/backlog-tokenomics/`, `packages/plugin-backlog/assets/backlog/SKILL.md`, `docs/plugins.md`, `docs/backlog-automation.md`, `packages/plugin-backlog/test/tokenomics-skill.test.ts`

- [x] 4.1 Author `packages/plugin-backlog/assets/backlog-tokenomics/SKILL.md` with the scheduled
      investigation sequence, trusted window and project context, read-only `openspec-explore`
      handoff, bounded evidence use, mechanism investigation, alternative-cause checks, and
      publication selection. Add `tokenomics-skill.test.ts` assertions that exploration never receives
      implementation authority or responsibility for a public write.
- [x] 4.2 Document the three measurement modes, four-component pricing, tariff applicability,
      subscription limitations, unsuccessful attempts, child attribution, seven- to thirty-day
      effectiveness comparisons, and daily ranking in the tokenomics skill. Verify the guidance never
      uses `totalTokens` for pricing, invents commercial terms, substitutes missing values with zero,
      or combines incompatible units.
- [x] 4.3 Document the guardrail and evidence policy, baseline precedence, current exposure rule,
      independent sample thresholds, uncertainty, child-attribution investigation, and research
      expense isolation. Add skill checks for the 30-minute investigation budget, one isolated
      experiment, three repetitions, five-minute experiment budget, live-review protection, and
      prohibited interventions.
- [x] 4.4 Define both canonical title forms, the ordered public body sections, recurrence metrics,
      measurement-gap acceptance criteria, existing-work reconciliation, and private report contents
      in `backlog-tokenomics/SKILL.md`. Verify examples avoid private identifiers, machine paths,
      session quotations, commercial terms, and unsupported monetary claims.
- [x] 4.5 Update `packages/plugin-backlog/assets/backlog/SKILL.md`, `docs/plugins.md`, and
      `docs/backlog-automation.md` with the disabled default, 04:00 UTC cadence, cap 1, owner-provisioned
      label, approval-label collision, independent performance activation, bootstrap and sync behavior,
      issue #55 restriction, publication recovery, and rollback. Verify the operating guide does not
      instruct an owner to activate the backlog row while the restriction remains in force.
- [x] 4.6 Document the optional `.dsh/tokenomics.json` schema and effective intervals in
      `docs/backlog-automation.md` without supplying assumed commercial rates. Cover missing
      configuration, invalid entries, privacy, resource-only operation, and owner removal of the file.
      Run `pnpm exec biome check --write` on the touched Markdown files and the tokenomics skill
      suite. Verify the documented keys and behavior agree with the committed contracts.

## 5. Serial integration, delivery, acceptance, and calibration — `packages/plugin-backlog/src/host/config.ts`, `packages/plugin-backlog/src/host/index.ts`, `packages/plugin-backlog/src/host/preflight.ts`, `packages/plugin-backlog/src/host/schedule.ts`, `packages/plugin-backlog/src/host/tools.ts`, `packages/plugin-backlog/package.json`, `packages/plugin-observability/package.json`, `packages/plugin-backlog/test/config.test.ts`, `packages/plugin-backlog/test/plugin.test.ts`, `packages/plugin-backlog/test/preflight.test.ts`, `packages/plugin-backlog/test/schedule.test.ts`, `packages/plugin-backlog/test/skills.test.ts`, `packages/plugin-backlog/test/discovery.test.ts`, `packages/plugin-backlog/test/tools.test.ts`, `packages/plugin-backlog/test/tokenomics-acceptance.test.ts`, `packages/plugin-backlog/lib/`, `packages/plugin-observability/lib/`, `packages/setup/`, `resource:setup-generation`

- [x] 5.1 Integrate the committed contracts and independently checked lanes. Register the disabled
      `tokenomics` discovery default in `packages/plugin-backlog/src/host/config.ts` with the exact
      daily 04:00 UTC recurrence and cap 1. Extend `config.test.ts` for omitted defaults, partial
      overrides, invalid recurrence and cap, unknown job and label keys, and tariff keys rejected by
      the registry. Preserve all existing job kinds, defaults, and concurrent registry additions.
- [x] 5.2 Register `backlog-tokenomics`, `tokenomics_evidence`, and the shared window operations
      through `packages/plugin-backlog/src/host/index.ts` and `tools.ts`. Include the skill in the
      backlog manifest's publishable files and connect the agreed internal observability source
      through the supported package boundary, including the observability service's configured
      signal rows for matched scorecard comparisons. Verify `plugin.test.ts`, `skills.test.ts`, and
      `tools.test.ts` cover registration, delivery, disabled behavior, and the absence of a second
      scheduler or publisher.
- [x] 5.3 Extend `packages/plugin-backlog/src/host/preflight.ts` and `preflight.test.ts` with
      enabled-only checks for the owner-provisioned `tokenomics` label, required skills and tools,
      and case-insensitive approval-label collision. Verify missing tariffs permit resource analysis,
      no label is created automatically, and unrelated disabled jobs impose no prerequisites.
- [x] 5.4 Connect the scheduled prompt and bound main-project context in
      `packages/plugin-backlog/src/host/schedule.ts`. Extend `schedule.test.ts` and `discovery.test.ts`
      to verify the private marker, schedule producer source, bound task identity and prompt,
      fresh-session target, automation checkout, exact recurrence, trusted occurrence derivation,
      disabled installation, idempotent bootstrap, cadence updates, and removal of only the owned
      schedule.
- [x] 5.5 Connect the tokenomics window decision to the registered `backlog_publish` path through
      `packages/plugin-backlog/src/host/tools.ts` and the existing Host registration. Exercise direct
      registered-tool calls in `tools.test.ts` to verify an unsolicited second finding, wrong
      occurrence, mismatched label, or changed frozen candidate cannot bypass the window decision.
      Confirm unrelated discovery publication remains independent.
- [x] 5.6 Add and run `packages/plugin-backlog/test/tokenomics-acceptance.test.ts` in a throwaway
      `DSH_HOME` with a synthetic main project, independent automation checkout, synthetic session
      and workflow history, and stubbed schedule and GitHub services. Exercise all three measurement
      modes, mixed routes, four-component pricing, missing fields, explicit zeros, tariff boundaries,
      subscription limits, failed attempts, ambiguous consumption, unlinked children, adjacent windows,
      and insufficient outcome evidence. Verify end-to-end message-time pricing across a tariff
      boundary, full-cohort effectiveness past the 200-episode detail cap, confirmed billed cost per
      verified result through the evidence interface, and matched scorecard comparison and candidate
      qualification through the registered source. Add regressions for a two-route cohort with one
      confirmed charge and unmatched charge populations leaving monetary effectiveness unknown while
      native resources stay visible, a boundary-start episode spending inside the window alongside
      more than 200 eligible episodes, and historical-only exposure and matched occurrences returning
      zero confirmed current exposure for current, previous, recent, and historical selectors. Add
      regressions for fully covered route charges plus an extra unmatched foreign charge, recent and
      historical cohorts with an incomplete boundary-start episode, a single today firing with no
      today control, and equal unit cost with different current frequency ranking by summed daily
      saving.
- [x] 5.7 Extend the isolated acceptance to cover both finding types, quality and speed regressions,
      quiet completion, canonical recurrence, concurrent delivery, interrupted publication, a lost
      GitHub response, failed read-back, commercial disclosure rejection, fresh-session replay, and
      subsequent verification. Derive the guardrail comparison and candidate qualification from one
      synthetic history through the registered collection path, including an opposite speed change,
      rather than injecting ready checks or a prebuilt candidate separately. Verify one public finding
      at most per window, separate research
      accounting, private state placement, unchanged tracked files and indexes, preserved approval
      records, and no access to the owner's live profile or production services.
- [x] 5.8 Calibrate the 3/10/20 independent-sample thresholds, 80% applicable coverage, 25% relative
      uncertainty, effectiveness horizons, and investigation budget against representative independent
      workload observations. Record sample availability, attribution and pricing limitations,
      unsupported comparisons, and investigation expense privately. Retain the initial values where
      evidence does not justify a change and rerun the affected threshold and acceptance fixtures.
- [x] 5.9 Run `openspec validate add-tokenomics-automation --strict` and
      `pnpm design:mockups:check add-tokenomics-automation` as separate standalone foreground
      commands. Verify both exit successfully, every added requirement has a valid scenario, and the
      intake declaration `mockup: none` requires no mockup copy.
- [x] 5.10 When no live review is running, run `pnpm gen` and `pnpm build` to regenerate the affected
      plugin and setup artifacts. Commit the generated output with its sources through the repository
      workflow. Verify the shipped skill, Host code, disabled backlog row, and vendored files agree
      with their sources and introduce no install-time scripts or commercial configuration.
- [x] 5.11 Run `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`,
      `pnpm validate:installer`, and `pnpm workflows:parity --check`. Verify each check succeeds,
      generated output has no drift on the committed revision, and the existing setup composition
      and installer contracts remain intact.
- [x] 5.12 Run `pnpm check` once for the pinned integration batch with the configured worker pool
      and `VITEST_MAX_WORKERS` unset. Verify typecheck, lint, build, and the complete test suite pass.
      Recheck generated output against the pinned revision and return any timing regression to its
      affected suite.
- [x] 5.13 Compare the complete `backlog-automation` delta with the parent change and any intervening
      accepted registry, discovery, and publisher requirements. Reconcile performance tuning,
      dependency automation, and other overlapping changes without losing existing scenarios. Verify
      that synchronization remains ordered after the parent capability and that no release request,
      version bump, or closure of issue #55 is included.
- [x] 5.14 Compare the delivered tree with every goal in `proposal.md`, every decision in `design.md`,
      and every requirement and scenario in both delta specs (`backlog-automation` and `tokenomics`);
      record concrete code and test/check evidence for each item in
      `openspec/changes/add-tokenomics-automation/conformance.md` and fix every discrepancy before
      closing. Refresh the verification evidence after the final gate.

## Whole-spec review repair notes

- Shared evidence preserves per-message consumption time so tariff resolution is per message; the
  full cohort outcome aggregate is computed before the 200-episode detail cap; bounded matched
  scorecard comparisons with matched-cohort statistics flow through the registered observability
  service into guardrail checks and comparative candidates.
- Confirmed billed charges that cover the measured cohort establish the primary cost per verified
  result basis; incompatible confirmed charges refuse the monetary value while resource metrics
  remain separate.
- Optional workflow and billing sources are named in `missing` when unavailable; per-message
  component presence distinguishes absent and invalid values during pricing.
- Deferred P1 items do not change the checked task scope; the draft cleanup rule and review-policy
  wording are aligned with the current publisher and Workflows one-repair policy.
- Billed coverage is measured against the measured cohort: unqualified charges cover it whole,
  route- and attempts-qualified charges cover only their measured populations, unmatched records
  establish no coverage, and partial coverage leaves monetary effectiveness unknown beside resource
  metrics.
- Event-time window spend stays separate from start-time eligible-cohort outcomes, distributions,
  and effectiveness numerators; boundary-start episodes remain outside cohort efficiency and are
  reported separately without invalidating a complete eligible cohort before the detail cap.
- Requested-window exposure and samples stay separate from confirmed current-day exposure; every
  selector confirms current exposure from the current `[T-24h, T)` observation, and historical-only
  candidates or gaps remain private and unranked.
- Charge populations and measured cohort groups must match in both directions: an extra unmatched
  charge leaves billing coverage incomplete and monetary effectiveness unknown even when measured
  routes are otherwise fully covered, while resource metrics stay visible.
- Cohort effectiveness resource completeness uses component coverage of the same start-time eligible
  cohort as its numerator and denominator; incomplete component usage in crossing work stays a
  separate event-time window diagnostic without invalidating the eligible cohort.
- Confirmed current exposure counts actual current-window eligible firings rather than matched
  current sample size, so one current firing without a current control pair still qualifies from
  historical matched cohorts while comparative sufficiency stays historical.
- Comparative candidates compute daily saving by summing per-episode cost differences over confirmed
  current-window affected executions with `DailySaving`; the median difference stays the comparative
  metric, and daily saving is unknown without confirmed current exposure.

- R5 repairs keep all six supported job kinds aligned in the registry delta and load `release`,
  `dependency-update`, and `tokenomics` together while rejecting truly unknown kinds.
- Overlapping general and route-detail confirmed charges that reference the same expenses count once,
  while unprovable independence leaves monetary effectiveness unknown without a fabricated total.
- Existing-work reconciliation uses the latest confirmed follow-up verdict for the identity before
  merged, archived, or implemented flags: improved suppresses action, pending keeps the issue
  unchanged, and missed-target or regressed stays eligible for canonical reopen, comment, or create.
- Measurement-request selection applies reconciliation eligibility after original ranking, selects the
  next eligible request with its actual rank, and returns quiet when none is eligible.
- Comparative candidates from different signals share a population key only when their measured
  population and basis match, keeping signal identity separate from population compatibility.

## Workflow follow-up

- Keep every checked task covered by its current committed task-review PASS and obtain the required
  integration review through `workflows`.
- Run `pnpm reviews:check --change add-tokenomics-automation` before archiving.
- Confirm that `add-backlog-automation` has supplied the main `backlog-automation` capability.
  Reconcile the complete modified requirements against the accepted main spec before synchronization.
- Sync both deltas and archive through the existing workflow-owned approval boundary.
- Keep the backlog row disabled until issue #55 is closed. The change references that restriction
  without resolving it.
- Leave live activation, label provisioning, and commercial tariff configuration to the owner.
  Monetary coverage remains conditional on attributable billing evidence or valid owner-supplied rates.
