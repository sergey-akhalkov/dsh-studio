# onedev-cli Delta Specification

## ADDED Requirements

### Requirement: DSH credentials token record

The plugin SHALL store new tokens as `{ kind: 'api-key', key: token }` at `dsh-studio-onedev-cli/access-token` through DSH credentials. A usable record SHALL override legacy row tokens. An absent record MAY use legacy configuration, then tod fallback. Provider failures or invalid records MUST fail clearly without exposing secrets or silently selecting another token.

#### Scenario: Record takes precedence

- **WHEN** a usable record and a different legacy token both exist
- **THEN** subsequent children use the record token with source `dsh-credentials`

#### Scenario: Record is absent

- **WHEN** the service returns no record
- **THEN** resolution uses a nonblank legacy token if present, otherwise leaves token resolution to tod configuration

#### Scenario: Credentials service is unavailable

- **WHEN** the optional credentials service is unavailable
- **THEN** existing legacy authentication remains usable and new record writes are unavailable

#### Scenario: Provider fails or record is invalid

- **WHEN** reading credentials fails or an existing record is unusable
- **THEN** the affected operation reports a sanitized failure without falling back to another token

#### Scenario: Instances share a credentials service

- **WHEN** multiple instances use the same credentials service
- **THEN** they share the fixed token record while retaining their row-specific server and trust settings

### Requirement: Safe legacy token migration

At Host apply, the plugin SHALL attempt to migrate a legacy token without overwriting an existing record. It MUST establish a usable record before removing the legacy field through configEditor, and remove it only if its effective value still matches the captured value. Missing services or failed cleanup SHALL preserve the legacy field and permit later retry. Migration MUST NOT disclose tokens.

#### Scenario: Legacy token is migrated

- **WHEN** a legacy token exists and the record is absent
- **THEN** migration writes the record before removing the unchanged legacy field

#### Scenario: Concurrent record creation

- **WHEN** another writer creates a record before the migration mutation completes
- **THEN** migration preserves that record instead of overwriting it

#### Scenario: Existing record wins

- **WHEN** a usable record already exists
- **THEN** migration preserves it and may remove the unchanged legacy field

#### Scenario: Row changes during migration

- **WHEN** the effective legacy token changes before cleanup
- **THEN** cleanup preserves the changed value and unrelated configuration

#### Scenario: Record write fails

- **WHEN** migration cannot establish a usable record
- **THEN** it retains the legacy field and reports only a sanitized failure

#### Scenario: Configuration editor is unavailable

- **WHEN** the record is established but row cleanup cannot complete
- **THEN** the record is effective and cleanup remains pending without deleting other settings

#### Scenario: Services become available later

- **WHEN** a missing service becomes available or pending migration is retried during credential use
- **THEN** migration resumes safely without duplicate owned resources

### Requirement: Authenticated token management route

The Host SHALL expose `/plugins/dsh-studio-onedev-cli/token` with `auth: 'required'`. GET SHALL return only `{configured,writable}` for DSH record status. POST SHALL replace the record from valid JSON `{token}` without returning it. The route MUST reject malformed, oversized, or invalid input and unsupported methods with sanitized errors. Headless operation MUST remain supported.

#### Scenario: Authenticated admission

- **WHEN** the route is registered
- **THEN** DSH requires a live authenticated Peer before admitting requests

#### Scenario: Read record status

- **WHEN** GET succeeds
- **THEN** it returns only DSH-record presence and service write availability with caching disabled

#### Scenario: Storage unavailable or failing

- **WHEN** credentials are unavailable or a provider operation fails
- **THEN** GET distinguishes unavailable service from read failure and POST returns a sanitized service error

#### Scenario: Replace token

- **WHEN** POST supplies an exact valid nonempty token without whitespace or NUL
- **THEN** the service stores an api-key record and responds with 204 without secret readback

#### Scenario: Invalid request

- **WHEN** the body exceeds 16 KiB, is malformed JSON, has an invalid shape, or contains an invalid token
- **THEN** the route rejects it before writing and never echoes request contents

#### Scenario: Unsupported media type or method

- **WHEN** a request uses a non-JSON POST media type or a method other than GET or POST
- **THEN** the route returns 415 or 405 respectively, with allowed methods advertised for 405

#### Scenario: Late webServer or disposal

- **WHEN** webServer mounts after the plugin or the plugin is disposed
- **THEN** the owned route is registered once or unregistered respectively without preventing headless use

## MODIFIED Requirements

### Requirement: Config-only child environment

Every plugin-owned tod child SHALL await current credentials, remove inherited `ONEDEV_*` keys case-insensitively, and pin `XDG_CONFIG_HOME` to the owner's `.config`. Explicit owner settings and the resolved token MAY supply the three supported overrides; absent fields SHALL use tod fallback. Host environment mutation and model-supplied overrides MUST remain prohibited.

#### Scenario: Ambient credentials and alternate XDG directory

- **WHEN** the Host inherits OneDev overrides and an alternate XDG config home without explicit saved overrides
- **THEN** plugin calls ignore them and use the owner's conventional tod configuration

#### Scenario: Owner settings take precedence

- **WHEN** saved server or trust settings or a resolved token exist
- **THEN** their child overrides take precedence and absent fields retain per-field fallback

#### Scenario: Every invocation path

- **WHEN** the plugin probes a runtime, requests help, checks authentication, or executes a run
- **THEN** that child awaits current credential resolution and receives the sanitized environment

#### Scenario: Child invocation completes

- **WHEN** a plugin-owned child finishes
- **THEN** the Host's inherited environment remains unchanged

#### Scenario: Asynchronous provider

- **WHEN** credential resolution returns a promise
- **THEN** the child waits for resolution and never launches with an unresolved or stale cached token

### Requirement: Sanitized authentication status

`tod_status` SHALL accept an empty object and perform fixed read-only configuration and login checks against resolved credentials and per-field fallback. It MUST distinguish missing configuration, invalid credentials, transport failures, and unknown compatibility failures without exposing raw output or treating process success alone as authentication. Token or source changes during checks SHALL produce unknown.

#### Scenario: Missing configuration despite exit zero

- **WHEN** configuration diagnostics exit zero but the effective server or token remains missing
- **THEN** status reports `unauthenticated`

#### Scenario: Saved settings supply missing file values

- **WHEN** resolved credentials and saved settings supply values absent from the file
- **THEN** status evaluates those values and attempts the fixed login check

#### Scenario: Successful fixed login check

- **WHEN** effective settings exist and the fixed login check succeeds with a usable login
- **THEN** status reports `authenticated` and the sanitized login

#### Scenario: Invalid credentials

- **WHEN** the fixed check establishes authentication rejection
- **THEN** status reports `invalid` without raw authentication output

#### Scenario: Transport failure

- **WHEN** the check cannot reach or establish transport to the server
- **THEN** status reports `network-error`

#### Scenario: Unclassified compatibility failure

- **WHEN** compatibility validation fails without establishing invalid credentials
- **THEN** status reports `unknown` with a sanitized explanation

#### Scenario: Settings change during authentication

- **WHEN** effective settings, token value, or token source change during the checks
- **THEN** status reports `unknown` instead of verifying mixed snapshots

### Requirement: Allowlisted authentication projection

`tod_status` SHALL expose only runtime/freshness data, state, sanitized server origin, login, config path, token/trust presence, credentialStorage, and sanitized message. Existing states SHALL remain unchanged. Storage SHALL be `dsh-credentials`, `plugin-settings`, `tod-config`, or `none`. Tokens, masked tokens, raw config, and auth transcripts MUST NOT appear in results or diagnostic persistence.

#### Scenario: Configuration projection

- **WHEN** configuration output includes a masked token and trust setting
- **THEN** status exposes only presence and permitted provenance, never those raw values

#### Scenario: DSH record provenance

- **WHEN** the DSH record token is effective
- **THEN** credentialStorage is `dsh-credentials` and the message identifies the DSH credentials store

#### Scenario: Saved token provenance

- **WHEN** a legacy row token is effective
- **THEN** credentialStorage is `plugin-settings` and the message identifies legacy profile settings

#### Scenario: Fallback token provenance

- **WHEN** no explicit token applies and diagnostics establish a fallback token
- **THEN** credentialStorage is `tod-config` regardless of server or trust overrides

#### Scenario: No token established

- **WHEN** no effective token is established
- **THEN** credentialStorage is `none`, with unreadable fallback configuration described as unknown

#### Scenario: Child output echoes a saved token

- **WHEN** a child emits its launch token in output or an error
- **THEN** results and diagnostic messages redact it without persisting raw output

### Requirement: Owner-terminal onboarding

Onboarding SHALL prioritize Settings → Plugins → OneDev CLI. For unauthenticated or invalid state with a usable executable, status SHALL retain `loginRequired` and a quoted owner-terminal `config set` fallback command. It MUST pin XDG config home, restore its prior PowerShell value, explain DSH-record and legacy override precedence, and never request tokens in chat.

#### Scenario: Configuration is required

- **WHEN** status establishes missing or invalid configuration
- **THEN** it directs the owner to native settings and offers terminal fallback without requesting a token in chat

#### Scenario: Terminal onboarding uses the same config path

- **WHEN** the owner follows POSIX or PowerShell onboarding
- **THEN** tod writes the same conventional configuration location observed by plugin calls

#### Scenario: Invalid saved token

- **WHEN** a DSH-record or legacy token overrides fallback and authentication fails
- **THEN** guidance explains replacement through settings and that terminal configuration cannot override the effective token

### Requirement: Visible guidance and on-demand skill

The plugin SHALL provide tool-routing descriptions, one short shared visible-tool guidance text, and an on-demand `onedev-cli` skill. Guidance SHALL prioritize native settings, identify DSH credential storage and legacy migration, explain tod fallback and ignored ambient overrides, and preserve command workflows. It SHALL NOT register a separate always-on prompt section.

#### Scenario: Tools become visible

- **WHEN** a session can use the tools
- **THEN** guidance covers status, help-first discovery, explicit targeting, settings, credential precedence, exclusions, and uncertain-write recovery

#### Scenario: Skill loaded

- **WHEN** the agent requests `onedev-cli`
- **THEN** the skill retains its capability map and command workflows and explains settings-first DSH token storage without requesting secrets in chat

### Requirement: Documented operational limits

Documentation SHALL identify the DSH local credentials provider as plaintext YAML, without encryption or a shipped OS keychain. It SHALL explain write-only token input, legacy migration, shared-record scope, per-field tod fallback, pinned XDG, and ignored ambient overrides. Existing runtime, checksum, offline, compatibility, download, PATH, approval, and wrapper limits SHALL remain documented.

#### Scenario: Owner evaluates guarantees

- **WHEN** the owner reads runtime, authentication, and approval guidance
- **THEN** it does not promise fresh offline installation, independent publisher signatures, mandatory human-only approval, or control over unrestricted shells

#### Scenario: Owner evaluates credential storage

- **WHEN** the owner reads settings and installation guidance
- **THEN** it distinguishes the plaintext DSH credentials file, legacy migration source, and plaintext tod fallback, and explains blank-preserves behavior

### Requirement: Native OneDev settings page

The plugin SHALL provide an English/Russian native Configure page for setup and standalone rows with server URL, write-only token, trust path, Save/Discard, and feedback. Non-secret edits MUST use revision-checked form mutations; tokens MUST use the authenticated route. Successful config saves SHALL immediately advance the base and revision even when token saving later fails.

#### Scenario: Either installation exposes Configure

- **WHEN** either supported row opens
- **THEN** the same settings page fetches token presence and write availability without secret readback

#### Scenario: Save succeeds

- **WHEN** valid changed configuration and a token draft both save successfully
- **THEN** the page updates its base and revision, clears the token draft, and reports success

#### Scenario: Save is unavailable

- **WHEN** required state is loading, relevant writes are unavailable, input is invalid, nothing changed, or saving is in progress
- **THEN** Save is disabled with applicable feedback

#### Scenario: Revision conflict or failed save

- **WHEN** configuration mutation fails or its revision is stale
- **THEN** the page reports failure and does not submit the token

#### Scenario: Token fails after configuration succeeds

- **WHEN** configuration persists but the token POST fails
- **THEN** the page retains the updated base and revision, preserves the token draft, and reports token failure without overall success

#### Scenario: Retry a partial save

- **WHEN** only the retained token draft remains unsaved
- **THEN** retry sends the token without repeating configuration mutation

#### Scenario: Discard changes

- **WHEN** the owner selects Discard
- **THEN** the page restores the latest successful non-secret base and clears the token draft without mutation

### Requirement: Volatile owner authentication configuration

The Host SHALL preserve existing schema options and volatile `serverUrl` and `trustCertsFile`. Legacy `accessToken` SHALL remain hidden, secret, and volatile solely for migration fallback, absent from form-state and exports. New tokens MUST use DSH credentials. Subsequent children SHALL observe saved changes without restarting; running children SHALL retain launch settings.

#### Scenario: Schema discovery

- **WHEN** DSH loads the Host schema
- **THEN** existing options retain defaults and validation, with volatile server/trust fields and a hidden secret legacy token field

#### Scenario: Saved settings become effective

- **WHEN** row settings or the credential record change
- **THEN** subsequent children use the new values without tool re-registration or runtime reacquisition

#### Scenario: Existing child continues

- **WHEN** credentials change while a child is running
- **THEN** it retains its launch environment and later children resolve current settings

#### Scenario: Independent instances

- **WHEN** instances share the credentials service but have different row settings
- **THEN** each uses its own server/trust overrides and the shared record without mutating Host environment

### Requirement: Write-only settings mutation semantics

The token draft SHALL start empty; blank input MUST preserve storage. A nonempty valid token SHALL be POSTed unchanged and never included in form mutations. Blank server or trust input SHALL unset that override. Validation MUST reject invalid server origins, token whitespace, NUL, and input line breaks without echoing secrets. No token deletion control SHALL be added.

#### Scenario: Change server without replacing token

- **WHEN** the owner changes server URL and leaves the token empty
- **THEN** only URL configuration changes and no token POST occurs

#### Scenario: Replace token

- **WHEN** the owner saves only a valid nonempty token
- **THEN** the page skips form mutation and POSTs the exact token without readback

#### Scenario: Clear optional overrides

- **WHEN** the owner clears a saved server URL or trust path
- **THEN** its override is unset and the corresponding tod fallback becomes eligible

#### Scenario: Invalid server URL

- **WHEN** a URL is not an HTTP(S) origin or contains userinfo, a non-root path, query, or fragment
- **THEN** saving is rejected with a field error

#### Scenario: Invalid secret input

- **WHEN** a token contains whitespace or NUL, or submitted input contains prohibited line breaks
- **THEN** saving is rejected without reproducing the token in feedback
