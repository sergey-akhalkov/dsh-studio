# Tasks

Before dispatch, freeze and commit the shared evidence types, window identity, candidate vocabulary,
publication decision contract, and synthetic fixture shapes together with the change artifacts. Keep
the shared contracts in `packages/plugin-backlog/src/host/performance-contract.ts` and the shared
fixtures in `packages/plugin-backlog/test/fixtures/performance/`. Independent lanes consume these
committed contracts. The serial integration tail owns shared Host registration and generated output.

## 1. Project-scoped evidence source — `packages/plugin-observability/src/host/`, `packages/plugin-observability/test/`

- [x] 1.1 Expose the existing trajectory reader and episode calculations through an internal read-only
      integration boundary for a validated project population and explicit time bounds. Verify the public
      report route, dashboard ranges, configuration, and persistence behavior remain unchanged.
- [x] 1.2 Reuse inherited-event exclusion, descendant joins, interval clipping, merged overlap duration,
      distributions, and coverage calculations. Add fixtures for nested tools, parallel children, an
      interval crossing midnight, an unlinked child, and an empty sample.
- [x] 1.3 Exclude research sessions and their descendants while preserving unrelated project sessions.
      Verify that an unrelated root and an unresolved scope cannot broaden collection to every workspace.
- [x] 1.4 Verify current and previous equal windows, incomplete seven-day and thirty-day history,
      unavailable percentiles, and bounded omissions. Run the affected observability reader, episode,
      metric, process, and report suites and confirm that collection writes no files.

## 2. Performance evidence and ranking — `packages/plugin-backlog/src/host/performance-evidence.ts`, `packages/plugin-backlog/src/host/performance-ranking.ts`, `packages/plugin-backlog/test/performance-evidence.test.ts`, `packages/plugin-backlog/test/performance-ranking.test.ts`

- [x] 2.1 Implement the bounded `performance_evidence` tool contract with project validation, the
      caller's scheduled-job marker, the derived window instant (resume, next, first run, replay,
      discarded cursor), the four window selectors, source coverage, exclusion inputs, missing-source
      diagnostics, and one remedy on required-source failure. Test a bound project with no recorded
      sessions has a path-free full-tool remedy, and the caller marker/session-start window against a
      typed real ToolRunContext/SessionEvent/SessionHeader contract fixture. Test a late delivery, a retry resolving to
      the same instant, a resumed claimed window, an empty journal, an ambiguous missed period with its
      `recover` remedy, recovery of two missed periods followed by a successful next daily run, an
      unbound caller, a disabled job, an unsupported window, a missing root, a failed required source, and
      an absent optional source.
- [x] 2.2 Combine available session, workflow phase, review, build, test, CI, and interaction evidence
      through read-only adapters. Preserve source provenance and unknown values. Verify that publication
      time is distinguished from final review completion and that absent UI or CI evidence remains unknown.
- [x] 2.3 Implement independent task identification, supported dependency reconstruction, attainable
      baseline selection, and counterfactual critical-path calculations. Test a 12-minute review reduced
      to six minutes alongside ten-minute tests, a non-critical build, a dependent start, and an
      unsupported dependency assumption. Verify through registered confirmations that an unsupported
      dependency graph or a mandatory parallel longer operation gates engineering proof as
      `critical-path-unproven` (measured/quiet), and that confirmed baseline repeats count current + two
      recent observations as samples=3/verified while confirmed owner waits are clipped to the window.
      Verify unfinished reviews without `completedAt` contribute occurrences but not independent
      samples, so the direct-measurement threshold stays unmet.
- [x] 2.4 Compute confirmed and estimated owner savings, engineering task-minutes, and native resource
      impacts separately. Test ten overlapping tasks with ten minutes of owner savings and 100 task-minutes
      of engineering savings, partial overlaps, owner-decision waits, increased resource use, and that
      `unit` is carried from observations/candidates so tokens/tool calls remain resources and only ms durations rank.
      Verify both confirmed and estimated owner savings are capped by the proven critical-path reduction,
      including the 12/10/6-minute review/test case in either mode. Verify two concurrent tasks with
      unequal critical paths cap each task-bound wait before unioning intervals, yielding zero owner
      saving and quiet selection in both modes, and that waits without a matching task stay unknown.
- [x] 2.5 Implement the evidence register, shared-cause grouping, independent sample counts, initial
      thresholds, uncertainty calculation, source references, and baseline precedence. Test the 3/10/20
      sample boundaries, asymmetric samples, 80% coverage, 25% uncertainty, unsupported budgets, and
      missing factor evidence. Verify samples count only executions with measured durations, never
      unfinished events that merely carry distinct run ids.
- [x] 2.6 Implement the contender band, one comparison mode, conservative owner ordering, separate
      throughput ordering, supported cost and ROI calculations, deterministic ties, and measurement-gap
      exposure ranking. Verify investigation confirmations (baseline/owner waits/task graphs/factors/
      verification) through the registered performance_evidence tool for confirmed and estimated verified
      optimizations, measured duration sum (1000+120000+121000=242000ms below floor; percentile data not
      treated as sum), explicit D8 gap confirmation, 300000ms raw phase without D8 stays quiet, ready-gap
      exposure/blank-field materiality. Verify confirmation interval/acceptance merge with explicit conflict
      gating and conflict with an existing 17d/samples>=50 canonical issue; confirmation exposure numbers
      are discarded when measured sum is absent or 1ms; alphanumeric modifiers (E2E, p95) keep minimum 5;
      shared/mixed operators (`minimum 3 observations and 5 runs`, `at least 3 observations and no fewer
      than five runs`) take the maximum and stay pending at 4/improved at 5. Remainder reconciliation
      updates gap missingMeasurement/acceptance and checks foreign measurement issues and PRs too;
      non-blank criteria and D8 suitability apply to the selected remainder measurement, and canonical
      conflicts on the remainder fingerprint suppress before partial remainders. Verify CLI incomplete
      authors (`app/`, missing, bare app login without viewerDidAuthor), viewerDidAuthor app confirmation,
      foreign authors remaining foreign, terminal recovery preserving report and both research sessions,
      and shared/no-fewer-than/not-less-than/minimum: digit-word minimum grammar at 4/5 observations.
      Verify that a missing direct measurement cannot promote a better-instrumented
      cheap candidate, that unmeasured exposure is never presented as recoverable time, that an unknown
      optional factor sorts after a measured value, and that every input permutation of the `[8, 12]`,
      `[11, 15]`, `[14, 18]` ranges and of a growth-known versus growth-unknown pair selects the same
      winner. Test a mixed episode with 60,000ms duration and 100,000 tokens: only duration ranks.
      Three raw durations without dependencies/mechanism/critical path never become verified; a single
      1ms observation is quiet with no automatic measurement gap.

## 3. Window ownership, existing work, and publication — `packages/plugin-backlog/src/host/performance-window.ts`, `packages/plugin-backlog/src/host/performance-publication.ts`, `packages/plugin-backlog/src/host/publisher.ts`, `packages/plugin-backlog/test/performance-window.test.ts`, `packages/plugin-backlog/test/performance-publication.test.ts`, `packages/plugin-backlog/test/publisher.test.ts`

- [x] 3.1 Implement the `performance_window` Host tool (`claim`, `freeze`, `complete`, `recover`, `read`)
      with durable window ownership under `.dsh/backlog/performance/` using the existing lease and atomic
      state mechanisms. Model states `claimed -> pending (frozen) -> published` and `claimed -> quiet`:
      `freeze` atomically records the derived bounds, mode, type, stable id, canonical title, fingerprint,
      occurrence, logical run identity, publication intent, body/metadata digests, and the verified safe
      body and publishable labels (required; incomplete/unpublishable intents fail and keep `claimed`);
      it is idempotent for the same digest and refuses a different one. `complete(published)` requires the owner's frozen
      `pending` window after a confirmed publisher result; `quiet` is only `claimed -> quiet` and does
      not need the publisher. `recover` is available only to the bound caller with an enabled job, refuses
      while a claimed/pending window exists or on ambiguity, and atomically writes `discarded` cursor marks
      for every missed occurrence without touching `published`, `quiet`, or `pending`. Test competing
      owners, an expired lease/attempt, resume after expiry only through reconcile, quiet completion
      replay, replay in a different Harness session, recover preserving published/quiet/pending while
      moving the cursor, two missed periods recovered before a successful next daily run, freeze after
      claim, repeated identical freeze, refusal of a different intent, and complete only by the owner.
- [x] 3.2 Reconcile findings with existing issues, active changes, related pull requests, and private
      records by type, component, interval, mechanism, and acceptance criteria. Test full coverage, a proven
      uncovered remainder (including its mechanism/acceptance surviving selection), an equivalent
      foreign-authored issue, the same-fingerprint criteria conflict only in issue/PR body text,
      unrelated name-only active changes and criteria-less private records, partial/full active-change
      permutations, a noncanonical app-authored equivalent issue not blocking the next candidate, an
      uncertain association, and selection of the next eligible finding without changing its actual rank.
- [x] 3.3 Implement the optimization-first decision, the actionable measurement-gap fallback, and the
      quiet outcome. Verify that bare missing telemetry, unsupported causes, and failed evidence gates
      cannot generate an optimization or an unearned measurement issue; missing baseline stays a private
      signal until substantial cost, blocked decision, no equivalent source, and bounded acceptance are
      demonstrated, so a single 1ms observation selects quiet.
- [x] 3.4 Preserve canonical titles and use the existing publisher fingerprint and draft-label contracts.
      Test changing dates, counts, ranks, and versions, distinct measurement and optimization identities,
      recurrence comments, closed recurrence, preserved issue descriptions, and links to prior measurement
      work.
- [x] 3.5 Enforce the frozen decision across creates, comments, reopens, and retries. With stubbed GitHub
      responses, verify one public finding per window, sanitizer rejection, a failed read-back, recovery
      after a successful external write, and refusal to switch candidates after an uncertain result.
- [x] 3.6 Implement private follow-up verification against comparable observations and recorded acceptance
      criteria. Verify sentence word minima (`Collect five samples or more`, `Confirm five independent
      observations or more`, `minimum 3 observations and 5 runs or more`) restrict numeral vocabulary and
      take the maximum; verify measured improvement, a missed target, pending verification after an inactive
      window, supported regression without automatic issue closure or owner approval, and all numeric
      minimum forms (`minimum 3 observations`, `samples >= 5`, `>=5 samples`, `≥5 runs`, `5+ runs`,
      `5 or more independent observations`, word numbers/`or more`, reversed phrasing) taking the maximum.
- [x] 3.7 Keep the unfinished-create record on an indeterminate publisher result and let the existing
      reconciliation confirm it on retry: a saved canonical issue number is verified first by author,
      marker, and labels; without it the publisher searches labelled issues and then performs a complete
      unlabelled marker-only search before proving absence, because the label is only a scope hint. An
      accepted-but-unanswered create counts once and adds no second comment, while a complete unlabelled
      absence proof clears the record under the lock. A confirmed foreign author is distinguished from
      incomplete author data: an unlabelled marker with missing author stops preserving pending and
      never creates a duplicate. Verify the lost-answer case, incomplete-author case, marker-loss case
      after an accepted create (known number and marker-only search), the complete-absence-check case,
      one counter increment, zero second comments, the note preserved
      across an indeterminate result, and unchanged fingerprint, label, cap, and read-back behavior.
- [x] 3.8 Add one comment only for a new unconfirmed occurrence of a canonical issue: a new occurrence on
      an open or closed canonical issue adds exactly one comment (reopening a closed issue), while a
      repeat of the same confirmed occurrence adds zero comments. Verify the confirmed-occurrence replay
      and the reopened recurrence.

## 4. Investigation skill and operating guide — `packages/plugin-backlog/assets/backlog-performance-tuning/`, `packages/plugin-backlog/assets/backlog/SKILL.md`, `docs/plugins.md`

- [x] 4.1 Author `backlog-performance-tuning/SKILL.md` with the investigation order, installed
      `openspec-explore` handoff, bounded evidence use, alternative-cause checks, candidate register,
      owner gate, publication selection, and private report. Verify the skill never delegates a public
      write to the exploration method.
- [x] 4.2 Define the passive, re-analysis, and isolated reproduction boundaries. Cover the 30-minute
      investigation budget, one experiment, three repetitions, five-minute experiment budget, live-review
      protection, throwaway environment, and prohibited interventions.
- [x] 4.3 Document both stable title forms, the ordered public body sections, recurrence metrics,
      anonymized comparison, missing measurement contract, and confidentiality rules. Verify examples
      contain no machine paths, session content, private identifiers, or approval labels.
- [x] 4.4 Update the backlog skill and `docs/plugins.md` with the disabled default, label prerequisite,
      bootstrap and sync behavior, measurement modes, initial calibration policy, source limitations,
      private state, retry behavior, and rollback. Run `pnpm exec biome check --write` on the edited
      Markdown files and verify the resulting changes.

## 5. Serial integration, delivery, and acceptance — `packages/plugin-backlog/src/host/config.ts`, `packages/plugin-backlog/src/host/index.ts`, `packages/plugin-backlog/src/host/preflight.ts`, `packages/plugin-backlog/src/host/schedule.ts`, `packages/plugin-backlog/src/host/tools.ts`, `packages/plugin-backlog/package.json`, `packages/plugin-backlog/test/config.test.ts`, `packages/plugin-backlog/test/plugin.test.ts`, `packages/plugin-backlog/test/preflight.test.ts`, `packages/plugin-backlog/test/schedule.test.ts`, `packages/plugin-backlog/test/skills.test.ts`, `packages/plugin-backlog/test/discovery.test.ts`, `packages/plugin-backlog/test/tools.test.ts`, `packages/plugin-backlog/lib/`, `packages/plugin-observability/lib/`, `packages/setup/`, `resource:setup-generation`

- [x] 5.1 Integrate the committed contracts and independently checked lanes. Register the disabled
      `performance-tuning` discovery default with the daily 03:00 UTC rule and cap 1, the bundled skill,
      its publishable asset, and the read-only Host tool. Verify existing registry overrides, kind
      validation, label keys, discovery defaults, and catalog descriptions remain correct.
- [x] 5.2 Wire the derived window instant and main-project evidence context into the existing
      fresh-session discovery delivery. Add conditional prerequisite checks for the label, skills, and
      tools, including the case-insensitive approval-label collision, and verify the derivation against
      the real delivery contract rather than a stubbed field. Verify initial installation schedules
      nothing, bootstrap creates exactly one enabled task, repeated bootstrap is idempotent, and sync
      updates or removes only the owned task. One shared RRULE parser rejects non-UTC DTSTART, duplicate
      INTERVAL, and unsupported parameters before registry copy/sync while preserving the old registry;
      window records retain schedule membership across DAILY/INTERVAL/DAILY cycles and lease handoff keeps
      every research session excluded. Verify Vitest reports receive expanded descendants exclusions and
      fail closed on unknown origin; publisher authorization evaluates the clock function freshly during
      GitHub reads and between reopen/label/comment writes; freeze rejects dates/versions/percentages in
      either title part while documented hyphen-separated examples pass. Two sessions sharing a runId cannot share a live attempt; freeze
      rejects comma/owner/reserved-marker drafts while keeping claimed; rejection matching uses frozen
      occurrence/logical runId even when the session id differs or runId was omitted.
- [x] 5.3 Connect the performance window decision to the shared `backlog_publish` path without changing
      the common fingerprint, label map, new-issue cap semantics, monitor, or unrelated jobs. Verify an
      unsolicited second finding cannot bypass the window decision through the registered Host tool.
- [x] 5.4 Run an isolated end-to-end acceptance in a throwaway `DSH_HOME` with a fake project, independent
      automation checkout, synthetic session and workflow history, and stubbed schedule and GitHub
      services. Verify all selection modes, both issue types from raw production observations through the
      registered evidence tool, quiet completion, recurrence (including DAILY INTERVAL and a changed
      DTSTART/sync with existing completed windows), interruption, fresh-session replay from the stored
      frozen body/labels alone, terminal sanitizer rejection and the next window, research exclusion
      across all sources with descendants, exact/owner-label collision refusal before tokens, private
      state placement, and unchanged working trees
      and indexes. Confirm that no production service or owner profile is modified.
- [x] 5.5 Calibrate the initial thresholds and investigation budget against representative independent
      workload samples. Record sample availability, uncertainty, coverage, unsupported source areas,
      and the cost of the investigation. Retain the documented initial values where evidence does not
      justify a change.
- [x] 5.6 Run `pnpm design:mockups:check add-performance-tuning-automation` and
      `openspec validate add-performance-tuning-automation --strict`. Verify the interface requires no
      mockup and the complete delta scenarios pass validation.
- [x] 5.7 Regenerate and build the shipped output with the repository commands when no live review is
      running. Commit the generated plugin and setup artifacts with their sources. Run `pnpm gen:check`,
      `pnpm validate:repo`, `pnpm validate:composition`, `pnpm validate:installer`, and
      `pnpm workflows:parity --check`. Verify the rebuilt committed output has no drift.
- [x] 5.8 Run the full `pnpm check` once for the pinned integration batch with the configured worker pool.
      Verify the affected suites and full gate pass, the parent backlog behavior remains intact, and no
      new install-time script or release request is introduced.
- [ ] 5.9 Confirm that `add-backlog-automation` has supplied the main `backlog-automation` capability
      before synchronization. Reconcile overlapping accepted registry changes, preserve unrelated
      requirements and scenarios, and verify both capability deltas against the resulting main specs.

## Workflow follow-up

- Keep every checked task covered by its current committed task-review PASS and obtain the required
  integration review.
- Run `pnpm reviews:check --change add-performance-tuning-automation` before archiving.
- Sync the deltas only after their parent requirements exist and archive through the existing
  workflow-owned approval boundary.
