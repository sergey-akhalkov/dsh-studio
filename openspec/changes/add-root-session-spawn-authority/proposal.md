# Proposal

## Why

Authorized agent sessions need to spawn independent root sessions in other local or paired-PC
workspaces for backlog triage and multi-session testing without Computer Use. An unrestricted spawn
tool creates an unbounded recursion risk: a spawned session can spawn more root sessions, so
delegation authority must be explicit, owner-issued, non-inherited by default, and bounded.

## What Changes

- Add an always-enabled Host-only plugin, `@dsh-studio/plugin-session-tools`
  (`dsh-studio-session-tools`), with model tools to list, spawn, prompt, wait for, and stop ordinary
  root sessions. It creates local sessions through the local DSH session controller and works while
  Remote agents is disabled.
- Add a Host-owned spawn-grant authority. Only the owner or an owner-approved Automation policy
  issues, scopes, limits, and revokes grants. Grants carry finite remaining delegation depth,
  quotas, expiry, and scope; child depth decreases and expiry/scope cannot widen. Grants stay
  outside prompts and tool arguments, bind to an exact session, disappear on Host restart, and are
  checked on every call.
- Spawned sessions are ordinary root sessions. They receive no spawn grant by default, including
  after fork, rewind, or subagent creation. Only an owner-configured child policy can grant a child
  a bounded right to spawn. Spawn lineage and campaign metadata are stored separately from native
  `parentSession` and subagent origin.
- Add owner-configured Automation spawn policies keyed by Schedule task id. When a Schedule `new`
  occurrence reaches its session, an `agent/pre-step` listener binds the bounded per-occurrence
  grant before the model step after verifying the owner-pinned recipient target and session. A
  synchronous Schedule edit guard durably suspends a policy before any target replacement or
  deletion, even if the target is restored before pre-step; pre-step waits a bounded deadline for
  the specific Schedule receipt (`messageId`, `targetSessionId`, `deliveredAt`) and binds it to the
  latest owner approval, dynamic `new` additionally requires a session created after that approval,
  and the legitimate `new_once` to `session` transition keeps the same reserved session id.
  Unconfirmed, timed-out, cancelled, or unloaded receipt waits grant nothing. Every persisted policy starts
  suspended after plugin start/reload or any guard coverage loss until owner reapproval; task text,
  Issue, and PR content cannot create or widen grants.
- Add optional Remote agents Host transport for granted sessions: authenticated peer catalog,
  remote spawn/prompt/wait/stop, trust and revocation checks, address checks, workspace checks, and
  owner-proof forwarding for remote grant management. Existing board tools and bound-lead
  orchestration remain unchanged.
- Preserve workspace boundaries: spawn uses only an existing registered workspace, refuses arbitrary
  `cwd` and workspace add/rename/delete, and uses request-id idempotence with unknown outcomes
  reserved rather than blindly retried.
- Ship the new plugin enabled by default in setup while `plugin-remote-agents` remains disabled by
  default. Owner grant management is exposed as an owner-authorized Host service; a Client settings
  or session-panel UI and a user CLI are out of scope for this change.

**Full-lifecycle multi-session load scenario.** With the new Host plugin active on two paired PCs
and Remote agents active, run an owner-configured Schedule `new` triage task beside a granted manual
test session, an ungranted spawned worker, an existing unrelated session, a busy turn with queued
input, and a pending tool call. Reproduce the complete lifecycle: the schedule listener binds the
per-occurrence grant before the first model step, the triage session spawns local and remote workers
within quota, the worker's spawn attempt is refused, a depth-limited cross-PC delegation chain
reaches its limit, `new` and `new_once` occurrences, a retargeted approved task through
`schedule_edit` with a queued delivery and hidden target restoration before pre-step (and another
retarget while the plugin is unloaded before reload), a cancelled
turn with its prompt still queued, an old queued `new_once` delivery after reload and owner
reapproval followed by a fresh delivery to that same session, a delayed receipt commit before
pre-step, unknown remote delivery
reservation, retry with the same request id, grant revocation, plugin unload and reload, Host
restart, and queued reminders behind an active turn. Verify that only granted sessions spawn, no
grant appears in prompt or tool arguments, no duplicate session follows an unknown response,
queued prompts never report false completion, other `agent/pre-step` listeners and ordinary input
remain intact, unload/restart fails closed, and existing board, lead-binding, Schedule receipt, and
workspace behavior stay unchanged.

## Capabilities

### New Capabilities

- `session-spawn-authority`: owner-issued root-session spawn grants, local root-session tools,
  non-inheritance and quotas, Automation policy binding, lineage, and revocation behavior.

### Modified Capabilities

- `remote-agents`: optional authenticated remote transport and owner-proof forwarding for authorized
  root-session tools, without changing lead-bound board orchestration or ordinary UI sessions.
- `portable-setup`: default enablement and packaging of the always-available local session tools
  bundle while Remote agents stays disabled by default.

## Impact

- New Host plugin package `packages/plugin-session-tools`, its manifest/fragment, generated setup
  vendor output, and tests.
- `packages/plugin-remote-agents` Host transport/read-model integration and tests; no Client UI
  change and no new board tool authority.
- Setup defaults/generation for one default-enabled row; `plugin-remote-agents` default stays off.
- No DSH source change, no workspace registry mutation, no release or deployment.
