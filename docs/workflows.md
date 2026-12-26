# Workflows

`@dsh-studio/plugin-workflows` has two halves in one row (`dsh-studio-workflows`):

- the read-only **observability** surface from `add-workflow-observability` — a per-session event journal, a shadow trigger catalog, a run projection, health, the read API, and the Workflows view;
- the **obligation engine** from `add-workflow-obligations` — stored definitions, deterministic triggers, durable runs, evidence-verified steps, and the gates that refuse a turn close or an `openspec` creation/archive while a required step is open.

Disabling the row removes both halves together. The plugin contributes two surfaces: the session **Workflows** tab (one status line, a `Workflows` overview with a page per workflow, and the session's `Runs` feed with one run's detail page) and the right-sidebar **Workflow design** page (a workbench with the workflow rail, the building blocks, the editor canvas, the inspector, and a secondary `Diagnostics` disclosure for the trigger catalog and the receipts), opened from its Start guide card. The engine never adds a second event log: every trigger evaluation goes to the same journal and is rendered inline beside the event it evaluated.

## Definition schema

Definitions are closed-schema JSON data under `.dsh/workflows/definitions/*.json` (local), the package's read-only `assets/definitions/*.json` (engine-shipped), or a read-only contribution from an installed plugin. The schema is versioned (`v: 1`) and every unknown field, duplicate step id, dangling edge, implicit cycle, or credential-shaped value fails load with the definition and field.

Top-level fields: `v`, `id` (lowercase kebab, also the install file name), `name`, an optional `description` (human-readable text of at most 500 characters, never used by the engine), `version`, `trigger`, `settings`, `steps`.

`settings`: `allowModelStart`, `risk` (`low`/`medium`/`high`), `gateOwnership` (`own`/`defer`, default `own`), `maxBlocks`, `allowIntent`, `allowTools` (the tool allowlist), `legacy` (`{plugin, signal}`, required for a deferred definition), `gateIdentity`, and the optional closed `gate` (`intake` or `review`) that selects an engine-owned pre-execute gate.

A step has `id`, `title`, `executor` (`main`, `subagent`, `tool`, `branch`, `loop`, `human`, `review`), optional `prompt`, an `evidence` completion contract, `next` (a step id or `end`), optional `blockTurnClose`, `nonCritical`, `ownership`, `legacy`, and the executor-specific object. A `branch` step declares `branch: {predicate, then, else}`; a `loop` step declares `loop: {maxIterations (≤50), stop, next, cap}` and must be the only way to iterate. An `all` evidence contract is a non-empty recursive list, passes only when every item passes, and its failure names the first failing item path (`items[0].items[1]`). A `review` step declares `review: {target, instruction, scope (`whole`or`task`), phase?}` and runs the reviewer natively (see [Review executor](#review-executor)).

Installed definitions: the engine ships `spec-review`, `task-review`, `integration-review`, `retro`, and `verify`; the three review definitions run on the `review` executor, declare `settings.gate: "review"` with their gate identity, are `own` with no legacy source, and opt in to model starts so the audit's review call can start them. `@dsh-studio/plugin-openspec` contributes `change-intake` (active, own, `settings.gate: "intake"`, with its `spec-review` step owned by the review executor on the shared whole-spec review identity) when the engine's registry service is available.

### Definition registry

An installed plugin contributes read-only definitions and shadow triggers through the host `workflowsDefinitions` service; the plugin waits for it with `ctx.inject` and registers nothing when the engine is absent. The engine never scans package directories, reads a plugin's package files, or accepts a profile path list. Every contribution is validated with the same closed definition and trigger schemas before any part of it is registered; a duplicate definition or trigger id is refused naming both sources, and a disposed plugin's contribution is removed while the runs it recorded stay readable. The editor and API expose the source as `shipped`, `plugin:<plugin name>`, or `local`; a plugin definition is read-only and editing one creates a workspace-local copy.

## Triggers

Deterministic kinds the engine may evaluate: `turn.stopping`, `tool.pre-execute`, `tool.result`, `fs.change`, `subagent.end`, and `review.record`; the optional intent trigger is a separate kind, never a deterministic event. The observability shadow catalog keeps its six kinds (agent turn start/stop, tool result, subagent start/end, workspace file change); the engine's extra kinds and outcomes are additive and documented by the `workflow-observability` delta.

A trigger is `shadow` or `active`, with a `dedupe` policy (`none`, `turn`, `path+content-hash`, `callId`, `name`) and optional `repeat` and `applicability` (`checkpoint-required`). A shadow match records `would-fire` and acts on nothing. An active match starts at most one run per dedupe key (a repeat starts a new run). A not-applicable trigger records `not-applicable` and creates no run. The retro applicability is the workflows row's `checkpointApplicability` config: `minToolCalls` (default 4) and `requireWrite` (default true). The plugin cannot read another row's config, so the operator MUST mirror the installed goal-continuity checkpoint settings there; a mismatch makes retro start or stay idle when the legacy checkpoint gate would not. A trigger MAY also declare `condition`, a bounded JSONLogic predicate over the event, the change's checked and unchecked tasks and lanes, the current whole-spec and task records with their digests, the current spec and worktree digests, and the session's involvement. It is evaluated at every turn close; a false condition starts no run and emits no steer. The path guard covers the context's path inputs — the event's own path and command, and a lane's owned globs — when they name a filesystem path; task text and lane titles are owner-authored prose carried as written, and a non-`file:` URL is not a path. A context that cannot be built records `error` with a bounded detail for every condition-bearing definition and keeps the cause in the health record, so a broken build never reads as a false condition. A predicate that is not JSONLogic, names an unknown context field, or carries a path (a separator, `..`, or a drive/UNC prefix) fails definition load with the trigger and field. The workflow page's evaluation history shows the effective vocabulary inline beside each event: the shadow reasons (`would-fire`, `event-mismatch`, `filter-mismatch`, `dedupe`, `disabled`, `not-ready`, `error`) plus the engine outcomes `run-created`, `run-suppressed`, and `not-applicable`; only an evaluation that carries a run id renders a run link. For one observation, the first pass of each definition event evaluates every installed definition; later involved-change passes evaluate only conditional definitions whose kind and filters match that event, recording each event or filter mismatch once per definition event. Applicable conditions reuse worktree, readiness and review facts within the current revision, and an observation matching no conditional definition builds no condition context and performs no digest or readiness work for conditions.

The optional intent trigger is shadow by default, records the classifier name, confidence, and reason, and can start a run only when both the plugin row's `config.allowIntent` (default false) and the definition's `settings.allowIntent` are true and the definition was installed and user-confirmed. The host classifies the latest user message with the bounded built-in heuristic (`heuristic-v1`); a definition matches only its declared `intent`, `classifier`, `session`, and `workspace` filters.

A deterministic trigger's `match.command` is a template with at most one `{name}` placeholder (for example `openspec new change {name}` or `acme deploy {name}`); a `match.path` glob may carry one whole-segment `{name}` (for example `openspec/changes/{name}/tasks.md`). Before matching, the engine strips at most one documented `rtk` or `pnpm exec` invocation prefix, collapses whitespace, unquotes one symmetric quote pair around the captured name, and rejects a compound command. The captured name reaches the run context as `name` and is the subject of the `name` dedupe policy; the observed event carries the raw command and path. An empty, repeated, or unclosed capture fails definition validation with the field, and a trigger without a capture behaves as before. The archive gate's `openspec archive` and move parser is the documented engine exception: it keeps its OpenSpec archive/move knowledge until the archive and receipt behavior moves with the remaining definitions.

## Evidence

A critical step never completes from a model text claim. The completion contract is one of:

- `file` — a workspace-relative path, existence, non-empty, optional `minBytes`, optional segment glob; a link or `..` escape is refused.
- `spec` — the change carries a delta spec under `specs/` or declares `skip_specs: true` in its `.openspec.yaml`; when neither exists, the failure names both. The effective `skip_specs` declaration is part of the change artifact digest, so adding, changing, or removing the marker makes an existing whole-spec `PASS` stale.
- `record` — the native review record at `.dsh/workflows/records/<definition>/<change>/<phase>.json` or `.../tasks/<taskId>.json`, or the portable task approval at `openspec/changes/<change>/reviews/<taskId>.json`, matched on rule/change/phase/scope/task/verdict and, with `digest: current` (or `current-worktree`), the current artifact (or worktree) digest; a task-scoped record never satisfies a whole-spec step; the committed approval path is ownership-independent. A `source: checkpoint` record reads a goal-continuity checkpoint.
- `tool` — a completed tool call with the declared name and arguments.
- `check` — a foreground shell result that ran after the step was requested with exit 0 and no timeout, signal, or sandbox denial.
- `human` — a recorded user answer matching the declared accepted answer.
- `all` — every recursive item; the first failure is reported with its item path.
- `declaration` — only for a `nonCritical` step; it is recorded as `self-declared` and never satisfies a critical step.

## Review executor

A `review` step names a reviewer id in `review.target` (the bundle ships `codex`), a bundled instruction (`review-spec`, `review-task`, or `review-integration`), its scope (`whole` or `task`), and an optional `phase`. A stored verdict at the unit's recorded round settles the step before any reviewer starts or any snapshot is prepared: a matching `PASS` is never re-reviewed, and a `FINDINGS` or terminal `ERROR` settles blocked/failed without a second reviewer. A whole-scope record must still match the digest the unit would prepare now; a task or section record is historical and is matched by the record at the unit's path and its covered checked-task set. The engine resolves the target from `reviewers`, starts the provider with the reviewer's model and effort, renders the bundled instruction with the change name, task text and id, and the prepared digest, and accepts exactly one fenced JSON verdict (`PASS` or `FINDINGS`) that echoes that digest; findings carry a P0/P1 severity and the fixed finding class vocabulary (including `spec-conformance`; an unknown class still normalizes to `other`). An integration verdict additionally carries the required `conformance` ledger for the expected IDs derived from the frozen delta specs: the capability path, normalized requirement heading, and normalized scenario heading form each stable ID (one row per `### Requirement:` and per `#### Scenario:`; identical scenario names under different requirements stay distinct, while duplicate full IDs, unreadable specs, or unparseable required headings fail closed). Every row needs `id`, `status` (`met` or `gap`), and non-empty sanitized, bounded evidence naming implementation plus a test or check; the returned ID set must match the expected set exactly (no missing, duplicate, unknown, or evidence-free rows), every `gap` row must be linked by exactly one finding carrying `conformanceId`, and `PASS` cannot carry a gap or a `spec-conformance` finding. A spec-less change (`skip_specs: true`) has an empty expected set and returns `"conformance": []`. Malformed or incomplete conformance coverage rejects the verdict like a malformed verdict. A malformed or double verdict, a digest mismatch, an invalid severity, a target failure, or a timeout writes an engine-generated `ERROR` record and publishes no `PASS`. An `invalid-output` ERROR and an explicit `CYBER_POLICY` refusal are terminal: the refusal settles as `ERROR` with failure class `permission`, `transient: false`, the preserved `CYBER_POLICY` code, and no approval, and never retries or selects a fallback. A start, transport, or discarded-input failure outside confirmed policy recovery carries no verdict and, with `reviewAutostart` enabled, the next close retries it (the shipped default is disabled, so the due unit stays and its explicit start is the remedy). The prompt renders the reviewed unit key as a literal `- Review key: review:<change>:section:<key>` line (or `:task:<id>`, `:whole:<phase>`) after `- Digest:` and before `## Context`; a lane review covers every checked task of its section. The shipped native `codex` reviewer executes each round as a one-shot Codex activation with no local child Session or continuation. For a continuable provider, such as `spawn`, the engine keeps one durable native child per unit: the review key, the reviewer identity, and the owning session name it, and a later round continues that child. A missing or unusable child, persisted provider state, or snapshot path starts a fresh one without failing the round. The per-unit role store lives in workspace scratch `.dsh/workflows/review-roles.json` — child identity, owning session, reviewer fingerprint, and any provider thread entry, with no prompt text or credentials; the engine preserves that state across disposable snapshot cleanup and restores it into the next round's checkout.

`reviewers` is a map of reviewer ids to `{provider, model?, reasoningEffort?, agentOptions?}` on the workflows row; a review step names a reviewer id, never a provider. A missing provider is not a load error: the status surface and the run report the target id, the provider name, and the next action. `model`/`reasoningEffort`/`agentOptions` are forwarded only when the provider declares `agentOptions` support, and the load refuses the option when it does not. The shipped setup configures `reviewers.codex` as `{provider: codex, fallback: flash}`, using the native `codex` subagent provider supplied by the stock `@deepseek-ai/dsh-subagent-codex` bundle. Every shipped review — including the change-intake `spec-review` — starts one native Codex activation, which is one-shot and creates no local child or continuation; `reviewers.flash` is `{provider: spawn, model: deepseek-flash, reasoningEffort: max}` and serves as the fallback. The native provider owns model and sandbox selection through its `subagent-codex` row configuration and native Codex settings, so the reviewer entry sets no unsupported model, effort, or `agentOptions`. The fallback is tried on the next attempt of a transient failure: a provider stop without a diagnostic (an exhausted quota or crash) and a provider message naming a usage limit or quota are transient, so a Codex quota exhaustion hands the unit to `flash` instead of settling the round. A confirmed `CYBER_POLICY` refusal is permanent and never reaches retry or fallback selection; while an original refusal remains current, a transient failure of an operator-confirmed recovery attempt keeps its actual transient classification in that run's diagnostics but schedules no retry, selects no fallback, and activates no replacement. A profile may override an entry with any installed provider, but one that still names the removed custom `codex-cli` route or the removed `codex-subagent`/`codex-subagent-write` providers must switch to the native `codex` provider (with the stock bundle installed and enabled) or `spawn`, or drop the override; otherwise the review fails at run time naming the target and provider (see [Migration and rollback](#migration-and-rollback)).

Each bundled instruction owns its phase's coverage and evidence selection, while the shared rubric rendered with every prompt owns severity thresholds, repair budget and order, safety constraints, and common verdict semantics (see [Review severity rubric](#review-severity-rubric) and [Review preparation](#review-preparation)). The whole-spec instruction inspects the complete plan and relevant source contracts and reserves bounded read-only checks for unresolved feasibility questions; task and integration instructions verify implemented and combined behavior through existing repository tests, isolated fixtures, and deterministic assertions, escalating to bounded additional reproduction only when a concrete question remains. Rendering preserves the unit key, digest, snapshot context, `input.extra`, complete prior findings, focused diff bounds, conflict evidence, and the single fenced JSON verdict.

`reviewQueue` configures admission retry and the off switch, not concurrency: `enabled` (true), `maxAttempts` (3), `baseDelayMs` (5000), and `maxDelayMs` (60000). Every distinct review starts immediately; the engine imposes no concurrency limit, waiting list, or admission timeout, and the retired `concurrency`, `maxQueued`, and `waitTimeoutMs` fields are accepted but ignored. A provider's own active-child limit, where it has one, is the only remaining bound; a start it rejects is a transient failure retried with backoff.

**Batch the starts, and review a lane where it lives.** Admission is serial per call, so a wave
issues one `all: true` call instead of a call per unit: its wall clock is the slowest admission
rather than their sum, and a unit a live run already covers answers `already live`. A task or section
review snapshots the worktree of the calling session, so starting a lane review from the lane's own
worktree reviews the unmerged tree and a later merge cannot discard the verdict as
`reviewed-inputs-changed`; that run's record stays in the worktree's `.dsh/workflows/`, while its
portable approval is committed inside the change directory and merges with the branch. The provider
queue, never the engine, is what the starts wait behind. A duplicate request with the same rule, change, unit, digest, and reviewer reuses the existing run; only rounds that share one unit's reviewer child run serially. `timeouts.review` is the reviewer deadline (plugin default 600000 ms; the setup row raises it to 1800000 ms). `reviewQueue.enabled: false` writes one `config` `ERROR` naming the remedy, starts no reviewer, and discards the prepared snapshot.

`reviewAutostart` (plugin default `true`; the shipped setup sets `false`) decides whether a change event or a turn close may start a review run automatically. With `false`, an automatic start is skipped: the due unit stays due, the review panel and the close gate still report it, and the gate names the explicit `workflows(action: "start", …)` call. An explicit start is never affected. With `true`, the earlier automatic behavior returns; each unit still starts at most once per debounced change batch. A due row is attributed to every session that observed it, and a live review or settlement covers it only at its obligation identity — the covered checked tasks for a lane unit, the reviewed-inputs digest for a whole-scope unit; the observation time never decides coverage.

`reviewDisplay` selects an external review start's delivery: `parent` (the default) keeps the `delegation:<rule>` catalog row and the subagent service's own settlement notice; `quiet` starts the activation with **caller** delivery, so the service reserves no child name, records no new catalog entry, and sends no notice. In quiet display the engine forwards exactly one structured notice per published activation: the review answer for a completed activation; the actual stop reason, any supplied provider diagnostic, and the available partial reviewer text for a fulfilled non-completed one; and a generic `error` notice for a rejected one, whose original rejection is still rethrown unchanged and whose forwarded notice carries no raw exception text. A delivery failure is logged and never changes the record, verdict, or failure classification. In-process providers always keep parent delivery and their local child entry; the switch only decides the settlement path. The shipped `spawn` reviewer is in-process, so shipped reviews are visible native children with parent delivery whatever `reviewDisplay` says. Catalog rows recorded before a display change stay in the session's list and are never rewritten or removed.

Quiet is gated on teardown safety and bound to the running host, never the shell environment: the plugin reads `installAnchor` from the host's `profileContext` service, verifies the adjacent `@deepseek-ai/dsh` manifest, and adopts quiet only when that exact version has a recorded probe whose real `drainDescendants` case started no turn. The probe recorded for DSH 0.2.2-rc.5 delivered a notice and woke an idle parent but started a turn when the same activation settled during a real drain, so quiet stays disabled and the owner default remains `parent`. An explicit `quiet` on that build, an absent context, an unreadable or foreign manifest, a different version, or a failed probe resolves to parent delivery before the activation starts; a later supported host needs a new probe before its owner default can become quiet. The probe harness is `scripts/review-quiet-probe.ts` (`node scripts/review-quiet-probe.ts [--record <path>]`): with the official agent-loop testkit and a host factory at `$DSH_PROBE_HOST` it repeats the real delivery, catalog, idle-wake, and drain observations and prints the versioned outcome; without them it reports the exact missing pieces and exits 2. This repository's `@deepseek-ai/dsh-subagent` devDependency follows the synced latest DSH baseline (newer than the recorded probe's 0.2.2-rc.5 target), and the installed rc.5 host is packed in `app.asar` with no importable testkit, so the checked-in rc.5 `drainSafe: false` record stays authoritative.

A task review whose unit's latest authoritative record is `FINDINGS` at a different digest is **focused**: the prompt carries the complete prior-finding inventory, each prior finding keyed by its stable per-record id (`f1`..`fn`), and a bounded diff from the previously reviewed tree (the local record stores the snapshot tree as `reviewedTree`) to the current tree — the changed-path list plus a patch capped at 400 lines and 32 KiB. On both `PASS` and `FINDINGS` the verdict carries a `previous` array confirming every prior id exactly once as `closed` or `open` against the frozen prior inventory: a confirmation for a missing, duplicate, or unknown id is invalid output, a `closed` id must not be repeated by a finding, and an `open` id must be repeated by exactly one finding carrying `previousId`. The linked finding's severity and any explicit confirmation severity must match that open finding's original recorded severity; on `PASS` every prior P0 must be closed, every open confirmation must explicitly declare `P1`, and only P1 findings are allowed, so open and new P1 observations are permitted and recorded while an open or downgraded prior P0 is invalid output with no `PASS`. Every accepted transition, including an intermediate `FINDINGS`, preserves each unresolved finding's recorded severity regardless of finding order or changed per-record ids; a severity mismatch rejects the verdict as invalid output, publishes no successor inventory, and supplies no baseline for a later `PASS`, and a fresh full review must independently establish closure. The inventory is never count- or byte-truncated; when it cannot fit the prompt's 256 KiB hard limit the attempt settles as an `ERROR` and writes no `PASS`. When the prior tree is absent, pruned, or git fails, the prompt carries the findings alone and names the cause. The committed approval format is unchanged, and a whole-spec review is never focused.

An integration review is also **focused** when the unit's latest authoritative `PASS` or `FINDINGS` record is at a different digest, covers the same frozen plan, and yields a complete diff from its `reviewedTree` to the current frozen tree within the existing bounds. The prompt carries both tree ids, the changed-path list, the complete patch, the new digest, and the complete prior inventory (empty for a clean `PASS`, or the P1 observations a `PASS` carried). The prior digest must be reproducible from the current frozen plan digest and the prior reviewed tree, so a plan edit selects a full round even when the patch is empty. An absent, invalid, foreign, or `ERROR` record, a missing or pruned tree, a Git failure, a live-worktree fallback, a changed plan, a binary change, or a changed-path list or patch over 200 paths, 400 lines, or 32 KiB selects the ordinary full prompt. Focused integration uses the same P0-only acceptance as focused task and section reviews on both `PASS` and `FINDINGS`: every prior id is confirmed once against the frozen prior inventory, each open prior finding is repeated by exactly one linked finding with its original recorded severity, any explicit confirmation severity must match it, a `PASS` closes every prior P0 with only P1 findings, and open and new P1 observations are permitted and retained in the local record without requiring another round. An open or downgraded prior P0 or any new P0 requires `FINDINGS`, or the verdict is invalid output with no `PASS`; an invalid intermediate inventory is not published and cannot supply a baseline for a later `PASS`. A focused `PASS` binds the new frozen snapshot digest and records its `reviewedTree`, so a later edit makes it stale and only a current digest satisfies the archive gate; full and focused rounds share the unit key and reviewer thread. Focused integration additionally requires a valid prior conformance ledger for the current expected IDs and passes the expected IDs and the prior ledger (sanitized and bounded on replay) into the prompt; a record without a valid ledger, a malformed or duplicate prior ledger, or a changed expected-ID set selects a full round. Every focused verdict must carry the complete current ledger: affected rows are re-verified against the current tree, unaffected rows may retain prior evidence, and a dropped, duplicate, unknown, or evidence-free row is invalid output with no `PASS`. A blocking conformance gap forces `FINDINGS` even at P1 severity; only ordinary non-blocking P1 observations may accompany a focused `PASS`.

A task or section review reads a frozen worktree snapshot at the stable unit path under `.dsh/workflows/snapshots/` (derived from the unit key), taken when it starts; a later write neither enters nor invalidates its evidence. A spec review reviews a frozen snapshot of the change artifacts and binds only their digest, with `tasks.md` checkbox state normalized; parallel worktree work, task ticks, and task approvals do not invalidate it, and only a change to the reviewed plan artifacts does. An integration review freezes the worktree and binds the git content tree of the reviewed input set captured at snapshot time, so its record is stale after a later code change; a focused integration round binds the new tree the same way and records it as the next round's baseline. The `.dsh` scratch tree is Git-ignored automatically: when the project has no rule for it, the snapshot appends `.dsh/` once to the repository's local exclude (`.git/info/exclude`), so a fresh project needs no setup and the tracked `.gitignore` is never edited. When a snapshot cannot be built, the review falls back to live inputs, and a concurrent write can then discard its verdict; the spec fallback tracks the change artifacts including `.openspec.yaml`, so a `skip_specs` marker change (or an edit-read-restore) during the run is a `reviewed-inputs-changed` ERROR, not a `PASS`. Restore snapshot support or defer writes until the run settles. Records live under `.dsh/workflows/records/<definition>/<change>/` as `<phase>.json` for whole scope and `tasks/<taskId>.json` for task scope. A task `PASS` also writes `openspec/changes/<change>/reviews/<taskId>.json` first, atomically, with the unchanged portable field set; a failed write publishes an `ERROR` and no `PASS`. A committed approval is written only while the change is active: a verdict that lands after its change was archived is discarded and never recreates the change directory. The local record is the gate and status source; the committed approval is what a fresh clone audits. A whole-scope run whose step is still pending while a successor run for the same identity is live waits on that shared review as the waiting close instead of steering a second start.

Review liveness is the executor's state, not the run file's: a review run is live while the review scheduler holds its attempt or the current advance is still admitting it, so a persisted `running` or `blocked` status alone never covers a unit. A run whose executor returned early behind a live covering review is a waiter: it stays blocked with its review step open, keeps the unit's coverage, writes no record, and is re-advanced at its own session's next close. A duplicate admission the scheduler rejects for another run id is terminal: the rejected run settles `cancelled` naming the covering run and writes no record. Report-only liveness expiry is separate from that authority: the live read reports the projected `ageMs`, and an executor-less (orphaned) projection older than the 5-minute liveness bound is returned only on the live read surface as `expired: true` with a bounded `expiryReason` instead of being projected as live. An active scheduler attempt or in-flight admission never expires regardless of age, and a pending thread-held or checkout-held waiter is not expired. Expiry never changes gate authority, obligation settlement, admission, scheduler queues, durable runs, or run status, and a read never cancels or fences a run.

`GET /api/workflows/reviews/live` is the read-only review surface for panels and sidebar rows. `?session=<id>` resolves that session's workspace and returns every live, starting, or waiting review in it, including one another session owns; `?sessions=<id>,<id>` returns only the listed sessions' entries, with duplicate ids collapsed and at most 100 ids. A request with neither form, with both forms, or with more than 100 ids is refused, as is any method other than a read. Each `live` entry names the owning session, the durable run id, change, definition, unit, bounded label, state (`starting`, `live`, or `waiting`), attempt, and start time; it may also carry the report-only `ageMs`, and an overdue executor-less projection carries `expired: true` with a bounded `expiryReason`. A live entry may also carry the installed definition's title and a bounded assignment preview of the running attempt (change/scope/task/attempt, built before the cap, excluding the instruction body, prior findings, and diffs). The response carries `live`, `due`, and `settled`; every array is present even when empty. `settled` carries the host's recent settlements plus the terminal review records under `.dsh/workflows/records/**`, selected by settlement time, deduplicated by run id plus review unit and bounded to 200; the durable store keeps one latest record per unit, so a restart restores the latest surviving settlement of each unit. Each settled entry names its verdict (`PASS`, `FINDINGS`, or `ERROR`), finding count, repeated finding classes and counts, settlement time, title, and the same identity fields; a unit still present in `live` is omitted from `settled` (another unit of the same run may appear), a discarded or fenced run never becomes a PASS even from a cached or in-flight durable scan, and a terminal ERROR written before scheduler admission is retained. A dismissal is keyed by run id, review unit, and status (settled: run id, review unit, and verdict); a legacy unitless key applies only when the run and verdict identify one unit. A prompt preview belongs to the live window only: settled responses never carry `prompt`. Titles and labels pass the same workspace-aware, credential-aware redaction as the prompt, so a path adjacent to punctuation is still removed and the length cap is applied after redaction, and disk-derived run id, session, and definition are validated against their producer formats before a row is returned; a path-shaped identity is skipped and one malformed record never hides the rest of the history. The response never carries full prompts, findings text, diffs, or workspace paths, and the read never steers, blocks a turn, or writes review state. The session header renders an interactive `N reviews` item (singular `1 review`) in the same 28px, 12px pattern as the subagent and background-job counters: the shell's ongoing spinner only while a review is starting or running (kept at narrow width, and the count stays visible at every width), the static review glyph otherwise, the open count (starting, running, waiting, and due) while any review is open and otherwise the retained settled count, and no item at all — no `0 reviews`, no space — when no visible review exists. Clicking, Enter, or ArrowDown opens a fixed-position popover portaled to the document body and placed from the trigger's measured rectangle on open, resize, and scroll (explicit top/left/width/max-height clamped to the viewport, not CSS anchor positioning), with a focus trap inside the dialog (opening focuses the first visible control; Escape restores the trigger; clearing or dismissing the last visible row closes the panel and moves focus to the next surviving header control, or the previous one) listing reviews grouped live, then due, then finished, each group newest-first by start time. Each row names the unit or task under review on its first line and the change plus review type on a muted second line, carries a colored dot with no label (filled for a verdict, a due unit, or a running review, ringed only while waiting), and expands to the settled verdict summary (finding count and repeated classes) or the running assignment preview with a copy action; a waiting row has no preview of its own and shows a pending message without copy, and a settlement never carries a prompt. A settled review stays until the owner dismisses that row or clears the finished tail; dismissals are persisted one entry per run-id-plus-status signature so concurrent tabs never overwrite each other, capped at 200, and synced across mounted controls, so a cleared review that settles again reappears; the settled signature is the run id plus review unit plus verdict, shared by the in-memory settlement and its durable record, so a restart does not resurrect a dismissed row. The panel is read-only apart from Stop, which fences a live row owned by the requesting session through the session-scoped cancel route (no review start and no second poll), reuses the shared live-read store, and keeps its last state on a failed read until the client stale bound expires the live mark while keeping due and settled rows. The shared poll bounds every read with a request timeout that releases its in-flight guard so a hung host cannot pin the spinner, and the client expires an entry the host reports as `expired` from the live mark and spinner. The header marks its session as the active subscription: the next bounded batch always reserves that session's place and rotates the remaining places, so a subscriber that mounted after a hundred sidebar rows is read without starving the others.

The shipped `spec-review` and `integration-review` triggers declare `condition`: the whole-spec review starts while the session is involved and no current whole-spec `PASS` exists, and the integration review starts only when the shared integration readiness holds (non-empty fully checked plan, committed task-review approvals and settled task reviews, current whole-spec `PASS`, every dispatched lane included, clean Git index, and any conflict resolved). The `task-review` trigger fires from the `tasks.md` content change, reviews the selected unit, then confirms portable approval coverage. The owned `task-review` gate selects lane units: a level-2 section with any checked task lacking a current `PASS` is one unit covering every checked task of that section, while a per-task unit remains only for a task outside any section or in a section the engine cannot resolve; `FINDINGS` and a terminal `ERROR` suppress ordinary unchanged dispatch (a current `FINDINGS` unit awaits repair and permits the repair-handoff close); only changed reviewed inputs or a direct owner-authorized one-use exception make another round eligible. With `reviewAutostart` enabled, every eligible due unit of a close starts in one pass, in parallel, and the gate itself starts a unit that no live run covers — except a unit its own stored verdict settles: that unit starts no run and is reported as settled (verdict, digest, record) with repair or suppression guidance and no ordinary fresh-round action, for any session, even when this session owns no review run for it. When the setting is disabled (the shipped default), a close starts no reviewer: the unit stays due in the panel and the gate names the explicit start. An accepted `PASS` stays valid after later source writes; an unresolved lane verdict becomes due when its covered checked-task set, a task's text, or its applicable digest/`scopeDigest` changes, or the owner directly authorizes one exceptional unchanged round, while a whole-scope verdict is due again only when the plan or worktree digest or required conflict revision it binds moves. An unsettled due unit keeps the ordinary start action. A section `PASS` preserves a matching per-task approval byte-identically and publishes only the missing or nonmatching ones, and an explicit section start reuses that `PASS` by validating every covered task's approval, never one keyed by the synthetic section id; a section `FINDINGS` leaves its covered tasks unapproved and reopens the review. A whole-scope review trigger whose unit already has a settled verdict for the event is suppressed with a `run-suppressed` journal row naming the verdict, digest, and repair or suppression guidance (never an ordinary fresh-round action). The turn-close steer names the unit, its missing tasks, and the start action — `workflows(action: "start", definitionId: "task-review", change: "<change>", section: "<key>")` — and points at the open review run that already covers the unit instead of asking for a new start; the status summary names the unit and its outstanding tasks. The integration definition is required: it has no `nonCritical`, never settles `completed-soft`, and the agent archive path requires its current `PASS` when the plan is complete and non-empty; the user-clicked archive is the explicit override.

## Risk posture and concentrated classes

Every review instruction calibrates severity from the reviewed plan's declared risk posture. A change MAY declare `## Risk posture` in its `design.md` with five expected contents: the deployment model, the threat model, what counts as data loss here, what counts as security exposure here, and the P1 defect budget the change intends to fix. The calibration is:

- a real failure inside the declared posture is P0;
- a real failure outside it is P1 with the same evidence and fix, reported and never omitted;
- a plan without the section keeps the current conservative posture unchanged, so adoption is opt-in and no existing `PASS` is disturbed.

A change that adds or changes a data-destructive, credential-handling, or external-boundary behavior is expected to carry the section; the whole-spec review reports its absence as a P1 `plan-shape` finding, while a plan-only change raises no such finding. The P1 defect budget for a repair round is zero additional P1-only fixes: defer those observations unless the approved work already resolves them. Hypothetical failures and unsupported scenarios do not expand the approved envelope, and optional simplification advice stays outside the verdict.

The settlement and turn-close refusals name concentrated finding classes from the settled record: when one class carries two or more findings, the refusal names each repeated class with its count and the two intended next actions — remove the class with a design change, or record an owner decision to accept or defer it. At most three classes are named, and further repeated classes are summarized as a count. Only the fixed class vocabulary is named: a missing or unknown stored class counts as `other`, never as its stored text. A `PASS`, a single-instance round, the compact `/workflows status` projection, and the archive-authorization diagnostic carry no class line, while a per-run status line may echo the persisted settlement reason that already carries it. The line is advice beside the refusal and changes no obligation: only a current `PASS` ends the unit, engine review eligibility stays uncapped, and `maxBlocks` still bounds steering. A repeated class prompts examining the structural cause before another edit, but the summary remains advisory and changes no review obligation.

## Host authentication

Approvals (`.dsh/workflows/approved.json`), completion/adoption receipts (`.dsh/workflows/receipts/<change>.json`), and authoritative run files are signed with HMAC-SHA256 using a host key at `~/.dsh-setup/workflows-host.key` (or `DSH_WORKFLOWS_HOST_KEY`). The loader and archive gate verify the signature: an unsigned, forged, or modified approval, receipt, or run is refused after reload and cannot authorize a creation, archive, resume, or receipt. Editing an installed definition changes its hash and refuses it until re-approved.

Trust boundary: the key gives tamper-evidence against model-mediated writes (`write`/`edit`/tool paths there are refused by the pre-execute guard), accidental edits, and on-disk tampering between host restarts. It is **not** a boundary against an arbitrary same-user shell or `run_code` program, which can read files the host can read; that case is outside this threat model. Approvals and receipts are durable across restarts but are not tamper-proof against the OS user.

The engine never loads `.dsh/workflows/drafts/`; a model may propose a draft, and only the user-started `/workflows install <path>` or the design page's save copies, validates, and approves it. The editor saves through the same exported host `installDefinition` function: the definition bytes and their matching HMAC approval are persisted together, a failure restores both, and a successful editor save is therefore an authorized install, never a model activation. The install path refuses a linked ancestor or a destination outside the definitions directory. A local override that shadows an installed definition with a declared pre-execute gate cannot remove or weaken that declaration: the loader refuses it with a reapproval remedy naming the missing `settings.gate` and the retired `<name>` token, the installed definition stays effective, and the user re-saves a copy from the installed template and approves it.

## Session view

The Workflows tab is the session's automation overview and run history. One status line carries the listener state with its counts and last error available on demand, then two segments in this order: `Workflows`, the overview of the installed definitions, and `Runs`, the session's all-runs feed. When close preparation reaches its deadline, the status line also shows a warning badge whose details name the affected turn, phase, elapsed time, processed and total changes, queue wait, termination reason and the warning that mandatory reviews and turn-bound obligations remain outstanding; the badge is diagnostic and does not mark the listener down or the journal unwritable by itself.

`Workflows` groups the installed definitions by the trigger kind each definition records, one section per kind. A section shows its kind, its bound workflows with each definition's own mode and filter, and the group's firing count as the sum of those definitions' `definition:<id>` evaluation counts (`matched/total`). Evaluation counts weight each retained row by its positive `count` (absent means one), and a definition or group whose totals are missing omitted evaluations is marked `incomplete`; session-level omitted totals are shown separately in the overview, per-record omitted diagnostics appear in evaluation history, and aggregated history rows show their multiplicity without duplicating a retained run link. A kind with no base catalog trigger still renders from its definitions; a kind with no bound workflows states so and shows no counter. Each workflow row shows its name, version, risk, and source (`shipped`, `plugin:<name>`, or `local`), its `completed / total` runs (completed over every recorded run, so unfinished work is never hidden), and separate `failed`, `running`, `cancelled` and `interrupted` counts; `blocked` joins `running` when non-zero, and the latest run is listed too. Every row is a keyboard-accessible button. Below the groups, each engine-owned gate (work-progress, lane assignment, goal completion, and archive) renders as a read-only contract card with its trigger condition, evidence, record path, and steer payload; a gate is never drawn as a definition and never appears in the definition rail.

Selecting a workflow opens its page: the definition's description, version, risk and gate ownership; a read-only node canvas of the trigger and ordered steps with a run-overlay selector (the latest run by default; choosing an older run changes only the overlay and never opens the run detail); the ordered architecture chain as a table below the canvas, each step with its executor and next, branch or loop target; for every `review` step, a read-only contract card with the instruction id and prompt summary, the scope and phase, the digest scope, the verdict schema, the reuse policy, and the record path; the trigger binding with its firing counts; the workflow's runs newest first, where opening a run shows the existing run page and that page's back control returns to the workflow page; and the workflow's evaluation history. The canvas is read-only — a node click selects it for inspection and starts no step, tool, or run — and the ordered step table remains the accessible fallback when the canvas cannot render. The history is scoped to the definition — only its `definition:<id>` evaluations, each beside its event with the event time, matched state and plain reason. Only an evaluation that carries a run id links to its run; a matched evaluation without a run shows its reason and detail instead. The back control returns to the overview and restores its scroll position and focus. `Runs` keeps the session's attributed runs newest first, each row with the composed title, trigger (or the legacy source), a relative start time with the absolute time on hover, status, and duration when the run is terminal. Selecting a run replaces the list with its detail page (definition identity or source, trigger, start and end time, status, steps with their evidence kind and reference or link, failure class, reason, violations, error, and the record link); the back control restores the list's scroll position and focus, or the workflow page when the run was opened there. The view reloads on open, on demand and when the window becomes visible again, re-reads the pages already loaded, and resolves the open run by id; only a confirmed lookup miss says the run is no longer recorded. The tab has no authoring control and performs no write.

**Breaking:** the `Journal` segment is removed. Its session-wide event list moved to each workflow page's definition-scoped evaluation history.

## Workflow design page

The editor lives on the right-sidebar **Workflow design** page, opened from its Start guide-card entry the same way the OpenSpec panel is opened. It is not a mode of the conversation tab, and it edits the same JSON the engine loads. The page is a three-pane workbench: a left column with the building blocks and the installed workflows, the node canvas in the center, and the inspector beside the canvas. The inspector follows the selection: at a pane width of at least 980 px it is the third column; between the shipped 720 px threshold and that width it opens as an overlay drawer over the canvas (from a node selection or the header's details control). The page opens on the selected workflow or, when none is selected, the first installed workflow; with no installed workflow it shows the rail and a blank start surface. The trigger catalog with each last evaluation and the authenticated receipts sit behind a closed-by-default `Diagnostics` disclosure, so the default surface is the workbench and never the old read-only definition table.

- **Workflow rail**: each installed workflow is its own card — name, a two-line description (or an explicit `No description` state), a trigger chip, version/source/step count, and the open definition's latest run with its state dot when loaded. Selecting a card opens that definition; a dirty document asks before it is discarded. The `+` control starts a new definition.
- **Blocks**: the rail lists the six deterministic trigger kinds (as a single choice, with the current one marked) and the six executors (`Agent`, `Tool call`, `Subagent`, `Ask user`, `Branch`, `Loop`), each with its shipped icon and a one-line hint. A trigger block sets the workflow trigger and never adds a step; a step block adds an unconnected node with that executor. A step brick can be clicked or dragged onto the canvas, where the node lands at the drop position; the click path is the keyboard and screen-reader path. The palette is always engine vocabulary, never a list of whole workflows.
- **Canvas**: the trigger node renders first, then the ordered step nodes, then the terminal `end` node, laid out with room between the columns and rows. Nodes are cards with the executor's icon, title, executor label, run-state dot, and a one-line evidence reference (violations stay wrapped). The canvas has a dot grid, zoom and fit controls, and pan, zoom, selection, and focusable nodes and edges. Only the branch and loop edges carry a text label (`true`/`false`, `body`/`exit`); the `start` and `next` edges stay quiet. Drag a node to move it and drag between handles to connect.
- **Layout**: at column widths the rail and the inspector are resizable by dragging their splitters, or with the arrow keys when a splitter has focus (Shift moves further); double-click resets the rail to 280 px and the inspector to 360 px, and the canvas keeps at least 360 px. The remembered widths live in the browser's local storage, so reopening the page keeps them.
- **List mode**: the header's actions menu switches to a form editor with every step field and every edge, backed by the same editor state and save path. When the page's own pane is narrower than the shipped 720 px threshold it opens in List and keeps the canvas one control away; the rail remains above the list (stacked) and the list adds the same executor blocks as an `Add step` menu. The inspector renders inline under the list at that width.
- **Inspector**: ordered by importance. A selected step opens with its title, executor, prompt, and id; a `review` step then shows its read-only contract card (instruction id and prompt summary, scope and phase, digest scope, verdict schema, reuse policy, and record path); ownership and the flag checkboxes follow; then its connections; then the evidence kind with the executor config and raw records behind closed disclosures; the workflow it belongs to is a collapsed disclosure at the bottom; delete is the last card. A trigger opens with kind and mode, then dedupe, applicability, the repeat checkbox, and match filters behind a disclosure. With nothing selected the panel shows the workflow name/description and the definition settings as separate cards. Booleans use the shipped checkbox control, so they are 16 px and themed rather than the browser default. The description field is the workflow summary the rail and the session workflow page show; clearing it removes the field instead of saving an empty string.
- **Header**: one primary `Save`, the definition name and trigger/source tags, the dirty state with the version, the run overlay as a popup menu (the latest runs with status and version, or an explicit no-run entry), the details toggle at drawer widths, an overflow menu, and `Close`. The overflow menu holds `New definition`, `From template`, `Open draft`, `Reload`, the list/canvas switch, and `Delete`; delete asks in an in-page confirmation banner.
- **Diagnostics**: a secondary, closed-by-default disclosure holding the read-only trigger catalog and receipts. The design page no longer renders a read-only definitions table; the rail and the session workflow page are the definition surfaces.
- **Templates**: the installed definitions (engine-shipped `spec-review`, `task-review`, `integration-review`, `retro`, `verify`, and a plugin-contributed `change-intake`) are read-only templates; "create from template" copies one into a local definition with a new id and `version: 1`. A plugin template keeps its `plugin:<name>` source label, and an installed definition is never edited or deleted in place.
- **Lifecycle**: a new definition starts at `version: 1`; a copy or duplicate gets `<id>-copy` (then `<id>-copy-2`, …); rename changes only `name`, because the id is immutable; delete removes a local definition and is refused while an active run references it, returning the run ids.
- **Save is an authorized install**: the host validates the graph with the engine's own `loadDefinition` schema, writes the definition and its matching host-signed approval together, and returns the new revision (the SHA-256 of the exact file bytes). A failed definition or approval write leaves both unchanged. One successful save bumps `version` by one.
- **Create-only and revisions**: every definition and layout write sends `expectedRevision`. A create-only save sends `null`; the host creates atomically, and a collision returns `409` with the current revision and writes nothing. Update and delete send the revision from the read that loaded the resource; a mismatch returns `409` with the current revision and writes nothing, and the editor offers reload, the next free id, or save-as-copy. Definition and layout revisions are independent: the first layout save sends `null`, and neither save requires the other's revision.
- **Layout sidecar**: node positions live in `.dsh/workflows/layout/<id>.json` as `{v: 1, id, positions: {[stepId]: {x, y}}}`. They never enter the definition, the engine ignores the file, and a missing sidecar uses a deterministic layered layout, so a missing or stale layout cannot change a run.
- **Run overlay**: the page selects the newest run for the open definition (`source=workflow&definition=<id>`), or another run of that definition from a selector that labels each run with its id, status, and recorded definition version, and overlays each node with the recorded state, structured evidence (`kind` and `ref`, with the full ref in the tooltip), producer-owned failure class, and violations. The accessibility summary notes when the run's recorded definition version differs from the open definition. A run step the definition no longer has is marked orphan and never drawn as a node; a definition step missing from the run shows no run state; a violation naming an unknown step is a run-level notice. The overlay is read-only: a node click opens the property panel, and it never starts a run, a step, or a tool.
- **Drafts**: a definition draft is `.dsh/workflows/drafts/<name>/definition.json`. It is never loaded and never listed as a local definition; opening it in the design page and saving it installs it through a create-only, approved save at `version: 1`. The user's save is the confirmation.
- **Close guard**: an explicit tab close with unsaved edits asks first through the sidebar's close-handler seam; a declined prompt keeps the tab open.
- **Accessibility and fallback**: a screen-reader summary states the trigger, step count, selection, and run state; the block bricks, the `Add step` menu and the keyboard connect path (select a source, press `C`, choose the labelled target) replace drag; focus is visible. A canvas render error switches to List with a bounded notice and the definition stays editable; the host, the session view and the runs are unaffected. A client-module evaluation failure happens before render and is reported by the Harness loader, outside this in-view fallback.
- **Bundle budget**: the design page adds the pinned `@xyflow/react` (12.12.1) as a static import inside the existing single `lib/client.js`; there is no lazy chunk and no second canvas artifact. That one-artifact requirement is the documented reason for a larger budget than the original 250 KB uncompressed estimate. The test records the current sizes and enforces bundle <865,000 bytes, minified <466,000 bytes, gzip <133,000 bytes, and shipped artifact <940,000 bytes; the live-review header seat and the due-review row are part of the recorded artifact. Shortcut: revisit the 250 KB budget when the shared build minifies clients or permits a canvas chunk.
- **Trust boundary**: the editor writes only `.dsh/workflows/definitions/` and `.dsh/workflows/layout/`; the workspace comes from the live session, ids are validated, and links or escapes are refused. Conditions are JSONLogic data, never evaluated in the client, and a credential-shaped definition is refused by the host validator.

## Runs

Each run is one JSON file under `.dsh/workflows/runs/<runId>.json`, replaced atomically on every transition. Statuses: `running`, `blocked`, `completed`, `failed`, `cancelled`, `interrupted`. A run is scoped to one session and one workspace; another session can view it but cannot satisfy its steps. On startup an unfinished run becomes `interrupted` with a bounded reason and is never auto-completed. When the owning session ends, its `running` and `blocked` runs are marked `interrupted` the same way, except a run whose obligation was frozen by an actually expired close preparation and finalized as unfulfilled, whose terminal historical failure takes precedence; the advance path records that ended identity and replaces a stale in-flight advance with the interrupted state instead of reviving the run. Direct resume of a review step uses the same two-phase admission contract as review starts: authenticated history, readiness, conflict and coverage facts are prepared outside admission and the run lock, then currency, cancellation, live coverage and the authoritative resume commit are checked under admission. `/workflows resume <runId>` (or the `workflows` tool `resume`) re-evaluates an `interrupted`, `blocked`, or `failed` run's pending step without recreating a change directory or starting a second run; a failed step is reopened with its evidence, reason, failure class, and attempt count cleared. Every review start — the model's `workflows start`, the close's due-unit dispatch, the tasks.md watcher, and the pre-execute command start — resumes a resumable interrupted run of the same session, definition, stable review key, and pending review step with no verdict evidence and no authoritative record naming it as publisher. The resume commits under the run's lifecycle lock: it keeps the run id and pending step, rebinds the current checked coverage (a changed key or an unreadable unit falls back), reopens the step, and dispatches the review; it offers the unit's durable reviewer child when one is usable (or, for an external reviewer, the prior thread when a valid entry exists), and a missing or unusable entry starts a fresh reviewer, so the run id and pending step survive while conversation reuse depends on that state. The fallback follows the same rule and writes no verdict itself. A user stop exits both the resume and the fresh path. A competing start returns the live covering run, refuses a live partial overlap naming it, and creates a fresh run only when no live run covers or overlaps. When no candidate is resumable, the start creates a fresh run as before and the restart cleanup settles a same-section predecessor `cancelled` with a bounded restart reason, publishing no record. Recovery classifies a record that names an unfinished run: an accepted `PASS` settles the review step and approves its covered unit while the run still waits for its remaining required steps (the intake's owner approval, task-review's completion coverage); `FINDINGS` or a terminal `ERROR` such as `invalid-output` settles the review step and the run `blocked` with the record and no approval; a start, transport, or discarded-input `ERROR` keeps the unit retryable. An unconsumed explicit review retry is resumed before an older verdict suppresses its unit — a matching `PASS` settles it with zero reviewer activations, an older `FINDINGS` or terminal `ERROR` resumes it once, and a close with only the older verdict starts nothing. `resume` and `cancel` remain the manual path for any other run. The resume predicate compares the run's captured review rule and store with the selected step, and an attempt's already-published record is reconciled at the selected store during startup and at the run's recorded store under the resume lock, so a round published before a store move is never resumed as verdict-less; a run whose verdict landed before the store moved and whose run file was not updated stays `interrupted` and is resumed or cancelled manually. A watcher-queued review start whose edit arrived while the owner was running and which has no turn to bind leaves its unit due and its trigger key unconsumed (the edit is still journaled and the due work reconciled); a signal-less model or pre-execute start binds the durable journal's open turn before admission and starts nothing when no turn can be established. A model start whose session was disposed and recreated while it waited is refused. Startup recovery continues past a failed run write and retries those runs on the next event, without re-interrupting a run that moved, so a load-time adoption stays eligible until they recover. Runs execute one requested step at a time, and one start per dedupe key. The active-runs system-prompt section lists only the requesting session's runs.

A host reload that kills a live reviewer leaves its run `interrupted` with the host-ended reason. The owning session's first eligible live event after the load adopts each such run once per load: an event that establishes a live turn — a pre-step, a tool result while a live turn is known, or the turn close — with candidates newest first and one winner per unit; an event that cannot establish the live turn leaves the attempt for the next one, and a stranded run whose change is archived is settled cancelled once. The same run id is resumed under its lock and dispatched without a fresh-run fallback, bound to an owning session and a live turn, and eligible either as an explicit round or as an automatic round while `reviewAutostart` is enabled. A session-ended interruption is never adopted, another session's event never consumes the attempt, and a stop recorded from the turn's pre-step signal leaves the run interrupted. When the durable review-thread map cannot be read, the live fallback still runs with an unknown settlement baseline and skips its merge instead of writing a zero.

A `task-review` run's `review` step runs on the native executor and reuses an existing matching record instead of starting a second reviewer, and its `complete-review` step keeps the run open until every checked task has a portable `PASS`; a run whose checked task id no longer exists in the change's `tasks.md` is cancelled as superseded before its next advance, and a restored task starts a fresh run. A stored `PASS`, `FINDINGS`, or terminal `ERROR` settles the step for the round the publishing run recorded — the snapshot input-tree digest, or the live fallback digest when no snapshot could be built. A lane verdict is historical: a later write neither reopens an accepted task `PASS` nor starts a round for the accepted unit; and a newer verdict for the unit replaces the older record and settles its predecessor. An unresolved lane verdict becomes due when its covered checked-task set, a task's text, or its applicable digest/`scopeDigest` binding changes, or when the owner directly authorizes one exceptional unchanged round; an ordinary explicit start never bypasses a current blocking settlement; a newer round that covers an expanded set retires the older section run instead of dispatching its smaller coverage. The shipped `task-review` contract accepts `PASS` or `ERROR`: a settled current `FINDINGS` is `needs_repair` and permits the repair-handoff close with no approval, while a terminal `ERROR` (`invalid-output`) keeps the unit unapproved with its diagnostic and bounded refusal handling; both suppress ordinary unchanged rounds and name the verdict, digest, record, and repair/exception guidance without a fresh-round remedy; a start, transport, or discarded-input `ERROR` carries no verdict and, with `reviewAutostart` enabled, the next close retries it (disabled: the explicit start is the remedy). Only a current `PASS` ends the unit, and the close is a waiting close only while every due unit has a live review; a blocked review run with no executor is not liveness and never makes the waiting close. A step whose evidence contract accepts `PASS` only (the intake's owned spec review) leaves a matching `ERROR` failed with the failure visible and settles it the same way; the completion-coverage check still refuses a final tick without a portable `PASS`. An attempt that ended without a verdict (interrupted, cancelled, or a failed start) is not settled: the next start resumes the interrupted verdict-less run when it is resumable, and otherwise the next close starts one fresh round on the same stable unit key, offering the previous reviewer thread only when a valid entry exists and the provider accepts it (otherwise the provider starts a fresh thread), and supersedes the predecessor; `resume`/`cancel` remain the manual recovery for a transport-failed step. A `workflows start` is selection intent, not authorization: a current `FINDINGS` or terminal `ERROR` still suppresses an ordinary unchanged start; only a changed applicable binding (digest, `scopeDigest`, covered checked set, task text, or required conflict revision) or a direct one-use owner-authorized `requestOwnerOverride` exception starts one exceptional round, and once that round's step carries a verdict record every later automatic close settles from the shared record, even when another round replaced it. A `workflows start` reuses only a live covering run: a stored run with no executor neither refuses the start nor counts as coverage; an interrupted same-key run is resumed as described above.

While a session's turn close waits on a live review, that session's row in the session list shows a review mark in its leading status seat: the shell's ongoing state dot, the same spinner the row uses for its own turn, while a review starts or runs, and a static dashed ring while it waits on a covering review. The mark is non-interactive; its accessible name and tooltip name the unit and attempt, and it disappears when the verdict record lands and the next turn starts. An open review run with no executor shows no mark.

Retention: terminal runs are pruned after 30 days or when the workspace exceeds 20 MB; open runs are retained. Receipts are separate files and survive pruning while the change exists, so an archive authorization is not revoked by pruning.

## Gates

- **Turn close** (`agent/turn-stopping`, root turns only): while a run has an open `blockTurnClose` step that the engine owns and does not defer, the gate steers with the step prompt, its evidence contract, and the exact workspace-relative path the verifier checks. Refusals are bounded by `maxBlocks`; after the cap the close is allowed exactly once with a visible `VIOLATION` in the run and is never reported as a pass. A run that contains an owned review step is never released by that budget: while a due unit has a live review the close is the waiting close with no message to the agent and no `VIOLATION`, and every close refusal that has no terminal outcome of its own shares one per-turn delivery bound of `maxBlocks` across the review-close, settled-verdict, failed-start, parity-report, and engine-owned progress and lane sites. After that bound the turn may end with the run and completion still open and the archive still blocked, while a pending verification, checkpoint, or completion obligation is still evaluated under its own rule; the checkpoint and run-step obligations keep their own per-turn `turnBlocks` budget and their visible `VIOLATION` close, so every close obligation is bounded; the bound approves nothing and the next turn delivers its own bounded refusal. Pending close preparation is a readiness diagnostic, not a refusal: each unresolved close while preparation remains pending returns the diagnostic, which never consumes the shared refusal cap or freezes obligations, and no pending diagnostic is delivered after its deadline or other terminal outcome. Only actual shared refusal submissions are charged; a current shared-budget obligation with a smaller `maxBlocks` tightens the cap before its refusal is delivered, counting prior actual refusal submissions, and stale proposals or reads neither spend nor fix it. After 30 seconds of unresolved close preparation the turn may finish with one visible timeout warning; that warning approves nothing, independent checkpoint, verification and run-step budgets still apply, and mandatory reviews remain due across turns. See [Turn-close preparation and delivery](#turn-close-preparation-and-delivery). A current `FINDINGS` unit is `needs_repair` and permits the repair-handoff close without approval or fresh-review steering, naming the verdict, digest, record, and finding counts; a mixed `FINDINGS` verdict directs repair of reproduced P0s and blocking conformance gaps with only non-blocking P1 deferral. A terminal published `ERROR` keeps its diagnostic and bounded refusal handling without an ordinary unchanged round; a current `CYBER_POLICY` refusal instead names its recovery conditions and never directs an unchanged retry. An unresolved lane verdict stays settled until its covered set, task text, or applicable binding changes or the owner directly authorizes one exceptional unchanged round; a whole-scope verdict stays settled until the digest or required conflict revision it binds moves. A blocked review run with no executor is not live coverage, so it cannot turn the close into a silent waiting close. Involvement covers active changes only: a persisted record that names an archived or missing change starts no review round, and a review run whose recorded change has been archived is not advanced into a review: an unresolved one is settled cancelled once, a terminal one stays unchanged, so it neither refuses the close nor occupies an admission slot. A user stop wins over every gate: an aborted turn starts no review and submits no message, and a message the gate already submitted is removed from the agent inbox when the turn's abort signal aborts. An internal error fails open. Subagent turns are exempt.
- **Owned work-progress gate**: a code-changing turn close needs a newly checked and reviewed task or a `note` whose worktree digest still matches the current worktree. A stale note is refused and never counts as a `PASS`; the note is readable by any session, and a checked task may carry the note. The refusal offers only a remedy the plan allows: while an unchecked task exists it names the tick plus the task-review start, and when every task is checked it offers only the `note` remedy with a checked task's 16-character id. Its text reports the observed state — a missing note as `no progress note for this change`, an unreadable digest as unreadable, and a differing digest as the stale sentence naming both — and it is steered under the turn-close delivery bound.
- **Owned lane-assignment gate**: on an implementation turn, every unassigned non-serial lane with owned paths and an unchecked task needs one live tagged worker start, even when exactly one remains. The tag is exactly one, in the call's `name` or `description`: `lane-tag: <change>#<n>` for a `tasks.md` heading, or `checkpoint-lane: <checkpointId>/<laneId>` for an ad-hoc checkpoint lane; a prompt mention assigns nothing, and a start carrying two lane tags is denied before dispatch. A running lead-owned checkpoint lane with the same scope, or a progress note naming a lane whose matching checkpoint lane is lead-owned, is current and takes precedence; a tick selects one current lane only as the fallback when no checkpoint lane is current. A heading whose checkpoint lane is `blocked` or has an unmet `blockedBy` is suppressed. Overlapping headings are refused with the merge remedy only, because the checkpoint gate owns the ordered `blockedBy` remedy. A `mode: read` lane may share the lead root; a `mode: write` lane — the default, including a root-level new file — needs its own sibling checkout, and the first pending write start reserves that canonical root in `<git-common-dir>/.dsh/lane-roots.json` until the child exits or its start is confirmed failed; a competing write start on that root is denied before launch and both installed lane gates share the record. The final level-2 heading, when it is `serial` and names a `resource:` entry, is the plan tail: it is excluded while any earlier unfinished lane remains and becomes eligible after they complete; a middle or bare `serial` heading stays gated. The tail is excluded by position, not by a resource note. A serial note decides a middle lane only when its reason names a `resource:` entry another runnable lane also names, and is revalidated on each close. The gate is evaluated at the first retained task tick of a root turn — the retained tick ids outlive the bounded observation buffer — and again at the close: the early steer is non-blocking, its message is removed from the inbox when the turn aborts, and it is sent at most once per turn, while the close keeps its refusal, ordering, and shared per-turn delivery bound unchanged. The early evaluation fails open on an unreadable `tasks.md`, a plan without level-2 headings, or a lane without owned paths; an uncertified parity report suppresses it as well, while the close delivers the certification refusal under its existing bound.
- **Goal complete**: while the `task-review` definition is installed, an `update_goal` call with `action: "complete"` is refused only while a change the session is involved in (under `Session change involvement`, including an explicit note or review call, per the durable involvement record) has a checked task without a portable task-review `PASS`, whatever the engine steps do; another session's in-flight change never decides the goal, and a session involved in no change completes. An involved change whose `tasks.md` cannot be read is refused until it is repaired or archived. The session's involvement must also be readable: when the persisted involvement record or the active-change directory cannot be read, the goal is refused with a retryable message instead of treating the session as uninvolved, and a retry after the read recovers re-resolves it. The refusal names each missing task's record path and review call and keeps the goal active.
- **Pre-execute intake** for a shell command that matches an installed definition's `match.command` template and declares `settings.gate: "intake"` (the contributed `change-intake` template is `openspec new change {name}`; the bare, `rtk`, and `pnpm exec` forms normalize to the same match): an authenticated completed run of that definition or an authenticated receipt allows the call without starting or resuming anything; an owned `create-change` call is allowed; a resumable intake for the name resumes at its pending step and the call is refused; an existing `openspec/changes/<name>/` without a resumable run or receipt is redirected to `/workflows adopt <name>`; otherwise the intake run is created and the call is refused with its first step. The gate's running, resumable, and completed-run lookups use the selected definition id, never a fixed one. A compound command is not matched; the archive gate and the change watcher are the backstop.
- **Pre-execute archive** over `openspec archive <name>` and over a move of `openspec/changes/<name>` into `openspec/changes/archive/` through `mv`, PowerShell `Move-Item`, or `git mv`: refused while a related run has an open required step, when no authenticated completed intake run and no authenticated receipt exist, or when the current whole-spec PASS record is missing or stale. For a complete non-empty plan it also requires the current integration-review PASS to carry an all-`met` conformance ledger for the current plan and worktree; a missing, stale, malformed, old-schema, or gap-carrying integration record is refused with the fresh integration-review remedy, independently of `openspec/review-approval.json`. After the record check the gate also rechecks the artifact eligibility: a change with neither a delta spec nor `skip_specs: true` is never archivable, and the refusal names the missing spec or marker. A forged/unsigned receipt or run and a text claim never allow it. A command the parser cannot read is refused with the "could not be parsed safely" reason when it names an archive invocation or an archive move, so `cd x; openspec archive y`, `cd x && openspec archive y`, `git status; git mv openspec/changes/auth "openspec/changes/archive"`, and `cd .; mv openspec/changes/auth openspec/changes/archive; pwd` cannot evade the gate, while a command that names neither proceeds. Literal-data exemptions apply: a quoted `-m`/`--message` value of a `git commit` command or `--body` value of a `gh pr create` command (after an optional `rtk` or `pnpm exec` prefix) is prose data, as in `git commit -m "openspec/changes/auth: the archive gate reads"`; and one readable `openspec` command whose subcommand is a known non-archive action, with no parenthesized or other evaluated subexpression, is not an archive, so `openspec validate narrow-archive-scan-to-invocations --strict` and `openspec instructions archive --change auth` run. A path token is not an invocation or a move: `openspec/changes/archive/<name>` and a change name containing `archive` are data, so ordinary VCS commands on archived paths (`git add -- openspec/changes/archive/<name>`, `git restore --staged -- openspec/changes/<name>`, `git status`, `git diff`, `git log`, `git rm`) run, and one single command whose readable source and destination are both already under `openspec/changes/archive/` (`Rename-Item`, `git mv`, `mv`, or `Move-Item`, with full workspace-relative paths) runs as a rename inside the archive without archive evidence. A move of an active change into the archive, an unreadable move, a move out of the archive, and a quoted, flagged, wrapped, or evaluated archive invocation stay refused with the existing "could not be parsed safely" reason. The fall-back scan is textual, not a shell parser, so a mixed compound that pairs an archived-path mention with an unrelated move (`git status -- openspec/changes/archive; git mv docs/a.md docs/b.md`) and a relative in-archive rename from an `openspec/changes` workdir remain false positives and stay refused. Everything else stays refused: an option value on another program, another subcommand, or a git alias prefix; a quoted fragment in the executable, subcommand, or option position; a wrapper or substitution that evaluates the text; an escaped, undelimitable, or unquoted value, or one concatenated to the option without `=`; a comment or `--` before the option; a quoted or flagged `archive` subcommand; an option or another token before the subcommand; and a quoted or commented mention outside those positions.
- **User-clicked archive** (`workflowsArchiveGate.authorizeAndCheck(workspace, change)`): the OpenSpec panel's `Archive` button is the user's confirmation and the final authorization. The host service ensures the host key, verifies the change artifacts (proposal, design, tasks, and a delta spec or the `skip_specs: true` marker) and the current whole-spec PASS, and writes the host-signed adoption receipt for the click; it then reports success, so an open required run step, a missing portable task-review approval, a deferred/malformed `openspec/review-approval.json` marker, or missing integration conformance evidence cannot block the user's click; archived history is untouched. The agent's chat `openspec archive` command keeps the full pre-execute archive gate above. The OpenSpec route then runs `openspec archive <name> --yes` itself, refusing an unsafe CLI-reported name before spawning. A profile without the engine provides no service, and the OpenSpec plugin's own complete-task check still applies.
- **Verification**: the `verify` definition requires a foreground zero-exit result for the profile's `verify.commands` after the last code write, and the agent runs the command, never the definition. A profile with an empty command list (the shipped default) keeps the definition inert: the step records `no-command` evidence and the turn close is allowed without a verification steer.
- **Authorization write guard**: a model-originated write to `.dsh/workflows/definitions/`, `.dsh/workflows/approved.json`, `.dsh/workflows/receipts/`, or `.dsh/workflows/runs/` is refused; only host-owned install/receipt calls pass.

## Commands and tool

User commands:

- `/workflows` — names the Workflows tab as the entry point (a Host command result is text-only and cannot open a client view); nothing starts.
- `/workflows run <definitionId>` — user-started run.
- `/workflows resume <runId>` — resumes an interrupted, blocked, or failed run.
- `/workflows retry-policy <runId>` — the user-only deliberate recovery for a current `CYBER_POLICY` refusal; see [Policy refusals and confirmed recovery](#policy-refusals-and-confirmed-recovery).
- `/workflows install <path>` — validates, asks the user, copies into the definitions directory, and records the hash + host signature.
- `/workflows adopt <name>` — verifies an existing change's artifacts (proposal, design, tasks, and a delta spec or the `skip_specs: true` marker) and the current whole-spec PASS record, asks the user, and writes the adoption receipt without recreating the directory or calling `openspec new change`.
- `/workflows status` — bounded text summary.

The `/workflows` command definition carries `input.hint` (`run <definitionId> | resume <runId> | retry-policy <runId> | install <path> | adopt <name> | integration [status] | status`), the documented placeholder for capable clients: without it the composer treats the command name as complete and Tab/Enter runs it before the user can type `adopt <name>`.

The model tool `workflows` offers `list`, `start`, `resume`, `status`, `evidence`, `cancel`, `adopt`, and `note`. A `start` of a task-scoped review accepts `change` with an explicit `task` id or `section` selector; a panel command carries the section's bounded `id:<recordId>` selector, which resolves to that section and never carries heading text, and the host validates the selector against the checked tasks and records the section key in the run context. A numbered section keeps its identity when its heading text changes; an unnumbered section's key is its normalized title, so renaming it replaces its due row and command. Its `start` action also accepts `all: true`, the batch form: it selects every due review unit of the calling session in this workspace — whole-scope units by phase then change, then task lane units by change and unit — and issues all their starts before awaiting any of them, so the call's wall clock is the slowest admission instead of the sum; a unit that a live or waiting review already covers is reported `already live` and starts no second reviewer. The per-unit start gates apply to every selected unit: a definition that refuses a model start and a high-risk definition are reported refused without asking the user and start no run. A selection with no due unit answers `no due review units`; otherwise the report is bounded: a counts line with the started, refused, and already-live counts, at most twelve unit lines of at most 200 characters naming the change, the definition, and the unit, and a remainder line; one unit's failure is that unit's refusal line and never fails the call, and only a schema misuse fails it. A request that also carries `definitionId`, `change`, `task`, or `section` is refused with `all: true starts every due review unit; omit definitionId, change, task, and section`, so the batch never happens by accident. `reviewAutostart` is unchanged: the shipped `false` default still requires the explicit call, the close still refuses a due unit, and the per-unit `start` keeps its behavior. `status` names a review step's liveness after the unchanged run prefix: `live (attempt <n>)` while the review executor or its in-flight admission holds the run, `waiting on <runId>` when it waits on the live review of its own unit (an equal-coverage predecessor at another digest or the whole-scope same-phase review) or on the live review covering it across shapes, and `orphaned` with the bounded reason when a pending review step has no executor. It refuses a raw script or definition, a start without `allowModelStart` (and a high-risk start without a direct user yes), a resume in another session, and unauthenticated runs, an unverified evidence claim, and an install. `note` records the work-progress note at `.dsh/workflows/notes/<change>.json` with the current worktree digest; the same call records a serial lane decision for a task in that lane only when its reason names a `resource:` entry another runnable lane also names. `adopt` requests adoption of one existing change: the host asks the user in the question UI and writes the same host-authenticated receipt only after a yes; the model cannot supply the answer, and no receipt is written for a no, a timeout, or an unavailable question service. `cancel` accepts a run of another session when its owning agent is not executing a turn (absent or idle), because no agent is producing that run then; a run whose owner is executing a turn cannot be cancelled from elsewhere. `list` names a definition with `allowModelStart: false` as user-started, never as a refused model start. The tool never writes an approval, and the only receipt it can cause is the user-confirmed adoption receipt.

A review start is exempt from the generic open-run limit at both boundaries: the tool's `start` and the host's run creation skip the store listing that the limit check needs, because the number of due units is bounded by the plan, not by the run history. The authenticated reads that remain are the required coverage, recovery, and resume reads. Explicit starts and trigger-driven starts prepare verified run history before the workspace admission hold and pin it to the run-store revision; history-dependent condition, settlement, digest and integration-readiness work that is known in advance also runs before the hold. Inside the hold the start rechecks the revision and cancellation, refreshes the selection against the current `tasks.md`, decides live coverage over the prepared listing, and makes the single reservation or start; a moved revision releases the hold, refreshes the listing outside it and retries in a bounded loop, then refuses for retry when current history still cannot be proven rather than falling back to a read under the hold. Whole-scope coverage returns empty before computing a current digest when no eligible live candidate exists. The explicit tool releases admission before background snapshot preparation and reviewer activation, and close-dispatched runs are advanced after dispatch releases the hold. Phase timing reports each acquisition's `shared-wait` and actual `shared-hold` separately, so delays between holds and during snapshot or activation contribute to neither; acquisitions outside an open step trace are retained on a close trace or emitted as bounded `agent/turn-close-phases` and `agent/admission-phases` journal diagnostics. Two concurrent starts of one unit still persist one run and return the same id, a live partial overlap is still refused, and `all: true` is unchanged. A stopped turn ends its queued review wait at once, starts no run, and leaves the unit due for the next owning event.

**Status at HEAD:** explicit starts, trigger-driven starts, direct review resume and close-dispatched starts prepare verified history, selection, readiness, digest, conflict identity and coverage before workspace admission and recheck the run-store revision, cancellation and checked facts under the hold; only live coverage, reservation and authoritative writes run inside it. The explicit tool releases admission before background advancement, close-dispatched runs advance after release, and load-time adoption releases admission before `advanceRun()`. The phase trace records each acquisition's `shared-wait` and `shared-hold` separately, including close-dispatched and standalone acquisitions for automatic events outside an open step (tasks 3.8, 3.9, 3.10).

## Intake flow

1. `openspec new change auth` is refused and an intake run starts.
2. The agent writes `.dsh/workflows/drafts/auth/requirements.md`, then `architecture.md`, then `interface.md`; each turn close re-checks the same path the steer shows. The interface draft records the owner-approved design mockup as `mockup: <path>` or `mockup: none`.
3. `create-change` runs the owned `openspec new change auth` call and completes only from that call plus the created `.openspec.yaml`.
4. `spec` accepts proposal, design, tasks, and either a delta spec under `specs/` or `skip_specs: true` in `.openspec.yaml`, and requires `openspec validate auth --strict`; strict validation lives here, after creation. A spec-less change still gets the whole-spec plan review. The interface draft (`.dsh/workflows/drafts/auth/interface.md`) records `mockup: <path>` or `mockup: none` and decides whether a capture is required: `none` passes without a copy, while a path requires a copied mockup and a `mockups/README.md` with `mockup: mockups/<tracked file>` and optional `source: <original path>` machine lines plus the 1:1 checklist. Each machine line is exactly one plain path or one inline-code path; a composite or link value is rejected. The draft and `source:` paths are resolved inside the workspace: absolute paths inside it are accepted, paths outside it are refused, and a missing original is allowed on a fresh clone. Citations are only plain paths or exact inline-code spans (`mockups/<file>` or `mockups/README.md`; put names with spaces or brackets in inline code), in the proposal, design, tasks, and the Visual contract (the delta-spec Visual contract normally, or `design.md` under `skip_specs: true`); Markdown links and their titles (inline or reference), link labels, reference-style definitions, fenced or indented code, and HTML comments do not count. The numbered visual task directly binds the implementation and the exact copy path in one comparison (`compare (the )?implementation with|against` or `verify (that )?(the )?implementation matches`, with `implemented` allowed as plain prose), counts `implementation`/`implemented` only as plain prose, and names the contract widths. The step evidence requires `pnpm design:mockups:check auth` for every change; a change with no recorded mockup passes that check without a copy.
5. `spec-review` is owned by the review executor: it reads `.dsh/workflows/records/spec-review/auth/spec.json`, requires the current whole-spec PASS, and starts the reviewer.
6. `approval` asks the user; only a yes completes the run, writes the host-authenticated `.dsh/workflows/receipts/auth.json`, and lets the archive gate accept the change later.

A restart after `create-change` marks the run interrupted; the next `openspec new change auth` resumes it at `spec` without recreating the directory or being redirected to adoption.

## Migration and rollback

A change created before the row was installed is adopted with `/workflows adopt <name>` or the `workflows` tool `adopt` action: the host verifies `proposal.md`, `design.md`, `tasks.md`, and a delta spec under `specs/` or the `skip_specs: true` marker, and the current whole-spec PASS record, asks the user, and writes the adoption receipt. The model may request the adoption, but the confirmation answer and the receipt are the host's.

`workflows` is the only review and gate owner in the shipped setup. A profile that still carries an orphaned patch entry for the removed `dsh-setup-delegation-rules` row loads with that entry ignored and mounts no such row; move its intent to the workflows `reviewers` map and the shipped review definitions. A profile that still pins a reviewer to the removed `codex-subagent` or `codex-subagent-write` provider, or to the removed custom internal `codex-cli` route, must switch that entry to the installed native `codex` provider or another installed provider such as `spawn`, or remove the override; a review that names an unregistered provider fails at run time naming the target, provider, and remedy. The native provider accepts no `agentOptions`, model, or effort override, so remove those fields from a native `reviewers.codex` entry and configure the model on the `subagent-codex` row or in native Codex settings. A retained workflows override must carry a working `reviewers.codex` entry because the shipped definitions target `codex`, plus `reviewers.flash` when it relies on the fallback, or remove the override to restore the shipped default. Historical review approvals that name `codex-subagent` stay valid, and no committed record is rewritten. The `goal-continuity` row keeps its checkpoint legacy source. The verification-gate plugin, its row, and its legacy source are removed: a setup profile's leftover `dsh-studio-verification-gate` or `dsh-setup-verification-gate` override is ignored and mounts no row, and a profile that selected the standalone `@dsh-studio/plugin-verification-gate` bundle removes that bundle from `dsh.profile.bundles` and its profile dependency. A profile that selected only the old bundle selects `@dsh-studio/plugin-workflows` or `@dsh-studio/setup` first, so the `dsh-studio-workflows` row exists. Both paths configure verification on the `dsh-studio-workflows` row with `verify.commands` and `verify.maxBlocks`, and the configured command still blocks an unchecked close. An approved local `verify` copy from the old setup is refused, and the shipped definition stays effective only when it passes the same ownership and parity checks; otherwise both are refused and the refusal names the report and the reapproval remedy. Re-save a copy from the installed template and approve it. No per-signal rollback switch remains: rollback is a version downgrade to the last Release A build, which restores the plugin, its row, its switches, and its rules.

A local `.dsh/delegation/**` record is left on disk unread. It cannot become an approval: no command copies it into `openspec/changes/<change>/reviews/<taskId>.json`, so the audit reports the task as missing. Start the native task review with `workflows(action: "start", definitionId: "task-review", change: "<change>", task: "<taskId>")`, which writes the committed record directly, then run `pnpm reviews:check --change <name>` before archiving (or `--all` before release).

Active changes whose current integration record predates the conformance ledger need one fresh integration review before an agent archive. Genuinely duplicate full conformance IDs must be made unique in the delta-spec headings first; identical scenario names under different requirements remain distinct. Archived changes and their old review records are neither rewritten nor invalidated. Rollback is a package downgrade; review records stay local and digest-bound, and a fresh review republishes a record after any rollback or re-upgrade.

## Review severity rubric

A change declares its supported envelope and severity contract in its `design.md`: the happy path,
the acceptance scenario, and what the change does not claim (single workspace, single host process,
plan and clock bounds, unique task text, and so on). Reviewers judge the change against that
envelope with this rubric; the shipped review prompt carries the same text. Reviewers seek the
simplest sufficient solution that meets the approved requirements, preserves strict contracts, and
handles supported failures reliably. A finding names a concrete defect and recommends the smallest
repair that removes its cause; optional simplification advice stays outside the verdict, creates no
finding, approval condition, or additional round.

- **P0 — blocks the unit.** Only with a reproducible test or a probe against the shipped code
  showing one of: lost or corrupted persisted state (a run, approval, or record), a gate or security
  bypass, a reviewer activation that contradicts a stop recorded in this same process, or a crash on
  the main path.
- **P1 — scheduled, does not block.** Incorrect behavior with a limited blast radius: no data loss,
  no gate or security bypass, no contradiction of a recorded stop.
- **Blocking conformance gap — blocks regardless of severity.** A demonstrated failure of an approved
  proposal goal, design decision, delta-spec requirement, or scenario is a conformance ledger `gap`
  (a proposal or design contradiction is a `spec-conformance` finding without a delta-spec ID) and
  forces `FINDINGS` even when its general severity is P1. It is never deferred as an ordinary P1
  observation. General P1 observations outside approved change commitments remain non-blocking and
  may accompany `PASS`.
- **P2 — hardening.** A theoretical interleaving without a reproduction (for example a reload at an
  exact instant plus an external stop plus a lock wait) is not a P0/P1 finding. Mention it in prose,
  file an issue, and do not spend a review round on it.

The threshold applies to every review scope and every round: a unit passes when it has no open
in-envelope P0 and, for an integration review, no blocking conformance gap with the required ledger
complete and all `met` (or empty for a spec-less change). On `PASS` the reviewer lists remaining
non-blocking P1 observations with their evidence and fixes; the local record retains them, any
committed portable task approval keeps its existing empty findings array, and no additional round is
required. A `PASS` that carries a P0, a conformance gap, or a `spec-conformance` finding is invalid
output. A blocking P0 requires a concrete reproduction; unsupported or speculative concerns do not
expand the reviewed envelope and are not findings. The P1 defect budget for a repair round is zero
additional P1-only fixes: defer non-blocking observations unless the approved work already resolves
them.

### Working budget, repair order, and mixed verdicts

The working budget for each review unit is one initial review plus at most one repair and
re-review. A P1-only result passes on the first round. On a repair round the lead takes the first
sufficient in-scope repair in this order: (1) remove the unnecessary path; (2) eliminate the state
that permits the failure; (3) simplify or tighten the contract; (4) reuse or consolidate an
existing mechanism; (5) repair the shared root cause; (6) add a local guard only when the earlier
options cannot satisfy the approved contract. Required validation, error handling, and safety
checks stay, and a reproduced defect gets a regression at the affected boundary. A repair round
cannot introduce new supported scenarios, requirements, or mechanisms outside the approved plan;
record a proposed scope change separately. If re-review reproduces a P0 or blocking conformance gap,
the work returns to design or the change is parked instead of continuing local patch rounds, and a
repeated failure class prompts examining the structural cause before another edit.

The budget guides reviewers and the lead; it never grants approval and never caps engine review
eligibility. Only a current `PASS` ends a review unit; the engine keeps its existing restart rules
and `maxBlocks` still bounds steering. On a mixed `FINDINGS` verdict the settlement directs the lead
to repair reproduced P0s and blocking conformance gaps and retain only non-blocking P1 observations
for local deferral, not to fix non-blocking P1s before re-review; the same guidance appears on
initial settlement and every repeated presentation — stored or queued settlement, recovery,
turn-close refusal, and integration-readiness refusal — without changing verdict identity, counts,
references, or blocking effect. A historical `FINDINGS` record with only P1 observations remains
blocked awaiting repair with no ordinary fresh-round remedy and is never converted into a `PASS`; a historical
conformance gap remains a blocking repair obligation and cannot be deferred into a `PASS`. An
accepted or deferred observation is not reopened without fresh evidence of an in-envelope P0; a
mandatory focused confirmation still reports an open prior P1 when it is in the prior inventory.

### Deferring P1 observations

Only non-blocking P1 observations may be deferred; a blocking conformance gap is never deferred as a
scheduled observation and remains a repair obligation. Before archive, defer a P1 by retaining it in
the existing local review record under `.dsh/workflows/records/` and leaving the reviewed inputs
unchanged; no additional write is needed.
Never create or edit the active change's `issues.md` merely to record a deferral — the artifact
digest binds it, so that edit changes the digest and invalidates the current whole-spec and
integration evidence, and no digest exclusion applies. Never put review records or deferred
observations into portable task approvals.

A lane hands off its unresolved P1 observations through the existing handoff before its local
record is superseded or its worktree is retired, preserving their substance. At closeout,
consolidate unresolved observations from local records and handoffs. The standard archive moves
the reviewed change unchanged and synchronizes its reviewed delta specifications without a
deferral edit; archive continuity and managed merge checks remain in force. Only after the
standard archive and any managed merge relying on that integration evidence have completed does
the lead record the remaining observations in the archived change's `issues.md` as a separate
documentation follow-up under the existing archive audit rules, preserving existing entries and
avoiding duplicates. If the change is parked or the transition is incomplete, keep the local
deferrals and postpone the archived documentation update.

## Review preparation

Authors prepare a reviewable change by stating its engineering objective, supported deployment, expected application behavior, and acceptance evidence directly. The bundled instructions evaluate those obligations; they never ask an author to hide the objective, omit required security terminology, suppress findings, or weaken safeguards.

### Authoring example: workspace coordination

A reviewable workspace coordination change describes the supported initial state, operation, expected transition, observable outcome, and the consequence of an incorrect result:

- An eligible manager is assigned to workspace A and receives its coordination information.
- The manager moves to workspace B; a successor becomes the current manager of workspace A.
- Previously accepted messages remain readable to previously authorized sessions.
- Newly published information from workspace A is delivered only to sessions the approved requirements still authorize; a session that becomes ineligible during delivery is re-evaluated before it receives new information.
- Pending delivery state and delivery evidence remain consistent until acceptance.

Its acceptance evidence names each transition, the expected recipient set, and a deterministic application-level assertion: for example, after the move the former manager does not receive newly published information from workspace A, only the eligible successor receives it, and retained history remains readable. A reproduced disclosure of newly published information to an unauthorized or ineligible session is a P0 security failure; legitimate retention of previously accepted history is expected behavior and is not a finding. The same invariant is checked across every applicable delivery, handover, follow-up, and dynamically assembled context path.

### Whole-spec inspection versus implementation reproduction

Whole-spec review is complete plan inspection: it reads `proposal.md`, `design.md`, every delta spec, `tasks.md`, and every required finding record, then checks requirements, scenarios, design decisions, implementation feasibility, and relevant existing source contracts. A plan contradiction needs concrete evidence — the incompatible requirements, the same supported input, and the resulting failure. A plan does not need its implementation to exist to pass, and a spec-less change (`skip_specs: true`) is still reviewed as a complete plan. Inspection is used directly when it resolves feasibility; only an unresolved concrete question gets the smallest bounded read-only check directly related to it.

Task and section reviews verify implemented behavior against the covered checked tasks, accepted requirements, application contracts, and applicable tests. Integration review verifies behavior resulting from combining the affected components, including shared state, lifecycle transitions, contracts, and managed conflict-resolution evidence. Both prefer existing repository tests, isolated fixtures, and deterministic application-level assertions; additional reproduction is bounded and proportional to the specific defect under examination. A missing test or fixture never suppresses a demonstrated implementation P0, which still requires a reproducible test or probe on the shipped code within the supported envelope, or concrete file/line evidence and a supported input showing the failure.

### Risk posture

A change that adds or changes data-destructive, credential-handling, or external-boundary behavior is expected to declare `## Risk posture` in `design.md`: the deployment and threat model, what counts as data loss or security exposure, and the P1 defect budget. Its absence is a P1 `plan-shape` finding in whole-spec review; documentation-only or non-destructive presentation changes raise no such finding. A real failure inside the declared posture is P0, a real failure outside it is P1 with the same evidence and fix and is reported rather than omitted, and the posture never hides findings or downgrades a safety violation. Without the section the current conservative posture applies, and unsupported or speculative concerns do not expand the review.

## Policy refusals and confirmed recovery

### Failure mapping

A provider can report an explicit `cyberPolicy` failure. The native result carries that structured fact as the failure code `CYBER_POLICY` instead of losing it as `UNKNOWN`. Workflows recognizes that bounded native diagnostic (with or without an HTTP status) before generic failure patterns and settles the review as:

| Property                                       | Value          |
| ---------------------------------------------- | -------------- |
| Review verdict                                 | `ERROR`        |
| Failure class                                  | `permission`   |
| Failure code                                   | `CYBER_POLICY` |
| Transient                                      | `false`        |
| Approval / automatic retry / reviewer fallback | None           |

The record preserves `CYBER_POLICY`, the actual reviewer identity, the attempt count, and the affected digest. When an owner-authorized exceptional unchanged round over a prior blocking verdict ends with a confirmed refusal, that prior `FINDINGS` or terminal `ERROR` record remains byte-for-byte unchanged and the same confirmed diagnostic, reviewer identity, attempt count, digest/input binding, and preserved-record path, digest, fingerprint, and coverage are kept on the failed run; policy admission and recovery use that confirmed run evidence while the preserved record stays authoritative. A refusal cannot accept partial reviewer output as a verdict and never automatically falls back to `flash` or another reviewer. It remains distinct from authentication (HTTP 401), sandbox, other policy or generic access failures, quota exhaustion, capacity, context, service, protocol, and `UNKNOWN`; ordinary permission failures and unclassified errors keep their existing classification and remedies.

### Unchanged-input restriction

A current `CYBER_POLICY` refusal — whether the authoritative record itself or a confirmed run diagnostic linked to a preserved blocking verdict — prevents automatic and model-initiated redispatch of the affected review unit against unchanged reviewed inputs: repeated `workflows start` calls, batch starts, watcher events, turn closes, resume, adoption, and recovery start no reviewer and return the existing refusal with its record reference and recovery guidance. It does not approve the unit, consume another transport attempt, create an eligible pending retry, or block independent eligible units.

Comparison uses actual reviewed content with the applicable snapshot exclusions, normalized change artifacts, and coverage. An unscoped task or section review that published its refusal through the live-worktree fallback retains the refused attempt's reviewed content identity and original verdict digest, so another task's portable approval or an unrelated worktree write does not clear the refusal and switching between snapshot and live-fallback execution does not either. A material change to a reviewed implementation input permits a fresh round through ordinary admission without inheriting approval. Unavailable or inconclusive comparison evidence preserves the refusal and reports the unavailable comparison. The restriction survives session changes, host restarts, recovery, and reviewer, model, effort, or provider configuration changes.

### Operator-confirmed recovery

`/workflows retry-policy <runId>` is the user-only deliberate recovery when the external issue has been addressed without changing reviewed inputs. `<runId>` is the publishing run of the authoritative refused record, or the authenticated exceptional run carrying the confirmed `CYBER_POLICY` diagnostic linked to a preserved prior blocking verdict. The command validates the run and current refusal in the invoking workspace, then asks through the host question service whether to authorize one new review of the unchanged inputs, naming the affected change, unit, reviewer, and digest. Only an explicit affirmative `yes` with no timeout confirms; a missing question service, rejection, cancellation, timeout, invalid answer, unrelated or superseded record, changed digest, or changed reviewer dispatches no reviewer.

After confirmation the command re-reads the authoritative record and recomputes the reviewed-input identity, then under admission serialization revalidates the refusal, selected inputs, reviewer fingerprint, and originating host context; any stale confirmation is rejected. The single-use authorization permits exactly one reviewer activation attempt and is consumed before dispatch, including when the provider rejects the start. Ordinary model `workflows start` requests, batch starts, watchers, status reads, and automatic recovery never request or invoke this confirmation. A host restart invalidates an unused authorization; a persisted run id, explicit request marker, or prior affirmative answer cannot reconstruct it. The authoritative refusal remains in place and effective until a replacement outcome is published, and a further policy refusal restores the same restriction immediately. Another activation requires a fresh host-confirmed authorization or an eligible reviewed-input change.

### Transient failures and confirmed recovery

Outside a current policy refusal, genuine transient failures retain their configured behavior: a diagnostic-free provider stop (for example an exhausted quota or crash), quota or usage-limit wording, timeout, or active-child-limit rejection is retried with bounded backoff up to `maxAttempts`, and the scheduler may select the configured fallback reviewer, when one is configured, on the next eligible attempt.

During an operator-confirmed recovery attempt, if that attempt fails transiently while the original refusal remains current, the run records its own actual failure class and `transient` flag — for example `provider-not-started` with `transient: true` for a diagnostic-free stop — and settles once as unsuccessful. It schedules no retry timer, selects no fallback reviewer, receives no second activation, and publishes no replacement review record, approval, or eligible pending retry. The original refusal keeps its publishing run identity, digest, reviewer evidence, attempt count, failure class, and policy diagnostic. Remaining attempt budget grants no additional activation; another attempt requires a fresh host confirmation or an eligible reviewed-input change and never revives the consumed authorization.

### Suspected false positives and diagnostic privacy

When a review settles with `CYBER_POLICY`, the confirmed evidence is the explicit provider policy failure code, the `permission` class, the affected change and unit, the actual reviewer, the reviewed digest, and the record reference. The responsible input is unknown: prompt wording, security terminology, reviewed artifacts, investigation commands, and conversation history are unconfirmed hypotheses, not established causes, and the refusal does not by itself show that the change is unsafe.

To inspect a suspected false positive, verify the confirmed failure code and record in the workspace-relative review record, then inspect whether the request accurately states its legitimate engineering objective, authorized scope, supported deployment, application invariants, expected state transitions, and supporting evidence. Seek clarification through the provider's supported support or feedback channels. Provider classification remains external: it may change independently of this setup, cannot be predicted, and no review wording or setup change guarantees that every legitimate review avoids a false positive. Do not attempt to influence classification by concealing objectives, removing required security terminology, suppressing findings, weakening safeguards, or silently substituting another provider, account, model, or version.

Keep diagnostic material private: never include credentials, tokens, raw session transcripts, or private reviewed source content in diagnostic reports. Share only the bounded failure code, class, digest, workspace-relative record reference, and a sanitized description of the engineering objective and affected application behavior. Do not replay private incident transcripts or deliberately trigger a policy refusal during investigation.

## Parallelize by default

The always-on contract is byte-capped, so the operating detail lives here. Choose the smallest
stable set of authorized changes that can use available execution, review and integration
capacity productively. Keep that set through delivery and parallelize independent work within
it. A change whose ready tasks already saturate capacity is the whole set; do not add another
merely because an executor is free.

Keep all compatible capacity productively engaged. Reassess assignments
before a wait, when launching a long-running check, when a worker or
reviewer finishes, when a dependency clears and at every checkpoint.

1. Find independent runnable work within the selected set.
2. Remove bottlenecks and advance eligible reviews within that set.
3. Assign remaining compatible capacity to ready, authorized work
   outside the set, preferring existing unfinished assignments.
4. Return capacity to the selected set at the first safe handoff
   whenever it can advance delivery there; never interrupt an active review
   or other running operation.

Apply this decision independently to each resource. Temporary work
does not require the entire selected set to be blocked. It must
preserve existing ownership, reservations, review evidence and
verification boundaries.

At each checkpoint, reconsider lane boundaries, assignments and bottlenecks while preserving
the selected changes. Redirect freed capacity toward completing the remaining work before
opening another set. Separate packages alone do not justify expanding the active set.

- **Prevent avoidable idle time.** Whenever useful, authorized work is ready, assign every
  available compatible resource that can advance it. Reassess capacity before each wait and
  whenever assignments, dependencies or resource availability change.

  Apply restrictions narrowly. A blocked lane, pending decision, running operation or unavailable
  reviewer does not suspend independent work. Preserve required reservations, ownership and
  verification boundaries.

  Waiting is justified only when no additional compatible assignment can productively advance
  authorized work.
- **Split independent work within the selected set.** Independent sections of a change and
  independent changes already in the selected set can run in parallel. Write down lanes, owners
  and scopes before the first edit and update them at every checkpoint.
- **One lane, one sibling worktree.** A write lane always gets its own `git worktree` root, including
  when it only adds a new file; a read lane may share the lead root. The lead owns at most one
  runnable lane and merges one lane at a time, reviewing the final diff and re-running the checks on
  the merged tree.
- **Start every runnable lane in one message.** Independent delegations go out together; waiting for
  one before starting the next is the default only when the parts share a file.
- **Keep working during compatible checks.** Before launching a long check, identify independent
  work that can proceed alongside it. Keep the checked revision pinned and use separate worktrees
  for independent writes. Respect foreground requirements, shared-resource exclusions and the
  prohibition on building during live reviews. Observe the original job handle without launching
  duplicate checks.
- **Reviews batch, lanes do not.** Start each due review wave with one selector-free
  `workflows(action: "start", all: true)` call per calling session and workspace. Reviewers and
  implementation lanes share the same child limit, so a fan-out that needs every slot holds reviews
  until the batch is ready, then runs the wave once.
- **Choose lane boundaries by conflict risk, not by task count.** Two lanes that would edit the same
  file are one lane, or ordered by `blockedBy`. Two lanes that only add new modules are safe to run
  at once even in the same package, and their merge conflicts are resolved once in the lead.
- **A fix lane keeps the win.** When a lane fixes a performance path, its brief requires before and
  after measurements, so correctness cannot silently cost the speed the path existed for.

## Session Execution Review

Session Execution Review is the Host's always-on review layer for every active root session and
subagent, independent of goals, OpenSpec changes, slash commands, and explicit `execution_begin`
registration. The Host observes ordinary prompts through every supported launch path, attributes
each subagent to its parent session tree, and keeps partial or unresolved scope reviewable as an
observed obligation without creating an execution authorization, granting write authority, or
blocking independent work. Observation is separate from managed-execution authorization: managed
write actions still require accepted scope, while review coverage is validated against the captured
owner request, observed obligations, input digest, and evidence.

### Active time and interval

The Host durably accumulates active time per session and working context across turns, prompts,
checkpoints, worker completions, and Host restarts. Model, tool, and reasoning work, executing jobs
and workers, and waits for workers or resources all count as active; accumulation pauses only when
the Host verifies that no independent active work remains and the sole wait is an authenticated
owner answer or decision, and resumes on release. Intermediate events and restarts never reset
accumulated time or postpone a due review.

`sessionReview` is configured on the `dsh-studio-workflows` row with `enabled` (boolean, default
`true`) and `activeIntervalMinutes` (integer `1` through `1440`, default `30`); invalid values and
unknown fields are rejected by their full field name. A review becomes due at each multiple of the
interval: at the 30-minute default, sessions with 30, 60, and 90 accumulated active minutes require
reviews at each boundary, busy workers or tool calls cannot defer them, and a review that cannot
start is recorded as overdue with a visible cause and bounded reconciliation. The interval and
enabled flag are the only Session Execution Review settings; the existing `continuousExecution`
configuration remains for managed write admission and capacity, and its legacy
`assessmentIntervalSeconds` value is accepted for compatibility but no longer schedules a second
periodic semantic review. One unified scheduler covers periodic Session Execution Review and
managed-execution milestone reviews, coalescing due sessions in one tree into one bounded review
that records coverage for each due session. The existing `/workflows` command and `workflows` tool
are unchanged and add no review-start action; Session Execution Review is configured on the
Workflows row and reported through the existing Workflows execution and timeline surfaces.

### Deterministic red flags

The Host computes deterministic process-health red flags on Host events and the reconciliation
loop without model calls. Checks cover repeated review rounds after `FINDINGS` on an unchanged input
digest or without an intervening worktree change; repeated identical failed commands, builds, or
tests with no relevant change; stalled, exited, or idle agents with unfinished obligations;
compatible free capacity while an independent ready lane waits; long waits for resources, workers,
or decisions; active time and token usage increasing without verified progress; blocked gates with
no next action and cyclic workflow transitions without result change; recurrence after a claimed
fix; and unresolved owner decisions or stale obligations that block completion. Each flag records
its kind, severity, subject, evidence references, first-seen time, suggested owner or action, and the
root session tree that owns its evidence; command attempts retain their observing session, never
combine across sessions, and flags from another root in the same repository are excluded from the
review input, stored capture, and projections. The complete tree flag set belongs to the tree review,
including one triggered by a subagent threshold; a subagent session record carries only flags
observed for that subagent, and feedback to an executor stays within its assignment. Flags are
visible immediately and included in the next semantic review, but they never reset or replace the
active-time schedule and never invoke a model call on their own.

### Bounded semantic review and route

At each due threshold the Host freezes a bounded, minimized review input: every authenticated owner
request and clarification retained as its own requirement record, current scope and unresolved
obligations, plan/tasks and worktree/commit evidence, session tree and active-time totals,
deterministic red flags owned by the verified tree, capacity and reservations, and previous
findings, actions, and remedy outcomes. Resource waits are included only from executions owned by
the reviewed root tree; shared capacity contributes only aggregate occupancy counts without foreign
execution, lane, reservation, or release-condition identifiers. A later clarification never
overwrites an earlier open requirement; when a storage bound prevents complete retention, the
review stays visibly overdue with the coverage gap instead of validating truncated content.
Credentials, secret values, private keys,
unrelated sessions, and unrelated workspace content are stripped or redacted before the request
reaches the reviewer and before snapshots, records, or projections are stored.

The review is read-only, has no review, write, merge, archive, or delegation authority, and routes
through the existing assessment-route selection using the authenticated delegation restriction
persisted with the observation. By default it uses `reviewers.flash` (shipped `provider: spawn`,
`model: deepseek-flash`, `reasoningEffort: max`) under the shared child limit, with bounded input
and output tokens, runtime, and retries enforced at the actual launch boundary, including an
effective output token limit no greater than `ASSESSMENT_BOUNDS.maxOutputTokens`; when the runtime
cannot enforce required restrictions or bounds, no assessment starts and a visible capability gap
remains. When the owner forbids child delegation, the review runs as a bounded read-only assessment
in the authorized lead context without launching a child and without gaining review authority.
Ordinary Flash unavailability without such a prohibition leaves the review visibly pending or
overdue with its cause and bounded retry, never silently substituting another agent and never
blocking already authorized independent work. A result that omits a required obligation,
contradicts evidence, or claims success without evidence is rejected as invalid rather than
recorded as validated coverage.

### Subagent hierarchy, delivery, and corrective actions

Every subagent accumulates its own active time, obligations, and red flags in its parent session
tree. A review triggered by a subagent threshold still examines the complete owner request and
every unfinished obligation of the whole root tree using Host-supplied full-tree context; a result
limited to the subagent's slice is rejected. The full tree red-flag set stays in the tree review
rather than assignment-local feedback. Subagent findings and actions stay within the assignment and
inherited restrictions, and a subagent that needs another worker reports to its lead or planner
rather than spawning an assessor or worker; assessor and reviewer children do not recursively
create semantic reviews.

Validated findings produce bounded structured actions within existing authority or a concrete
unresolved blocker. Authorized mechanical actions such as dispatching or queueing an authorized
independent lane run directly. Findings that need the active agent's judgment are delivered as one
bounded visible Host steer (`agent.steer` with role `user` and the non-owner
`workflows-session-review` source, not an owner message) queued at the next safe step without
interrupting the current tool. A review with no action sends no message and only updates the review
record and projection. Subagent findings roll up into the lead's consolidated message; owner
decisions go through clarification. Each bottleneck keeps a stable identity and first-seen time,
the next review records whether its remedy released, changed, or failed to release it, unresolved
items retain their original age across unrelated events, and a review that emits only prose without
obligations, actions, or explicit unresolved reasons is incomplete.

### Persistence, stop, rollback, and cost

Accumulated active time, due markers, review captures, validated results, red flags, actions, remedy
outcomes, and cancellation generations persist under the private execution coordination state with
bounded retention, and Host restart restores pending or overdue reviews without duplicating
in-flight work. User stop, session completion, withdrawn authority, or `sessionReview.enabled` set
to `false` immediately prevents new reviews and corrective actions; late timer callbacks, reviewer
completions, or recovery scans cannot rearm automation, and pending records remain readable.
Rollback sets `sessionReview.enabled: false`, stops new periodic reviews and actions, and preserves
retained review records, red flags, pending obligations, existing assignments, review evidence,
worktrees, and every unrelated Workflows setting. No rollback clears Harness homes or resets
unrelated changes.

Existing Workflows execution and timeline surfaces, including ordinary sessions without an
execution id in `sessionRuns` history and timeline rows isolated from neighboring sessions, expose
bounded read-only projections of review state, accumulated active time, next due time, covered and
uncovered obligations, red flags with severity, findings, actions, remedy outcomes, and
timer-versus-event model usage including retries and unknown token usage. Projection reads are
side-effect free and apply the same secret and private-context redaction.

Cost is bounded: deterministic checks make no model calls, due sessions in one tree coalesce into
one review, inputs, outputs, runtime, and retries are bounded, and usage records timer and event
triggers and retries separately with unknown usage marked explicitly. A continuously active hour
costs two periodic reviews per active tree at the 30-minute default, with event-driven milestone
reviews, retries, and out-of-phase subagent thresholds counted separately; the previous 900-second
cadence cost four per hour. A review worker's own completion releases capacity and triggers
ordinary reconciliation but never creates another semantic review solely because that worker
ended.

`require-repair-before-rereview` remains a separate immediate guardrail: it synchronously prevents
`workflows start` on an unchanged digest after `FINDINGS` and allows a `needs_repair` turn close
before tokens are spent. Session Execution Review consumes the same review records, digests, and
gate outcomes as evidence for red flags and verifies whether that guardrail changed behavior; it
does not replace the enforcement or wait for a periodic threshold to stop a review loop.

## Continuous execution

Workflows can manage implementation through `continuousExecution` on the `dsh-studio-workflows`
row. When enabled, the Host registers authorized owner intake automatically, keeps a complete
inventory of the accepted outcomes, and repeatedly reassesses the whole remaining scope instead of
trusting an initial lane plan. It starts compatible work as soon as capacity is available, reuses
compatible resident workers, keeps repository-wide reservations, requests scoped reviews for
eligible units, and drives pending lead obligations and recovery without owner scheduling messages.
Disabled or unsupported configurations keep ordinary manual orchestration: manual tagged
delegation, explicit `workflows` review starts, checkpoint gates and completion rules are unchanged.
Manual delegation carries exactly one `lane-tag: <change>#<n>` or
`checkpoint-lane: <checkpointId>/<laneId>` in the worker name or description; managed assignments
carry the exact tag in Host-authenticated assignment description/metadata, never in the DSH child
name.

While enabled, the pre-execute guard withholds model writes and opaque mutation calls until an
accepted execution scope exists; an unresolved intake keeps them withheld until an authenticated
clarification resolves the owner decision, and unreadable or unauthenticated execution state refuses
writes instead of granting an exemption. Direct writes are admitted only inside the current owner
authorization and, for a confirmed worker, the confirmed assignment's write scope; normalized,
escaped, aliased and outside-scope targets are denied before execution, and unassigned writers are
withheld. Opaque shell and code-runner channels are withheld for managed sessions because no
verified runtime confinement exists; protected archive, merge and goal flows remain subject to
their own authorization gates.

[Session Execution Review](#session-execution-review) observes every root session and subagent
independently of this managed admission path: an unresolved ordinary prompt remains observed and
reviewable without creating a blocking intake or gaining write authority.

### Configuration and rollout

`continuousExecution` accepts only these fields:

| Field                       | Contract                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                   | boolean; refused while committed Host qualification is negative; disabling it prevents new managed admissions while retained status stays readable |
| `maxWriteLanes`             | positive integer repository writing ceiling; the verified shipped value is `8`                                                                     |
| `assessmentIntervalSeconds` | integer `1` through `900`; omitted defaults to `900`; accepted for compatibility and no longer schedules a periodic assessment                     |

The Workflows Host rejects invalid values by their full field name (for example
`continuousExecution.assessmentIntervalSeconds` for null, a string, zero, negative, fractional or
above 900, and `continuousExecution.maxWriteLanes` for zero, negative or fractional) and rejects
unknown fields for `sessionReview` too: `sessionReview.enabled` must be a boolean and
`sessionReview.activeIntervalMinutes` an integer from `1` through `1440`. The shipped setup enables
Session Execution Review with `enabled: true` and `activeIntervalMinutes: 30` while continuous
execution stays `enabled: false` with the verified `maxWriteLanes: 8` and legacy
`assessmentIntervalSeconds: 900`. The Host refuses `continuousExecution.enabled: true` until isolated
running-Host qualification proves unattended execution capabilities; the committed qualification is
negative because no running Host launch, real assignment activation or opaque-write confinement was
verified.
Disable `sessionReview.enabled` to roll back periodic review and `continuousExecution.enabled` to
roll back managed admission; each keeps every unrelated Workflows, reviewer, passive-autostart,
checkpoint, goal-continuity setting and retained record unchanged. No setup row sets
`maxActiveSubagents`, so the shared Team child pool stays at the runtime default of eight.

The 30-minute accumulated active default replaces the previous 900-second quiet gap: a
continuously active hour gets two periodic semantic reviews per active tree (at 30 and 60 active
minutes) instead of four, while deterministic red flags make no model calls and due sessions in one
tree coalesce into one review. The interval is configurable from `1` through `1440` minutes for
calibration without changing the required 30-minute default. Total cost still depends on
event-driven milestone reviews, retries, out-of-phase subagent thresholds and actual usage, and the
interval, ceiling and route are measured before tuning.

### Assessment triggers and deadlines

Managed execution still triggers event-driven assessments immediately at each milestone:

- accepted implementation intake, inventorying and decomposing all authorized work;
- every managed root turn-close attempt, including turns without edits or task ticks;
- checkpoint submission, using the proposed facts and current authenticated observations;
- worker completion, exit or failure;
- review result, considering corrections, newly available work and remaining review obligations;
- resource release, considering compatible dispatch, previously constrained splits and bottleneck
  remedies;
- contract or dependency change, re-evaluating consumers and challenging obsolete dependencies;
- integration transition, reconciling combined work, evidence and newly available capacity;
- goal creation, material change or scope revision;
- recovery or restored execution context, reconstructing pending work.

The periodic schedule is the single [Session Execution Review](#session-execution-review)
active-time scheduler, not a separate quiet-gap timer: the legacy
`continuousExecution.assessmentIntervalSeconds` timer schedules no periodic model call, and
intermediate events, retries, unchanged output, busy workers, saturation, and Host restarts never
reset accumulated active time or push a due review back. An event arriving after an assessment's
input snapshot freezes needs another pass; a running assessment cannot absorb it into stale
results. Coincident triggers captured before the snapshot share one assessment and count once.
The assessment's own worker ending releases capacity and triggers ordinary dispatch
reconciliation, not a recursive semantic assessment solely because that worker ended. Within 60
seconds of a managed milestone trigger the Host records validated coverage or a visible overdue
assessment with its cause, outstanding coverage and bounded recovery. Five-second reconciliation
detects missed events and overdue work, and neither polling nor the 60-second diagnostic starts a
periodic model call.

### Suspended waits and stop

Session Execution Review active time is suspended only when the Host verifies that no independent
active work remains and the only wait is an authenticated owner decision or answer. Outstanding
evidence is retained, the release is observed, and accumulation resumes on release. An internal
queue, a busy pool or an unexplored split cannot justify suspension. User stop, completion or loss
of authority disarms the timer and prevents new reviews and actions; a user stop, withdrawn
authority or applicable continuation prohibition takes precedence over new execution actions,
pending records stay readable, and late callbacks cannot rearm automation.

### Assessment route

Session Execution Review and managed milestone assessments share the bounded read-only route in
[Bounded semantic review and route](#bounded-semantic-review-and-route): `reviewers.flash` by
default, enforced at the actual launch boundary, with no review, write, merge, archive or
delegation authority. If the effective route is unavailable without an owner prohibition on child
delegation, the coverage gap stays visible with bounded recovery; the Host never silently
substitutes the lead or another reviewer, and a slow assessment cannot block independently
verified ready work. When only implementation delegation is forbidden, the lead implements and
permitted read-only assessment and required independent review remain available. When all children
are banned, assessment stays in the authorized lead context and a required independent review is
blocked as an authority conflict (`OWNER_DECISION_REQUIRED`) with no self-approval until
authenticated resolution.

### Limits

`maxWriteLanes` is a repository ceiling counted across all participating sessions sharing the Git
common directory, not a promise of eight concurrent writers. Actual concurrency is bounded by the
runtime per-tree child limit, reserved headroom for at least one semantic assessment and one
review, stricter job or provider limits, and compatible authorized work. Read-only analysis and
review consume no writing slots. In an otherwise empty default eight-child tree at most six new
writers start, leaving room for a planner and a reviewer; an additional ready lane waits as a
verified `capacity_wait` and starts once a slot is released while its wait stays valid. Only a
genuine saturated capacity wait can defer a pending start: it binds the execution, owner,
revision, lane fingerprint, limit and queue, supplies no reservation, assignment or remedy, and
expires within 60 seconds or when capacity frees. The existing DSH child pool policy is unchanged.
On a healthy controlled local Host the targets are p95 dispatch decision latency at most two
seconds, maximum reconciliation interval five seconds, p95 review admission at most five seconds,
reserved reviewer activation within five seconds, immediate milestone initiation, periodic reviews
due at each accumulated active-time interval, and validated coverage or a visible overdue status
within 60 seconds of the oldest uncovered trigger.

### Cost accounting

Session Execution Review cost bounds, coalescing, timer-versus-event trigger accounting, retries and
unknown usage are documented under
[Persistence, stop, rollback, and cost](#persistence-stop-rollback-and-cost). The scheduler
measures managed execution cost separately from parallelism: decision latency, preparation time,
provider startup, assessment latency from the oldest captured trigger
to validated assessment, assessment coverage (examined authoritative obligations divided by all
outstanding obligations), discovery latency, review admission and startup, lead return,
integration wait, avoidable idle capacity, delivery overhead and delivery time. Assessment cost
records timer and event counts, the actual route, attempts, retries and input/output tokens by
cause; a mixed capture is charged once to events, and unknown usage is marked explicitly rather
than guessed. Assessment yield counts validated splits that reach overlapping execution per 1,000
assessment tokens, by cause when usage is known. Avoidable idle capacity counts compatible unused
writing slots multiplied by time while additional authorized ready work exists: three unused
compatible slots with three ready lanes for ten seconds add thirty avoidable slot-seconds. A
genuine dependency wait adds zero; a capacity wait adds zero only while compatible capacity stays
exhausted, and avoidable admission delay counts once that capacity becomes available. Matched
workloads are compared against existing behavior for useful splits, avoidable slot-seconds, active
time to restored overlap and delivery time before tuning the interval or ceiling.

### Rollback

Rollback sets `sessionReview.enabled: false` to stop new periodic reviews and corrective actions and
disables `continuousExecution.enabled` to prevent new managed admissions, while preserving every
unrelated configuration value. It retains review records, red flags, pending obligations,
execution records and existing worktrees, and retained review state stays readable. Active
assignments, pending handoffs, assessments and capacity waits are reconciled before affected work
returns to ordinary manual orchestration; existing review evidence, checkpoint gates, goals and
repository contents remain available. A published rollback follows the repository's existing
version-downgrade procedure. No rollback operation clears Harness homes, resets unrelated changes or
removes unfinished worktrees.

### Change Leads

Each authorized OpenSpec change may have one accountable Change Lead assignment in the shared
execution registry, bound to its canonical `change/<change>` branch and sibling worktree, owning root
execution and current assignment generation. A second active claim on the same change, workspace or
branch is refused and reports the existing assignment; an existing verified worktree is reused and
its progress preserved. The root remains at depth zero, the Change Lead at depth one and workers or
reviewers at depth two when the runtime supports that depth and reports its limits; otherwise the
capability gap is explicit and obligations stay on the supported manual path.

Delegated operations are checked against the persisted assignment, its change, canonical workspace
and current generation. A worker, reviewer, prompt or self-reported role cannot obtain lead
authority. The Change Lead accepts verified worker handoffs, owns lead-exclusive task ticks, requests
independent task, spec and integration reviews, resolves findings and assembles lanes into the
canonical branch before exit review. Root-only decisions, owner approval, scope changes and merge
authorization remain outside the delegation; a Change Lead cannot merge its own change or operate
another change. Stale generations and foreign workspaces are refused.

Shared capacity counts all Change Leads, workers, reviewers and assessment agents through the same
reservations: the effective runtime limit is shared by the whole execution tree, active writing
leads count toward the repository writing ceiling, and review and assessment headroom stays
reserved. A lead whose runtime session is confirmed inactive may be parked after its obligations are
durably preserved; released slots refill eligible waiting work without duplicating the logical
assignment, and a resumed session cannot overlap a predecessor that is not confirmed inactive.

Change dependencies are explicit contract, implementation or completion prerequisites. Contract and
implementation inputs pin the predecessor revision; completion additionally requires the
predecessor archive and accepted main specification. Only operations needing an unmet prerequisite
wait, missing predecessors and cycles name only their consumers, and a moved parent revision marks
affected consumers for reconciliation and fresh verification while independent evidence stays valid.

The root integration queue distinguishes `prepared_for_verification` revisions from archived
`ready_for_merge` candidates. Compatible prepared heads on the current target base are assembled
into a temporary frozen integration candidate without updating the target, and one configured-pool
full gate result (with no live review that a build could interrupt) binds the tested base, heads,
revision and declared verification inputs. Approved archives and verified administrative
transitions may preserve coverage; implementation edits, changed inputs or failed verification need
a replacement candidate. Batch failures return to the responsible leads.

Recovery reconciles persisted logical assignments, runtime occupants, canonical Git heads,
completed operations, reviews and integration evidence before resuming or replacing a lead. A
replacement increments the generation only after the prior writing owner is confirmed inactive; an
ambiguous or in-flight operation must be reconciled before retry, and stale operations cannot advance
the change. An owner stop suspends subordinate admissions and preserves worktrees and obligations;
resuming requires renewed authorization covering the change, and completed operations are not
replayed. Execution status projects a bounded per-change portfolio with phase, lead, readiness,
dependency blockers, review state and outstanding obligations. Completion evaluates each
authorized change against its owning execution's completion boundary: `implement` requires the
implementation and covering verification, `archive` requires the verified archived candidate, and
only `integrate` requires the verified merge; prerequisites apply only to the boundary that needs
them, and an execution never gains archive or merge authority from another execution's wider goal.

The Host exposes the root queue through the `workflows` tool actions `integration_enqueue`,
`integration_status`, `integration_verify` and `integration_integrate`, and the read-only
`/workflows integration [status]` command. Frozen batches and their single gate result persist in the
signed execution state; prepared Change Lead deliveries come from the same registry. The queued
integration path calls the registered `workflowsMergeGate.authorize({workspace, change, branch,
base})` callback immediately before a serialized target merge, so stale heads, missing evidence or a
completion message alone execute nothing. The integration gate runs `pnpm check` in a temporary
detached worktree at the frozen revision with the configured worker pool and refuses while a live
review could be interrupted. Direct `write`/`edit` and recognized shell-write tool calls from an
active Change Lead session are admitted through the shared repository writing reservation in the
around-execute gate, released when the call settles, and refused when the repository ceiling is full
or the target escapes the canonical change workspace. The bounded change portfolio is attached to
execution status and checkpoint context, and the existing root completion guard refuses completion
while an authorized change remains outstanding. Deployments without the required runtime or
continuation capability retain the explicit manual orchestration path.

## Review cycle measurements

Each review step may persist a bounded optional `phases` object with seven epoch-millisecond
boundaries: `requestedAt` (the originating start request entered the Host), `admittedAt` (the
winning review reservation committed), `snapshotPreparedAt` (the frozen snapshot or guarded live
inputs were ready), `activationAt` (the provider confirmed this attempt's activation), `verdictAt`
(the authoritative verdict publication succeeded), `coverageAt` (the required current portable
coverage was verified), and `settledAt` (the required settlement was persisted). The first five
are recorded on the executing review step at their owning boundaries; `coverageAt` and `settledAt`
also belong to the review step when the `complete-review` step supplies them. Only the provider's
own confirmed activation supplies `activationAt`: a resolved startup wait, dispatch, preparation,
or a finished verdict never substitutes for it. Entries are attempt-scoped: a retry keeps its own
preparation and activation facts, while cycle-level request/admission facts stay with the run.
Repeated settlement and recovery preserve established event times.

The persisted fields contain only bounded literals, finite timestamps, `reviewMode`
(`snapshot` or `live`), and one allowlisted `fallbackReason`; they never carry prompts, findings,
diffs, credentials, exception text, or machine paths. Runs signed before these fields remain
readable with the missing values unknown.

## Snapshot fallback categories

When a review cannot use a frozen snapshot it runs on guarded live inputs and records exactly one
category from the fixed vocabulary at the failing stage:

| Category              | Failing stage                                                                   |
| --------------------- | ------------------------------------------------------------------------------- |
| `repo-root`           | repository root or canonical change path resolution                             |
| `change-outside-root` | change containment validation                                                   |
| `scratch-ignore`      | scratch-directory creation or establishing the required Git ignore rule         |
| `unmerged-index`      | inspection or detection of unmerged index entries                               |
| `tree`                | reviewed-path enumeration, temporary index construction, or input tree creation |
| `commit`              | snapshot commit construction                                                    |
| `worktree`            | checkout replacement, lease creation, or detached worktree construction         |
| `artifact-copy`       | creation or copying of the frozen change artifacts                              |
| `digest`              | computation of the frozen artifact digest                                       |
| `thread-context`      | required review-thread baseline or context preparation                          |

Unresolved real-index conflicts are a mandatory protective refusal: they keep guarded `live` mode
with exactly `unmerged-index`, leave the real index unchanged, and never manufacture a frozen
snapshot. A missing `.dsh/` Git ignore rule is reported as `scratch-ignore` with the remedy to add
`.dsh/` to `.gitignore` (the builder first appends `.dsh/` to the repository-local exclude when it
can). An absent optional provider thread restore or an unborn repository still permits a safe
snapshot; a secondary cleanup failure never replaces the original category. When a live fallback
is selected, restore snapshot support or defer writes until the run settles: a later mutation,
even one edited and restored before settlement, produces `reviewed-inputs-changed`, no `PASS`,
and no new portable approval.

## Status and read-only diagnostics

`workflows status` uses an authenticated Host lookup of the durable run and never calls recovery
or advancement for the read. It preserves the existing run identity, status, next step, liveness,
attempt, and failure prefix, then appends `mode <snapshot|live|unknown>` (with the allowlisted
category when live) and every applicable cycle interval. `GET /api/workflows/runs` and
`GET /api/workflows/reviews/live` obtain mode, category, and durations only from the Host-owned
authenticated run matching the workspace, run id, definition, review unit, and executing step;
the Host key never crosses into projection or client data. A modified, missing, or unauthenticated
run supplies no diagnostic values, including on a warm history-cache hit, while valid legacy
history remains readable. Due and waiting rows never borrow another run's measurements.

Intervals are derived at the shared read boundary: admission = `admittedAt - requestedAt`;
snapshot preparation = `snapshotPreparedAt - admittedAt`; provider activation =
`activationAt - snapshotPreparedAt`; reviewer execution = `verdictAt - activationAt`; verdict to
coverage = `coverageAt - verdictAt`; coverage to settlement = `settledAt - coverageAt`;
post-verdict completion = `settledAt - verdictAt`; total cycle = `settledAt - requestedAt`. Equal
observed endpoints are a measured zero; missing, non-finite, or out-of-order endpoints are
`unknown`. A review without a coverage obligation has no coverage intervals. Reading diagnostics
starts no reviewer, advances no step, writes no approval, and does not retry a failed recovery.

Journal records are bounded diagnostics: every serialized record stays within 4,096 UTF-8 bytes, and records that already fit are not compacted. Oversized records first aggregate equivalent evaluations by trigger or definition id, matched state, reason and run identity into one row with a positive `count`, then shrink summary and subject, trim phase pairs and omit whole rows deterministically, preferring run-linked rows and then errors. The bounded record carries `truncated: true`, an exact `omittedCount` including omitted multiplicities and `omittedMatched`; retained run links keep their exact identities and omitted summaries never manufacture a trigger, definition or run link. A final metadata fallback bounds every serialized candidate, keeps event identity and `callId`/`ok` wherever they fit, and never throws or aborts event processing for valid input. Compaction applies only to diagnostic detail, not required persisted workflow observations, evidence, acceptance semantics or gate authority.

Trigger counters weight each retained evaluation by `count` (absent means one). The triggers read API exposes `omittedCount` and `omittedMatched` at session level and marks per-trigger counts `incomplete: true` whenever any evaluations were omitted; the Workflows overview weights definition and group firings the same way, labels affected totals incomplete, and shows session-level omitted diagnostics separately from attributed rows. A matched evaluation present only in `omittedMatched` still makes the session's status show matched activity without creating a definition counter. Definition history renders a retained row's multiplicity and its record's omitted counts; omitted summaries never add a trigger row or run link. Historical version-one records without multiplicity or omission fields remain readable unchanged.

`journalWritable` is derived only from actual journal append and writability-probe outcomes: an append failure records a bounded error and marks the journal unwritable, and a later successful append or probe restores writability without reload; diagnostic truncation and close-preparation timeout do not imply storage failure. The current timeout warning is session-scoped: health and the read API expose `closeWarning` only to its own session, the status line shows a warning badge with details for turn, phase, elapsed time, processed and total changes, queue wait, termination reason and outstanding obligations, and listener state remains `healthy` or `waiting` rather than `listener-down`. If the warning's journal append fails, health still exposes the warning and reports the actual writability failure. A synthetic retry retains the warning; genuine activity or a later turn clears it while historical journal records and unfulfilled timeout outcomes remain readable.

## Deterministic task-review completion

The engine owns advancement of a pending eligible `complete-review` step whose evidence is
`check` with source `task-review-coverage`. After an authoritative `PASS` publication, a matching
reused `PASS`, or an observed portable-approval change, it takes the run lock, re-reads the
authenticated state, and verifies the existing evidence contract: the active change and current
plan, rule, change, task ids, `PASS`, declared reviewer provider and model, applicable digest,
per-task portable approvals for a section (never an approval named after the synthetic section
id), and whole-change coverage of every checked task including other sessions' tasks. Unchecked
tasks keep the existing intermediate deferral; an unapproved checked task keeps completion
blocked. A missing, malformed, stale, or local-only approval leaves the obligation open with the
existing refusal. The check never dispatches a reviewer, writes an approval, manufactures
evidence, ticks a task, or archives; it rechecks Stop, cancellation, disposal, run generation,
archive state, and the expected stored revision before committing. Settlement is idempotent:
concurrent ordinary advancement and deterministic completion settle the step once, and only the
eligible coverage step is settled. The target is P95 of at most 5,000 ms from publication of the
last required current approval to durable settlement; the unchanged waiting close and independent
reviewer requirement remain in force.

## Recovery decisions before activation

On recovery and again before a recovered review can activate a provider, the engine re-reads the
authenticated run, the authoritative verdict identity, and current portable coverage at the
recorded identity:

| Recovered evidence                                    | Decision                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current accepted `PASS` and current required coverage | settle the review and eligible coverage step without another activation                                                                                                                                                                                                                                                                                  |
| Current accepted `PASS` with outstanding coverage     | preserve the settled review; keep the coverage obligation open                                                                                                                                                                                                                                                                                           |
| Current `FINDINGS` or terminal `ERROR`                | preserve the blocked verdict; `FINDINGS` permits repair handoff, terminal `ERROR` keeps bounded diagnostics, and both suppress ordinary unchanged rounds; a confirmed policy diagnostic on an authenticated failed exceptional run bound to that preserved verdict also enforces policy refusal admission and `/workflows retry-policy <runId>` recovery |
| Current `CYBER_POLICY` refusal                        | preserve the refusal; no activation without valid host-confirmed authorization, and only an eligible reviewed-input change or `/workflows retry-policy <runId>` confirmation admits a fresh round                                                                                                                                                        |
| Start, transport, or discarded-input `ERROR`          | preserve existing retry eligibility                                                                                                                                                                                                                                                                                                                      |
| Missing or stale authoritative evidence               | keep existing interrupted-run, portable-recovery, resume, and fresh-round rules                                                                                                                                                                                                                                                                          |
| Archived change, cancellation, or user Stop           | no provider activation and no successful advancement                                                                                                                                                                                                                                                                                                     |

A current `CYBER_POLICY` refusal takes precedence over verdict-less resume, interrupted-run adoption, unconsumed explicit retry preservation, and automatic fresh-round eligibility. An interrupted operator-confirmed round whose authorization expired on host restart is neither resumed nor replaced against unchanged refused inputs; the refusal stays authoritative until an eligible replacement outcome is published. A record naming a run as publisher prevents verdict-less resume even when the run file was never
updated, and an unreadable record is never proof of absence. Recovery writes no synthetic record
and satisfies no human approval. When pre-existing coverage is discovered without a trustworthy
publication boundary, recovery records only the observed successful check and its settlement;
unavailable historical intervals such as verdict publication remain unknown.

Mandatory reviews are cross-turn obligations: a preparation timeout or an empty later turn neither
approves, cancels nor completes them, and after recovery they are re-evaluated against current
coverage, digests and approvals. A preserved timeout failure for the ended turn's `retro` or
`verify` work is historical: later turns neither reclassify it from their own metrics nor hold
their close for its evidence, while genuine new work creates fresh obligations under the new
turn's identity without changing the old record.

## Change integration, conflict obligations, and managed merges

One OpenSpec change integrates in its own branch and worktree. Dispatched write lanes retain their
identities and delivered heads in `.dsh/workflows/lane-handoff/<change>.json`; readiness checks
those persisted heads with Git ancestry and never infers a merge from a missing worktree or an
arbitrary branch name. A provisional dispatch is tied to its root-reservation call id and remembers
the delivered entry it displaced; a confirmed launch failure without a bound child rolls back only
that provisional assignment by restoring the previous delivered head or removing the entry before
the reservation is released, while stale deliveries or rollbacks cannot overwrite newer state.
`integration-review` becomes eligible only in the change worktree with a
non-empty fully checked plan, a matching committed portable task-review PASS for every checked
task, settled task reviews, a current whole-spec PASS, every dispatched lane included, no
unresolved Git index entries, and a completed resolution for any outstanding conflict. Automatic
admission, explicit starts, due rows, restart recovery, the agent archive gate, backlog
automation, and status all share this decision; admission re-evaluates readiness inside the
critical section so a stale scan cannot start a premature round. Independent changes review
concurrently and duplicate starts coalesce on one obligation; `reviewAutostart: false` reports the
eligible due row without launching a reviewer.

The frozen integration snapshot captures `reviewedHead`, `baseRef`, `baseHead`, and, when a
conflict is outstanding, `resolutionRevision = { head, conflictAt }` from the merge state; nothing
is read from a later branch head at publication. A pending conflict is identified by its
`{ baseHead, branchHead }` pair and enters live/settled coverage, scheduler and queue identity,
resume selection, and settled status. An earlier equal-digest PASS, a superseded in-flight run,
or a verdict-less predecessor for another resolution covers nothing. Focused integration review
is allowed at an equal digest when the outstanding conflict resolution is not covered, including a
verified empty tree diff; it still requires the same frozen plan, complete non-binary comparison,
prior reviewed tree, complete prior finding inventory, and the 200-path / 400-line / 32 KiB
bounds, otherwise the round is full. Focused integration uses the same P0-only acceptance plus the
conformance rule: a focused integration PASS must close every prior P0, contain no new P0 or
blocking conformance gap, and carry the complete current conformance ledger; rows affected by the
diff are re-verified against the current tree, unaffected rows may retain prior evidence, and a
dropped, duplicate, unknown, or evidence-free row is invalid output with no PASS. A prior record
without a valid ledger or a changed expected-ID set selects a full round. Open and new non-blocking
P1 observations are permitted and recorded; every open prior finding keeps its original recorded
severity through `FINDINGS` and `PASS`, and an attempted downgrade is invalid output.

The integration record is published first; only then, under the serialized merge-state update,
is `review-required` cleared when the PASS binds the exact recorded conflict, the resolution
commit covers the attempted branch and base, the reviewed inputs are current, and no newer
conflict arrived. `FINDINGS`, `ERROR`, cancellation, stale evidence, restarts alone, and clean
retries leave the obligation open. A covering PASS written before a crash is reconciled with the
same checks. The agent archive gate and `workflowsReviewStatus.integrationPass` require the
current covering PASS. For a complete non-empty plan the agent archive additionally requires an
all-`met` conformance ledger covering the current expected IDs and bound to the current plan and
worktree digest, independently of `openspec/review-approval.json` (including `archiveGate: false`).
A missing, stale, malformed, old-schema, or gap-carrying integration record is refused with the
fresh integration-review remedy. The user-clicked archive remains the explicit override and grants
no merge permission; archived history is untouched.

`workflowsMergeGate.authorize({ workspace, change, branch, base })` is the fail-closed final
decision. It verifies current task/spec/lane readiness, task and whole-spec prerequisites,
committed reviewed inputs (including verified clean automatic base merges, even when they change
owned paths), archive transitions, conflict coverage, an automatic merge result for the exact
pair, and re-reads both heads before returning `{ ok: true }`. A clean verified merge, base
update, standard archive, or exact verified archive → automatic base merge → unarchive chain
preserves the PASS; any unreviewed commit, implementation/plan edit, resolved conflict, or
unverified transition requires a fresh round. Base updates go through `workflowsMergeGate.baseUpdate` (which delegates to
the durable managed base-update path and records `review-required` before aborting a real
conflict without moving the branch). A confirmed conflict replaces any prior conflict identity.
Recovery aborts only its own confirmed attempt whose readable `MERGE_HEAD` equals the pinned base
head; a foreign or unreadable `MERGE_HEAD` is left untouched with a blocking recovery obligation
and further merges are refused until the external merge state is reconciled. The lead's
pre-execute gate parses bounded managed merge
commands: unsafe or ambiguous merges are denied, lane assembly is untouched, base updates use the
service, and a final change merge is authorized against the exact pair before the tools/execute
wrapper runs the pinned merge only if both heads still match. Missing/stale evidence, moved heads,
or an unavailable service executes nothing. `workflows status` (and the review status service)
reports the durable `ready` or `review-required` state. Manual merges outside the engine bypass
this boundary and must be reported as such.

Recovery uses the run tools with explicit identifiers. Start a fresh round after readiness is
restored with `workflows(action: "start", definitionId: "integration-review", change: "<change>")`;
an explicit start never reuses a historical `PASS` that lacks a valid `reviewedHead` binding.
Read that run with `workflows(action: "status", runId: "<runId>")`. Resume a specific interrupted
or blocked run with `workflows(action: "resume", runId: "<runId>")`, which still requires current
readiness and conflict coverage. If `merge.json` is corrupt or unreadable, status reports
`review-required` with the bounded diagnostic and the remedy to repair the workspace merge state
and retry; it never reports `ready`.
## Review latency hardening invariants

- Automatic review starts capture `requestedAt` when the originating event enters the Host, before preparation, admission waits, or resume work. Preparation and recovery finalize coverage with separate observations: `coverageAt` records the verified check, while `settledAt` is stamped only after the settlement write succeeds. A failed verdict write leaves `verdictAt` unknown; failed settlement writes leave `settledAt` unknown. A retried attempt clears the previous runner's activation before starting its own.
- A single review start binds its preparatory run listing to the store revision read before the listing; a read that crosses a write is discarded, and the pinned listing is reused for candidate selection and live coverage instead of listing the store again under the shared hold.
- Deterministic completion verifies the originating run's reviewed unit before settling `complete-review`: a section's checked-task set must match its signed reviewed set exactly, and an individual task must still exist and be checked. A replaced, unchecked, or deleted task keeps completion open. The completion step must resolve to effective ownership `own`; a deferred step is never settled automatically. Completion waits for any in-flight approval publication or rollback transaction to finish, so a temporary approval is never coverage. Stop, disposal, session generation, archive state, and run generation are rechecked before both the coverage write and the final settlement write.
- The approval watcher derives the change name from `openspec/changes/<name>/reviews/<file>` (the filesystem event kind is not a change name). A recovered or waiting run therefore settles without a turn close when the final required approval appears. The regression snapshot workload is separate from the representative completion acceptance: the latter uses at least 20 real Host task-review starts with controlled reviewer `PASS` outcomes and independent final approval publications, failing if any durable settlement is missing.
- A Git root that cannot be proven is `repo-root`, never `scratch-ignore`; scratch classification applies only after the repository root is established. Multi-step status projects the executing open or blocked review step, and both signed read routes revalidate run id, definition, session, change, unit, unit key, and covered set before exposing diagnostics.

## Review disposition, repair handoff, and exceptional rounds

Every review unit derives one disposition from the authoritative record, its
current applicable binding and coverage, and authenticated live coverage:
`approved` (a matching accepted `PASS`, reused with zero activations), `live`
(authenticated live coverage), `needs_repair` (current `FINDINGS`), `review_error`
(current terminal `ERROR` such as `invalid-output`), or `due` (no approval, live
coverage, or applicable blocking settlement). A stored `PASS` rejected by its
evidence contract (for example a section `PASS` whose covered task lacks a
committed portable approval) is not a settlement and does not suppress an
eligible round. Task or section bindings compare `scopeDigest` when recorded,
otherwise the applicable reviewed digest and checked-task coverage; a changed
owned source file reopens an unresolved non-`PASS` unit while an unrelated file
outside the owned scope does not, and an accepted `PASS` remains historical
after later source writes. An integration verdict also binds the required
conflict resolution revision. An upgraded single-task section with no section
record yet consults its current task-scoped `FINDINGS` or terminal `ERROR` at
its original binding.

An ordinary review dispatch — model, managed, batch, close, trigger, recovery,
adoption, or an unconsumed explicit retry — starts no reviewer while a current
`FINDINGS` or terminal `ERROR` binds unchanged inputs. Only changed reviewed
inputs, coverage, task text, or conflict revision restore eligibility, or a
direct owner-authorized exceptional round. The guard is evaluated at admission
and again under the scheduler's admission synchronization immediately before
provider activation. A start, transport, or discarded-input `ERROR` that
produced no verdict keeps its bounded retry behavior.

`workflows(action: "start", ..., requestOwnerOverride: true)` is valid only for
one explicit review unit of one review definition; it is rejected for batch
starts, other actions, non-review definitions, and task-scoped starts without a
single explicit task or section selector. When a current non-`PASS` settlement
would suppress the start, the host asks the owner directly through the question
service and names the unit, verdict, and unchanged digest. The one-use
authorization binds workspace, session, change, rule, phase, unit, covered
task ids, digest, optional scope digest, and the settlement fingerprint; it is
revalidated before consumption and again before activation. Denial, timeout, an
unavailable question service, stale binding or settlement, restart loss, stop,
or replay activates nothing; a matching `PASS` or live review still takes
precedence and an exception never creates approval or readiness.

An exceptional round that ends without a new verdict (exhausted retries, host
restart, cancellation after activation, disabled queue, restored inputs,
discarded input, or malformed output) preserves the prior blocking `FINDINGS` or
terminal `ERROR` byte-identically, keeps the failure diagnostic on the run,
publishes no replacement `ERROR` record, and still suppresses the next ordinary
start until reviewed inputs change or the owner confirms a new attempt. Before
its first portable approval write the exceptional round persists durable
rollback data (`.dsh/workflows/pending-publications.json`) for every approval
it may create or replace; failure to persist it writes no approval and keeps
the prior verdict. The new local verdict record commit is the commit point. A
failed or interrupted publication restores prior bytes only for destinations
still owned by that attempt, preserves newer successor approvals, defers an
unreadable destination while blocking completion coverage, integration
readiness, and managed merge, and fails closed on an unreadable or malformed
journal. Rollback stays unfinished and keeps its journal entry while the Git index still contains an
approval from the interrupted publication, including after the working file is restored from the
index; recovery never modifies the index. The exceptional round also refuses before its first portable write
unless the repository pre-commit staged-approval guard is selected and
verifiable; a clone without the hook gets the `pnpm hooks:install` remedy.

A current `FINDINGS` unit is a repair handoff: the close is allowed with no
message, no `VIOLATION`, and no approval while the findings remain visible and
the unit stays unapproved. A close with only live or `needs_repair` units
(and no independent checkpoint, verification, or other obligation) is allowed
silently; uncovered units and terminal `ERROR` units keep their bounded refusal
handling. Completion coverage, archive authorization, and managed merge still
require a current `PASS` for every checked task. Every `FINDINGS` presentation
names unit, verdict, digest, record, and finding counts, directs the lead to
repair reproduced P0 blockers and blocking conformance gaps, defer only
non-blocking P1 observations in local review records, and re-review only after
the reviewed inputs change; it never offers an ordinary fresh-round command as
an equal alternative, and the owner exception remains a separate host-mediated
action. A terminal untouched
`ERROR` names its failure class, digest, and record without offering an
ordinary retry. The pre-commit staged audit refuses staged portable approvals
covered by pending exceptional-publication rollback, requires added or modified
indexed approvals to match the currently accepted on-disk bytes (matching bytes never override a
pending rollback, including after restore from the index), maps archived paths to their change, and
fails closed on unreadable evidence. A manual
archive completes pending rollback for the change before moving its directory and refuses the move
while the interrupted approval remains staged in the index;
a downgrade must complete recovery under this version and verify no pending
rollback remains before an older bundle reads portable approvals.

An all-suppressed `workflows(action: "start", all: true)` report states that zero reviews
started, keeps every suppressed unit's identity and stored disposition, and gives
disposition-specific next guidance: repair current `FINDINGS`; for terminal `ERROR`, use
operator-confirmed recovery for a confirmed `CYBER_POLICY` refusal or the separate
host-mediated owner exception for `invalid-output`. It never recommends retrying close,
repeating the batch start, or an ordinary unchanged review, and grants no approval,
`VIOLATION` release, or protected-operation authority.
## Event-loop latency invariants and self-repair

- **Zero-latency handler invariant.** A Workflows DSH event handler must never await file-system or network I/O, Git, run-history verification, recovery, due-state loading, workspace admission, reviewer/publication work, or another session. Its own work is limited to in-memory lookups, bounded counters, invalidation and enqueueing a compact event for a background worker, then calling `next()` or returning a decision prepared from in-memory state. The measured handler budget is microseconds to low single-digit milliseconds, with a hard ceiling of tens of milliseconds; seconds or minutes are a P0. `void asyncFunction()` does not satisfy this invariant when its synchronous prefix does heavy parsing, signing or full-directory work.
- The background worker owns recovery, verified history, Git fingerprints, evidence/plan parsing, due/trigger seeding, reviewer dispatch and persistence. Gates consume prepared state bound to a store/definitions/turn revision: ordinary observations and prompt/status surfaces may use the last verified value and refresh in the background; protected commands fail closed immediately when authority is stale or not prepared, never waiting seconds for it. After a restart or cold cache the session stays usable while the worker catches up.
- Any hang of ordinary agent sessions while Workflows is enabled is a P0. A hotfix may not be called complete from a narrow hook test: reproduce and re-verify the full `pre-step -> tool -> result -> next step -> turn close` lifecycle across multiple concurrent sessions, with a large run store and a held admission lock, while the live plugin is disabled for development.
- Workflows must be developable and reviewable without relying on its own live gates. Use repository tests, isolated fixtures and independent review while the plugin is off; only enable it in the owner profile after the full acceptance pass.
- Release validation cannot be skipped for a hotfix or recovery, except the affected-module Vitest step under the automatic rc release policy in [releasing.md](releasing.md#release-candidate-test-policy). Never add skip-validate markers, conditional `validate` jobs or manual tag/Release publication; any other failed or skipped validation blocks publication.
- The 7.7.0 responsiveness redesign delivers the nonblocking observational event lane and nonblocking pre-step recorder/phase telemetry. The follow-up engine migration moves operational state to short transactions, runs history/recovery/Git/review work in a background worker, and replaces coarse observation waits with per-event sequence boundaries; run its load and crash-recovery matrix before that migration ships, and keep the plugin off until the full acceptance passes.
- Cold-start recovery, stranded-review adoption and the turn-start Git fingerprint are scheduled off the `pre-step` critical path; a large run store no longer delays the first model step. Recovery uses bounded parallel verification and skips retention reads when no run is expired and the store is under budget.
- **Low-latency execution invariant.** Zero-latency handlers are necessary but not sufficient: Workflows must also minimize the real time from a trigger to an actionable result (`trigger-to-actionable-result`), including queueing, snapshot/digest preparation, reviewer activation and execution, evidence publication, gate readiness and retry/recovery. Warm engine overhead has a p95 budget of 1.5 s (p99 4 s); cold incident-shaped snapshot preparation targets p95 5 s/p99 10 s; warm inputs target p95 50 ms, incremental snapshot p95 500 ms, activation p95 500 ms, evidence-to-gate p95 50 ms and gate-to-next-step p95 100 ms. Full-run targets include task review p95 45 s/p99 90 s, lane/section/spec review p95 90 s/p99 180 s and integration review p95 180 s/p99 360 s; provider time stays user-visible and is reported separately.
- Execution acceleration uses one incremental worktree index/digest per worktree, content-addressed immutable snapshot reuse, manifest/diff copying, single-flight shared preparation, a dependency graph that overlaps independent history/Git/digest/evidence/context work, conservative predictive prewarm (never evidence, PASS or authorization), critical-path priority boosts for blocking review/integration/close work, review batching/section deduplication and minimal sufficient reviewer context with measured model queue/TTFT/tokens/tool calls. A faster model or reduced context is admissible only after proving equivalent P0/PASS/repair/re-review quality; none of these mechanisms may skip a trigger, truncate mandatory inputs, lose evidence or weaken a gate.
- End-to-end execution SLOs are verified by an isolated reproducible incident-shaped benchmark (including the 5,901-file/62.8 MB and one-file/large-dirty-tree snapshot cases, 2,149/10,000 runs, held locks, multiple sessions/processes, cold/warm snapshots, retries and recovery). Any phase/full-run SLO regression, missing or duplicate trigger, partial snapshot, lost evidence or weakened review blocks release validation; release validation must not skip this benchmark.

## Zero-latency runtime contract

The sections below define the contract of the `zero-latency-workflows-runtime` change (design D2–D6 and D9–D10). The change is archived (48 of 48 tasks complete; requirements synced into the main workflows spec). Each section states what the source actually implements. At HEAD the modules under `packages/plugin-workflows/src/host/runtime/` (event/decision/receipt contracts, bounded event intake, HMAC journal, projections, scheduler, leases, projection exchange, coordinator, worker runtime and host bridge, owner-intake retry, run acceleration, shadow comparison and execution metrics) and the host-side modules (`mutation-receipts.ts`, `protected-execution.ts`, `shadow-observation.ts`, `review/snapshot-cache.ts`, `review/worktree-index.ts`, `review/preparation.ts`, `review/reviewer-efficiency.ts`, `review/dependency-preparation.ts`, `review/host-preparation.ts`) exist with unit and multiprocess suites. Handler own-work spans, the queued submitted receipt path for `workflows` mutations, prepared review-input invalidation and the host review-preparation orchestrator are wired into the plugin: the live review-start path prepares through the dependency graph, re-verifies fallback freshness (mutation epoch and current change digest) and awaits cancellation cleanup, and a checked task triggers low-priority prewarm of shared index/history without creating snapshots, leases or authority. The host rule reducer is not wired: `submitRuntimeEvent` in `src/host/index.ts` is a no-op and `HostRuntimeBridge` is imported only as a type, so runtime events, durable projections and the runtime guarded executor do not drive live gates yet. The shadow observer, `ProtectedExecutor` and owner-intake retry queue have no live host call sites: live owner-intake protected-gate wiring was attempted and reverted after P0 review findings, so the module remains isolated. The scoped mutation receipt API route and mounted `MutationReceiptsSection` now render submitted/accepted/pending phases, wait reasons, elapsed and cancel availability; receipt list polling runs only while the view is visible and has pending receipts.

### Turn-close preparation and delivery

Both `agent/turn-stopping` observers do bounded in-memory work only. The first registers a stop observation once through the short registration queue; the second checks the stop signal, turn and session generation and returns a current allow, refusal or waiting-close directly, or submits a bounded passive pending readiness diagnostic (`workflows state is being prepared automatically; close preparation is automatic and no action is needed`) on each unresolved close while that preparation remains pending, stopping at its deadline or terminal outcome. The diagnostic never instructs a retry close, never names `workflows start` as a close remedy and never implies a tool call is required; permitted repair work may continue and concrete repair or operator guidance comes from the settled review disposition. Neither waits for readiness, a timer or the admission lock. A close preparation is keyed by normalized workspace, session, turn and session generation, with `idle`, `preparing`, `ready`, `failed`, `cancelled` and `superseded` states, attempt ownership, external revision, phase progress, deadline, cancellation and terminal outcome. An unchanged retry joins the current attempt and deadline; genuine invalidation supersedes obsolete work without extending the logical close deadline, and late publication, a timer or cleanup cannot clear or publish over a successor. Before evaluating the close, the background preparation captures the session's already-issued record tickets and waits only for that captured boundary, bounded by the remaining deadline and cancellation; records queued later do not extend it. Significant observation applications (including stop observations and `fs.change`) share one per-session application FIFO, while the short registration queue never awaits that heavy work. Every record ticket therefore reaches one terminal outcome (`applied`, `skipped` or `failed`) and advances the captured boundary; a failed significant application is recorded as a gap and re-applied in order within the remaining deadline before the close gate relies on that boundary. Ordinary `tools/result` observations remain in the diagnostic fast lane, continue to be journaled with their `callId` and `ok` fields while an earlier `fs.change` or close preparation waits for admission, and an actual stop-created run precedes its gate evaluation. Each genuine stop observation carries the attempt's cancellation signal: Stop and disposal cancel its admission wait, automatic start, shared Git/settlement fact work and pre-write checks. The preparation deadline cancels its admission wait, automatic start and pre-write checks and stops publishing, while an in-flight shared file-fact computation may finish so a later close can reuse it. Superseding a preparation because of genuine activity leaves the stop observation's own trigger application running.

Every close preparation has one 30-second deadline from its initial request, including the captured record-boundary wait, queueing and workspace admission waits. At expiry the preparation becomes a retained failed preparation with its terminal outcome; Workflows publishes one session-scoped, bounded `closeWarning` (turn, phase, elapsed time, the single-source 30-second `timeoutMs`, processed and total involved changes, queue wait, termination reason and the oldest incomplete significant record ticket holding a pending `record-wait` with its kind, age and bounded redacted identity when available, or `blockingTicket: null` when none is attributable) to health and the read API, appends one `agent/turn-close-timeout` journal record when storage is writable, and delivers one diagnostic steer to the still-live root turn through a `workflows-gate` message. At most one timeout warning steer is delivered per turn; a later expiry after genuine activity in the same open turn updates the retained journal, health and API details with the latest phase and blocking ticket without a second warning message, and a new turn has its own warning allowance. Stop, disposal or replacement cancels preparation and revokes unclaimed gate messages, and an already stopped turn gets no warning. The warning is diagnostic only: it does not approve reviews, checkpoints or verification, and the next unchanged synthetic close consumes the retained failed outcome without a new preparation or pending readiness diagnostic. Expiry lifts only the preparation hold; current independent checkpoint, verification and run-step decisions keep their own evidence rules and budgets, a fully live-covered review remains a silent waiting close, and mandatory reviews remain due across turns. A close result is sealed as soon as rule evaluation establishes it: the optional prompt refresh is started off the awaited decision path, and an established independent refusal is delivered once through the same ownership- and generation-checked submission step even if the refresh is still unfinished, with shared refusal budget charged only on actual submission and timeout warnings spending none. Genuine activity or a later turn restores fresh preparation and clears the current warning without a reload, while historical timeout records and unfulfilled outcomes remain readable.

Shared review refusals use one per-turn cap. Pending readiness diagnostics are outside that cap: each unresolved close while a preparation remains pending may receive the diagnostic until the deadline or terminal outcome, and reading capacity or delivering the diagnostic neither spends nor fixes or tightens the cap. Only a still-current actual refusal submitted to the agent is charged; a stale proposal, a capacity read and an unrelated non-refusing definition neither spend nor fix or tighten the cap. When a current shared-budget obligation requiring refusal is discovered, its configured `maxBlocks` becomes the effective cap if smaller, before delivery capacity is checked, and all actual shared refusals already submitted in the turn count against it. A later larger limit, replacement preparation or another refusal site cannot restore capacity; reaching or exceeding the cap submits no further shared refusal, the obligation remains due, and a new turn starts a fresh cap. Independent checkpoint, verification and run-step budgets are unchanged.

Pending-close and timeout continuations are delivered as user messages with source `{ kind: 'workflows-gate' }` and a unique message id, registered with their workspace, session, turn, session generation, kind and preparation attempt. `agent/pre-step` recognizes a synthetic continuation only from that exact message source and id, consumes the association once, and requires the recorded generation and preparation attempt to match the active preparation. A close continuation is not identified by matching steer text or by absent text. A synthetic step does not advance external activity, so repeated active `turn.stopping` evaluations such as `retro` record `dedupe` without invoking a run starter or creating a duplicate run, and the existing checkpoint obligation identity is preserved when a `retro` run is cancelled inside the same logical close. Only genuine user input from a `user` or `user-question-reply` producer, a confirmed workspace mutation (including a successful Git commit, but not arithmetic expressions, dry runs or read-only commands) or an actual run creation/transition invalidates freshness and triggers a new evaluation; service notifications, read-only/status tool calls, a pre-step with no new user input and an all-suppressed `workflows start all:true` batch (`0 started`, only stored dispositions) do not advance external activity, invalidate the current preparation or open a new 30-second deadline. A read-only call that crosses the checkpoint-required applicability threshold retains that original deadline: the same logical close re-checks current applicability and reuses shared heavy facts, so a ready decision for earlier inputs cannot bypass the newly applicable `retro` obligation. The warning text and details render that same 30-second value and never pair `30s` with a different timeout value. The synthetic guard is separate from normal trigger-key release: `forgetSettledTriggerKey()` still frees accepted keys of cancelled or failed runs, so an explicit review retry remains eligible, and a failed `task-review` run remains evaluated for completion coverage until a new `PASS`; timeout or retry suppression never supplies that approval.

At each close attempt Workflows records preliminary applicability facts from the originating root turn's already-observed pre-step, tool-result and workspace facts in memory, including observations still awaiting admission; only an actual deadline expiry promotes them to expired obligations. It applies the existing checkpoint-required and code-write rules to identify applicable `retro` and `verify` obligations even when no run exists or admission remained held; no store read, trigger evaluation or run starter is required. Each captured obligation retains its workspace, originating session and turn, deterministic obligation identity, applicability context and evidence independently of preparation cleanup. Preliminary facts that never expired are cleared by early idle, an unchanged synthetic retry, Stop, disposal or a later turn and never become historical timeout failures. While the originating turn remains open its genuine activity can still satisfy or invalidate the evidence, and the latest write/check evidence is captured before metrics switch to another turn; review timeout records no `PASS`, `VIOLATION`, settlement or cancellation for it.

When the originating turn actually ends while an expired close preparation remains unresolved (observed at the next turn boundary, idle or session disposal), each still-applicable, unfulfilled obligation frozen by that real expiry is finalized at most once with the visible failure reason `unfulfilled (close preparation timeout)` and its prior violation history. An unchanged synthetic retry does not finalize or end the turn. An existing authenticated run and its open step are transitioned to `failed`; when no run exists, Workflows writes the authenticated historical run and step directly in those terminal failed states, preserving the originating identity, context and evidence, without activating or invoking the run starter. These records are not `PASS`, `VIOLATION`, cancelled, `completed` or `not-applicable`. If admission or storage is unavailable, the outcome is queued idempotently by obligation identity in a host-authenticated durable store independent of run files, retained across preparation cleanup and reloaded after a Host restart without another event; frozen unfulfilled historical obligations take precedence over ordinary session-end interruption while unrelated runs remain resumable. A background drain prepares authenticated history and its revision proof outside admission, then under admission revalidates currency and obligation identity, updates an existing run under its lock or writes one historical record per identity, and treats a matching persisted timeout failure as a no-op. Closed timeout identities are checked before delayed trigger work, run advancement and `not-applicable` cleanup, so expired work cannot be created, resumed, reactivated, duplicated or reclassified from a later turn's metrics while that outcome is retained, and a matching persisted timeout failure cannot be advanced as active work or rewritten by a repeated persistence attempt. Later genuine work gets fresh obligations; an empty later turn neither reopens old ones, supplies their evidence, silently approves them nor inherits their preparation hold, while mandatory reviews remain due across turns and are re-evaluated under their existing coverage, digest and approval rules after recovery without a reload.

**Status at HEAD:** immediate delivery, single owned preparation, separated registration and significant-application queues with terminal record tickets and failed-observation reconciliation, sealed close results charged on actual submission, causal record-boundary waiting, synthetic gate-message identity, passive pending readiness that never asks the model to retry closing or start a tool, no-progress non-renewal for read-only steps and all-suppressed batch starts, terminal timeout warnings with single-source 30-second deadline and blocking-ticket attribution, shared cap selection/tightening, expired-only obligation finalization, queued timeout-obligation persistence and condition-fact reuse are wired in the live Host paths; `journal.ts`, `health.ts`, `api.ts` and the client surfaces carry the bounded diagnostics and warning. Multi-session handler and lifecycle coverage includes the isolated 2,149-run harness, held admission and timeout regressions, including actual sequential ordinary listener return budgets (p95 2 ms, maximum 10 ms) alongside close budgets (p95 5 ms, maximum 15 ms); the production recorder enforces hard ceilings while the tests assert the latency percentiles as noted under Handler own-work budgets. Review admission prepares authenticated history proof, selection, settlement, readiness, digest, conflict identity and candidate coverage outside workspace admission and the run lock, selecting eligible live candidates before any whole-scope digest so empty coverage costs no digest and no extra admission cycle. One final admission hold revalidates the checked revision, plan and conflict identity, evaluates live coverage on refreshed history (including candidates that appeared during preparation), refuses partial overlap naming the covering run, and reserves or publishes the run without releasing admission between that check and the write; moving inputs re-prepare within the remaining deadline or refuse safely. Recovered-run reconciliation and direct review resume prepare their authenticated history, record, readiness, conflict, worker and Git evidence outside admission and the run lock, then revalidate the current run's status, generation, `updatedAt`, proofs, cancellation and live coverage under both locks before publishing; complete coverage names or reuses the live winner and partial overlap names the covering run. Per-acquisition queue wait and actual hold are measured separately, with delayed preparation or activation not contributing to hold time.

### Handler own-work budgets

A Workflows DSH event handler validates stop and session/turn generation, updates bounded in-memory state, matches compiled triggers or prepared decisions, and submits a compact event. It never awaits filesystem, Git, network, recovery, history verification, due loading, admission locks, snapshot/digest work, reviewer activation or publication. Own work is measured per handler excluding `next()`, the requested tool execution and separately recorded bounded lane-guard suspension; event-loop lag and GC are measured separately with the full call time.

| Handler                                              | Own work                                                                                                                          | p95   | p99   | Hard ceiling |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- | ------------ |
| `agent/pre-step`                                     | stop/generation check, bounded turn/step state, owner/turn observation submit, prepared early-lane lookup                         | ≤2 ms | —     | 10 ms        |
| `tools/pre-execute`, `tools/execute`, `tools/result` | compact classification, compiled trigger match, prepared gate/lease lookup, write/check/tick counters, invalidation, event submit | ≤2 ms | —     | 10 ms        |
| `agent/turn-stopping`                                | current prepared close-decision lookup, turn/generation/stop check, prepared steer or safe refusal                                | ≤5 ms | —     | 15 ms        |
| protected/gate lookup (`gate.lookup`)                | O(1) in-memory prepared decision lookup                                                                                           | ≤2 ms | —     | 10 ms        |
| `workflows` mutation receipt (`workflows.mutation`)  | validate compact arguments, submit request, return the submitted receipt                                                          | ≤2 ms | ≤5 ms | 20 ms        |
| `workflows` status read (`workflows.status`)         | bounded prepared status projection read                                                                                           | ≤1 ms | ≤3 ms | 15 ms        |

A repeatable ceiling breach is a P0 and blocks acceptance; Workflows work taking seconds is a P0. A `void asyncFunction()` whose synchronous prefix does heavy parsing, signing or directory work still counts as handler work.

**Status at HEAD:** `runtime/spans.ts` defines `HANDLER_BUDGET_MS` and `HandlerLatencyRecorder`; `src/host/index.ts` wraps every DSH handler through `measuredOn` (`measureWithNext` excludes `next()`, `measure` for non-next observers) and records `gate.lookup`, `workflows.mutation` and `workflows.status` through `measure`/`measureAsync`. Each `HandlerSpan` carries `ownWorkMs`, `excludedNextMs`, `excludedGuardMs`, `budgetMs`, `exceeded` and is exposed through the test-only `WorkflowsObservers.handlerSpan` sink (production passes none); `handler-spans.test.ts` verifies own-work-only flags, `next()` exclusion and throwing-observer containment. The recorder enforces the hard-ceiling column; the combined isolated load harness and lifecycle suites in `test/runtime/turn-close-isolated.test.ts`, `turn-close-budget.test.ts` and `turn-close-repair-*.test.ts` assert the latency budgets (ordinary listeners p95 ≤ 2 ms/max ≤ 10 ms, close p95 ≤ 5 ms/max ≤ 15 ms), held admission, timeout and recovery behavior (tasks 1.1, 1.4, 1.5, 5.2). `workflows.mutation` now returns the submitted receipt through the host `WorkflowMutationQueue`; background admission still runs the synchronous start/resume/cancel paths in the plugin host rather than in the runtime worker (task 4.2). Two live paths still exceed the intended contract: a cached protected `tools/pre-execute` decision awaits `protectedInputFingerprint` (worktree digest plus a directory walk) before `next()` (task 3.3), and `workflows.status` awaits its authenticated run lookup (task 3.3). Bounded lane-guard readiness waits are recorded separately in `excludedGuardMs`; classification, scheduling and resumed decision checks remain in `ownWorkMs`. `agent/turn-stopping` returns immediately with a current prepared decision or one bounded pending diagnostic; it never waits for readiness, a timer or the admission lock. The immediate close decision, owned 30 s preparation, timeout warning, synthetic retry identity, shared refusal cap and unfulfilled-obligation handling are described under [Turn-close preparation and delivery](#turn-close-preparation-and-delivery). Journal bounds, counters and writability are described under [Status and read-only diagnostics](#status-and-read-only-diagnostics). The admission file lock releases its local queue on timeout, cancellation and every failure path; every acquisition and reacquisition measures queue wait separately from the actual hold, and review preparation releases admission before snapshot creation or reviewer activation.

### Stale, PENDING and DENY decisions

Prepared decisions (`PreparedDecision` in `runtime/contracts.ts`) carry `verdict: ALLOW | DENY | PENDING`, a reason, `boundaries`, `operationFingerprint`, `expiresAt` and an optional `authorizationId`. A decision is usable only when the verdict is `ALLOW`, it is unexpired (`expiresAt > now`), scope, operation and fingerprint match exactly, `authorizationId` is non-empty, every boundary matches current state, and `evaluatedThrough` is at least the request's frontier. The boundaries are `evaluatedThrough`, `workspaceGeneration`, `runtimeEpoch`, `definitionsRevision`, `storeRevision`, `changeRevision`, `evidenceRevision` and `ownerFrontier`. Missing, stale, expired, contradictory, hash-invalid or unproven state never becomes `ALLOW`.

| Operation                                                               | Current prepared decision                                                                 | Not-ready, stale, worker behind or degraded                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary tools, observations, prompt/status reads                       | use the last verified projection; refresh in the background                               | proceed immediately; mark stale and reconcile in the background                                                                                                                                                                                                                                                                                |
| Turn close (`agent/turn-stopping` required gates)                       | return the prepared allow/steer or waiting-close directly                                 | immediate safe steer or the bounded passive pending readiness diagnostic (`workflows state is being prepared automatically; close preparation is automatic and no action is needed`) on each unresolved close while preparing (none after deadline/terminal outcome), one request per generation, never wait or silently allow; user Stop wins |
| Archive, managed merge, `update_goal` completion, `workflows` mutations | `ALLOW` only with the exact current prepared decision plus a one-time authorization/lease | immediate structured `PENDING` or `DENY` with a reason and no mutation; a cached decision is never a blind allow for an ordinary tool                                                                                                                                                                                                          |
| Owner-intake-dependent operations                                       | use prepared intake state                                                                 | pending, retryable or unresolved event poisons only its own identity and dependent protected actions; retry in the background; another event's success never clears it                                                                                                                                                                         |
| Review dispatch/start                                                   | reuse prepared request/run state or queue a background job                                | immediate submitted/pending result; never wait in a handler; a cancelled request never activates a late reviewer                                                                                                                                                                                                                               |
| Definitions load                                                        | a ready or successfully empty catalog is published with its revision                      | loading and failed states are distinct from empty; protected commands fail closed immediately; a successful background reload restores authority without restart                                                                                                                                                                               |
- **Authoritative boundaries.** A decision is bound to the workspace generation, runtime epoch, definitions/store/change/evidence revisions, owner frontier, `evaluatedThrough` and the exact operation fingerprint. Host invalidations happen synchronously on a relevant write, check, stop, new owner event, revision mismatch or catalog reload, so an affected decision immediately stops matching. An archive authorization never grants merge permission.
- **One-time consumption.** A protected authorization is bound to one operation fingerprint and owner generation, is consumed once, and is invalidated by any relevant write, stop or ownership change. Stale-epoch writes are fenced; only the current lease owner may commit. If the host cannot defer or safely carry a protected action to the executor, the original request is refused immediately for a prepared retry, never allowed from a cached decision.
- **Pending retry.** `PENDING` and `DENY` refusals carry a bounded retryable reason, and the caller retries the same operation while the runtime prepares in the background. There is no unbounded polling inside a handler; pending age and queue depth are observable, and Stop cancels waiting work.

**Status at HEAD:** `preparedDecisionAllows` and `ProjectionStore.lookupDecision` implement the exact-boundary, expiry, verdict, fingerprint and `authorizationId` checks and refuse while definitions are not ready/empty, mandatory intake overflow is unresolved, or runtime/definitions/store revisions moved; `contracts.test.ts`, `intake-projections.test.ts` and `projections-read-model.test.ts` cover expired, wrong-fingerprint, wrong-scope, missing-authorization, stale-boundary/revision, poison isolation and failed-versus-empty catalog cases. `lookupDecision` is read-only and does not consume an authorization, and it does not reject on a poisoned event: the runtime guarded executor that consumes authorizations and the per-event poison-to-protected-decision refusal are planned and not implemented (tasks 3.6, 3.7). The live handlers carry partial equivalent guards with local prepared caches: turn close returns a prepared steer set or the immediate `PENDING_CLOSE_STEER`; `tools/pre-execute` caches a prepared decision keyed by operation and state revision, refuses with `workflows state is being prepared; retry the call` when missing or stale, and rechecks live protected inputs; managed merges and `workflows` mutations prepare in the background and refuse with a retry reason until ready. Change Lead writes resolve the current assignment and shared writing reservation in one authoritative guarded execution path without a call-ID-bound proof. `send_message` and tagged worker lane guards wait up to 1,000 ms in the original invocation for background preparation and fall back to the retry refusal only when unresolved; `tools/pre-execute` checks every target of recognized `write`, `edit` and `apply_patch` writes, and an external shell working directory counts as an escape only when a recognized write destination resolves outside the workspace. Host readiness preparation is scheduled from the early session background path. `OwnerIntakeRetry` (`runtime/owner-intake.ts`) implements durable per-event retry, poison isolation and protected-gate checks with unit coverage (`owner-intake.test.ts`; task 2.8 checked at module level), and `ProtectedExecutor` implements the guarded two-phase consume/revalidate path in isolation (not wired into live gates). Live owner-intake protected-gate wiring was attempted and reverted after P0 review findings, so `OwnerIntakeRetry` remains isolated with no live host call site: durable owner-intake retry live integration, per-event poison across turns/restart in the host, the unified host projection path and the runtime fail-closed path remain open (tasks 3.6, 3.7).

### `workflows` mutation receipts

**Result contract change (breaking for result consumers; delivered for hosts that provide `enqueueWorkflowsMutation`, with the legacy text fallback otherwise):** `workflows start`, `resume` and `cancel` validate compact arguments and return immediately, within the mutation-receipt budget above and before durable admission, snapshot/digest preparation, evidence or reviewer activation:

```json
{
  "ok": true,
  "requestId": "req_...",
  "operation": "start",
  "status": "submitted",
  "durable": false,
  "phase": "queued"
}
```

After the request is durably persisted, the runtime publishes an accepted receipt with the linked run, its first or resumed step when applicable, and the explicit phase:

```json
{
  "ok": true,
  "requestId": "req_...",
  "operation": "start",
  "status": "accepted",
  "durable": true,
  "phase": "admitted",
  "runId": "run_...",
  "stepId": "requirements"
}
```

`MutationReceipt` (`runtime/contracts.ts`) carries `ok`, `requestId`, `status` (`submitted`, `accepted`, `cancelled`, `failed`), `durable`, `phase` and optional `runId`/`reason`; `submittedReceipt(requestId, runId?)` returns `status: "submitted"`, `durable: false`, `phase: "queued"`, and `acceptedReceipt(requestId, runId, phase)` returns `status: "accepted"`, `durable: true` with `runId` and the phase. The host-side `WorkflowMutationQueue` (`mutation-receipts.ts`) wraps those helpers and adds `operation` to every receipt and `stepId` to an accepted start or resume (absent for cancel); a failed admission uses `ok: false`, `status: "failed"`, `durable: false`, `phase: "failed"` with a bounded `reason`, and a cancel before durable acceptance uses `ok: true`, `status: "cancelled"`, `durable: false`, `phase: "cancelled"`. Phases are `queued`, `accepted`, `admitted`, `preparing-inputs`, `snapshot-ready`, `activating`, `running`, `completed`, `failed` and `cancelled`; progress after acceptance advances monotonically only. `requestId` is the idempotency key: retries return the existing receipt or its linked run, an id reused for a different operation or target is refused (`request_conflict`), intentionally independent starts keep distinct request identities, and cancellation is accepted at every phase. `requestId` is accepted as a tool argument only for `start`, `resume` and `cancel`, not for the `all: true` batch form. The queue is bounded (defaults: 4 concurrent admissions, 128 pending requests, 1024 retained receipts), never starts admission inside the tool call, and `stop`/dispose cancels pending and in-flight submitted requests without publishing a late accepted receipt. A submitted receipt never claims durable admission or reviewer activation; admission errors and preparation/activation results arrive asynchronously through the existing Workflows representation and completion events. Event intake applies the same truthfulness rule: its `EventReceipt` reports `requestId` equal to the `eventId`, `status: "submitted"`, `durable: false`, `phase: "queued"`, and only journal persistence yields accepted state.

**Legacy fallback.** The queued receipt path is authoritative only where the host provides the capability to defer the mutation (`enqueueWorkflowsMutation` on the tool host): the tool returns the submitted receipt and admits on a background timer. When that host capability is absent, the tool keeps the synchronous legacy text result path; a protected action that cannot be deferred safely is still refused immediately for a prepared retry and is never allowed from a cached decision. The stage-1 API probe in the change design records the verified deferral capability and fallback for the pinned host.

**Status at HEAD:** the receipt types and helpers exist and are unit-tested (`contracts.test.ts`), and `EventIntake` issues the submitted in-memory receipt with `durable: false`; in the isolated runtime, `RuntimeCoordinator` persists the event through `RuntimeJournal` before applying it and advancing persisted/applied/settled watermarks. The host-side `WorkflowMutationQueue` (`mutation-receipts.ts`, `mutation-receipts.test.ts`) is committed and wired: the live host provides `enqueueWorkflowsMutation` from `src/host/index.ts`, the `workflows` tool's `start`/`resume`/`cancel` branches return the immediate submitted receipt and run admission on a background timer, the queue tracks idempotent retries by workspace/session request identity, cancels pending and in-flight requests on Stop/dispose, and maps run phases onto the linked receipt. When the host does not provide the capability the synchronous legacy text path remains. The host serves the session-scoped read-only route `/api/workflows/mutation-receipts` for one bounded `requestId` or a bounded redacted/validated list; `client/mutation-client.ts` and `client/mutation-receipts.tsx` mount `MutationReceiptsSection` in `WorkflowsView`, which renders phases, waiting reasons, elapsed and cancel availability and polls only while visible and pending. The accepted → preparing progression still relies on the synchronous run/advance/preparation paths inside the plugin host rather than worker jobs, and receipts and retry identities are not persisted across host restarts. Duplicate-start request joins and Stop/dispose/cancel late-publication fencing are covered by queue, preparation and host tests (task 4.5 checked), while worker-backed admission/preparation remain open (task 4.2); `tools/pre-execute` still refuses `workflows` mutations with `workflows state is being prepared; retry the call` until authentication, definitions and recovery are prepared.

### Protected two-phase execution and revalidation

Protected side effects use two phases:

1. **Host phase.** The handler reads an exact current prepared decision and submits the request with its one-time authorization bound to the operation fingerprint and owner generation. It returns `PENDING`/queued immediately and never waits for the executor, a lock, Git or reviewer work. If the host cannot safely defer or hand the protected action to the executor, the request is refused immediately for a prepared retry.
2. **Executor phase (before commit).** Under the relevant cross-process lock, the guarded executor re-verifies lease/epoch ownership, expected revisions (store, definitions, change, evidence, operation inputs), required producer frontiers, ownership and the exact operation, inputs and expected heads. Git refs use expected-SHA or atomic transitions where supported; otherwise the transition is serialized and rechecked under the lock. On any mismatch it executes no side effect, invalidates the authorization and requires a new prepared request.

The authorization is one-time and invalidated by any relevant write, stop or ownership change. A sequence gap, mandatory-event overflow or unconfirmed or unreachable producer leaves the affected scope unresolved and forbids dependent protected authorization until reconciliation proves its fate; independent sessions continue. Stop fences the generation so a late worker result, snapshot or activation cannot commit or activate for a stopped turn. Archive authorization never grants merge permission, and `workflowsMergeGate.authorize({ workspace, change, branch, base })` remains the exact-pair merge authority.

**Status at HEAD:** the host-side prepared handoff exists in partial form. `agent/turn-stopping` delivers prepared close steers after rechecking external revision, cancellation, generation and disposal, and otherwise returns the immediate `PENDING_CLOSE_STEER`. `tools/pre-execute` checks cached decision state/store revisions and recomputes the live protected input fingerprint for archive, merge and `update_goal` before allowing. `tools/execute` prepares managed-merge classification and HEAD in the background, refuses while preparing, and rechecks owner, generation, workdir, classification, live HEAD and exact heads before running the pinned merge. Change Lead writes run the authoritative assignment lookup and shared writing admission in the guarded background execution path, rechecking stop, generation and canonical workspace before dispatch. `workflowsMergeGate.authorize` re-reads both heads before authorizing. A standalone in-memory `ProtectedExecutor` (`protected-execution.ts`, with `protected-execution.test.ts` at HEAD, not yet wired into the live host) implements `authorize`/`execute`: it consumes an authorization synchronously before awaiting `revalidate`, requires fresh evidence to match the exact binding (workspace, session, turn, generation, callId, owner, head, inputDigest, operation, fingerprint), rejects replay and concurrent reuse, burns the authorization on any mismatch, refusal or expiry, and supports `revoke`/`dispose` for stop, cancel, external activity and owner-generation changes. Live protected-gate wiring of `OwnerIntakeRetry` was attempted and reverted after P0 review findings; the module remains isolated with no live host call site (task 2.8 checked at module level). `ShadowObserver` and its parity/downgrade assessment are module-tested only (tasks 1.6, 5.3 checked at module level, not integrated into live triggers or rollback paths). Runtime commit-time revalidation in live handlers, lease-epoch fencing in live gates and required-producer-frontier checks are not wired yet: the multi-process `LeaseManager`/signed `projection-exchange.ts` layer is unit- and multiprocess-tested (task 2.10 checked at module level) and `ProtectedExecutor` is tested in isolation, but no live gate consumes either. Host integration, multi-process load verification, crash/fault acceptance and release validation remain open (tasks 3.6, 3.7, 5.1, 5.2, 5.4). The partial host guards are not a substitute for that acceptance.

### Full-lifecycle acceptance scenario

Acceptance replays the incident-shaped workload with Workflows' live plugin off and asserts both the zero-latency handler criterion and the execution SLOs. The complete scenario remains open acceptance (tasks 1.4, 1.5, 5.1, 5.2, 5.4); the deterministic SLO gate (task 6.11 checked) and the real-host lifecycle benchmark exercise parts of it, and [the runtime benchmark page](benchmarks/workflows-runtime.md) records the fixtures, what the current harnesses actually execute and what is still missing.

- **Fixtures and isolation.** A throwaway workspace and profile (never the live profile): synthetic signed runs at 0, 12, 2,149 and 10,000 (plus 100,000 in the design matrix, ~52 MB of events), cold/warm/stale/corrupt signed snapshots; the incident tree of 5,901 dirty/untracked files and 62.8 MB of inputs, and the one-file snapshot case with a large dirty worktree and slow `worktreeDigest`; 1/4/8/16/32 sessions and 2–4 host processes.
- **Faults.** Held admission, run, execution, publication and journal locks for 5 s, 60 s and 10 min; delayed Git, digest, snapshot copy, journal persistence, recovery and publication; concurrent external writes; Stop; corrupt HMAC; crash/restart injected at every lifecycle boundary; a multi-hour workload.
- **Lifecycle.** `agent/created → agent/pre-step → tools/pre-execute → tools/execute → tools/result → next pre-step → agent/turn-stopping`, plus `workflows start/resume/cancel`, task/section/spec/integration review preparation and activation, evidence publication, gate decisions, close retries, review and recovery dispatch, with several sessions sharing one workspace and starting cold together.
- **Required result.** Every ordinary handler completes within its own-work budget (the p95/p99 targets and hard ceilings above) while recovery, history verification, Git/digest, snapshot copy, admission and locks are deliberately held unresolved; ordinary tools and prompt/status reads proceed immediately; protected operations fail closed immediately with structured `PENDING`/`DENY` and execute no side effect on stale or unproven authority; Stop returns without waiting and no late side effect commits. After the worker settles, each triggering rule and gate is applied exactly once, no trigger, reviewer or run is lost or duplicated, snapshots are complete and never published stale, evidence is preserved, and recovery/replay keeps submitted-versus-accepted state truthful. The SLO gate (`evaluateSlo`, baseline `comparePerformanceReports`, integrity counters) must pass on phase and full-run budgets; any SLO regression, missing or duplicate trigger, partial snapshot, lost evidence or weakened review blocks acceptance, and release validation must not skip the benchmark.
