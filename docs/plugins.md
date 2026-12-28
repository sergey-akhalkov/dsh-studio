# Adding a plugin package

Every plugin lives in `packages/plugin-<name>` and is an ordinary DeepSeek Harness plugin package
that also declares a bundle patch, so it can be installed on its own or aggregated by the setup
bundle.

## Package layout

```
packages/plugin-<name>/
├─ package.json          # identity, dsh.bundle, dsh.client, engines.dsh, exports, peers
├─ cordis.fragment.yml   # the row ids this package mounts (source of truth)
├─ cordis.patch.yml      # GENERATED bundle patch; do not edit
├─ src/
│  ├─ host/index.ts      # Host plugin module (export name + apply)
│  └─ client/index.tsx   # optional Client half, compiled into lib/client.js
├─ test/                 # unit tests (Vitest)
├─ locale/en.json        # display metadata used by Plugins and the market
├─ icon.svg              # package icon referenced from package.json
├─ lib/                  # GENERATED host output and client bundle; committed
└─ tsconfig.json         # composite project for Host compilation
```

Generated files are committed because the package is installed from git and must not need an
install-time build. CI rebuilds and rejects a commit whose generated files do not match.

A configuration-only MCP adapter omits `src/`, `lib/`, `test/`, and `tsconfig.json`; see
[MCP adapter and guidance bundles](#mcp-adapter-and-guidance-bundles).

## package.json contract

- `engines.dsh` must equal the range in `dsh.json`; the manifest validator rejects a mismatch.
- `dsh.bundle.patch` points at the generated bundle patch.
- `dsh.client` is present only for packages with a Client half:
  - `platform: "web"`,
  - `inject` lists Client packages whose slots or services the plugin uses,
  - `external` lists non-baseline runtime imports that must not be bundled.
- `exports["./client"]` must exist whenever `dsh.client` exists.
- `peerDependencies` pin the shared DSH packages (`@deepseek-ai/cordis`); the same versions appear
  in `devDependencies` for type checking.
- `files` must include `lib/`, both YAML files, `locale/`, and the icon. A package may also list exact
  asset paths (for example a vendored upstream prompt); the setup generator vendors those files the
  same way.
- No `prepare`, `preinstall`, `install`, or `postinstall` scripts: git installs cannot run them.
- A plugin may declare an exact-pinned third-party runtime dependency. The generator hoists it into
  the setup manifest and does not vendor it; the profile installation fetches that exact version.
  See [`packages/plugin-hindsight`](../packages/plugin-hindsight) and
  [Hindsight](hindsight.md).

## Composition fragment

The fragment names the row ids the package mounts. A row mounts the package itself, or names the
approved Harness-provided adapter package, currently only `@deepseek-ai/dsh-mcp-client`. One fragment
may do both: an adapter bundle can also mount its own Host module. Generation rejects any other
foreign name, so a fragment cannot mount arbitrary package code.

```yaml
rows:
  - id: dsh-studio-<name>
```

An adapter row names the approved package instead of the owning one:

```yaml
rows:
  - id: dsh-studio-<name>
    name: "@deepseek-ai/dsh-mcp-client"
```

Rules:

- Row ids start with `dsh-studio-` and are globally unique across the repository.
- Unknown fragment or row fields are errors, not warnings.
- Optional `name` is allowed only with the approved adapter target; omit it for a row that mounts
  the package itself.
- Optional `config` on a row maps to the Loader row configuration.
- Optional `disabled: true` ships the row mounted but inactive; a profile patch enables it with
  `disabled: false`. The field remains for rows that must stay installable without paying a
  per-step cost.

`pnpm gen` writes both this package's `cordis.patch.yml` and the aggregated
`packages/setup/cordis.patch.yml` from every fragment. Run it after changing a fragment.

## Source conventions

Host half: export the plugin `name` and an `apply(ctx)` function. Keep the plugin object free of
side effects at module scope.

Client half: export `inject` (services it needs) and `apply(ctx)`; register into an existing slot
through `ctx.slots.inject(...)` and `ctx.slots.register(...)`. The Client build emits the
`window.__ModuleLoader__.load({ id, factory })` format the Harness expects. React and its runtime
come from the browser module table and are never bundled.

Verify the slot name and props against the running Harness (`cordis_inspect_query` with the Client
`Slots` provider) before relying on them, and route visible text through the Client locale service.

## MCP adapter and guidance bundles

A bundle that owns an external MCP server mounts the Harness-provided
`@deepseek-ai/dsh-mcp-client` row, so the loader never imports the package for that row. In its
smallest form the package contains `package.json`, `cordis.fragment.yml`, `locale/en.json`, and
`icon.svg` and nothing else handwritten: the manifest omits `main`, `types`, `dsh.client`, and the
`./client` export, lists only those four files plus the generated patch in `files`, and keeps the
usual `engines.dsh` and `dsh.bundle.patch`. The generated `cordis.patch.yml` is the only build
artifact.

The adapter capability remains available. A bundle may ship a Host module that contributes guidance
while the server itself is configured elsewhere, and a bundle that owns its server may combine the
two row shapes: the adapter row mounts the approved package and the guidance row mounts its own
module, and the rows stay independent. The setup ships no static adapter row; a profile adds its own
`@deepseek-ai/dsh-mcp-client` row when it needs a server.

The adapter's configuration is static and machine-independent: it names the executable and arguments,
not a project path. Project activation happens at runtime, and the shared MCP client instance serves
the whole profile, so switching the active project in one session changes it for the others. An
adapter that needs an external runtime documents it in its locale description and
[docs/install.md](install.md) instead of installing or vendoring it; the package must ship no
install-time script, and its configuration must keep the Harness bootable when the runtime is
unavailable.

To change the configuration or turn an adapter row off, override its row in the profile's own
`cordis.patch.yml`; a patch replaces the whole `config` object, so restate every field the row needs.
Disabling it takes only the row id:

```yaml
- id: dsh-studio-my-adapter
  disabled: true
```

Do not install the setup bundle and an individual plugin bundle for the same plugin at once: the same
row id would mount twice.

## Host-only behavior bundle

A Host-only bundle that changes runtime behavior rather than adding skills or UI needs the standard
package shape (`package.json`, a fragment row, `src/host/index.ts`, tests, locale, icon). Its `apply`
registers lifecycle listeners and keeps module scope free of side effects; it ships no Client half and
no prompt section. [`packages/plugin-loop-guard`](../packages/plugin-loop-guard) is the reference: it
observes `llm/stream` and `session/event`, delivers recovery through agent steering and cancellation,
and carries its documented defaults in the fragment row. Its behavior is documented in
[loop-guard.md](loop-guard.md).

## Telegram bridge

[`packages/plugin-telegram`](../packages/plugin-telegram) is a Host-only Telegram mesh bundle: one
private Telegram forum group with a topic per root session. It mirrors streamed assistant messages
and error notices, echoes each direct GUI prompt once as a quoted `You:` message, carries actionable
question and approval messages, and provides unified `/machines`, `/sessions`, the `/new` picker,
`/stop`, and `/inbox` across machines. Voice notes and files sent in a session topic become normal
user prompts (voice through the built-in speech service, files through DSH attachments), and the
agent can share GIFs, HTML, and other artifacts back with `telegram_send_file`. Assistant Markdown
is rendered as Telegram HTML with ordered splitting and a plain-text fallback. The setup bundle
enables `dsh-studio-telegram`; a profile patch
with the machine-local token, owner id, group id, and optional `instanceId` starts automatic LAN
mesh, while an enabled row without credentials only advertises itself as joinable. The configured
Hub scans the LAN for PCs with the enabled plugin and offers them to the owner as Telegram buttons.
Selected PCs receive the token, owner/chat ids and cluster roster encrypted, join through a learner
phase and joint consensus, and become Connectors, Raft voters and standby Hubs. One quorum-elected
leader with a fencing lease is the only Telegram consumer. Automatic mode uses token-derived TLS-PSK
and needs no certificates or OpenSSL; static certificate mode remains available with an explicit
`mesh` object and `install.ps1 -TelegramMeshBundle`. The group contains only the owner and the shared
bot. The former local bridge (`mesh: false`) was removed; a profile carrying that flag is inert
until the line is removed. The full security model, setup, quorum, failover, limits, and shared-token
`409` behavior are in [telegram.md](telegram.md).

| Bundle                                                       | Row                   | Setup default | Guide                      |
| ------------------------------------------------------------ | --------------------- | ------------- | -------------------------- |
| [`@dsh-studio/plugin-telegram`](../packages/plugin-telegram) | `dsh-studio-telegram` | enabled       | [telegram.md](telegram.md) |

| Key              | Default       | Meaning                                                                                                |
| ---------------- | ------------- | ------------------------------------------------------------------------------------------------------ |
| `enabled`        | omitted       | Optional mirror switch; omit it. The setup enables the row; an explicit `false` keeps the plugin inert |
| `token`          | —             | Bot token from @BotFather; never committed or logged                                                   |
| `ownerId`        | —             | Numeric Telegram user id of the only human member                                                      |
| `chatId`         | —             | Numeric private forum group id (negative)                                                              |
| `instanceId`     | computer name | Machine-local node name; automatic mesh derives it when omitted                                        |
| `pollTimeoutSec` | `30`          | `getUpdates` long-poll timeout, capped at 60                                                           |
| `debounceMs`     | `400`         | Reserved; currently unused — typed text is admitted immediately                                        |
| `maxTextChars`   | `3500`        | Per-part assistant-message/completion budget; longer text is split, capped at 4096                     |
| `approvalWaitMs` | `120000`      | Bounded approval wait before the fail-closed outcome                                                   |
| `questionTtlMs`  | `900000`      | How long an actionable question message stays answerable                                               |

## Answer pages

[`packages/plugin-answer-page`](../packages/plugin-answer-page) is the DSH adapter over the separately
installed native `answer-me-with-html` bundle. It shadows that bundled skill candidate at rank 550
(user and project skills at 500 still win), supplies this repository's DSH catalog description, and
appends the deployment policy to the installed upstream `SKILL.md`; its resource base points at the
installed upstream skill directory so `scripts/am.mjs` and the upstream references resolve. It ships
no upstream bytes, renderer, tool, or Client half, and lists no skill while the native bundle is
absent. The plugin also registers one short always-on system-prompt section
(`dsh-studio:answer-page`, order 140) that triggers a page for a diagram-shaped or explicitly requested
reply, deferring automatic Explore exclusions to the Explore context guidance. The section is bounded by a 150
estimated-token budget; the registered text measures 599 bytes (149.75 estimated tokens), checked by
the package budget test. `alwaysOn: false` keeps the installed skill and adapter and drops only the
section. The native bundle is commit-pinned in `dsh.json` and `install.ps1`, installed before the setup
bundle, and remains the sole owner of upstream code and licenses. Usage, policy, and attribution are
in [answer-pages.md](answer-pages.md).

## Refactoring method

[`packages/plugin-refactoring`](../packages/plugin-refactoring) is the on-demand-method shape: one
Host module registers the `refactoring` skill (bundled rank 600, model- and user-invocable) with
`assets/refactoring/` as the resource base, and the method body loads only when the skill is invoked.
It ships no always-on section, no tool, no Client half, and no configuration, so disabling the
`dsh-studio-refactoring` row removes it from the catalog and costs nothing per step.

The method is a cycle, not a single change: a read-only `audit-*` change records the project brief,
the baseline evidence, and a nine-factor ROI register; the user approves one path (gate 1); the
`refactor-*` change proves a green baseline, behavior oracles, a mutation proof, and a performance or
data baseline before the first production edit (gate 2); small green steps restructure the code; and
the change closes with an enforcement ratchet. A behavior change discovered mid-refactor is split into
its own red-test-first change, and a refactor change declares `skip_specs: true` unless a contract or
an enforceable rule actually changes — the spec-less support comes from the
[`plugin-exploratory-testing`](../packages/plugin-exploratory-testing) platform work, so this bundle
adds no platform edit and no fake delta. Evidence is the host project's own git, compiler, test, lint,
and dependency tools; no tool is installed without approval.

## Issue triage

[`packages/plugin-issue-triage`](../packages/plugin-issue-triage) reuses the on-demand-method shape:
one Host module registers the `issue-triage` skill (bundled rank 600, model- and user-invocable) with
`assets/issue-triage/` as the resource base, and the method body loads only when the skill is
invoked. It ships no always-on section, no tool, no Client half, and no configuration, so disabling
the `dsh-studio-issue-triage` row removes it from the catalog and costs nothing per step.

One run turns the open GitHub issues into one verdict each — `tracked`, `shipped`, `fixed`,
`duplicate`, `invalid`, `needs-info`, `deferred`, or `needs-change` — and every verdict carries the
command or the canonical issue number that proves it. Only duplicates and already-fixed issues close,
each with a comment; an `invalid` verdict waits for the owner's recorded answer. The valid
`needs-change` issues are clustered by the paths they touch and capped at three change drafts per
run, written under `.dsh/issue-triage/drafts/<name>/`; after the owner promotes a draft, the lead
invokes the packaged OpenSpec propose workflow and carries the draft into its artifacts, where the
independent spec review decides readiness before implementation. The lead makes every
GitHub write, marked `<!-- dsh-studio:change=<name> -->` and skipped on a rerun (a legacy
`<!-- dsh-setup:change=<name> -->` comment counts as the same marker); a subagent writes
only its own draft directory. The run needs an authenticated `gh` and the `openspec` CLI, and stops
with one line naming the remedy when either is missing. Acceptance evidence:
[issue-triage-acceptance.md](issue-triage-acceptance.md).

## GitHub CLI

[`packages/plugin-github-cli`](../packages/plugin-github-cli) is the Host-only GitHub CLI workflow
bundle. Its `dsh-studio-github-cli` row is enabled by default and registers three tools plus the
on-demand `github-cli` skill:

| Tool        | Purpose                                                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh_status` | Reports the selected executable (configured, managed, or PATH fallback), its version and source, managed freshness, managed/system copies, and a sanitized login projection. It stays callable when no executable is available. |
| `gh_help`   | Reads help from the installed executable for a command path without running that command. Results page by UTF-8 byte offset/limit and the cache is keyed by executable path/version and command.                                |
| `gh_run`    | Runs explicit argv without the `gh` name and without a shell. It enforces workspace-relative `cwd`, optional `hostname`/`repo` context, deadlines, bounded combined output, cancellation, and the write policy.                 |

The skill is the capability map: repositories, issues and labels, pull requests and reviews,
releases, Actions runs/workflows/artifacts/caches, projects, search, gists, organizations,
API/GraphQL, and eligible read-only administration. It teaches help-first flag discovery, JSON/jq,
pagination, repository targeting, PR review, Actions diagnosis, owner login, and recovery after an
uncertain write.

### Managed runtime and PATH

The managed copy comes from official `cli/cli` stable releases in the per-user cache
(`%LOCALAPPDATA%\dsh-studio\github-cli` on Windows, `~/Library/Caches/dsh-studio/github-cli` on
macOS, and `$XDG_CACHE_HOME/dsh-studio/github-cli` or `~/.cache/dsh-studio/github-cli` on Linux).
The plugin resolves the latest stable tag dynamically, verifies the exact archive checksum, bounds
download and unpacked sizes, extracts only `gh.exe`/`gh`, probes its version, and activates immutable
version directories with an atomic record, a cross-process lock, retained last-good/previous
versions, and deferred cleanup for locked Windows binaries. Interrupted staging never activates and
is discarded under the lock on the next update.

`pathMode: process` prepends the activated managed executable directory to the DSH process PATH
only while that instance owns it. Newly spawned DSH children, including existing direct-`gh`
consumers such as issue-triage, can therefore use the managed copy. Concurrent plugin instances share
ownership and disposal preserves unrelated PATH edits. The setup never edits user PATH or shell
startup files, never touches an existing system/package-manager `gh`, and gives no new environment
to already-running external terminals. `pathMode: none` leaves PATH alone.

An explicit `executable` override is probed and used instead of managed selection; an invalid
override fails clearly. Without it, selection prefers the verified managed runtime, then a probed
PATH copy (excluding the managed cache) as a reported fallback. With neither, `gh_status` returns
diagnostics and guidance while `gh_help`/`gh_run` fail clearly. “Current” means convergence to the
latest successfully verified stable release when network and storage permit; a fresh offline
machine with no copy cannot install.

### Login and credentials

The plugin reuses `gh`'s own configuration and OS credential store. DSH configuration, runtime
metadata, tool arguments, and results contain no credential copy. `gh_status` invokes fixed
read-only checks, prefers `auth status --no-refresh` when that executable supports it, and returns
only allowlisted fields: host, account login, active/valid/verification state, credential-source category,
plaintext-fallback warning, runtime selection, freshness, and diagnostics. It never forwards raw
auth output and distinguishes invalid credentials from network failure.

When the requested host is unauthenticated or invalid, status includes a correctly quoted
owner-terminal command, by default:

```text
<selected-gh> auth login --hostname github.com --web --git-protocol https
```

On Windows the returned command uses PowerShell call-operator syntax with a single-quoted
executable path (`& '<selected-gh>' auth login ...`).

The owner completes the browser/device flow and the agent rechecks `gh_status`. Login, logout,
account switching, and secret setting remain owner-operated. Existing account selection is
preserved; the plugin never enables insecure storage automatically.

### Execution, write policy, and limits

`gh_run` executes the fixed selected absolute executable with argv and no shell, closes stdin, turns
off prompts, paging, debug, and browser/editor forms, clears ambient GitHub token variables, and
does not expose an arbitrary environment map or approval flag. `gh_help` supplies the installed
version's command syntax; aliases and extension commands are not treated as built-ins. Credential
disclosure, authentication changes, `secret set`, token-bearing authorization headers, aliases and
extension install/exec paths are blocked in every policy; interactive browser/editor/selector forms
are refused with an owner-terminal instruction. Safe forms such as `secret list`, `ssh-key list`,
`variable list`, and explicit-body PR/issue creation remain available.
`gh_run` argv must start with the command rather than leading global flags; only a single `--help`,
`-h`, or `--version` is accepted without a command. Flags before the subcommand path is complete
(including nested groups) are also refused, so credential and write policy always apply.

| Field            | Default                   | Meaning                                                                                                                              |
| ---------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `autoInstall`    | `true`                    | Acquire a managed runtime when none is present                                                                                       |
| `autoUpdate`     | `true`                    | Refresh an existing managed runtime                                                                                                  |
| `refreshHours`   | `6`                       | Successful-check interval with jitter and bounded failure backoff                                                                    |
| `executable`     | unset                     | Probed explicit override; disables managed selection/update for the row                                                              |
| `cacheDir`       | platform-derived          | Machine-local cache override                                                                                                         |
| `pathMode`       | `process`                 | `process` prepends only later DSH children; `none` leaves PATH unchanged                                                             |
| `writePolicy`    | `allow` in setup defaults | `allow` runs verified built-ins; `ask` asks DSH approval for writes/unclassified; `deny` allows only conservatively classified reads |
| `timeoutMs`      | `120000`                  | Default per-call deadline; hard maximum `900000`                                                                                     |
| `maxOutputBytes` | `32768`                   | Default combined returned output; hard capture/return maximum `262144`                                                               |

The default `allow` supports dense GitHub work (the setup already grants shell access). Under
`ask`, the plugin returns a DSH pre-execute `ask` for mutations and unclassified operations and a
monotonic guard repeats hard exclusions and fails closed if verification did not run. DSH approval
may be answered by a human or machine; `never` and missing answerers fail closed. A human-only
confirmation cannot be guaranteed in approval-disabled sessions, and this wrapper is a safer
interface, not a security boundary against unrestricted shell access or malicious repository
content. Direct `gh` use through PATH does not acquire the wrapper's policy.

Execution resolves `ctx.sandboxPolicy` with the calling session and parent execution, then calls
`ctx.sandbox.confine`; if a confined policy has no usable provider the call is refused before
spawn. `danger-full-access` bypasses confinement and is reported as such. The executor enforces its
own deadline, captures a head prefix within one combined hard cap while draining excess output
without killing a command, reports observed/returned byte counts and per-stream truncation, and
reports timeout/cancellation with possible remote side effects; it never retries an uncertain
mutation. Raw output is not persisted by default.

### Lifecycle and deferred scope

Disposal unregisters the tools/listeners/guard/provider, cancels timers, downloads, and active
subprocesses through the lifecycle signal, clears help state, removes only this instance's PATH
contribution, and retains installed binaries and authentication. A Client settings page, private
in-app login UI, account-switch UI, persistent external-shell PATH or system-`gh` updates,
domain-specific wrappers, MCP composition, and automatic extension installation are deferred.
To disable the bundle, disable `dsh-studio-github-cli` in the profile patch.

## OneDev CLI

[`packages/plugin-onedev-cli`](../packages/plugin-onedev-cli) is a Host and Web Client OneDev CLI
workflow bundle. Its `dsh-studio-onedev-cli` row is enabled by default, provides a native Configure
page in Settings → Plugins → OneDev CLI, and registers three tools plus the on-demand `onedev-cli`
skill:

| Tool         | Purpose                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tod_status` | Reports the selected executable (configured, managed, or PATH fallback), its version and source, managed freshness, managed/system copies, and a sanitized authentication projection combining saved plugin settings with the tod config-file fallback. It stays callable when no executable is available and never returns tokens or raw config output. |
| `tod_help`   | Reads Cobra help from the installed executable for a command path using the `--help` flag form without running that command. Results page by UTF-8 byte offset/limit and the cache is keyed by executable path/version and command.                                                                                                                      |
| `tod_run`    | Runs explicit argv without the `tod` name and without a shell. It enforces workspace-relative `cwd`, deadlines, bounded combined output, cancellation, the write policy, and the tod-specific exclusions.                                                                                                                                                |

### Change requests and Session list

When the profile enables the official forge bundle, the plugin registers OneDev as a forge provider
for the host of the saved `serverUrl` origin. Pull requests on that server then render through the
native Change requests panel and Session-list indicator: title and number, open/draft/merged/closed
state, source and target branches, reviewer requests and verdicts, merge conflicts, current build
checks, changed-line counts, and the merge action when OneDev reports the pull request ready to
merge. A draft can be marked ready. Successful `tod_run` pull-request commands, direct `tod` shell
commands, `git push` branch discovery, and opening the Session panel bind pull requests to the
Session.

The provider reads the OneDev REST API with the DSH-stored access token and honors the saved
`trustCertsFile`. It supports both the newer pull-request diff endpoint and the older
patch-info/download path used by current OneDev servers. The host uses `serverUrl` saved in
**Settings → Plugins → OneDev CLI**; a server URL or token present only in `~/.config/tod/config`
still serves `tod` CLI calls but does not activate this provider. Statistics are cached by head
commit and target identity. Transient patch-read failures are retried on a later poll; only
successful counts and explicit over-cap results persist. A patch over the one-megabyte limit
displays `+0 −0` and reuses that result for the same head and target. Head-branch discovery pages
through up to ten pages of 100 OneDev results, stops on a short or repeated page, and deduplicates
matches by pull-request number.

The skill is the capability map: projects, issues, pull requests and reviews, code comments,
builds/logs/reports, local branch stacks, query descriptions, pagination, configuration onboarding,
and recovery after an uncertain write. It teaches help-first flag discovery and explicit project
targeting with `--project` or qualified references such as `PROJ-123`.

### Managed runtime and PATH

The managed copy comes from the official OneDev project at <https://code.onedev.io/onedev/tod>. The
plugin resolves the newest stable `vX.Y.Z` tag from the OneDev tag API
(`https://code.onedev.io/~api/repositories/1076/tags`), downloads the matching plain binary and
`.sha256` file from the official public site (`~sites/public/<platform>-<arch>/tod[.exe]`), verifies
the SHA-256 digest, bounds the download size, probes `tod version`, and activates immutable version
directories with an atomic record, a cross-process lock, retained last-good/previous versions,
leases for in-use versions, and deferred cleanup for locked Windows binaries. Interrupted staging
never activates. The per-user cache is `%LOCALAPPDATA%\dsh-studio\onedev-cli` on Windows,
`~/Library/Caches/dsh-studio/onedev-cli` on macOS, and `$XDG_CACHE_HOME/dsh-studio/onedev-cli` or
`~/.cache/dsh-studio/onedev-cli` elsewhere. The public site serves only the current binary, not
version-addressed downloads.

`pathMode: process` prepends the activated managed executable directory to the DSH process PATH
only while that instance owns it. Newly spawned DSH children can therefore use the managed copy.
Concurrent plugin instances share ownership and disposal preserves unrelated PATH edits. The setup
never edits user PATH or shell startup files, never touches an existing system/package-manager
`tod`, and gives no new environment to already-running external terminals. `pathMode: none` leaves
PATH alone.

An explicit `executable` override is probed and used instead of managed selection; an invalid
override fails clearly. Without it, selection prefers the verified managed runtime, then a probed
PATH copy (excluding the managed cache) as a reported fallback. With neither, `tod_status` returns
diagnostics and guidance while `tod_help`/`tod_run` fail clearly. “Current” means convergence to the
latest successfully verified stable tag when network and storage permit; a fresh offline machine
with no copy cannot install.

### Configuration and credentials

Owners configure the plugin in **Settings → Plugins → OneDev CLI**; the Configure page is
registered for both the setup and standalone row ids. The volatile row settings are `serverUrl`
and optional `trustCertsFile`. The password token field is always empty when the page loads:
leaving it blank preserves the saved token, while a nonempty value replaces it without trimming.
The token is stored in the DSH credentials record `dsh-studio-onedev-cli/access-token` as an
`api-key` record; the page reads only token presence and write availability through the
authenticated Host route `/plugins/dsh-studio-onedev-cli/token` and never receives the token back.
Clearing the server URL or trust-certs field unsets that override.

The shipped DSH local credentials provider writes records to plaintext
`~/.dsh/.credentials.yaml` with owner-only permissions; on Windows its mode check is skipped.
This is credential separation, not encryption at rest, and DSH ships no OS-keychain provider.
The token record is shared by plugin instances using the same credentials service and is never
copied into `~/.config/tod/config`, tool arguments, results, status, or diagnostics. A legacy
`accessToken` in row configuration is hidden, migrated into the credentials record when absent
(an existing record wins), and removed through the config editor only after the record is
established and the value is unchanged. If migration cannot complete, the legacy value remains a
fallback in profile settings.

For every child it creates, including version probes, managed candidate verification, status, help,
and `tod_run`, the plugin awaits the current DSH credentials record and removes inherited
`ONEDEV_SERVER_URL`, `ONEDEV_ACCESS_TOKEN`, and `ONEDEV_TRUST_CERTS_FILE` (any `ONEDEV_*` name,
case-insensitively) and pins `XDG_CONFIG_HOME` to the owner's `<home>/.config`, because `tod`
normally prefers `$XDG_CONFIG_HOME/tod/config`. Only nonblank resolved settings add the
corresponding `ONEDEV_*` override; absent fields leave that variable unset so the conventional
`~/.config/tod/config` value is used. Saved and stored values therefore apply to later calls
without restarting the plugin and take precedence over terminal `tod config set` for the same
field; replace an invalid stored token in native settings. A credentials read failure is not
record absence and fails the operation with a sanitized message instead of selecting another
token. The Host environment is not changed globally, and an existing config in another XDG
location is neither read nor migrated.

`tod_status` runs fixed read-only checks: the selected executable's `config get` output (upstream
masks the token; the plugin parses only allowlisted server URL, token-present, trust-certs-present,
and config-path fields and never returns the masked value) combined with resolved credentials and
row settings, then `get-login-name` when an effective server and token are present. The projection
returns only runtime selection/freshness, a normalized http(s) server origin, login name when
verified, config path, token/trust-certs booleans, a credential-storage category, and a fixed
diagnostic message. `credentialStorage` is `dsh-credentials` when the DSH record token is
effective, `plugin-settings` for a legacy row token, `tod-config` when no explicit token applies
but fixed diagnostics establish a fallback token, and `none` otherwise. If fallback diagnostics
fail while only an explicit token is known, or effective settings, token value, or token source
change between the configuration and login checks, status reports `unknown` instead of a mixed
verified result. It distinguishes missing configuration, invalid credentials (for example HTTP
401), network failure, unknown failures, and an unavailable runtime, and never forwards raw tod
stdout/stderr or authentication transcripts. The plugin redacts the effective token from child
output, errors, returned tool data, status, and diagnostics. A terminal `tod` fallback stores its
token as plaintext in the config file (mode 0600 where supported), distinct from the plaintext DSH
credentials file and legacy profile settings.

Native settings are the primary onboarding path. When configuration is missing or invalid, status
retains `loginRequired` and includes an owner-terminal fallback command built from the selected
executable and the same config selection: on POSIX systems
`env XDG_CONFIG_HOME="$HOME/.config" '<tod>' config set`, and on Windows a PowerShell block that
saves, sets, and restores `XDG_CONFIG_HOME` around `& '<tod>' config set`. The owner completes the
interactive prompts (`server-url`, `access-token`, optional `trust-certs-file`); upstream's token
prompt uses visible input. Terminal configuration updates only the fallback file and cannot
override a saved, legacy, or DSH-record token. The plugin never runs configuration, never asks for
a token in chat, and does not create another credential store. `config set`, `config get`, and
`config path` stay owner-operated through the runner.

### Execution, write policy, and limits

`tod_run` executes the fixed selected absolute executable with argv and no shell, closes stdin,
clears ambient OneDev overrides, pins the config location, disables Git prompts/pagers/editors for
local tod operations, and does not expose an arbitrary environment map, executable, server, token,
or approval flag. `tod_help` supplies the installed version's syntax using `--help`; it never
invokes the config-validating `tod help <command>` form. The root command inventory comes from
Cobra's `Available Commands:` sections; aliases, hidden commands, and commands absent from
installed help are not treated as built-ins.

The entire `config` family is blocked in every policy. All `tod download` commands are also
blocked: upstream attaches the configured access token to the resource URL and follows redirects,
so downloads remain owner-terminal operations. Unknown top-level commands are refused as
unverified; argv must start with a command rather than leading global flags (only a single root
`--help` or `-h` is accepted), and flags before the subcommand path is complete are refused so
credential and write classification applies. Reviewed canonical tod paths are classified as reads
(list/get/diagnostics, stack list/view, and `get-unit-test-report` in both forms, which prints
report or artifact bytes to stdout) or writes (creates, edits, comments, reviews, merges,
checkouts, build run/cancel, `build check-spec`, stack mutations, code-comment replies/resolution).
Unknown subcommands or flag shapes are never reads; aliases from source (`show`, `restack`,
`request-for-changes`) and commands documented only on upstream main are not registry entries and
remain unknown.

| Field            | Default                   | Meaning                                                                                                                              |
| ---------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `autoInstall`    | `true`                    | Acquire a managed runtime when none is present                                                                                       |
| `autoUpdate`     | `true`                    | Refresh an existing managed runtime                                                                                                  |
| `refreshHours`   | `6`                       | Successful-check interval with jitter and bounded failure backoff                                                                    |
| `executable`     | unset                     | Probed explicit override; disables managed selection/update for the row                                                              |
| `cacheDir`       | platform-derived          | Machine-local cache override                                                                                                         |
| `pathMode`       | `process`                 | `process` prepends only later DSH children; `none` leaves PATH unchanged                                                             |
| `writePolicy`    | `allow` in setup defaults | `allow` runs verified built-ins; `ask` asks DSH approval for writes/unclassified; `deny` allows only conservatively classified reads |
| `timeoutMs`      | `120000`                  | Default per-call deadline; hard maximum `900000`                                                                                     |
| `maxOutputBytes` | `32768`                   | Default combined returned output; hard capture/return maximum `262144`                                                               |
| `serverUrl`      | unset                     | Volatile saved http(s) origin; blank falls back to the tod config file                                                               |
| `accessToken`    | unset                     | Hidden legacy migration fallback; new tokens are stored in the DSH credentials record                                                |
| `trustCertsFile` | unset                     | Volatile Host-local PEM path; blank falls back to the tod config file                                                                |

The default `allow` supports dense OneDev work (the setup already grants shell access). Under
`ask`, the plugin returns a DSH pre-execute `ask` for mutations and unclassified operations and a
monotonic guard repeats hard exclusions and fails closed if verification did not run. DSH approval
may be answered by a human or machine; `never` and missing answerers fail closed. A human-only
confirmation cannot be guaranteed in approval-disabled sessions, and this wrapper is a safer
interface, not a security boundary against unrestricted shell access, direct `tod` calls, or
malicious repository content.

Execution resolves `ctx.sandboxPolicy` with the calling session and parent execution, then calls
`ctx.sandbox.confine`; if a confined policy has no usable provider the call is refused before
spawn. `danger-full-access` bypasses confinement and is reported as such. The executor enforces its
own deadline, captures a head prefix within one combined hard cap while draining excess output
without killing a command, reports observed/returned byte counts and per-stream truncation, and
reports timeout/cancellation with possible remote or local side effects; it never retries an
uncertain mutation. Raw output is not persisted by default. Text that looks like binary or a
truncated JSON prefix is returned as bounded text, not a parsed or lossless artifact.

### Lifecycle and limitations

Disposal unregisters the tools/listeners/guard/provider, cancels timers, downloads, and active
subprocesses through the lifecycle signal, clears help state, releases leases and locks, removes
only this instance's PATH contribution, and retains installed binaries and the owner's
configuration. Token retrieval or deletion controls, extra account or server switching, persistent
external-shell PATH, system-`tod` updates, and MCP composition are out of scope. The public site is
mutable and unversioned: checksums come from the same origin and are transfer-consistency checks,
not independent signatures, and a previously retained version cannot be re-downloaded once
upstream replaces it. A working tod also requires a compatible OneDev server (tod 4.6.1 reports a
minimum of 17.2.9+). Direct `tod` use through PATH does not inherit the runner's policy, environment
clearing, or config pinning. To disable the bundle, disable `dsh-studio-onedev-cli` in the profile
patch. Change-request integration covers the panel and Session-list summary; review threads,
discussion activity, viewer lists, auto-merge, branch updates, check reruns, and reviewer search are
not provided. Pull-request diff statistics are omitted as `+0 −0` when the patch exceeds the
provider's one-megabyte statistics limit; that over-cap result is reused for the same head and
target, while transient patch-read failures are retried on later polls.

## Session retrospective

[`packages/plugin-session-retro`](../packages/plugin-session-retro) is the opt-in session
retrospective. Its Host module registers the `session-retro` skill (bundled rank 600, model- and
user-invocable) and two tools, `session_retro_evidence` and the bundled `session_retro_publish`
publisher, all with `assets/session-retro/` as the resource base. The setup ships the
`dsh-studio-session-retro` row **disabled**; enabling it makes the skill and tools available and
starts no scan, timer, or GitHub call. Disabling it again removes them and costs nothing per step.

**Activation and prerequisites.** Set `disabled: false` on the `dsh-studio-session-retro` row in the
profile's `cordis.patch.yml`, then start a fresh session. The run needs an authenticated `gh`
(`gh auth status`), the `openspec` CLI with a root in the checkout (`openspec list --json` returns a
`root` object), and the three labels `retro`, `retro:repeat`, and `retro:hot`. Create each missing
label once with `gh label create <name> --description "Session retrospective"`. The
`session_retro_publish(action: "preflight")` call checks all of these and prints one remedy
without writing anything to GitHub. App-authored access reads the machine-local
`.dsh/session-retro/config.json`: `app.appId`, `app.installationId`, optional `app.privateKeySecret`
(default `dsh-studio-session-retro/github-app`) and optional `retro.cap` (default 3, effective
ceiling 3).

**The scheduled run.** The setup installs no timer. The owner creates one weekly Harness task that
starts a fresh session in this repository and invokes the skill; machine-local settings such as the
app identity and `retro.cap` live in `.dsh/session-retro/config.json`. The first run covers retained eligible
history; every later run covers `[previous cutoff, run time - 24 hours)`. A session is eligible only
after 24 hours without activity, and a run that failed or was interrupted reuses its pending window
instead of moving the cutoff. The tools read evidence from the owner's main checkout and keep
progress in the main checkout's `.dsh/session-retro` even when the run itself happens in another
checkout.

**Evidence and publication.** The skill calls `session_retro_evidence` once with the frozen window
and the processed positions. The Host returns one digest bounded at 32 KiB: explicit coverage per
source, bounded direct-owner excerpts, tool-error summaries, checkpoints, and change context. It
never returns a transcript. One synthesis then reads the canonical inventory
(`session_retro_publish(action: "inventory")`, every open and closed issue with comments) and the
active changes from `openspec list --json`, matches by hidden key and by meaning, and proposes at most
three new issues. Recurrences resolve first: the second distinct window adds `retro:repeat`, the third
adds `retro:hot`, and one comment per issue and window carries
`<!-- dsh-studio:retro-window=<window> -->`. A closed issue that recurs is reopened with that comment.

**Publication gate and recovery.** Every public write goes through the bundled publisher tool, which
ships inside the bundle so no checkout needs a copied script:
`session_retro_publish(action: "publish", plan: …)`. It re-runs preflight,
re-reads the whole inventory and active changes before any create, validates the exact outgoing
title, body, hidden markers, and comments with the repository's path and credential scanners plus
session-identifier, quote, traversal, untracked-path, and foreign-project rules, then applies one
change at a time. Each write is read back and compared with the approved content; only then is the
window recorded as successful. The private state under `.dsh/session-retro/` holds the cutoffs, the
pending window, processed event positions, and quiet-window state; it holds no candidate text, and
the tool deletes the plan file after success.

Recovery is a rerun with the same plan: the issue markers make a lost create response, a comment
posted before its labels, and a label or state update before its comment reconcilable without a
duplicate. The last accepted plan stays separate from a new submission, so a failed token mint or a
rejected addition never destroys recovery evidence; a first rejected submission is removed so a
corrected plan can publish. Positions written before any saved plan are tied to the collection that
examined the events: a repeat collection that loses them drops their positions and marks the window
incomplete. A publisher lock means another invocation is live; wait, or after confirming no
publisher is running remove the file the diagnostic names and retry. If the private progress is
lost, GitHub retains the backlog and occurrence history; rebuild coverage from the retained corpus
before closing anything.

**Quiet windows and the cap.** After four consecutive fully observed windows without recurrence the
run closes the open `retro` issue with one `retro:one-off` comment. An interrupted run, a coverage
gap, or an incomplete window does not count; an empty but complete window does. At most
three new issues are created per window, including retries, and overflow or withheld candidates are reported
only in the private run report; the configured `retro.cap` is frozen into the pending window at
preflight and applies through its retries. The only public write scope is retro issues and their
comments, labels, and open/closed state in the repository reported by
`gh repo view --json nameWithOwner` in the main checkout.

**How to stop.** Delete or disable the owner-created weekly Harness task, and set the row back to
`disabled: true`. Existing issues keep their evidence and history.

Coverage lives in [`packages/plugin-session-retro/test`](../packages/plugin-session-retro/test): the
window and digest against a fake session-query service, the skill text, and the publication plan
against an in-memory `gh` stub (pagination, comment-only and closed matches, `Fixes` versus `Refs`,
the create cap, recurrence labels, quiet closes, replay, a lost create response, and an
interrupted write).

## Goal Loop

[`packages/plugin-goal-loop`](../packages/plugin-goal-loop) is the only shipped goal plugin. It
wraps the stock `goal-round-driver`, Goal Service, `/goal`, and goal tools; it does not send rounds
or store durable state. The native driver owns prompts, round accounting, inbox admission, revision
fences, and teardown.

The guard adds two behaviours. After a technical stop or Host restart it re-arms an unfinished goal
with exponential backoff from 5 seconds to one hour, forever. It also sends every model
`update_goal blocked` call and every eighth completed goal round to a fresh read-only
`goal-validator` child on the `spawn` provider. The validator decides whether stopping is genuinely
required by owner-only knowledge/action. An invalid stop is rejected with the validator's concrete
continuation plan; a periodic audit injects that plan as a non-human notice, then immediately re-arms
the native driver, which yields to the queued corrective turn. A valid stop becomes native blocked
with code `validated-stop` and waits for the owner's next message or `/goal resume`. Validator
unavailability never authorizes a stop; a periodic audit stays disarmed and retries without model
rounds. There is no heuristic progress detector or signature cache. See [docs/autonomy.md](autonomy.md).

Only the prompt and validation preset remain: `preset-goal-validator` is read-only and additionally
restricted to `read`, `grep`, `glob`. The optional Loop Guard hook still reads the compatibility
service name `goalController`; no old goal package, evaluator preset, reviewer preset,
`work_checkpoint` tool, or legacy state directory is mounted.

## Session coordinator

[`packages/plugin-coordinator`](../packages/plugin-coordinator) is a Host and Client bundle mounted as
row `dsh-studio-coordinator`. It gives live root Sessions that share one workspace a common place to
settle a coordination question, without asking the user to arbitrate. Everything is local to one Host
process: Desktop and a separately running web daemon each coordinate only the Sessions they can see.

**Escalation.** A live root calls the `coordinator` tool with `action: "escalate"`, the question, and
an optional disputed resource, then keeps working; the tool result names the coordinator Session and
the topic and the outcome arrives later as a coordination notice. The plugin resolves the workspace
from the caller's working directory and counts only other parentless root Sessions in that workspace
and Host whose agent is `running` at selection time. The caller, current and retired coordinator
managers, and subagents are excluded; pinning has no effect on eligibility. When no other root is
running, escalation returns exactly `{"text":"no peers"}` before manager selection: it creates or
resumes no coordinator, records no topic or claim, sends no notice, and wakes nobody. A subagent, or
any caller whose root is not itself, is declined with a pointer to its root. Sessions in another
workspace or another Host never count as peers, produce a notice, or share recorded holders. The plugin
records the asker and every selected peer exactly once as participants, and reports `escalated` and
sends opening notices only after the coordinator accepts the question. Opening notices are transient:
each is injected only into a selected peer still running in the workspace at dispatch; an idle peer
or one that changed workspace is skipped without a pending notice or wake-up and remains a
participant.

**Lifecycle.** The first eligible escalation creates one ordinary, parentless root Session with
`ctx.agents.create`, titled `Coordinator · <workspace> · #N`, pins it, and records it as the current
manager. Later escalations reuse a live manager or resume it with `ctx.agents.resume` only while its
live agent remains in the topic's workspace and Host. A manager the user archived is excluded and a
successor with the next number takes over. Manager selection is serialized per workspace, so two
simultaneous first escalations settle on one coordinator. The plugin checks the coordinator's live
workspace at reuse, at dispatch immediately before sending the question, and on recovery. If the
manager has moved, it receives neither `inject` nor `followup` and no live board context: the plugin
completes prior topics from their saved decisions first, closes overdue undecided prior topics as
`timeout` and the rest as `unavailable`, retires the moved manager, and seeks an eligible successor in
the original workspace. The new topic keeps its original ID, question, participants, and claim; an
accepting successor receives that same open topic without a second question record, or the topic
closes once as `unavailable` with no opening notices when no successor can be selected.

A quiet point is zero open topics. When a manager reaches the quiet pressure, turn, or idle threshold,
or when none of its coordinated roots is live (generation turnover), quiet turnover waits for the
board to close its open topics and happens lazily on the next eligible escalation. An empty workspace
keeps its idle manager instead of creating pinned successor sessions on a timer. The hard pressure
threshold rotates immediately, including with topics open; the consecutive-failure threshold retires
a manager whose failed turn has already settled its topics, and the next escalation selects its
successor. The successor is a fresh pinned root with the next number that reads the durable board,
including open topics, decisions, and recorded holders; the predecessor's transcript is not copied.
Retirement leaves the predecessor readable, does not
archive it, and a retired manager can no longer publish an outcome. Every live board read by an agent
or tool, including dynamic system context, handover, and `decide` results, requires the recipient to
be the workspace's current manager with a live agent in that workspace on the same Host. A moved or
retired manager loses live board data even if it returns to the workspace, while its earlier chat
history stays intact and readable. An unauthorized `decide` call receives a generic refusal without
topic or decision details and changes nothing; a decision already processed before a quiet rotation
returns a neutral confirmation without board data.

**Autonomous decisions.** The coordinator's scoped prompt carries the board on every model step and
tells it to decide and publish without asking the user. The board lists the ten oldest open topics
first, with each question bounded to 1,200 characters. Its scoped `tools.guard` denies
`ask_user_question` for that agent only. Only the escalating root becomes a claimant; the current
protocol has no separate position or claim call for another participant. The coordinator publishes with
`action: "decide"`, the `topicId`, an optional `holder`, and a short `outcome`; the plugin records the
decision, records the holder, closes the topic, and only then notifies the participating roots.
Outcomes are injected into running participants; only an idle asker may be woken by `followup`. An
outcome for any other idle participant stays durably pending without `deliveredAt` or a wake-up until
that root is running again. The same role and activity rules apply to decisions, fallback outcomes,
immediate delivery, periodic evaluation, agent adoption, Host recovery, and previously persisted
topics. Notice IDs remain `coordinator-outcome:<topicId>:<sessionId>`; receipt checks search both the
Session log and the accessible `inbox.nextStep` / `inbox.nextTurn` queues, so a notice already queued
in an inbox has its missing delivery marker repaired without a second send. Rejected sends remain
pending and retryable. A message the user types into the coordinator's own chat is an ordinary user
message and an external constraint; the coordinator continues without requesting a reply. A late or
repeated decision cannot replace a recorded outcome.

**Authority.** Decisions and recorded holders are advisory. A holder remains recorded until a later
decision changes it, but the plugin does not lock files, block another root from acting, or verify that
a root obeys. A coordination decision never authorizes a destructive action: approval stays with the
acting Session's ordinary approval path, and the outcome notice says so.

**Fallback.** At 30 minutes unanswered, or as soon as the manager is unavailable (it cannot resume or
has left the workspace), a coordinator turn fails, or the coordinator rejects question delivery, the
plugin settles the topic itself without waiting for the user. Rejection by either an idle
coordinator's `followup` or a running coordinator's `inject` settles the recorded new topic once as
`failure`, sends no opening notices, and returns unavailability with the topic ID and no coordinator
ID. A first escalation whose coordinator cannot be created still records the question and settles it
unavailable, so the asker learns the outcome instead of losing it; a storage write error is not
manager unavailability and fails the call instead. The current holder keeps the resource or the
resource stays unassigned on a tie, write scope cannot expand, the reason is recorded once, and the
affected roots receive the same notice the coordinator would have sent subject to the role and
activity rules above; a late answer is refused. An unanswered topic uses its original opening time, so a
Host restart applies an already-due deadline. If publication is interrupted before the question reaches
the coordinator, periodic evaluation restores the missing records and sends the question with the
stable identity `coordinator-question:<topicId>:<managerSessionId>`. A receipt already in the Session
log or inbox is not sent again, including a question accepted by an earlier version with a random ID
whose coordinator summary names that topic. An unaccepted send is retried until the deadline. The board lives in a per-Host storage domain
(`dsh_studio_coordinator_<profile>_<digest>`, a storage unit name stable across that Host's
restarts) with manager, topic, message, decision, and claim records; a restart reconstructs it
before the first selection or deadline evaluation, and a Host with another profile sharing the same
Harness home never sees it. A board left by a previous build is adopted only when it records this
profile as its owner; without that record its ownership is unknown, so no profile moves or clears
it, and an interrupted adoption is finished from its persisted marker before any topic is
processed.

**Sidebar mark.** An idle current coordinator's row shows one 14 px users-outline icon in the shell's
existing 16 px leading cell, in `var(--dsw-alias-label-tertiary)`, with the accessible name and tooltip
`Coordinator session`. The mark has no background, badge, or title prefix; the shell's stock running
spinner replaces the whole leading seat while the Session works, and an ordinary Session with a
similar title keeps its own state dot. The Client learns the identity by batching row Session IDs to the
read route `/api/coordinator/sessions` in batches of at most 100 and matching the returned IDs, never
by parsing titles.

**Configuration.** The setup row ships `quietPressurePercent: 60`, `immediatePressurePercent: 85`,
`quietTurns: 40`, `idleMinutes: 120`, `consecutiveFailures: 2`, and `answerMinutes: 30`. These are the
owner defaults in `packages/setup/defaults.yml`; a profile patch replaces the whole object, so it must
restate every value it wants to keep. Disabling the row restores stock behavior and keeps existing
coordinator chats and board records readable.

## Session notifications

Session attention comes from the pinned upstream [`dsh-notify-me`](https://github.com/chromoany/dsh-notify-me)
bundle (MIT, by chromoany), installed by default from `dsh.json` → `installBundles.git`. It signals a
finished turn and a waiting approval, plan review, or question through native system notifications, a
sound, and a title marker on the Web GUI and Desktop; on Windows Desktop an approval can be answered
from the toast. Its settings live under **Settings → Notifications**. The optional external push and
host-side fallback stay off by default. See [install](install.md#pinned-third-party-bundles).

The former in-repo `@dsh-studio/plugin-notifications` bundle and its `dsh-studio-notifications` row
are removed. A profile patch entry on that row is inert; a profile that selected the standalone bundle
removes it with `dsh plugin --profile <name> remove @dsh-studio/plugin-notifications`.

## Observability view

[`packages/plugin-observability`](../packages/plugin-observability) adds an **Observability** tab
beside Chat and Trajectory. It answers two kinds of question from the session event logs DSH already
writes: whether a rule fired and a plugin still works, and whether the **work itself** improved quality,
token cost, speed, or autonomy. It adds no telemetry pipeline, no second log, and no file of its own.
The Host reads through `ctx.sessionQuery`, aggregates in memory, and serves
`GET /plugins/dsh-studio-observability/report?range=<range>&session=<id>` to the Client. A bounded
in-memory cache keyed by session id plus event count and newest event time makes a repeated request
cheap, including the baseline read; a 10-second report cache per range answers a repeated view switch
without recomputing, and the Client keeps the last report for 30 seconds to paint before the fresh one
arrives. The baseline and hypothesis windows are read in parallel, and sessions are opened eight at a
time. A plain view request skips the hypothesis windows (they may span the whole week); the Hypotheses
tab asks for them with `&hypotheses=1` and states that it is reading the comparison windows while the
rest of the view is already usable. Nothing survives a Host restart.

**Primary view.** The tab opens on **Plugins**: one row per configured plugin, joined to the installed
`@dsh-studio/plugin-*` set the Host can enumerate (best effort through the optional profile service;
when that list is unavailable the view says so and lists configured rows only, without inferring that
plugins are absent). A row carries its status word (`error`, `active`, `silent`, `not loaded`, `not
instrumented`, `not installed`), observed tool calls, owned errors, error rate, last error, and last
activity. Error status means an unrecovered failure; a recovered-only window stays `active` even
though the total error count stays in the column and the detail. The first configured signal row whose
predicate names the failed tool and argument owns a failure, so overlapping rows never double-count; a
failure no row owns is listed as not owned by a plugin. A plugin whose only mapping is a guidance row
shows its readiness and no activity counts, and an installed plugin with no row reads `not
instrumented`, never healthy. The table expands in place: exception groups per plugin, each opening the
newest occurrence with its message, context, arguments excerpt, actions, and recorded trace. **Errors**
is one tab away: the same groups as a newest-first master list (owner, events, sessions, last seen)
with a detail panel, filters by plugin, scope, and text, and a turn-cuts filter. Dashboard (the former
Overview), Episodes (the former Tasks), and Hypotheses stay behind the **More** menu.

**Failure detail is bounded and redacted.** The Host extracts the failed result's joined text and the
failed call's arguments during record extraction, masks token/secret/password/key/credential/
authorization/cookie values plus bearer and common key-prefix tokens, and bounds the message to 2,000
characters and the arguments excerpt to 1,500 before either enters the report; `work_checkpoint`
arguments never contribute an excerpt. The detail shows the newest message, session, turn, step, tool,
call, duration, recovery state, and at most eight recorded events around the failure, taken from the
failure's own session only; the trace never repeats message text. No JavaScript stack is recorded and
the view says so, with Trajectory as the path to the full call. The copy action uses the same redacted
values. Redaction is heuristic and the session log remains the source of truth.

**Ranges.** `session` is the open session and its descendant sessions, drawn as a time-based timeline;
`day`, `week`, and `month` are 24 hourly, 7 daily, and 30 daily buckets; `all` covers every session in
scope, uses 30 equal buckets for the legacy charts, and has no previous-window baseline. Wider ranges
cover every session in the open session's workspace whose events fall in the window, subagent children
included, and a seed's copied prefix is skipped at `inheritedEventCount`, so an event counts once. When
a child overlaps a window without its parent, the parent chain is read too, so the human message that
started the episode is available.

**Task episodes are the unit.** An episode starts at a `user/message` whose source kind is `user` and
keeps machine messages and tool activity inside it. It ends before the next human message, at session
end, or after the configured idle gap (default 30 minutes); activity after the gap stays outside every
episode until the next human message. Events before the first human message are preamble. A session may
hold several episodes (`sessionId#index`, index by start time) and a session without a human message
contributes none. A child session never becomes a top-level episode: it is joined to the parent episode
its time overlaps most, its tokens and tools are counted there once, and a child whose parent chain
leaves the corpus or whose time overlaps no episode is reported as unlinked rather than dropped.

**Window accounting.** Episodes are reconstructed from complete session records before filtering. An
episode joins the cohort of the window that contains its start, exactly once; its tokens, steps, and
active intervals are attributed by event time, so a spanning episode is split at the boundary and
adjacent windows reconcile. Cohort outcomes are observed at the window end, and a baseline never sees a
completion after its cutoff. Per-episode cost is measured through the cutoff by default and labelled
(`through cutoff`; the session range has no cutoff and reads `full episode`). The Tasks detail also
shows the full-episode cost, labelled.

**Token metrics.** Every assistant message's recorded usage contributes input, output, cache read,
cache write, and total tokens. Context load is input plus cache read; context per step is the mean of
context load across the window's assistant messages; the cache hit ratio is cache read over input plus
cache read and is absent when both are zero. A message without usage contributes zero and lowers the
stated coverage instead of being estimated: the view reports step coverage and message coverage
separately and never calls them complete when either is partial. Cache reads dominate token totals, so
the view shows context per step and the cache mix beside the totals and prefers p50/p90 over a mean.

**Quality, speed, and autonomy.** The outcome map is `completed` for a completed final turn end,
`failed` for a turn failure or a tool failure no completed turn recovered (an unrecovered failure
outranks the closer), `cut` for `aborted`/`max-tokens`/`interrupted`, `blocked` for `blocked`, `other`
for an unmapped terminal kind, and `open` when no final turn end was recorded — including a later turn
that started without an end. A completed checkpoint with a non-empty verified list marks the episode
verified; `continue` is not a close, and the lists' text never reaches the report. Active time is the
union of step and tool intervals clipped to the episode, so a tool inside a step counts once, idle gaps
are excluded, and commands are not intervals; wall-clock span is never used. Autonomy reports steps per
human message, machine injections per human message, episodes per session, goals, completed goals,
rounds, and human messages per completed goal, following each goal by its opaque id from create to
complete; a human-message-per-episode count is not reported because the episode definition makes it
constant.

**Checkpoint plan metrics.** The checkpoint extraction keeps only the plan's metadata: the lane
count, the blocked-lane count, the computed parallel flag (any runnable non-lead lane outside a
`resource:` group), the bottleneck action and age, and whether the remedy was matched before the next
checkpoint. The report derives four counters
from it: parallel share (checkpoints whose plan computes parallel work over the window's
checkpoints), blocked-lane rate (blocked lanes over all lanes), remedy resolution (resolved
`continue` checkpoints over `continue` checkpoints; evidence completed after the window cutoff is
not counted), and dispatch per checkpoint (successful worker
starts between the previous checkpoint and that one, or the turn start for the first). A zero
denominator leaves its share absent, and a window with no checkpoint reports no plan instead of
`0/0`. Only counts and shares reach the report; lane ids, owners, scopes, targets, and arguments
never do, and no new log is written. The plugin gate matches a worker start tagged with the
checkpoint id; this metric counts any successful worker start in the window.

**Subagent work.** A child session's tokens, tools, and active intervals belong to the parent episode
and are observed at the window cutoff: a child that starts after the cutoff is not counted, and a child
whose failure lies after the cutoff still reads open. The report carries delegate calls, episodes with a
child, parallel width, parent wait between a delegate call and its result, child tokens, child
outcomes, and the unlinked count.

**Process timeline.** A worker is a joined child session of an episode: its activation is its first own
record, its end is its last, and its span is clipped to the window. One time axis draws the number of
workers active over time, a decomposition marker where an episode's first worker activates while no
worker is already running (carrying the episode id and that episode's worker count), and a reflection
marker for every `work_checkpoint` call whose outcome word parsed (its time, episode id, outcome word,
and the steps since the previous reflection or the episode start). A malformed checkpoint call is not a
reflection: it never becomes a marker, does not reset the cadence, and does not count toward coverage,
though it remains in the raw checkpoint count. The step-rate strip below the axis counts recorded
`step/start` events per bucket: the range's own buckets for day, week, and month, and 24 equal parts of
the session timeline for the session range. Everything carried is a time, count, id, or outcome word;
message text, tool arguments, goal objectives, and checkpoint list text never enter the report. The
summary reports workers (distinct joined child sessions), episodes with a worker, worker activations,
maximum concurrency, time from episode start to the first worker (p50/p90), steps between reflections
(p50/p90), reflections per episode, and reflection coverage. An empty window reports zero workers and
states that no decomposition was observed; that is absence of evidence, not compliance.

**Intervention comparison.** The plugin accepts one optional `interventionAt` ISO date. When set, the
timeline splits the window's episodes by start at that instant, reports both summaries with their
episode counts, prints the date it used, and labels the comparison an association, not proof; below
`minEpisodes` on either side it reads insufficient data instead of an improvement. Without the date it
compares against the report's baseline — the previous equal window, or the previous completed session
for the session range — and names that baseline, or carries no comparison when there is none. The date
is configuration data, not a logged configuration history, and the panel states that it is the reader's
declared marker. The process view does not read prompts or skill text, decide whether the model chose to
decompose, or store an experiment registry.

**Scorecards.** Every signal row may declare a business `goal` and an `eligible` predicate list (signal
rows only). The scorecard shows eligible episodes, the share of them where the row fired (activation),
the error rate, and an outcome comparison between the treated cohort (fired and eligible) and the
control (eligible and not fired), matched by tool-call size bin and week; a size bin that cannot be
matched within one week is compared across weeks and the report says the week was relaxed. A fired
episode outside the eligibility predicate is shown separately and never enters activation. Below the
configured minimum episodes per side the comparison reads insufficient data, and every comparison is
labelled association, not proof, with its sample size.

**Comparisons and hypotheses.** Day, week, and month compare against the previous equal window; the
session range compares against the previous completed session in the same workspace, or reports no
baseline. Hypotheses are inert configuration: a metric id from a fixed catalog
(`verified-completion-rate`, `tokens-per-episode`, `context-tokens-per-step`,
`active-minutes-per-episode`, `steps-per-human-message`, `human-messages-per-completed-goal`,
`delegate-rate`, `checkpoint-coverage`, `failure-rate`, `parallel-share`, `remedy-resolution`), a
direction, a non-negative threshold, a window, an optional minimum sample count (default 20), and an
optional guardrail metric. A hypothesis is `collecting` below its minimum, `supported` when the
movement reaches the threshold and the guardrail does not worsen, `refuted` when the metric moves
opposite beyond the threshold, and `inconclusive` otherwise; unknown metric ids and fields are
rejected by name, descriptions are rendered as data, and no result claims causation. An example
over the plan metrics:

```yaml
- metric: parallel-share
  direction: increase
  threshold: 0.1
  window: week
  guardrail: failure-rate
```

**Attention findings.** The view derives findings from the metadata rather than waiting to be read.
The first rule is the serial long run: an episode with at least 40 steps or 20 active minutes whose
joined children never overlapped (parallel width at most one) becomes one finding naming the episode,
its steps, active minutes, and width, with a next action to name two to four independent streams and
their files or record why the work must stay serial. A long run with overlapping children is not
flagged and an empty window produces no finding. Findings are heuristics over counts and times, never
proof, and carry no message text. Further process rules (blocking waits, human corrections, untested
edits) are deliberately out of scope until this one is exercised.

**Views.** The tab opens on **Plugins**; **Errors** is one tab away; `Dashboard` (the former
Overview), `Episodes` (the former Tasks), and `Hypotheses` sit behind a **More** menu. The primary tabs
render the plugin health table with its in-place expansion and the grouped-exception inbox described
above. The Dashboard shows the data-sufficiency verdict, the attention findings, four outcome tiles
(quality, cost, speed, autonomy) with their sample size and p50/p90, the token mix, the activity
timeline or range series, plugin scorecards, a compact silent group with triggers, the data-quality
strip, and failure access that opens Errors. Episodes lists episodes newest first (capped at 200 while
the counts stay uncapped) with sortable, outcome- and plugin-filterable columns and a detail view
carrying the episode timeline, full-episode cost, tokens per step, subagents, goals, and checkpoints;
Hypotheses shows one card per configured hypothesis with its metric, baseline, current value,
threshold, sample size, window, guardrail, and status. Charts render at the container's measured width
with no stretched aspect ratio, bars are bounded, the session range is a time timeline rather than one
bucket per turn, and the layout is two columns above 900 px and one column below. Status is always
written in words beside colour, and the charts use the published theme tokens without adding a
dependency.

**Failures are grouped exceptions, not a flat list.** Every failed or cut record in the window lands
in one group per owner, severity, and recorded error identity (`name`/`code`; with neither recorded,
the tool name keeps different tools apart). A group carries its event and session counts, its recovered
count, first and last seen, a bounded occurrence strip, the newest occurrence with its message, context,
duration, and up to eight recorded events around it, and its bounded session list. The list is sorted
newest first and rendered up to 100 groups while every whole-window count (groups, events, sessions,
recovered) stays complete and the view says the list is bounded. Severity comes from the log's own
reasons: `turn failure` (`turn/end` with `error`), `turn cut` (`max-tokens` or `interrupted`), and
`tool failure` (`tool/result` with an error). A tool failure is `recovered` when its turn ended
`completed`; recovery is resolved by turn over the session's full record set, so a closer outside the
window still counts. The newest occurrence's message is bounded to 2,000 characters and its arguments
excerpt to 1,500, both redacted; session titles are redacted before joining. No JavaScript stack is
recorded, and the detail says so. An occurrence from the open session focuses the Trajectory inspector
on the recorded call; one from another session opens that session; "Fix in a new session" opens a blank
with a bounded draft naming the newest occurrence and instructions to read its events and fix the root
cause; "Copy event" copies the same redacted values. The draft is never submitted automatically and
never replaces existing draft text.

**Status words.** `active` means traces in the period, `error` means at least one unrecovered failure,
`not loaded` means a tool the row names is absent from the live tool registry, `not instrumented` means
an installed plugin with no configured row, `not installed` means a configured row with no matching
installed entry, and `silent` means configured but no traces — labelled explicitly as the absence of
traces, not proof of a fault. Silent rows sit in a compact collapsed group after the observed table and
state what they wait for (their `trigger`, when configured). A guidance row has no activity status: it
is `guidance only`, or its readiness word when it declares a contribution. The error rate is failed
calls over the calls started inside the window, joined by session and call identity, and reads `—` when
no call started; the total error count stays in the column and the detail even when every failure in
the window recovered. Every state is written in words as well as colour, and the tool distribution
draws each tool's failing share over the calls made inside the window.

**Nothing is persisted.** Aggregates are computed on demand. Any caching is in memory, keyed by session
identity and modification time, and no report or baseline writes a file. A Host restart recomputes the
same numbers from the sessions.

**Absence is explicit, never health.** A configured signal with no matches is shown as a row with no
traces, stating its trigger and its eligible-episode count beside its zero, or that eligibility is not
declared; absence alone never places a row in needs attention, and a window with no eligible episodes is
never reported as healthy. The verdict is the union of a turn failure, an unrecovered tool failure, a
configured tool that is not loaded, and a declared prompt contribution that is not mounted; thin data
reads insufficient data, not healthy. Rows are data: an `id`, a `label`, a `kind`, an any-of `match`
over event type, tool, injected-message source kind, turn-abort reason prefix, command name, and one
argument field/value, plus the optional `trigger`, `goal`, and signal-only `eligible` list. A guidance
row declares `mounted` section and/or skill names and must not declare eligibility. Readiness checks
those names against the live registries and reports `mounted`, `not mounted`, or `readiness unknown`;
only a confirmed absence needs attention. Unknown fields are rejected by name and configuration is never
executed.

**What it cannot see.** The view names these blind spots rather than implying full coverage: a plugin
that fails while loading and leaves no registered tool, prompt section, or skill; UI rendering effects;
and whether the model complied with a prompted rule. Delivery of a declared contribution is checked;
compliance with its text is not. It also states that whether a human accepted a completed result is not
recorded, that the configuration and version active in a past session are not recorded, and that every
plugin comparison is an association, not causal proof.

The shipped signal map lives in `packages/setup/defaults.yml` and maps each shipped plugin's tools,
message kinds, aborts, and commands to its own row; its test fails when a tool is renamed, a plugin is
removed, a row loses its goal, eligibility appears on a guidance row, or a declared section or skill is
no longer registered.
The shipped configuration also carries one hypothesis (goal continuity on steps per human message)
over the fixed metric catalog.

The following remain out of scope (P2): diff churn and rework measured from git, price tables and
currency, per-session configuration or version snapshots, review verdicts, and CSV export.

To add a custom signal, override the row in the profile's `cordis.patch.yml`. A configuration patch
replaces the whole `config` object, so restate every row the profile needs **and** the plugin's other
fields (`idleGapMinutes`, `minEpisodes`, `hypotheses`, and the optional `interventionAt`) from the
shipped map in `packages/setup/defaults.yml`:

```yaml
- id: dsh-studio-observability
  config:
    rows:
      - id: my-tool
        label: My tool
        kind: signal
        trigger: a my_tool call runs
        goal: my tool shortens the task it serves
        match:
          - tool: my_tool
      - id: my-notes-writes
        label: My notes writes
        kind: signal
        trigger: a write targets notes.md
        goal: notes are updated with small writes
        match:
          - tool: write
            argument:
              field: path
              value: notes.md
        eligible:
          - tool: edit
          - tool: write
      - id: my-skill
        label: My plugin
        kind: guidance
        trigger: the my-plugin skill is loaded
        goal: my plugin's guidance is delivered
        mounted:
          skill: my-plugin
    idleGapMinutes: 30
    minEpisodes: 10
    hypotheses: []
```

## OpenSpec runtime and workflow skills

[`packages/plugin-openspec`](../packages/plugin-openspec) privately manages the official standalone
OpenSpec CLI in a per-user cache. It discovers the newest complete stable official release for the
host platform, verifies the archive against `SHA256SUMS`, probes `--version`, keeps immutable
versioned copies and a last-good selection, and checks for updates periodically. There is no
automatic npm fallback and no global installation; the existing global npm OpenSpec 1.15.0
installation and its shims are untouched. The row options are `autoInstall` (default `true`), an
absolute `cacheDir`, an absolute native `executable` override (not a shell shim), and
`updateIntervalHours` (1–168, default 6). `alwaysOn: false` hides the change-delegation prompt
section while keeping the delivered skills. An invalid executable override is a configuration
error and never falls back. The row also accepts `reviewers.spec`, `reviewers.lane` and
`reviewers.integration`, each `codex`, `claude` or `subagent` and defaulting to `codex`; the setup
defaults explicitly select `codex` for all three kinds and an unknown value is a configuration
error. Reviewer preferences select execution tools (`codex` → `subagent_codex`, `claude` →
`subagent_claude_code`, `subagent` → `subagent`), not LLM model IDs; see
[Reviewer preferences and fallback](#openspec-reviewer-preferences-and-fallback).

Host and panel operations call the selected absolute executable. For a managed selection the plugin
prepends the current managed directory to the Host process `PATH`, so newly launched DSH commands,
agents, and terminals resolve it; opening a new DSH terminal picks up the current selection. Already
running shells keep their inherited environment and can still access retained versions. There are no
persistent `PATH` or shell-profile edits and no changes to external terminals; aliases, shell
functions, startup configuration, command caches, or explicit environment overrides can still
change shell resolution. The cache roots are `%LOCALAPPDATA%/dsh-studio/openspec` on Windows,
`~/Library/Caches/dsh-studio/openspec` on macOS, and
`${XDG_CACHE_HOME:-~/.cache}/dsh-studio/openspec` on Linux, unless an absolute `cacheDir` overrides
the root.

The plugin materializes the six official upstream workflow skills (`openspec-explore`,
`openspec-propose`, `openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs`, and
`openspec-archive-change`) from the selected managed CLI into its private
`<cacheRoot>/skill-cache/<version>/` staging directory and delivers them as on-demand catalog
entries. The materialization runs only in that private directory with an isolated home environment
and refreshes whenever the runtime selection changes; it never installs or rewrites project or
user-level skill files. The plugin appends its delivery guidance to `openspec-propose`,
`openspec-update-change`, and `openspec-apply-change`, appends Explore collaboration guidance to
`openspec-explore`, and registers a short always-on `dsh-studio:change-delegation` section
(order 130). The delivery guidance requires a fresh `main` before any code work and leaves PR merge
to the human owner: agents open the PR but never merge or auto-merge it. The `/openspec-apply`
command and picker remain removed. Normal user and project skill precedence applies; local copies
win, and the panel reports missing skills and local overrides without overwriting them. See
[openspec.md](openspec.md) for the runtime contract, skill delivery, Explore collaboration, optional
report policy, and removal behavior.

## OpenSpec reviewer preferences and fallback

Each task skill load on `openspec-propose`, `openspec-update-change` and `openspec-apply-change`
appends a generated reviewer-routing block after the static delivery guidance and before the adapter
note. Built from the current `reviewers` preferences, it names the concrete tool for spec, lane and
integration review, states the fallback order and redaction rules, and is bounded to 2,048 UTF-8
bytes measured on the block alone; `openspec-explore`, `openspec-archive-change`, the skill catalog
descriptions and the idle prompt carry no routing block.

| Reviewer ID | DSH tool               | Settings owned by that provider           |
| ----------- | ---------------------- | ----------------------------------------- |
| `codex`     | `subagent_codex`       | Codex model, login, approval mode         |
| `claude`    | `subagent_claude_code` | Claude model, login, permission mode      |
| `subagent`  | `subagent`             | Subagent model route and reasoning effort |

The fallback order for every kind is the saved preference first, then `codex`, `claude` and
`subagent`, without duplicates; the Host-effective reviewer is the first candidate whose reviewer
tool is registered in the Host, or for the native `subagent` backend whose `spawn` provider is
registered because its tool is normally preset-scoped. A saved preference is never overwritten by
a fallback. The agent moves to
the next tool only on unavailability or a technical failure before a verdict, keeps the same
reviewer after a valid verdict including blocking findings, and discloses any fallback with the
preferred reviewer, the actual reviewer and the reason. If no reviewer tool is callable or the
review cannot complete, the review stays incomplete with no PASS, and the lead never reviews its
own work.

Before every reviewer call — including Claude, Subagent, fallback calls and repeated review rounds
— credentials, tokens, keys and secret values are replaced with synthetic markers, and the redacted
categories are named without exposing their values. Redaction is applied again to changed inputs
and prior findings. `subagent` is the generic Subagent tool, not a fixed DeepSeek model: its model
route and reasoning effort belong to the Subagent provider settings and can change; no DeepSeek
route is promised. The plugin does not install or enable Codex or Claude provider bundles.

Availability means the reviewer backend is registered in the Host at read time: the tool itself, or
the native `subagent` backend's `spawn` provider when its preset-scoped tool is not visible from
the root registry. It does not probe login, quota or an Agent preset's tool allowlist, and the
settings view never claims per-session callability. A registered backend with incomplete
authentication remains available and falls back at review time if it fails; a registered tool
hidden by the current session preset still appears Host-effective. If
the Host cannot read its tool registry, the reviewer view reports an explicit unavailable state
with an error instead of an empty list. A saved but unavailable preference stays visible as
unavailable with its effective fallback shown and is not replaced by loading the page, a fallback
or saving another reviewer field. Changed preferences apply on the next skill load or new session;
an already loaded skill body is not rewritten. The routing is prompt-level guidance, not an
enforcement service, scheduler or approval gate: the Host does not intercept a wrong reviewer tool
call or technically enforce a reviewer's read-only boundary, and provider permission modes stay
unchanged.

## OpenSpec panel

[`packages/plugin-openspec`](../packages/plugin-openspec) contributes one OpenSpec tab type to the
right sidebar. A Start-page card, the sidebar's panel list, and client navigation open its root page
(`sidebar://openspec`): a workspace header with the workspace totals (`N changes · N specs · N
archived`), `Explore` and `Propose` actions that fill `/openspec-explore ` and `/openspec-propose `
without submitting, and three counted segments — `Changes`, `Specs` and `Archive`. The segment labels
carry the totals known to the first `/changes` read; a missing total renders `…` and is requested
after the active rows paint, without switching segments. A confirmed empty family reads `0`, each
missing total arrives independently, and a failed total keeps its successful sibling visible with
Retry. `Specs` and `Archive` load their inventories lazily on first open; `Archive` loads full
archived cards only when opened, while the empty `Changes` view paints immediately and previews the
three most recent archived rows once that after-paint read settles.
`Changes` lists the workspace's active changes, unfinished first. Each card sets a fixed-width 84px
task-count gutter beside the body: `4/12` over `tasks`, a green success dot when every task is
checked, or a dash before any task is written. It shows no readiness percentage, review count, review
badge or tracking bar; task completion is not archive eligibility. The body holds the change name with
its relative last-modified time, the proposal's `## Why` clamped to two lines with the full text on
its title, one facts row, and one navigation row. The facts row carries the derived status (`planning`,
`ready to apply`, `applying` or `complete`) as a static status dot plus label; `planning` is also a
repair action that fills the composer with a request to finish the plan. The navigation row holds one
text button per artifact the change carries (`proposal`, `design`, `specs N`, `tasks N`) beside both
actions: `Apply` while the change is not complete and `Archive` once every task is done, with the
inapplicable one disabled and its reason on the control. An active row states no commit fact — the
change detail header carries it — and draws no progress bar. An archived card wears the same skeleton
— the gutter, the two-line purpose, the neutral `archived` dot and label, and the artifact entries as
text buttons — with its last commit where the actions sit. An empty change list repeats both actions,
shows the workspace totals, and lists the three most recently archived changes with a link to the full
archive.The `Specs` segment (`dsh-resource://openspec/specs`, the address that opens the same root on that
segment) lists the accepted capabilities with their purpose, requirement count and provenance — the
newest archived change that touched the capability, its archive date and task completion, and the
spec file's last commit. Spec and Archive rows are filtered in memory by name or purpose. `Archive`
lists archived changes newest first with date, task completion, purpose and commit.

Choosing an active change opens its own tab at `dsh-resource://openspec/change/<name>` — one canonical
address per change, so reopening focuses the existing tab and two changes can sit side by side. An
archived change opens at `dsh-resource://openspec/archive-change/<name>`, so an active and an archived
change with the same name keep separate tabs and separate content. The change view header states the
derived status, purpose, overall task progress, last-updated time and last commit, with one
state-dependent action: `Apply change` while the change is not complete, and `Archive` once every
task is done. `Apply change` writes `/openspec-apply-change <name>` into the composer draft without
submitting. `Archive` is the click-as-authorization write: the panel POSTs one request for that change, the Host
refuses a change that is not complete, and runs the bounded `openspec archive <name> --yes` CLI
after validating the CLI-reported active change. It does not consult a review gate, whole-spec PASS
or portable task approval. A refusal names its cause inline, the action stays available for a retry,
and the change stays active; a success clears the busy state, opens the CLI-reported archived tab
when the Host can identify the new row, and otherwise refreshes the list without opening a
fabricated address. The same action appears on each active change card in the `Changes` list (the
card's click still opens the change), and a successful archive re-reads the list so the change leaves
`Changes` and appears in `Archive`.

`Why | Design | Specs (N) | Tasks` tabs follow the shipped keyboard model:
proposal and design render through the shared Markdown renderer, a missing artifact states that it is
not written yet, delta specs render one card per requirement with `ADDED`/`MODIFIED`/`REMOVED`/
`RENAMED` operation tags, a `RENAMED` from/to pair, capability pills when several are carried, and an
`Open accepted spec` action; a delta file the Host could not parse keeps its raw Markdown body. `Tasks`
is a grouped checklist parsed with the pinned CLI's exact task-line grammar, with per-group
`done/total` and the CLI overall counts in the header; if the parsed total differs from the CLI total,
a one-line note names the remainder.

Choosing a capability opens `dsh-resource://openspec/spec/<id>` with its purpose, requirement and
scenario counts, acceptance date, producing change and commit. `Requirements (N) | History (M)` tabs
show the accepted requirements as structured cards — normative `SHALL`/`MUST`/`MUST NOT` marked,
scenario `WHEN`/`THEN`/`AND`/`BUT` steps labelled, backticked code preserved — with a text filter when
a spec has more than twelve requirements, and a newest-first history of the archived changes whose
delta specs touched that capability. A history row opens its archived change tab. The panel is
read-only except for the `Archive` action: it never syncs, validates, ticks a task, edits a file, or
archives a change that is not complete.

The three read routes are `GET /api/plugins/dsh-studio-openspec/changes?session=<id>` (`active=1`
with active `changes`, additive `archived`, `counts` and `pending`; `row=<name>` rechecks one affected active row,
`totals=1&segment=archive|specs` fills one missing total, `preview=1` and `archive=1` serve the
empty-Changes preview and full Archive cards, and the unparameterized route keeps the legacy full
shape), `GET /api/plugins/dsh-studio-openspec/change?session=<id>&name=<change>` (add `&archived=1`
for the archive family; `fast=1` with optional `artifact=` paints the header and requested artifact
and advertises `parts`, named `part=bodies|deltas|tasks|commit|progress` reads supply the deferred
work, and the unparameterized route remains the full read), and
`GET /api/plugins/dsh-studio-openspec/specs?session=<id>` (add `&id=<capability>` for one spec;
`fast=1` paints its header while `rest=1` or the full route supplies requirements and history).
Every read response adds the Host-issued `workspace` and `version`; `fresh=1` asks for source
reconciliation, a displayed `version` lets a post-write reload join the current version's work, and
save-triggered reloads also send an opaque `observe` token built from the sorted live file versions
and deterministic opaque identifiers derived from the workspace-relative paths that triggered the
batch; the token itself carries no file path. The one write route is
`POST /api/plugins/dsh-studio-openspec/archive` with
`{ session, name }`: it resolves the workspace from the live session, requires a CLI-reported active
change whose tasks are all done, and runs the bounded
`openspec archive <name> --yes` CLI (no shell built from the name) before returning the CLI-reported
archived name. A CLI-reported name that a Windows `cmd.exe` could re-parse (`%VAR%`, quotes, other
punctuation outside the slug grammar) is refused before the CLI runs.
After the CLI succeeds the route names only a row that was not in the pre-archive archive list and
whose date-stripped name matches; when it cannot identify one, the response is a success without an
address. All routes stay additive: the `changes` array keeps its active-only legacy contract and
`status` values for an already-loaded older client. Like the change list they resolve the workspace
from the session, refuse a workspace without its own `openspec/` root, and read artifact bodies only
for items the CLI reports. Commit facts come from a bounded read-only `git log` in the Host; when the
workspace is not a git repository or git is unavailable, rows and details render without commit
facts and no error is shown. The DSH component library is consumed as a host-provided external
module, and a host without the right-sidebar services registers no panel while runtime management,
delivered Explore guidance, and separately installed official workflow skills remain unaffected.

A named change detail validates the name against current CLI membership of the requested family
before containment checks and file reads: the active family comes from `list --json`, the archived
family from `list --all --json`, and a name reported only in the other family, an unreported name, a
shared membership result expired by a write it missed, or a directory linking outside the `openspec/`
root is refused with its existing error rather than read from a retained snapshot. A previously
confirmed membership may authorize known text for that already-reported name only during a
save-triggered refresh carrying an observation token (containment checks still run); manual
Refresh, Retry, hidden-to-visible return and part reads without that save context validate the
current family membership, and a negative check never serves cached parts. A new name always waits
for CLI membership confirmation, and a removed or archived name re-reads membership and is refused.
A Host-confirmed absent item is its own 400 cause (`code: absent`): the client clears the open card,
its parts and its actions instead of keeping stale content beside an error. When an observed file
disappears, the batch token carries an absence marker: the Host refuses last-confirmed membership
for that batch and checks current family membership, while the list and detail still join one
post-write read. Closing a view before its pending debounce forgets unconfirmed versions so
reopening proves continuity with one source check.
Save-triggered previews produced from last-confirmed membership are not retained in the shared route
cache. A forced fresh request invalidates first and checks the name against its single new CLI
membership result; non-forced ordinary fast and named-part requests validate current family
membership before any retained part is returned, so a failed confirmation excludes those previews
from later cached requests while a restored name recovers on the next forced read.
Manual Refresh verifies the header through its own forced read and then loads the selected parts on
that confirmed version without forwarding `fresh=1` to every part.

Reads are shared per canonical workspace inside the Host for its process lifetime: only successful
values are retained, bounded per workspace and across workspaces, the workspace version advances on
a write or forced check, and a completion that no longer describes the current version (including
an obsolete error) re-reads or joins the current version instead of publishing or rejecting with a
stale cause. Only membership results (`rows`, `activeRows`) retain a last-confirmed copy for known
file reads; that copy is bounded to those keys and never holds arbitrary artifact bodies. A
successful active membership read
(`openspec list --json`) is reused from `Changes` by a change detail opened for the same workspace,
and simultaneous list/detail readers of the same version join one in-flight read; a detail's own
artifact, delta, task-file, commit and progress reads still run only when requested. Aliases of one
directory canonicalize to the same shared workspace, while a lost session, a different workspace or
a missing local `openspec/` root is never answered from another workspace's retained data,
including when an old workspace state was evicted while a read was in flight. A successful save
batch advances the version once; the Host retains a bounded set of recently applied observation
tokens and file versions, so a duplicate notification from another session or a reordered repeat
whose file versions were all applied joins the current post-write work instead of advancing again
or starting another CLI read. A token containing a new file version advances the version and
starts its own reconciliation even when it also repeats older versions from another view; a later
duplicate of that new version joins that read. A stale retry reads the current version normally
rather than forcing a new CLI run.

Page memory is keyed by the Host-issued workspace identity and is painted only after the current
connection confirms that identity. A Host read started while the panel was closed grants no paint
permission, and a late response for an old binding or root is discarded. Tabs, drafts, selected
segment, filters, sort, query and scroll stay session- and tab-local and are not shared between
sessions; a successful archive is the one session-authorized write and invalidates affected
Changes, Archive, Specs and history reads for all sessions in that workspace, so a pre-archive
completion cannot repaint old rows.

On mount the panel paints a confirmed last-successful page snapshot for that workspace and view
with the refreshing indicator while verification runs; with no snapshot it shows the loading line.
A first read failure with no available content shows the full error with Retry; a later failed read
keeps the rows, filter, scroll position, shown artifact and file modification time on screen, marks
the content as last known and shows its cause with Retry. Retry forces source verification instead
of joining a snapshot from before the cause was fixed. A root change or loss of session access
clears every loaded segment, pending reply and binding immediately, and Retry recovers when the root
returns. A second confirmed tab of the same session paints the shared page snapshot while its own
verification runs, and a reset page memory shows only the loading line until the Host response
arrives; content from another workspace is never painted. Totals belong to one list version: a new
version starts with empty counts, each segment publishes when it answers, a failed total is retried
independently without discarding the rows, and a late older-version reply is ignored. A normal
active-row file save keeps confirmed Archive and Specs counters and Host capability data across the
row version; removing a row reopens the Archive total and the empty-Changes preview. A counter or
preview reply that confirms a newer Host version than the displayed list, including after Retry or
a panel check, reconciles the list once and re-requests only the still-missing reads instead of
leaving a counter pending.

Native observation uses the shipped file provider over the Host's `workspaceFiles.changes` feed.
The `Changes` segment subscribes to the regular files of its active rows (proposal, design, tasks
and delta spec files) and to the candidate directory paths for active-change and delta membership;
archived rows and the archive tree are never observed. An open change detail observes its known
`openspec/changes/<name>/proposal.md`, `design.md`, `tasks.md`, schema-defined task files, delta
`specs/<capability>/spec.md` files and its delta directory; an accepted capability observes
`openspec/specs/<id>/spec.md`. Version bumps, appearances and disappearances are batched per view
with a 300 ms debounce and no timer runs while nothing changes; leaving a view disposes its
subscriptions and pending debounce. Detail subscriptions are created only after the CLI-confirmed
name for the current workspace and family, so an unconfirmed or refused direct open has no watch;
confirmed schema task-file paths stay subscribed through a failed task refresh and recover on the
next change. Observation loss while hidden waits for the visible-return verification instead of
scheduling a second debounced check, and a remount whose first report is `failed` or absent drops
the old remembered version so continuity is not claimed. A disappearance token carries the last
observed version before `absent`, so a later delete after restore/re-version is a distinct
observation rather than a duplicate. A file save refreshes only its affected row through the Host,
which confirms the name against CLI membership and re-reads that row's facts (falling back to the
list when the row read fails); a saved known artifact in an open detail publishes its new text on
the fast read before its separate progress part confirms counts. After a task save the detail and
row share one active CLI progress read for status and counts. When subscriptions become ready
without proven continuity (no remembered live version or a changed version), one debounced re-check
reconciles the view. Native refresh and Retry always force source verification; a hidden-to-visible
return checks the remembered live versions of every watched address and re-reads only after an
unproven gap or version mismatch. Archived views are immutable by convention and skip observation;
native refresh re-reads them. A host without the provider reports no live resource, and native
refresh plus the hidden-to-visible return remain the fallback. A failing read shows the Host's cause
with Retry rather than an empty workspace.

Verified coverage on the supported Host `0.3.0-rc.1` (probe on 2026-12-14 with two visible sessions
in separate browser profiles on a throwaway workspace): regular-file resources report `live` and
deliver version events to both sessions, including atomic temporary-file replacement and
watched-file disappearance; directory resources (`openspec/changes`, per-change `specs` directories
and `openspec/specs`) report `failed` with no version in both sessions, so no directory event stream
is available to the client. Directory discovery is therefore not claimed: creating a new active
change, creating a nested delta without a watched file change, creating a new accepted capability
and refreshing archive membership or count after an external move require native refresh or a
hidden-to-visible return. The probe confirmed that native refresh in each session shows a new
change, nested delta and accepted spec; a rename or external move removed its active row through
watched-file disappearance, while the Archive count stayed stale until the source was rechecked.

Detail loading is also incremental: one `list --specs --json` serves the capability inventory,
count and name validation; a change detail loads structured deltas only when Specs is selected and
discovers schema task files through `status --change` only when Tasks is needed. The selected
artifact and header render as soon as their fast response arrives; unrelated bodies, deltas, task
files, commit provenance and progress part are requested only when needed and merged as each
completes. An accepted spec body renders before its history; a spec without `## Purpose` uses a
cached `show --type spec` overview fallback keyed by that spec file's version, with bounded
simultaneous fallback calls. A late part for another workspace or an older version never replaces
the fresh selected artifact, and a later failed part keeps the painted content with its cause and
Retry. A selected, confirmed Specs artifact that is still unloaded requests its own fast
`artifact=specs` response when the shared bodies/deltas read is held or fails. A root-loss refusal
on the archive POST uses the `root` code; the client clears the binding only for the current
generation, so a late refusal cannot clear a reopened panel. Loading Specs independently keeps the
pending marker for the other deferred bodies, so a later Design selection still loads its own
artifact.

Measured on Windows with the supported Host `0.3.0-rc.1`, Node `24.18.1`, OpenSpec CLI `1.16.0`
and a disposable git workspace of 5 active changes, 154 archived changes, 35 specs and 2,694 archive
files, from 30 independent samples per metric (nearest-rank p95): warm second-session open
including identity confirmation was 200.1 ms against a 250 ms target; save to visible known-file
text was 433.2 ms against 1 s; task save to CLI-confirmed progress was 3,346.3 ms against 3.5 s,
with both the Changes root tab and a change detail open. Cold open from a fresh Host and fresh page
context measured p95 3,934.7 ms, missing its 3.5 s target (median 2,245.9 ms; 2 of 30 samples above
3.5 s); the dominant cost is the required cold `openspec list --json` Windows process startup. The
owner accepted the documented cold-open p95 exception on 2026-12-18 while the 3.5 s target remains
recorded as missed, not a claimed pass.

## OpenSpec rulebook on the Plugins page

The OpenSpec plugin row registers editable reviewer settings and a read-only rulebook view in the
`plugins.row.config` slot under both `@dsh-studio/setup#dsh-studio-openspec` and
`@dsh-studio/plugin-openspec#dsh-studio-openspec`. It reads
`GET /api/plugins/dsh-studio-openspec/rules`; the route needs no live session or usable runtime, so
the page still describes the managed rules while installation is pending or the runtime is
unavailable. Its additive reviewer view reports available reviewer IDs and preferred, candidate and
Host-effective routing from the Host tool registry; an unreadable tool registry reports an explicit
unavailable state with an error, never an empty availability claim. Reading or retrying the page
has no side effects: it writes no project or profile file, acquires or refreshes no runtime, and
changes no reviewer preference.

Three labeled controls — `Spec review`, `Lane review` and `Integration review` — edit the reviewer
preferences. Only reviewer backends currently available in the Host are selectable. Availability is
Host backend registration in this profile, not per-session callability or login state. A saved but
currently unavailable preference remains visible as unavailable with its effective fallback shown
separately, and saving another reviewer field does not replace it. Saving uses the Host
configuration form to write only changed reviewer fields after an explicit Save, preserving
unrelated runtime options and the other preferences, and reports success only after the Host
accepts the write; a revision conflict or rejection leaves newer configuration untouched with
discard or retry. A read-only profile or a Host without a configuration form makes the reviewer
section read-only with the reason, while the rulebook stays available.

The row summary and page show the complete plugin-owned Explore guidance appended to the delivered
`openspec-explore` skill and the current runtime summary (phase, selected executable/version/source,
private cache path, `autoInstall`, `updateIntervalHours`, PATH exposure, and `lastError`).

It also lists all four workflow rules: Explore uses the delivered `openspec-explore` skill with the
Explore guidance and `/openspec-explore `; Propose uses the delivered `openspec-propose` skill with
the plugin-owned delivery guidance and `/openspec-propose `; Apply uses the delivered
`openspec-apply-change` skill with the delivery guidance and `/openspec-apply-change <name>` only
for an incomplete change; Archive uses the delivered `openspec-archive-change` skill unchanged, has
no draft, and keeps the panel `Archive` action's completion and user-click safeguards. Propose and
Apply include the PR branch-freshness rule that syncs the working branch with the current target
branch and verifies the PR has no merge conflicts.

The rulebook and runtime summary remain read-only and available independently of reviewer
availability; a failed reviewer read shows its own retryable error. The rulebook cannot edit
workflow rules or runtime options, install or refresh the runtime, or install skills. Runtime
settings other than the reviewer preferences remain profile configuration and are not editable on
this page.

## OpenSpec Explore guidance

The plugin appends `assets/guidance/explore-context.md` to the loaded body of the delivered
`openspec-explore` skill at load time, as it does for Propose and Apply. The guidance is
Explore-conditional and applies only to the official Explore workflow or an explicit Explore
request. It is not an always-on prompt section.

The plugin never modifies the cached upstream `SKILL.md`, workspace `openspec/config.yaml`,
`openspec/config.yml`, or any other project file, and it does not write project context on agent
steps. Normal user and project skill precedence applies: a local `openspec-explore` skill overrides
the delivered skill and does not receive the plugin-owned guidance; the plugin reports missing
skills and local overrides without overwriting them. Disabling or removing the plugin leaves user
skills in place with no automatic skill cleanup.

For a substantive Explore investigation, the current DSH model and Codex each investigate and draft
independently. Codex receives a fresh, read-only, text-only `subagent_codex` call with the same
user task verbatim in its original language after secret redaction, framed as the user's request
with only minimal user-visible context — no lead-gathered facts or evidence pack, research,
preferences, analysis, or draft. The lead investigates and drafts without reading Codex's answer,
then compares both drafts against verified evidence and merges the best ideas into one lead-owned
proposal preserving disagreements, trade-offs, and open questions. Follow-ups use fresh calls with
no accumulated research or draft and never `send_message`; redaction applies on every call.
Present the complete usable Codex draft verbatim under a Codex attribution line, then the separately
identified merged proposal and adopted Codex ideas; never attribute lead synthesis or reports to
Codex. `stop explore collaboration`, `stop change delegation`, and `normal mode` suspend
collaboration for the session until the user explicitly resumes it; page controls are independent.
Explore never implements, lets Codex write, installs anything, renders reports through Codex, or
issues review verdicts.

Optional Explore reports and prototypes use the resolved `answer-me-with-html` skill only when its
policy is compatible with offline rendering, workspace-confined writes, and bounded prototypes;
normal local precedence is preserved, and this plugin does not modify
`packages/plugin-answer-page`. Reports are lead-authored under `<workspace>/.tmp/answers/` with
renderer state under `.tmp/answers/.am`, are sanitized and verified, and preserve the chat answer
and any previous report when the skill is incompatible or rendering fails. For relevant visible
surfaces, Explore guidance requires prototyping with the `huashu-design` skill, starting from
`computer-use` screenshots of the current interface and producing several prototype versions
faithful to the captured layout and style before the report's single bounded prototype. This is
optional Explore guidance, not an always-on prompt section. See
[openspec.md](openspec.md#explore-collaboration-and-optional-reports) and
[answer-pages.md](answer-pages.md).

## OpenSpec mockups

The repository also validates an owner-approved design mockup. The interface draft
(`.dsh/issue-triage/drafts/<name>/interface.md`) records `mockup: <path>` or `mockup: none`, and that draft
decides whether a capture is required: a path must have the tracked
`openspec/changes/<name>/mockups/README.md` machine lines `mockup: mockups/<tracked file>` (required) and
`source: <original path>` (optional), while `mockup: none` passes without a copy. Each machine line is exactly one
plain path or one inline-code path; a composite or link value is rejected. The draft and `source:` paths are
resolved inside the workspace: absolute paths inside it are accepted, paths outside it are refused, and a missing
original is allowed on a fresh clone. The check requires that copy to be a regular non-empty file inside the
change's `mockups/` directory, never `README.md`; the readable draft original or `source:` path supplies the
SHA-256 that the copy must match. Citations are only plain paths or exact inline-code spans (`mockups/<file>` or
`mockups/README.md`; put names with spaces or brackets in inline code), one in `proposal.md`, `design.md`,
`tasks.md`, and the Visual contract — normally the delta-spec Visual contract, and the `design.md` Visual contract
instead when the change records `skip_specs: true`. Markdown links and their titles (inline or reference), link
labels, reference-style definitions, fenced or indented code, and HTML comments are never citations. The numbered
visual task directly binds the implementation and the exact copy path in one comparison
(`compare (the )?implementation with|against` or `verify (that )?(the )?implementation matches`, with `implemented`
allowed as plain prose), counts `implementation`/`implemented` only as plain prose, and names all widths from the
contract. A change without `mockups/README.md` passes only when no mockup is recorded.
The mockup check requires `pnpm design:mockups:check <name>` for every change.

The validator is the repository script, not a tool the plugin installs; a project that installs the
plugin without providing that repository command cannot complete the mockup check.

## Removed worktrees plugin

The former in-repo `@dsh-studio/plugin-worktrees` bundle and its `dsh-studio-worktrees` row are
removed. A profile patch entry on that row is inert; a profile that selected the standalone bundle
removes it with `dsh plugin --profile <name> remove @dsh-studio/plugin-worktrees`. Its sweep reports
already written under `~/.dsh-setup/worktree-reports/` are retained as history.

## Git cleanup

[`packages/plugin-weekly-git-cleanup`](../packages/plugin-weekly-git-cleanup) is a Host-only,
opt-in bootstrap for one Automation task. The setup mounts its `dsh-studio-weekly-git-cleanup` row
disabled; enabling the row creates one active weekly Schedule task with a reused Session and the
packaged Russian prompt. The plugin has no Client half, own timer, route, model tool, or Git
cleanup code.

| Key                     | Default                                       | Meaning                                                                          |
| ----------------------- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| `weekday`               | `1` (Monday)                                  | ISO weekday 1-7 of the weekly rule                                               |
| `time`                  | `"04:00:00"`                                  | Local wall-clock time, `HH:MM` or `HH:MM:SS`                                     |
| `timeZone`              | `"Europe/Moscow"`                             | IANA time zone of the weekly rule                                                |
| `cwd`                   | omitted                                       | Directory of the first created Session; omission uses the Host project directory |
| `agentPreset`           | omitted                                       | Preset of the first created Session; omission uses the Host default              |
| `workspaceRegistryFile` | effective `$DSH_HOME/storages/workspace.json` | Absolute DSH JSON Workspace registry path rendered into the prompt               |

The task target is `new_once`: the first delivery creates one conversation and every later weekly
delivery reuses it. The prompt audits every Workspace registered in the current Host, removes only
confirmed stalled (30 days), merged, clean and unprotected worktrees or local branches with
`git worktree remove` without `--force` and `git branch -d` without `-D`, and escalates unmerged or
ambiguous work to the owner in the same conversation with a recommendation to finish or consider
deleting it. It never force-removes a dirty worktree, never deletes remote branches, and protects
the primary and current checkouts, locked and detached worktrees, and `.agents/worktrees/`.

**Ownership and lifecycle.** The plugin records its binding in the machine-local
`~/.dsh-setup/weekly-git-cleanup/` store. With the live Desktop/Web profile, disabling the plugin
row pauses the task and marks it `paused-by-plugin`; re-enabling the row resumes the same task and
its reused Session. Deselecting or removing the bundle, including uninstalling it, pauses an
active task immediately and marks it `removing`; after a five-minute grace window without the
bundle returning, the task and binding are deleted, and reinstalling later creates a fresh task
and Session. The grace lets a live Plugin Manager update (remove, then install the replacement)
reattach to the same task, reused Session, delivery history, and owner settings; the replacement
prompt is still applied by compare-and-swap. The package also contributes the always-active
`dsh-studio-weekly-git-cleanup-lifecycle` companion row, shipped as a Cordis group row with an
empty entry list so the Plugins page lists only the opt-in worker row. It owns a root-scoped
Loader observer and the removal grace timer, so removing a bundle whose worker row is already
disabled, or removing it after a Host restart with that row disabled, still deletes the paused
task. If an update installs a disabled replacement row, the companion sees that entry return,
cancels the delete, and keeps the paused task for a later row enable. Normal Host shutdown and HMR/code replacement leave the task
alone for the next activation. Deleting the task or editing its prompt in Automation tasks is
respected: the plugin does not recreate a missing bound task or overwrite a prompt it adopted
without proof of authorship. A failed removal deletion is retried on the next activation. If a
live update's install phase outlasts the grace window, the old task is deleted and the new
installation starts with a fresh task and Session.

The prompt is best-effort model behavior, not a deterministic Git safety gate: a model can make a
mistake, another process can start work between check and removal, only JSON Workspace storage in
the current Host is read, and current Session occupancy cannot be proven without a read-only
helper. If a startup-only profile or its package is edited/removed while no Host is running, no
plugin code executes to pause or delete the task; it must be paused or deleted in Automation tasks
manually.

## Dependencies dashboard

[`packages/plugin-dependencies`](../packages/plugin-dependencies) contributes one right-sidebar tab type
(`sidebar://dependencies`) with a guide card and the `dependencies.panel` command. The tab body needs
a live session; the once-per-run check still starts at client registration, so a host without the
right-sidebar services keeps the check without the tab. The tab is absent from Settings, and a profile
whose row is disabled or whose bundle is uninstalled has neither the tab nor its guide card.

**The inventory.** `packages/plugin-dependencies/dependencies.yml` is the one committed list of every
third-party upstream the setup relies on: each row names the upstream source, the document that owns
its value, the plugin or feature that uses it (`usedBy`), the shape's comparison, an update class
(`script`, `edit`, or `machine`), the exact command or edit that refreshes it, the follow-ups, and a
one-line risk. A release row compares against the newest admissible release (the declared range, or the
pinned major series when no range is declared); a commit row against the newest published release
tag's commit by ancestry; a fork row against its upstream package version; a range row against the
running runtime; and a presence row against its declared installation locations. The OpenSpec
runtime is one unpinned managed-runtime presence row, `openspec-runtime`, observed from the OpenSpec
plugin's runtime service instead of ambient `PATH`; it is not a global npm prerequisite. `usedBy` is
display metadata for the table, the Environment, the prompt, and the detail; the owning document
stays the pin authority. The installer-owned Hindsight row moves `$ToolVersion` and `$ApiVersion` together, because
the profile records the latter as `HINDSIGHT_EMBED_API_VERSION`. Each row's registry matches its
install identity: npm for a production dependency or `@` pin, PyPI for a `==` pin or the installer's
`uv tool install`. A prerequisite command must appear as complete tokens, and Windows PowerShell 5.1+
must stay named as the host exclusion. `pnpm validate:repo` derives the required set from the
lockfiles, `dsh.json`, `defaults.yml`, package manifests, the vendored copies, `install.ps1`, the
NOTICE files, and the inventory's prerequisite coverage, and fails when a derived upstream has no row
or a row disagrees with its owner.

**The versioned table.** The tab's header is one purpose line, the check meta (`Checked … · N updates ·
M couldn't be checked`, or that no check has run), and **Check now**. Only release, commit, and fork
rows — the rows with a current/target pair — enter the table, under the fixed group headings **Updates
available**, **Up to date**, **Needs attention**, and **Could not check** in that order; an empty group
is absent, and each heading carries its row count. A row shows a checkbox only when it is selectable,
its name and monospace package or repository, a used-by chip, the installed pin or running runtime
(commits in their short form, with the full value on hover), and the checked latest value in monospace.
There is no separate Status column: the installed version carries the colour — red when a newer
release exists, green when the row is current, and orange when the row needs a decision or attention.
The group heading names the decision, the row detail states the exact condition, and the state word
stays available to assistive technology. The latest value reads `Unavailable` when the source did not
answer and carries a `Pre` marker when it is the prerelease fallback. A commit row's Latest is the
newest stable release tag in publication order, and a `Pre` marker there means the repository
publishes only prerelease tags. The state words are `Update`, `Current`,
`Needs decision`, `Installed`, `Not installed`, `Couldn't check`, and the shape states; a row that
cannot be selected states the reason in the row detail. The header checkbox selects every
available update and shows a mixed state for a partial selection. The table header is sticky.

**The Environment.** DeepSeek Harness, Node.js, the OpenSpec runtime, uv, rtk, Python, Playwright, and
ffmpeg are reported in the separate **Environment** section (`reported, not updated ·
N missing`), two columns wide and one column narrow. Each item shows its name, used-by chip, state, and
a subline: `running X · window Y` for a range row, and `presence · found at <path>`, `presence · not
found at the declared locations`, or `presence · could not check the declared locations` for a presence
row. The OpenSpec runtime item reports its selected version and whether the source is plugin-managed
or an external override, or the observed unavailable/configuration/unsupported state or update
warning; it is observed from the plugin's runtime service, never inferred from PATH. The copy never
claims a command is on `PATH` unless the resolved path proves it. Environment items carry no checkbox,
enter neither the selection nor the announced count, and offer no update action. The dashboard never
installs or updates OpenSpec and never runs its refresh; a runtime update becomes observable without
a setup release.

**Row detail.** Expanding a table row or an Environment item shows the check result, used by, pin owner,
package or repository, machine presence, the exact refresh command, the follow-up steps including the
matching `dependencies.yml` pin edit before any regeneration, the release link, and the risk. A
release-shaped decision row adds one secondary action that writes an assessment draft naming the row
and the newer release; nothing is updated.

**Selection, prompt, and handoff.** Release, commit, and fork rows reporting an update are selected by
default; current, decision, unknown, unpinned, not-installed, and needs-attention rows, and every range
or presence row, are never selected by hand, by select-all, or by the announced count. The sticky
footer states `N of M selected`, **Nothing is installed from here.** (or the reason the primary is
disabled), the **Preview prompt** disclosure, and the filled **Explore N updates** action. The preview
shows the exact text: one `/openspec-explore` first line, one line per selected update with `current ->
target`, `(latest X)` when different, and `used by X`, then the fixed request to discuss first and not
edit files or create a change. The primary action appends that prompt to the live session's composer
without submitting it, preserving the existing text and reference chips; Copy works without a live
session, and when the clipboard is unavailable the page selects the prompt and states the next action.
After a successful append the footer states that the prompt was added and that the release still has
to be installed before a row turns current. The page never installs a package, writes a pin, restarts
the app, or marks a row current: sending the prompt starts a discussion in the agent turn the user
sends, and the prompt itself asks the agent to discuss first, not to edit files, and not to create a
change yet.

**The check.** The first client registration starts one check, and a plain read shares it; **Check
now** starts exactly one new check. Each check sends at most one request per release, fork, or range
row and at most four per commit row, at most four in flight, ten seconds per request, and twenty
seconds in total. Every request refuses redirects. The checked latest value is the highest stable
release upstream publishes, or the highest prerelease marked `Pre` when no stable release exists; a
newer prerelease creates neither an update nor a decision while a stable release exists, and the
admissible target and the `includePrerelease` engine row keep their rules. A commit row instead chooses
the newest stable release tag in publication order, and the newest prerelease tag only when the
repository publishes no stable tag; that tag's commit is compared with the pin, and the observed tag
stays its checked latest value even when the tag or ancestry read fails. A versioned row starts its
source evaluation and its presence lookup independently, so a stalled filesystem lookup does not
discard an answered version result; the lookup alone becomes `Couldn't check` at the deadline, and no
further probe starts while one is pending. A failed source makes the row that depends on it `Couldn't
check`, never current; a range row keeps its locally decided state and marks its release information
unavailable; an indeterminate presence makes the check incomplete while the fresh rows stay visible;
and a check that is incomplete keeps the previous successful rows with their timestamp. An
all-source failure on the first check renders the degraded state with a retry; after a successful
check it keeps that snapshot and marks the latest attempt failed.

The tab is read-only against the repository and needs no network beyond its own check. The inventory
is validated offline; see the refresh recipe and the range, coverage, and exclusion rules in
[contributing.md](contributing.md#dependency-inventory).
## Profile plugin selection sync

[`packages/plugin-selection-sync`](../packages/plugin-selection-sync) keeps the Desktop profile's
saved plugin selection in Git. It is opt-in per machine: without a `repository` in the row's
profile configuration the plugin is inert, and the generated setup defaults ship no path.

```yaml
- id: dsh-studio-selection-sync
  config:
    repository: <absolute path of a local dsh-studio checkout>
```

The checkout's `origin` remote and `main` branch are the defaults (`remote`, `branch`, and
`stateFile` override them). Only the configured profile, `desktop` by default, is synchronised;
the mirrored `dev` profile stays inert even though it copies the row configuration.

On startup and after each `plugin-manager/changed` event the plugin reads the saved profile files,
never the runtime status or plugin configuration. It writes a deterministic
`profiles/desktop.plugins.json` to the remote branch:

```json
{
  "schemaVersion": 1,
  "profile": "desktop",
  "bundles": ["@deepseek-ai/dsh-base", "@dsh-studio/setup"],
  "plugins": {
    "dsh-studio-admin-indicator": true,
    "dsh-studio-ponytail": true
  }
}
```

`bundles` is the profile's ordered selection. `plugins` contains every row inserted by the
installed setup bundle, with shipped defaults and then the profile's literal `disabled` toggles
applied in order. Expressions, unrelated rows, option values, credentials, and machine paths never
enter the tracked document. A removed toggle falls back to the shipped state just as it does on
restart.

The plugin publishes through Git plumbing: it fetches the remote branch, builds a commit containing
only the snapshot file, and pushes that commit to the branch tip. It does not touch the checkout's
working tree, index, or local branch. An identical remote file is a no-op; a rejected push refetches
the new tip and retries, preserving concurrent commits. Push and fetch failures are logged and never
block plugin management. The configured remote branch therefore receives each changed selection
automatically, without interleaving unrelated local edits or moving the local checkout.

## Computer Use recorder

[`packages/plugin-computer-use-recorder`](../packages/plugin-computer-use-recorder)
is a Windows-only Host+Client bundle. It does not change DSH or tap a private preview stream:
the Host captures the existing DSH Desktop window with FFmpeg's Windows Graphics Capture
source (`gfxcapture`) at the window's native pixel size. The whole visible DSH window,
including its interface, preview, and rendered pointer/click overlays, enters private
FFV1/Matroska staging and the final gifski encode. The preview remains the eligibility and
session-health signal; it is no longer the only recorded region.

The bundle enables one `computer_recording` lifecycle tool (`start`, `status`, `stop`,
`cancel`) and the lazy `computer-use-recording` skill. It adds no recording-consent
question, capture picker, OS permission request or always-on prompt. The invoking
session's preview must be visible, unobscured, unminimized and geometrically stable; hover
or focus that reveals preview chrome invalidates the recording. The setup default raises
the existing `app-cast` `frameRate` to 30 fps. Recording settings live directly in the plugin
page at **Settings → Plugins → Computer Use recorder**: GIF width and height in pixels
(used in fixed mode, defaults 720×576, even edges 240–1440), output-size mode (**Window
size (native)** by default, or **Specify resolution**), maximum file weight in MB (default
20 MB, ceiling 20,000,000 bytes), frame rate (default 24 fps, range 10–30), and optional
maximum duration in seconds (empty by default, meaning no duration limit). Native mode uses
the DSH window's real pixel size for the GIF; fixed mode uses the configured width×height.
The preview itself is not resized. Saved values are stored in the profile row and apply to
new recordings without restarting DSH; clearing the duration field removes the limit. A tool
call may set an explicit `maxDurationSeconds` when no limit is configured, or lower a
configured limit. Presentation cadence is measured for status and metadata, but low cadence
or presentation gaps never reject a preview or destroy an active recording.

Output defaults to `.dsh/design/recordings/<id>/recording.gif` plus versioned
`recording.json`. There is no default duration cutoff: recording continues until `stop`,
preview loss, or an exhausted resource bound. An explicit duration limit fails the take at
the limit without publishing a partial GIF. Output defaults to native window size at 24 fps
and 20,000,000 bytes. The final GIF encoder starts with the full target size at quality 100
and may reduce resolution and spatial quality to fit the configured byte limit; the
configured fps is never lowered and the clip is never shortened or accelerated. Because the
whole DSH window is recorded, keep secrets and unrelated private content out of view during
a take. The GIF parser validates
the complete stream, dimensions, timing and byte cap before publication. Saving is not
publication authorization.

The design is Windows x64 Desktop only. It depends on observed preview DOM structure and
on packaged FFmpeg (with `gfxcapture`), gifski and a read-only Windows window locator under
`runtime/win32-x64`; missing or incompatible runtime assets make recording unavailable.
The implementation is maintained against the OpenSpec change
[`add-computer-use-recorder`](../openspec/changes/add-computer-use-recorder/proposal.md).

## Adding a package

1. Copy the closest existing package shape (`packages/plugin-rust` for a Host-only bundle,
   `packages/plugin-admin-indicator` for a Host+Client bundle) and rename the package. For an MCP
   adapter without a Host module, keep only `package.json`, `cordis.fragment.yml`, `locale/en.json`,
   and `icon.svg` and skip the TypeScript project, build, and package-test steps; `pnpm gen` and the
   repository validation still apply.
2. Update `package.json` (`name`, `description`, `icon`, fragment, Client manifest) and
   `locale/en.json`.
3. Add the package to the root `tsconfig.json` references.
4. Run `pnpm gen` and commit the generated patches.
5. Run scoped checks for the new package and its affected callers: `pnpm build` when the package
   emits `lib/**`, `pnpm exec biome check <touched-files>`,
   `pnpm exec vitest run packages/plugin-<name>/test`, and `pnpm validate:repo`. The full
   `pnpm check` runs only for an integration batch on its pinned revision or a release tree; see
   [verification cadence](contributing.md#verification-cadence-and-measured-baseline).
6. Add a test under `test/` for each behavior the package promises.

## Development loop

One command owns a dedicated development Harness home, the build watcher, and the Web host it starts:

```sh
pnpm dev                            # the whole setup, linked from packages/setup
pnpm dev --plugin plugin-openspec   # one workspace plugin, linked from its package
pnpm dev --refresh                  # recreate the development profile, keeping its sessions
```

Before starting, the root `predev` hook runs the same sync as `pnpm dsh:update`: it resolves the
newest published stable or rc `@deepseek-ai/dsh` in the open `enginesDsh` range, rewrites the DSH,
Cordis, and Node pins, installs the lockfile, rebuilds, and regenerates the setup. Alpha and beta
releases stay opt-in.

The command resolves the Harness CLI in one order (`DSH_CLI`, then an installed Harness command line,
then `pnpm dlx @deepseek-ai/dsh@<newest published stable or rc inside enginesDsh>`), prints that line
together with the version the command reports, and prints the page URL. The registry is consulted
only for the download fallback; an installed CLI wins even when its version differs from the synced
baseline. It starts the Web host with `DSH_HOME` set to a dedicated development home, never the
live home: by default the resolved live home path plus `-dev` (`~/.dsh-dev` when the live home is
`~/.dsh`), or the path in `DSH_DEV_HOME`. A development home equal to, inside, or containing the live
home is refused. Generated CLI shims also go in the development home, so the live home is read-only to
the runner while it prepares the development profile and copies settings. The inherited
`DSH_PROFILE` and `DSH_PROFILE_DIR` are removed from the host environment.

Every start refreshes the development copy from the live home: `.credentials.yaml`, `.env`,
`AGENTS.md`, the home-level `cordis.patch.yml`, and user-level `skills/`; the Desktop profile's
top-level configuration files other than `package.json`, `cordis.patch.yml`, and `pnpm-lock.yaml`;
and the Desktop profile's current bundle selection, non-managed dependencies, and complete owner
patch. The requested workspace package is then linked from this checkout, last. The development
profile is created from the shipped `web` template when it is absent (or on `--refresh`), reconciled
when reused, and its `hmr` entry is the only patch entry the runner owns. Without a Desktop profile
the existing development profile or `web` template is the fallback. The Desktop patch remains the
base and an explicit Desktop value wins. The Web page's own language preference and preview-notice
acknowledgement are retained from the previous development patch when the Desktop copy has no value
for them, because the native Desktop shell does not expose those two Web settings. Other
development-only patch entries are replaced by the current Desktop copy.

The runner also installs and selects every commit-pinned third-party bundle declared in
[`dsh.json`](../dsh.json) under `installBundles.git` in the development profile, even when Desktop is
stale or lacks them. These recorded pins replace stale Desktop pins of the same package, stay in the
mirrored bundle order before the requested workspace target, and are not removed by the next
Desktop-authoritative reconciliation. A failed optional fetch warns and leaves the rest of
development usable. This makes `dsh-notify-me`, `answer-me-with-html`, and `huashu-design` available by default
without running `install.ps1` or writing the live home.

Session and runtime state is never copied. `sessions/`, `storages/`, `attachments/`, `cache/`,
`logs/`, `llm-deepseek/`, `.dsh-studio-backups/`, `.anonymous-user-id`,
`hindsight-export.json`, and the Desktop profile's `node_modules/`, `.plugin-manager/`, and
`pnpm-lock.yaml` stay in the live home. The Web host has no Desktop sessions; its own sessions,
storages, attachments, caches, and logs are created in the development home and persist across
`pnpm dev` launches. An older `~/.dsh/profiles/dev` from a previous version is not reused.

Before the host starts, the command runs the installer's Hindsight-only phase on Windows. Hindsight
is a machine-level daemon, so this phase still targets the live home and skips when the runtime is
already healthy; a non-interactive run prints the command instead of prompting. File isolation also
does not separate external single-consumer services: for example, a Telegram bridge enabled in
Desktop would poll the same bot from a copied Web profile. Keep such an integration disabled for the
development host or test it with `--plugin` and a separate account. `~/.agents` stays shared unless
`DSH_AGENTS_HOME` points elsewhere.

Observed behavior on DSH 0.2.2-rc.5 (installed Desktop CLI, throwaway `DSH_HOME`, live verification
2026-11-23):

| change                               | reaches the running host                                                         | session  |
| ------------------------------------ | -------------------------------------------------------------------------------- | -------- |
| Client source (`src/client/**`)      | page swaps through `/plugins/events` (0.23 s plugin mode, 2.31 s setup mode)     | survives |
| Host source (`src/host/**`)          | profile recomposition replaces the linked module in place (3.67 s, 5.90 s setup) | survives |
| new plugin, bundle selection, config | rerun the command, or `--refresh` to recreate the profile                        | restarts |

Setup mode runs `pnpm gen` before the host boots and after each plugin rebuild, because the linked setup
loads the vendored copies under `packages/setup/node_modules`; the recomposition replaces those vendored
modules too, so a Host edit still applies in place instead of restarting the host.

The `hmr` entry the command writes into the development profile keeps an empty module-watch root, so
the profile presents no second Host reload path: only the runner's trigger applies Host changes. On a
Host rebuild the runner writes the recomposition trigger and applies the latest pending Host output
in place, including the Client half of a mixed rebuild; stale review-run files are ignored.
A failed `pnpm gen` leaves the update pending and never applies stale output.

The restart path is the fallback when the trigger cannot be written.

A failed Host replacement stays inactive until the next successful rebuild; the host keeps running and
does not print the failure itself, so watch the page, fix the error, and let the next rebuild recover it.
A Client swap drops the plugin's React state. Interrupting the command stops its host and watcher trees;
to reset the development sandbox, close it and rename the development home (for example
`Rename-Item ~/.dsh-dev ~/.dsh-dev.bak-<timestamp>`). Never delete the live `~/.dsh`.
