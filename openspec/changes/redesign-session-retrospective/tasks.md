# Tasks

## 1. Issue state, labels and active discovery

Owns `packages/plugin-session-retro/src/host/issue-state.ts` and its new tests.

- [ ] 1.1 Add failing tests for the controlled label contract: `retro`, at least one theme from the controlled set, exactly one `retro:confidence-*`, multi-theme acceptance, and rejection of missing, unknown or legacy `retro:repeat`/`retro:hot` labels; implement the constants and validation; verify `pnpm exec vitest run packages/plugin-session-retro/test/issue-state.test.ts` passes.
- [ ] 1.2 Add failing tests for the schema-versioned issue state block and active-hypothesis discovery: valid block parsing, required identity/state/protocol/scope/observation/completion fields, rejection of unknown schema versions, open `retro` issues with valid blocks selected, invalid or due-free-text issues excluded; implement the parser and discovery model; verify the same test file passes.
- [ ] 1.3 Lane review: request a fresh read-only Codex lane review of tasks 1.1–1.2 and the owned path; record the reviewer, commit, verdict, findings and closure in `openspec/changes/redesign-session-retrospective/reviews/lane-1.md`; repair any must-fix finding and re-review before the lane is complete.

## 2. Local technical state, metric collection and dashboard

Owns new run-state, local-metrics and dashboard modules and their tests, plus new template assets under `packages/plugin-session-retro/assets/session-retro/`; does not change the existing skill body.

- [ ] 2.1 Add failing tests for the local run state and `tasks.md` template: run identity, window, template version, ordered phases including due-hypothesis review, local JSONL persistence with atomic replacement and lock, resume of an unfinished run on retry, scheduler delivery not counted as completion, and `completed`/`incomplete` results; implement the module and template asset; verify `pnpm exec vitest run packages/plugin-session-retro/test/run-state.test.ts` passes.
- [ ] 2.2 Add failing tests for fresh local metric collection: aggregation up to one fixed cutoff from existing local `sessionQuery`/Observability inputs, exclusion of retrospective service sessions, DSH subagents and Codex, persistence of aggregates, coverage and gaps, and ordering that prevents due-hypothesis analysis before a fresh cutoff; implement the module; verify `pnpm exec vitest run packages/plugin-session-retro/test/local-metrics.test.ts` passes.
- [ ] 2.3 Add failing tests for per-PC dashboard generation: self-contained HTML from the local aggregate store, append-only period history, required window/cutoff/timezone/definition/count/coverage fields, missing day versus zero errors, correction revisions, embedded JSON schema/validation/atomic write/extraction without JavaScript, excluded raw content and no shared-file mutation; implement the generator and fixtures; verify `pnpm exec vitest run packages/plugin-session-retro/test/dashboard.test.ts` passes.
- [ ] 2.4 Lane review: request a fresh read-only Codex lane review of tasks 2.1–2.3 and owned paths; record it in `openspec/changes/redesign-session-retrospective/reviews/lane-2.md`; repair any must-fix finding and re-review.

## 3. Publisher, HTML rationale and tracker adapters

Owns `packages/plugin-session-retro/src/host/rationale.ts`, changes to `publisher.ts`, and new/updated publisher tests.

- [ ] 3.1 Add failing tests for versioned HTML rationale generation: required evidence/RCA/protocol/guardrail/risk sections, revision number and content hash, explicit replacement of an earlier version, self-contained markup and absence of raw sessions, quotes, secrets or machine paths; implement rationale generation; verify `pnpm exec vitest run packages/plugin-session-retro/test/rationale.test.ts` passes.
- [ ] 3.2 Update publisher preflight, plan and read-back for the new label contract, state-block format, `Refs #N` before final closure, no legacy priority labels, and canonical-issue deduplication across issues and active changes; add failing tests first, then implement and verify the affected `publisher*.test.ts` files pass.
- [ ] 3.3 Add tracker adapter coverage for GitHub and OneDev where supported: issue creation, state-block updates, comments, inventory reads, routing project findings to the project tracker and DSH/setup findings to `dsh-studio`, durable versioned HTML reference when inline rendering is unavailable, ambiguous-response read-back and retry without duplicate issue/comment; add failing fixture tests before implementation; verify the new adapter tests pass.
- [ ] 3.4 Extend exact-content sanitization to issue bodies, state blocks, HTML rationale and comments; add failing tests for session identifiers, owner quotes, credentials, absolute paths, foreign project names, untracked paths and private HTML/JSON; implement and verify the sanitizer and read-back tests pass.
- [ ] 3.5 Lane review: request a fresh read-only Codex lane review of tasks 3.1–3.4 and owned paths; record it in `openspec/changes/redesign-session-retrospective/reviews/lane-3.md`; repair any must-fix finding and re-review.

## 4. Hypothesis lifecycle, conditional OpenSpec Change and decision policy

Owns new lifecycle and decision-policy modules and their tests; no changes to tracker publication or local metrics modules.

- [ ] 4.1 Add failing tests for hypothesis lifecycle and state synchronization: `proposed → accepted → implementing → measuring → adopted / ineffective / inconclusive / rolled_back` and `proposed → rejected`; single responsible writer; baseline before Apply; confirmed exposure; `inconclusive` continuation; final state recorded in the issue and linked Change; implement the lifecycle model; verify the new lifecycle tests pass.
- [ ] 4.2 Add failing tests for conditional OpenSpec Change integration using temporary repositories: no Change before acceptance, no Change for a pure observation, Change creation only for a tracked repository change, approved protocol in Change design, baseline/exposure/observation/decision/rollback tasks kept open through measurement, active-through-observation behavior, `Refs #N` instead of `Fixes #N` while measuring, final delta reconciliation after adoption or rollback, and `skip_specs` only where supported; implement and verify the lifecycle integration tests pass.
- [ ] 4.3 Add failing tests for bounded automatic decisions: due hypothesis analysis uses fresh metrics and confirmed exposure; guardrail violation stops exposure and performs only a pre-approved reversible rollback with backup and rollback target; improvement yields a keep recommendation; missing, stale, confounded or insufficient data yields `Inconclusive`; no automatic keep from two metric values; evidence labels and no model-confidence percentages; implement and verify the decision-policy tests pass.
- [ ] 4.4 Lane review: request a fresh read-only Codex lane review of tasks 4.1–4.3 and owned paths; record it in `openspec/changes/redesign-session-retrospective/reviews/lane-4.md`; repair any must-fix finding and re-review.

## 5. Runtime wiring, skill, documentation and setup

Owns `packages/plugin-session-retro/src/host/index.ts`, `packages/plugin-session-retro/assets/session-retro/SKILL.md`, shared plugin documentation and setup files.

- [ ] 5.1 Wire the new modules and tools into the plugin entry point; update catalog text and skill registration; verify registration starts no scan, schedule, tracker call or publication; add or update entry-point tests and verify `pnpm exec vitest run packages/plugin-session-retro/test/skill-provider.test.ts packages/plugin-session-retro/test/publisher-spawn.test.ts` passes.
- [ ] 5.2 Update the bundled `session-retro` skill and user-facing plugin documentation for the local run order, `tasks.md`, labels, issue state block, versioned HTML rationale, OpenSpec Change lifecycle, dashboard and owner decisions; verify the existing skill-content tests pass and the documented workflow matches the delta spec.
- [ ] 5.3 Update setup documentation/templates for the automation task, required labels and canonical target repository configuration where needed; keep installation free of scheduling, scanning and publication; run `pnpm gen` if setup sources changed, `pnpm gen:check` and the relevant setup validation tests, and verify with tests that no install-time retro action occurs.
- [ ] 5.4 Lane review: request a fresh read-only Codex lane review of tasks 5.1–5.3 and owned paths; record it in `openspec/changes/redesign-session-retrospective/reviews/lane-5.md`; repair any must-fix finding and re-review.

## 6. Final serial integration and delivery

- [ ] 6.1 Run a bounded seam pass over the merged diff: remove duplicate mechanisms, state rules and unnecessary adapters; verify affected tests and package checks; confirm no new DSH Host interception handler was added (if implementation requires one, add a full-lifecycle multi-session load scenario before editing that seam).
- [ ] 6.2 Run the full verification gate for the change and resolve failures: affected package suites, `pnpm verify:changed`, `pnpm gen:check`, `pnpm build`, `pnpm validate:repo`, and confirm `git diff --exit-code` after build; verify all checks pass on the final tree.
- [ ] 6.3 Produce conformance mapping from every delta requirement and scenario, proposal goal and design decision to implementation, tests and rendered dashboard/rationale evidence in `openspec/changes/redesign-session-retrospective/reviews/conformance.md`; close every gap and verify the mapping is complete.
- [ ] 6.4 Request a fresh read-only Codex integration review of the combined tree, conformance map and full-gate results; record reviewer, commit, verdict, findings and closure in `openspec/changes/redesign-session-retrospective/reviews/integration-review.md`; repair and re-review any must-fix findings.
- [ ] 6.5 Record the motion-evidence decision in the integration review: no interactive DSH UI surface is added, so motion recording is not applicable; if a user-visible generated dashboard or rationale output changed, inspect its final rendered fixture states and record that evidence. Verify the recorded decision exists and matches the final tree.
- [ ] 6.6 Update the branch with the current target branch, resolve conflicts, rerun affected checks and the full gate if code or base changed, confirm the implementation PR is mergeable with no conflicts, and open or update it with change links, review records, conformance evidence, checks and deferred findings. Verify the PR URL, mergeability and recorded links; do not merge it.

## Workflow follow-up

- After an independent spec-review PASS, commit the planning artifacts, open the plan-only PR and wait for the owner to merge it before starting Apply.
- Apply the tasks in a refreshed implementation branch; only the owner merges the implementation PR.
- After owner-merge and release verification, prepare the archive PR, sync the accepted delta into the main spec and archive only after the owner merges the archive PR.
- Do not deploy or run live profile/publication operations as part of the implementation tests; the owner enables the daily automation task per PC after release.
