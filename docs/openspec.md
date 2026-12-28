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
Each of those loads also appends a generated reviewer-routing block after the static guidance and
before the adapter note. Built from the current `reviewers` preferences, it names the concrete tool
for spec, lane and integration review, the preferred-first fallback order, and the redaction,
independence and no-PASS rules; it is limited to 2,048 UTF-8 bytes measured on the block alone,
while the static guidance keeps its 10,240-byte limit. `openspec-explore`, `openspec-archive-change`,
the catalog descriptions and the idle prompt carry no routing block. Before any code work, the
guidance requires fetching the latest `main` from `origin` and working only from that fresh `main`.
That PR task requires fetching the current target branch (`origin/main` or the repository default),
merging or rebasing it into the working branch, resolving every conflict, rerunning the gate and
integration review when code or the base changed, and confirming the GitHub PR is mergeable with no
conflicts. The agent opens the PR for the human owner and never merges it, enables auto-merge, or
otherwise lands it. Explore collaboration guidance is appended the same way to the loaded
`openspec-explore` body; the plugin never writes guidance into workspace files. A short always-on
`dsh-studio:change-delegation` section (order 130) points at the delivery guidance and can be hidden
with `alwaysOn: false`.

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

| Option                  | Default | Meaning                                                                                                                                                                                          |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `autoInstall`           | `true`  | Download and update the managed runtime. `false` disables managed downloads and updates; an already-validated cached selection remains usable.                                                   |
| `cacheDir`              | OS root | Absolute directory for the managed runtime, metadata, and backups. A non-absolute value is a configuration error.                                                                                |
| `executable`            | omitted | Absolute path to a native regular executable, not a symlink or shell shim (`.cmd`, `.bat`, `.ps1`), that reports a valid `--version`. Invalid values are a configuration error with no fallback. |
| `updateIntervalHours`   | `6`     | Period between managed update checks; a finite number from 1 to 168.                                                                                                                             |
| `alwaysOn`              | `true`  | When `false`, hides the always-on `dsh-studio:change-delegation` prompt section while keeping the delivered skills.                                                                              |
| `reviewers.spec`        | `codex` | Reviewer for the spec review: `codex`, `claude`, or `subagent`.                                                                                                                                  |
| `reviewers.lane`        | `codex` | Reviewer for the lane review: `codex`, `claude`, or `subagent`.                                                                                                                                  |
| `reviewers.integration` | `codex` | Reviewer for the integration review: `codex`, `claude`, or `subagent`.                                                                                                                           |

```yaml
- id: dsh-studio-openspec
  config:
    autoInstall: true
    cacheDir: <absolute-cache-directory>
    updateIntervalHours: 6
    reviewers:
      spec: codex
      lane: codex
      integration: codex
```

Add `executable` to use a native executable you manage yourself. The plugin then validates and uses
that override for Host and panel operations instead of a managed selection; it does not add the
override's directory to the Host `PATH`. An invalid override reports a configuration error and never
falls back to the managed runtime or to a global `openspec` command. An invalid `cacheDir` or
`updateIntervalHours` is also a configuration error.

To opt out of managed downloads while keeping the plugin, set `autoInstall: false`; to stop the plugin
entirely, disable its row or uninstall its bundle. `alwaysOn: false` hides only the
change-delegation prompt section.

## Reviewer preferences and routing

Spec, lane and integration reviews each have one preference under `reviewers` in the
`dsh-studio-openspec` row configuration. Each accepts `codex`, `claude` or `subagent`; a missing
`reviewers` object or field defaults every kind to `codex`, and any other value fails configuration
validation instead of silently selecting another reviewer. The setup bundle's owner defaults
explicitly select `codex` for all three kinds. A preference selects a reviewer execution tool, not
an LLM model:

| Reviewer ID | DSH tool               | Settings owned by that provider           |
| ----------- | ---------------------- | ----------------------------------------- |
| `codex`     | `subagent_codex`       | Codex model, login, approval mode         |
| `claude`    | `subagent_claude_code` | Claude model, login, permission mode      |
| `subagent`  | `subagent`             | Subagent model route and reasoning effort |

The fallback order for every review kind is the saved preference first, then `codex`, `claude` and
`subagent`, without duplicates. The Host-effective reviewer is the first candidate whose reviewer
tool is registered in the Host; for the native `subagent` backend, a registered `spawn` provider
counts as registered because its tool is normally preset-scoped. A missing preferred tool never
changes the saved preference. The delivered
guidance uses the same order and directs the agent to move to the next available tool only on
unavailability or a technical failure before a verdict, and to keep the same reviewer after a valid
verdict, including blocking findings. A fallback is disclosed with the preferred reviewer, the
actual reviewer and the reason; the work is not attributed to the reviewer that was not used. If no
reviewer tool is callable or the review cannot complete, the review stays incomplete with no PASS,
and the lead never reviews its own work as a substitute.

Before every reviewer call — Codex, Claude or Subagent, a fallback, and a repeated review round — the
agent replaces credentials, tokens, keys and secret values in the outgoing request with synthetic
markers and names the redacted categories without exposing their values. Redaction is applied again
to changed inputs and prior findings.

**Availability and saved preferences.** Availability means the reviewer backend is registered in the
Host at read time: the reviewer tool is registered directly, or for the native `subagent` backend,
its `spawn` provider is registered even when the preset-scoped `subagent` tool is not visible from
the root registry. It does not probe login, quota or an Agent preset's tool allowlist: a registered
tool with incomplete authentication remains available in the profile and a technical failure at
review time is handled by the fallback rule, while a tool registered but hidden by the current
session preset can still appear Host-effective and is not guaranteed callable. The settings view
never claims per-session callability. If the Host cannot read its tool registry, the reviewer view
reports an explicit unavailable state with an error rather than an empty list. A saved preference
whose tool is unavailable stays visible as unavailable together with the effective fallback and is
never overwritten by a fallback or by saving another reviewer field.

**Application and limits.** Changed reviewer preferences take effect on the next skill load or new
session; a skill body already loaded in a conversation is not rewritten. The generated routing is
prompt-level guidance, not an enforcement service, scheduler or approval gate: the Host does not
intercept a wrong reviewer tool call or technically enforce a reviewer's read-only boundary, and
provider permission modes are unchanged. There is no always-on reviewer section. `subagent` selects
the generic Subagent tool, not a fixed DeepSeek model: its model route and reasoning effort belong
to the Subagent provider settings and can change, so no DeepSeek route is promised. The plugin does
not install or enable Codex or Claude provider bundles; those optional providers supply the
reviewer tools.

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

## Explore guidance delivery

The plugin appends `assets/guidance/explore-context.md` to the loaded body of the delivered
`openspec-explore` skill, before the adapter note, just as it appends delivery guidance to
`openspec-propose`/`openspec-update-change`/`openspec-apply-change`. The guidance is
Explore-conditional: the skill applies it only during the official OpenSpec Explore workflow or an
explicit Explore request. It is not an always-on prompt section; the plugin's separate
`dsh-studio:change-delegation` pointer is the only always-on section.

The synthesized skill catalog lives in the plugin's private cache. The plugin never edits the cached
upstream `SKILL.md`, never writes an Explore block into a workspace's `openspec/config.yaml`, and
never modifies project files on agent steps. Normal user and project skill precedence applies: a
higher-precedence local `openspec-explore` skill wins and does not receive the plugin-owned guidance.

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

For relevant visible surfaces — client UI, a DSH component or screen, a CLI/TUI flow, or another
interface covered by `huashu-design` — prototyping is required. The lead loads `huashu-design`,
captures the current interface through `computer-use` screenshots first, and builds several distinct
prototype versions (with `huashu-design`'s direction gate) from those captures plus the project's
components and tokens. Each version closely reproduces the captured layout, spacing, controls,
typography, colours and states as if the proposed change were already in the real application.
Scratch prototypes and screenshots stay under `.tmp/answers/`; the answer-page report still embeds at
most one bounded prototype fence.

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
tick tasks, sync specs, or write workspace files. Only an authorized Archive can write.

The panel reports observational diagnostics for the managed runtime (phase, selected version and
source, and PATH exposure) and official workflow skill availability (available, missing, or locally
overridden). It never auto-repairs missing or overridden skills and never starts runtime updates.
All CLI operations use the selected absolute
executable; a runtime selection change invalidates CLI-derived reads, and responses from the previous
generation cannot populate the new one.

## Plugins-page reviewer settings and rulebook

The OpenSpec plugin row on the DSH Plugins page provides editable reviewer settings and a read-only
rulebook view. It is registered for both the setup-owned row
(`@dsh-studio/setup#dsh-studio-openspec`) and the standalone package row
(`@dsh-studio/plugin-openspec#dsh-studio-openspec`) and reads
`GET /api/plugins/dsh-studio-openspec/rules`. The route needs no live session or usable runtime, so
the page still explains the managed rules while installation is pending or the runtime is
unavailable. Its additive reviewer view reports available reviewer IDs and preferred, candidate and
Host-effective routing read from the Host tool registry; when the registry cannot be read it
reports an explicit unavailable state with an error instead of an empty availability claim. Reads
have no side effects: they write no project or profile file, acquire or refresh no runtime, and
change no reviewer preference.

Three labeled controls — `Spec review`, `Lane review` and `Integration review` — edit the `reviewers`
preferences. Selectable options include only reviewer backends currently available in the Host.
Availability is Host backend registration in this profile, not per-session callability, login state
or quota. A saved but currently unavailable preference remains visible as unavailable with its
effective fallback shown separately, and loading the page or saving another reviewer field does not
replace it. Saving uses the Host configuration form to write only the changed reviewer fields after
an explicit Save, preserving unrelated runtime options and the other reviewer preferences, and
reports success only after the Host accepts the write. A revision conflict or rejected write leaves
newer configuration untouched and lets the user discard or retry; a read-only profile or a Host
without a configuration form makes the reviewer section read-only with the reason.

The row summary and page show:

- the complete plugin-owned Explore collaboration guidance appended to the delivered
  `openspec-explore` skill body;
- the current runtime summary: phase, selected executable, version and source, private cache path,
  `autoInstall`, `updateIntervalHours`, PATH exposure, and the last error when present; and
- all four workflow rules: **Explore** uses the delivered
  `openspec-explore` skill with the Explore guidance and the literal `/openspec-explore ` draft;
  **Propose** uses the delivered `openspec-propose` skill with the plugin-owned delivery guidance and
  the literal `/openspec-propose ` draft; **Apply** uses the delivered `openspec-apply-change` skill
  with the delivery guidance and the literal `/openspec-apply-change <name>` draft only for an
  incomplete change; **Archive** uses the delivered `openspec-archive-change` skill unchanged, has no
  composer draft, and keeps the panel `Archive` action's completion and user-click authorization
  safeguards.

The rulebook and runtime summary remain available independently of reviewer availability, and Retry
after a read error re-fetches them; a missing or failed reviewer read shows its own retryable error
without hiding the rulebook. The rulebook itself is read-only: it offers no editing of workflow
rules or runtime options, writes no runtime configuration, installs or refreshes no runtime, and
installs no skills. Runtime options other than the reviewer preferences remain profile
configuration, not settings editable on this page. Disabling or removing the plugin does not install
or enable a Codex or Claude provider.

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
(`assets/guidance/delivery-guidance.md`, `explore-context.md`, and `change-delegation.md`). The
OpenSpec standalone runtime is downloaded and verified at runtime from official releases, so a
managed runtime update needs no setup release; the plugin materializes the matching official skills
from that selected CLI into its private cache and refreshes them when the selection changes.

The plugin's new runtime-management dependencies, `fflate` and `yaml`, ship inside the existing plugin
package and setup delivery. No new plugin package, setup row, market entry, or install script was
added, and all package versions still share the repository version.

## Troubleshooting

| Symptom                                                                   | What to check                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime unavailable, configuration error, or unsupported platform         | Fix `autoInstall`, absolute `cacheDir`, native `executable`, or `updateIntervalHours`; on an unsupported platform configure a native override. The panel only observes and rechecks.                                                                                                             |
| Official workflow skill is missing or overridden                          | Check whether the selected runtime is ready and review local user/project copies (a local copy wins); the plugin materializes skills from the selected CLI automatically and never overwrites local files.                                                                                       |
| Explore guidance is missing after loading `openspec-explore`              | Check whether a local user/project `openspec-explore` skill overrides the plugin-delivered skill; the panel reports the override. The plugin never writes guidance into `openspec/config.yaml`.                                                                                                  |
| `alwaysOn: false` hides the change-delegation pointer                     | Set `alwaysOn: true` or remove it to restore the always-on section; skills remain available either way.                                                                                                                                                                                          |
| Reviewer preference shows unavailable while another reviewer is effective | Availability is Host backend registration (the reviewer tool, or the native Subagent `spawn` provider); a registered backend can still fail at review time and fall back. The saved preference stays visible and is not overwritten; check the effective fallback on the OpenSpec settings page. |
| A shell still resolves a different `openspec`                             | Old shells keep their inherited environment; external terminals, aliases, functions, startup config, caches, or explicit environment overrides can also win. Open a new DSH terminal.                                                                                                            |
