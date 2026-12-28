# onedev-cli Specification

## Purpose
Give sessions a verified managed official tod runtime, config-only authentication diagnostics,
installed-command discovery, and bounded OneDev CLI execution following the GitHub CLI plugin
integration pattern.

## Requirements

### Requirement: Verified managed official tod runtime

The plugin SHALL resolve the greatest stable semantic version from the official project 1076
tags API and acquire the matching platform's plain binary and `.sha256` file from the official
tod public site. It MUST enforce bounded downloads, verify SHA-256, and verify the expected
version through bounded `tod version` execution before activation. It SHALL NOT overwrite or
update system installations.

#### Scenario: First supported online activation

- **WHEN** automatic installation is enabled, no managed executable exists, and the platform has
  an official supported binary
- **THEN** the plugin downloads and verifies the binary and activates the expected stable version

#### Scenario: Supported platform mapping

- **WHEN** the platform is Windows, Linux, macOS, or FreeBSD with x64 or arm64 architecture
- **THEN** acquisition uses the corresponding official directory and `tod.exe` on Windows or
  `tod` elsewhere

#### Scenario: Candidate verification fails

- **WHEN** the checksum is malformed or mismatched, the transfer exceeds its bounds, or the
  binary's version differs from the selected stable tag
- **THEN** the candidate is rejected and the working activation remains unchanged

#### Scenario: Unsupported or missing binary

- **WHEN** the platform combination is unsupported or the official binary is unavailable
- **THEN** the plugin reports the condition without guessing another architecture or running a
  package manager

### Requirement: Atomic activation and retained working versions

The plugin SHALL use immutable version directories, atomic activation, cross-process cache locking,
and version leases. It SHALL retain active, previous, and leased runtimes and keep incomplete
staging unselectable.

#### Scenario: Concurrent hosts share a cache

- **WHEN** multiple hosts attempt runtime acquisition or activation
- **THEN** cache mutations serialize and no caller selects partially installed content

#### Scenario: A call spans activation

- **WHEN** an in-flight call uses the previous version while a new version activates
- **THEN** its selected executable remains leased and available until the call releases it

#### Scenario: Interrupted staging or locked executable

- **WHEN** staging is interrupted or safe removal of an old executable cannot be established
- **THEN** working activation is preserved and unsafe cleanup is deferred

#### Scenario: Active runtime becomes unusable

- **WHEN** a retained verified previous runtime is usable but the active runtime is not
- **THEN** the plugin can restore availability using the previous runtime and reports degraded state

### Requirement: Explicit selection and honest availability

Tools SHALL invoke the selected executable by absolute path. A configured executable MUST be
probed and SHALL override managed selection. Without an override, selection SHALL prefer the
verified managed runtime and MAY use a probed system fallback. Status SHALL distinguish selected,
configured, managed, and independently discovered system copies.

#### Scenario: Invalid explicit override

- **WHEN** the configured executable cannot be resolved or probed
- **THEN** executable-dependent calls fail clearly without silently selecting another copy

#### Scenario: Offline with a verified runtime

- **WHEN** refresh fails while a verified runtime remains available
- **THEN** tools continue using it and status reports stale freshness and a sanitized failure

#### Scenario: System fallback

- **WHEN** no managed runtime is usable and an independently discovered system copy passes probing
- **THEN** tools may select it and report its system source

#### Scenario: No usable executable

- **WHEN** no permitted executable is available
- **THEN** status remains callable with unavailable diagnostics and help/run fail clearly

### Requirement: Controlled shared background refresh

The plugin SHALL honor `autoInstall` and `autoUpdate`, share refresh work, and schedule stale
startup and periodic refresh with jitter and bounded backoff. The default interval SHALL be
six hours. Refresh failure MUST NOT replace a working runtime.

#### Scenario: Stale managed installation

- **WHEN** automatic updates are enabled and freshness exceeds the interval
- **THEN** the plugin schedules refresh while preserving working executable availability

#### Scenario: Acquisition disabled

- **WHEN** no managed runtime exists and `autoInstall` is false
- **THEN** no automatic installation occurs and available fallback state is reported

#### Scenario: Updates disabled

- **WHEN** a managed runtime exists and `autoUpdate` is false
- **THEN** the plugin does not automatically replace it with a newer version

### Requirement: Process-scoped PATH ownership

With `pathMode: process`, the plugin SHALL prepend the activated managed directory to process
PATH using ownership bookkeeping. With `pathMode: none`, it SHALL leave PATH unchanged.
An explicit executable override SHALL NOT add a managed PATH contribution for that instance.
Persistent user PATH and shell startup files MUST remain unchanged.

#### Scenario: New child process

- **WHEN** a child starts after managed PATH activation
- **THEN** it inherits the managed directory ahead of system copies

#### Scenario: One owner disposes

- **WHEN** another active instance still owns the same PATH contribution
- **THEN** the contribution remains and unrelated or pre-existing entries are preserved

#### Scenario: Existing external terminal

- **WHEN** the plugin activates or updates
- **THEN** the external terminal retains its existing environment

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

### Requirement: Three discoverable tools

The plugin SHALL register exactly `tod_status`, `tod_help`, and `tod_run`.
`tod_help` SHALL accept optional command-path tokens and UTF-8 byte offset/limit, invoke root
`--help` or `<path> --help`, and cache help by executable path, version, and command path.

#### Scenario: Help without configuration

- **WHEN** the model requests root or nested help before authentication setup
- **THEN** help is discovered without invoking the requested action or config-validating
  `tod help <command>`

#### Scenario: Cobra command discovery

- **WHEN** installed help contains `Available Commands:` sections
- **THEN** canonical command names supply root discovery and nested help-path validation

#### Scenario: Runtime identity changes

- **WHEN** selection changes executable path or version
- **THEN** subsequent help uses the new identity instead of stale cached text

#### Scenario: Paginated multibyte text

- **WHEN** a bounded help page crosses a UTF-8 character boundary
- **THEN** the response preserves valid text and reports byte offsets, total bytes, next offset,
  and truncation metadata

### Requirement: Faithful non-interactive execution

`tod_run` SHALL accept argv excluding the executable and optional cwd, timeoutMs, and maxOutputBytes. It MUST preserve argv boundaries, use no shell, close stdin, and apply the owner-controlled child environment. It SHALL expose no arbitrary environment, executable, hostname, repository-context, or approval-bypass parameter.

#### Scenario: Literal argument content

- **WHEN** argv contains spaces, quotes, or shell metacharacters
- **THEN** they reach tod as literal argument content

#### Scenario: Invalid argv

- **WHEN** argv is empty, the command name is empty, or an argument contains NUL
- **THEN** the invocation is rejected before spawning

#### Scenario: Interactive configuration requested

- **WHEN** the caller requests `config set`
- **THEN** execution is refused and onboarding remains owner-controlled through native settings or terminal fallback

### Requirement: DSH confinement and local file effects

Execution SHALL resolve relative cwd against the invoking workspace and respect DSH confinement
and applicable file-effect checks. Authorized absolute cwd SHALL follow the same confinement
path. The plugin MUST NOT silently fall back to unrestricted spawning.

#### Scenario: Relative cwd

- **WHEN** a caller supplies a relative working directory
- **THEN** it is resolved against the invoking workspace and authorized before execution

#### Scenario: Local file operation

- **WHEN** an invocation consumes local files or performs checkout, build-spec, or stack changes
- **THEN** applicable local permissions and confinement remain effective independently of remote
  read/write classification

#### Scenario: Confinement unavailable

- **WHEN** required confinement cannot be preserved by the supported execution path
- **THEN** the plugin refuses execution

### Requirement: Bounded output and explicit execution outcome

Execution SHALL default to a 120-second deadline and 32 KiB combined returned output, with a
15-minute maximum deadline and 256 KiB hard combined capture cap. Results SHALL include bounded
redacted stdout/stderr, byte counts, truncation flags, exit code/signal when available, duration,
timeout/cancellation state, executable identity, cwd, and sandbox facts.

Raw output MUST NOT be persisted by default, and operations MUST NOT be automatically replayed.

#### Scenario: Output exceeds its budget

- **WHEN** a command emits more output than can be captured or returned
- **THEN** excess output is drained and truncation is reported without terminating the command
  solely because of output volume

#### Scenario: Truncated JSON

- **WHEN** output contains only a prefix of JSON
- **THEN** it remains truncated text rather than a claimed complete parsed value

#### Scenario: Timeout or cancellation

- **WHEN** a deadline expires or cancellation occurs
- **THEN** supported child cleanup runs, leases are released, and the result reports interruption
  and possible remote side effects without automatic retry

### Requirement: Conservative canonical command classification

The plugin SHALL classify reviewed canonical command paths as read or write using a static
registry and shared conservative flag parsing. Unknown subcommands, aliases, new commands,
and unrecognized or ambiguous flags SHALL remain unknown. Unknown top-level commands absent
from installed root help MUST be blocked as unverified.

The runner SHALL NOT claim full-path live authorization from installed help.

#### Scenario: Unverified top-level command

- **WHEN** argv begins with a command absent from installed root help
- **THEN** execution is blocked under every write policy

#### Scenario: Alias or newer command

- **WHEN** argv requests an unregistered alias such as `stack show`, `stack restack`, or
  `pr request-for-changes`, or an unreviewed newer subcommand
- **THEN** classification remains unknown

#### Scenario: Unknown flag

- **WHEN** a reviewed command contains an unrecognized or ambiguous flag form
- **THEN** the invocation is not classified as a read

#### Scenario: Unit-test artifact output

- **WHEN** `build get-unit-test-report` is requested with or without the recognized `--artifact`
  option and otherwise recognized arguments
- **THEN** it remains read-classified because artifact bytes are written to stdout

#### Scenario: Local mutation

- **WHEN** argv requests `build check-spec`, checkout, a registered stack mutation, or
  `build run --local`
- **THEN** classification is write

### Requirement: Unambiguous command placement

The runner MUST reject leading options before a command except for a single root `--help` or
`-h`. It MUST reject options appearing before the complete subcommand path.

#### Scenario: Leading global option

- **WHEN** argv places an option before the command instead of requesting only root help
- **THEN** execution is rejected before dispatch

#### Scenario: Option before nested path completion

- **WHEN** an option precedes a required subcommand, including the final command under
  `stack trunk`
- **THEN** execution is rejected and help discovery remains available through `tod_help`

### Requirement: Explicit write policy

The plugin SHALL support `writePolicy: allow | ask | deny`, with `allow` in setup defaults.
Reads SHALL remain subject to other guards. Writes and unknown operations SHALL be permitted
under `allow`, require DSH approval under `ask`, and be refused under `deny`.
Hard exclusions MUST apply under every policy.

Policy SHALL use `tools/pre-execute` and a monotonic guard without relaxing stricter decisions.

#### Scenario: Routine write under allow

- **WHEN** a permitted write is requested under `allow`
- **THEN** the plugin adds no mandatory per-write approval and preserves other DSH guards

#### Scenario: Approval unavailable

- **WHEN** a write or unknown operation under `ask` encounters approval mode `never`, a missing
  answerer, rejection, or cancellation
- **THEN** the call fails closed without spawning

#### Scenario: Unknown operation under deny

- **WHEN** an invocation cannot be conservatively classified as a read
- **THEN** `deny` refuses it

#### Scenario: Required policy verification missing

- **WHEN** execution reaches the guard without required policy verification
- **THEN** the guard refuses it rather than assuming permission

### Requirement: Configuration and download exclusions

`tod_run` MUST block the entire `config` family and every `download` invocation regardless of
write policy or help flags. Authentication diagnostics SHALL use sanitized `tod_status`.
Downloads SHALL remain owner-terminal operations.

#### Scenario: Configuration read or write

- **WHEN** argv requests `config`, `config get`, `config set`, or configuration help through
  the runner
- **THEN** execution is refused without returning configuration contents

#### Scenario: Resource download

- **WHEN** argv requests `download` with any resource URL or other arguments
- **THEN** execution is refused before tod can attach the configured bearer token to a request

### Requirement: Visible guidance and on-demand skill

The plugin SHALL provide tool-routing descriptions, one short shared visible-tool guidance text, and an on-demand `onedev-cli` skill. Guidance SHALL prioritize native settings, identify DSH credential storage and legacy migration, explain tod fallback and ignored ambient overrides, and preserve command workflows. It SHALL NOT register a separate always-on prompt section.

#### Scenario: Tools become visible

- **WHEN** a session can use the tools
- **THEN** guidance covers status, help-first discovery, explicit targeting, settings, credential precedence, exclusions, and uncertain-write recovery

#### Scenario: Skill loaded

- **WHEN** the agent requests `onedev-cli`
- **THEN** the skill retains its capability map and command workflows and explains settings-first DSH token storage without requesting secrets in chat

### Requirement: Setup integration and publishable package

The plugin SHALL ship Host, Client, schema dependency, and skill assets under shared version and DSH-engine rules without install-time scripts. Setup SHALL retain autoInstall/autoUpdate true, refreshHours 6, pathMode process, and writePolicy allow, with no credential defaults. Built and vendored files MUST come from repository build/generation commands.

#### Scenario: Setup composed

- **WHEN** the setup bundle is generated and installed into an isolated profile
- **THEN** it includes one enabled `dsh-studio-onedev-cli` row with unchanged defaults and all required publishable assets

#### Scenario: Standalone Client loads

- **WHEN** the standalone package's declared Client export loads through the DSH module loader
- **THEN** the generated Client bundle registers its native Configure page with the plugin manager

#### Scenario: Publishable manifest validated

- **WHEN** package consistency checks inspect the manifest and files
- **THEN** the Client export, published bundle, schema dependency, and web Client declaration agree

### Requirement: Full-lifecycle multi-session cleanup

Disposal SHALL cancel owned calls, downloads, and timers; unregister tools, policy hooks, and skill
providers; release locks and leases; and remove only owned PATH contributions. Installed binaries
and owner authentication MUST remain intact.

#### Scenario: Concurrent activity and replacement

- **WHEN** sessions run simultaneous status/help/run calls during a shared refresh, one call is
  cancelled, and an instance is replaced or disposed while a second owner remains active
- **THEN** no duplicate tools or leaked handlers, guards, timers, children, locks, or leases remain,
  and the surviving owner's runtime and PATH contribution remain usable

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

### Requirement: OneDev pull-request forge provider

When the optional DSH forge service is mounted and native `serverUrl` is set, the plugin SHALL
register one `onedev` provider for that lowercase host (including port), and replace or withdraw it
on origin or lifetime changes. It MUST map OneDev remotes and canonical pull-request URLs, verify
readiness through `get-login-name`, and report missing or rejected credentials as sanitized
`unauthenticated`.

#### Scenario: Configured server registers

- **WHEN** the forge bundle is active and the plugin's native settings contain a valid http(s)
  server URL
- **THEN** the provider is registered for that host and reports `ready` after a successful
  authenticated `get-login-name` check

#### Scenario: Missing or rejected token

- **WHEN** no token is stored in the DSH credentials record or plugin settings, or OneDev answers
  401/403
- **THEN** readiness reports `unauthenticated` and pull-request reads fail with the same sanitized
  classification

#### Scenario: Server URL changes

- **WHEN** the saved plugin server origin changes while forge is running
- **THEN** the provider is replaced for the new host without leaving the old host served

#### Scenario: URL and remote mapping

- **WHEN** a OneDev remote or pull-request page URL for the configured host is supplied
- **THEN** it maps to the OneDev repository and pull-request reference, and the canonical URL is
  `https://<host>/<project>/~pulls/<number>`

### Requirement: OneDev pull-request status and checks

The provider SHALL map OneDev pull requests into DSH snapshots and briefs. Brief polls MUST skip
statistics. Statistics MUST be counted from hunks and cached per head and target identity; only
successes and over-cap results persist. Transient failures MUST be retried, target changes MUST
invalidate the cache, and patches over 1 MiB MUST yield zero lines. Older servers MUST work through
patch-info and authenticated patch download.

#### Scenario: Status snapshot

- **WHEN** a watched OneDev pull request is polled
- **THEN** the snapshot carries its current state, branches, reviewers, conflicts, build checks
  with states, changed-line counts, merge method, and merge readiness

#### Scenario: Brief poll

- **WHEN** only brief watchers remain
- **THEN** the provider returns title, state, draft, mergeability, review decision, and check
  rollup without requesting patch statistics

#### Scenario: Patch fallback

- **WHEN** the diff endpoint answers 404
- **THEN** the provider reads patch info and downloads the patch with the resolved bearer token
  using the returned project and commit range

#### Scenario: Oversized diff

- **WHEN** a pull-request patch exceeds the statistics cap
- **THEN** the status succeeds with zero changed lines and later polls at that head and target
  reuse the over-cap result without another patch request

#### Scenario: Transient patch failure retried

- **WHEN** a patch read fails for a reason other than the size cap and a later poll at the same
  head and target succeeds
- **THEN** the first snapshot reports zero lines without caching the failure and the later snapshot
  reports the counted lines

#### Scenario: Target identity changes

- **WHEN** the target branch or the host-reported target head changes while the pull-request head
  stays the same
- **THEN** cached statistics are invalidated and read again from the new comparison

### Requirement: OneDev pull-request actions and code reads

The provider SHALL read diffs only at the requested head, read file text, build file URLs, merge
only at the confirmed head with the available merge-plan token, and mark a draft ready. A moved
head MUST return `stale`; an unconfirmed sent merge MUST return `unknown` and never retry.
Unsupported optional capabilities MUST remain absent.

#### Scenario: Stale diff or merge

- **WHEN** the pull-request head moved after the user saw it
- **THEN** a diff read or merge reports `stale` without returning another head's patch or merging

#### Scenario: Confirmed merge

- **WHEN** the head still matches and OneDev accepts the merge request
- **THEN** the merge reports success and the next poll refreshes status

#### Scenario: Draft ready

- **WHEN** the user marks an open draft ready
- **THEN** the provider resolves the pull-request id by number and sends work-in-progress `false`

#### Scenario: File read

- **WHEN** the changes view requests a file at a full commit hash
- **THEN** the provider returns its decoded text or a classified failure for oversized, missing, or
  inaccessible files

### Requirement: OneDev pull-request Session binding

The plugin SHALL bind OneDev pull requests to a Session from successful `tod_run` pull-request
output, direct `tod` shell commands, `git push` branch discovery, and panel branch discovery. The
command rule MUST select explicit pull-request URLs and qualified references only with a literal
server origin, and MUST NOT bind links from descriptions.

#### Scenario: `tod_run` creates or reads a pull request

- **WHEN** a successful `tod_run` call for `pr create` or a pull-request read reports a OneDev
  pull-request link
- **THEN** that link is recorded as a Session binding and the native row indicator and panel can
  show its status

#### Scenario: Branch discovery

- **WHEN** the Session pushes a branch or reports it to the panel and OneDev has open same-project
  pull requests for that branch
- **THEN** `findByHead` returns those references and excludes the default branch and forks

#### Scenario: Direct `tod` shell reference

- **WHEN** a shell `tod pr get` or similar command prints its own `link` field
- **THEN** the forge-session rule binds that pull request; links in the description alone do not
  bind another pull request

#### Scenario: Unsupported capabilities

- **WHEN** the native UI asks for review threads, discussion activity, viewer lists, auto-merge,
  branch updates, check reruns, or reviewer search
- **THEN** the OneDev provider advertises no such capability and existing optional-surface behavior
  remains in effect

### Requirement: OneDev head-branch lookup pagination

The provider SHALL page through OneDev's head-branch query with offset increments and a count of
100. It MUST stop on a short page, a repeated page, or after ten pages, deduplicate matches by
pull-request number, and return every same-project open match found up to the 1,000-item safety cap.

#### Scenario: Multiple pages

- **WHEN** more than 100 open pull requests match the source-branch query
- **THEN** the provider requests the next offset and returns deduplicated same-project matches from
  every page

#### Scenario: Short final page

- **WHEN** a page returns fewer than 100 items
- **THEN** the provider stops without requesting another offset

#### Scenario: Repeated page

- **WHEN** the server returns a page containing no new pull-request numbers at the next offset
- **THEN** the provider stops without duplicate references or an unbounded request loop

#### Scenario: Filtered-only page continues

- **WHEN** a full page yields no surviving same-project matches after filtering and a later page
  yields a match
- **THEN** the provider continues past the filtered-only page and returns the later match

#### Scenario: Malformed later page

- **WHEN** a later page is not an array
- **THEN** the lookup returns the sanitized unavailable failure without partial references

#### Scenario: Safety cap

- **WHEN** ten pages each return 100 new items
- **THEN** the provider returns the matches found and does not request an eleventh page

#### Scenario: Matching filters remain

- **WHEN** query rows differ by source branch, source or target project, or non-open state
- **THEN** the provider excludes them from the returned references on every page
