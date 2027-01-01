# Design

## Context

See `proposal.md` for the motivation and the two new capability specs for observable behavior. This repository ships DSH plugins as workspace packages and generates `@dsh-studio/setup` from every package carrying a bundle fragment. The supported runtime is DSH `0.4.0-rc.2`; this plan starts from `origin/main` commit `ef89ba384`.

The existing pieces that bound the design:

- `@dsh-studio/plugin-openspec` owns the packaged OpenSpec skills and the delivery, review, plan-PR, merge and archive rules. Those rules stay unchanged.
- DSH `schedule` delivers reminders to sessions and wakes models; its leader-only placement suppresses reminders but does not provide a code callback or exactly-once execution.
- The Host `sessionController` can create a session with a supplied identity and queue a prompt with a `requestId`; `plugin-session-tools` already persists a spawn intent before calling it and distinguishes accepted, refused and unknown outcomes.
- Existing `gh` and `tod` tools authenticate as the owner for chat work. Their credentials and tool policies cannot serve as a non-human bot identity or as an idempotent provider API.
- DSH provides a credentials service, tools, human commands, workspace lookup and the supported session lifecycle. No new upstream DSH API is assumed.

There is no new user-visible screen, route, panel or configuration UI in this change. The only interface is the existing command and tool surface plus tracker labels, comments and pull requests. Therefore no prototype or motion-evidence requirement applies to this change.

## Goals / Non-Goals

**Goals:**

- One deterministic coordinator per configured binding with durable, testable behavior across scans, restarts, partial provider failures and concurrent callbacks.
- One lead session and one serial job stream per tracker issue across all phases.
- Provider-neutral workflow decisions with GitHub and OneDev differences isolated behind adapters.
- Idempotent, observable external effects without turning labels into locks or state storage.
- Reuse of the existing OpenSpec review, merge, release and closeout contracts without changing them.

**Non-Goals:**

- Automatic coordinator failover, distributed leases or cross-Host mutual exclusion.
- One issue aggregating multiple primary repositories or mirroring an issue between trackers.
- A settings UI for bindings or bot credentials, a status dashboard, a webhook server or live provider calls in tests.
- Auto-merge, automatic release, archive without evidence, automatic issue closure or phase promotion without a human label.
- Reimplementing Explore, Propose, Apply, Archive, review admission, conformance or integration review inside the orchestrator.

## Decisions

### 1. A Host reconciler, not a scheduled model

The opt-in Host row owns timers and reconciliation. `scanIntervalSeconds` defaults to 300 (allowed range 60–3600); a timer has jitter and the next delay starts after the previous scan settles. Activation scans immediately. Manual triggers coalesce with an in-flight scan. Binding-level `maxActiveItems` defaults to 2 and limits concurrent lead-session jobs; additional items wait in durable order.

A scan uses provider list/delta reads per binding, then detail reads only for changed or still-unresolved candidates. It stores a cursor per binding, reads from the cursor minus an overlap window, and performs a full active-item sweep at `fullSweepSeconds` (default 3600). Known active items stay candidates even when their label is missing; discovery additionally reads open issues carrying intent labels. Search results are never the source of truth for an actionable comment. Provider rate limits produce bounded exponential backoff with `Retry-After` when supplied; one binding never blocks another.

Why not DSH Schedule: a 300-second reminder wakes a model even with no changes and makes progress depend on that dispatcher session's context and grants. Why not webhooks in v1: they add an inbound service and provider-specific delivery contracts while polling with reconciliation is sufficient and recoverable.

### 2. One designated writer with local fencing

A binding has one configured `coordinatorId` and a machine-local state directory. The state directory is owned by one live Host process through an exclusive lock file carrying the process identity and a monotonic owner epoch. A second process fails activation. HMR/unload increments or retires the epoch; every asynchronous continuation checks its captured epoch before committing state or calling a provider. A later owner takes over a dead process's state with a new epoch.

This prevents duplicate coordinators in one profile process or overlapping Host processes on one machine. It cannot make two different PCs safe when both are configured for the same binding. The documented deployment invariant is one coordinator Host per binding; a second configured Host is unsupported and is not detected by labels. Automatic failover would need a real fencing/lease service and transfer of session ownership, so it is deliberately excluded.

Binding scope fields (`id`, provider scope, workspace, target branch) are immutable while the binding owns items. Runtime tuning and credential rotation for the same verified bot actor are allowed. Bindings are explicit: provider, server, repository/project scope, workspace ID, target branch, agent preset, credential record reference and maintainer actor list. No path, workspace or credential can come from issue text.

### 3. Durable item state and outbox

State lives outside the repository under a plugin-owned state root, scoped by profile/coordinator; tests and personal setups can override the root. Records are versioned and replaced atomically through a temporary file plus rename. The plugin uses no database dependency: binding cursors/status, one record per work item and operation records are small and are serialized per item. A corrupt or newer-schema record fails that binding closed with a diagnostic; it is never reset implicitly.

A work-item record holds at least:

- stable item key and opaque `workItemId`, provider issue reference, binding identity;
- one lead-session identity and its workspace/preset, plus explicit rebind history;
- active phase, content-command generation, pending intent and managed label snapshot;
- current Change name, phase PR identities/URLs/branches and verified merge facts;
- observed human revision fingerprints and processed batch identifiers;
- one active job, one coalesced pending observation set, and the last completed job;
- at most one unresolved owner question with its phase, job generation, publication target and consumed answer revisions;
- outbox operations with target, payload digest, marker, state, remote identity and retry/attention reason.

A job and every external operation are persisted before dispatch. State transitions and outbox records for an item are serialized by one per-item lock; scans and publications for different items may proceed independently up to the binding limit. The outbox is a durable intent log, not a claim that two HTTP systems share a transaction. Corrupt-state recovery is an operator action; markers allow safe re-association of provider objects but do not authorize overwriting a corrupt record.

### 4. Work-item marker and the sole lead session

A new work item gets a random opaque `workItemId` and a deterministic valid DSH session identity derived from the coordinator namespace and that identifier. The plugin first persists the item and reserves the session identity, then ensures a single bot-owned status comment exists with a hidden marker containing the work-item identifier, then calls `sessionController.create` with the registered workspace, configured preset and reserved identity. It records the returned identity only after confirmation. If the result is unknown, it looks up the reserved identity and adopts it if present; if absence cannot be proved, the item stays parked. The marker lets a replacement local index find the same item and therefore the same session identity after a crash.

The lead session remains the same through every phase. Reviewers, lane workers and subagents created under the existing workflows are not work-item owners and do not change this binding. DSH session archival or deletion does not authorize replacement: the item enters `openspec-attention`. The explicit human command `/openspec-issues rebind <item> <existing-session-id>` records the old and new session identities and leaves one active lead session. It never creates a session. Ordinary retry never changes the session.

The session prompt and completion handling use native `sessionController.prompt` with `mode: 'queue'` and a stable `requestId` derived from the job. The request ID and job are recorded first. Accepted requests remain pending observation until the matching turn completes. Refused requests may be retried under bounded policy. An unknown delivery is reconciled by finding the request/job token in the session log or queue before any second prompt.

To observe completion, the plugin records the session event cursor before prompting, consumes the post-commit `session/event` feed for the bound session, and matches `user/message` whose `source.rpcId` equals the job request ID followed by `turn/end` for that prompt's turn. On restart or after a missed feed it reads the durable event page through `sessionController.events` from the stored cursor; `agent/status` may only wake that recheck. This is the same correlation the existing session tools use, not a new model runtime or a completion inferred from idle state alone.

### 5. Serial jobs, revisions and stale-command protection

The scheduler computes desired work from a consistent provider snapshot plus persisted item state. A message-heavy discussion is represented as event IDs and revision digests; one job carries the whole pending batch. While a job runs, new observations only replace the pending set. When the job ends, the plugin computes the next batch, so several comments produce at most one follow-up turn.

Every accepted intent increases the item's command generation. Before dispatching and before every publication call, the gateway verifies that the job still matches the current generation and phase. A newer valid command or a conflicting-intent park supersedes the running job for publication: further publish calls return a stale-job refusal, no completion labels are applied, and the latest observation is queued after the current turn settles. Already-created remote objects remain recorded and are adopted, not recreated. The plugin does not kill a running model turn merely because a label arrived; it prevents that turn from publishing stale work.

A running phase may need an owner decision. Publishing that question records one pending-owner entry and ends the turn in an internal `waiting-owner` state, without changing the phase's visible result state. For unpublished work the intent label stays and no review label is added. For a phase with an open PR the review label and that PR stay in place, waiting-owner is an additional state and no intent is restored. At most one material question is open per item, so the next maintainer comment in that discussion has an unambiguous target. A maintainer revision observed after the published question is stored against the entry and queues one follow-up for the same lead session. The revision is marked consumed atomically with the durable job, so scans and restarts do not queue it again. Only a later verified publication of an unpublished phase changes its label from intent to review.

### 6. Controlled publication gateway

The lead session gets the existing repository and review capabilities it needs, but tracker-visible writes go through one plugin tool, `openspec_issues_publish`. The binding's configured agent preset must expose read-only tracker access and this tool, not generic tracker write tools. The tool verifies the calling session is the item's active lead session and that the job generation is current.

The tool has a small closed set of phase-relevant operations:

- update the item's persistent status summary and optional artifact references;
- post or update a marked answer in the relevant issue or PR discussion, optionally attached to a known discussion/thread;
- publish one material owner question with a recorded target and question identifier, moving the item to `waiting-owner` without completing the phase;
- ensure the phase pull request exists from its deterministic pushed branch, with marked title/body and configured base branch;
- report that the phase is ready for verification, including its existing-workflow evidence location (review records, checks, merge/release facts).

The plugin does not accept a merge, release, approval or arbitrary label operation through this tool. It decides when an in-progress phase has a verified publication and performs the managed phase label transition itself. The agent still writes repository files, commits and pushes branches with the workspace's existing credentials and runs tests/reviews as the OpenSpec workflow requires; only tracker-visible metadata and comments are brokered.

One persistent bot-owned issue comment carries the work-item marker and current summary. Updates edit it in place. Answers in a discussion are separate marked comments tied to a revision when the provider supports threaded replies; otherwise the summary contains the grouped answer and links. Reactions are optional provider conveniences and are not needed for correctness or acknowledgement in v1.

### 7. Operation identity and provider reconciliation

Every outbox operation has an operation ID and a hidden HTML marker in created text, for example a comment footer or PR body. Pull requests also use a deterministic head branch per item, phase and plan-publication iteration. Before a retry, the adapter reads direct provider objects and matches the exact marker or head/base branch plus marker; it adopts a match and records its remote ID. It never uses search indexing as proof.

- **Comment/artifact:** a create with an unknown outcome searches the exact target's comments/attachments for the marker. If found, adopt; if the provider proves absence, a bounded retry may create; if neither is provable, park. A known comment ID is updated in place. Artifacts that cannot be read back by identity stay unverified and cannot be reported as published.
- **Pull request:** the adapter checks the deterministic branch and base, searches pull requests by direct head lookup and marker, adopts an existing open/closed PR, and only creates when absence is proved. A closed unmerged PR parks the phase. An explicit retry may reopen it if the provider supports reopening; otherwise an operator must resolve it before a new operation is authorized. No ordinary scan creates a replacement.
- **Labels:** the plugin adds or removes exact names and never sends a full replacement label set. It re-reads immediately before applying and preserves unrelated labels and any newer human intent. A label change is idempotent by desired presence.
- **Markers are not authorization:** the adapter still uses the verified bot identity. A user-authored marker is ignored. A timeout after an accepted write is resolved from provider state, not from a local guess.

After an unknown write the plugin reconciles with bounded backoff. It does not issue a second create while absence is unproven. The item becomes visibly parked when reconciliation cannot settle; explicit `/openspec-issues retry <item>` resumes reconciliation, never minting a session.

### 8. Bot identity, credentials and provider capabilities

Each binding names a provider credential record and a list of maintainer actors. The token is read at runtime from the DSH credentials service and never placed in tracked config, item state, a session prompt or a log. The adapter validates the token's authenticated actor during activation. That actor must not be in the maintainer list. A maintainer label or comment is actionable only when authored by a listed actor with the provider permission; other comments are untrusted content and cannot change phase, scope or publication authority.

The plugin intentionally does not reuse the owner's existing `gh`/`tod` credentials or tool wrappers. Those tools are owner-facing, their records are already reserved for chat use, and their per-command command policy cannot express bot authorship or durable operation adoption. GitHub and OneDev adapters use their HTTP APIs through a small transport interface with injected fetch/clock for tests. The adapter contract declares issue/PR observation, comments/threads, labels, PR create/update, merge observation and artifact publication. If a required operation is not supported, publication fails visibly; capabilities are not emulated or silently dropped.

Markdown is the canonical result on both providers. The GitHub v1 adapter declares no arbitrary active-HTML attachment capability; it publishes Markdown and links. The OneDev adapter may expose HTML attachments only when its verified API upload/read-back capability exists; the session is told the adapter capability before rendering/publishing, and a missing capability still permits a Markdown result. Local file paths are never presented as published URLs.

Owner prerequisites are machine accounts, least-privilege write scopes and plugin-owned credential records created outside this repository. No credential setup UI is part of this change. A binding without a usable bot credential stays inert and reports a sanitized configuration error.

### 9. Label and phase state machine

Only the four maintainer intent labels can request a phase. `openspec-attention` is diagnostic. Review and done labels are machine display state and never commands. Exactly one intent is accepted at a time; two intents park the item without picking one. A single next-phase intent may wait while its prerequisite is unresolved (for example `openspec-apply` before plan merge); this is pending work, not permission to skip a gate.

Accepting a phase increments its generation, removes only earlier plugin-owned phase status/done labels, and keeps the intent until the phase result is verified. An unpublished phase may wait in `waiting-owner` for a recorded question; this changes neither the intent label nor the phase's work status. A reviewed phase may also wait for an answer: its review label and active PR remain, and no intent is restored. Verified publication replaces the intent with review on the issue and active PR. Verified merge of the current PR replaces review with done. A Propose phase records a plan-PR iteration: changes to an accepted plan after merge require a fresh PASS and exactly one new plan-only PR, preserve earlier merged PRs in history, switch review status back from done and keep Apply blocked until that iteration merges. Removing a bot-owned display label does not change phase; the plugin restores it. Unknown `openspec-*` labels and every other repo label are preserved.

The separate `openspec-issue-workflow` spec defines the transitions. The implementation maps each to a small pure decision function over label intent, active phase, job generation and verified provider facts. It does not inspect model prose to decide completion.

### 10. Reusing the workflow without duplicating its gates

The job prompt selects one existing packaged skill and supplies the issue/PR links, current phase, prior phase facts and job identity. The session follows that skill and its existing guidance. The orchestrator never claims a spec review, conformance or integration review passed on the model's behalf; it only marks a phase published when the corresponding PR/result exists and lets the next gated workflow run in the same session.

- Explore publishes analysis and no code.
- Propose may publish a plan-only PR only after the session has the current independent spec-review PASS. Comments editing plan inputs make that PASS stale through the existing process; a fresh PASS is required before the PR is ready or merged. A change required after the plan PR merged starts a new plan iteration after fresh PASS, opens exactly one new plan-only PR, and keeps the earlier merged PR and Apply blocked until the new one merges.
- Apply begins from the verified merged current plan iteration on a fresh branch from the current target. Its existing apply skill enforces current review admission and refuses code work when the gate is closed. Implementation PR publication requires the workflow's current checks and integration review.
- Archive is dispatched only after verified implementation merge; the session's archive workflow verifies release evidence and stops if it cannot. Archive completion is separate from release closeout.
- Feedback on an active PR updates the same branch/PR. Merge facts come from direct provider reads of state, merge commit and target branch. Closed unmerged is not done. Done never creates a release, archive PR or next phase.
- All human decisions, including merge, release authorization and scope choices, happen through tracker discussion or the explicit merge action. Sessions publish a question through the gateway and end the turn; they do not block on interactive DSH questions. The recorded pending question survives restart, and the first maintainer answer revision after it resumes the same lead session once. An unpublished phase stays `waiting-owner` with its intent label until the session publishes a real result; a reviewed phase keeps its review label and current PR while waiting and resumes that PR work without restoring an intent or starting another phase.

The new plugin adds no OpenSpec skill content. It requires an agent preset whose prompt/tool policy follows the issue-mode publication protocol; branch protection and the owner's repo permissions remain the hard guard against unauthorized merges.

### 11. Packaging, activation and operator controls

The package is `packages/plugin-openspec-issues`, name `@dsh-studio/plugin-openspec-issues`, Host-only, with one bundle fragment and one global row id. `packages/setup/defaults.yml` adds the row as disabled; `pnpm gen` produces the own patch, setup patch and vendored package files. No Client manifest or locale-driven UI is added beyond package metadata needed by the plugin inventory. New source depends only on the workspace's standard DSH runtime packages and Node built-ins; no new third-party library is required.

The Host publishes an `openspecIssues` service, registers the scoped `session/event` observer needed for prompt completion, and adds existing-surface human commands under `/openspec-issues`: `status`, `reconcile [binding]`, `retry <item>` and `rebind <item> <existing-session-id>`. Status reports sanitized binding/cursor health, backoff, queued/running/waiting/parked counts, item phase/session/PR summaries and reason codes, never tokens or comment bodies. The worker-only `openspec_issues_publish` tool is checked against its active item/job and is not an operator authority. None of these commands changes bindings, credentials, review gates or merge policy.

Disposal removes timers, tools, commands and event subscriptions and advances the owner epoch so late completions are inert. Durable files and session records remain for the next activation. Rollback is disabling the row: in-flight work may finish remotely, but no new scans, prompts or writes start; existing PRs and issues remain ordinary tracker objects.

## Risks / Trade-offs

- **Cross-Host duplicate coordinators** → The plugin cannot derive a distributed lock from labels. Deploy one designated Host per binding, expose the configured coordinator in status, and keep automatic failover out of scope until a real fenced ownership service exists.
- **Provider API drift or an unsupported OneDev operation** → Pin each adapter to explicit capability checks and direct read-back; fixture tests cover response shapes; an unsupported required operation parks with a reason instead of pretending success. Exact provider endpoints/headers are implementation-time facts, not inferred from owner-facing CLI policy.
- **Agent bypasses the publication tool through a shell** → The configured preset and prompts forbid generic tracker writes; the bot identity is separate; branch protection prevents the bot from merging. This is a cooperative workflow boundary, not an OS sandbox.
- **Unknown HTTP outcomes can always occur** → Persist before writing, use stable markers and deterministic branches, reconcile before retry, and park when absence is unproven. The guarantee is at-most-one observable object, not exactly-once HTTP delivery.
- **Session state and model context may be large** → One lead session per item preserves continuity, while bounded job snapshots and coalesced comments limit prompts. DSH compaction remains the session's concern; a missing session is never silently replaced.
- **Long-lived credentials and untrusted issue text** → Use least-privilege bot records, never include secrets in prompts/state/logs, restrict actionable commands to maintainers, and let issue text never select workspaces, credentials or phase gates.
- **Polling latency and provider limits** → Five-minute default plus backoff accepts bounded delay. One binding's failures remain isolated, and no idle scan wakes a model.
- **HTML cannot be made interactive on every provider** → Markdown is canonical; publish HTML only through a verified attachment/hosting capability. Missing HTML does not fabricate a URL or block a Markdown result.
- **No settings UI** → Bindings and bot credential records are owner prerequisites in machine-local config/store. Enabling a misconfigured binding fails closed with a sanitized status instead of prompting for help at runtime.

## Migration Plan

This is an additive, opt-in bundle. Install/update the setup, leave the generated row disabled, create bot accounts and plugin-owned credential records, register explicit bindings in the machine-local profile, then enable the row. No existing sessions, issues, labels, PRs, credentials or plugin rows are migrated. Disabling the row is the rollback and leaves durable state and tracker objects untouched.
