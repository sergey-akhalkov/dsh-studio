# Spec Delta

## ADDED Requirements

### Requirement: Cluster plugin service

Remote Agents SHALL expose a narrow cluster service to other plugins with current cluster and leader status, term, epoch, last confirmed capability-owner contact, a leadership-change subscription, allowlisted peer RPC registration, and calls to the current writer. Every peer RPC MUST authenticate and authorize the sender as a trusted, non-revoked node before its handler runs.

#### Scenario: Plugin registers an allowlisted RPC

- **WHEN** a mounted plugin registers a named capability method through the cluster service
- **THEN** only that method is callable and only an authenticated trusted peer reaches its handler

#### Scenario: Unpaired peer calls a plugin method

- **WHEN** an unpaired, revoked, or identity-mismatched peer calls a registered method
- **THEN** the request is rejected before the plugin handler runs

#### Scenario: Plugin observes leadership

- **WHEN** cluster leadership, term, or epoch changes
- **THEN** subscribers receive the updated state and can resolve the current writer

#### Scenario: Owner secrets stay private

- **WHEN** a plugin uses the cluster service
- **THEN** it receives no owner-device private key, signing capability, or cluster administrative authority

### Requirement: Capability owner discovery and emergency selection

The cluster service SHALL expose current capability owner and ownership epoch and route capability calls to the normal or emergency owner. Without quorum, reachable permitted voters SHALL exchange authenticated candidates and select one emergency owner per connected component by fixed roster priority; a single available voter selects itself. A returning node MUST resolve the owner before serving.

#### Scenario: Normal quorum routes to the Raft leader

- **WHEN** a Raft majority exists
- **THEN** capability calls route to the active Raft leader as the normal owner

#### Scenario: Connected voters select one emergency owner

- **WHEN** several permitted voters are reachable without quorum after the configured timeout
- **THEN** they select one emergency owner by fixed roster priority with node-id tie-break and route calls to it

#### Scenario: Single available voter selects itself

- **WHEN** only one permitted voter is reachable after the timeout
- **THEN** it selects itself as emergency owner

#### Scenario: Partition components disclose separate owners

- **WHEN** trusted voters cannot reach each other across a network partition
- **THEN** each connected component may expose its own emergency owner and the service reports that limitation

#### Scenario: Unpaired peer cannot claim ownership

- **WHEN** an unpaired, revoked, or identity-mismatched peer announces ownership or calls a capability method
- **THEN** the service rejects it before changing owner state or routing the call

### Requirement: Owner approval broker for plugin capabilities

Remote Agents SHALL expose an owner-approval broker for allowlisted plugin actions using enrolled owner devices and the existing system-browser WebAuthn ceremony. It MUST bind each single-use proof to cluster, action, target node, canonical payload hash, settings revision or operation nonce, and expiry. Plugins receive only ceremony handles and status and no signing capability; proof consumption MUST be durable and atomic with the authorized operation.

#### Scenario: Allowlisted plugin action starts owner verification

- **WHEN** a plugin requests approval for a declared action with its target node, canonical payload hash, revision or nonce, and context summary
- **THEN** the broker starts the owner-device ceremony and returns only the request id, verification URL, expiry, device label, and status context

#### Scenario: Undeclared plugin action is refused

- **WHEN** a plugin requests an action outside the broker allowlist
- **THEN** no ceremony, proof, or operation authorization is created

#### Scenario: Owner approval returns a bound proof to the plugin Host

- **WHEN** the enrolled owner device approves the system-browser request
- **THEN** the broker returns a verified single-use proof bound to the requested cluster, action, target, payload hash, revision or nonce, and expiry only to the requesting Host

#### Scenario: Cancel, denial, or expiry yields no proof

- **WHEN** the request is cancelled, denied on the verification page, or passes its expiry
- **THEN** no usable proof is issued and the plugin operation is not authorized

#### Scenario: Mismatched or replayed proof is rejected

- **WHEN** a proof has a different action, target, payload hash, revision, nonce, cluster, or expiry, or its proof id was already consumed
- **THEN** authorization fails without applying or repeating the operation

#### Scenario: Owner verification is unavailable

- **WHEN** no enrolled owner device exists on the Host, the verification service is unavailable, or the system browser cannot be opened
- **THEN** the request returns a concrete cause and next action and starts no mutation

#### Scenario: Credential approval carries no secret

- **WHEN** a plugin requests approval for a credential write
- **THEN** the request, verification page, proof, and broker records contain the credential kind and mode but no secret value or secret-derived hash

### Requirement: Replicated plugin settings

Remote Agents SHALL store versioned non-secret settings for each plugin capability in replicated cluster state. Authorized changes MUST validate the complete namespaced settings object, record a new revision, and become available to every current and newly joined node; settings MUST NOT contain credentials or machine-local paths.

#### Scenario: Configure once and join later

- **WHEN** the owner configures Hindsight settings on an existing PC and a new PC later joins
- **THEN** the new PC receives the current settings revision without retyping them

#### Scenario: Invalid settings change

- **WHEN** a proposed plugin settings update fails validation
- **THEN** the revision and effective settings remain unchanged

#### Scenario: Machine-local values stay local

- **WHEN** settings include runtime paths, ports, or machine placement
- **THEN** those values remain outside replicated cluster state

#### Scenario: Secret value submitted as settings

- **WHEN** a settings update contains a field reserved for credentials
- **THEN** the update is rejected and the value is not stored in Raft state or snapshots

### Requirement: Provisioned exportable secrets

Remote Agents SHALL support a separate secret-delivery exchange after approved join, over authenticated encrypted peer transport, and MUST store delivered secrets only in each recipient's local protected credential store. Raft state, commands, snapshots, logs, join-admission files, and UI state MUST carry only secret identifiers, revisions, and delivery acknowledgements, never secret values or ciphertext bundles.

#### Scenario: New PC receives capability secrets

- **WHEN** a new PC has joined and is trusted, and a trusted node holds the current capability secret revision
- **THEN** the new PC receives the revision over encrypted transport and stores it locally

#### Scenario: Secret acknowledgement carries no value

- **WHEN** a recipient confirms receipt
- **THEN** it reports only the identifier and revision, never the secret

#### Scenario: Offline node catches up

- **WHEN** a trusted node was offline during a secret update and later reconnects
- **THEN** it fetches the current revision before performing work that requires it

#### Scenario: No secret is available

- **WHEN** no trusted node can provide the required secret revision
- **THEN** the new PC reports the capability unavailable and does not write a placeholder credential

#### Scenario: Revoked node no longer receives updates

- **WHEN** a node is revoked
- **THEN** it receives no later secret revisions and operators are told to rotate exported credentials

#### Scenario: Non-exportable credential attempted

- **WHEN** a capability attempts to submit a hardware-bound or non-exportable credential for delivery
- **THEN** delivery is refused and the credential remains local to its original machine

### Requirement: Capability metadata and readiness

Remote Agents SHALL expose replicated capability metadata when a quorum is available, including the capability identifier, current owner node, ownership generation, published snapshot or state version, and node readiness, while keeping memory payloads and secrets outside Raft. A node that has not completed settings, secret, runtime, and repository preparation MUST NOT be reported ready for ownership.

#### Scenario: Ready node published

- **WHEN** a node has the required settings, secrets, runtime, and repository state and reports readiness
- **THEN** the replicated metadata records it as ready without including memory content

#### Scenario: Incomplete node stays unready

- **WHEN** a node lacks a required secret, runtime, or verified repository snapshot
- **THEN** it is not reported ready and cannot be selected as a normal capability owner

#### Scenario: Emergency ownership reconciles later

- **WHEN** a capability owner activates without quorum and connectivity returns
- **THEN** its local ownership generation and durable state are reconciled with the replicated metadata before normal ownership resumes

#### Scenario: Raft snapshot omits payloads

- **WHEN** a Raft snapshot containing capability metadata is inspected
- **THEN** it contains no memory archives, credentials, or secret bundles
