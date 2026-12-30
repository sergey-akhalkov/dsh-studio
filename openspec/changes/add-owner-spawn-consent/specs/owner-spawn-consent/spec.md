# Spec Delta

## Purpose

Adds an owner-facing consent flow for root-session spawning: an ordinary session asks the owner through the Host approval seam, an explicit approval creates a short-lived bounded grant, and the owner can see and revoke active access.

## ADDED Requirements

### Requirement: Owner consent at spawn

When an ordinary root session calls `root_sessions_spawn` without an active owner grant, the Host SHALL request one owner decision through the human approval seam before creating a grant or session. The request MUST name the target PC and registered workspace, show the fixed scope and limits, and accept only the owner's explicit allow action.

#### Scenario: Ungranted session requests consent

- **WHEN** an ordinary root session with no active owner grant calls `root_sessions_spawn` for a registered workspace on reachable local or paired target
- **THEN** the Host prompts the owner with the target and limits before any grant or session is created

#### Scenario: Owner allows access

- **WHEN** the owner selects the allow action on the pending consent request
- **THEN** the Host records the bounded owner-consent grant for that exact session and target, then executes the spawn

#### Scenario: Owner refuses or leaves the request unanswered

- **WHEN** the owner rejects the request, the turn or signal is cancelled, or the approval seam is unavailable
- **THEN** no grant and no session are created, and the tool fails closed with a named consent error

#### Scenario: Active grant needs no new prompt

- **WHEN** the calling session already has an active owner-consent grant and calls `root_sessions_spawn` within its scope and limits
- **THEN** the Host spawns without another prompt

### Requirement: Fixed owner-consent grant

An owner-consent grant SHALL be memory-only and bound to the calling session, requested target PC, and workspace. It MUST permit the lifecycle operations for spawned descendants, allow 10 minutes, up to 3 total spawns, 2 active children, and 3 spawns per minute, and MUST set remaining depth to zero with no child policy.

#### Scenario: Grant is bounded to the requested target

- **WHEN** the owner approves consent for one workspace on one PC
- **THEN** the resulting grant rejects another workspace, another PC, and delegation to descendants

#### Scenario: Limits and expiry are enforced

- **WHEN** the grant expires, is revoked, or reaches its active, total, or rate limit
- **THEN** further spawns are refused without widening or silently replacing the grant

#### Scenario: Host restarts

- **WHEN** the Host restarts while an owner-consent grant exists
- **THEN** the grant is gone and a later spawn requests consent again

#### Scenario: Model supplies grant authority

- **WHEN** a model passes grant, limit, role, or approval fields in arguments or tries to answer its own request
- **THEN** the Host ignores or rejects those fields and accepts only owner-issued Host state

### Requirement: Owner access status and revocation

The Host SHALL expose an authenticated same-origin owner-access surface for the current session's owner-consent grant. The Client MUST show active access near the composer with remaining time, usage, target scope, and a revoke action; it MUST hide access when the grant expires or is revoked and MUST not be available to model tools.

#### Scenario: Active access is visible

- **WHEN** an owner-consent grant becomes active for the current session
- **THEN** the composer shows an access chip with remaining time and usage, and its details show the target and limits

#### Scenario: Owner revokes access

- **WHEN** the owner activates revoke in the access details
- **THEN** the Host revokes that owner-consent grant, the chip disappears, and a later spawn requests consent again without stopping existing sessions

#### Scenario: Access expires or is absent

- **WHEN** the grant expires or no owner-consent grant exists
- **THEN** the chip is hidden and the next ungranted spawn presents a fresh consent request

#### Scenario: Unauthenticated access is refused

- **WHEN** a request to the owner-access route lacks valid same-origin authentication or names another session
- **THEN** the Host refuses it without reading or changing grant state

### Requirement: Approval card presentation

The Client SHALL present a pending owner-consent request in the composer using the shared approval card with a warning strip, localized question and detail copy, risk explanation, scope and limits, and explicit reject and allow actions. The card MUST return exactly one owner decision and preserve the rest of the composer and conversation.

#### Scenario: Pending request shows the warning card

- **WHEN** a `root_sessions_spawn` consent request is waiting for the owner
- **THEN** the composer shows the approval card with target, limits, risk explanation, and reject and allow actions

#### Scenario: Decision settles the card

- **WHEN** the owner clicks allow or reject, or the request is cancelled
- **THEN** the card settles once, the choice is returned to the waiting Host, and the normal composer returns

#### Scenario: English and Russian copy

- **WHEN** the active Client locale is English or Russian
- **THEN** the card title, detail, risk explanation, and action labels use that locale

### Requirement: Consent boundaries and recovery

The Host MUST refuse owner-consent requests from managed spawned children and DSH subagents, and MUST refuse unknown workspaces, unreachable remote targets, and unknown nodes before prompting. After rejection, cancellation, revocation, expiry, or restart, the owner MUST be able to retry and receive a fresh consent request when the caller is otherwise eligible.

#### Scenario: Child or subagent asks for consent

- **WHEN** a session spawned by `root_sessions_spawn` or a DSH subagent without a grant calls `root_sessions_spawn`
- **THEN** the Host refuses with `grant-required` without prompting the owner

#### Scenario: Invalid target before prompt

- **WHEN** the requested node is unavailable or the workspace is not registered
- **THEN** the Host refuses with the existing target error and shows no approval request

#### Scenario: Retry after refusal or revocation

- **WHEN** the owner rejected an earlier request or revoked the previous grant and an eligible session calls again
- **THEN** the Host presents a fresh consent request rather than reusing the old decision or grant
