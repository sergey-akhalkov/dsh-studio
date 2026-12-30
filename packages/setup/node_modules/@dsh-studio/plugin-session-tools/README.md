# @dsh-studio/plugin-session-tools

Host-only, default-enabled bundle (`dsh-studio-session-tools`) for owner-authorized root-session
tools and owner-approved Automation policies. It works with Remote agents absent or disabled; there
is no Client UI or CLI surface in this change.

## Host services

- `sessionSpawnAuthority` (`SessionSpawnAuthority`) is the owner-control boundary. Owner-authorized
  Host consumers call `grant`, `revoke`, `getGrant`, `listGrants`, `reserveSpawn`, `completeSpawn`,
  `lineageOf`, `lineageChildren`, `setPolicy`, `approvePolicy`, `suspendPolicy`, `clearPolicy`,
  `getPolicy`, `listPolicies`, `attachAutomationGrant`, and `setGuardActive`. No model tool exposes
  grant or policy mutation. Grants are memory-only, bind one exact session, and carry finite scope,
  operations, active/total/rate limits, expiry, and remaining delegation depth. A child grant is
  derived only from an owner-configured child policy and never widens the parent.
- `sessionToolsHost` (`SessionToolsHost`) exposes `list`, `localCatalog`, `spawn`, `prompt`, `wait`,
  `stop`, and `sessionBinding`. Local spawn uses `sessionController.create` with an existing registered
  workspace and a deterministic session id namespaced by profile, instance, caller, and request id;
  arbitrary `cwd`, workspace mutation, and subagent parentage are refused. Managed children count
  against the active quota until their sessions are gone. Remote targets require the optional
  `remoteRootSessionTransport` Host
  service; when it is absent, remote calls fail with `remote-unavailable` and never create a local
  fallback session.

Automation policy state is durable at `<stateDir>/policies.json` (default
`$DSH_HOME/session-tools/policies.json`). Every policy loaded on start or reload is first marked
suspended; corrupt state fails closed and is not overwritten. Config keys: `stateDir`,
`receiptTimeoutMs` (default 10000), and optional `profileId`/`instanceId` (otherwise read from
`DSH_PROFILE`/`DSH_INSTANCE_ID`); the Host's profile and instance identity is used for every grant
namespace.

## Model tools

`root_sessions_list`, `root_sessions_spawn`, `root_sessions_prompt`, `root_sessions_wait`, and
`root_sessions_stop`. The caller comes from the authenticated DSH execution context. Arguments name
only node, workspace, session, prompt, and bounded wait fields; unknown arguments, `cwd`, and
claimed grant fields are rejected. Listing needs no spawn grant and exposes no grant or quota data.
`prompt` records the baseline cursor and returns `accepted | refused | unknown`; `wait` reports
`completed` only after the matching `user/message.source.rpcId` and its associated `turn/end`
commit with no queued instance, returns bounded answer/events and the next cursor, reports pending
input without answering it, and treats timeout as read-only. `stop` is separate from grant
revocation.

## Automation policies

Policies exist only for Schedule `new` and `new_once` targets without `cwd`. `installAutomationPolicy`
wraps the public Schedule `edit`/`delete` entry points synchronously and durably suspends an
affected policy before any target replacement or deletion; if suspension or guard installation
fails, the edit is refused and no grant issues. The `agent/pre-step` listener leaves messages and
other listeners unchanged, accepts only pinned Schedule framing from `source.kind === "schedule"`,
waits within one finite shared deadline (woken by `schedule/changed`) for the matching delivery
receipt (`messageId`, `targetSessionId`, `deliveredAt` strictly after the latest approval), and
then binds a bounded per-occurrence grant before the model step. Dynamic `new` also requires
`SessionHeader.createdAt` after approval; `new_once` requires the pinned reserved session id and
allows the Schedule transition to that same `session` target. Timeout, cancellation, unload,
missing/mismatched/older receipts, or a lost guard grant nothing.

## Error codes and outcomes

Tool and service outcomes use `accepted`, `refused`, `unknown`, `queued`, `completed`,
`input-required`, and `timeout` where applicable. `SessionToolsError.code` and result `code` values
include: `unauthenticated`, `invalid-request`, `invalid-response`, `grant-required`,
`grant-revoked`, `grant-expired`, `operation-not-allowed`, `target-not-allowed`, `quota-exhausted`,
`request-id-conflict`, `not-session-owner`, `workspace-not-found`, `session-service-unavailable`,
`remote-unavailable`, `create-refused`, `prompt-refused`, `stop-refused`, `delivery-unknown`,
`policy-not-found`, `policy-expired`, `policy-suspended`, `policy-state-corrupt`,
`policy-state-persist-failed`, and `schedule-guard-unavailable`. Prompt text, events, and
credentials are not logged.

## Fail-closed lifecycle and scope

Host restart drops all grants, queued reservations, and lineage; persisted Automation policies
start suspended. Plugin unload removes tools and the pre-step listener, restores the Schedule
wrapper, clears in-memory grants, and persists suspension when possible; no grant path remains
while unloaded. Suspending a policy or losing guard coverage also revokes its outstanding
Automation and descendant grants. Owner reapproval requires the guard active in the current loaded
interval and
records a new approval time, so older queued deliveries stay ineligible. Owner-facing Client/CLI
grant and policy controls are deferred to a separate UX change; Remote agents board behavior, lead
binding, workspace rules, and native UI are unchanged.
