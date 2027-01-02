# Design

## Context

The current `session-retro` capability is an opt-in weekly GitHub issue publisher backed by one bounded evidence digest. It runs only on invocation, targets one repository, and maintains recurrence through `retro`, `retro:repeat` and `retro:hot` labels. It does not measure whether a proposed change helped.

The redesign establishes a local daily loop on each PC. It uses existing DSH Observability/Statistics data, local Hindsight memory, the target issue tracker, OpenSpec Changes for accepted repository changes, and a generated dashboard. The owner approved the simplified artifact model after a design review: no per-hypothesis Markdown ledger; one issue per hypothesis; a conditional OpenSpec Change; `tasks.md` for each run; a per-PC dashboard; local technical state.

The implementation lives in the existing repository on the current DSH baseline. DSH subagents, Codex work, a cluster leader and cross-PC telemetry exchange are explicitly out of scope. The implementation must not introduce a central service.

## Goals / Non-Goals

**Goals:**

- Run an independent daily retrospective from an automation task on each PC, using only ordinary local root DSH sessions.
- Produce a repeatable run plan in `tasks.md` and resume an unfinished run without duplicating its output.
- Collect fresh local metrics before evaluating due hypotheses and preserve an append-only metric history.
- Discover candidate patterns through local Hindsight, require verified independent cases and mandatory RCA before publishing a hypothesis.
- Publish one self-contained issue per hypothesis with a versioned HTML rationale, a machine-readable state block and validated theme and confidence labels.
- Keep an OpenSpec Change active through implementation, observation and the final decision when the accepted hypothesis needs a tracked repository change.
- Bound automatic actions while keeping owner decisions and the evidence grade visible.
- Keep one canonical home per fact and remove the proposed per-hypothesis Markdown ledger.

**Non-Goals:**

- No cluster leader, mesh telemetry exchange or shared experiment registry across PCs.
- No DSH-subagent or Codex analysis.
- No central observability or experimentation platform.
- No separate Pattern, RCA, Hypothesis, Experiment, Snapshot or Outcome ledger files.
- No automatic implementation, merge, release or broad rollback without an approved protocol.
- No shared dashboard file that several PCs independently overwrite.
- No claim that a local PC result proves a global setup effect for other PCs.
- No new interactive DSH UI surface. The dashboard and HTML rationale are generated documents, so the three-variant interface approval gate does not apply.

## Decisions

### 1. Local execution and scope

An owner-created automation task on each PC starts a fresh session for each firing. The plugin does not schedule work at installation or registration. The run analyzes only ordinary root DSH sessions whose workspace maps to the local target repository. DSH-subagent sessions, Codex sessions and retrospective service sessions (including previous retro runs) are excluded from all metrics and candidate patterns.

The run uses local Observability reads and local Hindsight only. A Hindsight query is eligible only when its served writer is local to this PC or the configured local store is this PC's own store; gateway ownership and writer node identity must be checked, not assumed from a loopback URL. Cluster-shared Hindsight whose active writer is another PC is not local evidence. Candidate documents must also carry verifiable source references to this PC, this workspace and ordinary local root sessions. If local ownership or source provenance cannot be established, Hindsight discovery is skipped and reported as a coverage gap; local session metrics remain available. The same provenance validation excludes foreign PCs, DSH subagents, Codex and retrospective service sessions.

Alternative: a cluster leader reading all PCs. Rejected because it requires telemetry exchange and a cluster coordination surface the owner does not want.

### 2. Run plan and local technical state

Each run generates `tasks.md` from a versioned template. The plan states the phases in order, including the active-hypothesis check. Local technical state records `run_id`, window boundaries, template version, status, phase receipts, cursors, locks, processed positions and rollback targets. At most one RetroRun is active per PC. A new firing first resumes the unfinished run and does not create a parallel run. The unfinished run keeps its fixed cutoff; if its metric snapshot is already complete, it is reused, and if not, metrics are collected up to that cutoff before due evaluation. Persistent unreadable evidence is retried within a bounded attempt budget, then recorded as a gap with the run marked `incomplete`, so it cannot block every future run. An `incomplete` run is terminal for scheduling purposes and its recorded gaps remain visible. Once the prior run is terminal, the next run covers from the last terminal cutoff to the current cutoff and records missed scheduled occurrences. `tasks.md` is a plan and visible report, not the execution engine.

The implementation stores technical state as bounded append-only JSONL files with atomic replacement and a local lock. This avoids a native database binding and keeps recovery inspectable. SQLite remains an alternative only if a later requirement needs transactional queries across several local processes.

The scheduler only delivers the automation instruction. Delivery is not completion. A run becomes `completed` only when the plugin has verified its phases and receipts; gaps or failed phases produce `incomplete`.

Alternatives: use `tasks.md` as the only state (rejected: parsing user-editable prose is unreliable); create a separate public run ledger (rejected: adds an artifact and duplicates private state).

### 3. Canonical homes and minimal artifacts

| Fact | Canonical home |
|---|---|
| Run phases, gaps and recovery | Local run `tasks.md` plus local technical state |
| Public hypothesis status, next review and owner decisions | The hypothesis issue in the target tracker |
| Approved protocol, implementation, checks and rollback plan | The OpenSpec Change when one is required |
| Assignment, exposure, local aggregates, cursors and receipts | Local plugin technical state |
| Metric history and readable summaries | Per-PC generated dashboard, backed by the local aggregate store |
| Memory, candidates and evidence references | Local Hindsight |

No separate per-hypothesis ledger is created. Pattern and RCA conclusions are represented in Hindsight evidence references and the issue HTML rationale. The issue state block is the public index; the Change and local technical state are the operational sources. HTML snapshots and dashboard views never overwrite the canonical state.

### 4. Fresh metrics and the per-PC dashboard

Before any due-hypothesis evaluation, the run collects fresh aggregates up to one fixed cutoff. Sources are existing DSH Observability/Statistics and `sessionQuery`; no new metrics service is introduced. The run excludes service retro sessions, DSH subagents and Codex. A failed or partial read is a reported coverage gap, not evidence of improvement or absence.

The local aggregate store keeps history as data. `docs/retro-dashboard.html` is regenerated from it on each PC. Each period records window, cutoff, timezone, generation time, metric definition version, numerator, denominator, observation count, coverage, exclusions, gaps, setup/model version and experiment group. History is append-only; correcting a period creates a new revision with a reason. A missing day is distinct from a day with zero errors. Percentages are never averaged without denominators; quantiles require mergeable aggregates or period values.

A machine-readable JSON block may be embedded in the HTML with a schema version, validation, atomic write, backup and extraction without JavaScript execution. The HTML and hidden JSON are both public document content and receive the same sanitization.

Alternative: one shared dashboard in the target repository. Rejected for the local mode because independent PCs would overwrite the same file and require cross-PC coordination.

### 5. Hindsight discovery and mandatory RCA

Local Hindsight supplies candidate repeated mechanisms and evidence references only after the local provenance gate in Decision 1. Every included case must resolve to this PC and workspace, an ordinary root session and an evidence reference. Foreign-PC documents, unknown provenance, subagent sessions, Codex sessions and retrospective service sessions are excluded. A pattern is eligible for hypothesis synthesis only with at least two independent local cases in at least two distinct root sessions, adequate coverage and reviewed counterexamples. Repeated failures in one case do not add cases. Coverage gaps are reported and prevent eligibility; Hindsight proof counts are not independent-case counts. New evidence for an existing hypothesis updates the canonical issue instead of creating a duplicate.

Before publication, the run documents an RCA: evidence, proposed mechanism, alternatives, counterexamples, key cause, earliest controllable stage, causal confidence and falsifier. Only a confirmed RCA produces a hypothesis; an inconclusive RCA leaves the pattern without a hypothesis. The causality is assumed until the experiment finishes, not proven by the RCA form.

The rationale is part of the versioned HTML review document and Hindsight references. No Pattern or RCA file is added to the repository. A confirmed RCA is still a proposed causal explanation until experiment evidence tests it.

### 6. Hypothesis issue and versioned HTML rationale

Each hypothesis is one issue in the target tracker. The body contains the problem, evidence summary, scope, intervention, primary metric, success criterion, guardrails, review date, risks, current state and the decision requested from the owner. It remains the public status and decision record until rejection or final outcome.

A versioned HTML rationale provides the detailed visual explanation: evidence summary, RCA, intervention and measurement plan, guardrail and rollback risks. The canonical transport is a target-repository file on a retained per-hypothesis branch at `docs/retro-hypotheses/<hypothesis-id>/<revision>.html`. The controlled publisher writes the file and verifies the commit and exact content before creating or updating the issue. The issue body links the commit-scoped path. If repository write or verification fails, or the canonical target checkout/credential is not configured, hypothesis publication is blocked without creating a partial issue; pending action state lets a retry reuse the already written file. A tracker-native HTML attachment may be added only after its exact transport is verified for that tracker, and it is never the sole or required copy. A new revision has its own revision number, content hash and file, and explicitly replaces the previous one. HTML attachment behavior differs between trackers; inline rendering is not assumed. The issue body must be sufficient without opening the file, and the durable repository link and issue reference must remain after closure.

A hypothesis has one responsible owner or PC for public state updates. Other PCs keep their own local measurements and do not concurrently overwrite one global state block.

### 7. Labels

Every hypothesis issue carries:

- mandatory `retro`;
- at least one theme label from the controlled set: `performance`, `quality`, `economics`, `reliability`, `sdlc`, `tooling`, `architecture`, `developer-experience`;
- exactly one confidence label: `retro:confidence-low`, `retro:confidence-medium` or `retro:confidence-high`.

Themes are multi-select because a hypothesis can affect several dimensions. Performance covers latency, throughput and time to result; quality covers correctness, rework, review corrections and verification; economics covers tokens, cost and effort; reliability covers failure and recovery; `sdlc` covers process and flow; `tooling` covers DSH, plugins and setup; `architecture` covers code structure and maintainability; `developer-experience` covers workflow clarity and friction.

Missing, unknown or legacy `retro:repeat`/`retro:hot` labels block publication of a new hypothesis. Status, dates, priority and outcomes are fields, not labels. Existing issues remain historical records; the migration does not rewrite them automatically.

### 8. Machine-readable issue state and active discovery

The issue body contains a schema-versioned block with identity, state, protocol revision, primary metric, success criterion, guardrails, scope, baseline/exposure status, `review_after`, deadline, decision and evidence grade. A human-readable section mirrors it. Automation discovers due hypotheses only from open `retro` issues whose valid block has state `measuring`, an empty final decision field and a reached `review_after`. States `proposed`, `accepted`, `implementing`, `inconclusive` and the terminal states `rejected`, `adopted`, `ineffective` and `rolled_back` are not due-review candidates. `inconclusive` is a visible recorded outcome; continuation requires an explicit transition back to `measuring` with a new `review_after`, and otherwise the owner may close the issue as an inconclusive outcome. If an issue is closed while local exposure is active, or its block is invalid or missing while a locally recorded exposure exists, automation records a state conflict, stops starting new exposure and stops automatic keep/rollback decisions for that hypothesis, preserves all local measurements and requires the responsible writer or owner to resolve it; a safety guardrail stop and pre-approved reversible rollback may still execute. Failure of an approved rollback is recorded as `rollback_failed`; the state remains `measuring` (or the pre-rollback non-terminal state) and MUST NOT become `rolled_back` or close until rollback is verified. Free text, a due date in a comment and checked tasks are not state.

The issue is the public index; the OpenSpec Change is the canonical approved protocol and implementation plan; local technical state is the canonical record of what actually happened on this PC. One fact has one canonical home. Status updates are made by the responsible writer and synchronized by explicit identifiers.

Alternative: use issue labels for every lifecycle state. Rejected because labels are coarse, would expand the label vocabulary and cannot carry protocol, baseline or review dates.

### 9. Conditional OpenSpec Change and lifecycle boundary

An OpenSpec Change is created only after owner acceptance and only when the hypothesis needs a tracked change to code, specifications, documentation, instructions or configuration in the canonical target repository. A pure observation without a tracked repository change remains in the issue. A change without spec-level behavior may use `skip_specs: true` where the selected OpenSpec version supports it.

`design.md` of the Change holds the approved protocol, success criteria, guardrails, unit of observation, exposure confirmation method and rollback limits. `tasks.md` includes implementation, baseline before Apply, confirmed exposure, observation, evaluation, final decision and rollback execution. Measurement and decision tasks stay open until the final outcome. A normal merge does not complete or archive them.

The Change uses `Refs #N` until the final decision; `Fixes #N` is not added while observation continues, because release closeout may close the issue early. The Change remains active until the final outcome. Final delta specs must describe the behavior actually left in the repository, including removal or rollback. Review approval covers proposal, design, tasks and delta specs; arbitrary unreviewed metadata cannot substitute for approved design content.

After implementation merge, observation and final decision tasks may remain open; the existing OpenSpec change-list classification can show the active change as planning because delivery is not complete. Automation uses the issue state block and local state for lifecycle decisions and MUST NOT infer effectiveness or completion from the change-list label or from checked tasks. Review admission digests proposal, design, delta specs and `tasks.md`, normalizing only checkboxes. Ticking observation checkboxes or recording results outside planning inputs (in the issue, Change comments, local plugin state or dashboard) does not alter the digest and leaves a current review valid. Any other change to a review-admission input, including editing task wording, adding or removing tasks, or changing proposal, design or delta specs, invalidates the current review and requires a fresh independent spec review and an owner-approved updated plan before apply or archive. This includes final delta changes caused by rollback or non-adoption. Existing review-admission, plan-merge and archive gates MUST NOT be bypassed. If the initial approved delta specs already describe the adopted behavior exactly and adoption changes only checkboxes or non-planning records, normal delivery proceeds after required owner actions; otherwise the fresh review and plan approval are required.

Setup hypotheses live in the canonical `dsh-studio` repository. A PC that runs a retrospective in another project does not automatically discover that repository's OpenSpec root; its local plugin configuration must name the canonical checkout and the verified protocol revision. Local measurement scope stays local. Adoption or a global setup rollback remains an owner decision. Only the responsible writer updates the Change.

Alternatives: create an OpenSpec Change for every proposed hypothesis (rejected: unnecessary PR/release gates for hypotheses that are never accepted or change no repository behavior); keep the Change open only until merge (rejected: would disconnect implementation from the measured outcome).

### 10. Automatic evaluation and bounded rollback

Evaluation is per hypothesis, at its due `review_after` or deadline, using fresh metrics, confirmed exposure and the approved protocol. The run reports effect, uncertainty, sample size, coverage, concurrent changes and guardrails. Evidence labels are: insufficient data, observational association, repeated comparable observation, controlled comparison. Model confidence percentages are not used.

Automation may stop exposure on a pre-approved guardrail violation or technical failure and perform a rollback only for a bounded reversible toggle with a known previous value, backup and no conflicting changes. A positive metric change produces a keep recommendation; automatic retention requires a pre-approved rule. Insufficient, stale or confounded data produces `Inconclusive`, not `Ineffective` or retention. Absence of new complaints is not evidence of benefit, because eligible work may simply not have occurred. A rollback failure is recorded as `rollback_failed`; the state does not become `rolled_back` and does not close until the owner resolves or verifies rollback. A state conflict (external issue closure or invalid state block with active local exposure) suspends new exposure and automatic decisions while preserving measurements, except for a safety stop and pre-approved rollback.

### 11. Controlled publication and tracker behavior

The existing publisher is adapted to publish the issue, state-block edits and comments for GitHub and OneDev. The versioned HTML rationale is written to the target repository on a retained per-hypothesis branch and verified before issue creation; tracker-native attachment is optional only where its transport is verified. Exact outgoing content is sanitized before writes. Project findings target the project tracker; DSH/setup findings target `dsh-studio` GitHub without source-project names, local paths or session quotes.

Before any create or comment, publication MUST inventory open and closed issues, their comments and active Changes by both `Fixes` and `Refs`; semantic and hidden-key matches use the canonical issue. An incomplete inventory, unreadable active-change list or unresolved duplication blocks publication. A concurrent PC that finds the canonical marker reuses it instead of creating another issue. Publication uses read-back after ambiguous responses, records pending action receipts and repairs partial issue/comment/label writes without duplicate issues or comments.

Inventory and canonical markers cannot serialize simultaneous first creation: two PCs may both complete inventory before either issue exists. After inventory and before any hypothesis issue creation, the publisher therefore acquires an exclusive publication claim for the canonical hypothesis key by atomically creating a dedicated ref in the canonical target repository, for example `refs/heads/retro-claims/<hypothesis-id>`. The claim record stores hypothesis key, holder process identity, unique nonce, timestamp, state, pending action receipts and, once known, the issue number. Git ref creation rejects an existing ref; only one concurrent publisher can create it, and that holder becomes the single responsible writer. All other publishers read the claim and reuse or wait for its outcome; they do not create the issue. Claim updates use compare-and-swap against the prior ref object ID, and the holder re-verifies that its nonce still owns the ref immediately before every issue, comment or label write. A stale holder whose ref changed fails verification and stops writing.

Before sending any issue create request, the holder MUST persist and confirm a create-intent receipt in the claim ref by compare-and-swap. The receipt carries a unique request marker and the outgoing request identity. A response that is missing, delayed, timed out or ambiguous (including an unparseable success or a server error after submission) leaves the receipt in `create_unknown`. While `create_unknown` exists, no holder, process or newly assigned writer may send another create request for that hypothesis. Read-back may find the marked issue and bind its number; an empty read-back does not resolve the intent and does not authorize a retry because the first request may still complete on the server.

The outcomes of `create_unknown` are distinct. Finding and binding the marked issue yields `bound` and permanently ends the create phase: subsequent work may update or repair that issue only, never create another for the hypothesis, including after claim reassignment. Clearing the receipt to allow a create requires proof that the previous request finished without creating any issue and can no longer create one later; a definitive validation rejection before submission is such proof, a closed connection, timeout, generic server error or read-back finding no issue now is not. For a verified tracker idempotency contract, a retry MAY instead reuse the same idempotency key without clearing the receipt, and the response binds the single resulting issue. Without such proof or contract, automation keeps the hypothesis blocked with `create_unknown` and requires the owner to record authoritative tracker evidence in the claim, for example an audit entry or a confirmed completed request. Only a proven no-issue completion may clear the receipt and allow creation under a new one.

Automation never takes over an expired, unreachable or crashed holder's claim. The owner may reassign a lost claim only after confirming the previous holder process has stopped, using a compare-and-swap claim update with a new nonce. Reassignment preserves any `create_unknown`, `bound` or idempotent-retry state and does not by itself permit creation: the new holder follows the same resolution rule, so a `bound` issue is only updated or repaired, an idempotent retry keeps the same key, and creation under a new receipt requires proven no-issue completion. Stopping a process does not cancel a request already accepted by the tracker. A claim released without a create receipt records that outcome. The claim ref is technical coordination state, not a hypothesis ledger or telemetry exchange.

No OpenSpec Change is created before owner acceptance. The publisher does not implement changes, merge code, perform releases or overwrite local technical measurements.

### 12. Verification approach

Implementation tests cover:

- label validation, multi-theme issues and rejection of missing, unknown or legacy labels;
- schema validation of issue state blocks, active discovery and rejection of free-text or stale state;
- run planning, resumption and scheduler-delivery-versus-completion distinctions;
- fresh metric cutoff order, exclusions and coverage gaps;
- dashboard history, missing versus zero periods, correction revisions, embedded JSON and sanitization;
- Hindsight case/session independence, coverage and mandatory RCA gating;
- local assignment/exposure and bounded automatic decisions;
- HTML rationale versioning, retained-branch link, verification before issue creation, missing-repository failure and sanitizer rejection of private content;
- OpenSpec Change creation after acceptance, `Refs`/`Fixes` behavior, active lifetime through observation, checkbox-only toggles versus task-text changes in review admission, fresh approval for changed final planning inputs and final-delta reconciliation after rollback;
- Hindsight provenance: local writer or local store, foreign-PC, unknown-origin, subagent, Codex and retrospective-service exclusion, coverage gaps, repeated-case independence and unconfirmed RCA blocking;
- due-state discovery, invalid state with active exposure, rollback failure, run identity and next firing, incomplete-inventory duplicate blocking and concurrent canonical-marker reuse;
- exclusive publication claim: atomic ref creation when both PCs completed inventory before any issue existed, claim update conflicts, stale holder rejection, create-intent persistence before submission, unknown outcome blocking retry despite an empty read-back or claim reassignment, binding the issue when a delayed request completes, no further create after `bound`, no clearing from mere present absence while the request may still complete, a same-key retry only under a verified idempotency contract, clearing only with proven no-issue completion, and owner-controlled reassignment without duplicates;
- publisher idempotency, read-back, routing, GitHub and OneDev issue/comment adapters and duplicate prevention;
- no new Host interception handler is planned. If implementation discovers the need for one among the DSH Host interception seams, a full-lifecycle multi-session load scenario must be added before editing that seam.

Tests use temporary repositories, a throwaway `DSH_HOME`, fixture Hindsight/session data and synthetic HTML; they do not use live profiles, live credentials or live public issues.

## Risks / Trade-offs

- **OpenSpec's normal lifecycle ends before a weeks-long experiment may finish** → keep the Change active, put measurement/decision tasks in its plan, never archive at merge, and reconcile final delta specs with the actual final behavior. Use the issue for pure observation.
- **Tracker attachments may be downloads rather than rendered pages** → the canonical HTML is a verified file on a retained target-repository branch, the issue body is self-sufficient, and native attachment is optional only after its transport is verified.
- **Local-only mode fragments evidence and conclusions** → accept PC-local conclusions, keep detailed aggregates local, require one responsible writer per issue and leave global setup decisions to the owner.
- **Automation is best-effort** → record scheduler delivery separately from run completion; one active run per PC resumes the same fixed-cutoff window, retries within a bounded budget, records gaps and advances only after the prior run is terminal.
- **State can drift between issue, Change, local state and dashboard** → enforce one canonical home per fact, validate the state block and treat HTML/dashboard as derived views.
- **Hindsight is probabilistic, may miss cases and can be cluster-shared** → verify local writer/store ownership and document provenance before using candidates; exclude foreign-PC, subagent, Codex and retrospective-service sources; use exact local metrics/evidence for validation and report coverage gaps rather than assuming absence.
- **Legacy labels and quiet closure conflict with the new model** → preserve old issues as history, block legacy labels on new hypotheses and remove quiet-window closure for hypothesis experiments.
- **No separate Pattern/RCA ledger reduces durable deterministic history** → keep evidence references in Hindsight, the versioned rationale on the retained target-repository branch and the approved protocol in the Change; accept that there is no pattern registry file.
- **Local JSONL/HTML generation adds local state** → keep it technical, private, bounded and recoverable; never commit raw measurements or secrets.
- **Label vocabulary can proliferate** → use the controlled theme set and require owner agreement for new themes; validate labels on publication.

## Migration Plan

1. Replace the conflicting `session-retro` requirements with the delta spec in this change.
2. Refactor the existing publisher into controlled issue and state-block publication for the target trackers; add verified retained-branch HTML rationale storage; retain sanitizer, idempotency, read-back and duplicate checks.
3. Replace the weekly skill/tool flow with the local run template, local technical state, metric collection, due-hypothesis evaluation, Hindsight pattern discovery and mandatory RCA flow.
4. Add per-PC aggregate storage and generated dashboard support; keep detailed measurements local.
5. Add label provisioning and validation: `retro`, the theme set, and the three confidence labels. Stop writing `retro:repeat` and `retro:hot`; leave existing issues untouched for historical reading.
6. Add conditional OpenSpec Change integration after acceptance, including canonical-checkout configuration, protocol fields, `Refs #N`, active-through-observation behavior, fresh spec review and owner plan approval when final planning inputs change, and final-delta reconciliation.
7. Update setup defaults, automation-task template and documentation; no install-time scan or publication is added. The owner enables the automation task per PC.
8. Verify with the narrow tests, affected package suite and repository gates required by `AGENTS.md`; no live profile or public tracker mutation is part of the implementation test setup.

Rollback: disable the new automation/config path and restore the prior plugin behavior without deleting existing issues, Changes, Hindsight memory or local aggregate data. No automatic rewrite of historical issues is performed.

## Open Questions

- Which labels already exist in the target repositories and are reused versus created during rollout? Theme and confidence names are fixed by this change; existing unrelated labels are not removed automatically.
