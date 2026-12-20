# Performance tuning automation — acceptance and calibration evidence

This record covers tasks 5.4 and 5.5 for `add-performance-tuning-automation`. Every run used
throwaway temporary directories and synthetic session, workflow, review, and Vitest histories. No
live Host service, Desktop profile, repository checkout, or GitHub credential was used.

## Task 5.4 — isolated end-to-end acceptance

Command:

```text
pnpm exec vitest run packages/plugin-backlog/test/performance-acceptance.test.ts
```

Result on rerun: **5 tests passed, 0 failed** at current HEAD `3949815d0` (merge of prior
acceptance commit `295862a56` with `main` at `825a5a40b`). The validation matrix exercised:

- **Throwaway environment.** `DSH_HOME` is set to a temporary directory and verified empty and
  unchanged after collection, window, schedule, and publication runs. The fake project and the
  independent automation checkout live under one temporary root; the project includes a tracked
  sentinel and a `.git/index` sentinel.
- **Selectors and production sources.** All four selectors (`current`, `previous`, `recent`,
  `historical`) derive exact half-open bounds from the scheduled UTC instant. The registered
  `performance_evidence` tool reads real observability `collectProjectEvidence` output over
  `FixtureQuery` sessions, real `.dsh/workflows/events/*.jsonl` phase records, real
  `.dsh/workflows/records` and `runs` review records, and a real `.vitest/json/output.json` report.
  Sessions, workflows, reviews, and tests are `read`; builds, CI, and interactions are
  `unavailable` with explicit `missing` entries and coverage limitations.
- **Research exclusion across every source.** A recorded research session and its descendant are
  excluded from sessions, workflow phases, review records, and Vitest suites; the calling session
  is excluded as well. The observed sources retain only the owned 3 workflow phases, 1 review,
  and 2 test suites; the session candidate keeps 3 independent samples with p95 below 30 minutes;
  the serialized bundle contains no absolute project path or session ids.
- **Selection modes and both finding types.** Raw repeated workflow phases stay unverified without
  confirmations (`mode: insufficient`). Confirmed and estimated confirmations select the matching
  mode and verify the optimization candidate; the D8 confirmation yields a `measurement-gap`
  candidate whose exposure is the measured duration sum of 33 minutes (10 + 11 + 12), not a
  percentile-derived or recoverable-time value.
- **Quiet window and durable state.** The registered `performance_window` tool claims and completes
  a window as `quiet`; a fresh claim reports the stored quiet replay. The journal is written under
  the automation checkout's `.dsh/backlog/performance/`; the main project is not touched.
- **Schedule lifecycle and recurrence.** The disabled default creates no task; bootstrap creates
  exactly one `Backlog: performance-tuning` task with the default daily 03:00 UTC rule, the private
  registry/job marker, and the automation checkout. Repeated bootstrap is idempotent. Sync changes
  the rule to `FREQ=DAILY;INTERVAL=2` with the same `DTSTART` while retaining the completed quiet
  window, then changes `DTSTART` to `20261220T030000Z` daily while retaining earlier completed
  windows; subsequent claims resolve the three expected instants and complete quiet. Disabling
  the job removes only its owned task and preserves the window records.
- **Interruption, handoff, and fresh-session replay.** A lease-expired pending window is claimed by
  a second session with the original frozen intent. Publication uses only the stored frozen title,
  body, labels, occurrence, and logical run id; it creates one app-authored issue with the
  `performance-optimization` label. A new session then claims the terminal `published` replay and
  cannot publish again or mint another token.
- **Terminal sanitizer rejection and next window.** An unsafe machine path in a frozen draft is
  rejected before any issue write; the window becomes terminal `rejected` with the selection,
  research session, and sanitizer rule retained. The following day's window is claimable normally.
- **Label collision refusal before tokens.** Case-variant `labels.approval` and owner
  `labels.explore` collisions, and a draft carrying the approval label, are refused before any
  token or GitHub call.
- **Unchanged working trees and indexes.** The fake project (tracked files and `.git/index`) is
  unchanged. Only private git-ignored `.dsh/` state changes in the automation checkout; other
  automation files and `DSH_HOME` stay unchanged. No production service or owner profile is
  accessed.

## Task 5.5 — calibration evidence and decision

### Sample availability

A representative independent owner workload sample set is not available in this isolated
environment; only repository fixtures and synthetic measurements exist. The isolated acceptance
and focused suites exercised representative synthetic shapes:

- 3 independent workflow phase executions of 10, 11, and 12 minutes, giving a positive measured
  excess over the fastest comparable run and meeting the 3-sample direct threshold;
- 3 independent synthetic session episodes of 5, 10, and 15 minutes with research and caller
  outliers excluded;
- 1 completed review record and 2 owned Vitest suites, with an excluded research suite showing the
  fail-closed origin filter.

These samples are synthetic and do not represent real workload distributions, so changing a
threshold from them would be overfitting rather than calibration.

### Retained policy and budget

The documented initial policy in `packages/plugin-backlog/src/host/performance-ranking.ts`
(`RANKING_POLICY`) is retained unchanged:

| Criterion | Retained value |
| --- | ---: |
| Current affected observation | 1 |
| Independent direct observations within seven days | 3 |
| Comparative observations per side | 10 |
| Statistical hypothesis observations per side | 20 |
| Applicable measurement coverage | 80% |
| Maximum relative uncertainty | 25% |
| Minimum `Q` and `A` for optimization publication | 2 each |
| Substantive measurement-gap materiality floor | 5 minutes (300000 ms) |

The investigation budget in the bundled skill and Host lease is also retained unchanged:
30-minute investigation budget; at most one isolated experiment; up to three repetitions; a
five-minute combined experiment budget inside the 30-minute budget; default window lease 45
minutes (2700000 ms) so the investigation plus publication fits one claim.

### Uncertainty, coverage, unsupported areas, and investigation cost

- **Uncertainty** is reported as `(U - L) / (U + L)` sensitivity to the supported impact bounds,
  not a statistical confidence interval. Synthetic single-point ranges produce zero uncertainty;
  no real workload distribution is available to calibrate the 25% gate against production
  variance, so the initial gate stays.
- **Coverage** is recorded per source and candidate. The synthetic acceptance reads sessions,
  workflows, reviews, and tests, while builds, CI timing, and interaction evidence have no
  producer in the isolated environment and remain explicitly `unknown` with coverage limitations
  rather than measured zeros. Empty distributions and incomplete percentile samples also remain
  explicit.
- **Unsupported source areas** include build and CI timings, UI interaction evidence, direct owner
  attention, and complete cross-session dependencies; no threshold change is inferred from their
  absence.
- **Cost of investigation** is bounded by the 30-minute budget, one isolated experiment with at
  most three repetitions and a five-minute combined experiment budget, and the 45-minute claim
  lease covering publication; the job runs once per daily window and performs no production
  profiling, dependency installation, or production-service interference.
- The policy stays in one tested location. `performance-skill.test.ts` keeps the documented
  calibration values in sync with `RANKING_POLICY` and pins the investigation-budget wording;
  `performance-ranking.test.ts` covers the 3/10/20 sample boundaries, 80% coverage, and 25%
  uncertainty gates; the isolated acceptance covers the substantive five-minute gap floor.

Decision: **retain all initial thresholds and budget values**; the available evidence does not
justify a change.

## Task 5.9 — parent capability prerequisite (open)

`openspec/specs/backlog-automation/spec.md` is absent from the main specs, and
`add-backlog-automation` still has unchecked implementation tasks. The parent capability has not
yet been synchronized, so this change's `backlog-automation` delta cannot be applied. Once the
parent lands, reconcile the overlapping registry requirements with
`add-dependency-update-automation` and `add-tokenomics-automation` before syncing this delta.
