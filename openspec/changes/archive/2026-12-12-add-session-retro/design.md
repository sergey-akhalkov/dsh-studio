# Design

## Context

The December 8 workspace sample contained 557 session directories and 285 MB of compressed data for this repository. Across 190 review records there were 549 findings, including 142 `missing-test` and 120 `api-contract` findings. There were also 332 checkpoints. These counts establish the scale of the scan. A finding class alone does not establish that several findings share a cause or remedy.

`session_search` timed out after 30 seconds in all three trials, including one against a 141 KB completed session. The tested Node zstd decoders returned only the header frame from concatenated session files. Review evidence also expires: `docs/workflows.md` documents 30-day pruning and a workspace size limit. An issue that says "see the review record" can therefore lose its implementation instructions.

The archived changes `2026-11-07-learn-from-review-findings` and `2026-11-14-simplify-delegation-rules` introduced and removed a local lesson store. No lesson completed its adoption path. The removal identified Hindsight as the home for durable lessons. This proposal tracks *proposed work*: an issue has an owner-visible history, evidence of recurrence, and acceptance criteria before anyone decides to implement it.

## Goals / Non-Goals

The retrospective should identify the earliest practical point at which the team could have caught a mismatch with user intent, prevented rework, or reduced elapsed time or token use. A recommendation needs a concrete trigger, intervention, and check. Observed effects and expected benefits must remain distinguishable.

Implementation, OpenSpec intake, changes to review policy, prompt injection, and schedule installation are outside a run. The setup ships the capability. The owner controls activation and cadence.

## Decisions

### Invocation and window ownership

Ship `@dsh-studio/plugin-session-retro` as a Host-only package. Follow the provider, bundled rank 600, asset loading, and adapter-note patterns in `packages/plugin-issue-triage/src/host/index.ts`. Register the skill through `skills` and one on-demand evidence tool through `sessionQuery` and `tools`, following `packages/plugin-mcp-lazy/src/host/index.ts` and `packages/plugin-goal-continuity/src/host/index.ts`. The row is disabled by default. Enabling it makes the skill available. Registration starts no scan, timer, or GitHub operation.

Use one weekly new-session Harness task in the repository checkout. Freeze the upper cutoff at the scheduled run time minus 24 hours. Select last activity in `[previous successful cutoff, upper cutoff)`. Using the previous run’s *eligibility cutoff* preserves sessions that were too recent at that run. On the first run, start with the oldest retained eligible evidence. A missed invocation extends the next window and does not manufacture quiet weeks.

Keep private operational progress under the ignored `.dsh/session-retro/` directory: cutoffs, the pending window, processed event positions needed for resumed sessions, and recent fully covered window boundaries. Store no candidate text or idea backlog there. Serialize publishers for the checkout, reuse a pending window on retry, and commit progress atomically after write verification. A public heartbeat issue would create noise in empty weeks and exceed the write boundary.

### Deterministic evidence collection

Use the narrow Host interface in `packages/plugin-observability/src/host/reader.ts`. Filter `listSessions` by normalized repository cwd before opening event content. Include same-cwd subagents. An explicitly foreign cwd takes precedence over parentage. Count unresolved scope separately. Use `listEvents` for activity and turn boundaries, then `readSession` for eligible sessions. A completed session has a settled last turn and no later open turn. The `live` flag only reports presence in the Host registry. Skip inherited event prefixes and previously processed positions so a child or resumed session cannot repeat an old observation.

Read in stable batches of up to 16 sessions with at most two snapshot reads in flight. Reduce snapshots immediately and cap the **combined** serialized digest at 32 KiB. These are initial implementation limits. Preserve coverage counters before allocating space to examples. The Host API can materialize a snapshot internally. No transcript is sent to the synthesizing agent.

Use `packages/plugin-observability/src/host/records.ts` for event meanings and `packages/plugin-telegram/src/host/surfaces.ts` for direct owner text blocks with `source.kind === 'user'`. Distinguish owner corrections from injected prompts, reviewer findings, and tool failures. Join attributable records from `.dsh/workflows/records/`, `.dsh/work-checkpoints/`, and active or archived change directories. Extract phase, finding class, outcome, bottleneck, remedy, and recorded usage or timing when present. Count the same finding once across linked sources. Historical change text supplies context and cannot establish a fresh occurrence by itself.

For each source, report what was examined, what was empty, and what was missing, unreadable, unjoinable, or omitted by a limit. A recoverable interruption preserves the pending window. Irretrievable evidence is reported as a coverage gap. Positive evidence can support a recommendation despite such a gap. A window with insufficient coverage cannot establish a quiet week.

### One synthesis and a capped intake

The lead reads the bounded digest once. For each candidate, identify the observed breakdown, its downstream effect, the earliest feasible intervention, and a test. For example, a review finding about an old profile shape can support a proposal to put that shape in the design’s acceptance fixture *if the evidence shows that the design missed it*. A count of `api-contract` findings alone cannot support that proposal.

Merge candidates with the same cause and intervention. Rank them by observed user impact, independent support, and avoidable rework. Use time or token figures only when recorded. Resolve recurrences for existing issues before applying the three-create limit to new ideas. Report overflow privately. Per-session model calls would spend tokens repeatedly on related evidence and make cross-session patterns harder to see.

### Canonical issue and active ownership

Preflight verifies the repository identity, `gh` authentication, OpenSpec root, Host tool, sanitizer, and labels `retro`, `retro:repeat`, and `retro:hot`. Missing prerequisites produce a specific remedy before any public write.

Read the full open and closed issue inventory, including comments and issues without `retro`. Paginate to exhaustion. Read active changes with `openspec list --json`, inspect their declared scope, and resolve `Fixes #<n>` lines. A `Refs` line alone does not establish ownership. Truncated inventory or ambiguous ownership blocks creation for the affected candidate.

Give each idea a hidden stable key derived from its prevention stage, failure mechanism, and intervention. Exclude dates, counts, session identifiers, and private text from the key. Compare both key and meaning across titles, bodies, and comments. A differently worded match keeps the canonical issue and key. A broad class or shared file alone is insufficient.

For a matching existing issue, apply `retro` before recording retro activity. If an active change owns the idea, use its matching issue for one `tracked in <change>` comment carrying the window marker. This one comment also records a recurrence when applicable. If the change owns the idea but has no matching public issue, report ownership privately. Creating an issue solely to receive the comment would duplicate work.

### Public content and publication gate

Use one repository-side Node 24 entry point, `scripts/session-retro.ts`, for validation and `gh` writes. The skill runs it from the verified checkout. This makes `scripts/lib/scan.ts` available without copying repository code into the plugin. The issue template carries these fields:

| Field | Sufficient public content |
| --- | --- |
| What | The observed behavior, its consequence, and the intended behavior. |
| Evidence | Sanitized observations, their scope and counts, and a reproducible repository condition or synthetic example. |
| Proposed change | The earliest intervention, its trigger, and the affected repository component. |
| Acceptance | A fixture or action and its expected result, including the case that previously escaped. |
| Environment | Relevant public versions, configuration assumptions, and tracked repository-relative paths. |

Attach the stable key and first observation window as hidden markers. A repeat comment carries the new evidence needed to understand that occurrence. If an existing issue lacks implementation facts, include the missing safe detail on its thread. The implementer must be able to work from the public issue and tracked repository with local evidence removed.

Validate the **exact outgoing title, body, markers, and comments**. Run `scanMachinePaths` and `scanSecrets` using a neutral virtual filename. The former covers selected path patterns and the latter covers credential filenames and private-key material. Add checks for other absolute paths, traversal, untracked references, token and credential values, session identifiers, copied session text, and foreign project names. Construct public facts from bounded aggregates, verified public repository terms, and synthetic examples. Withhold details whose public provenance cannot be established. Check hidden Markdown content as well as visible prose. Diagnostics identify the failing rule without echoing the rejected value.

Pass validated content to `gh` without shell interpolation. Read back the stored issue and relevant comment, compare with the approved content, and repeat the completeness check using only public material. A failed gate blocks publication. An ambiguous write response or failed read-back leaves the window pending for reconciliation.

### Recurrence and quiet windows

Use distinct observation-window markers in the original issue and comments. Several sessions in one window can strengthen the evidence but count as one occurrence. The second distinct window adds `retro:repeat`. The third adds `retro:hot` and retains `retro:repeat`. A closed issue that recurs is reopened with one comment that also records the new occurrence.

After four consecutive fully observed windows without recurrence, close the issue with one comment containing `retro:one-off`. An interrupted run, a coverage gap, and a missed scheduled invocation cannot establish four consecutive absences. A successful empty window can. Read markers before each mutation and reconcile missing labels or state after an interruption. Count issues already created in the pending window against its cap. Replaying a successful action must not add another comment or create a fourth issue.

## Risks / Trade-offs

- **Sensitive free text.** Pattern matching alone cannot establish that prose is safe. Require public provenance for specifics and skip a candidate if sanitizing it would remove facts needed for implementation.
- **Pruned evidence or an oversized session.** Preserve source coverage in the digest and expose omissions. Never use an incomplete observation to close an issue.
- **Semantic collisions.** Compare the cause, intervention, and acceptance condition. Leave an ambiguous candidate in the private run report.
- **Loss of private progress.** GitHub retains the backlog and occurrence history. Re-establish coverage from the retained corpus and collect four verifiable quiet windows before an inactivity close.

## Migration Plan

Follow the Host-only checklist in `docs/contributing.md`. Ship the complete row default in `packages/setup/defaults.yml` and regenerate the bundle. After installation, the owner provisions the three labels, enables the row, creates one weekly new-session task, and supervises its first run. To stop future runs, disable the task and row. Existing issues retain their evidence and history.
