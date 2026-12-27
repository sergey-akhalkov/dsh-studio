# Design

## Context and scope

The design baseline is setup version `11.0.0-rc31` and supported DSH `0.4.0-rc.1`.
The design was reviewed before implementation. The runtime, tool contracts, tests, and integration
described below are implemented in this change; actual verification, release, and rollout evidence
is recorded under Testing and verification and in `tasks.md`.

The owner wants both dependable `gh` availability and immediate model awareness of GitHub
capabilities. Installing a binary alone does not provide discovery or authentication onboarding;
an API tool collection alone does not maintain the local CLI.

The package is `@dsh-studio/plugin-github-cli`, its directory is `packages/plugin-github-cli`,
its row is `dsh-studio-github-cli`, and its bundled on-demand skill is `github-cli`.
The initial implementation is Host-only.

## Goals and non-goals

Goals:

- Converge to a verified current stable GitHub CLI when network and storage permit.
- Keep working offline with a previously verified runtime and report degraded freshness honestly.
- Preserve the owner's existing GitHub CLI accounts and credential storage.
- Expose installed-command discovery and broad CLI execution through a small stable tool surface.
- Respect explicit write policy, DSH confinement, cancellation, and resource limits.
- Make direct `gh` consumers in the DSH process benefit from the selected managed runtime.

Non-goals:

- A Client settings page, routes, account-switch UI, or private in-app browser login.
- Persistent user PATH changes or control over already-running external terminals.
- Updating, uninstalling, or overwriting system/package-manager GitHub CLI installations.
- One tool per command, domain-specific wrappers, curated MCP composition, or automatically
  installed extensions.
- Guaranteeing first installation without network access or treating the wrapper as a security
  boundary against unrestricted shell access.

## Existing solutions and alternatives

| Solution | Useful coverage | Gap for this setup |
|---|---|---|
| [sweven-tears/dsh-ghCLI-manager](https://github.com/sweven-tears/dsh-ghCLI-manager) | Settings UI, detection, installation/update, PATH, login, repository operations | No model-facing CLI bridge; package-manager/manual lifecycle instead of a verified private runtime |
| [Nico0713520/dsh-github-cli](https://github.com/Nico0713520/dsh-github-cli) | `gh_cli_run`, `gh_auth_status`, local auth reuse, read-only allowlist, full-access opt-in, credential exclusions | Requires an installed and authenticated CLI; no runtime management or login onboarding |
| [ItQianChen/dsh-github-flow](https://github.com/ItQianChen/dsh-github-flow) | Curated 19-tool, 100-plus-action interface with UI and approvals | Larger curated surface rather than discovery of the installed CLI; no RTK-style binary lifecycle |
| [github/github-mcp-server](https://github.com/github/github-mcp-server) | Official structured GitHub API integration | Separate authentication and curated API coverage; does not manage local `gh` or expose its complete command surface |

The comparison motivates a small native Host plugin rather than adopting a larger UI or MCP
composition. It does not imply these projects are unsuitable for their own goals.

Use `packages/plugin-rtk/src/host/runtime.ts` as the local lifecycle reference. That implementation
manages RTK from its own upstream repository; the new plugin must use official `cli/cli` releases
and GitHub CLI archive layouts. Reuse the approach, not RTK-specific constants or asset names.
RTK does not edit PATH; process PATH integration is an explicit additional decision here.

One generic argv tool avoids a large, stale schema per command. Domain wrappers would duplicate
evolving CLI semantics. Installed `--help` provides version-correct discovery, while the skill
provides workflow knowledge that help alone does not supply.

## Verified DSH contracts and implementation obligations

The researched DSH `0.4.0-rc.1` README contracts establish:

- `ctx.tools.register(defineTool(...))` supports parameters, output, and execution definitions.
- Optional per-definition `guidance` is shown while the tool is visible.
- `tools/pre-execute` supports allow, deny, and ask decisions.
- `ctx.tools.guard` is monotonic: a later decision must not relax an earlier restriction.
- `tools/post-execute` is available for completion handling.
- Host subprocess/terminal services and `ctx.skills.registerProvider` are available.
- Approval requests can be answered by a human or machine. Approval mode `never` rejects before
  prompting; missing answerers fail closed.
- Definition-level `timeoutMs` is declarative unless a timeout-policy wrapper is installed.

These contracts do not establish that arbitrary child processes automatically receive every
confinement or timeout guarantee. Implementation must verify and use the supported subprocess
path, enforce its own execution deadline, and test cancellation and cleanup. If required
confinement cannot be expressed, refuse the operation instead of using an unrestricted spawn.

### Implementation contract findings

Read-only inspection of the installed DSH `0.4.0-rc.1` packages established these constraints:

- Tool definitions may carry a raw JSON-schema `parameters` object with typed properties. Approval
  `ask` decisions are resolved by the tool pipeline through `ctx.approval`; a missing service,
  missing agent, approval policy `never`, rejection, cancellation, or missing answerers denies
  the call before dispatch. Guards run after the extensible policy and can only deny.
- `ctx.subprocess.spawn` requires explicit argv, cwd, stdio, and termination grace. It removes
  ambient credential-shaped environment variables before applying explicit overrides, starts no
  shell, and terminates the managed range on abort. Collected output is a bounded tail, so the
  plugin uses piped streams to retain prefixes, enforce a combined capture cap, and drain excess
  output without interrupting the process.
- Confinement resolves through `ctx.sandboxPolicy.resolve({ session, parent })` and
  `ctx.sandbox.confine(argv, policy, signal)`. A confined policy with no usable backend rejects
  before execution; `danger-full-access` bypasses confinement. The plugin passes the confined
  argv to the same subprocess service and reports the observed mode and enforcement.
- The invoking directory comes from `ctx.workingDirectory.get(session)` or the session header.
  Tool guidance uses a named `PromptSectionOrderName`; the shared GitHub CLI section uses
  `TOOL_BASH`. Process PATH changes affect only later child spawns and do not alter live shells.

## Runtime selection and update lifecycle

### Official release resolution

Resolve the newest stable release dynamically from
[cli/cli releases](https://github.com/cli/cli/releases). Reject prerelease/draft candidates for
automatic stable selection. Version `2.108.0` was an observation during research, not a pin or
minimum version.

Download the exact matching archive and `gh_<version>_checksums.txt`. Validate the archive against
its exact checksum entry before extraction. Keep official download origins, redirect policy,
download deadlines, archive limits, and retention invariants internal rather than configurable.

Initial mappings are:

| Runtime platform | Architecture | Archive |
|---|---|---|
| Windows | x64 | `gh_<version>_windows_amd64.zip` |
| Windows | arm64 | `gh_<version>_windows_arm64.zip` |
| Linux | x64 | `gh_<version>_linux_amd64.tar.gz` |
| Linux | arm64 | `gh_<version>_linux_arm64.tar.gz` |
| macOS | x64 | `gh_<version>_macOS_amd64.zip` |
| macOS | arm64 | `gh_<version>_macOS_arm64.zip` |

Unsupported platforms or missing release assets produce explicit diagnostics. Do not guess an
asset, run a package manager, or silently download another architecture.

Bound compressed bytes, decompressed bytes, entry count, and extraction work. Reject traversal,
absolute paths, links, malformed archives, and ambiguous executable matches. Extract only the
expected executable. Probe its exact version before it becomes selectable.

### Cache and activation

Use a platform-derived per-user cache outside the repository and profile:

- Windows: the local application-data cache area.
- macOS: the user's Library cache area.
- Linux: the XDG cache area, with the conventional user-cache fallback.

`cacheDir` may override that location. Metadata contains versions, integrity/activation facts,
freshness, and sanitized failures; it contains no credentials.

Use immutable version directories and a small atomically replaced activation record. Serialize
download, activation, and retention changes through a cross-process cache lock. Bound lock waits
and recover abandoned locks only with evidence that their owner is no longer active.

Retain the last-good active runtime and the previous working version. In-flight calls pin their
executable selection. Do not delete versions still used by a host or overwrite locked Windows
executables. Defer cleanup when safe removal cannot be established.

A failed download, checksum check, extraction, probe, or activation leaves the active version
unchanged. An interrupted staging operation never becomes active. If an active runtime becomes
unusable, a retained verified previous version can restore availability without installing
unverified bytes.

### Selection and freshness

Selection order:

1. A configured `executable`, resolved and probed, explicitly disables managed selection for
   that profile's calls. An invalid override fails clearly rather than silently selecting another
   executable. It is not a model tool parameter.
2. Otherwise, use the activated verified managed runtime.
3. Without a usable managed runtime, a probed PATH-discovered system executable may be used as
   an explicitly reported fallback.
4. Without either, return an unavailable diagnostic; executable-dependent help and execution fail.

`gh_status` remains callable to explain unavailability and login/setup next steps even when no
executable exists.

Discover system copies independently of the plugin's own PATH insertion, and report managed and
PATH-discovered versions separately. Tools invoke the selected binary by absolute path.

`autoInstall` controls acquisition when there is no verified managed copy. `autoUpdate` controls
refreshing an existing managed installation. Startup schedules refresh when stale; periodic
refresh defaults to six hours with jitter and bounded backoff. Share refresh work across callers.
Offline operation preserves the last verified version and reports the last successful check and
current stale/error state.

“Guaranteed availability” means convergence when platform support, network, and storage permit.
A fresh offline machine may have no executable.

## Process PATH integration

With `pathMode: process`, prepend the activated managed executable directory to the DSH process
PATH. This lets subsequently spawned shells and existing direct-`gh` consumers use it. Tool
execution remains absolute-path based.

Use process-level ownership bookkeeping for concurrent plugin instances. Activation replaces only
the plugin-owned insertion; disposal removes only the departing owner's contribution, retaining
an entry still owned by another instance. Preserve unrelated PATH edits and pre-existing entries.
Do not restore an old whole-PATH snapshot.

With `pathMode: none`, make no PATH change. An explicit executable override does not cause a
managed directory to be injected for that instance.

Do not persistently edit Windows user PATH, shell startup files, or external terminal settings.
Already-running terminals and child processes retain their inherited environments. Existing system
installations remain untouched.

## Authentication and onboarding

Reuse normal GitHub CLI configuration and the OS credential store. Authentication is not copied
into DSH credentials, plugin config, runtime metadata, tool arguments, or model context.

`gh_status` performs fixed read-only checks and projects only:

- Requested/observed host and account/login.
- Active-account and authentication state.
- Credential-source category, without its value.
- Selected executable path, version, and source.
- Managed freshness, system comparison, and sanitized runtime/auth diagnostics.
- Owner-terminal login instructions when appropriate.

Never forward raw authentication stdout/stderr. Prefer `auth status --no-refresh` when supported
by the selected version. Capability-check older fallbacks. Parse structured auth fields rather
than interpreting exit status alone: JSON auth status may exit successfully despite auth problems.
Distinguish unauthenticated/invalid credentials from network failure or unknown status.

For GitHub.com, offer the exact owner-run command, with the selected path quoted for the owner's
terminal:

`<selected-gh> auth login --hostname github.com --web --git-protocol https`

For an explicitly selected supported hostname, substitute that validated hostname. The owner
completes the terminal/browser flow and the agent rechecks `gh_status`. Do not execute login through
`gh_run`, solicit a PAT, or return device codes or login transcripts.

Preserve existing account selection. Login, logout, account switching, and secret setting are
owner-operated initially. Report detected plaintext credential fallback; never enable insecure
storage automatically.

## Three-tool surface

| Tool | Parameters | Result and routing |
|---|---|---|
| `gh_status` | Optional `hostname` | Sanitized runtime/auth projection and onboarding; usable for unavailable-runtime diagnostics |
| `gh_help` | Optional command-path token array; bounded pagination | Installed help text, version, page information, and truncation metadata |
| `gh_run` | `argv: string[]`, optional `cwd`, `hostname`, `repo`, `timeoutMs`, `maxOutputBytes` | Bounded command result with execution metadata |

Register exactly these three model-facing tools.

`gh_help` validates command-path tokens and invokes installed help without executing the requested
action. It supports root discovery and nested commands. Cache help by executable identity/version
and command path; invalidate on activation. Pagination is over bounded cached help and cannot
bypass capture limits.

`gh_run.argv` excludes the executable. Spawn the fixed selected absolute binary with the supplied
argv, without a shell or string joining. Expose no arbitrary executable, environment map, token,
or caller-supplied approval flag.

Resolve relative `cwd` from the invoking workspace; omission uses that workspace. Canonicalize
and check it against DSH confinement. Missing workspace context or an unauthorized path fails
clearly. File effects include `--input`, `@file`, output/download destinations, and commands that
create or modify local repositories.

Optional `hostname` and `repo` provide validated execution context through narrowly controlled
GitHub CLI context settings. They do not rewrite argv. Explicit contradictory targets in argv
are rejected rather than silently changing the requested target. Do not accept credentials or
arbitrary URLs as context values.

Run non-interactively with closed stdin, prompts/paging/debug disabled, and controlled browser/
editor behavior. Refuse commands requiring an interactive terminal, browser, or editor and return
an owner-terminal instruction. Explicit non-interactive forms of otherwise suitable commands
remain usable.

Broad installed CLI coverage is subject to these exclusions and policy checks; it is not a promise
that every interactive or credential-related command runs inside a session.

## Execution bounds and result contract

The default timeout is `120000` milliseconds. Configured and per-call values cannot exceed
`900000` milliseconds. Enforce the deadline in the execution adapter, not only tool metadata.

The default combined returned stdout/stderr budget is `32768` bytes. A hard combined capture cap
of `262144` bytes bounds memory; configured and per-call returned budgets cannot exceed that cap.
Validate positive finite limits.

Return exit code when available, bounded stdout/stderr, per-stream truncation flags and observed/
omitted byte counts, duration, timeout/cancellation state, and executable version/source.
Distinguish spawn failure from a child exit.

Continue draining excess output after the capture cap; reaching an output limit must not terminate
a mutation. A real timeout, cancellation, or plugin disposal stops the child through supported
DSH process cleanup. Report that remote side effects may already have occurred. Never
automatically rerun an uncertain mutation.

Truncated JSON is text, not a complete parsed JSON result. Do not persist raw output by default.
Apply credential redaction before returning or logging diagnostic text; redaction is defense in
depth and cannot guarantee detection of every secret in arbitrary repository content.

## Write policy and credential exclusions

Setup defaults explicitly choose `writePolicy: allow` because the owner wants frequent GitHub
work and already authorizes shell use. Do not introduce mandatory approval for every comment or PR.

| Policy | Conservatively classified read | Mutation or unclassified operation |
|---|---|---|
| `allow` | Execute subject to guards | Execute subject to guards |
| `ask` | Execute subject to guards | Request DSH approval; execute only if resolved to allow |
| `deny` | Execute subject to guards | Refuse |

Unknown commands are not reads. Classification parses command semantics and flag variants, not
GET-looking substrings. For `gh api`, account for explicit methods, field flags that imply POST,
GraphQL mutations, and file input. A REST GET can still read local files or write local output;
remote read classification never bypasses file-effect policy. Unresolved aliases, extensions,
and unfamiliar options are unclassified rather than presumed safe.

Apply credential exclusions before execution regardless of `writePolicy`:

- `auth token`, `auth status --show-token`/`-t`, and credential-helper token output.
- Login/token input, logout, account switching, and secret setting.
- Token-bearing authorization headers and equivalent credential-input variants.

Route auth diagnostics to `gh_status`. Do not ban an entire command family when a safe operation
exists: `secret list` and `ssh-key list` remain eligible for read classification.

Normalize short, long, attached, repeated, and separator-based flag forms before policy decisions.
Known alias/extension indirection must not be used to bypass credential exclusions; unresolved
execution paths cannot be treated as verified safe credential handling.

Implement policy through the supported tool hooks/guard path and defensively enforce exclusions
inside the execution boundary. A plugin allow decision never overrides a stricter DSH decision.

Under approval mode `never`, or with no answerer, `ask` fails closed without spawning. DSH approval
may be answered by a human or machine, so it is not a human-only guarantee. Mandatory human-only
confirmation cannot be guaranteed in approval-disabled sessions. The explicit `allow` default
does not disguise that limitation.

This wrapper is a safer interface, not a security boundary against unrestricted shell access or
malicious repository content. Direct `gh` consumers benefiting from PATH do not acquire this
wrapper's policy enforcement.

## Guidance and skill

Use tool descriptions for routing and one short shared guidance text while the tools are visible.
It covers checking status, discovering installed help before guessing flags, explicit repository
targeting, credential exclusions, and uncertain-mutation recovery. Do not separately register an
always-on prompt section.

Register an on-demand `github-cli` skill through `ctx.skills.registerProvider`. Its quick map covers
repositories; issues and labels; pull requests and reviews; releases; Actions runs, workflows,
artifacts and caches; projects; search; gists; organizations; API/GraphQL; and relevant account,
key, secret, and variable administration with owner-only exclusions clearly marked.

Workflow sections cover `--json`/`--jq`, pagination and output budgets, host/repository targeting,
PR review, Actions diagnosis, login onboarding, and checking remote state after uncertain writes.
The skill teaches help-first flag discovery and does not enumerate every CLI option.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `autoInstall` | `true` | Acquire a managed runtime when absent |
| `autoUpdate` | `true` | Refresh an existing managed runtime |
| `refreshHours` | `6` | Successful refresh interval, with jitter/backoff |
| `executable` | unset | Explicit probed executable override; disables managed selection |
| `cacheDir` | platform-derived | Private runtime cache override |
| `pathMode` | `process` | `process` or `none` |
| `writePolicy` | `allow` in setup defaults | `allow`, `ask`, or `deny` |
| `timeoutMs` | `120000` | Default execution deadline; maximum `900000` |
| `maxOutputBytes` | `32768` | Combined returned output; maximum `262144` |

Validate configuration before starting work. No secrets belong in configuration or persisted state.
Restate the complete setup row configuration because setup patches replace whole config objects.

## Lifecycle and failure handling

On activation, register tools and the skill, resolve available runtime state, install owned PATH
contributions when applicable, and schedule permitted refresh work. Avoid duplicate timers,
downloads, and hooks across sessions.

On disposal, reject new calls, cancel timers/downloads/active calls, release locks and handlers,
invalidate owned transient state, and remove only owned PATH contributions. Retain installed
binaries and authentication.

Failure handling preserves availability:

- HTTP failures, rate limits, offline state, and storage exhaustion keep the last-good runtime.
- Checksum mismatch, unsafe archives, and failed version probes never activate a candidate.
- Concurrent hosts serialize activation and preserve calls pinned to retained versions.
- Windows sharing violations defer cleanup rather than overwrite a running executable.
- Interrupted updates leave staging unselectable and recover under the cache lock.
- Missing runtime, unsupported assets, and invalid explicit overrides return actionable diagnostics.
- Auth transport failures remain distinct from invalid credentials.
- Timeout/cancellation reports uncertain remote effects without automatic replay.

## Repository integration

Create a Host-only package with manifest, `cordis.fragment.yml`, `locale/en.json`, `icon.svg`,
source, tests, TypeScript configuration, and publishable skill assets. Follow the nearest Host-only
package shape and current repository version/engine rules. Add the root TypeScript reference and
lockfile importer. Do not add install-time scripts.

Add the setup default row and generate plugin patches, setup manifest/patch, and vendored files
through `pnpm gen`; build emitted code through `pnpm build`. Never hand-edit generated files.

Update the README plugin row, plugin documentation, and installation/auth/PATH guidance.
Existing direct-`gh` consumers remain unchanged.

## Testing and verification

Use tests against actual built plugin logic with fake executables, subprocess stubs, mocked
GitHub responses, isolated caches, and throwaway workspace/profile roots. Unit coverage requires
no live GitHub writes and no real credential extraction.

Cover release mapping, checksum mismatch, unsafe/oversized archives, exact-version probe failure,
offline fallback, last-good/previous versions, cross-process locking, interrupted updates, and
Windows locked-binary behavior.

Cover tool visibility, argv fidelity, workspace/file confinement, help cache invalidation,
auth projection without secrets, policy matrices, API method/GraphQL classification, credential
flag variants, deadlines, cancellation, and output draining without output-limit termination.

Reproduce full-lifecycle multi-session load: simultaneous help/status/run calls, a shared refresh,
one cancelled call, row disposal/replacement, and a second active owner. Verify no duplicate tools,
leaked guards/timers/children, or removal of another owner's PATH contribution.

After implementation inputs are stable, build and run the narrow suites once, then the required
batch gate, generation drift, repository validation, and composition/installer checks appropriate
to changed setup inputs. Record actual commands, results, and commits; do not infer passing checks
from this design.

### Implementation verification (2026-12-27)

- Narrow suite after commit `2aed954c9`: `pnpm exec vitest run packages/plugin-github-cli/test`
  passed 13 files and 84 tests.
- Real runtime smoke: the built manager downloaded the official `gh 2.108.0` release from
  `cli/cli`, verified its checksum and version, and activated it in an isolated `.tmp` cache;
  `gh --version` reported `gh version 2.108.0 (2026-12-16)`.
- Repository checks passed: `pnpm typecheck`, Biome, `openspec validate
  add-github-cli-plugin --strict`, `openspec validate --specs` (27/27; `github-cli` strict-clean),
  `pnpm gen:check` (868 generated files match), `pnpm validate:repo` (1951 files, no problems),
  `pnpm validate:composition`, `pnpm validate:installer`, and `pnpm build` followed by
  `git diff --exit-code`.
- The full `pnpm verify:changed` initially failed in seven existing test files outside this change:
  OpenSpec panel, backlog dependency/release-tree/command, observability aggregate/signal-map,
  and the weekly-git-cleanup prompt fixture. The failures were stale fixtures after removed
  plugins, a missing `dsh-notify-me` dependency procedure, a pre-1.0 release-version fixture, a
  Windows absolute-command misuse, and shared `sessionStorage` leaking between panel tests.
  Commits `fdb7d2487`, `b6fdadd0d`, and `e03cfda2e` repaired those causes without changing the
  github-cli implementation. On `e03cfda2e`, `DSH_SKIP_UPDATE=1 pnpm verify:changed` exited 0:
  249 test files passed, 4839 tests passed and 3 were skipped; `gen:check` matched 868 files and
  `validate:repo` scanned 1951 files without problems.
- The accepted requirement set was synced into `openspec/specs/github-cli/spec.md` in commit
  `d8088fc0b`. The live profile was not modified and no release was performed. Archive still
  requires the authorized review step.

### Independent review and final integration verification (2026-12-27)

- Independent read-only Codex reviews through `subagent_codex` ran in four rounds. Round 1 requested
  fixes for DSH schema validation, argument-flag policy bypasses, `gh_help` alias/extension
  dispatch, macOS ZIP extraction, auth projection states and credential-source paths, version
  leases during retention, and Windows PowerShell login quoting. Round 2 found leading global flags
  could bypass command policy; round 3 found flags before a subcommand could change the effective
  command. Round 4 returned `VERDICT: APPROVE` on commit `76ca8ce1d` with no P0/P1 findings.
- The local branch was replayed onto `origin/main` (`v11.0.0-rc34`). Duplicate Telegram commits were
  dropped because `origin/main` already contained the identical upstream patch plus later Telegram
  work; all GitHub CLI commits and the local weekly-cleanup archive commit were preserved. The
  pre-integration local tree remains on the local backup branch `backup/github-cli-pre-integration`;
  commit hashes cited in the earlier bullets above are pre-integration hashes.
- On `76ca8ce1d`, `DSH_SKIP_UPDATE=1 pnpm verify:changed` exited 0: 240 test files passed, 4290
  tests passed and 3 were skipped; `gen:check` matched 844 generated files and `validate:repo`
  scanned 1881 files without problems. The narrow plugin suite passed 13 files and 95 tests.
  `openspec validate add-github-cli-plugin --strict` passed, all 27 main specs passed ordinary
  validation, and the change's main spec was already synced.
- The live profile was not modified before release. Release, dogfood, rollout, and live verification
  remained pending under the owner's explicit follow-up authorization.

### Release, dogfood, and live rollout (2026-12-27)

- Release `11.0.0-rc35` was prepared from the integrated main branch and committed as
  `a5bf70a288d49d875f3d0ed2006bc6163982fd97`. Workflow run `52089273020` completed with `versions`,
  `validate`, `gate`, `publish`, `release`, and `close-issues` all successful. Tag `v11.0.0-rc35`
  points to the release commit, the GitHub Release exists, and the published index responded with
  HTTP 200, listed setup `11.0.0-rc35` at the release commit and `plugin-github-cli` `11.0.0-rc35`,
  and retained setup `11.0.0-rc34`.
- Both release-preparation and post-release `pnpm dogfood` runs installed `install.ps1` successfully
  against throwaway copies of the `desktop` profile, verified the setup version and preserved rows,
  and confirmed the live profile was unchanged. Before rollout, the live profile's four files were
  backed up under the local release backup directory and verified by SHA-256.
- In-process `plugin_manager` `install_bundle` of the release setup commit returned
  `application: "applied"`, `enabled: true`, `version: "11.0.0-rc35"`. The live profile dependency
  spells the release commit; installed setup and `plugin-github-cli` packages are `11.0.0-rc35`.
  `plugin_manager` `list_bundles` reports `@dsh-studio/setup` enabled and installed at
  `11.0.0-rc35` with the `dsh-studio-github-cli` row. The setup bundle was moved to the end of the
  selection after the pre-existing `@deepseek-ai/dsh-subagent-codex` bundle so the setup-last
  contract holds on disk; the owner profile patch remained byte-identical.
- Live calls verified the selected managed `gh 2.108.0` and authenticated keyring account without
  plaintext fallback; `gh_help` returned root and paginated `pr create` help; `gh_run` returned exit
  0 for `--version` and a real `repo view cli/cli` read; credential access and leading-flag policy
  bypasses were refused; and the `github-cli` skill loaded from the installed plugin assets.
  Child-process PATH resolved `gh` to the managed `2.108.0` executable.

## Deferred work

Track Client settings, private in-app login, account-switch UI, persistent external-shell PATH,
system-installation updates, domain tools, MCP composition, and automatic extension installation
as explicit future scope. None is required for the initial Host-only capability.
