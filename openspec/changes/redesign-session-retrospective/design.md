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

The run uses the local Hindsight bank and local Observability reads. It does not contact another PC for evidence. If cluster-shared Hindsight is configured, local reads must be limited to the current PC's own documents and workspace scope.

Alternative: a cluster leader reading all PCs. Rejected because it requires telemetry exchange and a cluster coordination surface the owner does not want.

### 2. Run plan and local technical state

Each run generates `tasks.md` from a versioned template. The plan states the phases in order, including the active-hypothesis check. Local technical state records `run_id`, window boundaries, template version, status, phase receipts, cursors, locks, processed positions and rollback targets. The run resumes the same unfinished run on retry. `tasks.md` is a plan and visible report, not the execution engine.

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

Local Hindsight supplies candidate repeated mechanisms and evidence references. A pattern is eligible for hypothesis synthesis only with at least two independent local cases in at least two distinct root sessions, adequate coverage and reviewed counterexamples. Repeated failures in one case do not add cases. New evidence for an existing hypothesis updates the canonical issue instead of creating a duplicate.

Before publication, the run documents an RCA: evidence, proposed mechanism, alternatives, counterexamples, key cause, earliest controllable stage, causal confidence and falsifier. Only a confirmed RCA produces a hypothesis; an inconclusive RCA leaves the pattern without a hypothesis. The causality is assumed until the experiment finishes, not proven by the RCA form.

The rationale is part of the HTML attachment and Hindsight references. No Pattern or RCA file is added to the repository.

### 6. Hypothesis issue and versioned HTML rationale

Each hypothesis is one issue in the target tracker. The body contains the problem, evidence summary, scope, intervention, primary metric, success criterion, guardrails, review date, risks, current state and the decision requested from the owner. It remains the public status and decision record until rejection or final outcome.

A versioned HTML rationale provides the detailed visual explanation: evidence summary, RCA, intervention and measurement plan, guardrail and rollback risks. A new revision has its own revision number and content hash and explicitly replaces the previous one. HTML attachment behavior differs between trackers and must not be assumed to render inline. The issue body must be sufficient without downloading the file, and a durable rationale reference must remain after closure.

A hypothesis has one responsible owner or PC for public state updates. Other PCs keep their own local measurements and do not concurrently overwrite one global state block.

### 7. Labels

Every hypothesis issue carries:

- mandatory `retro`;
- at least one theme label from the controlled set: `performance`, `quality`, `economics`, `reliability`, `sdlc`, `tooling`, `architecture`, `developer-experience`;
- exactly one confidence label: `retro:confidence-low`, `retro:confidence-medium` or `retro:confidence-high`.

Themes are multi-select because a hypothesis can affect several dimensions. Performance covers latency, throughput and time to result; quality covers correctness, rework, review corrections and verification; economics covers tokens, cost and effort; reliability covers failure and recovery; `sdlc` covers process and flow; `tooling` covers DSH, plugins and setup; `architecture` covers code structure and maintainability; `developer-experience` covers workflow clarity and friction.

Missing, unknown or legacy `retro:repeat`/`retro:hot` labels block publication of a new hypothesis. Status, dates, priority and outcomes are fields, not labels. Existing issues remain historical records; the migration does not rewrite them automatically.

### 8. Machine-readable issue state and active discovery

The issue body contains a schema-versioned block with identity, state, protocol revision, primary metric, success criterion, guardrails, scope, baseline/exposure status, `review_after`, deadline, decision and evidence grade. A human-readable section mirrors it. Automation discovers active hypotheses only from open `retro` issues with a valid block. An open issue without a valid block is reported as invalid, not treated as an active experiment. Free text, a due date in a comment and checked tasks are not state.

The issue is the public index; the OpenSpec Change is the canonical approved protocol and implementation plan; local technical state is the canonical record of what actually happened on this PC. One fact has one canonical home. Status updates are made by the responsible writer and synchronized by explicit identifiers.

Alternative: use issue labels for every lifecycle state. Rejected because labels are coarse, would expand the label vocabulary and cannot carry protocol, baseline or review dates.

### 9. Conditional OpenSpec Change and lifecycle boundary

An OpenSpec Change is created only after owner acceptance and only when the hypothesis needs a tracked change to code, specifications, documentation, instructions or configuration in the canonical target repository. A pure observation without a tracked repository change remains in the issue. A change without spec-level behavior may use `skip_specs: true` where the selected OpenSpec version supports it.

`design.md` of the Change holds the approved protocol, success criteria, guardrails, unit of observation, exposure confirmation method and rollback limits. `tasks.md` includes implementation, baseline before Apply, confirmed exposure, observation, evaluation, final decision and rollback execution. Measurement and decision tasks stay open until the final outcome. A normal merge does not complete or archive them.

The Change uses `Refs #N` until the final decision; `Fixes #N` is not added while observation continues, because release closeout may close the issue early. The Change remains active until the final outcome. Final delta specs must describe the behavior actually left in the repository, including removal or rollback. Review approval covers proposal, design, tasks and delta specs; arbitrary unreviewed metadata cannot substitute for approved design content.

Setup hypotheses live in the canonical `dsh-studio` repository. A PC that runs a retrospective in another project does not automatically discover that repository's OpenSpec root; its local plugin configuration must name the canonical checkout and the verified protocol revision. Local measurement scope stays local. Adoption or a global setup rollback remains an owner decision. Only the responsible writer updates the Change.

Alternatives: create an OpenSpec Change for every proposed hypothesis (rejected: unnecessary PR/release gates for hypotheses that are never accepted or change no repository behavior); keep the Change open only until merge (rejected: would disconnect implementation from the measured outcome).

### 10. Automatic evaluation and bounded rollback

Evaluation is per hypothesis, at its due `review_after` or deadline, using fresh metrics, confirmed exposure and the approved protocol. The run reports effect, uncertainty, sample size, coverage, concurrent changes and guardrails. Evidence labels are: insufficient data, observational association, repeated comparable observation, controlled comparison. Model confidence percentages are not used.

Automation may stop exposure on a pre-approved guardrail violation or technical failure and perform a rollback only for a bounded reversible toggle with a known previous value, backup and no conflicting changes. A positive metric change produces a keep recommendation; automatic retention requires a pre-approved rule. Insufficient, stale or confounded data produces `Inconclusive`, not `Ineffective` or retention. Absence of new complaints is not evidence of benefit, because eligible work may simply not have occurred.

### 11. Controlled publication and tracker behavior

The existing publisher is adapted to publish the issue, state-block edits, comments and versioned HTML rationale for GitHub and OneDev where supported. Exact outgoing content is sanitized before writes. Project findings target the project tracker; DSH/setup findings target `dsh-studio` GitHub without source-project names, local paths or session quotes. Publication uses idempotency markers, read-back after ambiguous responses and canonical-issue deduplication, including active OpenSpec Changes referenced by `Fixes`/`Refs`.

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
- HTML rationale versioning, attachment references and sanitizer rejection of private content;
- OpenSpec Change creation after acceptance, `Refs`/`Fixes` behavior, active lifetime through observation and final-delta reconciliation after rollback;
- publisher idempotency, read-back, routing, OneDev/GitHub adapters and duplicate prevention;
- no new Host interception handler is planned. If implementation discovers the need for one among the DSH Host interception seams, a full-lifecycle multi-session load scenario must be added before editing that seam.

Tests use temporary repositories, a throwaway `DSH_HOME`, fixture Hindsight/session data and synthetic HTML; they do not use live profiles, live credentials or live public issues.

## Risks / Trade-offs

- **OpenSpec's normal lifecycle ends before a weeks-long experiment may finish** → keep the Change active, put measurement/decision tasks in its plan, never archive at merge, and reconcile final delta specs with the actual final behavior. Use the issue for pure observation.
- **HTML attachments may be downloads rather than rendered pages** → make the issue body self-sufficient, keep a durable version and hash, and verify the specific GitHub/OneDev attachment path during implementation.
- **Local-only mode fragments evidence and conclusions** → accept PC-local conclusions, keep detailed aggregates local, require one responsible writer per issue and leave global setup decisions to the owner.
- **Automation is best-effort** → record scheduler delivery separately from run completion, resume unfinished runs, report gaps and do not count missed windows as quiet.
- **State can drift between issue, Change, local state and dashboard** → enforce one canonical home per fact, validate the state block and treat HTML/dashboard as derived views.
- **Hindsight is probabilistic and may miss cases** → use exact local metrics/evidence for validation, mandatory independent-case checks and RCA, and report coverage gaps rather than assuming absence.
- **Legacy labels and quiet closure conflict with the new model** → preserve old issues as history, block legacy labels on new hypotheses and remove quiet-window closure for hypothesis experiments.
- **No separate Pattern/RCA ledger reduces durable deterministic history** → keep evidence references in Hindsight, the rationale snapshot in the issue and the approved protocol in the Change; accept that there is no pattern registry file.
- **Local SQLite/HTML generation adds local state** → keep it technical, private, bounded and recoverable; never commit raw measurements or secrets.
- **Label vocabulary can proliferate** → use the controlled theme set and require owner agreement for new themes; validate labels on publication.

## Migration Plan

1. Replace the conflicting `session-retro` requirements with the delta spec in this change.
2. Refactor the existing publisher into controlled issue, state-block and HTML rationale publication for the target trackers; retain sanitizer, idempotency, read-back and duplicate checks.
3. Replace the weekly skill/tool flow with the local run template, local technical state, metric collection, due-hypothesis evaluation, Hindsight pattern discovery and mandatory RCA flow.
4. Add per-PC aggregate storage and generated dashboard support; keep detailed measurements local.
5. Add label provisioning and validation: `retro`, the theme set, and the three confidence labels. Stop writing `retro:repeat` and `retro:hot`; leave existing issues untouched for historical reading.
6. Add conditional OpenSpec Change integration after acceptance, including canonical-checkout configuration, protocol fields, `Refs #N`, active-through-observation behavior and final-delta reconciliation.
7. Update setup defaults, automation-task template and documentation; no install-time scan or publication is added. The owner enables the automation task per PC.
8. Verify with the narrow tests, affected package suite and repository gates required by `AGENTS.md`; no live profile or public tracker mutation is part of the implementation test setup.

Rollback: disable the new automation/config path and restore the prior plugin behavior without deleting existing issues, Changes, Hindsight memory or local aggregate data. No automatic rewrite of historical issues is performed.

## Open Questions

- Which exact GitHub/OneDev attachment transport is available in the target installations for automatically publishing HTML? The spec requires a durable versioned reference and a self-sufficient issue body regardless of inline rendering.
- Which labels already exist in the target repositories and are reused versus created during rollout? Theme and confidence names are fixed by this change; existing unrelated labels are not removed automatically.
