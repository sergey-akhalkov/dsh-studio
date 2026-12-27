# OpenSpec

[OpenSpec](https://github.com/Fission-AI/OpenSpec) is an AI-native system for spec-driven development:
a change proposal carries its proposal, spec deltas, design, and tasks, and the workflow skills walk the
agent from proposal to implementation, spec sync, and archive. Upstream is MIT licensed, copyright (c) 2024
OpenSpec Contributors.

`@dsh-studio/plugin-openspec` is the DeepSeek Harness integration for OpenSpec. It privately manages the
official standalone OpenSpec CLI, materializes the official workflow skills from the selected CLI into
its private cache, delivers them to every session with the plugin-owned delivery and Explore guidance,
keeps Explore guidance in an existing project's OpenSpec configuration, and contributes one read-only
right-sidebar panel.

## Official workflow skills

The six official OpenSpec workflow skills — `openspec-explore`, `openspec-propose`,
`openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs`, and
`openspec-archive-change` — are delivered as on-demand catalog entries by the plugin. When a managed
CLI selection becomes available, and again after a runtime update, the plugin runs the selected
executable's `openspec init --tools dsh --scope project` in a private staging directory under
`<cacheRoot>/skill-cache/` with an isolated home environment. It validates the six generated
`SKILL.md` files and publishes them under `<cacheRoot>/skill-cache/<version>/`; it never installs or
rewrites skills in the workspace or in user-level skill directories. The loaded bodies are taken
from the selected CLI version, so the catalog is refreshed automatically with the managed runtime.

The plugin appends `assets/guidance/delivery-guidance.md` to the loaded bodies of
`openspec-propose`, `openspec-update-change`, and `openspec-apply-change`. The guidance covers scope
and consent, author/reviewer independence, model spec review before human handoff, executable tasks
and lane reviews, conformance and the full gate, integration review, GIF evidence, and the PR task.
That PR task requires fetching the current target branch (`origin/main` or the repository default),
merging or rebasing it into the working branch, resolving every conflict, rerunning the gate and
integration review when code or the base changed, and confirming the GitHub PR is mergeable with no
conflicts. Explore-specific collaboration guidance remains in the managed project context block
described below; a short always-on `dsh-studio:change-delegation` section (order 130) points at the
delivery guidance and can be hidden with `alwaysOn: false`.

Normal DSH user and project skill precedence applies. A local project or user skill can override an
official name; the plugin reports such overrides and never overwrites or deletes local files. If you
previously installed upstream skills under `~/.agents/skills`, those local copies keep precedence;
remove them when you want the plugin-delivered, guidance-augmented copies to win. The plugin runs
`openspec init` only in its private staging directory; it never initializes the user's workspace or
modifies their OpenSpec configuration for skill delivery.

## Managed runtime

The plugin manages the official standalone OpenSpec CLI privately in a per-user cache. On start, and
periodically afterwards, it discovers the newest complete stable release for the host platform from the
official `Fission-AI/OpenSpec` GitHub releases, requires the platform asset to be listed in that
release's `SHA256SUMS`, downloads the archive, verifies its SHA-256, safely extracts the executable and
license, probes the candidate with `--version`, writes an immutable versioned copy, and only then
publishes the selection. There is no automatic npm fallback and no global installation.

Supported standalone assets are Windows x64 and arm64, macOS x64 and arm64, and Linux x64 and arm64 on
glibc or musl. An unsupported platform reports the `unsupported` runtime phase; an explicit native
executable override can still be configured. Runtime requests use HTTPS GitHub release hosts only,
with bounded redirects, response sizes, archive expansion, entry count, fetch time, and version-probe
time. Archives with unsafe, duplicate, linked, or unsupported entries are rejected. A checksum mismatch
or failed version probe rejects the candidate without replacing the current selection.

### Cache roots and layout

| Platform | Default private cache root                        |
| -------- | ------------------------------------------------- |
| Windows  | `%LOCALAPPDATA%/dsh-studio/openspec`              |
| macOS    | `~/Library/Caches/dsh-studio/openspec`            |
| Linux    | `${XDG_CACHE_HOME:-~/.cache}/dsh-studio/openspec` |

An explicit absolute `cacheDir` replaces that root. The plugin keeps:

- `versions/<platform-arch[-libc]>/<version>/` with the immutable `openspec` or `openspec.exe` and its
  upstream `LICENSE` when present. Each update writes a new version directory and leaves earlier
  version directories in place.
- `state.json` with the current selection, a last-good selection, their cache-relative paths, SHA-256
  digests, and a generation number.
- `staging/` for unpublished candidates and `.lock` for serializing runtime publishers.
- `project-context/<workspace-key>/<config-key>/` for ownership metadata and configuration backups.
- `skill-cache/<version>/.agents/skills/` for the official skills materialized from the selected
  managed CLI, with `openspec/` inside the same private staging directory.

Local recovery runs at startup before any network work. It validates `current` first and then
`lastGood`: the path must stay inside the cache, be a regular non-linked file, match its recorded
SHA-256, and report its recorded version. A valid last-good copy is adopted and becomes current. If
neither validates, the runtime is unavailable until a later update succeeds. A failed update keeps a
usable selection and records the error instead of downgrading it. A malformed state record is rejected.

The interval timer checks for updates every `updateIntervalHours` (default 6). An initial update starts
asynchronously when `autoInstall` is enabled and no explicit executable is configured.

## Runtime configuration

The `dsh-studio-openspec` row accepts these options. A profile patch replaces the whole `config` object,
so restate every value the row needs.

| Option                | Default | Meaning                                                                                                                                                                                          |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `autoInstall`         | `true`  | Download and update the managed runtime. `false` disables managed downloads and updates; an already-validated cached selection remains usable.                                                   |
| `cacheDir`            | OS root | Absolute directory for the managed runtime, metadata, and backups. A non-absolute value is a configuration error.                                                                                |
| `executable`          | omitted | Absolute path to a native regular executable, not a symlink or shell shim (`.cmd`, `.bat`, `.ps1`), that reports a valid `--version`. Invalid values are a configuration error with no fallback. |
| `updateIntervalHours` | `6`     | Period between managed update checks; a finite number from 1 to 168.                                                                                                                             |
| `alwaysOn`            | `true`  | When `false`, hides the always-on `dsh-studio:change-delegation` prompt section while keeping the delivered skills.                                                                              |

```yaml
- id: dsh-studio-openspec
  config:
    autoInstall: true
    cacheDir: <absolute-cache-directory>
    updateIntervalHours: 6
```

Add `executable` to use a native executable you manage yourself. The plugin then validates and uses
that override for Host and panel operations instead of a managed selection; it does not add the
override's directory to the Host `PATH`. An invalid override reports a configuration error and never
falls back to the managed runtime or to a global `openspec` command. An invalid `cacheDir` or
`updateIntervalHours` is also a configuration error.

To opt out of managed downloads while keeping the plugin, set `autoInstall: false`; to stop the plugin
entirely, disable its row or uninstall its bundle. `alwaysOn: false` hides only the
change-delegation prompt section.

## How the CLI resolves

Host and panel operations always call the selected executable by its absolute path, never through
ambient `openspec` resolution. For a managed selection, the plugin also prepends the currently selected
managed directory to the Host process `PATH`. Newly launched DSH commands, agents, and terminals
inherit that environment and resolve the selected managed CLI. Already-running shells keep their
inherited environment and can still access retained version directories; opening a new DSH terminal
picks up the current selection.

The plugin makes no persistent `PATH`, shell-profile, or external-terminal changes and does not modify
the existing global npm OpenSpec 1.15.0 installation or its shims. Shell aliases, functions, startup
configuration, command caches, and explicit environment overrides can still change resolution. A shell
outside DSH, or one started before the selection changed, can therefore still resolve a different
`openspec`. An explicit native `executable` override leaves the Host `PATH` unchanged as well.

A runtime selection change invalidates CLI-derived panel reads. A Host operation bound to the previous
generation fails as stale, and a response produced before the change cannot populate the new
generation.

## Projects and configuration

OpenSpec keeps its project-local model: a workspace's own `openspec/` root owns its specs and changes,
and this setup has no global or shared spec root. The plugin never creates a missing workspace
OpenSpec root or configuration file and never initializes the user's project. It runs the selected
CLI's `openspec init --tools dsh --scope project` only inside its private skill-cache staging
directory to materialize the delivered skills. When you want a workspace root, run the official
tooling yourself as an explicit action; the managed CLI is available to newly launched DSH terminals
through the PATH exposure above.

## Explore context

For a workspace that already has an OpenSpec root, the plugin maintains one marked, plugin-owned block
in the `context` string of an existing project configuration. It uses `openspec/config.yaml`, or
`openspec/config.yml` only when `config.yaml` is absent. A missing root or missing configuration is
`skipped`; the plugin never creates one. It edits only the `context` field of that existing file (adding
the field to an existing configuration mapping when needed) and never edits skill files or other
project files.

The exact block markers are:

```text
<!-- dsh-studio:openspec-explore:begin -->
policy-revision: 1

<Explore-conditional guidance>
<!-- dsh-studio:openspec-explore:end -->
```

The guidance is Explore-conditional: it applies only during the official OpenSpec Explore workflow or
an explicit Explore request and is ignored in other workflows. The managed context block itself is
never an always-on prompt section; the plugin's separate `dsh-studio:change-delegation` pointer is
the only always-on section.

The manager preserves existing user context, comments, field order, unrelated values, untouched bytes,
BOM, and line endings. It changes only the context scalar and revalidates that every unrelated parsed
value is unchanged. The source configuration and resulting context are bounded at 1 MiB and 50,000
UTF-8 bytes respectively.

The manager rejects without overwriting:

- invalid or unsupported YAML: parse errors, duplicate keys, aliases, merge keys, custom tags, a
  non-mapping root, a duplicate or ambiguous `context` key, or a non-string `context`;
- unsafe targets: symlinks or reparse points, hard-linked or non-regular configuration files, paths
  resolving outside the workspace, or a configuration identity that changes during the operation;
- incomplete, duplicated, or out-of-order managed markers, or a managed block that was edited outside
  the plugin or has no matching ownership metadata;
- invalid UTF-8, a source or result above 1 MiB, or an existing or resulting context above 50,000
  UTF-8 bytes;
- a lock, backup, or ownership-metadata failure. Backups and metadata are written outside the project
  before replacement; a failure prevents the configuration from being replaced.

Ownership metadata (`meta.json`) and content-addressed backups of the complete pre-change
configuration (`backups/<content-hash>.yaml`) live outside the project at
`<cacheRoot>/project-context/<workspace-key>/<config-key>/`. `<cacheRoot>` follows the resolved
`cacheDir`. Configuration sync needs no CLI or network access.

Writers serialize on a per-configuration lock in the operating system's temporary directory, keyed by
the configuration identity, so different cache roots still coordinate on the same project config. The
lock wait is bounded by the sync timeout and a stale lock expires after ten minutes. The manager
re-resolves the configuration identity and rechecks the bytes before an atomic replacement.

The Host updates context from the optional `agent/pre-step` hook. One coalesced attempt per workspace
is awaited before `next()`, is bounded to five seconds, and never blocks an agent step when it fails or
times out. Successes (`updated` and `unchanged`) recheck after five minutes; skipped or failed attempts
back off for thirty seconds. The workspace is re-resolved on each step, and attempts are reused across
concurrent callers. No CLI or network operation runs for this work.

The panel reports the confirmed workspace's context state: `not-checked`, `updated`, `unchanged`,
`skipped`, `error`, or `unavailable`, with a message and, when known, the config path, backup path,
policy revision, and update time. Browsing, Retry, and draft insertion never write context. After a
reported prerequisite is fixed, context is attempted again on a later step after the backoff; Retry
only re-reads observation.

Removing or disabling the plugin leaves the managed block in the project, the backups and ownership
metadata in the cache, and all user skills in place. There is no automatic rollback or cleanup.
Restoring the old context is an explicit, separate manual action: remove the marked block from the
configuration or restore the desired context from one of the content-addressed backups, taking care
not to overwrite unrelated later edits. The plugin does not perform that restoration for you.

## Explore collaboration and optional reports

For a substantive investigation in Explore, while collaboration is active, the current DSH model and
Codex each investigate independently and draft:

- The lead starts one fresh, read-only, text-only `subagent_codex` call with the same user task
  verbatim in its original language after secret redaction, framed directly as the user's request. Give
  Codex only the minimal user-visible conversation context needed to understand it — no lead-gathered
  facts or evidence pack, research conclusions, preferences, rankings, analysis, or draft.
- While Codex works, the lead independently investigates and forms its own draft without reading
  Codex's answer. After both drafts exist, the lead compares them against verified evidence and merges
  the best ideas from both into one lead-owned proposal, preserving disagreements, trade-offs, and open
  questions. Pure lookups and minor clarifications that leave the draft unchanged may be answered
  directly.
- A substantive follow-up uses a fresh `subagent_codex` call with the new request and only the minimal
  user-visible context needed to understand it. It carries no accumulated research or draft and never
  uses `send_message`. The lead revisits its own draft independently and merges again.
- Before every call, credentials, tokens, keys, and other secrets are replaced throughout the request
  and minimal context with synthetic markers; tell the user which categories were redacted without
  repeating the values. If Codex is unavailable, fails, times out, or returns no usable answer, state
  the limitation and provide the lead's own evidence-based draft without attributing it to Codex.
- Present the complete usable Codex draft verbatim beneath one line naming Codex, then the separately
  identified lead-owned merged proposal and which material Codex ideas were adopted. Never attribute
  the lead's synthesis or reports to Codex. Keep verified evidence, proposals, and open questions
  distinct.
- `stop explore collaboration`, `stop change delegation`, or `normal mode` suspends Codex collaboration
  for the rest of the session until the user explicitly resumes it. Continuing the discussion or
  reinvoking Explore does not resume it. Page controls are independent. Explore codex collaboration
  never implements, writes files through Codex, installs anything, renders reports through Codex, or
  issues review verdicts.

Optional reports and prototypes are Explore guidance, not an always-on prompt section. When pages are
active, the user has not asked for plain text only, and the resolved `answer-me-with-html` skill
provides a compatible policy for offline rendering, workspace-confined writes, and bounded prototypes,
the lead authors one self-contained HTML report per substantive investigation. Local user or project
skill precedence is preserved. An explicit page or visual-explanation request takes precedence for
that reply; fact lookups, unchanged minor clarifications, and suspended pages stay in text. `stop
answer pages` suspends automatic pages independently for the rest of the session.

The lead is the only report author. Report writes are confined to the draft and HTML under
`<workspace>/.tmp/answers/` and renderer state under `<workspace>/.tmp/answers/.am`, with the renderer
run offline, its update check disabled, the draft passed by path with an explicit output path, and no
automatic open. Drafts, visible content, and embedded source are sanitized, and reports are checked for
readability, fidelity, state coverage, and return paths where inspection is available. If the skill is
missing or incompatible, the runtime unsupported, or rendering fails after the permitted retries,
preserve the chat answer and any previous report, state that no report was produced, and omit stale
links and cards. Prototype rules, sanitization, verification, and fallbacks are detailed in
[answer-pages.md](answer-pages.md). This integration does not modify `packages/plugin-answer-page`.

## Panel

[`packages/plugin-openspec`](../packages/plugin-openspec) contributes one native right-sidebar tab.
It browses the workspace's active and archived changes, accepted capability specs, specification
history, and git provenance. It is read-only except for the authorized `Archive` action on a
completed change with the existing safeguards. See
[plugins.md](plugins.md#openspec-panel) for the views, routes, and archive behavior.

The `Explore` and `Propose` actions and the change view's `Apply change` action insert literal composer
drafts without submitting: `/openspec-explore `, `/openspec-propose `, and
`/openspec-apply-change <name>`. There is no change picker and no new command; `/openspec-apply` was
removed. Browsing, Retry, and draft insertion never initialize projects, install skills, validate or
tick tasks, sync specs, or write context. Only an authorized Archive can write.

The panel reports observational diagnostics for the managed runtime (phase, selected version and
source, and PATH exposure), Explore context state for the confirmed workspace, and official workflow
skill availability (available, missing, or locally overridden). It never auto-repairs missing or
overridden skills and never starts runtime updates. All CLI operations use the selected absolute
executable; a runtime selection change invalidates CLI-derived reads, and responses from the previous
generation cannot populate the new one.

## Plugins-page rulebook

The OpenSpec plugin row on the DSH Plugins page provides a read-only settings and rulebook view. It is
registered for both the setup-owned row (`@dsh-studio/setup#dsh-studio-openspec`) and the standalone
package row (`@dsh-studio/plugin-openspec#dsh-studio-openspec`) and reads
`GET /api/plugins/dsh-studio-openspec/rules`. The route needs no live session or usable runtime, so
the page still explains the managed rules while installation is pending or the runtime is
unavailable.

The row summary and page show:

- the exact managed Explore context block: its begin and end markers with
  `<!-- dsh-studio:openspec-explore:begin -->` and `<!-- dsh-studio:openspec-explore:end -->`,
  `policy-revision: 1`, and the complete guidance text;
- policy synchronization facts: the optional Host `agent/pre-step` hook before `next()`, the
  five-second bound, the five-minute success recheck, and the thirty-second failure backoff;
- the current runtime summary: phase, selected executable, version and source, private cache path,
  `autoInstall`, `updateIntervalHours`, PATH exposure, and the last error when present; and
  - all four workflow rules: **Explore** uses the managed project context, the delivered
    `openspec-explore` skill with the literal `/openspec-explore ` draft;
    **Propose** uses the delivered `openspec-propose` skill with the plugin-owned delivery guidance and
    the literal `/openspec-propose ` draft; **Apply** uses the delivered `openspec-apply-change` skill
    with the delivery guidance and the literal `/openspec-apply-change <name>` draft only for an
    incomplete change; **Archive** uses the delivered `openspec-archive-change` skill unchanged, has no
    composer draft, and keeps the panel `Archive` action's completion and user-click authorization
    safeguards. The project-wide Explore block is inactive outside Explore.

The view is read-only: it offers no editing controls, writes no configuration, installs or refreshes
no runtime, installs no skills, and triggers no context synchronization. Loading it, or Retry after
a read error, only fetches the rulebook description again. Runtime options remain profile
configuration, not settings editable on this page.

## Dependencies dashboard

OpenSpec appears in the Dependencies inventory as one unpinned managed-runtime presence row,
`openspec-runtime`, observed from the OpenSpec plugin's runtime service. It is not detected from
ambient `PATH` and is not a global npm prerequisite. The Dependencies tab does not install or update
OpenSpec and does not run its refresh; a managed runtime update becomes observable there without a
setup release. The existing `/openspec-explore` prompt handoff, assessment, preview, copy, and
non-submission behavior is unchanged. See
[plugins.md](plugins.md#dependencies-dashboard).

## Install and remove

The plugin is part of the full setup bundle, so `install.ps1` or installing `@dsh-studio/setup` from
Discover enables it. To install only this plugin, use its own entry in Discover, or install a
commit-pinned git specification with the application fully quit:

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-openspec"
```

Use either the full setup or the individual plugin for this package, never both: installing both
mounts the same row twice. Restart DeepSeek Harness after installing so the profile recomposes with
the new row.

Disable the row in the profile's own `cordis.patch.yml`:

```yaml
- id: dsh-studio-openspec
  disabled: true
```

or uninstall the plugin bundle. Disabling or removing releases the plugin's Host `PATH` contribution
and stops runtime/context work. It does not delete the workspace `openspec/` root, the managed context
block, its backups or ownership metadata, user skills, or the private runtime cache. The existing
global npm OpenSpec installation is also left untouched; manage it separately if you no longer want it.

## Repository provenance and updates

The repository no longer vendors upstream OpenSpec skill files, a provenance lock, or `pnpm
openspec:update`. It keeps the handwritten plugin-owned guidance assets
(`assets/guidance/delivery-guidance.md` and `change-delegation.md`). The
OpenSpec standalone runtime is downloaded and verified at runtime from official releases, so a
managed runtime update needs no setup release; the plugin materializes the matching official skills
from that selected CLI into its private cache and refreshes them when the selection changes.

The plugin's new runtime-management dependencies, `fflate` and `yaml`, ship inside the existing plugin
package and setup delivery. No new plugin package, setup row, market entry, or install script was
added, and all package versions still share the repository version.

## Troubleshooting

| Symptom                                                           | What to check                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime unavailable, configuration error, or unsupported platform | Fix `autoInstall`, absolute `cacheDir`, native `executable`, or `updateIntervalHours`; on an unsupported platform configure a native override. The panel only observes and rechecks.                                                                 |
| Official workflow skill is missing or overridden                  | Check whether the selected runtime is ready and review local user/project copies (a local copy wins); the plugin materializes skills from the selected CLI automatically and never overwrites local files.                                           |
| Explore context is skipped or reports an error                    | Verify the workspace has its own `openspec/` root and existing `config.yaml`/`config.yml`, then fix the reported YAML, marker, ownership, path, permission, size, or cache issue. Retry reads only; the next eligible agent step retries the update. |
| `alwaysOn: false` hides the change-delegation pointer             | Set `alwaysOn: true` or remove it to restore the always-on section; skills remain available either way.                                                                                                                                              |
| A shell still resolves a different `openspec`                     | Old shells keep their inherited environment; external terminals, aliases, functions, startup config, caches, or explicit environment overrides can also win. Open a new DSH terminal.                                                                |
