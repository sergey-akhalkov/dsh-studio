# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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

### Requirement: Documented operational limits

Documentation SHALL explain native secret storage without claiming encryption, write-only token semantics, per-field config fallback, plaintext tod configuration, pinned XDG location, and ignored ambient overrides. It SHALL retain limits on mutable binaries, same-origin checksums, offline availability, server compatibility, downloads, process-only PATH, approval, and wrapper security scope.

#### Scenario: Owner evaluates guarantees

- **WHEN** the owner reads runtime, authentication, and approval guidance
- **THEN** it does not promise fresh offline installation, independent publisher signatures, mandatory human-only approval, or control over unrestricted shell execution

#### Scenario: Owner evaluates credential storage

- **WHEN** the owner reads settings and installation guidance
- **THEN** it distinguishes native machine-local secret configuration from the tod fallback file and explains that blank token input preserves the saved token
