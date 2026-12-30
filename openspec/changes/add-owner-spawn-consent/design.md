# Design

## Context

See `proposal.md` for motivation and the `owner-spawn-consent` delta spec for behavior contracts. The change sits on fresh `origin/main` `c04f4dd2460f98894ca26402d9e49c12830882b3`, DSH pinned to `0.4.0-rc.1`.

Current state verified in the checkout and installed DSH `0.4.0-rc.1`:

- `packages/plugin-session-tools` is Host-only. It ships `sessionSpawnAuthority` (memory-only grants, bounded quotas/expiry, in-memory lineage) and `sessionToolsHost` (`list`, `spawn`, `prompt`, `wait`, `stop`). The `root_sessions_spawn` tool calls `host.spawn` directly; without an active grant the authority throws `grant-required`. There is no owner UI or owner-access route.
- `SessionSpawnAuthority.grant` accepts the bounded request fields, normalizes them, binds the caller session and replaces any previous grant for that session. `authority.lineageOf`/`lineageChildren` identify managed spawned children, but `lineages` is in memory and cleared in `dispose()`. `reserveSpawn` generates deterministic spawned ids `session-ts-<24 lowercase hex>`; `completeSpawn` records accepted session ids and may accept a controller-returned id that differs from the reservation id. `SessionToolsHost.spawn` validates/reserves with the active grant and is the only spawn path; the remote target receives the forwarded grant, calls its own `host.spawn`, and records its own lineage for the actual child id.
- DSH `SessionHeader` persists `origin: 'subagent' | 'side' | 'rewind'`, `parentSession`, and `delegationDepth`. `sessionController.create` accepts only `workspaceId`/`cwd`, optional `sessionId`, and `agentPreset`; it cannot stamp managed-child provenance or a custom origin. `sessionBinding` already reads the live/persisted header for workspace validation.
- DSH `@deepseek-ai/dsh-user-questions` exposes `ctx.userQuestions.ask({ agent, signal, questions })`. An `approval` intent requires one question, non-empty detail, no `multiSelect`, no `wait`, distinct action labels exactly covering the offered options, and rejects subagent origin with `DELEGATED_CALLER`; the caller's exact live agent is authenticated through the AgentRegistry. Answers return the original option labels. Error codes in the installed package include `ASK_ABORTED` (signal/turn cancellation), `ASK_TIMED_OUT` (only with `timeoutMs`), `NO_PROVIDER`, `CALLER_NOT_LIVE`, `PROVIDER_ERROR`, and `BAD_INTENT`. Omitting `timeoutMs` waits indefinitely; the question remains answerable across client reconnects. CUA uses this seam for its application-access prompt and catches `ASK_ABORTED`/`DELEGATED_CALLER`; its old `ASK_CANCELLED` spelling is not in the installed user-questions service.
- DSH Client renders approval intents through the shared `conversation.approval.card` factory. CUA mounts its own `conversation.composer` chain selector for its question id, answers with `intent.approve`/`intent.reject`, and uses localized `display` copy while option labels stay canonical answer values. Slot `conversation.composer` is a session-scoped chain and `conversation.input.dock` is a session-scoped list; registration `inject` receives the current `sessionId`.
- DSH Web/Connection authentication is owner-wide at the Host: every matched route requires a live Peer, exact routes require the owner principal through `connection.requestRejection`, and DSH's Remote access model gives the owner unfiltered access to sessions while non-owner principals are filtered by `remoteAccess`. There is no DSH per-session HTTP capability or trusted connection-to-current-session binding; a route's session id is a resource selector under owner authentication. `packages/plugin-admin-indicator` demonstrates the same-origin authenticated route pattern with `ctx.webServer.register(...)`, `ctx.connection.requestRejection({ headers })`, and Client `fetch` with `credentials: 'same-origin'`.
- `SessionToolsHost.list` filters local/remote targets by `authority.getGrant(caller)` even when that grant is revoked or expired. `SessionToolsHost.spawn` enforces the active grant's node/workspace scope and quotas in `reserveSpawn`. Reusing `list` for consent prevalidation would let a stale inactive grant block a new target; widening `list` would change the model-visible tool's grant-scope behavior.
- `scripts/build.ts` builds `src/client/index.tsx` into `lib/client.js` when `dsh.client` is declared; `tsconfig.check.json` typechecks client sources. `tsconfig.json` in the package is Host-only, matching other client-bearing plugins.
- The approved prototype is tracked at `design/approved/index.html` (user choice: "Мне нравится вариант 1"). State captures: `pending.png`, `allowed.png`, `allowed-popover.png`, `revoked.png`, `mobile-390.png`. The approved flow is: spawn-time approval card in the composer with target/workspace, fixed limits and risk explanation → allow creates bounded access and spawns → active access chip with countdown/usage → details popover → revoke or expiry hides access and a later spawn requests consent again. Rejection/cancellation shows no session; the mobile 390 layout has no horizontal overflow. Prototype revision is the shared dir-1 draft; approval covers the journey structure and visual direction, not implementation details.

## Goals / Non-Goals

**Goals:**

- Implement the selected variant 1 journey for ordinary root sessions: one explicit owner decision at first ungranted spawn, a short-lived bounded grant for that session/target, and visible revocable access in the DSH Client.
- Keep all grant authority in Host memory. No model tool accepts grant arguments or can create, widen, or revoke a grant; the owner question is answered only through the DSH human answer channel.
- Refuse managed children and subagents across restart/unload on local and paired-PC targets, without persisting grants.
- Preserve existing active grant sources, local/remote spawn semantics, board/lead behavior, and fail-closed behavior on restart/unload.

**Non-Goals:**

- No owner settings page, standalone pre-grant panel (variant 3), or per-spawn one-shot variant (variant 2).
- No persistent grants across Host restart; no remote grant-management UI; no Automation policy UI.
- No per-session HTTP isolation guarantee: the owner-access route follows DSH's owner-wide authentication and treats the session id as a selector.
- No DSH upstream changes, new protocol fields on the model tools, or changes to Remote agents production code.
- No migration of existing grants; existing active grants keep their current scope and bypass the prompt. Existing managed children are covered by the deterministic legacy id grammar.

## Decisions

### Consent lives between the spawn tool and the existing grant-only Host service

`root_sessions_spawn` keeps its current argument schema (`nodeId`, `workspaceId`, `agentPreset`, `requestId`). Its execution path first checks the calling session's grant:

- Active (not revoked, `expiresAt > now`, any source): call `sessionToolsHost.spawn` directly; existing scope/quota/expiry errors are returned unchanged. The owner can revoke through the chip to request different access.
- Missing, revoked, or expired: validate the live caller and target, ask the owner, and only on exact allow call `sessionSpawnAuthority.grant` and then `sessionToolsHost.spawn`.

The owner-consent branch requires `exec.agent` to be the exact live root agent and derives the caller session from that agent; it passes that agent to `userQuestions.ask`. A missing live agent fails closed rather than trusting a bare session id. `SessionToolsHost.spawn` remains grant-only so direct service callers, Automation grants, and Remote agents transport keep their existing contract. The alternative of returning `ask` from `tools/pre-execute` and granting inside the tool body was rejected: it separates the owner decision from grant issuance and makes the tool body depend on an implicit approved state. A separate model-callable grant tool was rejected because it violates the non-escalation boundary.

### Consent-only target prevalidation ignores inactive grant scope

Add a Host method used only by the consent helper (not exposed as a model tool) that validates and describes a spawn target without consulting `authority.getGrant`:

- Local: require an available session controller (`session-service-unavailable` otherwise), find the workspace in the registered local catalog (`workspace-not-found` otherwise), and return its title.
- Remote: require the Remote transport (`remote-unavailable` otherwise), call `listTargets()` once, find the requested node (missing/unknown/revoked/untrusted node yields `unknown-node`), refuse an unreachable target with the target's error code or `remote-unavailable`, and find the workspace in its catalog (`workspace-not-found` otherwise). Return target label and workspace title when present.

This path never filters by revoked/expired grant scope and does not widen the model-visible `root_sessions_list`: `list` keeps its existing grant-filtered view, and active-grant spawn keeps all existing `reserveSpawn` scope/quota enforcement. After approval the Host creates the fixed grant and calls `sessionToolsHost.spawn`, which re-checks grant scope, quotas, and target availability; a spawn failure after approval is returned unchanged and the grant remains active until expiry/revocation. A regression test covers a changed local and remote target after revoke and after expiry, asserting the old scope no longer blocks the consent prompt.

### Durable managed-child refusal (grants stay memory-only)

`SessionSpawnAuthority` gains a durable managed-child registry, separate from grants:

- Storage: `managed-children.json` in the existing session-tools state directory (`stateDir`), version 1, holding only spawned session ids. Writes are atomic (temp file + rename) like `policies.json`; the registry is loaded on authority construction. `dispose()` clears in-memory grants/requests/lineages as before and does not clear the registry file.
- Population: `completeSpawn` records the actual accepted child session id in the durable registry (in addition to the in-memory lineage) on both the caller Host and the target Host of a paired-PC spawn. Normal local spawns and remote target spawns go through this method, so no Remote agents production transport change is needed. The registry stores no grants, scopes, limits, approvals, timestamps, or parent relationships, and never authorizes anything.
- Recognition: `isManagedChild(sessionId)` is true when the in-memory lineage exists, the durable registry contains the id, or the id matches the legacy deterministic grammar `/^session-ts-[0-9a-f]{24}$/` produced by `reserveSpawn` in the previous version. The durable record covers controller-returned ids that differ from the deterministic reservation id.
- Failure behavior: a corrupt/unreadable registry (invalid JSON, unsupported version, invalid id entries) sets a store-error state that disables owner consent fail-closed (`owner-consent-unavailable`) for all ungranted sessions, while legacy spawned-id children remain refused `grant-required` and existing active grants keep working. A failed registry write after an accepted spawn keeps the in-memory lineage and also sets the fail-closed state. Missing file means an empty registry: fresh installations have no children, and pre-upgrade children are still covered by the legacy id grammar.
- Legacy and unknown provenance: pre-upgrade children are identified by the deterministic spawned-session id grammar even without a durable record. A session with no durable marker, no legacy id, and ordinary header is treated as an ordinary root session eligible for a fresh owner decision, never auto-granted. Old versions ignore the new file on rollback and refuse all ungranted spawns with `grant-required`, so rollback is safe.
- Subagents: the consent guard reads the session binding/header and refuses `grant-required` without prompting when persisted `origin === 'subagent'` or `delegationDepth > 0`; an unavailable binding fails closed (`owner-consent-unavailable`). DSH `userQuestions.ask` rejects delegated callers with `DELEGATED_CALLER` as a second fence, mapped to `grant-required`.
- Tests cover local child refusal after unload/reload, paired-PC child refusal after target Host restart/reload (using the target's own state directory), legacy-id refusal without a marker, subagent refusal, corrupt/unwritable registry fail-closed behavior, and ordinary unknown-provenance eligibility.

### Fixed owner-consent limits and question contract

On exact owner approval the Host creates this memory-only grant:

| Field | Value |
|---|---|
| `sessionId` | exact live calling session id |
| `operations` | `spawn`, `prompt`, `wait`, `stop` (only for descendants) |
| `allowedNodeIds` | requested node, normalized `local` for this Host |
| `allowedWorkspaceIds` | requested registered workspace |
| `maxActiveChildren` | 2 |
| `maxTotalSpawns` | 3 |
| `maxSpawnsPerMinute` | 3 |
| `remainingDepth` | 0 |
| expiry | now + 10 minutes |
| `campaign` | `owner-consent` |
| `foreignSessionIds` | empty |
| `childPolicy` | absent |

The owner question id is `root-session-spawn-consent`; options are exactly `Allow access` and `Deny`; `intent.kind` is `approval` with `approve: 'Allow access'`, `reject: 'Deny'`, no `remember`, no `subject`, and localized `display` copy built at request time with the validated target label/workspace title and fixed limits in `en` and `ru`. `question` and `detail` carry the English fallback text with the same validated target details. Option labels stay canonical English answer values; `display.approve` is the localized allow label.

The client matches the question id and approval intent and passes to the shared card: localized title, detail, warning (`label`, `title`, `detail`), and `allowLabel` from `display.approve`. `onAllow` answers with the canonical `intent.approve` label and `onReject` with `intent.reject`; no remember or countdown is added. Host answer validation accepts only a single answer entry with id `root-session-spawn-consent`, `selected: ['Allow access']`, and no custom text or extra entries. Any other answer is denial (`owner-consent-denied`).

The consent wait omits `timeoutMs`: the request remains pending until the owner answers, the turn/signal aborts, or the Host unloads; it survives Client reconnect through the user-questions projection. Approval questions stay blocking (no `wait`). Error mapping:

- Owner reject or any non-exact/malformed/partial/multiple answer → `owner-consent-denied`.
- `ASK_ABORTED` (including an already-aborted turn signal), and defensively `ASK_TIMED_OUT`, → `owner-consent-cancelled`.
- Missing `userQuestions` service, missing/non-live agent, `NO_PROVIDER`, `CALLER_NOT_LIVE`, `PROVIDER_ERROR`, or `BAD_INTENT` → `owner-consent-unavailable`.
- `DELEGATED_CALLER` → `grant-required`.
- A second concurrent consent request from the same session while the first is pending → `owner-consent-pending`, with no second question; the marker clears in all outcomes.

No grant or spawn request is recorded before approval. A pre-approval cancellation or refusal leaves the request id unreserved, so a retry after reject/cancel/revoke/expiry presents a fresh question.

### Owner-access status and revoke route (owner-wide selection)

Add two authenticated same-origin routes to the session-tools Host plugin, registered only when `webServer` and `connection` are available:

- `GET /plugins/dsh-studio-session-tools/owner-access?sessionId=<id>` returns `{ ok: true, grant: OwnerAccessView | null }`.
- `POST /plugins/dsh-studio-session-tools/owner-access/revoke` with JSON `{ sessionId }` revokes the matching active owner-consent grant and returns `{ ok: true, revoked: boolean }`.

Authentication uses DSH's existing owner route protection: `ctx.webServer.register` requires an authenticated owner Peer by default, and the handler also rejects with `connection.requestRejection({ headers })` (401/403); same-origin browser trust is enforced by the WebServer/Connection admission before the handler. Wrong methods return 405, missing/invalid query or malformed/non-JSON body returns 400, and responses are `application/json` with `cache-control: no-store`. No route exposes or mutates automation or child grants; revoke only matches `source === 'owner'`, `campaign === 'owner-consent'`, not revoked, and expired grants return `revoked: false`. Revoking blocks future spawns while existing children continue running.

DSH has no trusted connection-to-session binding, and its owner principal is already allowed to inspect and control every session on the Host. The contract therefore explicitly uses owner-wide session selection: any authenticated owner connection may select any session id, and the id is a selector, not an isolation boundary. The UI requests the current session's id; tests verify that an authenticated owner request targeting another session reads/revokes that session's matching owner-consent grant while automation/child grants stay untouched. The earlier per-session isolation claim is removed. This is not a model-callable mutation: no tool exposes the route, and model tools do not hold the owner HTTP credential.

`OwnerAccessView` contains only: `sessionId`, `expiresAt`, `remainingMs` (Host-computed at response time), `totalSpawns`, `reservedSpawns`, `maxTotalSpawns`, `maxActiveChildren`, `allowedNodeIds`, `allowedWorkspaceIds`, `remainingDepth`, and optional presentation `nodeLabel`/`workspaceTitle` captured from consent-time prevalidation in a memory-only per-session label map (cleared on dispose). Only grants with `source === 'owner'`, `campaign === 'owner-consent'`, not revoked, and `expiresAt > now` are returned.

### Client surface, failure feedback, and retry

Add `src/client/index.tsx` (compiled to `lib/client.js`) with locale namespace `dsh-studio-session-tools` (English and Russian):

- `conversation.composer` chain entry matching `pendingInteraction.kind === 'question'`, one question with id `root-session-spawn-consent`, and `intent.kind === 'approval'`; renders the shared `conversation.approval.card` factory with `warning`, `title`, `description`, `allowLabel`, `canAnswer`, `onAllow`, and `onReject`. Answers use the canonical option labels; no new answer lifetime, remember toggle, or countdown is added.
- `conversation.input.dock` list entry for the current session: fetches the owner-access GET route while mounted and visible (2-second interval, paused when hidden, immediately refreshed on visibility), shows a compact chip with remaining time (from Host `remainingMs`, decremented locally between polls) and usage, opens a details popover anchored above the composer (target, expiry, limits, descendant note), and posts revoke. The chip hides when the Host reports no active grant, after a successful revoke, or when local countdown reaches zero. Requests are aborted on unmount or session change, and responses are ignored unless their captured session id and request sequence still match the current mounted session. On a polling failure the last known active chip stays visible with a localized "status unavailable" indicator and Retry action, and polling resumes; a revoke failure keeps the chip and shows an inline localized error with Retry. The chip is never optimistically hidden before Host confirmation or local expiry. Switching sessions clears old state immediately.
- No DOM outside the component, no private Harness modules, no `conversation.approval.card` replacement; tokens match existing DSH dark/light theme variables. If the Client bundle or custom card is absent, the shipped generic user-questions UI still renders the approval question and the Host remains fail-closed.

Packaging adds the `./client` export, `src/client` build output, `dsh.client` manifest (`platform: web`, `immediately: true`, injects `@deepseek-ai/dsh-client-ui-conversation`, `@deepseek-ai/dsh-client-ui-approval`, `@deepseek-ai/dsh-client-ui-user-questions`), required type-only dev dependencies at `0.4.0-rc.1`, and generated vendor/setup output. Existing Host `lib/index.js` signatures stay backward compatible.

### Frozen contracts and lane ownership

The matching question id/options/limits, error codes, route paths/statuses, and `OwnerAccessView` fields above are frozen before parallel work. Lane 1 (Host) owns `src/host/**`, Host tests, and the contract DTO declarations in `src/host/types.ts`; it does not touch `package.json`, the lockfile, or `src/client/**`. Lane 2 (Client) consumes that contract, may mirror the minimal response type without importing Host runtime code, and owns `src/client/**`, Client tests, `package.json`, `pnpm-lock.yaml`, client build output, and `README.md`. Generated `lib/**` and `packages/setup/node_modules/**` are never hand-edited; the Client lane runs `scripts/build.ts` for its tests, and integration task 3.2 regenerates and commits all generated output after both lanes. `pnpm-lock.yaml` is touched only by the Client lane.

## Risks / Trade-offs

- Owner-wide route: authenticated owner connections can read/revoke another session's owner-consent grant by id. That matches DSH's single-owner session model and is documented; no per-session isolation is claimed. Unauthenticated/cross-origin requests remain refused, and no model tool exposes grant mutation.
- Consent wait is indefinite while the turn is paused; the owner must answer, reject, or cancel the turn. Per-session pending marker prevents duplicate concurrent questions.
- Durable managed-child registry grows with accepted spawns (ids only). Corrupt/unwritable state disables consent fail-closed; legacy deterministic ids are conservatively refused even if a synthetic ordinary session used that id.
- Changed-target recovery after an active grant still requires revoke; only revoked/expired grant scope no longer blocks consent prevalidation.
- Post-approval spawn failure leaves the active 10-minute grant in place until revoke/expiry; the error is returned unchanged.
- Polling a local route every 2 seconds per mounted session is bounded and paused when hidden; failure states retain the last known state and expose retry.
- Fixed limits are deliberately not configurable in this change; a later owner-control change can tune them without widening this flow implicitly.
- Revoking access is separate from stopping sessions; existing children continue running until an explicit stop or expiry of their own lifecycle.

## Migration Plan

No data migration. Deploying the change adds the client bundle and routes, enables consent prompts for ungranted eligible spawns, and starts recording accepted spawned session ids in `managed-children.json` under the session-tools state directory. Existing in-memory grants keep working until expiry/revocation/restart; pre-upgrade children are identified by the deterministic `session-ts-` id grammar. Rollback removes the client bundle and routes, ignores the marker file, and leaves the existing grant-only Host contract intact; ungranted spawns return `grant-required`. No release or deployment is performed by this change.
