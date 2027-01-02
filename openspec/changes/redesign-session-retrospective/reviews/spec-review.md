# Spec review

- **Change**: `redesign-session-retrospective`
- **Plan author**: `lead`
- **Base**: `7c770ee7a1413958fd7bb0f972e2b54ecaa451aa` (`origin/main`, `release: v11.1.0`)
- **Reviewer**: Codex (`subagent_codex`); configured route used for every round, preferred and actual reviewer Codex, no fallback used.
- **Session**: `retro-plan-heli-final` (round 17, final PASS); earlier sessions include `retro-plan-spec-review`, `retro-plan-rereview`, `retro-plan-final-rereview`, `retro-plan-review-4`, `retro-plan-review-5`, `retro-plan-federation-review`, `retro-plan-federation-rereview`, `retro-plan-federation-review-3`, `retro-plan-federation-review-4`, `retro-plan-lanes-review`, `retro-plan-lanes-rereview`, `retro-plan-codex-label-review`, `retro-plan-status-closure-review`, `retro-plan-heli-review`, `retro-plan-heli-rereview`, `retro-plan-heli-review-2`.
- **Reviewed commit**: 62ccc6c41cda3ac76e174609ab0843ceafd233af
- **Verdict**: PASS
- **Current status**: PASS applies to the current plan at `62ccc6c41`. Earlier rounds, including the PASS at `475119595`, are historical for their recorded commits only because the plan inputs changed. OpenSpec planning artifacts are complete; tasks remain unchecked and no implementation has started.

## Scope and method

Each round was a fresh, read-only non-author Codex session. Reviewers checked `proposal.md`, `design.md`, `specs/session-retro/spec.md`, `tasks.md`, `.openspec.yaml`, the relevant diffs and the existing repository contracts (publisher, Hindsight gateway, OpenSpec review admission and delivery, setup generation, Git ref update semantics). Reviewers made no edits, started no implementation or live publication, and did not require runtime reproduction of not-yet-built behavior.

This is a PASS of the plan contract only, not implementation approval and not confirmation that live GitHub/OneDev permissions, transports or tracker idempotency are available. The plan does not assume an unverified capability: native HTML attachment is optional and an unknown create outcome stays blocked without verified proof or an idempotency contract.

## Round 1 — reviewer `retro-plan-spec-review`, commit `6e0f488ecd40530312ca32609be48807aa2d97bb`

Verdict: **FINDINGS**. Six must-fix items and two optional items.

Must-fix findings and repairs in `7dff3c63f`:

1. **Local Hindsight provenance was not guaranteed.** The gateway can serve a remote writer, and the plan allowed cluster-shared filtering; provenance, independent-case, coverage and RCA checks were missing from tasks. Closed by design §1 and §5: only a writer or configured store on this PC is eligible, each candidate case must resolve to this PC, workspace, ordinary local root session and evidence reference, and unavailable provenance skips discovery as a reported coverage gap. Delta requirements and tasks 3.1–3.3 cover provenance, case independence, coverage and mandatory RCA.
2. **Versioned HTML rationale had no verified transport.** Closed by design §6, the HTML rationale requirements and task 4.1: the canonical rationale is a verified committed file at `docs/retro-hypotheses/<hypothesis-id>/<revision>.html` on a retained target-repository branch, verified before issue creation; missing checkout, credential or verification blocks publication; native attachment is optional only where its transport is verified and is never the sole copy.
3. **Active discovery lifecycle contradicted itself.** Closed by design §8 and §10, the active hypothesis index requirement and tasks 1.2, 5.1, 5.3: only open `retro` issues in `measuring` with an empty decision and reached `review_after` are due; continuation from `inconclusive` requires an explicit transition with a new date; invalid or closed state with active exposure is a state conflict that suspends new exposure and automatic decisions while preserving measurements and allowing safety stop and pre-approved rollback; failed rollback is `rollback_failed` and stays non-terminal.
4. **Unfinished run against fresh daily metrics was undefined.** Closed by design §2, the single-active-run requirement and task 2.1: one active run per PC resumes the same fixed-cutoff run, reuses a complete snapshot or collects up to that cutoff before due evaluation, retries within a bounded budget and becomes terminal `incomplete` with recorded gaps; the next run covers from that terminal cutoff and records missed occurrences.
5. **Deduplication guarantees were weakened.** Closed by design §11, the publication inventory requirement and tasks 4.2–4.4: inventory open and closed issues, their comments, semantic and hidden keys and active Changes by both `Fixes` and `Refs`; incomplete inventory blocks creation and comments; pending receipts repair partial writes. The concurrent-first-create residual gap is recorded in rounds 2–5 below.
6. **Final delta reconciliation versus review gates was missing.** Closed by design §9, the final-planning and OpenSpec lifecycle requirements and tasks 5.2: the Change stays active through observation, is not archived at merge, uses `Refs #N` until final closure, and final deltas must reflect the behavior actually left in the repository. The task-only exemption was refined after round 2 below.

Optional items:

- **7 — replace conflicting legacy test assertions while preserving sanitizer, idempotency, deduplication and safety guarantees.** Addressed in task 6.2.
- **8 — add the new template asset to publishable plugin files and vendored setup generation.** Addressed in task 6.3.

## Round 2 — reviewer `retro-plan-rereview`, commit `7dff3c63f7402c58143b8335b2d55e3c4a84daa4`

Verdict: **FINDINGS**. Two must-fix items. Round 1 findings 1–6 were accepted as closed at plan level; optional 7–8 confirmed as planned in tasks 6.2–6.3.

1. **Concurrent first issue creation was still unprotected.** A canonical marker helps find an existing issue, but two PCs can both complete inventory before any issue exists and each create one; the existing local checkout lock does not prevent this. Repaired in `cc61c700a` by an exclusive publication claim acquired through atomic creation of a dedicated ref in the canonical target repository (`refs/heads/retro-claims/<hypothesis-id>`), held by one writer, updated by compare-and-swap, with stale-holder rejection. Tasks 4.3–4.4 cover the race where both PCs completed inventory first. The unknown-outcome residual gap is recorded in rounds 3–5 below.
2. **The task-only review exemption contradicted the planning-input contract.** Review admission digests `tasks.md` and normalizes only checkboxes; adding result text or editing task wording invalidates the review. Repaired in `cc61c700a` across design §9, the final-planning requirement and task 5.2: results are recorded outside planning inputs; only checkbox toggles leave the review valid; any other task text or structure change, like proposal, design or delta changes, requires a fresh independent spec review and owner-approved updated plan.

## Round 3 — reviewer `retro-plan-final-rereview`, commit `cc61c700a1d3e2d8506b4f4831e713bb8615b6e5`

Verdict: **FINDINGS**. One must-fix item.

- **Checkbox-only review scope confirmed closed**, and the atomic claim mechanism was confirmed feasible.
- **Ambiguous create could still duplicate.** With a delayed first create, a timeout and an empty read-back, the holder could retry create; stopping the process before claim reassignment does not cancel an already submitted request. Repaired in `0694977b8` by design §11, the exclusive-claim requirement and task 4.3: a create-intent receipt with a unique marker and outgoing request identity is persisted and confirmed before submission; a timeout, dropped connection or generic server error leaves `create_unknown`; while it exists no holder, process or reassigned writer may send another create, and an empty read-back never authorizes a retry. Binding the delayed issue and the terminal outcomes were refined in round 4.

## Round 4 — reviewer `retro-plan-review-4`, commit `0694977b8aa3e5bf31889f9bcc88ae34c74b5e33`

Verdict: **FINDINGS**. One must-fix item; the claim mechanism and checkbox-only review scope remained closed.

- **Terminal resolution of `create_unknown` mixed distinct outcomes.** Design §11 allowed a new receipt after binding an existing issue, while the preceding paragraph required proof that the prior request cannot create. Repaired in `38ca87d5c` across proposal, design §11, delta scenarios and task 4.3: `bound` permanently ends the create phase and permits only updates or repairs, including after reassignment; a new receipt requires proof that the prior request finished without creating and cannot create later; present absence of the issue while a request may still complete never clears the receipt; a retry under a verified tracker idempotency contract must reuse the same key without clearing the receipt. Task 4.3 requires tests for no create after `bound`, no clearing from present absence, delayed completion under a reassigned holder, and same-key idempotent retry.

## Round 5 — reviewer `retro-plan-review-5`, commit `38ca87d5c626348fed29e58c8bc77a603c8ce41a`

Verdict: **PASS** — the terminal-outcome finding is closed, the atomic claim, unknown-outcome protection and checkbox-only review scope remain closed, and no new must-fix finding was reported.

Reviewer verification recorded in the verdict:

- Design §11, the exclusive-claim delta requirement and task 4.3 separate `bound`, proven no-issue completion and verified idempotent retry consistently across proposal, specs and tasks.
- `design.md` §9, the final-planning requirement and task 5.2 match `review-admission.ts` and `delivery-record.ts`: only checkboxes are normalized and task-text changes stale the review.
- The atomic claim, compare-and-swap and no-retry-while-unknown rules were checked against Git ref update semantics and the existing publisher. The existing lost-response test makes the issue visible immediately and does not cover delayed completion; task 4.3 now requires that scenario.
- `openspec validate redesign-session-retrospective --strict --json` passed (1 passed, 0 failed); `git diff --check` was clean and the working tree was clean at the reviewed commit.

Residual limitations recorded by reviewers: the new behaviors have no implementation yet; live GitHub/OneDev permissions, transport and idempotency were not confirmed, and the plan leaves them optional or blocked until verified. The existing machine-state safety rules and the requirement for no live profile or public tracker mutation in implementation tests remain unchanged.

## Federation revision — rounds 6–9

After round 5 the owner approved a new design decision: a shared hypothesis evaluated on several PCs needs a common synthesis, not independent local conclusions. The federated revision was committed in `f638b20b0` and reviewed in four fresh read-only sessions.

### Round 6 — reviewer `retro-plan-federation-review`, commit `f638b20b0dbf7ebd9d01cbae83923e14cac1938c`

Verdict: **FINDINGS**. Six must-fix items and one optional item. Earlier local-only guarantees were confirmed preserved.

Must-fix findings and repairs in `bf91d6d03`:

1. **Publication rules contradicted participant rights.** Design §11 exempted receipts from the publication claim and full inventory while delta specs required inventory before any comment and limited all issue modifications to the claim holder; task 4.2 kept the old restriction. Closed by separate requirements for the participant receipt boundary: receipts append only to the already bound issue after marker verification without the claim or repository-wide inventory, while the claim holder alone changes global body/state/labels/rationale; incomplete inventory blocks global writes but never local safety or queued receipts. Tasks 4.2, 4.4 and 4.5 cover non-aggregator refusal, incomplete inventory with a bound issue, mismatched markers and local safety.
2. **One immutable receipt could not report later safety or rollback.** Closed by distinct append-only `result`, `safety` and `rollback` receipts with canonical keys and sequence rules; a result is one per participant/revision/round, safety events may repeat and rollback attempts carry order and attempt ids. Unknown submission blocks only its event key; local safety never waits for receipt publication and independent event keys may proceed. Tasks 4.5 and 5.5 cover result → rollback → confirmation, failed-then-verified attempts and safety while a result post is `receipt_unknown`.
3. **A protocol revision could hide old exposure and late harm.** Closed by restricting revision separation to effect calculation: exposures, safety holds and rollback obligations persist across revisions and removed expected participants; an old-revision late guardrail violation remains actionable and can block current adoption; `rolled_back` needs verified rollback on every exposed PC across revisions. Scenarios and tasks 5.4/5.5 cover excluded-PC late harm and unverified rollback on an excluded participant.
4. **Late receipts had no path outside due review.** Closed by making event publication/reconciliation an ordered daily-run phase independent of due-review eligibility, including non-measuring, `inconclusive`, `mixed`, final and closed hypotheses. Reconciliation does not recompute or silently change recorded evidence outcomes; closed or locked issues keep events queued locally while local safety executes. Updated design §2/§13, tasks 2.1/2.4/5.5 and the reconciliation requirement.
5. **Reassignment did not fence an in-flight global update.** Closed by durable pending-write intents in the claim ref, persisted by compare-and-swap before every global issue/state/label/rationale mutation; only one may be pending, and an unresolved intent blocks further global writes and claim handoff until verified application, proven non-application or a verified conditional/idempotent contract resolves it. The old in-flight request cannot land after handoff because handoff waits for resolution; stale holders fail nonce checks. New fencing requirement and task 4.6 cover the lost-response scenario and handoff refusal.
6. **Outcome precedence and owner override were ambiguous.** Closed by fixed precedence: unresolved safety hold or pending rollback dominates evidence; without them, missing/invalid/conflicting/integrity-gapped required receipts at the deadline yield `inconclusive` over partial positive or mixed signals; complete valid receipts alone yield `adopted`, `ineffective`, `mixed` or `inconclusive`. Owner limits state the owner cannot declare unverified rollback complete or adopt against guardrail or missing-evidence veto. Requirements `Outcome precedence` and `Owner authority limits`, scenarios and task 5.5 cover mixed partial with one missing PC, guardrail violation with missing receipt, failed rollback and adoption against a veto.

Optional item:

- **Hindsight receipt exclusion lacked a test task.** Addressed in task 3.1: exclude another PC's receipts, the local PC's own receipts and restatements in ordinary local root sessions from Hindsight candidate evidence.

### Round 7 — reviewer `retro-plan-federation-rereview`, commit `bf91d6d0368d3669593d186066163f85154b0d3d`

Verdict: **FINDINGS**. Two must-fix items and one optional item; findings 1–3 from round 6 were confirmed closed.

1. **Reconciliation could end before delivery of safety events.** A last rollback received before a still-pending safety event could close all obligations, so the next run after `rolled_back` or closure would not read the delayed safety. Repaired in `b92486218`: the aggregator has a durable intake obligation for every hypothesis with a receipt, outcome, safety hold or rollback order; it remains active after terminal or closed states and ends only when each exposed participant has a current `settled` receipt covering all received events and the terminal generation, or an owner-recorded intake gap. A participant settles only when no earlier local event is pending or unresolved; a later event reopens intake. New `Event intake and settlement` requirement, design §13 and tasks 2.4/5.5 cover the last-rollback-before-pending-safety scenario, next run after closure and invalid settlement.
2. **Successful adoption could not close without rollback.** The owner-limit wording forbade closure while exposure lacked verified rollback for every outcome, including `adopted`. Repaired in `b92486218` by separating exposure dispositions: retained use for `adopted`/approved scope, verified rollback or recorded non-exposure for withdrawal; successful adoption closes without rollback when all exposed PCs have verified retained disposition and settled intake or recorded gap, while unresolved safety holds or pending rollback block adoption and closure. `Exposure disposition and trial closure` requirement, design §13 and tasks 5.1/5.5 cover successful adoption and refusal with open obligations.
3. **Optional handoff wording in design §11.** Repaired in `b92486218` by separating normal reassignment (only after resolving all pending intents) from defensive inspection of an invalid/inherited unresolved claim; pending intents are never accepted as a handoff path.

### Round 8 — reviewer `retro-plan-federation-review-3`, commit `b9248621839052fd762ade02a5eacd3bfd1cab7f`

Verdict: **FINDINGS**. One must-fix item and one optional item.

1. **Intake gap for one participant could complete everyone's intake.** The condition allowed all participants to settle “or” one owner-recorded gap; unreachable A with a gap could end intake while reachable B had rollback delivered but safety still pending. Repaired in `b6e959f28`: the condition applies separately to every exposed participant, requiring that participant's own valid settlement or an owner-recorded gap naming that same participant. A gap never waives another participant's intake or substitutes for any verified exposure disposition. Design §13, `Event intake and settlement`, `Exposure disposition and trial closure`, scenario `One participant has a gap while another has pending safety`, and tasks 2.4/5.5 cover the A-gap/B-pending-safety negative case.
2. **Optional handoff wording in design §12.** Repaired in `b6e959f28` to state resolution of all create/receipt/global-write intents before normal reassignment, preservation only of resolved state, defensive inspection of inherited unresolved claims, and matching tests in tasks 4.6/5.5.

### Round 9 — reviewer `retro-plan-federation-review-4`, commit `b6e959f2893e8af53e422f6684f4cfcec6b5c586`

Verdict: **PASS**. The reviewer confirmed:

- The per-participant intake rule is consistent across design §13, delta spec lines around `Event intake and settlement` and `Exposure disposition and trial closure`, and tasks 2.4/5.5; the A-gap/B-pending-safety scenario keeps intake open and a gap cannot substitute for verified exposure disposition.
- Design §12 and tasks 4.6/5.5 now match §11: normal handoff occurs only after intents resolve; inherited unresolved claims allow inspection/reporting only.
- Guardrail veto, no majority adoption, missing-as-coverage-gap, cross-revision obligations, rollback verification on every exposed PC, adoption without forced rollback, Hindsight provenance, dedup/create_unknown and checkbox-only review admission remain intact.
- All five plan files, the prior diff, internal references and existing paths were checked. `openspec validate redesign-session-retrospective --strict --json` returned valid with no issues; `git diff --check` passed and the tree was clean at the reviewed commit.

This is a plan-only PASS for the revised federated contract. Implementation, future tests, real tracker operations and concrete per-protocol thresholds were not exercised. The plan requires tracker access control as the receipt trust boundary and keeps unverified tracker capabilities optional or blocked; no live GitHub/OneDev publication, profile change or implementation was performed.

## Improvement lanes, refactoring consolidation and Codex revision — rounds 10–12

After round 9 the owner added three scope extensions: integrate the refactoring method as a gated lane in every RetroRun and remove the separate refactoring plugin; add economics and quality lanes with transparent formulas and expected-impact estimates across savings, speed and quality plus implementation cost in the issue header; and require Codex participation in hypothesis formation, mandatory joint RCA and selection, with hypothesis formation treated like `openspec-explore` but publishing reviewed issues directly with `openspec-explore-review`.

### Round 10 — reviewer `retro-plan-lanes-review`, commit `78ef3926f9c8c557f4beb3ea82e31adcdaf0d98d`

Verdict: **FINDINGS**. Three must-fix items and one optional item. The review covered the integrated refactoring/economics/quality plan before the uncommitted follow-up repairs and before the owner's implementation-cost and Codex additions.

Must-fix findings and repairs in `affb5dd68`:

1. **Refactoring candidate issue could close prematurely when its Change existed.** The scenario said the public record closes with the Change, which contradicts the shared lifecycle that keeps the issue open until the final result and excludes non-measuring issues from due review. Repaired by closing only the local audit phase, moving the issue to accepted/implementing and keeping it open through gate 2, implementation and verification; rejection records `rejected`. Scenarios and tasks 7.3/7.4 cover the issue remaining open while gate 2 is pending.
2. **Per-repository WIP was local while runs are independent across PCs.** Two PCs could both see idle WIP, select different candidates and both start audits. Repaired by a repository-scoped WIP claim ref acquired atomically in the canonical target repository, holder-only audit/advance rights, compare-and-swap updates, stale-holder rejection, owner transfer after the prior holder stops and pending intents resolve, and blocking by an active candidate/Change without a claim. Shared WIP requirement/scenarios and tasks 7.2/7.5 cover two PCs racing and recovery.
3. **Bundle-selection migration mixed standalone and full-setup profiles.** A full setup already supplies the retro row; adding an individual retro bundle selection violates the composition rule. Repaired by separating standalone replacement selection from full-setup meta-bundle migration (receiving the retro row without an individual selection and removing duplicate standalone refactoring selection), idempotent rerun, explicit-disabled preservation and fixture tests in design §14, task 7.7 and the new `Plugin migration and disabled override` requirement in the refactoring delta.

Optional item:

- **Concrete economics/quality anchors were not illustrative enough.** Addressed in `affb5dd68` with default F/S/E/M/R anchors and lane-specific economics/quality I anchors, missing-anchor rejection, scenarios and tasks 7.8/7.9.

### Round 11 — reviewer `retro-plan-lanes-rereview`, commit `affb5dd68eddccff8d7c583266d6927af16d8665`

Verdict: **FINDINGS** with **no must-fix**; two optional items. The reviewer confirmed the lifecycle, shared WIP admission and migration routes were corrected, and anchors, four-parameter header and portfolio order were consistent. Optional findings:

1. Migration routes were in design/tasks but absent from delta scenarios. Repaired in `475119595` by adding the `Plugin migration and disabled override` requirement with standalone, full-setup, rerun and explicit-disabled scenarios.
2. The removed requirement reason for `Writes stay within the retrospective` still said the capability must not implement changes, contradicting approved refactoring execution after gates. Repaired in `475119595` by limiting that prohibition to unapproved changes/publisher behavior while preserving the rule that approved refactoring tasks execute only after both owner gates and Change gates.

### Round 12 — reviewer `retro-plan-codex-label-review`, commit `4751195950af8a72a1f0ebfafac783b1e7657d6b`

Verdict: **PASS**. The reviewer confirmed:

- Hypothesis formation is described as Explore-equivalent: independent lead and Codex drafts, joint RCA, evidence/feasibility, alternatives and no implementation during exploration; the output is one or more issues in the repositories that own the changes, not a chat-only report or literal rerun of the upstream Explore skill.
- The required `openspec-explore-review` marker is compatible with `plugin-openspec-issues`: it is a bot-owned review/status label and does not start a phase without an OpenSpec intent label. The plan forbids adding `openspec-explore` or other intent labels, includes label provisioning/blocking and repair behavior, and records that a later owner intent hands phase-label management to the existing workflow while the retro state block remains retro authority.
- Mandatory Codex participation covers all hypothesis sources and refactoring path replacement: independent formation/RCA before publication, selection review of the unified register, resolution of material challenges, re-review after revision changes, persisted structured receipts bound to evidence/prompt/candidate/response hashes, verified successful `subagent_codex` invocation, and blocking without fallback/self-approval when Codex is missing, unavailable, malformed or unverifiable. Missing runtime invocation evidence is an explicit prerequisite gap.
- Codex receives sanitized minimum evidence with redaction; full local response stays local and only a sanitized public summary is published. Codex is excluded from measured metrics, coverage, dashboard aggregates and Hindsight cases, and is not required for due evaluation, keep/rollback/safety, receipt operations, owner gates or approved refactoring execution.
- Prior guarantees in the current plan remain intact across federation receipts/fencing/settlement, lifecycle, WIP/migration, ROI and lane rules, owner gates, safety net, ratchet, impact/cost header and portfolio priority. `openspec validate redesign-session-retrospective --strict --json` and `git diff --check` passed; the working tree was clean at the reviewed commit. Biome excludes `openspec/**` and did not check these Markdown files.

This PASS covers the plan contract at `475119595` only. Future implementation, tests, real tracker/Codex integration facts and runtime metrics were not exercised; the plan requires explicit blocking gaps where those capabilities are unavailable.

## Status transparency, release protection and helicopter view — rounds 13–17

After round 12 the owner added requirements for user-visible hypothesis status, live-test visibility, reasons for outcomes, protection from accidental CI/release closure, and a whole-SDLC helicopter view used for both generation and validation of hypotheses. The following rounds covered these additions.

### Round 13 — reviewer `retro-plan-status-closure-review`, commit `447b82d6ffb18febcdf20dea30cc85b4186c23ab`

Verdict: **FINDINGS**. Five must-fix items and one optional item.

1. **Outcome implied exposure had stopped.** `ineffective`, `inconclusive` and `mixed` were shown with `Тестируется на бою: нет` even while exposure could continue or dispositions were unverified. Repaired in `4511b0a9b` by computing the live line independently from recorded outcome, adding bounded `exposure` status receipts and showing active/paused/unknown exposure and unfinished dispositions; adopted is shown as ended/retained use.
2. **Single status-label rules contradicted each other.** Fixed precedence: active safety hold/state conflict/explicit pause/unverified or failed rollback -> paused first; otherwise terminal/recorded outcome label; otherwise measuring -> live iff at least one fresh confirmed active exposure, else measuring. Partial known/unknown counts, gate waits, late holds and `rollback_failed` are explicit; scenarios/tasks updated.
3. **Multi-PC live status source was undefined.** Added `exposure` receipts (`active`/`paused`/`stopped`/`not_exposed`) with participant/protocol/revision identity, sequence, timestamps, confirmed start, `valid_until` freshness and reason; refresh each daily run, stale/missing becomes unknown, never live; exposure receipts do not count as round results. Added scenarios/tasks 4.5a.
4. **Release guard could not prevent tracker-native merge auto-close.** Repaired by limiting the guarantee explicitly: controlled templates use `Refs #N`/plain links and never closing directives; stable release closeout skips protected `retro` issues; native GitHub auto-close from a hand-authored closing keyword/Development link is external behavior and becomes a state conflict, with negative scenarios.
5. **Retro exception was not in the change-authoring contract.** Added MODIFIED `The change names the issues it fixes` in issue-tracking, updated openspec/config rules task, and planned ordinary/retro closeout paths; later round 15 added the missing openspec-issue-workflow delta.
6. **Optional closeout regression checks.** Added scenarios/tasks for retro label after closeout comment, mixed ordinary+retro batch, protected skip preserving successful release status, and pinned release-note exclusions during recovery.

### Round 14 — reviewer `retro-plan-heli-review`, commit `4511b0a9bd70322944811dcc731a4992acb328c9`

Verdict: **FINDINGS**. Three must-fix and two optional items. This review also evaluated the new helicopter-view requirement.

1. **Status scenarios still contradicted precedence.** Repaired in `280f9289f`: unknown exposure cannot display `нет`; recorded-outcome scenario only applies when no blocker is present; unverified rollback outranks recorded outcome with paused label and separately visible outcome; tests cover combinations.
2. **Live projection omitted old-revision exposure obligations.** Repaired in `280f9289f`: live uses all unresolved exposure obligations, including PCs excluded from the current expected cohort; header separates current-cohort and legacy counts; late old-revision exposure updates exposure/rollback projection but not new effect calculation; scenarios added.
3. **openspec-issue-workflow still said release closeout was the only automatic closure path and required closing fixed issues.** Repaired in `280f9289f`: added MODIFIED `Release closeout and issue state stay independent` with ordinary/retro distinction, phase completion never closes a retro issue, release closeout leaves retro open, and task 5.6 updated.
4. **Optional refactoring helicopter gate.** Added scenario `Refactoring reaches verification without measuring` and task 7.4 rule: oracles/ratchet pass with regressed approved helicopter guardrail or missing mandatory coverage cannot yield `adopted`.
5. **Optional helicopter signal provenance.** Added signal-to-source/time/event mapping, gap when absent, and mandatory adoption coverage versus optional overview signals in design §18 and task 2.3a.

### Round 15 — reviewer `retro-plan-heli-rereview`, commit `280f9289f6df25f41001083b1c7036b81f5a711f`

Verdict: **FINDINGS**. Two must-fix items.

1. **Status scenarios still had unconditional precedence conflicts.** Repaired in `389a6e771`: added absence-of-blocker conditions to partial/unknown/live/gate scenarios and a scenario `Blockers outrank live and recorded outcome`; tests cover legacy active + hold, unknown + hold and gate wait + conflict.
2. **Optional helicopter gaps vetoed adoption unconditionally.** Repaired in `389a6e771`: adoption veto is limited to missing mandatory protocol coverage; optional overview gaps remain visible without vetoing an unrelated hypothesis; paired scenarios/design/task/risks updated.

### Round 16 — reviewer `retro-plan-heli-review-2`, commit `389a6e771`

Verdict: **FINDINGS**. Two must-fix items.

1. **Legacy-active still overrode recorded outcome.** Repaired in `62ccc6c41`: `Live projection spans old-revision obligations` now requires canonical `measuring` and no higher-priority blocker; separate scenario keeps recorded outcome label while showing still-active exposure; task 1.3 splits outcome-without-blocker from outcome-with-hold.
2. **Gate-wait exclusions were still unconditional.** Repaired in `62ccc6c41` in session-retro/refactoring scenarios, design §17 and task 1.3: gate wait keeps accepted/implementing and shows no live test only without a higher-priority blocker; coexisting conflict/hold/pause/unverified rollback yields paused/`приостановлено`.

### Round 17 — reviewer `retro-plan-heli-final`, commit `62ccc6c41cda3ac76e174609ab0843ceafd233af`

Verdict: **PASS**.

- Both round-16 must-fix findings are closed consistently across session-retro/refactoring, design §17 and task 1.3: live requires canonical measuring without blockers; recorded outcome keeps its label while exposure is shown separately; gate wait stays accepted/implementing only without higher-priority blockers, otherwise paused/`приостановлено`.
- Prior federation, fencing, settlement, rollback, owner gates and review-admission guarantees remain intact.
- Helicopter remains an auxiliary view: mandatory coverage gap blocks adoption; optional gaps do not block an unrelated hypothesis.
- Issue-workflow and closeout are consistent: `Refs`, `retro` protection from automatic closure, and closure by responsible writer/owner after the final decision and required confirmations.
- All five delta specs are structurally consistent with main specs; `openspec validate redesign-session-retrospective --strict --json` passed 1/0 with no issues and `git diff --check` passed.

This PASS is for the plan at `62ccc6c41` only. Implementation, live integrations and runtime validation were not performed; tasks remain unchecked.
