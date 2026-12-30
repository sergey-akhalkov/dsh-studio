# Design

## Context

See `proposal.md` for motivation and the `owner-spawn-consent` delta spec for behavior contracts. The change sits on fresh `origin/main` `c04f4dd2460f98894ca26402d9e49c12830882b3`, DSH pinned to `0.4.0-rc.1`.

Current state verified in the checkout:

- `packages/plugin-session-tools` is Host-only. It ships `sessionSpawnAuthority` (memory-only grants, bounded quotas/expiry, lineage) and `sessionToolsHost` (`list`, `spawn`, `prompt`, `wait`, `stop`). The `root_sessions_spawn` tool calls `host.spawn` directly; without an active grant the authority throws `grant-required`. There is no owner UI or owner-access route.
- `SessionSpawnAuthority.grant` accepts the bounded request fields, normalizes them, binds the caller session and replaces any previous grant for that session. `authority.lineageOf(sessionId)` identifies a managed spawned child. `SessionToolsHost.spawn` validates the target and reserves quota before creation and remains the only spawn path.
- DSH `@deepseek-ai/dsh-user-questions` exposes `ctx.userQuestions.ask({ agent, signal, questions })`. A question with `intent.kind === 'approval'` carries `approve`/`reject` option labels, optional `remember`, optional `subject`, and localized `display` copy (`question`, optional `detail`, optional `approve`). DSH authenticated the exact live agent and rejects sessions with `origin: 'subagent'` (`DELEGATED_CALLER`). CUA uses this same seam for its application-access prompt.
- DSH Client renders `intent.kind === 'approval'` through the shared `conversation.approval.card` factory (warning strip, title, description, optional warning popover, allow/reject buttons, focus/escape handling). CUA mounts its own `conversation.composer` chain selector for its question id and calls `renderFactorySlot('conversation.approval.card', …)`.
- DSH Client slots include `conversation.composer` (chain, session scope) and `conversation.input.dock` (list, session scope). Slot registration `inject` receives the current `sessionId` for session-scoped slots. `packages/plugin-admin-indicator` demonstrates the same-origin authenticated Host route pattern with `ctx.webServer.register(...)` and `ctx.connection.requestRejection({ headers })`, and the Client bundle fetch pattern (`credentials: 'same-origin'`).
- `scripts/build.ts` builds `src/client/index.tsx` into `lib/client.js` when `dsh.client` is declared; `tsconfig.check.json` typechecks client sources. `tsconfig.json` in the package is Host-only, matching other client-bearing plugins.
- The approved prototype is tracked at `design/approved/index.html` (user choice: "Мне нравится вариант 1"). State captures: `pending.png`, `allowed.png`, `allowed-popover.png`, `revoked.png`, `mobile-390.png`. The approved flow is: spawn-time approval card in the composer with target/workspace, fixed limits and risk explanation → allow creates bounded access and spawns → active access chip with countdown/usage → details popover → revoke or expiry hides access and a later spawn requests consent again. Rejection/cancellation shows no session; the mobile 390 layout has no horizontal overflow. Prototype revision is the shared dir-1 draft; approval covers the journey structure and visual direction, not implementation details.

## Goals / Non-Goals

**Goals:**

- Implement the selected variant 1 journey for ordinary root sessions: one explicit owner decision at first ungranted spawn, a short-lived bounded grant for that session/target, and visible revocable access in the DSH Client.
- Keep all authority in Host state. No model tool accepts grant arguments or can create, widen, or revoke a grant; the owner question is answered only through the DSH human answer channel.
- Preserve the existing authority, local/remote spawn semantics, board/lead behavior, and fail-closed behavior on restart/unload.

**Non-Goals:**

- No owner settings page, standalone pre-grant panel (variant 3), or per-spawn one-shot variant (variant 2).
- No persistent grants across Host restart; no remote grant-management UI; no Automation policy UI.
- No DSH upstream changes, new protocol fields on the model tools, or changes to Remote agents production code.
- No migration of existing owner grants; existing grants keep their current scope and bypass the prompt.

## Decisions

### Consent lives between the spawn tool and the existing grant-only Host service

`root_sessions_spawn` keeps its current argument schema (`nodeId`, `workspaceId`, `agentPreset`, `requestId`). Its execution path checks the calling session's current grant:

- Active (not revoked, `expiresAt > now`): call `sessionToolsHost.spawn` directly; existing scope/quota/expiry errors are returned unchanged. The owner can revoke through the chip to request different access.
- Missing, revoked, or expired: validate the caller and target, ask the owner, and only on exact allow call `sessionSpawnAuthority.grant` and then `sessionToolsHost.spawn`.

`SessionToolsHost.spawn` remains grant-only so direct service callers, Automation grants, and Remote agents transport keep their existing contract. The alternative of returning `ask` from `tools/pre-execute` and granting inside the tool body was rejected: it separates the owner decision from grant issuance and makes the tool body depend on an implicit approved state. A separate model-callable grant tool was rejected because it violates the non-escalation boundary.

### Caller and target validation before prompting

The consent helper requires an authenticated ordinary root caller with a live `exec.agent`. Managed children (`authority.lineageOf(caller) !== undefined`) and subagents receive `grant-required` without prompting; `userQuestions.ask` independently rejects delegated subagents. Before showing a card, the helper resolves the target through `sessionToolsHost.list`/`localCatalog`: unknown workspace yields `workspace-not-found`, missing Remote transport yields `remote-unavailable`, and an unreachable/unknown node yields the existing target error. No grant is consumed or created before validation.

A per-session in-memory in-flight marker prevents concurrent duplicate prompts. If another consent request is already waiting for the same session, the second call fails closed with `owner-consent-pending` without prompting again.

### Fixed owner-consent limits and question contract

On exact owner approval the Host creates this memory-only grant:

| Field | Value |
|---|---|
| `sessionId` | exact calling session id |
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

The owner question id is `root-session-spawn-consent`; options are exactly `Allow access` and `Deny`; `intent.kind` is `approval` with no `remember`, no `subject`, and `display` copy in `en` and `ru`. `question` and `detail` carry English fallback text. The client matches the question id and approval intent and passes to the shared card: localized title, detail, warning (`label`, `title`, `detail`), and `allowLabel` from `display.approve`. The Host accepts only a single selected `Allow access` with no custom text (or exact localized label mapping from the same contract); any other answer is denial. `ASK_CANCELLED`, abort, `ASK_TIMED_OUT`, `NO_PROVIDER`, `DELEGATED_CALLER`, missing agent/service, or unknown answer produce named fail-closed errors (`owner-consent-denied`, `owner-consent-cancelled`, `owner-consent-unavailable`) and create no grant or session.

### Owner-access status and revoke route

Add two authenticated same-origin routes to the session-tools Host plugin, registered only when `webServer` and `connection` are available:

- `GET /plugins/dsh-studio-session-tools/owner-access?sessionId=<id>` returns `{ ok: true, grant: OwnerAccessView | null }`.
- `POST /plugins/dsh-studio-session-tools/owner-access/revoke` with `{ sessionId }` revokes the matching active owner-consent grant and returns `{ ok: true, revoked: boolean }`.

Both reject missing/invalid connection auth via `connection.requestRejection` with 401/403, wrong methods with 405, malformed input with 400, and never mutate or expose automation/child grants or grants for another session. `OwnerAccessView` contains only `sessionId`, `expiresAt`, `totalSpawns`, `reservedSpawns`, `maxTotalSpawns`, `maxActiveChildren`, `allowedNodeIds`, `allowedWorkspaceIds`, `remainingDepth`, and optional resolved `nodeLabel`/`workspaceTitle` for presentation. Only grants with `source === 'owner'`, `campaign === 'owner-consent'`, not revoked, and `expiresAt > now` are returned; revoke only succeeds for that matching grant. Revoking blocks future spawns (the next spawn prompts again) but does not stop existing sessions.

The alternative of exposing grant state through existing authority fields directly was rejected: the UI needs a session-scoped, sanitized, authenticated read/revoke seam, not raw authority access.

### Client surface and graceful fallback

Add `src/client/index.tsx` (compiled to `lib/client.js`) with locale namespace `dsh-studio-session-tools` (English and Russian):

- `conversation.composer` chain entry with selector matching `pendingInteraction.kind === 'question'`, one question with id `root-session-spawn-consent`, and `intent.kind === 'approval'`; renders the shared `conversation.approval.card` factory with `warning`, `title`, `description`, `allowLabel`, `canAnswer`, `onAllow`, and `onReject`. Answers are the exact option labels; no new answer lifetime or request is created.
- `conversation.input.dock` list entry for the current session: polls the authenticated owner-access GET route while mounted (2-second interval, paused when hidden, cleanup on unmount), shows a compact chip with remaining time and usage when active, opens a details popover anchored above the composer (target, expiry, limits, descendant note), and posts revoke. The chip disappears immediately after revoke or local expiry.
- No DOM outside the component, no private Harness modules, no `conversation.approval.card` replacement; tokens match existing DSH dark/light theme variables. If the Client bundle or custom card is absent, the shipped generic user-questions UI still renders the approval question and the Host remains fail-closed.

Packaging adds the `./client` export, `src/client` build output, `dsh.client` manifest (`platform: web`, `immediately: true`, injects `@deepseek-ai/dsh-client-ui-conversation`, `@deepseek-ai/dsh-client-ui-approval`, `@deepseek-ai/dsh-client-ui-user-questions`), required type-only dev dependencies at `0.4.0-rc.1`, and generated vendor/setup output. Existing Host `lib/index.js` signatures stay backward compatible.

## Risks / Trade-offs

- Polling owner-access state adds a small local request every 2 seconds per mounted session → bounded, same-origin, auth-checked, paused while hidden, and aborted on unmount; a push event channel is unnecessary for a short-lived owner-only grant.
- `userQuestions.ask` needs an interactive Client answerer; headless/unattended sessions fail closed with `owner-consent-unavailable` and no grant. Automation grants continue to work through their existing path.
- The shared approval card is owned by DSH; version pin `0.4.0-rc.1` and client inject keep it aligned, and the generic question fallback preserves the decision if custom UI cannot load.
- Fixed limits are deliberately not configurable in this change; a later owner-control change can tune them without widening this flow implicitly.
- Concurrent spawn calls from one session could otherwise race two prompts; the per-session pending marker makes the second fail closed with `owner-consent-pending`.
- Revoking access is separate from stopping sessions; existing children continue running until an explicit stop or expiry of their own lifecycle.

## Migration Plan

No data migration. Deploying the change adds the client bundle and routes and enables consent prompts for ungranted eligible spawns; existing in-memory owner/automation/child grants keep working until their current expiry/revocation/restart. Rollback removes the client bundle and routes and leaves the existing grant-only Host contract intact. No release or deployment is performed by this change.
