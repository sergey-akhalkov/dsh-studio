# github-cli Specification

# Spec Delta

## Purpose

Give every session a verified, current GitHub CLI runtime, sanitized login onboarding, and
discoverable bounded access to the installed CLI's commands and workflows.

## Requirements

### Requirement: Verified managed GitHub CLI runtime

The plugin SHALL resolve the latest stable official `cli/cli` release dynamically and manage its
runtime in a per-user cache outside the repository and profile. It MUST verify the exact asset
checksum, enforce download/extraction limits, extract only the executable, and probe the expected
version before activation. It SHALL NOT overwrite or update a system installation.

#### Scenario: First supported online activation

- **WHEN** automatic installation is enabled, no managed executable exists, and the platform has
  an official supported asset
- **THEN** the plugin downloads and verifies that asset, probes its version, and activates it
  without changing any system GitHub CLI installation

#### Scenario: Candidate verification fails

- **WHEN** a candidate has a checksum mismatch, unsafe or oversized archive, or incorrect version
  probe
- **THEN** the plugin rejects it and preserves the existing active runtime

#### Scenario: Unsupported asset

- **WHEN** the current platform or release has no supported asset
- **THEN** the plugin reports that condition without guessing an architecture or invoking a
  package manager

### Requirement: Atomic activation and retained working versions

The plugin SHALL use immutable version directories, atomic activation, and a cross-process cache
lock. It SHALL retain the last-good and previous working versions, protect in-use executables,
and keep interrupted staging content unselectable.

#### Scenario: Concurrent hosts update one cache

- **WHEN** two hosts attempt to activate a runtime in the same cache
- **THEN** activation and retention changes serialize, and neither host observes a partially
  installed executable

#### Scenario: Update is interrupted or a Windows binary is locked

- **WHEN** staging is interrupted or an old executable cannot be removed because it is in use
- **THEN** the working activation remains usable and unsafe replacement or cleanup is deferred

#### Scenario: Active runtime becomes unusable

- **WHEN** the active executable fails validation and a retained verified previous version works
- **THEN** the plugin can select that previous version and reports the degraded state

### Requirement: Explicit selection and honest availability

Tools SHALL use a selected executable by absolute path. A configured `executable` SHALL override
managed selection and MUST be probed. Without an override, selection SHALL prefer the verified
managed runtime and MAY use a probed system fallback when no managed runtime is usable.
Status SHALL distinguish selected, managed, and PATH-discovered copies and versions.

#### Scenario: Explicit executable is invalid

- **WHEN** the configured override cannot be resolved or probed
- **THEN** executable-dependent calls fail clearly without silently choosing another executable

#### Scenario: Offline with a verified runtime

- **WHEN** refresh fails because the network is unavailable and a verified managed runtime exists
- **THEN** tools continue using it and status reports stale freshness and the refresh failure

#### Scenario: Only a system executable exists

- **WHEN** no managed runtime is usable and a PATH-discovered executable passes its probe
- **THEN** tools may use its absolute path and report its source as a system fallback

#### Scenario: No executable exists

- **WHEN** neither a managed runtime nor a permitted fallback is available
- **THEN** status returns actionable unavailability diagnostics, and help and execution fail
  clearly without claiming guaranteed offline installation

### Requirement: Controlled background refresh

The plugin SHALL honor `autoInstall` and `autoUpdate`, schedule stale startup refresh and periodic
refresh with jitter/backoff, and default the refresh interval to six hours. Refresh failures MUST
NOT replace a working runtime.

#### Scenario: Existing installation is stale

- **WHEN** automatic updates are enabled and the last successful check exceeds the refresh interval
- **THEN** the plugin schedules bounded refresh work while keeping the working runtime available

#### Scenario: Automatic acquisition is disabled

- **WHEN** no managed runtime exists and `autoInstall` is false
- **THEN** the plugin performs no automatic installation and reports available fallback state

### Requirement: Process-scoped PATH ownership

With `pathMode: process`, the plugin SHALL prepend the activated managed executable directory to
the DSH process PATH. With `pathMode: none`, it SHALL leave PATH unchanged. It MUST NOT persistently
edit user PATH or shell startup files. Tools MUST remain absolute-path based.

#### Scenario: A DSH child shell starts after activation

- **WHEN** the managed runtime is active with process PATH integration
- **THEN** the new child inherits the managed directory ahead of system copies

#### Scenario: External terminal already exists

- **WHEN** the plugin activates or updates its runtime
- **THEN** it leaves that terminal's environment and the system installation unchanged

#### Scenario: Concurrent owner disposes

- **WHEN** one plugin instance disposes while another still owns the same process PATH contribution
- **THEN** the shared contribution remains, and unrelated or pre-existing PATH entries are preserved

### Requirement: Sanitized authentication status and owner onboarding

`gh_status` SHALL accept an optional hostname and use fixed read-only checks. It SHALL return only
an allowlisted projection of host/account/auth state, credential-source category, runtime selection,
freshness, system comparison, diagnostics, and login instructions. It MUST NOT forward raw auth
output or copy credentials into DSH credentials, plugin state, tool arguments/results, or model
context.

#### Scenario: Structured status reports invalid credentials with exit zero

- **WHEN** GitHub CLI exits successfully but its authentication fields report an invalid account
- **THEN** status reports the authentication problem rather than treating exit zero as success

#### Scenario: Authentication check encounters a network failure

- **WHEN** the check cannot establish validity because transport fails
- **THEN** status distinguishes the network failure from confirmed invalid credentials

#### Scenario: Read-only refresh suppression is supported

- **WHEN** the selected version supports `auth status --no-refresh`
- **THEN** the fixed status check uses it and still projects only allowlisted fields

#### Scenario: Login is needed

- **WHEN** the selected executable is available and the requested host is unauthenticated
- **THEN** status offers an owner-terminal command using that executable with
  `auth login --hostname <host> --web --git-protocol https`, without starting login or exposing a
  token, device code, or transcript

#### Scenario: Plaintext storage is detected

- **WHEN** status establishes that GitHub CLI is using plaintext credential fallback
- **THEN** it reports that category without returning its contents or enabling insecure storage

### Requirement: Three discoverable tools

The plugin SHALL register exactly `gh_status`, `gh_help`, and `gh_run`. `gh_help` SHALL accept
optional command-path tokens and bounded pagination, obtain help from the selected installed
executable, and cache it by executable identity/version and command path.

#### Scenario: Session discovers available commands

- **WHEN** the model requests root or nested help
- **THEN** it receives bounded installed-version help without executing the requested action

#### Scenario: Runtime activation changes help

- **WHEN** a new runtime activates
- **THEN** stale help cache entries are invalidated and subsequent discovery uses the new executable

### Requirement: Faithful non-interactive argv execution

`gh_run` SHALL accept an argv array excluding the executable and optional workspace-relative
`cwd`, hostname, repository, timeout, and output limit. It MUST execute the selected absolute
binary without a shell, preserve argv boundaries, close stdin, and disable prompts, paging, and
debug output. It SHALL expose no arbitrary environment map, executable argument, or approval flag.

#### Scenario: Arguments contain shell metacharacters

- **WHEN** argv contains spaces, quotes, or shell metacharacters
- **THEN** they reach GitHub CLI as literal argument content rather than shell syntax

#### Scenario: Invocation requires interactive UI

- **WHEN** a requested command requires terminal input, a browser, or an editor
- **THEN** execution is refused with an owner-terminal instruction

#### Scenario: Target context conflicts

- **WHEN** optional hostname or repository context contradicts an explicit argv target
- **THEN** the call fails clearly rather than silently changing the target

### Requirement: DSH confinement and file effects

Execution SHALL respect invoking-workspace resolution and DSH confinement/file-effect policy,
including local file input and output. It MUST NOT silently fall back to unrestricted spawning.

#### Scenario: Relative working directory

- **WHEN** a caller supplies a relative `cwd`
- **THEN** it is resolved against the invoking workspace and authorized before spawning

#### Scenario: File-bearing API invocation

- **WHEN** argv uses `@file`, `--input`, or an output destination
- **THEN** applicable local file permissions are checked independently of remote read classification

#### Scenario: Required confinement cannot be enforced

- **WHEN** the available subprocess path cannot preserve required confinement
- **THEN** the plugin refuses execution instead of spawning without it

### Requirement: Bounded output and explicit execution outcome

Execution SHALL default to a 120-second timeout and 32 KiB combined returned output, with a
15-minute maximum timeout and 256 KiB hard combined capture cap. Results SHALL include exit code
when available, bounded stdout/stderr, truncation flags and byte counts, duration, timeout/cancel
state, and executable version. Raw output SHALL NOT be persisted by default.

#### Scenario: Mutation exceeds the output cap

- **WHEN** a running mutation emits more than the capture or return budget
- **THEN** the plugin drains excess output, reports truncation, and does not terminate the command
  merely because of its output volume

#### Scenario: JSON output is truncated

- **WHEN** the returned output is only a prefix of JSON
- **THEN** it is returned as truncated text rather than represented as a complete parsed JSON value

#### Scenario: Timeout or cancellation occurs

- **WHEN** the deadline expires or the call is cancelled
- **THEN** the plugin performs supported child-process cleanup, reports the termination state and
  possible remote side effects, and does not automatically retry the operation

### Requirement: Explicit write policy

The plugin SHALL support `writePolicy: allow | ask | deny`, with `allow` in setup defaults.
`allow` SHALL permit operations subject to remaining guards; `ask` SHALL request DSH approval for
mutations and unclassified operations; `deny` SHALL permit only conservatively classified reads.
Unknown operations MUST NOT be classified as reads.

#### Scenario: Routine write under allow

- **WHEN** a permitted comment or PR operation runs under `allow`
- **THEN** the plugin adds no mandatory per-write confirmation and still respects stricter DSH guards

#### Scenario: Approval is unavailable

- **WHEN** a mutation under `ask` encounters approval mode `never` or no answerer
- **THEN** the call fails closed without spawning and without downgrading to `allow`

#### Scenario: Unknown operation under deny

- **WHEN** an operation cannot be conservatively classified as a read
- **THEN** `deny` refuses it

#### Scenario: API semantics imply a mutation

- **WHEN** `gh api` uses field flags implying POST, an explicit write method, or GraphQL mutation
- **THEN** classification treats it as a mutation rather than relying on a GET-looking string

### Requirement: Credential exclusions override write policy

The execution boundary MUST block credential extraction, token-bearing authorization input,
login/token input, logout, account switching, and secret setting regardless of write policy.
It SHALL route authentication diagnostics through sanitized `gh_status` and preserve existing
account selection. Credential checks MUST account for equivalent flag forms and known indirection.

#### Scenario: Token disclosure is requested

- **WHEN** argv requests `auth token`, `auth status --show-token` or `-t`, or credential-helper
  token output
- **THEN** execution is refused without returning credentials

#### Scenario: Credential input is supplied

- **WHEN** argv supplies a token-bearing authorization header or requests login/token input
- **THEN** execution is refused without echoing the credential-bearing value

#### Scenario: Read-only administration is requested

- **WHEN** argv requests `secret list` or `ssh-key list` without prohibited options
- **THEN** the command remains eligible for conservative read classification rather than being
  banned by its command family

### Requirement: Visible guidance and on-demand skill

The plugin SHALL provide tool-routing descriptions, one short shared visible-tool guidance text,
and an on-demand `github-cli` skill through the skill provider. It SHALL NOT register a separate
always-on prompt section.

#### Scenario: Tools become visible

- **WHEN** a session can use the tools
- **THEN** essential guidance covers status, help-first discovery, explicit targeting, credential
  exclusions, and uncertain-mutation recovery

#### Scenario: Agent loads the skill

- **WHEN** the `github-cli` skill is requested
- **THEN** it supplies a major-capability map and workflows for pagination, JSON/jq, repository
  targeting, PR review, Actions, login, and recovery without enumerating every CLI option

### Requirement: Disposal and documented limitations

Disposal SHALL cancel owned timers, downloads, and calls, unregister owned handlers/providers,
release locks, and remove only owned PATH contributions. It SHALL retain installed binaries and
authentication. Documentation SHALL state availability limits, external-terminal PATH behavior,
and that the wrapper and DSH approval are not a guaranteed human-only security boundary.

#### Scenario: Plugin disposes during multi-session activity

- **WHEN** several sessions have active calls and the plugin is disabled or replaced
- **THEN** its calls and background work are cancelled and cleaned up without leaking registrations
  or deleting retained runtimes, credentials, or another instance's PATH ownership

#### Scenario: Owner evaluates approval guarantees

- **WHEN** documentation describes `ask` and the default `allow`
- **THEN** it states that answerers may be human or machine, approval-disabled sessions cannot
  guarantee mandatory human-only confirmation, and unrestricted shell remains outside the wrapper
