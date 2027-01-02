# Proposal

## Why

The current session-retro capability is a weekly, opt-in GitHub issue publisher. It proposes improvements but does not close the loop: it has no local per-PC run, no hypothesis and experiment lifecycle, no Hindsight-backed pattern discovery, and no recurring measurement of whether a change helped. The owner chose a lighter local loop that reuses existing artifacts instead of introducing a per-hypothesis Markdown ledger.

## What Changes

- **BREAKING** Replace the weekly GitHub-only issue bot with independent local daily retrospective runs on each PC. One automation task starts a fresh run. No cluster leader, no general telemetry exchange, no DSH-subagent or Codex analysis are introduced. The only cross-PC exchange is bounded aggregate experiment-result reporting for active hypotheses through the issue tracker.
- **BREAKING** Remove the proposed per-hypothesis ledger and separate Pattern, RCA, Hypothesis, Experiment, Snapshot and Outcome files. The same information lives in Hindsight, the issue with its versioned HTML rationale, an OpenSpec Change for an accepted repository change, local technical state and a generated dashboard.
- Add a RetroRun `tasks.md` generated from a versioned template. The plugin tracks run identity, window, template version, status and action receipts, resumes an unfinished run, and checks phase results. The scheduler delivers the task; it does not guarantee execution.
- Make the local run order explicit: restore the run and active experiments; publish queued receipts and reconcile result, safety and rollback events for bound hypotheses; collect fresh metrics up to a fixed cutoff; evaluate active hypotheses whose review date is due; record results and update the dashboard; discover new patterns and hypotheses with Hindsight.
- Use local Hindsight memory for candidate patterns and evidence references only after verifying that each source belongs to this PC and workspace. Validate independent cases, sessions, coverage and counterexamples. Run mandatory RCA before proposing an intervention; an inconclusive RCA creates no hypothesis.
- Publish one hypothesis as one issue with a self-contained body, a fixed machine-readable state block and a durable versioned HTML rationale written to a retained branch of the target repository and verified before issue creation. Tracker-native attachment is optional only after its transport is verified. The issue records public status, the next review date and owner decisions. Automation discovers active hypotheses only from valid `measuring` state blocks, not from free text or unverified state.
- Add multi-select theme labels `performance`, `quality`, `economics`, `reliability`, `sdlc`, `tooling`, `architecture` and `developer-experience`. Keep mandatory `retro` and exactly one `retro:confidence-*` label. Remove the old single-category scheme and the `retro:repeat`/`retro:hot` priority labels; status, priority and dates are fields.
- Keep full duplicate protection: check open and closed issues, comments, semantic matches and active Changes by `Fixes` and `Refs`; an incomplete inventory or unresolved duplicate blocks creation. An exclusive publication claim acquired by atomic ref creation in the canonical target repository, held by one responsible writer per hypothesis, serializes initial issue creation across concurrent PCs; a canonical marker alone is insufficient. A durable create-intent receipt confirmed before sending prevents any retry while the previous outcome is unknown, including after claim reassignment; read-back may bind an existing issue, which ends creation, but an empty read-back never authorizes another create. A new receipt requires proof that the previous request completed without creating and cannot create later; an idempotent retry is allowed only under a verified contract with the same key.
- Create an OpenSpec Change only after owner acceptance and only when the hypothesis requires a tracked repository change. The Change records the approved protocol, implementation, baseline, exposure confirmation, observation, decision and rollback plan. It remains active until the final outcome, uses `Refs #N` rather than `Fixes #N` until final closure, and its final delta specs describe the behavior actually left in the repository. Checkbox-only toggles in `tasks.md` do not stale a review; recording results outside planning inputs or toggling checkboxes is allowed, while changes to proposal, design, delta specs or other `tasks.md` content require a fresh independent spec review and owner-approved updated plan before apply or archive.
- Federate evaluation of shared hypotheses across PCs. Each participating PC evaluates locally and publishes a compact, schema-versioned aggregate result receipt to the hypothesis issue. One designated responsible writer aggregates receipts under the approved protocol and updates the single global issue state; other PCs append only their own receipts. The protocol predefines the unit of analysis, expected participants, coverage, decision rule, guardrail veto and handling of heterogeneous or missing results. A PC with a guardrail violation stops and performs any pre-approved local rollback; global adoption is blocked. Conflicting results are not decided by majority; the global outcome may be `adopted`, `ineffective`, `rolled_back`, `inconclusive` or `mixed`, with local outcomes kept visible.
- Keep automatic decisions narrow. On each PC, automation may stop exposure and perform an approved reversible rollback when a guardrail is violated. Global adoption or rollback requires the pre-approved multi-PC rule or owner decision. Metric improvement produces a keep recommendation; missing data, concurrent changes or a weak design produces uncertainty, not automatic adoption. No automatic choice between keeping and rolling back is based on two metric values alone.
- Generate a separate `docs/retro-dashboard.html` per PC from a local aggregate store. The dashboard is a readable, history-preserving view for the owner and the agent; it is not the canonical state of hypotheses or experiments. It excludes service retro runs, DSH subagents and Codex, and never becomes a shared file overwritten independently by several PCs.
- Replace the conflicting session-retro rules with the local loop: no subagent inclusion, no weekly-only mode, no fixed `dsh-studio` publication boundary, no quiet-window closing of hypotheses, and no blanket ban on OpenSpec Changes or Hindsight-backed candidates. The controlled publisher becomes the issue/HTML publication adapter for the target tracker.

## Capabilities

### New Capabilities

None. The redesign extends the existing `session-retro` capability.

### Modified Capabilities

- `session-retro`: replace the weekly GitHub-only recommendation publisher with the local per-PC retrospective loop, Hindsight pattern discovery, issue and HTML review, the conditional OpenSpec Change trial lifecycle, theme labels, a per-PC dashboard, federated multi-PC result synthesis and explicit source-of-truth rules.

## Impact

- `packages/plugin-session-retro`: skill, tools, evidence selection, run state, issue state and HTML rationale publication; the existing GitHub publisher is adapted rather than kept as the workflow owner.
- `packages/plugin-observability`: read-only use of existing episode and metric calculations; no new central metrics service.
- `packages/setup`: automation task defaults, required labels and plugin-row configuration where needed.
- `openspec/specs/session-retro/spec.md`: replaced requirements and scenarios for the local loop.
- Local machine state: append-only JSONL aggregate store, assignment/exposure records, cursors, locks and receipts; stays private and is not committed.
- Issue trackers: GitHub and, where supported, OneDev; HTML rationale remains a versioned file, not an inline rendered page.
- Hindsight, OpenSpec CLI, DSH Observability/Statistics and `sessionQuery`; no new central server or general telemetry exchange. The issue tracker carries only bounded aggregate result receipts for active hypotheses.
