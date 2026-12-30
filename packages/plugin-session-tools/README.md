# @dsh-studio/plugin-session-tools

Default-enabled bundle (`dsh-studio-session-tools`) for owner-authorized root-session tools, the
owner consent surface, durable managed-child refusal, and owner-approved Automation policies. It
works with Remote agents absent or disabled; the Client approval card and active-access chip mount
through existing conversation slots.

## Host services

- `sessionSpawnAuthority` (`SessionSpawnAuthority`) is the owner-control boundary. Owner-authorized
  Host consumers call `grant`, `revoke`, `getGrant`, `getActiveGrant`, `listGrants`, `reserveSpawn`,
  `completeSpawn`, `lineageOf`, `lineageChildren`, `setPolicy`, `approvePolicy`, `suspendPolicy`,
  `clearPolicy`, `getPolicy`, `listPolicies`, `attachAutomationGrant`, and `setGuardActive`. No model
  tool exposes grant or policy mutation. Grants are memory-only, bind one exact session, and carry
  finite scope, operations, active/total/rate limits, expiry, and remaining delegation depth. A
  child grant is derived only from an owner-configured child policy and never widens the parent.
- `sessionToolsHost` (`SessionToolsHost`) exposes `list`, `localCatalog`, `spawn`, `prompt`, `wait`,
  `stop`, `sessionBinding`, and the consent-only `resolveConsentTarget`. Local spawn uses
  `sessionController.create` with an existing registered workspace and a deterministic session id
  namespaced by profile, instance, caller, and request id; arbitrary `cwd`, workspace mutation, and
  subagent parentage are refused. Managed children count against the active quota until their
  sessions are gone. Remote targets require the optional `remoteRootSessionTransport` Host service;
  when it is absent, remote calls fail with `remote-unavailable` and never create a local fallback
  session.

## Owner consent at spawn

An ordinary root session calling `root_sessions_spawn` with no active spawn grant asks the owner
through `userQuestions.ask` with an approval intent. Existing active owner, automation, or child
grants bypass the prompt and keep their scope, quota, and expiry errors. Before prompting, the Host
validates the live `exec.agent`, refuses managed children and subagents, and resolves the local or
paired target without applying any revoked or expired grant scope: local requires the session
controller and a registered workspace, and remote requires the transport and a reachable
target/workspace. A failed target validation shows no approval request.

On an exact, single `Allow access` answer the Host creates a memory-only owner grant bound to the
calling session and requested target with these fixed limits: 10 minutes, 3 total spawns, 2 active
children, 3 spawns per minute, `spawn`/`prompt`/`wait`/`stop` for descendants, remaining depth 0, no
child policy, campaign `owner-consent`. The owner question id is
`root-session-spawn-consent`; canonical option labels are `Allow access` and `Deny`; localized
English/Russian `display` copy names the validated target and limits. The question has no remember
option, countdown, or automatic timeout: it waits until the owner answers, the turn/signal is
cancelled, or the Host unloads. Approval delivery survives Client reconnects through DSH pending
Remote events.

Error mapping: owner reject or any non-exact answer → `owner-consent-denied`; `ASK_ABORTED`
(including turn cancellation), and defensively `ASK_TIMED_OUT` → `owner-consent-cancelled`; missing
or non-live agent, missing answerer service, `NO_PROVIDER`, `CALLER_NOT_LIVE`, `PROVIDER_ERROR`, or
`BAD_INTENT` → `owner-consent-unavailable`; `DELEGATED_CALLER` and child/subagent guards →
`grant-required`; a concurrent second consent request for the same session →
`owner-consent-pending`. These are `SessionToolsError.code` values, not model-supplied fields. No
grant or spawn request is recorded before approval. If the spawn fails after approval, the fixed
grant remains active until expiry or revocation.

## Durable managed-child provenance

Grants remain memory-only and fail closed after restart. To keep spawned children barred from owner
consent across restart and unload, the Host keeps a separate deny-only provenance file at
`<stateDir>/managed-children.json` (default `$DSH_HOME/session-tools/managed-children.json`). It
contains only accepted child session ids (`children`) and pending spawn intents (`pending`), never
grants, scopes, approvals, or a completed lineage graph; it authorizes nothing.

- Before any session is created, `reserveSpawn` atomically persists a pending intent. If that write
  fails, the spawn aborts with `managed-child-state-persist-failed` before creation and consumes no
  quota. `completeSpawn` atomically records the actual controller/target-returned session id and
  removes the intent; definite refusals remove the intent. Unknown outcomes keep the intent and
  mark provenance fail-closed. The accepted-spawn write runs on both the caller Host and the paired
  target Host.
- A completion write failure keeps the child in memory and fails owner consent closed in the
  current process; the persisted pending intent keeps the restarted Host fail-closed. A pending
  intent found at startup, a corrupt/unreadable record, or an unsupported version disables owner
  consent with `owner-consent-unavailable` without prompting while known children remain refused
  with `grant-required` and existing active grants remain stored (new spawns still require a
  writable provenance record and fail with `managed-child-state-persist-failed` while corrupt).
  Recovery is an owner/operator repair of the state file while the Host is stopped: record the
  actual child id and clear the intent, remove an intent whose creation never happened, or rebuild a
  corrupt file, then restart. No pending intent is auto-cleared.
- `isManagedChild` recognizes in-memory lineage, durable child ids, and the legacy deterministic
  spawn id grammar `session-ts-[0-9a-f]{24}`. New spawns record the actual returned id, including
  controller-returned ids that differ from the deterministic reservation id. Pre-upgrade children
  with deterministic ids are recognized by that grammar. A pre-upgrade child whose actual id did
  not match the grammar and has no durable record is indistinguishable from an ordinary root after
  grants are lost and follows the unknown-provenance rule: eligible only for a fresh explicit owner
  decision, never auto-granted. This is a documented compatibility limit with no migration.
  Corrupt or unwritable provenance is never silently overwritten.
- Subagents with persisted `origin: 'subagent'` or positive delegation depth are refused
  `grant-required` without prompting; an unavailable session binding fails consent closed.

Automation policy state is durable at `<stateDir>/policies.json` (default
`$DSH_HOME/session-tools/policies.json`). Every policy loaded on start or reload is first marked
suspended; corrupt state fails closed and is not overwritten. Config keys: `stateDir`,
`receiptTimeoutMs` (default 10000), and optional `profileId`/`instanceId` (otherwise read from
`DSH_PROFILE`/`DSH_INSTANCE_ID`); the Host profile and instance identity is used for every grant
namespace.

## Owner access routes and Client surface

When the `connection` service with `fetch.register` is available, the Host registers two exact
Fetch routes on DSH's owner-only shared API channel:

- `GET /api/plugins/dsh-studio-session-tools/owner-access?sessionId=<id>` returns
  `{ ok: true, grant: OwnerAccessView | null }`. The view includes `spawnedSessions`, the direct
  child sessions created by that session under the owner-consent campaign, with only their session
  id, target node id, workspace id, and creation time.
- `POST /api/plugins/dsh-studio-session-tools/owner-access/revoke` with JSON `{ sessionId }` returns
  `{ ok: true, revoked: boolean }`.

DSH applies browser source trust and credential admission before the `/api` bridge and rejects any
request whose admitted Peer principal is not `owner` (authenticated non-owner → 403;
unauthenticated/cross-origin/disposed credentials are refused before the handler). The route
handler requires only the single `sessionId` query/body field, rejects malformed input with 400,
returns JSON with `cache-control: no-store`, and never reads or changes state for an invalid
request. Methods other than GET on the view path or POST on the revoke path are not claimed by the
exact Fetch route and are refused by the shared channel.

DSH authenticates the owner across the Host, so the session id is a selector, not a per-session
isolation boundary: any authenticated owner connection may read or revoke the matching
owner-consent grant for the selected session. Only active grants with source `owner` and campaign
`owner-consent` are exposed or revocable; automation and child grants are excluded and untouched.
`OwnerAccessView` exposes only `sessionId`, `expiresAt`, Host-computed `remainingMs`, spawn usage,
fixed limits, remaining depth 0, and optional consent-time labels. Revoking is idempotent, does not
stop existing sessions, and makes the next ungranted spawn ask again. No model tool exposes these
routes.

The Client mounts:

- A `conversation.composer` chain entry for the single `root-session-spawn-consent` approval
  question, rendering the shared `conversation.approval.card` with warning strip/risk copy, title,
  detail, localized allow label, and reject/allow actions. Answers use the canonical option labels;
  no remember toggle or countdown is added. Without the bundle, DSH's generic user-questions UI
  still presents the same question.
- A full-width `conversation.input.dock` card matching the Goal/Timeline dock geometry: a compact
  header row with status, remaining time (from Host `remainingMs`), usage, and a
  Details/Collapse toggle, plus an inline expanded body with target, expiry, used launches, limits,
  spawned-session links (local sessions open through `uiWorkspace.openSession`, paired-PC children
  are shown with their node label), the descendant note, and a revoke button; there is no floating
  popover. Polling uses same-origin credentials every 2 seconds, pauses while hidden, stops timers
  and ignores late responses on unmount or session change, and ignores stale responses from a
  previous session. Poll or revoke failures keep the last known active state with a visible
  localized error and Retry action outside the collapsible body; the panel auto-expands on a new
  failure or revoke start, stays open with the toggle disabled while revoking, and Escape closes it
  unless revoking. Polling requests are coalesced while one is in flight, and unmount or session
  change stops timers and ignores late responses (in-flight fetches themselves are not aborted). The
  card hides only when the Host confirms revocation/absence or local expiry elapses.

English and Russian copy are registered under `dsh-studio-session-tools`.

## Model tools

`root_sessions_list`, `root_sessions_spawn`, `root_sessions_prompt`, `root_sessions_wait`, and
`root_sessions_stop`. The caller comes from the authenticated DSH execution context. Arguments name
only node, workspace, session, prompt, and bounded wait fields; unknown arguments, `cwd`, and
claimed grant fields are rejected. Listing needs no spawn grant and exposes no grant or quota data.
`root_sessions_spawn` asks the owner when no active grant exists, as described above. `prompt`
records the baseline cursor and returns `accepted | refused | unknown`; `wait` reports `completed`
only after the matching `user/message.source.rpcId` and its associated `turn/end` commit with no
queued instance, returns bounded answer/events and the next cursor, reports pending input without
answering it, and treats timeout as read-only. `stop` is separate from grant revocation.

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
`request-id-conflict`, `not-session-owner`, `workspace-not-found`, `unknown-node`,
`session-service-unavailable`, `remote-unavailable`, `create-refused`, `prompt-refused`,
`stop-refused`, `delivery-unknown`, `cancelled`, `owner-consent-pending`, `owner-consent-denied`,
`owner-consent-cancelled`, `owner-consent-unavailable`, `managed-child-state-pending`,
`managed-child-state-uncertain`, `managed-child-state-persist-failed`, `policy-not-found`,
`policy-expired`, `policy-suspended`, `policy-state-corrupt`, `policy-state-persist-failed`, and
`schedule-guard-unavailable`. Prompt text, events, and credentials are not logged.

## Fail-closed lifecycle and scope

Host restart drops all grants, queued reservations, and in-memory lineage; persisted Automation
policies start suspended and accepted child ids/pending intents load from `managed-children.json`.
Plugin unload removes tools, the Client registrations, the owner-access routes, and the pre-step
listener, restores the Schedule wrapper, cancels pending owner questions, rejects late settlements,
clears in-memory grants and labels, and prevents disposed authority reuse; no grant path remains
while unloaded. Suspending a policy or losing guard coverage also revokes its outstanding Automation
and descendant grants. Owner reapproval requires the guard active in the current loaded interval and
records a new approval time, so older queued deliveries stay ineligible. Remote agents board
behavior, lead binding, workspace rules, and native UI are unchanged.
