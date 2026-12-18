# Tasks

## 1. Derived review disposition and unchanged-input guard

- [ ] 1.1 Implement one shared review-disposition evaluation (`approved`, `live`, `needs_repair`, `review_error`, `due`) from the authoritative record, current digest/coverage binding, and authenticated live coverage; add focused tests covering unchanged `FINDINGS`, current published `ERROR`, changed digest/coverage, pending run without executor, and historical task `PASS`; verify with `pnpm exec vitest run packages/plugin-workflows/test/review.test.ts packages/plugin-workflows/test/review-scheduler.test.ts`.
- [ ] 1.2 Apply the guard across model starts, managed starts, batch starts, recovery/adoption, and unconsumed explicit retries at admission and again immediately before provider activation; assert zero activations on unchanged inputs, one activation after changed inputs, and one winner for concurrent starts or a publication during admission; verify with the affected review scheduler/host/tool test files.
- [ ] 1.3 Preserve existing bounded retry behavior for unfinished transport attempts and discarded-input/stale-record handling while suppressing only published matching non-`PASS` settlements; add regression cases to the review failure/queue tests and run them.

## 2. Repair-handoff turn-close behavior

- [ ] 2.1 Extend the logical review-close input with `needsRepair` and allow turn close when only live or `needs_repair` units remain; keep uncovered refusal and published-`ERROR` diagnostic/bounded handling, prevent duplicate missing-portable-approval steering, and record no `VIOLATION` or approval; add gate/host tests and run `pnpm exec vitest run packages/plugin-workflows/test/gates.test.ts packages/plugin-workflows/test/owned-gates.test.ts packages/plugin-workflows/test/review-host.test.ts`.
- [ ] 2.2 Prove `needs_repair` never satisfies task approval, whole-spec completion coverage, integration readiness, archive authorization, or managed merge; add refusal regressions and run the relevant review/approval/integration-readiness/merge tests.

## 3. Owner-authorized unchanged re-review

- [ ] 3.1 Add optional `requestOwnerOverride` to the `workflows` start action and reject it for batch starts, other actions, non-review definitions, and ambiguous selectors; verify schema and bounded diagnostics with tool tests.
- [ ] 3.2 Implement direct owner confirmation through the existing host question service, bind the one-use authorization to workspace, change, rule, phase, unit, covered task ids, digest, optional scope digest, and settlement fingerprint, and revalidate under the admission path before consumption/activation; add tests for yes, denial, timeout, unavailable service, stale binding/settlement, stop precedence, restart loss, and replay; verify with `pnpm exec vitest run packages/plugin-workflows/test/tools.test.ts packages/plugin-workflows/test/review-resume.test.ts` plus the affected host test.

## 4. Repair-first guidance and documentation

- [ ] 4.1 Remove ordinary fresh-round alternatives from initial/stored/queued settlement, recovery, status, close, and integration-readiness diagnostics; ensure every `FINDINGS` presentation names unit, verdict, digest, record, and finding counts, directs P0 repair and P1 deferral, and keeps the owner exception separate; add cross-surface assertion tests and run the affected review/gate/status suites.
- [ ] 4.2 Update `docs/workflows.md` and any review-contract documentation describing fresh-round remedies or repair-handoff close; run `pnpm exec biome check --write` on touched Markdown and verify the documented behavior matches the delta spec.

## 5. Integration acceptance

- [ ] 5.1 Add the five-unit regression fixture with four unchanged `FINDINGS` records and one unchanged published `ERROR`; verify an ordinary batch start activates zero reviewers, changed reviewed inputs make only the affected unit eligible, a matching `PASS` still uses zero reviewers, and owner confirmation permits exactly one exceptional round; run the new regression and the workflows review suites.
- [ ] 5.2 After reviews settle, run the integration checks: `openspec validate require-repair-before-rereview --strict`, `pnpm design:mockups:check require-repair-before-rereview`, `pnpm gen:check`, `pnpm validate:repo`, and one full `pnpm check` on the pinned revision; record commands, revision, and outcomes without generated drift.

## Workflow follow-up

- Obtain current spec, task-review, and integration-review PASS records through the Workflows gates.
- Synchronize the reviewed delta into the main specs and archive through the existing archive gate.
- Request exact-head managed merge authorization immediately before any integration into the target.
- Prepare any release separately and only under existing owner authorization.
