## MODIFIED Requirements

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
