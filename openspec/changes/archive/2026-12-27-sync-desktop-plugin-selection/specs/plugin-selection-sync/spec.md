## ADDED Requirements

### Requirement: Opt-in desktop selection sync

The setup SHALL provide a Host row whose selection publication is inactive unless the profile
configuration supplies an absolute local repository path. The row SHALL target the `desktop` profile
by default and MUST be inert in any other actual profile, including the mirrored `dev` profile. An
invalid configured path or state path SHALL log a diagnostic and leave the plugin inert.

#### Scenario: Unconfigured machine stays inert

- **WHEN** the row has no `repository` value
- **THEN** the plugin reads no profile files, runs no Git command, and subscribes to no change event

#### Scenario: Mirrored dev profile stays inert

- **WHEN** the `dev` profile carries a copied `repository` value
- **THEN** the plugin does nothing because the actual profile is not the configured default `desktop`

### Requirement: Deterministic saved-state snapshot

The plugin SHALL render a JSON document containing schema version 1, the profile name, the ordered
selected bundle list, and a boolean for every row inserted by the installed setup bundle. Each
boolean SHALL start from bundled disablement and apply literal profile `disabled` overrides in file
order. The document MUST omit option values, credentials, timestamps, unrelated rows, and machine
paths, and identical selections MUST serialize identically.

#### Scenario: Saved toggle is reflected even while runtime is stale

- **WHEN** the profile patch no longer disables a row that the installed setup ships enabled
- **THEN** the snapshot records that row as enabled without consulting the runtime inventory

#### Scenario: Literal last override wins

- **WHEN** a profile contains several literal overrides for one setup row
- **THEN** the last one sets the snapshot value and an expression override is ignored

#### Scenario: Removed override falls back

- **WHEN** a setup row disabled by its shipped default has no literal profile override
- **THEN** the snapshot records it as disabled

#### Scenario: Snapshot excludes private and unrelated data

- **WHEN** the profile patch contains option values, expressions, unrelated rows, or paths
- **THEN** none of those values appears in the snapshot

### Requirement: Non-destructive main publication

On start and after any `plugin-manager/changed` event, the plugin SHALL debounce and coalesce
saved-state reads, fetch the configured remote branch, compare its snapshot, and publish only when
different. Publication SHALL push without force a commit based on the latest fetched tip containing
only the validated snapshot path. It MUST NOT alter the checkout's working tree, index, or local
branch. A rejected push SHALL refetch and retry within a bounded attempt count.

#### Scenario: First change reaches main

- **WHEN** the remote snapshot differs from the current saved selection
- **THEN** the remote branch tip gains one commit containing the new snapshot while the checkout's
  working tree, local branch, and unrelated remote files stay unchanged

#### Scenario: Equal snapshot is a no-op

- **WHEN** the remote tip already holds the exact snapshot
- **THEN** no commit or push is made

#### Scenario: Concurrent main push is preserved

- **WHEN** another writer pushes to main between plugin runs
- **THEN** the next publication builds on the new tip and the remote retains both the other change
  and the snapshot

### Requirement: Failure isolation and cancellation

Git failures SHALL be logged without throwing into plugin management. Disposal SHALL cancel pending
scheduling and the active Git child within the configured command timeout.

#### Scenario: Unwritable remote does not block management

- **WHEN** fetch, identity, or push fails or times out
- **THEN** the plugin logs the failure and the profile operation still completes normally

#### Scenario: Disposal cancels work

- **WHEN** the plugin is disposed while a publication is active
- **THEN** the active Git process is aborted and no further scheduled publication starts
