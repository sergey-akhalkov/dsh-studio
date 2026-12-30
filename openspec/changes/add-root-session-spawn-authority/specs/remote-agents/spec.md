# Spec Delta

## ADDED Requirements

### Requirement: Authorized remote root-session transport

While Remote agents is configured and active, its Host SHALL provide authenticated mesh transport for session-tools remote catalog, spawn, prompt, wait, and stop operations. The target Host MUST verify peer trust, revocation, address, registered workspace, and caller authorization forwarded by the trusted caller Host; failures MUST be explicit and MUST NOT fall back locally.

#### Scenario: Granted session spawns on a paired PC

- **WHEN** a granted session sends a spawn through the authenticated mesh to a trusted target Host
- **THEN** the target Host verifies trust, revocation, address, and registered workspace before creating the root session and returns its real identity

#### Scenario: Target failure is explicit

- **WHEN** the target PC is offline, revoked, untrusted, mismatched by address, or lacks the requested workspace
- **THEN** the call returns the named failure or unknown outcome without side effects and without creating a local fallback session

### Requirement: Remote ordinary-session independence and compatibility

Granted ordinary root-session operations between reachable paired PCs MUST NOT require a leader lease or bound lead session. Existing lead-bound board tools, helper lifecycle, and native UI sessions MUST keep their existing authority and behavior.

#### Scenario: No leader or quorum

- **WHEN** reachable paired PCs have no active leader or quorum and a session holds a valid grant
- **THEN** authorized ordinary root-session operations continue while leader-bound board tools remain refused by their existing rules

#### Scenario: Board and UI remain unchanged

- **WHEN** the same cluster runs lead-bound helper tasks and native Workspaces sessions
- **THEN** their lead binding, board lifecycle, and native UI behavior stay as before

### Requirement: Remote owner grant management

Remote issuance, scope change, and revocation of spawn grants SHALL require current owner-device proof verified for the owning Host and MUST apply only the verified owner command. A model session, another peer, a revoked or untrusted owner key, a replayed proof, or unavailable owner trust MUST be refused without changing a grant; local owner grants MUST NOT be creatable through model tools.

#### Scenario: Owner changes a remote grant

- **WHEN** an owner signs a grant or revocation for a session on a paired PC
- **THEN** the owning Host verifies owner trust and proof freshness and applies the bounded change once

#### Scenario: Model or peer tries to grant itself

- **WHEN** a model session or non-owner peer requests a grant, scope increase, or revocation
- **THEN** the Host refuses the request and leaves the grant state unchanged

#### Scenario: Owner proof cannot be confirmed

- **WHEN** owner trust is unavailable or stale, the credential is revoked, or the proof is replayed or altered
- **THEN** the Host fails closed and changes no grant

### Requirement: Remote delegation boundary validation

The target Host MUST validate every forwarded caller assertion and child grant against finite remaining depth, expiry, target scope, and caller grant state. A malformed, inflated, expired, or wider forwarded delegation MUST be refused without creating a session or grant.

#### Scenario: Valid delegated child crosses Hosts

- **WHEN** a parent grant with depth one on one PC spawns a child on a paired PC with depth zero
- **THEN** the target Host records only the reduced child grant and the child cannot delegate further

#### Scenario: Inflated forwarded grant

- **WHEN** a forwarded child grant claims greater remaining depth, later expiry, or wider target scope than the parent allows
- **THEN** the target Host refuses the spawn and changes no grant or session state
