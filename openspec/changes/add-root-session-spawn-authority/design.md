# Design

## Context

See `proposal.md` for motivation and the three delta specs for the behavior contracts. The base is
fresh `origin/main` `4959b05e0ccadb0bb2cca0c9795ef6036413d018` (version bump from the explored
`1bc86e7a`; checked sources are unchanged). DSH is pinned to `0.4.0-rc.1`.

Verified mechanisms this design relies on:

- `plugin-remote-agents` ships with row `dsh-studio-remote-agents` disabled by default
  (`packages/plugin-remote-agents/cordis.fragment.yml`), and its Host read model and tools exist
  only while that plugin applies. A local-only tool cannot live in that plugin.
- `sessionController.create({ workspaceId, sessionId, agentPreset })` is the owning-Host root
  session path; the existing read model already rejects arbitrary `cwd` and creates only in a
  registered, permitted workspace (`src/host/read-model.ts:1553`).
- Installed DSH `0.4.0-rc.1` exposes `sessionController.prompt` and `sessionController.wait`;
  `wait` returns `idle | input-required | timeout`, bounded assistant records, and passive state
  including pending input.
- Host tools receive an authenticated caller context (`agent` / session id) and register through
  `ctx.get('tools')`; the existing remote tools demonstrate this boundary
  (`packages/plugin-remote-agents/src/host/tools.ts:405`).
- `plugin-remote-agents` already has one `agent/pre-step` listener and pinned Schedule reminder
  parsing for `schedule_id_json` and `reminders_json`
  (`src/host/automation-placement.ts:189`, `:604`). Schedule `new` and `new_once` targets are part of
  the installed Schedule contract.
- The installed Schedule service replaces targets through its public `edit` path; the
  `schedule_edit` tool maps `this_session` to `{ kind: 'session', sessionId: ... }`. Both edits and
  deliveries mutate tasks and emit `schedule/changed`, and there is no pre-edit event. The design
  therefore wraps the public edit/delete entry point synchronously and fails closed if that guard
  cannot be installed. `SessionHeader.createdAt` is an immutable epoch-millisecond field, used for
  the dynamic `new` recipient freshness check. Schedule task views/history expose delivery
  receipts with `messageId`, `targetSessionId`, and `deliveredAt`, used to bind the specific
  delivery to the latest owner approval for both `new` and `new_once`. The runtime queues the
  message with `agent.followup`, flushes the session, and commits the receipt after that flush, so
  a pre-step can race ahead of the receipt commit.
- DSH subagents start in the caller's workspace and take no directory argument
  (`@deepseek-ai/dsh-tool-subagent` README); they cannot satisfy cross-workspace or paired-PC root
  spawning.
- Existing owner authority uses loopback WebAuthn proof verification and authenticated mesh RPC
  (`remote-agents.md`); mesh RPC gates trust and revocation without requiring a leader lease.

The change is Host-only. There is no Client or CLI UI surface in scope, so no visual prototype or
journey-variant choice applies. Owner grant and policy management is a Host service contract for
owner-facing consumers; the model-facing tools are a separate registry contract.

## Goals / Non-Goals

**Goals:**

- One always-enabled local plugin with owner-issued, non-inherited grants and bounded root-session
  tools that work without Remote agents, a cluster, or a leader.
- Optional Remote agents transport for the same tools, reusing authenticated mesh RPC and
  owner proof without changing lead-bound board tools.
- Owner-approved Automation policy that binds a per-occurrence grant before the first model step,
  with no grant derived from prompts, Issues, PRs, or a model's tool arguments.
- Deterministic quotas, idempotent creation, unknown-outcome reservations, revocation separate from
  stop, and root sessions whose native identity stays root.
- A verified full-lifecycle multi-session scenario covering overlapping sessions, queued input,
  pending work, unload/reload, restart, and failure paths.

**Non-Goals:**

- No DSH upstream change, new DSH package, or version bump.
- No Client settings, session-panel UI, CLI, or human HTTP admin page in this change; owner-facing
  grant/policy controls can be added later on the Host service contract.
- No change to Remote agents board tools, lead binding, helper lifecycle, native Workspaces UI, or
  workspace registry mutation rules.
- No persistent grants across Host restart; no replicated grant state; no distributed quota ledger.
- No Issue/PR claim service; campaign/task lineage and idempotent requests do not replace work-item
  ownership outside this change.
- No release or deployment.

## Decisions

### Separate always-enabled plugin and optional remote transport

Create `packages/plugin-session-tools` with row `dsh-studio-session-tools`. Its fragment enables it
by default; Remote agents stays disabled by default. The plugin injects DSH `tools`,
`sessionController`, `workspaceRegistry`, `sessions`, `sessionQuery`, and optional `schedule`. It
publishes two Host services:

- `sessionToolsHost`: local target catalog, root-session spawn/prompt/wait/stop, and safe read
  projections. This service is the one place local root-session operations execute.
- `sessionSpawnAuthority`: owner-only grant and Automation-policy control, separate from the model
  tool registry.

`plugin-remote-agents` optionally publishes `remoteRootSessionTransport` when configured. It
registers authenticated mesh RPC handlers that call the owning Host's `sessionToolsHost` and
`sessionSpawnAuthority`. The local plugin uses this optional service for paired-PC targets; when it
is absent, remote targets fail explicitly and local operations continue. Owningly, existing
read-model/UI and board tools are not rewritten to use the new services.

This avoids a hard dependency from the always-enabled local plugin on `plugin-remote-agents` and
keeps Cluster/mesh/owner verification in the plugin that owns those contracts.

### Grant model and owner control

A grant is an in-memory Host record bound to one live local session and contains: target node and
workspace allowlist, allowed operations, campaign/task scope, finite active and total spawn limits,
rate, expiry, remaining delegation depth, and revocation state. The local session id is the key;
remote child grants are stored by the owning Host in its own in-memory map. No grant token or quota
state crosses into prompts, tool arguments, or session transcript content.

Only owner-authorised Host control calls `sessionSpawnAuthority` to grant, revoke, or set a policy.
The model tool registry exposes no grant, scope-change, or policy mutation tool. Remote owner
control must arrive through the existing owner-device proof path in `plugin-remote-agents`; local
owner control is a Host service boundary for a future owner surface. The service rejects missing
owner authorization and unavailable/stale proof.

Spawn reserves quota before dispatch and uses a deterministic candidate session id derived from the
request id, matching existing read-model idempotence. An unknown result keeps the reservation and
returns `unknown` with the request id; it is never automatically retried with a new id. Revoking a
grant blocks new calls but does not stop already-running sessions; stop is a separate operation.
Multiple orchestrators hold independent grants and cannot see or widen each other's grants.

Lineage (`spawnedBy`, campaign, task, spawn request id) is plugin metadata in the Host read model and
session projection, never DSH `parentSession` or subagent origin. Fork, rewind, and subagent
creation do not inherit grants. A child gets a bounded grant only from an owner-configured child
policy template. Its `remainingDepth` is at most the parent's remaining depth minus one, its expiry
is no later than the parent's, and its target scope is a subset of the parent's; a parent with
depth zero cannot grant a child. The caller model cannot choose, widen, or transfer it. Across
Hosts, the target validates those reductions and refuses a malformed or inflated forwarded grant.

### Local tools, wait, and identity

The model tools are `root_sessions_list`, `root_sessions_spawn`, `root_sessions_prompt`,
`root_sessions_wait`, and `root_sessions_stop`. Each call resolves the caller from the DSH tool
execution context and asks `sessionSpawnAuthority` for the required operation. Target arguments
name only PC/workspace/session; they never carry grant authority or credentials.

Local spawn uses the local Host `sessionController.create` with a registered local workspace id and
generated session id; no arbitrary `cwd` or registry mutation is exposed. Listing local targets
uses the local workspace registry; owner grant scope restricts allowed workspaces. `prompt` records
the baseline cursor before dispatch and returns `accepted | refused | unknown` with request id.
`wait` uses the installed DSH `sessionController.wait` as a bounded quiescence read, but its
completion predicate is stricter: `completed` requires a committed `user/message` with matching
`source.rpcId`, its associated turn reaching `turn/end`, and no queued or pending instance of that
request. A queued `rpcId` or inbox splice is delivery evidence only; after cancellation of a
previous turn leaves the prompt queued, wait reports queued/running or timeout, never completed or
the previous answer. Wait returns bounded answer/events, pending-input summary, and next cursor;
it never answers a question or approval. Timeout returns state/cursor without cancelling.

Default control scope is only sessions the caller spawned in its campaign; any other existing
session requires owner authorisation. The tools report permission, workspace, busy, timeout,
revoked, offline, address-mismatch, and unknown-delivery outcomes with stable codes and a named
target; they never log prompt text, events, tokens, or PSKs.

### Remote transport and owner proof

`plugin-remote-agents` exposes optional mesh RPCs only while configured. Callers must be trusted and
not revoked; the target verifies peer identity, address/profile/instance, and registered workspace
before calling `sessionToolsHost` locally. The caller Host forwards its bounded grant assertion and
child policy descriptor over the authenticated channel; the target Host stores the child's in-memory
grant and lineage only after validating that remaining depth decreases and expiry/target scope do
not exceed the parent grant. The trust boundary is the paired Host: the target trusts the caller
Host to enforce its local session grants, just as mesh peers trust node identity. No leader lease or
bound lead session is required for granted ordinary root-session operations, preserving the
existing independence requirement.

Remote grant changes reuse `plugin-remote-agents` owner-device proof verification and are applied
only by the owning Host's `sessionSpawnAuthority`. Existing lead/board tools, helper lifecycle, and
native UI read-model routes remain unchanged.

### Automation policy and pre-step binding

Owner-configured Automation policies are stored in durable Host-owned policy state keyed by local
Schedule task id, with finite per-occurrence limits, target scope, lifetime, remaining delegation
depth, and an owner-approved recipient pin. Policies apply only to Schedule `new` and `new_once`
tasks, not `session` or `this_session` targets. The pin records the target kind and creation
parameters (`workspaceId`, preset; `cwd` is not accepted for a policy), or for `new_once` the reserved
session id.

The ordinary `schedule_edit` tool can replace a task's target, including `this_session`, without
owner authority. A check only at pre-step is insufficient because an attacker can retarget the task,
queue its occurrence in another session, and restore the original target before pre-step. The
plugin therefore installs a synchronous guard around the Host Schedule edit/delete entry point
(wrapping the public service method and restoring it on dispose). For any task with an owner
policy, a target replacement or deletion durably suspends the policy before the original operation
runs; if the guard cannot be installed or suspension cannot be persisted, the edit is refused and
no Automation grant is issued. Suspension is latched across target restoration, queued delivery,
pre-step, and Host restart until the owner explicitly reapproves the policy. The Schedule runtime's
internal `new_once` transition to `{ kind: 'session', sessionId: reservedId }` is not an edit call
and remains allowed only for that pinned reserved id.

Guard coverage is also a required part of the trust boundary. The guard exists only while the
plugin is loaded, so a model could retarget a task while the plugin is unloaded and restore it
before reload. Therefore the plugin durably suspends every persisted Automation policy during
startup and after any reload before registering tools or the pre-step path, and also suspends all
policies when guard installation fails or coverage is lost. Owner reapproval requires an installed
continuous guard in the current loaded interval and records a new approval time; queued deliveries
from before reapproval remain ineligible. Unload removes all in-memory grants and the listener; even
if unload cannot persist suspension, the next startup suspends the policy before any grant path is
active.

The recipient pin also binds the specific delivery, not only the session identity. Because the
Schedule runtime queues a message before flushing the session and committing its receipt, pre-step
MUST wait within a finite shared deadline (configurable, default 10 seconds) for the matching
receipt for the claimed message. The
listener uses the `schedule/changed` notification and bounded re-reads of the task view/history
(newest-first `history` page) rather than a single read. Once a receipt with matching
`messageId` and `targetSessionId` appears, it must have `deliveredAt` strictly later than the
policy's latest owner-approval time; missing, mismatched, or older receipts grant nothing. For
dynamic `new`, the receiving session's immutable `SessionHeader.createdAt` MUST also be strictly
later than that approval; for `new_once`, a fresh delivery in the same pinned reserved session is
eligible after reapproval while an older queued delivery in that same session is not. On deadline,
cancellation, unload, or absent confirmation the listener returns the decision without a grant,
leaving messages and other listeners unchanged. Grant state stays in memory; the approval
timestamp, pin, and suspension state are durable. Policy edits, suspension resets, and removals are
owner-control operations, not model tools or Schedule prompt content.

`plugin-session-tools` registers one `agent/pre-step` listener. It calls `next()` without changing
messages. When the returned decision enters the model, the listener inspects only messages whose
`source.kind === 'schedule'` and parses the pinned Schedule framing (`schedule_id_json`,
`reminders_json`). For every owner-registered task id whose policy is active, whose current target
matches the owner-approved pin, whose actual session/workspace matches, and whose freshness/id
binding confirms, it waits for the specific receipt as above, then binds a bounded
per-occurrence grant to `payload.agent.id` before returning the decision. All candidate tasks in a
batch share one deadline; a task whose receipt is confirmed can receive its grant while an
unconfirmed task receives none. A fresh occurrence key is derived from the Schedule
occurrence/message identity; a `new_once` session replaces or expires its previous occurrence grant
rather than accumulating budget. If parsing fails, the task has no valid policy pin, the target was
retargeted, the guard or policy store is unavailable, the receipt is not confirmed in time, or the
plugin unloads, no grant is created; messages, other listeners, and Schedule delivery stay intact.
Plugin tool APIs never create or widen grants.

The full-lifecycle multi-session scenario from the proposal is the acceptance test for this hook:
concurrent triage/test/worker/existing sessions, queued input, pending tool work, repeated
occurrences, a hidden retarget-restore of an approved task with a queued delivery, a depth-limited
cross-PC chain, a retarget performed while the plugin is unloaded followed by reload, a cancelled
turn with the prompt still queued, an old queued `new_once` delivery processed after reload and
reapproval followed by a fresh delivery in the same session, a delayed receipt commit before
pre-step, unknown remote delivery, revocation, unload/reload, and restart.

### Platform pin and checks

Every `pnpm` command in this change runs with `DSH_SKIP_UPDATE=1`; verification asserts `dsh.json`
still pins `0.4.0-rc.1` and dependency pins did not move. `pnpm gen` and `pnpm build` generate the
new plugin's fragment/patch and setup vendor output; generated files are never hand-edited.

## Risks / Trade-offs

- **Grants disappear on Host restart** → Deliberate fail-closed behavior; owner re-grants and
  Automation policy reissues the next occurrence. No stale privilege survives a crash.
- **Plugin unload or pre-step failure removes the grant path** → No grant is attached; the triage
  session gets a normal refusal and Schedule delivery/messages remain unchanged. Fail-open of
  ordinary scheduling is not a privilege grant.
- **Owner control surface is not shipped in this change** → The Host service contract and tests
  make owner authorization explicit; a future Client/CLI surface can call it without changing grant
  semantics. Owner-facing UI work is a separate UX change.
- **Policy or grant state under the same OS account** → Host state is not a cryptographic
  boundary against a shell with filesystem access; the DSH sandbox/owner surface must protect
  operator state. The model tool and prompt boundaries are enforced explicitly.
- **Remote caller assertion trusts the caller Host** → Matches existing paired-node trust. A
  compromised peer Host can bypass its own local grant rules; revocation and owner proof remain
  the cluster-level controls.
- **Quota/unknown reservation is local per Host** → There is no distributed quota ledger; each
  caller Host reserves before dispatch and keeps reservations until a terminal outcome, and a
  restart drops grants and reservations fail-closed.
- **Schedule framing is pinned** → Parser targets DSH `0.4.0-rc.1`; unknown or changed framing
  creates no grant and produces a bounded warning. A future DSH update needs a parser change.
- **Schedule task retargeting** → DSH `schedule_edit` can set `this_session` or replace a `new_once`
  target without owner authority. A synchronous edit guard durably suspends the policy before the
  write, and dynamic `new` grants require a session created after the latest owner approval. A real
  `schedule_edit` integration test covers retarget, queued delivery, restore, and old-delivery
  refusal after reapproval. Coverage lost while unloaded is closed by suspending every persisted
  policy on startup/reload before any grant path activates.
- **Old queued delivery after reapproval** → Even in the same `new_once` session, a delivery queued
  before reload/reapproval must not receive a new grant. The Host checks the specific Schedule
  receipt's `messageId`, `targetSessionId`, and `deliveredAt` against the latest approval; missing,
  mismatched, or older receipts fail closed, while a later fresh delivery in that session passes.
- **Receipt commit races pre-step** → The runtime queues a message before its receipt commits.
  Pre-step waits a finite shared deadline for the matching receipt using `schedule/changed` and
  bounded view/history re-reads; a confirmed fresh receipt grants before the model step, while a
  timeout/cancel/unload/missing receipt leaves the step ungranted without changing messages.
- **Infinite or exponential delegation** → Every grant carries finite remaining depth and quotas;
  child depth is parent depth minus one, expiry/target scope cannot widen, and target Hosts reject
  inflated forwarded grants. Depth zero forbids granting children.
- **Queued prompt mistaken for completion** → Wait requires a committed matching user message and
  terminal end of its associated turn; queued rpcIds after a cancelled turn are delivery evidence
  only and cannot produce completed or an old answer.
- **Issue/PR duplicate work** → Request id prevents duplicate RPC-created sessions, not two
  sessions claiming the same item. Campaign/task lineage and caller workflow must use an item
  claim; this change does not add a work-item lock service.

## Migration Plan

The change is additive. Install the new plugin row enabled by default; keep Remote agents disabled
until the owner configures it. Existing sessions, board state, Schedule tasks, and owner trust are
untouched. Existing Schedule tasks without a policy grant nothing; owners add policies explicitly.
Rollback disables/removes the new row and its setup vendor output; Remote agents and existing
sessions remain functional, and all in-memory grants disappear on reload/restart. No persisted
grant or session migration is required.

## Open Questions

None. The owner-facing grant/policy UI and CLI are deliberately deferred to a separate change.
