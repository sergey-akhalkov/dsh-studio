# Conformance — add-auto-goal-and-user-only-blockers

Reviewed tree: `a295bd230` code (branch `auto-goal-user-blockers`; fresh-validation repair `ce61a9899`; regenerated build `a295bd230`; merged `origin/main` through `8f2248bb5`, whose only additional change after `03a42cec8` was the desktop plugin-selection profile sync in `profiles/desktop.plugins.json`).

## Observed commands

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-goal-loop/test` — 3 files, 43 tests passed: `runtime.test.ts` 34, `pre-step.integration.test.ts` 8, `full-lifecycle.integration.test.ts` 1 (5.25 s). Full-lifecycle recorded counts: model requests `root-a` 8, `root-b` 8, `side-child` 1; created goals `root-a` 2, `root-b` 1, `side-child` 0; goal rounds `root-a` `[1, 1]` across two goals, `root-b` `[1, 2]`; one context generation 1 → generation 2 restart.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-working-principles/test packages/plugin-openspec/test packages/plugin-refactoring/test packages/plugin-exploratory-testing/test packages/plugin-issue-triage/test` — 26 files, 614 tests passed.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/fragments.test.ts scripts/test/generate.test.ts packages/plugin-session-retro/test/evidence.test.ts scripts/test/dogfood.test.ts scripts/test/validate-composition-defaults.test.ts packages/plugin-observability/test/rows.test.ts packages/plugin-observability/test/client.test.ts packages/plugin-observability/test/signal-map.test.ts` — 8 files, 308 tests passed.
- `DSH_SKIP_UPDATE=1 pnpm build` + `DSH_SKIP_UPDATE=1 pnpm gen` — 27 packages built, 10 client bundles, 928 generated files; `pnpm gen:check` passed and working tree clean after generation.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo` — 2230 files, 27 plugin packages, no problems.
- `openspec validate add-auto-goal-and-user-only-blockers --strict` — valid.
- `openspec list --specs` — lists active specs and does not include `goal-continuity`.

## Full gate (task 3.6)

Run on the pinned tree with `DSH_SKIP_UPDATE=1`, and re-run after merging `origin/main` `8f2248bb5`:

- `pnpm check` — passed: typecheck, lint, build, full Vitest (`297 passed | 1 skipped` files; `3798 passed | 5 skipped` tests).
- `pnpm verify:changed` — passed: `verify:changed:static` and affected suite (shared inputs changed; full suite run).
- `pnpm validate:repo` — 2230 files, 27 plugin packages, no problems.
- `DSH_SKIP_UPDATE=1 pnpm build` — 27 packages, 10 client bundles; `git diff --exit-code` after build exited 0.
- `pnpm gen:check` — 928 generated files match (27 plugins, 1 library).
- `dsh.json` is unchanged (`runtime: 0.4.0-rc.1`, `enginesDsh: >=0.4.0-rc.1`); no existing DSH pin moved; the only added DSH manifest pins are test dependencies at `0.4.0-rc.1`.

Integration review round 1 returned FINDINGS for cached repeated block verdicts; the cache and its state were removed in `ce61a9899`, generated output was rebuilt in `a295bd230`, and the fresh lane 1 review PASS (`reviews/lane-1.md` round 4) covers `a295bd230`.

## Delta requirements and scenarios

### `goal-loop`

| Requirement | Scenario | Evidence | Status |
| --- | --- | --- | --- |
| Direct-message goal presence | First work message creates a goal | `packages/plugin-goal-loop/test/runtime.test.ts` → creates a goal from a published direct message only at the model boundary; `pre-step.integration.test.ts` → creates an armed goal before the adapter request; `full-lifecycle.integration.test.ts` observation at `root-a` request #0 has active/armed goal before dispatch. | met |
| Direct-message goal presence | Completed goal is replaced by a new request | `runtime.test.ts` → applies the direct-message state policy (`complete` creates); `full-lifecycle.integration.test.ts` creates goal 2 on `root-a` after goal 1 completes. | met |
| Direct-message goal presence | Disarmed active goal is rearmed | `runtime.test.ts` → applies the direct-message state policy (`active disarmed` resumes, objective unchanged). | met |
| Direct-message goal presence | Owner pause is preserved | `runtime.test.ts` → state policy (`paused` creates/resumes nothing); `full-lifecycle.integration.test.ts` explicit `/goal pause`, message while paused, and message after restart leave phase `paused` and activation `disarmed`. | met |
| Direct-message goal presence | Validated stop is not auto-resumed | `runtime.test.ts` → state policy (`validated stop` creates/resumes nothing), valid stop waits for confirmed resume; `pre-step.integration.test.ts` and `full-lifecycle.integration.test.ts` real resume gate. | met |
| Goal creation timing and reentrancy | Accepted message gets a goal before the request | `pre-step.integration.test.ts` → creates an armed goal before the adapter request; `full-lifecycle.integration.test.ts` observation `root-a` #0. | met |
| Goal creation timing and reentrancy | Downstream rejection creates no goal | `pre-step.integration.test.ts` → rejects step and removes direct message; `full-lifecycle.integration.test.ts` rejected/removed attempts leave no goal, no create event, zero requests. | met |
| Goal creation timing and reentrancy | Listener error or abort creates no goal | `pre-step.integration.test.ts` → pre-step listener throws; `full-lifecycle.integration.test.ts` thrown pre-step leaves no goal/requests. | met |
| Goal creation timing and reentrancy | Abort during publication creates no goal | `pre-step.integration.test.ts` → turn aborts during `user/message` publication; `full-lifecycle.integration.test.ts` publication abort leaves no goal, no create event, zero requests. | met |
| Goal creation timing and reentrancy | No reentrant append | `packages/plugin-goal-loop/src/host/index.ts` performs no Goal Service mutation in `session/event`; real `SessionStore` composition passes accepted-message publication and model-boundary creation in both integration tests without a reentrant-append error. | met |
| Direct-message eligibility and isolation | Service notice is ignored | `runtime.test.ts` → ignores non-direct sources and subagent or side sessions (`goal-loop`, `goal`, `runtime-context`, undefined); source filter requires `source.kind === 'user'`. | met |
| Direct-message eligibility and isolation | Subagent or side session is ignored | `runtime.test.ts` same test (`subagent`, `side` origins); `full-lifecycle.integration.test.ts` `side-child` request has no goal, no create event, count 1. | met |
| Direct-message eligibility and isolation | Native goal control keeps its own semantics | Hook listens only to published `user/message` with `source.kind === 'user'`; `pre-step.integration.test.ts` `/goal resume` bypass; `full-lifecycle.integration.test.ts` real `/goal pause`. | met |
| Direct-message eligibility and isolation | Two sessions stay independent | `pre-step.integration.test.ts` → keeps two root sessions isolated; `full-lifecycle.integration.test.ts` holds `root-a` request #4 while `root-b` traffic runs, asserts separate goals/objectives/rounds and no cross mutation after restart. | met |
| Direct-message eligibility and isolation | Attachment-only message | `runtime.test.ts` → uses a neutral objective for an attachment-only message. | met |
| Objective reconciliation and completion | Status question preserves the task | `runtime.test.ts` → active armed state policy leaves goal untouched; `packages/plugin-working-principles/assets/working-principles/contract.md` + `prompt.test.ts`/`budget.test.ts` require status/ack preservation; `full-lifecycle.integration.test.ts` paused status message leaves objective/rounds unchanged. | met |
| Objective reconciliation and completion | Refinement preserves the original mission | `contract.md` + `prompt.test.ts`/`budget.test.ts` require edit only on new scope/constraints and keeping the original request where it still applies; `src/host/index.ts` never edits objective on every message; existing `update_goal edit` authority remains. | met |
| Objective reconciliation and completion | Fully answered request completes | `contract.md`/prompt tests require completing a satisfied auto-goal this turn; `full-lifecycle.integration.test.ts` round 1 calls real `update_goal complete` and observes goal completed; `runtime.test.ts` allows complete through the native tool. | met |
| Technical re-arm and independent audit | Technical stop retries | `runtime.test.ts` → retries technical failure with capped exponential delay; does not reset backoff before a completed round; `full-lifecycle.integration.test.ts` request #3 fails technically and request #4 starts after the backoff rearm. | met |
| Technical re-arm and independent audit | Owner and terminal states are never resumed | `runtime.test.ts` → never auto-resumes owner pause, completion, or round-limit; keeps owner Stop distinct; `full-lifecycle.integration.test.ts` paused goal stays paused across restart and round-limit stays blocked. | met |
| Technical re-arm and independent audit | Validator unavailable | `runtime.test.ts` → refuses stop and denies resume when validator is unavailable; prompt/parser tests. | met |
| Technical re-arm and independent audit | Periodic audit finds a loop | `runtime.test.ts` → audits every 8 completed rounds and injects a concrete plan; validated audit stop becomes `validated-stop`; unavailable audit holds without rounds; owner pause stops audit retry; `runtime.test.ts` prompt assertion. | met |
| User-only blocker definition | Review finding is work | `runtime.test.ts` → rejects invalid blocked proposal with validator plan; audit prompt assertion includes `Review findings, FAIL verdicts, missing tests`; `full-lifecycle.integration.test.ts` real denied block proposal has continuation plan and goal stays active. | met |
| User-only blocker definition | Missing integration coverage | Validator prompt tests require missing tests/scenarios in non-blockers; full-lifecycle denied proposal prompt includes the non-blocker rule. | met |
| User-only blocker definition | Technical limit is not a blocker | `runtime.test.ts` → round-limit status and no auto-resume; prompt non-blocker list; `full-lifecycle.integration.test.ts` round limit is final blocked state, not validated-stop. | met |
| User-only blocker definition | User login is a valid stop | `runtime.test.ts` → applies valid stop as `validated-stop`; `full-lifecycle.integration.test.ts` MFA stop sets `validated-stop` with exact `Waiting for you:` action and real tool denial. | met |
| User-only blocker definition | Independent work remains | Validator prompt requires `continue` with concrete `nextAction` when a route remains; `runtime.test.ts` invalid blocked proposal returns continue plan and keeps goal active; full-lifecycle review-findings proposal returns continuation plan. | met |
| Validated-stop resume confirmation | Non-resolving message stays waiting | `runtime.test.ts` → valid stop waits for confirmed resume (non-resolving denied); `pre-step.integration.test.ts` real resume gate; `full-lifecycle.integration.test.ts` real `update_goal resume` denied, goal stays blocked. | met |
| Validated-stop resume confirmation | Resolving confirmation resumes | `runtime.test.ts` resolving direct message + validator allow resumes; `pre-step.integration.test.ts` real tool `get_goal` → `update_goal resume`; `full-lifecycle.integration.test.ts` positive tool succeeds and observed goal changes blocked → active/armed. | met |
| Validated-stop resume confirmation | Explicit owner resume | `pre-step.integration.test.ts` → `/goal resume` bypasses agent resume gate; `full-lifecycle.integration.test.ts` real `/goal pause` command. | met |
| Validated-stop resume confirmation | Validator unavailable | `runtime.test.ts` → denies an agent resume when resume validation is unavailable and leaves goal blocked. | met |
| Blocker presentation | Waiting-for-user label | `runtime.test.ts` → status maps `validated-stop` to `WAITING_USER`; valid stop message contains `Waiting for you:`; `full-lifecycle.integration.test.ts` blocked reason and tool denial expose the exact MFA action. | met |
| Blocker presentation | Round-limit label | `runtime.test.ts` → status maps `round-limit` to `LIMIT_REACHED`, distinct from `WAITING_USER`; `full-lifecycle.integration.test.ts` final state is `round-limit`. | met |
| Blocker presentation | Queue failure retry | `runtime.test.ts` state policy treats `queue-failed` as a technical block (no create/resume); `src/host/index.ts` maps blocked non-terminal codes to retry wait and re-arms; technical retry tests cover backoff. | met |
| Goal-loop composition and off switch | Plugin row disabled | `packages/plugin-goal-loop/cordis.fragment.yml` adds one row; all behavior lives in `apply` and no separate driver/plugin is registered; disabling the row removes the hook, validator, re-arm, and notices. `runtime.test.ts` and `full-lifecycle.integration.test.ts` do not require a competing driver. | met |
| Goal-loop composition and off switch | No duplicate execution driver | `full-lifecycle.integration.test.ts` exact goal-round history (`root-a` two distinct goals each round 1; `root-b` one goal rounds 1,2), no duplicate round; `scripts/validate-composition.ts` asserts stock `goal-round-driver` plus goal-loop row; source has no driver implementation. | met |

### `session-guidance`

| Requirement | Scenario | Evidence | Status |
| --- | --- | --- | --- |
| Blocker definition in always-on contract | Review finding is not a blocker | `packages/plugin-working-principles/assets/working-principles/contract.md` states findings/missing tests/etc. are not blockers; `test/budget.test.ts` and `test/prompt.test.ts` assert the compact blocker/non-blocker rules. | met |
| Blocker definition in always-on contract | User-only dependency is a blocker | `contract.md` defines blocker as no authorized agent route and direct user action or unique user knowledge/authority; `prompt.test.ts` and `budget.test.ts` assert the definition. | met |
| Blocker definition in always-on contract | Owner control and technical limit are not blockers | `contract.md` lists owner pauses, round limits, technical failures, rate limits, dependencies as non-blockers; prompt/budget tests assert the list. | met |
| Direct-message goal reconciliation in the contract | Status question preserves the goal | `contract.md` `Keep goals for status/acks`; `prompt.test.ts` asserts it; `full-lifecycle.integration.test.ts` status message while paused preserves objective and rounds. | met |
| Direct-message goal reconciliation in the contract | Scope change updates the goal | `contract.md` `edit only on new scope/constraints, keeping the original request where it still applies`; `prompt.test.ts` asserts both clauses; budget test enforces raw contract budget. | met |
| Direct-message goal reconciliation in the contract | Fully satisfied auto-created goal completes | `contract.md` `complete satisfied auto-goals this turn`; `prompt.test.ts` asserts it; full-lifecycle round 1 completes goal. | met |
| Direct-message goal reconciliation in the contract | Unresolved validated stop stays waiting | `contract.md` `resume validated-stop only after direct user confirmation that its dependency resolved`; `prompt.test.ts`/`budget.test.ts` assert it; runtime and full-lifecycle negative resume stays blocked. | met |

### `working-contract-fallback`

| Requirement | Scenario | Evidence | Status |
| --- | --- | --- | --- |
| Fallback contract precedence and budget | OpenSpec workflow active | `packages/plugin-working-principles/src/host/index.ts` registers one fallback section and does not add workflow procedure; `contract.md` keeps compact blocker/goal rules; `packages/plugin-openspec` guidance is authoritative; prompt/skill-provider tests. | met |
| Fallback contract precedence and budget | Session without an active workflow | `contract.md` contains scope, evidence, worktree, goal-continuity, blocker rules; `packages/plugin-working-principles/test/prompt.test.ts`, `budget.test.ts`, `skill-provider.test.ts` exercise the assembled section with footer (≤1,600 bytes). | met |
| Fallback contract precedence and budget | Contract budget exceeded | `budget.test.ts` asserts raw contract ≤1,200 bytes and names `@dsh-studio/plugin-working-principles` plus measured size on failure; `skill-provider.test.ts` asserts assembled section with footer ≤1,600 bytes and names owner/size. | met |

### `openspec-delivery-flow`

| Requirement | Scenario | Evidence | Status |
| --- | --- | --- | --- |
| Review findings and verdicts | Must-fix conformance gap | `packages/plugin-openspec/assets/guidance/delivery-guidance.md` step 3 requires must-fix findings and conformance gaps must-fix regardless of P0/P1; `test/skill-provider.test.ts` asserts wording; `reviewers.test.ts` asserts PASS or FINDINGS, must-fix or optional, user-only blocker definition. | met |
| Review findings and verdicts | Optional style suggestion | Guidance step 3 states style and optional simplification comments are never must-fix and never block PASS; skill-provider test asserts the sentence. | met |
| Review findings and verdicts | Review finding is work | Guidance requires findings to name location/concrete failure/required repair and records must-fix findings; `skill-provider.test.ts` asserts PASS or FINDINGS and must-fix recording; lane 2 review PASS. | met |
| Must-fix finding scope | Conformance gap is must-fix | Guidance step 3 says conformance gaps are must-fix regardless of P0/P1; skill-provider tests assert must-fix wording and optional exclusion. | met |
| Must-fix finding scope | Style comment stays optional | Guidance says style and optional simplification comments are never must-fix and never block PASS; skill-provider test asserts the distinction. | met |
| Must-fix finding scope | Broken contract is must-fix | Guidance step 3 names approved-result contradictions and supported-behavior risks as must-fix; `test/skill-provider.test.ts` asserts the scope. | met |
| Review repair and finding re-review | Repair before re-review | Guidance step 4 requires authors to repair cause, receive changed inputs/prior findings, reuse context or fresh non-author session, and never re-review unchanged inputs; skill-provider asserts. | met |
| Review repair and finding re-review | Repeated same-class finding | Guidance step 4 says two same-class finding rounds return to design, involving the user only for a user-only decision; skill-provider asserts exact rule. | met |
| Review repair and finding re-review | No PASS without repair | Guidance step 4/5 state no cap grants PASS and review records stop non-PASS/stale gates; skill-provider/rulebook tests; reviewer record rules preserved. | met |
| Removed `Blocking review findings` | Migration requirement | Removed requirement replaced by `Review findings and verdicts` and `Must-fix finding scope`; `delivery-guidance.md` and `reviewers.ts` wording tests pass; spec-review record documents removal. | met |
| Removed `Review repair and re-review loop` | Migration requirement | Removed requirement replaced by `Review repair and finding re-review`; guidance step 4 and skill-provider tests pass. | met |

## Proposal goals and changes

| Proposal item | Evidence | Status |
| --- | --- | --- |
| Direct-user hook: published root message recorded without mutation during session/event; create/arm at `llm/stream` before dispatch; rejected/removed/failed/aborted create no goal | `packages/plugin-goal-loop/src/host/index.ts` (`onSessionEvent`, `onLlmStream`); `runtime.test.ts` direct-message tests; `pre-step.integration.test.ts` all 8 tests; `full-lifecycle.integration.test.ts` rejected/removed/throw/abort, observation at request #0, no reentrant append. | met |
| Preserve owner control; validated stop resume gate; `/goal resume` owner control | `onLlmStream`, `preTool`, `reviewResume`, `parseResumeVerdict`; runtime state policy/resume/audit tests; `pre-step.integration.test.ts` real `/goal resume` and real `update_goal resume`; full-lifecycle pause/MFA stop/negative+positive resume. | met |
| Host does not rewrite objective; agent reconciles scope/status; completes satisfied auto-goal | Hook only creates/resumes; contract and prompt tests; full-lifecycle completion and paused status preservation; existing tool-goal edit authority unchanged. | met |
| Consistent user-only blocker definition in always-active contract and validator | `contract.md` raw/assembled budgets and prompt tests; `buildValidationPrompt` non-blocker rules; runtime/full-lifecycle validator prompts. | met |
| Update validator prompt, notices, README, OpenSpec guidance, domain prompts; reviewers return PASS or findings | `packages/plugin-goal-loop/src/host/index.ts` + README; lane 2 files `delivery-guidance.md`, `explore-context.md`, `update-polish.md`, `rulebook.ts`, `reviewers.ts`, refactoring/exploratory-testing/issue-triage assets; all lane 2 tests pass. | met |
| Retire stale `goal-continuity` main spec | Deleted `openspec/specs/goal-continuity/spec.md`; updated `portable-setup` stale references; active search only retains explicit retired-row compatibility guards; `openspec list --specs` has no `goal-continuity`; 308 tests pass. | met |
| Full-lifecycle multi-session load scenario | `full-lifecycle.integration.test.ts` built 2 roots + side over temp workspace/home with real DSH services, deterministic adapter/validator, persistent test SessionData, one restart; drives all listed events; exact counts 8/8/1 requests, goals A 2/B 1, rounds A [1,1]/B [1,2], 30s timeout, afterEach disposal/cleanup. | met |

## Design decisions

| Decision | Implementation and evidence | Status |
| --- | --- | --- |
| D1. Track published direct messages and mutate at `llm/stream` | `onSessionEvent` records separate bounded pending trigger and turn evidence; `onLlmStream` checks signal/owner/validation state and mutates only at request boundary; no Goal Service append inside session publication; `pre-step.integration.test.ts` real SessionStore/AgentLoop; full-lifecycle restart/persistence. | met |
| D2. Direct-message state policy | `onLlmStream` creates only absent/complete, resumes active disarmed, leaves armed/paused/validated-stop/round-limit/technical blocks; bounded objective/evidence; `runtime.test.ts` state policy and bounded buffers; full-lifecycle accepted, paused, round-limit scenarios. | met |
| D3. Host guarantees presence; agent edits objective semantically | Host never calls edit/clear/complete; `contract.md` and prompt tests require status preservation/edit only on scope/constraints/complete when satisfied; `ToolGoal` remains authority; full-lifecycle `update_goal complete`. | met |
| D4. Blocker means exhausted user-only dependency | `buildValidationPrompt` stop/resume contracts, non-blocker examples, `validated-stop` mapping, `WAITING_USER`/`LIMIT_REACHED` labels; runtime prompt/status tests; full-lifecycle MFA stop, review-findings denial, round-limit final state; README updated. | met |
| D5. One terminology across active guidance | Lane 2 commits `62c31e5df`, `b77565f73`, `664e56b3b`; raw contract 1,198/1,200 bytes, assembled ≤1,600, guidance 11,259/11,264, routing blocks ≤2,048, 614 lane 2 tests; lane 2 review PASS `reviews/lane-2.md`; active spec retirement in `f9effa557`. | met |
| D6. Full-lifecycle verification boundary and visible evidence | Full-lifecycle bounded scenario passes in 5.25 s; deterministic validator/adapter; exact per-session/tool/phase assertions; lane 1 unit/pre-step tests cover remaining state rows. Final visible GIF is handled by task 3.8 on the final tree and attached before PR. | met (GIF task 3.8 pending) |

## Non-goals and risks check

- No replacement goal-round driver, no DSH upstream edits, no durable schema change, no new plugin/config surface: source composition uses stock `/goal`, Goal Service, goal tools, and `goal-round-driver`; `scripts/validate-composition.ts` and `packages/plugin-goal-loop/cordis.fragment.yml` confirm the stock driver and one goal-loop row. **met**
- No validation of model `complete` calls: `preTool` gates only `blocked`/`resume`; `runtime.test.ts` allows `complete` through. **met**
- No automatic resume of validated stop: `preTool`/`reviewResume`; runtime and full-lifecycle negative/positive/owner-resume tests. **met**
- Rollback limits recorded in `design.md`; disabling the row leaves stock behavior and no durable migration is needed. **met**
- Deferred risk: false model completion remains outside this change; documented in `design.md` and no wider claim made. **met**

No gap rows. `openspec validate add-auto-goal-and-user-only-blockers --strict` passed.
