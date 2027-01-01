# owner-spawn-consent Specification

## Purpose

Adds an owner-facing consent flow for root-session spawning: an ordinary session asks the owner through the Host approval seam, an explicit approval creates a short-lived bounded grant, the owner can see and revoke active access, and managed children stay barred from consent across restarts on local and paired-PC targets.

## Requirements

### Requirement: Owner consent at spawn

When an ordinary root session calls `root_sessions_spawn` without an active spawn grant, the Host SHALL request one owner decision through the human approval seam before creating a grant or session. The request MUST name the validated target and fixed limits, accept only explicit owner allow, and have no automatic expiry timer.

#### Scenario: Ungranted session requests consent

- **WHEN** an ordinary root session with no active spawn grant calls `root_sessions_spawn` for a registered workspace on a reachable local or paired target
- **THEN** the Host prompts the owner with the target and limits before any grant or session is created, and the question carries no expiry timer

#### Scenario: Owner allows access

- **WHEN** the owner selects the allow action on the pending consent request
- **THEN** the Host records the bounded owner-consent grant for that exact session and target, then executes the spawn

#### Scenario: Owner refuses or leaves the request unanswered

- **WHEN** the owner rejects the request, the turn or signal is cancelled, or the approval seam is unavailable
- **THEN** no grant and no session are created, and the tool fails closed with a named consent error

#### Scenario: Active owner-consent grant needs no new prompt

- **WHEN** the calling session already has an active owner-consent grant and calls `root_sessions_spawn` within its scope and limits
- **THEN** the Host spawns without another prompt

#### Scenario: Existing grant sources stay unchanged

- **WHEN** the calling session holds an active automation or child grant
- **THEN** the Host uses the existing grant path without an owner-consent prompt and returns its existing scope, quota, and expiry errors unchanged

### Requirement: Consent target validation

Before prompting, the Host SHALL validate that the requested local or paired target, its service, and the workspace are available and registered. Consent validation MUST NOT apply the scope of a revoked or expired grant; active-grant enforcement stays unchanged.

#### Scenario: Changed target after revoked or expired grant

- **WHEN** a revoked or expired grant was scoped to one PC and workspace, and the session requests a different registered, reachable workspace or paired target
- **THEN** the Host does not reject the target from the inactive grant's scope, prompts the owner for the new target, and on approval grants and attempts only that new target

#### Scenario: Invalid target before prompt

- **WHEN** the requested node is unavailable or unknown, the workspace is not registered, or the remote transport is unavailable
- **THEN** the Host refuses with the existing target error and shows no approval request

### Requirement: Fixed owner-consent grant

An owner-consent grant SHALL be memory-only and bound to the calling session, requested target PC, and workspace. It MUST permit the lifecycle operations for spawned descendants, allow 10 minutes, up to 3 total spawns, 2 active children, and 3 spawns per minute, and MUST set remaining depth to zero with no child policy.

#### Scenario: Grant is bounded to the requested target

- **WHEN** the owner approves consent for one workspace on one PC
- **THEN** the resulting grant rejects another workspace, another PC, and delegation to descendants

#### Scenario: Limits and expiry are enforced

- **WHEN** the grant expires, is revoked, or reaches its active, total, or rate limit
- **THEN** further spawns under that grant are refused without widening; expiry or revocation requires a fresh explicit owner decision before another grant, and an exhausted active grant grants no more access without expiry or revocation

#### Scenario: Host restarts

- **WHEN** the Host restarts while an owner-consent grant exists
- **THEN** the grant is gone and a later ordinary spawn requests consent again

#### Scenario: Model supplies grant authority

- **WHEN** a model passes grant, limit, role, or approval fields in arguments or tries to answer its own request
- **THEN** the Host ignores or rejects those fields and accepts only owner-issued Host state

### Requirement: Durable managed-child identification

The Host MUST identify managed children across restart and unload on local and paired-PC targets while keeping grants memory-only. Before creating a session it MUST persist a pending spawn intent; after an accepted spawn it MUST atomically record the actual returned session id and clear the intent on caller and target Hosts. Pre-upgrade deterministic spawned-session ids MUST stay recognized.

#### Scenario: Local child with controller-returned id after restart or unload

- **WHEN** a locally spawned child is created with an actual session id that differs from the deterministic reservation id, has no active grant, the session-tools Host restarts or reloads, and the child calls `root_sessions_spawn`
- **THEN** the Host refuses with `grant-required` without prompting the owner

#### Scenario: Paired-PC child with controller-returned id after target restart or unload

- **WHEN** a child on a paired target is created with an actual session id that differs from the deterministic reservation id, has no active grant, the target Host restarts or reloads, and the child calls `root_sessions_spawn`
- **THEN** the target Host refuses with `grant-required` without prompting the owner

#### Scenario: Legacy deterministic child without a registry record

- **WHEN** a pre-upgrade child session has an id matching the deterministic spawned-session id grammar and no durable child record exists
- **THEN** the Host still refuses with `grant-required` without prompting the owner

#### Scenario: Legacy child with nonmatching actual id

- **WHEN** a pre-upgrade child's actual session id did not match the deterministic grammar and no durable child record exists, and the Host restarts
- **THEN** the child is indistinguishable from an ordinary root and follows the unknown-provenance rule: eligible for a fresh explicit owner decision, never auto-granted

### Requirement: Managed-child and subagent boundaries

The Host MUST refuse owner consent without prompting for DSH subagents identified by persisted origin or delegation depth. Corrupt, unreadable, unwritable, or unresolved durable provenance state MUST disable owner consent fail-closed without affecting active grants. Sessions with no managed, legacy, or subagent provenance SHALL stay eligible for a fresh owner decision and never be auto-granted.

#### Scenario: Subagent asks for consent

- **WHEN** a DSH subagent with persisted subagent origin or non-zero delegation depth calls `root_sessions_spawn`
- **THEN** the Host refuses with `grant-required` without prompting the owner

#### Scenario: Provenance persistence fails

- **WHEN** the pending intent cannot be persisted before session creation, or recording an accepted child id fails after creation
- **THEN** the first case aborts the spawn before creating a session, and the second keeps owner consent fail-closed in the current process and after restart without prompting, while active grants keep working

#### Scenario: Unresolved intent or corrupt provenance record

- **WHEN** the durable managed-child record cannot be read or validated, or holds an unresolved pending spawn intent at Host startup
- **THEN** owner consent fails closed with `owner-consent-unavailable` for ungranted sessions without prompting, known legacy spawned-id children are still refused, and existing active grants keep working

#### Scenario: Ordinary session without managed provenance

- **WHEN** an ordinary root session has no durable managed-child record, no legacy spawned id, and no subagent provenance
- **THEN** the Host treats it as eligible for a fresh owner decision and never grants access without that decision

### Requirement: Owner-wide owner-access routes

The Host SHALL expose authenticated same-origin routes through DSH's owner-only exact Fetch channel to read or revoke the matching active owner-consent grant for a selected session id. DSH authenticates the owner across the Host, so the id is a selector, not an isolation boundary. Routes MUST return only sanitized active owner-consent state and MUST NOT expose or mutate automation or child grants. The read view SHALL also include the direct child sessions spawned by the selected session under the owner-consent campaign, as sanitized entries carrying only the child session id, target node id, workspace id, and creation time.

#### Scenario: Unauthenticated or non-owner access is refused

- **WHEN** a request lacks a valid owner credential, carries a non-owner authenticated principal, comes from a cross-origin or disposed peer, or uses an unsupported method or malformed input
- **THEN** the Host refuses it without reading or changing grant state

#### Scenario: Authenticated owner selects another session

- **WHEN** an authenticated owner connection asks for the view or revoke of another session id
- **THEN** the Host applies the documented owner-wide selection to that session's matching owner-consent grant only, leaves automation and child grants untouched, and returns the spawned-session list for that selected session only

#### Scenario: View lists only owner-consent children of the selected session

- **WHEN** the selected session has an active owner-consent grant and direct children spawned under that campaign
- **THEN** the view lists those children with only their session id, node id, workspace id, and creation time, and omits children created under automation or child grants and children of other sessions

### Requirement: Active access visibility and recovery

The Client MUST show active access near the composer in a full-width composer-dock card with remaining time, usage, target scope, revoke, and the sessions spawned under that access. A compact header row shows the status, remaining time, usage, and a Details/Collapse disclosure; expanding it in place reveals the target, limits, spawned-session entries, and Revoke access without a floating popover. Local spawned sessions SHALL be keyboard-accessible links that open that session when the Client's session-navigation service is available; when that service is unavailable they render as plain text instead of dead links. Paired-PC children are shown with their node label as non-clickable text, and the spawned-sessions section is hidden when there are none. The Client MUST hide access only after confirmed revocation or expiry or local expiry, keep the last known state with error and retry when polling or revocation fails, keep that error and Retry action visible even when the details are collapsed, keep the panel expanded with the disclosure disabled while revocation is in flight, and ignore stale responses after switching sessions. Access remains unavailable to model tools.

#### Scenario: Active access is visible

- **WHEN** an owner-consent grant becomes active for the current session
- **THEN** the composer shows a full-width access dock card with remaining time and usage in its header, and activating Details reveals the target, limits, spawned sessions, and Revoke access in place

#### Scenario: Spawned sessions open from the details

- **WHEN** the expanded access details list a local spawned child session
- **THEN** activating that entry opens the spawned session when session navigation is available, an untitled child shows a localized fallback plus a short id suffix, a paired-PC child is shown with its node label but is not clickable locally, and an empty list is omitted

#### Scenario: Session navigation is unavailable

- **WHEN** the Client's session-navigation service is unavailable while the details list a local spawned child
- **THEN** the child's title is rendered as plain text without a link or button, and the rest of the details and Revoke access remain usable

#### Scenario: Owner revokes access

- **WHEN** the owner activates revoke in the access details
- **THEN** the Host revokes that owner-consent grant, the panel stays expanded with the disclosure disabled and revoke action showing in-flight state until confirmation, the dock disappears after confirmation, and a later spawn requests consent again without stopping existing sessions

#### Scenario: Access expires or is absent

- **WHEN** the grant expires or no owner-consent grant exists
- **THEN** the dock is hidden and the next ungranted spawn presents a fresh consent request

#### Scenario: Polling or revocation fails

- **WHEN** owner-access polling fails or the revoke request fails
- **THEN** the Client keeps the last known active dock with a visible inline error and Retry action instead of falsely claiming revocation, the error and Retry remain visible when the owner collapses the details, a retry of a failed revoke auto-expands the panel and disables the disclosure while in flight, and responses from a previously selected session are ignored after the session changes

### Requirement: Approval card presentation

The Client SHALL present a pending owner-consent request in the composer using the shared approval card with a warning strip, localized question and detail copy, risk explanation, scope and limits, and explicit reject and allow actions. The card MUST return exactly one owner decision, MUST NOT add a remember option or countdown, and MUST preserve the rest of the composer and conversation.

#### Scenario: Pending request shows the warning card

- **WHEN** a `root_sessions_spawn` consent request is waiting for the owner
- **THEN** the composer shows the approval card with target, limits, risk explanation, and reject and allow actions

#### Scenario: Decision settles the card

- **WHEN** the owner clicks allow or reject, or the request is cancelled
- **THEN** the card settles once, the choice is returned to the waiting Host, and the normal composer returns

#### Scenario: English and Russian copy

- **WHEN** the active Client locale is English or Russian
- **THEN** the card title, detail, risk explanation, scope, limits, and action labels use that locale, while the returned answer uses the exact canonical option label

### Requirement: Consent boundaries and recovery

The Host MUST refuse unknown or unreachable targets and unregistered workspaces before prompting, reject a concurrent consent request from the same session without a second prompt, and present a fresh decision after rejection, cancellation, revocation, expiry, or restart. A missing live caller or answerer, and any non-exact answer, MUST fail closed without creating a grant or session.

#### Scenario: Retry after refusal or revocation

- **WHEN** the owner rejected an earlier request or revoked the previous grant and an eligible session calls again
- **THEN** the Host presents a fresh consent request rather than reusing the old decision or grant

#### Scenario: Concurrent consent request

- **WHEN** a second consent request arrives for the same session while the first is waiting for the owner
- **THEN** the Host refuses it with `owner-consent-pending` without showing another approval request

#### Scenario: Missing caller or malformed answer

- **WHEN** the calling agent is not a live authenticated root session, no answerer is available, or the returned answer is not exactly the single allow action
- **THEN** the Host fails closed with a named consent error and creates no grant or session
