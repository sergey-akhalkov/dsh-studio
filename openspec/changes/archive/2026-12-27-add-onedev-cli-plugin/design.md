# Design

## Context and scope

The repository baseline is commit `ea67db50d`, version `11.0.0-rc38`.
The parity baseline is `packages/plugin-github-cli`, its accepted specification, and its archived
design under `openspec/changes/archive/2026-12-27-add-github-cli-plugin`.

The package is `@dsh-studio/plugin-onedev-cli`, its directory is `packages/plugin-onedev-cli`,
its row is `dsh-studio-onedev-cli`, and its on-demand skill is `onedev-cli`.

The implementation was completed in commit `f40917a3c` on branch `add-onedev-cli-plugin`;
verification evidence is recorded under Implementation verification below.

The owner selected:

- Tool names `tod_status`, `tod_help`, and `tod_run`.
- Authentication exclusively from `~/.config/tod/config`.
- Setup inclusion enabled by default, with `autoInstall: true`, `autoUpdate: true`,
  `refreshHours: 6`, `pathMode: process`, and `writePolicy: allow`.

## Goals and non-goals

Goals:

- Provide GitHub CLI plugin functional parity using official tod.
- Converge to the newest stable runtime when platform support, network, and storage permit.
- Preserve offline availability through verified retained runtimes.
- Discover syntax from the installed executable.
- Keep credentials out of model-facing outputs and plugin persistence.
- Respect DSH policy, confinement, cancellation, deadlines, and output limits.
- Preserve concurrent-session and concurrent-owner lifecycle behavior.

Non-goals:

- Client UI, in-app credential entry, account management, or an MCP composition.
- Updating system installations or persistent external-terminal PATH.
- Per-command tool schemas or a complete CLI security boundary.
- A runtime npm dependency or archive extraction.
- Additional publication protocols, same-version digest-conflict tracking, redirect/origin
  enforcement, or per-URL download analysis.
- Generic credential-file indirection checks, blocking stdin `-` file forms, secondary
  `--working-dir` authorization, or an absolute-cwd prohibition.
- Additional argv length/count budgets, command-specific option registries, or full-path live
  authorization inside `tod_run`.
- Additional authentication states, status fields, or refresh deadlines beyond the parity model.
- Release, push, or live rollout.

## Official tod behavior

The supplied observations from 2026-12-27 establish the following implementation inputs:

- Official project: https://code.onedev.io/onedev/tod, project id `1076`.
- Tags endpoint: `https://code.onedev.io/~api/repositories/1076/tags`.
  The response is a JSON array of tag strings.
- The observed latest stable tag was `v4.6.1`; it is an observation, not a version pin.
- Binaries are plain files at
  `https://code.onedev.io/onedev/tod/~sites/public/<directory>/<binary>`.
- `<binary-url>.sha256` contains one lowercase hexadecimal SHA-256 digest.
- Public-site binary URLs are mutable and are not version-specific.
- `tod version` prints a bare version without loading configuration or contacting the server.
  `tod --version` is unsupported.
- `tod --help` and `tod <path> --help` work without configuration.
  `tod help <command>` performs normal configuration validation first.
- Help uses Cobra `Available Commands:` sections with canonical command names.
- Configuration contains `server-url`, `access-token`, and optional `trust-certs-file`.
  Tod normally honors XDG and `ONEDEV_*` environment overrides.
- `tod config get` can succeed with missing configuration and masks the token.
- `tod get-login-name` is a fixed read-only authentication check.
- Normal commands first perform the server's tod compatibility check.
- `config set` is the observed interactive stdin flow.
- `download` writes a local file and attaches the configured bearer token to arbitrary absolute
  resource URLs.
- `build get-unit-test-report --artifact` writes artifact bytes to stdout.
- `build check-spec`, checkout operations, and stack operations can modify local files.
  `build run --local` uploads local working-tree/submodule content and starts a remote build.

Repository main-branch documentation can describe commands absent from the installed release.
For example, observed 4.6.1 supports `pr get-patch`, `pr approve <update-id>`, and `pr merge <ref>`;
the latter requires no plan token. Installed help is authoritative for invocation syntax.

## Architecture and DSH contracts

Retain the GitHub CLI plugin's Host-only structure:

| Area | Responsibility |
|---|---|
| `index`, `config`, `types`, `tools` | Lifecycle, validated configuration, contracts, three tools |
| `runtime`, `version`, `resolver` | Acquisition, cache lifecycle, probing, selection, comparison |
| `path` | Process PATH contribution ownership |
| `auth`, `status` | Fixed checks, allowlisted projection, onboarding |
| `help` | Cobra discovery, command-path validation, help caching and pagination |
| `args`, `policy`, `run-policy` | Shared flag parsing, canonical registry, policy and guard |
| `executor`, `process`, `redact` | Confined execution, environment, capture, cleanup, redaction |
| `skill` and assets | On-demand skill provider and workflow guidance |

Reuse the supported DSH integration approach from GitHub CLI and verify the installed API
contracts during implementation:

- Register tools through the tool service and guidance through tool definitions.
- Use `tools/pre-execute` for policy decisions and approval requests.
- Use the monotonic guard to retain hard exclusions and fail closed when required policy
  verification did not run.
- Resolve the invoking workspace through the supported working-directory/session services.
- Resolve sandbox policy, obtain confined argv, and execute through the supported subprocess
  service without a shell.
- Enforce deadlines explicitly; a declarative tool timeout alone is insufficient.
- Register the skill through the skill provider and dispose all owned registrations.

A required confinement backend that cannot be used causes refusal. There is no unrestricted
spawn fallback. Preserve stricter upstream DSH decisions.

## Managed runtime

### Stable selection and acquisition

Fetch the tags array, parse stable semantic versions, exclude prereleases and malformed entries,
and choose the greatest stable version rather than trusting response order.

Use these official mappings:

| Node platform | Node architecture | Public-site directory | Binary |
|---|---|---|---|
| `win32` | `x64` | `windows-amd64` | `tod.exe` |
| `win32` | `arm64` | `windows-arm64` | `tod.exe` |
| `linux` | `x64` | `linux-amd64` | `tod` |
| `linux` | `arm64` | `linux-arm64` | `tod` |
| `darwin` | `x64` | `mac-amd64` | `tod` |
| `darwin` | `arm64` | `mac-arm64` | `tod` |
| `freebsd` | `x64` | `freebsd-amd64` | `tod` |
| `freebsd` | `arm64` | `freebsd-arm64` | `tod` |

Unsupported combinations and missing files produce actionable diagnostics without architecture
guessing or package-manager execution.

Download the plain binary and its `.sha256` file with bounded transfer size, deadlines, and
cancellation following the GitHub CLI runtime pattern. Require one valid digest, verify the binary,
set executable permissions where needed, and run a bounded `tod version` probe. Require the probed
version to match the selected stable tag after normalizing the tag's `v` prefix.

The site may change between tag resolution and download. A checksum or version mismatch rejects
the candidate and leaves the working activation intact; normal refresh backoff supplies a later
attempt. There is no second checksum/tag recheck protocol.

The checksum detects corruption but is not an independent publisher signature.

### Cache, activation, and retention

Use a platform-derived per-user cache outside the repository and profile:

- Windows: local application-data cache area.
- macOS: user Library cache area.
- Linux and FreeBSD: XDG cache area with the conventional user-cache fallback.

Allow `cacheDir` to override the location. Persist only runtime integrity, activation, version,
freshness, and sanitized failure metadata.

Use immutable version directories and an atomically replaced activation record. Serialize staging,
activation, and retention mutations through the same cross-process lock design as GitHub CLI,
including bounded lock waits and evidence-based abandoned-lock recovery.

A verified existing version directory is reused, not overwritten. In-flight calls and active
owners lease their selected versions. Retain active, previous, and leased versions. Defer cleanup
for locked Windows executables or whenever safe removal cannot be established.

Interrupted staging stays unselectable. Failed download, checksum, probe, or activation leaves the
working version unchanged. A verified retained previous version can restore availability when
the active copy becomes unusable.

### Selection and refresh

Selection order:

1. A configured `executable`, resolved and probed. Invalid overrides fail clearly without fallback.
2. The activated verified managed executable.
3. A probed system executable when no managed copy is usable.
4. Unavailable diagnostics.

An explicit override disables managed selection and managed PATH insertion for that instance.
Tools invoke the selected executable by absolute path. System discovery excludes plugin-owned
PATH insertions so comparison does not report the managed copy as a system installation.

`autoInstall` controls acquisition when a managed runtime is absent. `autoUpdate` controls refresh
of an existing managed runtime. Schedule stale startup work and periodic refresh with the
six-hour default, jitter, and bounded backoff. Share refresh work across callers.

Offline failure preserves working runtimes and reports freshness honestly. A fresh offline machine
may have no usable executable. Status remains callable in that state.

## Process PATH ownership

With `pathMode: process`, prepend the activated managed executable directory to process PATH.
With `pathMode: none`, make no PATH change.

Maintain process-level ownership across plugin instances. Activation replaces only the owner's
contribution; disposal retains entries still owned by another instance. Preserve unrelated edits
and pre-existing entries instead of restoring a whole-PATH snapshot.

Do not edit persistent user PATH or shell startup files. Existing terminals retain their inherited
environment. Direct child-shell use benefits from PATH but is outside the three tools' execution
policy and config-environment guarantees.

## Config-only authentication

### Child environment

For every plugin-owned tod invocation, including probes, help, status, and execution:

- Remove every inherited environment key beginning with `ONEDEV_`, case-insensitively.
- Replace inherited XDG config-home variants with `XDG_CONFIG_HOME=<owner-home>/.config`.
- Build a child environment without globally mutating the Host environment.
- Set appropriate Git non-interactive controls for tod's local Git subprocesses.

Resolve the owner home from the Host environment, not from model-provided argv or cwd.
Do not expose an arbitrary environment map.

### Fixed status checks

Run bounded, read-only `tod config get`, parse only recognized fields internally, and discard
the raw output after projection. Use the masked token field only to determine whether a token is
configured; never return it.

Exit zero from `config get` does not establish authentication. When required settings exist, run
fixed `tod get-login-name` without model-supplied flags.

Use these states:

| State | Meaning |
|---|---|
| `authenticated` | The fixed login check succeeds with a usable login |
| `unauthenticated` | Required server/token configuration is missing |
| `invalid` | Tod reports invalid credentials or invalid configuration |
| `network-error` | Transport failure prevents authentication verification |
| `unknown` | Output or failure does not establish another state |
| `unavailable` | No usable executable is selected |

A compatibility failure without evidence of invalid credentials remains `unknown`, with a
sanitized explanation. Do not equate every nonzero exit with bad authentication.

### Projection

`tod_status` accepts an empty object and returns only:

- `executable`: selected path, version, and source, or null.
- `runtime`: configured/managed/system/selected copies, selection diagnostic, and freshness.
- `authentication`: state, optional sanitized `serverUrl` origin, optional login and configPath,
  `tokenConfigured`, `trustCertsConfigured`, `credentialStorage`, and sanitized message.
- `loginRequired` and, when appropriate, `loginCommand`.

Freshness mirrors GitHub CLI: last check, last successful check, stale state, refresh interval,
and sanitized error. Credential storage is `tod-config` when a token is configured and `none`
otherwise; uncertain state is expressed by the authentication state.

Project the server URL as an HTTP(S) origin without userinfo, path, query, or fragment.
Do not return trust-certificate contents or its raw configured value.

Never copy credentials into DSH credentials, plugin config, runtime metadata, tool arguments,
results, logs, or model context. Raw config output, masked tokens, and authentication transcripts
are not returned or persisted.

### Owner onboarding

For `unauthenticated` or `invalid` state with a selected executable, set `loginRequired: true`
and render a correctly quoted owner-terminal command for interactive `config set`.

POSIX command shape:

`XDG_CONFIG_HOME="$HOME/.config" '<selected-tod>' config set`

PowerShell command shape:

`& { $todPreviousXdg = $env:XDG_CONFIG_HOME; try { $env:XDG_CONFIG_HOME = Join-Path $HOME '.config'; & '<selected-tod>' config set } finally { if ($null -eq $todPreviousXdg) { Remove-Item Env:XDG_CONFIG_HOME -ErrorAction SilentlyContinue } else { $env:XDG_CONFIG_HOME = $todPreviousXdg } } }`

Quote the actual executable for the target shell, including embedded apostrophes.
The command contains no token. The owner completes it outside model execution and then rechecks
`tod_status`.

Document that tod stores configuration in plaintext with mode 0600 and that its interactive token
input is visible. Do not solicit tokens in chat or run configuration changes through `tod_run`.

## Tool contracts

| Tool | Input | Behavior |
|---|---|---|
| `tod_status` | Empty object | Sanitized runtime/authentication state and onboarding |
| `tod_help` | Optional `command`, `offset`, `limit` | Installed help with UTF-8 byte pagination |
| `tod_run` | Required `argv`; optional `cwd`, `timeoutMs`, `maxOutputBytes` | Policy-controlled bounded execution |

Tool schemas reject unsupported fields. There are no hostname/repository context fields,
arbitrary environment overrides, executable parameters, or approval-bypass parameters.

### Help

Execute root `--help` or `<command-path> --help`; do not use `tod help <command>` for discovery.
Parse canonical command names from Cobra `Available Commands:` sections.

Validate help paths through installed parent help. Command-path input contains names, not flags
or arbitrary action arguments. Cache by executable path, version, and command path; invalidate
when executable identity changes.

Pagination uses nonnegative UTF-8 byte offsets and positive bounded limits. Return executable,
command, text, offsetBytes, limitBytes, totalBytes, nextOffset, and truncated. Preserve UTF-8
boundaries. Default the limit to configured `maxOutputBytes`; do not exceed that help limit.

The help catalog supplies verified top-level builtins to `tod_run`. Nested help validation does
not imply full-path live authorization for runner calls.

### Execution

`argv` excludes the executable. Require a non-empty string array, a non-empty command name, and
no NUL bytes. Preserve argument boundaries and empty argument values where supplied.

Resolve omitted cwd to the invoking workspace and relative cwd against it. Preserve GitHub CLI's
support for authorized absolute cwd; do not introduce a blanket absolute-path rejection.

Use the selected absolute executable without a shell, close stdin, and preserve DSH confinement.
Apply analogous local file-effect checks to known file-bearing inputs and local operations.
Remote read classification does not itself authorize local filesystem effects.

Default to 120000 ms and 32768 combined returned bytes. Permit at most 900000 ms and 262144
combined returned bytes, with a 262144-byte hard combined capture cap.

Drain excess output without terminating the process solely for output volume. Return bounded,
redacted stdout/stderr, observed and returned byte counts, truncation flags, exit code/signal,
duration, timeout/cancellation state, executable identity, cwd, and sandbox facts. Truncated JSON
remains text. Do not persist raw output or automatically retry commands.

Deadline expiry, cancellation, and disposal use supported child-process cleanup and release leases.
Report possible remote side effects after interrupted writes.

## Runner policy

### Hard exclusions and dispatch shape

Under every write policy:

- Block the entire `config` family, including reads and help-shaped invocations through `tod_run`.
- Block all `download` argv. Its bearer-token behavior makes it owner-terminal only.
- Block top-level commands absent from installed root help.
- Reject leading options before a command, except a single root `--help` or `-h`.
- Require the complete subcommand path before options; include the nested `stack trunk` path.
  Use `tod_help` for group discovery.

Apply these exclusions before ordinary read/write classification. Help does not bypass the
`config` or `download` exclusion.

Use a shared conservative parser for reviewed boolean/value flag forms, including attached,
repeated, short, and delimiter forms. Unrecognized or ambiguous flags produce `unknown`.
Do not add command-specific option registries.

### Canonical registry

The initial reviewed registry is based on the observed 4.6.1 surface:

| Family   | Read paths                                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Root leaves | `help`, `version`, `get-login-name`, `get-unix-timestamp`, `remote`, `get-valid-labels`, `get-commit-message-requirement`                      |
| Completion | Canonical completion discovery/output                                                                                                          |
| `issue`  | `list`, `get`, `get-comments`, `get-query-description`, `get-valid-fields`, `get-valid-links`, `current-reference`                               |
| `pr`     | `list`, `get`, `get-patch`, `get-comments`, `get-code-comments`, `get-builds`, `get-query-description`, `get-title-and-description-requirement`, `get-commit-message-requirement`, `current-reference` |
| `build`  | `list`, `get`, `get-log`, `get-code-problems`, `get-changes-since-success`, `get-unit-test-report`, `get-spec-schema`, `get-query-description`  |
| `project` | `list`, `current`, `get`, `get-query-description`                                                                                              |
| `stack`  | `list`, `view`, `trunk list`                                                                                                                    |

| Family | Write paths |
|---|---|
| `issue` | `create`, `edit`, `change-state`, `link`, `unlink`, `add-comment`, `edit-comment`, `log-work`, `create-branch`, `checkout` |
| `pr` | `create`, `edit`, `approve`, `request-changes`, `merge`, `discard`, `add-comment`, `edit-comment`, `add-code-comment`, `checkout` |
| `build` | `run`, `cancel`, `check-spec` |
| `code-comment` | `add-reply`, `resolve`, `unresolve` |
| `stack` | `add`, `rebase`, `remove`, `unstack`, `trunk add`, `trunk remove` |

Verify canonical spellings against the release fixtures during implementation. Do not classify by
generic verb prefixes. Unknown subcommands and new commands remain unknown.

Do not register aliases such as `stack show`, `stack restack`, or `pr request-for-changes`.
Main-only commands such as `pr get-diff`, `pr get-drafts`, `pr publish-drafts`, and code-comment
get/delete operations remain unknown until deliberately reviewed.

`build get-unit-test-report` is read-classified both with and without `--artifact`, because the
artifact is emitted to stdout. `build check-spec`, checkout, stack mutations, and `build run
--local` are writes.

### Policy matrix

| Classification | `allow` | `ask` | `deny` |
|---|---|---|---|
| Read | Permit subject to other guards | Permit subject to other guards | Permit subject to other guards |
| Write or unknown | Permit subject to other guards | Request DSH approval | Refuse |
| Hard exclusion | Refuse | Refuse | Refuse |

Unknown top-level commands are hard exclusions, not ordinary unknown subcommands.

Use `tools/pre-execute` and the monotonic guard as in GitHub CLI. Missing required verification,
approval mode `never`, absent answerers, rejection, or cancellation fails closed. Never relax
stricter decisions. Approval answerers may be human or machine.

The static policy is conservative routing, not a complete security boundary. Do not claim that
every nested runner path or flag was live-authorized against installed help.

## Configuration and setup

| Field | Default | Meaning |
|---|---|---|
| `autoInstall` | `true` | Acquire a managed copy when absent |
| `autoUpdate` | `true` | Refresh an existing managed copy |
| `refreshHours` | `6` | Refresh interval with jitter/backoff |
| `executable` | Unset | Explicit probed executable override |
| `cacheDir` | Platform-derived | Private runtime cache override |
| `pathMode` | `process` | `process` or `none` |
| `writePolicy` | `allow` | `allow`, `ask`, or `deny` |
| `timeoutMs` | `120000` | Default execution deadline; maximum `900000` |
| `maxOutputBytes` | `32768` | Default returned output budget; maximum `262144` |

Validate configuration before starting work. No secrets belong in these fields.

Enable `dsh-studio-onedev-cli` in setup defaults and restate its complete concrete configuration,
including timeout and output defaults, because patch configuration replaces the whole object.
Leave optional machine-local overrides unset.

Follow shared package version and byte-identical DSH engine requirements. Add the Host TypeScript
reference and lockfile importer. Publish the built Host and skill assets without install-time
scripts or new runtime npm dependencies.

Generate plugin patches and setup composition/vendor files through `pnpm gen`; generate emitted
code through `pnpm build`.

## Guidance and documentation

Register one shared visible-tool guidance text and the on-demand `onedev-cli` skill. Do not add a
separate always-on prompt section.

The skill provides a capability map and workflows for:

- Issues, comments, state changes, fields, links, and work logging.
- Pull requests, reviews, patches, comments, merge, and checkout.
- Builds, logs, reports, build specifications, and local build uploads.
- Code-comment replies and resolution.
- Projects and explicit project/qualified-reference targeting.
- Local stacks and worktrees.
- Installed pagination flags, query-description discovery, and output budgeting.
- Owner configuration onboarding and recovery after uncertain writes.

Teach installed-help-first behavior rather than enumerating every option or copying GitHub-specific
JSON/jq assumptions.

Update README, plugin documentation, and installation guidance. Explain mutable binary URLs,
same-origin checksums, plaintext configuration, pinned config path, ignored `ONEDEV_*` overrides,
blocked runner downloads, server compatibility, offline limits, PATH scope, approval semantics,
and the wrapper's limits.

## Lifecycle and failure handling

Activation registers tools, policy hooks, and the skill; resolves runtime state; establishes
applicable PATH ownership; and schedules permitted refresh work.

Disposal rejects new calls, cancels owned calls and background work, releases locks and leases,
unregisters hooks/providers, clears owned transient state, and removes only owned PATH
contributions. Retain installed runtimes and owner configuration.

Shared refresh ownership must allow one caller to cancel without leaking work or unnecessarily
destroying work still needed by another active owner.

Failures preserve last-good availability. Authentication transport errors remain distinct from
invalid credentials. Sanitized failures do not contain raw configuration, token material, or
authentication transcripts.

## Testing and verification

Use actual built plugin logic with fake executables, subprocess stubs, official-response fixtures,
isolated caches, and throwaway workspace/profile roots. Do not require real credentials or remote
writes.

Cover:

- Stable-tag ordering/filtering, all eight platform mappings, malformed responses, unsupported
  assets, transfer bounds, checksum mismatch, and exact version probing.
- Mutable-site version mismatch preserving activation; immutable version reuse, locking,
  interrupted staging, active/previous/leased retention, and deferred locked-file cleanup.
- Override selection, independent system discovery, offline fallback, refresh toggles,
  shared work, jitter/backoff, and cancellation.
- Case-insensitive `ONEDEV_*` removal, XDG pinning, and unchanged Host environment.
- Missing config despite exit zero, authenticated login, invalid credentials, network failure,
  compatibility/unknown failures, projection allowlisting, and shell-correct onboarding.
- Cobra parsing, root/nested help without config, UTF-8 pagination, and cache invalidation.
- Exact tool schemas, literal argv, workspace resolution, confinement failure, file effects,
  hard exclusions, dispatch ordering, canonical classification, aliases/new commands,
  unknown flags, and all write policies.
- `get-unit-test-report --artifact` as read, local mutations as write, and no secret-bearing
  diagnostics.
- Deadlines, cancellation, output draining, truncation metadata, redaction, and no automatic replay.
- Packaging, published skill assets, setup defaults, and provider teardown.

Reproduce the full-lifecycle multi-session load scenario: concurrent status/help/run across
sessions, one shared refresh, cancellation of one call, plugin replacement/disposal, and a second
active owner. Assert no duplicate tools, leaked handlers/guards/timers/children/leases, partial
activation, or removal of another owner's PATH contribution.

After implementation inputs stabilize, build/generate and run narrow suites, then the required
batch gate at the configured worker pool. Run generation drift, repository, composition, installer,
and strict OpenSpec checks. Verify build reproducibility against the prepared tracked output.
Rerun only failed or subsequently affected checks and record actual results.

## Implementation verification

Recorded after implementation on 2026-12-27 in commit `f40917a3c` on branch
`add-onedev-cli-plugin`:

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-onedev-cli/test` — 12 files, 97 tests
  passed.
- `DSH_SKIP_UPDATE=1 pnpm verify:changed` — typecheck, lint, build, `gen:check`, `validate:repo`,
  and affected tests passed. Shared inputs changed, so the full suite ran: 252 files, 4388 tests
  passed, 3 skipped.
- `DSH_SKIP_UPDATE=1 pnpm gen:check` — 887 generated files match 26 plugins.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo` — 1999 files scanned, 26 plugin packages, no problems.
- `DSH_SKIP_UPDATE=1 pnpm validate:composition` — setup composed on DSH `0.4.0-rc.1`.
- `DSH_SKIP_UPDATE=1 pnpm validate:installer` — installer checks passed.
- `DSH_SKIP_UPDATE=1 pnpm build` followed by `pnpm gen` and `git diff --exit-code` after commit
  `f40917a3c` — clean; build and generation are reproducible.
- `openspec validate add-onedev-cli-plugin --strict` — valid before synchronization and archive.
- `packages/plugin-onedev-cli/test/index.test.ts` covers the full-lifecycle multi-session load:
  concurrent status/help/run, shared refresh, a cancelled hanging call, replacement/disposal, a
  surviving second owner, preserved PATH ownership, and no leaked tools, guards, listeners,
  providers, children, or leases.

The checksum/version mismatch cases, mutable-site protection, lease retention, locked-file
cleanup, and the full policy matrix are covered by the narrow suites listed above.

No release, push, live-profile rollout, or host restart was performed. Implementation and local
verification are complete; the public marketplace and installed profiles were not changed.
