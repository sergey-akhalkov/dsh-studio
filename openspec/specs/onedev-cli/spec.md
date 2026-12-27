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

Every plugin-owned tod invocation SHALL remove inherited `ONEDEV_*` keys case-insensitively and pin `XDG_CONFIG_HOME` to the owner's `.config` directory. Only nonblank owner-saved settings MAY add `ONEDEV_SERVER_URL`, `ONEDEV_ACCESS_TOKEN`, and `ONEDEV_TRUST_CERTS_FILE`. Absent fields SHALL use tod config fallback. Host environment mutation and model-supplied overrides MUST remain prohibited.

#### Scenario: Ambient credentials and alternate XDG directory

- **WHEN** the Host inherits OneDev overrides and an alternate XDG config home without saved plugin overrides
- **THEN** plugin calls ignore the ambient overrides and use the owner's `~/.config/tod/config`

#### Scenario: Owner settings take precedence

- **WHEN** saved plugin settings provide one or more authentication fields
- **THEN** their explicit child overrides take precedence and absent fields retain config-file fallback

#### Scenario: Every invocation path

- **WHEN** the plugin probes a candidate or selected runtime, requests help, checks authentication, or executes a run
- **THEN** the same sanitized environment and current saved overrides apply

#### Scenario: Child invocation completes

- **WHEN** a probe, status, help, or run invocation finishes
- **THEN** the Host's inherited environment remains unchanged

### Requirement: Sanitized authentication status

`tod_status` SHALL accept an empty object and perform fixed read-only configuration and login checks against effective saved settings and config-file fallbacks. It MUST distinguish missing configuration, invalid credentials, transport failures, and unknown compatibility failures without exposing raw output or treating process success alone as authentication.

#### Scenario: Missing configuration despite exit zero

- **WHEN** `tod config get` exits zero but the effective server or token remains missing
- **THEN** status reports `unauthenticated` instead of treating process success as authentication

#### Scenario: Saved settings supply missing file values

- **WHEN** saved settings supply the server and token absent from the config file
- **THEN** status evaluates those effective values and attempts the fixed login check

#### Scenario: Successful fixed login check

- **WHEN** effective settings exist and fixed `tod get-login-name` succeeds with a usable login
- **THEN** status reports `authenticated` and the sanitized login

#### Scenario: Invalid credentials

- **WHEN** the fixed check reports an authentication rejection
- **THEN** status reports `invalid` without forwarding raw authentication output

#### Scenario: Transport failure

- **WHEN** the check cannot reach or establish transport to the configured server
- **THEN** status reports `network-error` rather than confirmed invalid credentials

#### Scenario: Unclassified compatibility failure

- **WHEN** server compatibility validation fails without establishing invalid credentials
- **THEN** status reports `unknown` with a sanitized explanation

#### Scenario: Settings change during authentication

- **WHEN** saved settings change between the configuration and login subprocesses
- **THEN** status does not present mixed settings as verified authentication

### Requirement: Allowlisted authentication projection

`tod_status` SHALL expose only runtime/freshness data, state, sanitized server origin, login, config path, token/trust presence, credentialStorage, and sanitized message. States SHALL remain authenticated, unauthenticated, invalid, network-error, unknown, or unavailable. Tokens, masked tokens, raw config, and auth transcripts MUST NOT be returned or persisted outside native secret configuration.

#### Scenario: Configuration projection

- **WHEN** config output includes a masked token and trust-certificate setting
- **THEN** the result exposes only their presence booleans and permitted storage category, never the token representation or raw trust-certificate value

#### Scenario: Saved token provenance

- **WHEN** a nonblank saved plugin token is effective
- **THEN** credentialStorage is `plugin-settings` and the message identifies native machine-local plugin configuration

#### Scenario: Fallback token provenance

- **WHEN** no saved token applies and config diagnostics establish a fallback token
- **THEN** credentialStorage is `tod-config`, even if the server or trust-certs field comes from plugin settings

#### Scenario: No token established

- **WHEN** no effective token is established
- **THEN** credentialStorage is `none`, and unreadable fallback configuration is described as unknown rather than confirmed absent

#### Scenario: Child output echoes a saved token

- **WHEN** tod emits the saved plugin token in output or an error
- **THEN** tool results and diagnostic messages redact it and do not persist the raw output

### Requirement: Owner-terminal onboarding

Onboarding SHALL prioritize Settings → Plugins → OneDev CLI. For unauthenticated or invalid state with a usable executable, status SHALL retain `loginRequired` and a quoted owner-terminal `config set` fallback command. It MUST pin XDG config home, restore its prior PowerShell value, explain saved override precedence, and never request tokens in chat.

#### Scenario: Configuration is required

- **WHEN** status establishes missing or invalid configuration
- **THEN** it directs the owner to native settings and offers terminal fallback without starting configuration or requesting a token in chat

#### Scenario: Terminal onboarding uses the same config path

- **WHEN** the owner follows POSIX or PowerShell onboarding
- **THEN** tod writes the same conventional config location observed by plugin calls

#### Scenario: Invalid saved token

- **WHEN** a saved plugin token overrides the fallback token and authentication fails
- **THEN** guidance explains that the saved token must be replaced in settings and terminal configuration cannot override it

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

The plugin SHALL provide tool-routing descriptions, one short shared visible-tool guidance text, and an on-demand `onedev-cli` skill. Guidance SHALL prioritize native settings, explain config-file fallback and ignored ambient overrides, and preserve existing command workflows. It SHALL NOT register a separate always-on prompt section.

#### Scenario: Tools become visible

- **WHEN** a session can use the tools
- **THEN** guidance covers status, help-first discovery, explicit targeting, native settings, config fallback, runner exclusions, and uncertain-write recovery

#### Scenario: Skill loaded

- **WHEN** the agent requests `onedev-cli`
- **THEN** the skill provides a capability map and workflows for issues, pull requests/reviews, builds, code comments, projects, local stacks, pagination/query descriptions, settings-first onboarding, and checking state after uncertain writes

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

Documentation SHALL explain native secret storage without claiming encryption, write-only token semantics, per-field config fallback, plaintext tod configuration, pinned XDG location, and ignored ambient overrides. It SHALL retain limits on mutable binaries, same-origin checksums, offline availability, server compatibility, downloads, process-only PATH, approval, and wrapper security scope.

#### Scenario: Owner evaluates guarantees

- **WHEN** the owner reads runtime, authentication, and approval guidance
- **THEN** it does not promise fresh offline installation, independent publisher signatures, mandatory human-only approval, or control over unrestricted shell execution

#### Scenario: Owner evaluates credential storage

- **WHEN** the owner reads settings and installation guidance
- **THEN** it distinguishes native machine-local secret configuration from the tod fallback file and explains that blank token input preserves the saved token

### Requirement: Native OneDev settings page

The plugin SHALL provide a localized English/Russian native Configure page for setup and standalone rows, with server URL, password token, optional trust-certs path, Save/Discard controls, and form-state feedback. It MUST use revision-checked native form mutations and preserve unrelated configuration.

#### Scenario: Either installation exposes Configure

- **WHEN** the owner opens either supported OneDev CLI plugin row
- **THEN** its registered Configure page provides the same fields and behavior

#### Scenario: Save succeeds

- **WHEN** the owner saves valid changes from a writable current form revision
- **THEN** the page submits native mutations, reports success, and clears the token draft

#### Scenario: Save is unavailable

- **WHEN** the form is loading, read-only, invalid, unchanged, or already saving
- **THEN** Save is unavailable and the page explains applicable status or errors

#### Scenario: Revision conflict or failed save

- **WHEN** a mutation fails or its expected revision is stale
- **THEN** the page reports failure without claiming success or silently overwriting newer values

#### Scenario: Discard changes

- **WHEN** the owner selects Discard
- **THEN** the page restores current projected non-secret values and clears the token draft without mutation

### Requirement: Volatile owner authentication configuration

The Host SHALL export a schema preserving all existing options and adding volatile `serverUrl`, `accessToken`, and `trustCertsFile` strings. `accessToken` MUST be secret and absent from form-state and export values. Settings SHALL persist only through native machine-local configuration and apply to subsequent child calls without restarting the plugin.

#### Scenario: Schema discovery

- **WHEN** DSH loads the Host schema
- **THEN** existing options retain their defaults and validation, and the three authentication fields carry volatile metadata with a secret token marker

#### Scenario: Saved settings become effective

- **WHEN** native settings change while the plugin remains active
- **THEN** subsequent plugin-owned tod children use the new values without tool re-registration or runtime reacquisition

#### Scenario: Existing child continues

- **WHEN** settings change while a tod child is running
- **THEN** that child retains its launch environment and later children use the new settings

#### Scenario: Independent instances

- **WHEN** two plugin instances have different saved credentials
- **THEN** their child environments remain isolated even when they share a managed runtime cache

### Requirement: Write-only settings mutation semantics

The page SHALL initialize the token draft empty; blank token input MUST preserve the saved token. Nonempty token input SHALL replace it without transformation. Blank server URL or trust-certs input SHALL unset that override. Validation MUST reject invalid server origins, whitespace-only tokens, NUL, and line breaks without echoing secrets.

#### Scenario: Change server without replacing token

- **WHEN** the owner changes the server URL and leaves the token input empty
- **THEN** the mutation changes only the URL and preserves the existing token

#### Scenario: Replace token

- **WHEN** the owner saves a valid nonempty token
- **THEN** the native secret field receives that exact value and the page never reads it back

#### Scenario: Clear optional overrides

- **WHEN** the owner clears a saved server URL or trust-certs path
- **THEN** its override is unset and the corresponding tod config-file fallback becomes eligible

#### Scenario: Invalid server URL

- **WHEN** a supplied URL is not an HTTP(S) origin or contains userinfo, a non-root path, query, or fragment
- **THEN** saving is rejected with a field error

#### Scenario: Invalid secret input

- **WHEN** a token is whitespace-only or submitted input contains NUL or line breaks
- **THEN** saving is rejected without reproducing the token in feedback
