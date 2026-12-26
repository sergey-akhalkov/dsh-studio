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
  `disabled: false`. The Telegram bridge row ships disabled from the setup's owner defaults; the
  field remains for standalone bundles that must stay installable without paying a per-step cost.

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

The adapter capability remains available, but the setup no longer uses it: a bundle may ship a Host
module that contributes guidance while the server itself is configured elsewhere. That is the shape
of [`packages/plugin-serena`](../packages/plugin-serena): one guidance row mounting its own module,
the `serena-discipline` skill and the always-on trigger, and no adapter row. The setup's
`dsh-studio-mcp-lazy` row configures only `serena`; a standalone user adds a lazy entry or a static
adapter row. A bundle that owns its server may still combine the two row shapes: the adapter row
mounts the approved package and the guidance row mounts its own module, and the rows stay
independent.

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

A server that should stay dormant until the model needs it has its own bundle instead of a static
adapter row: [`packages/plugin-mcp-lazy`](../packages/plugin-mcp-lazy) mounts no per-server tools and
reaches configured stdio servers through `mcp_tools` and `mcp_call`, so the model-facing tool set
never grows with the server count. See [lazy-mcp.md](lazy-mcp.md).

## Host-only behavior bundle

A Host-only bundle that changes runtime behavior rather than adding skills or UI needs the standard
package shape (`package.json`, a fragment row, `src/host/index.ts`, tests, locale, icon). Its `apply`
registers lifecycle listeners and keeps module scope free of side effects; it ships no Client half and
no prompt section. [`packages/plugin-loop-guard`](../packages/plugin-loop-guard) is the reference: it
observes `llm/stream` and `session/event`, delivers recovery through agent steering and cancellation,
and carries its documented defaults in the fragment row. Its behavior is documented in
[loop-guard.md](loop-guard.md).

## Telegram bridge

[`packages/plugin-telegram`](../packages/plugin-telegram) is a Host-only external-transport bundle:
one private Telegram forum group with a topic per root session. It mirrors streamed assistant
messages and error notices, echoes each direct GUI prompt once as a quoted `You:` message with an
at-most-once durable watermark, carries actionable question and approval messages, admits remote
prompts and `/stop`, and starts a root session from `/new <idea>` in the General topic — recording
the Host's returned session id, verifying durable admission before the confirmation, and stopping
with one General recovery notice on an ambiguous create. It also announces each new root session in
General with one **Open** action and imports the session's prior conversation when the owner selects
it; the `/new` session is the exception — its command confirmation is the only new-session message
and no General notice is sent. A per-topic history cutoff and a durable per-session import watermark
keep that import ordered and at-most-once, and topics that predate the change are not backfilled.
Imported messages use the same shared group budget as live traffic (about 20 sends a minute), and
each part of a split message takes one slot. It long-polls the Bot API
over HTTPS and opens no inbound listener. Its `apply` registers the session observer, the
`session/created`, `session/event`, `agent/error`, and `workspace/session-archived` listeners, and
both answerer waterfalls with `{ prepend: true }`; no Client half or prompt section ships. The setup bundle mounts
`dsh-studio-telegram` with `disabled: true`, and a profile patch enables it with the machine-local
token, owner id, group id, and `instanceId`. One instance is one bot and one private group: never
share a token between machines, and two distinct bots in one group fail the owner-and-bot-only
audience check. A pre-instance state file is adopted only when its stored bot, owner, and group ids
are all present and match; otherwise delivery stays suspended until `/start`; changing the instance
id or group id also requires `/start`, changing the token or owner resets routing, and the token or
state file is never copied between machines. The served group must contain only the owner and the
bot, and the owner binds it with `/start`. The full security model, setup, limits, shared-token
`409` backoff, migration, and the pending live transport spike are in [telegram.md](telegram.md).

| Bundle                                                       | Row                   | Setup default | Guide                      |
| ------------------------------------------------------------ | --------------------- | ------------- | -------------------------- |
| [`@dsh-studio/plugin-telegram`](../packages/plugin-telegram) | `dsh-studio-telegram` | disabled      | [telegram.md](telegram.md) |

| Key              | Default  | Meaning                                                                                                                   |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `enabled`        | omitted  | Optional mirror switch; omit it. The setup ships the row `disabled: true`, and an explicit `false` keeps the bridge inert |
| `token`          | —        | Bot token from @BotFather; never committed or logged                                                                      |
| `ownerId`        | —        | Numeric Telegram user id of the only human member                                                                         |
| `chatId`         | —        | Numeric private forum group id (negative)                                                                                 |
| `instanceId`     | —        | Machine-local instance name; one bot and group per instance                                                               |
| `pollTimeoutSec` | `30`     | `getUpdates` long-poll timeout, capped at 60                                                                              |
| `debounceMs`     | `400`    | Reserved; currently unused — typed text is admitted immediately                                                           |
| `maxTextChars`   | `3500`   | Per-part assistant-message/completion budget; longer text is split, capped at 4096                                        |
| `approvalWaitMs` | `120000` | Bounded approval wait before the fail-closed outcome                                                                      |
| `questionTtlMs`  | `900000` | How long an actionable question message stays answerable                                                                  |

## Answer pages

[`packages/plugin-answer-page`](../packages/plugin-answer-page) is the DSH adapter over the separately
installed native `answer-me-with-html` bundle. It shadows that bundled skill candidate at rank 550
(user and project skills at 500 still win), supplies this repository's DSH catalog description, and
appends the deployment policy to the installed upstream `SKILL.md`; its resource base points at the
installed upstream skill directory so `scripts/am.mjs` and the upstream references resolve. It ships
no upstream bytes, renderer, tool, or Client half, and lists no skill while the native bundle is
absent. The plugin also registers one short always-on system-prompt section
(`dsh-studio:answer-page`, order 140) that triggers a page for a diagram-shaped or explicitly requested
reply, deferring automatic Explore exclusions to the Explore guidance. The section is bounded by a 150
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
and dependency tools; Serena is optional for symbol-level work, and no tool is installed without
approval. Acceptance evidence: [refactoring-method-acceptance.md](refactoring-method-acceptance.md).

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
run, written under `.dsh/workflows/drafts/`; promotion invokes `openspec new change <name>` through
the Harness shell, so the normal intake decides the spec before implementation. The lead makes every
GitHub write, marked `<!-- dsh-studio:change=<name> -->` and skipped on a rerun (a legacy
`<!-- dsh-setup:change=<name> -->` comment counts as the same marker); a subagent writes
only its own draft directory. The run needs an authenticated `gh` and the `openspec` CLI, and stops
with one line naming the remedy when either is missing. Acceptance evidence:
[issue-triage-acceptance.md](issue-triage-acceptance.md).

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
without writing anything to GitHub.

**The scheduled run.** The cadence is the `retro` job in the automation registry
(`.dsh/backlog.json`), which ships **disabled by default** with the rrule
`DTSTART:20260101T010000Z` + `RRULE:FREQ=DAILY` (daily 01:00 UTC) and cap `3`; the backlog bootstrap
or sync turns it into one Harness task. The setup itself installs no timer, so a profile without the
backlog bundle keeps the manual weekly task. Before enabling the `retro` job and running bootstrap
or sync, the owner must disable the old weekly `session-retro` task; the automation never edits or
disables it, reports it once, and withholds the daily `Backlog: retro` task while that old weekly
task is active. The first run covers retained eligible history; every later run covers `[previous
cutoff, run time - 24 hours)`. A session is eligible only after 24 hours without activity, and a run
that failed or was interrupted reuses its pending window instead of moving the cutoff. The retro
job reads evidence from the owner's main checkout and keeps its progress in the main checkout's
`.dsh/session-retro` even when the run itself happens in the automation checkout.

**Evidence and publication.** The skill calls `session_retro_evidence` once with the frozen window
and the processed positions. The Host returns one digest bounded at 32 KiB: explicit coverage per
source, bounded direct-owner excerpts, review-finding counts, checkpoints, and change context. It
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
gap, or an incomplete window does not count; an empty but complete window does. An open issue
awaiting backlog release closeout does not count as quiet and is not closed: pending release is
recognized from the configured completion label or a confirmed implementation merge recorded in
backlog state, including an interrupted label update, and the exclusion ends once release closeout
completes, so a released issue reopened by a recurrence closes after four new quiet windows. At most
three new issues are created per window, including retries, and overflow or withheld candidates are reported
only in the private run report; the configured `retro.cap` is frozen into the pending window at
preflight and applies through its retries. The only public write scope is retro issues and their
comments, labels, and open/closed state in the repository reported by
`gh repo view --json nameWithOwner` in the main checkout.

**How to stop.** Disable the `retro` job in `.dsh/backlog.json` and run `sync` (which removes the
`Backlog: retro` task), or delete that task, and set the row back to `disabled: true`. Existing
issues keep their evidence and history.

Coverage lives in [`packages/plugin-session-retro/test`](../packages/plugin-session-retro/test): the
window and digest against a fake session-query service, the skill text, and the publication plan
against an in-memory `gh` stub (pagination, comment-only and closed matches, `Fixes` versus `Refs`,
the create cap, recurrence labels, quiet closes, replay, a lost create response, and an
interrupted write).

## Backlog automation

[`packages/plugin-backlog`](../packages/plugin-backlog) is a Host-only bundle that turns approved
issues into reviewable change pull requests and merged changes into batches. It ships one row,
**disabled**, and no timer of its own.

| Bundle                                                     | Row                  | Setup default | Guide                                          |
| ---------------------------------------------------------- | -------------------- | ------------- | ---------------------------------------------- |
| [`@dsh-studio/plugin-backlog`](../packages/plugin-backlog) | `dsh-studio-backlog` | disabled      | [backlog-automation.md](backlog-automation.md) |

The machine-local registry `.dsh/backlog.json` declares the four discovery jobs (triage,
retrospective, exploratory, refactoring), the implementation job, the optional dependency-update and
daily release jobs, and exactly one monitor, each with its labels, caps and schedule. A bootstrap
creates one Harness task per enabled job plus the monitor
inside one dedicated clean automation checkout and copies the registry there; the owner's main
checkout is not written, and its `.dsh/backlog.json` stays the source the bootstrap reads. Every
automation write is authored by the GitHub App whose private key lives in a profile secret, never in
the repository, so the owner's own credentials are never used and the app cannot approve its own pull
request. The owner approves with a standard GitHub review: the Host signs an approval receipt for the
plan digest of that exact approved commit, the archive gate refuses a receipt whose digest differs
from the current `PASS`, and one approval of the implementation head H1 authorizes archiving H1 and
merging its verified archive-only successor H2 while that H1 approval remains valid; H2 is never
presented for a second approval, and repository protection that would dismiss H1 blocks the
transition. The read-only owner board lists both pull requests of a change, its state and the next
owner action. Full setup, limits and rollback are in
[backlog-automation.md](backlog-automation.md).

The same bundle carries the issue-driven OpenSpec lifecycle: authenticated owner stage labels
(`openspec-explore`, `openspec-propose`, `openspec-apply`, and their done/ready status labels),
one persistent `new_once` session per participating issue with an optional Host-written `sessionId`
routing marker, shared-change coordination, direct apply entry, one owner approval of the
implementation head H1 that authorizes the verified archive-only H2 merge without a second
approval, and release pull-request updates in place. The row remains disabled until explicit
owner activation after #55 closes; installation creates no schedules.

The optional daily `release` job ships **disabled** by default with id `release`, skill
`backlog-release`, `cap: 1`, and the recurrence `DTSTART:20260101T061500Z` /
`RRULE:FREQ=DAILY` (daily 06:15 UTC). The `backlog_release` Host tool provides read-only `plan`
before activation plus guarded `prepare`, `publish`, and `status`; automated releases consume
tracked `docs/release-notes/v<V>.md`, push only the validated release commit through the GitHub App
after the complete local gate, and leave tags, Pages, GitHub Releases, and issue closeout to the
existing CI workflow. Enabling it is an explicit owner act on one designated machine after #55 and
the prerequisite backlog automation are verified; set `enabled: true` for the `release` entry in
`.dsh/backlog.json` and run a `backlog_admin` bootstrap or sync to create or update its scheduled
task. The plugin row stays disabled and installation creates no release task; disabling the job
and running sync removes the owned task as the kill switch for new initiation while
reconciliation of an already accepted release continues. Recovery, the two-hour escalation, and
rollback are documented in [backlog-automation.md](backlog-automation.md) and
[releasing.md](releasing.md).

### Performance tuning

The `performance-tuning` discovery job ships **disabled** by default with skill
`backlog-performance-tuning`, rrule `DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY`, and cap `1`.
Enabling it requires the `performance-optimization` label, the installed `openspec-explore` method,
and the `performance_evidence`, `performance_window`, and `backlog_publish` tools; the existing
registry label map is unchanged and the label is passed as a draft label. The required label is the
exact lower-case `performance-optimization`; preflight reports a case variant as a rename. If
`labels.approval`, `labels.explore`, `labels.propose`, or `labels.apply` equals it case-insensitively,
the enabled job stops with the configuration as the remedy before any token or label inventory call,
and a draft carrying an owner label is refused. Install adds no task;
bootstrap creates exactly one `Backlog: performance-tuning` task in the automation checkout and sync
updates or removes only its owned task.

Each run claims its derived daily UTC window and collects one bounded, read-only evidence bundle
from the bound main project through the observability evidence service; the caller must carry the
scheduled-job marker and the job must be enabled. The seven read-only sources are sessions,
workflows, reviews, builds, tests, CI, and interactions. Available sources preserve provenance;
missing or unavailable sources remain explicitly `unknown` rather than zero, and no transcript,
session id, path, or quote enters a public finding. Investigation is read-only, uses passive
analysis or re-analysis, and permits at most one isolated reproduction of the selected candidate
with up to three repetitions and a five-minute experiment budget inside the 30-minute investigation
budget, using a throwaway environment and never disturbing live reviews or production services.

Ranking keeps confirmed and estimated owner wait, engineering task-minutes, and native resource
impacts separate and selects one mode (`confirmed`, `estimated`, or `insufficient`) for the whole
comparison. Initial calibration values are 1 current observation, 3 independent direct observations
within seven days, 10 per side for comparative claims, 20 per side for statistical claims, 80%
coverage, at most 25% relative uncertainty, and `Q`/`A` of at least 2 for an optimization
publication. These values live in one tested policy constant; the job ships disabled so they can be
calibrated on representative samples later. Calibration status: representative independent workload
samples are not yet available (only repository fixtures and synthetic measurements exist), so no
threshold change is justified and the initial values stay; unavailable source areas such as builds,
tests, CI timing, or interaction evidence remain explicitly unknown with their coverage limitation,
and the private report records the investigation cost and uncertainty. Only a verified optimization is published as an
optimization, preferring it over an actionable measurement gap; missing telemetry alone, an
unsupported cause, or a failed evidence gate produces a quiet window with no issue.

At most one public finding is published per observation window through the Host publisher with the
`performance-optimization` label. The bound main project is only the read-only measurement source:
the window journal `.dsh/backlog/performance/<UTC>.json` and the shared publisher record
`.dsh/backlog/publications/performance-tuning.json` live in the automation checkout. Before the
first write the Host freezes the full selection, occurrence bound to the window key, canonical
fingerprint, and exact body/metadata digests; `backlog_publish` checks that frozen intent and the
concrete operation kind before any token or GitHub call. Enabling the job also fails when
`labels.approval` equals `performance-optimization` case-insensitively, before any label inventory
or publication call. Freezing atomically stores the verified safe body and labels with the digests so
a fresh session can replay the exact draft; a trailing-space title is refused. The draft passes the
existing sanitizer; a pre-write sanitizer refusal moves the window to terminal `rejected`, keeps the
selection and reason privately, sends nothing, and lets the next scheduled window proceed. The next
window also proceeds after a criteria conflict with an existing same-fingerprint issue. One occurrence comment is added
only for a new unconfirmed occurrence; a confirmed occurrence or reconciled lost create adds none.
A confirmed `published` window and a `quiet` window are terminal; an uncertain GitHub result stays
`pending` and retries the same frozen intent. Claiming an unfinished window resumes it: `claimed`
continues with the owner attempt, `pending` replays the same frozen intent, while the explicit
`recover` action is only for missed recurrence periods when no claimed or pending window exists and
writes `discarded` cursor marks atomically without touching existing outcomes or publishing. Follow-up verification
compares comparable subsequent observations and never auto-closes an issue or grants approval.

To stop the job, disable `performance-tuning` in `.dsh/backlog.json` and run `sync`; this removes its
owned task while historical issues, private window records, and unrelated schedules remain. A
package downgrade follows the setup's existing rollback procedure. Enabling the job in a real
profile, creating the label, and the first production-publishing run remain owner decisions.

### Tokenomics

The `tokenomics` discovery job ships **disabled** by default with skill `backlog-tokenomics`, rrule
`DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY` (daily 04:00 UTC), and cap `1`. The backlog row stays
disabled while issue #55 restricts activation; install creates no schedule and tokenomics
activation remains independent of `performance-tuning` and other optional discovery jobs. Enabling
the job requires the owner-provisioned exact lower-case `tokenomics` label, the
`backlog-tokenomics` and installed `openspec-explore` skills, and the `tokenomics_evidence`,
`tokenomics_window`, and `backlog_publish` tools through the observability evidence service. The
label is passed as a draft label and the existing registry label map and job keys are unchanged.
Preflight reports a case variant as a rename, requires the exact label without creating it, and
stops with the registry configuration as the remedy when `labels.approval`, `labels.explore`,
`labels.propose`, or `labels.apply` collides case-insensitively. Missing `.dsh/tokenomics.json`
permits resource analysis. Bootstrap creates exactly one `Backlog: tokenomics` task with a
fresh-session target in the automation checkout and the bound main-project context; repeated
bootstrap is idempotent and sync updates or removes only its owned task.

Each run claims its derived daily UTC window, resumes claimed or pending occurrences, replays a
terminal `quiet`, `published`, or `withheld` outcome without reconsidering selection, and treats
multiple unmatched missed recurrences as ambiguous with a remedy. Collection uses the bounded
read-only `tokenomics_evidence` tool over the bound main project and explicit half-open selectors
`current` `[T-24h, T)`, `previous` `[T-48h, T-24h)`, `recent` `[T-7d, T)`, and `historical`
`[T-30d, T)`, with attempt, route, component, and outcome coverage explicit. It preserves
`billed`, `estimated`, and `resource` modes separately: confirmed attributable charges take
precedence over estimates, four components (`inputTokens`, `cacheReadTokens`, `cacheWriteTokens`,
`outputTokens`) are priced independently as `(I * Pi + R * Pr + W * Pw + O * Po) / 1000000`, and
`totalTokens` is never a pricing input. Absent fields, invalid counts, and unknown prices leave the
complete estimate unknown; explicit zeros contribute zero and are never substituted for missing
data. The execution route comes from `assistant/message.data.message.source`, not a title route,
and a sentinel such as `codex-default` stays unresolved without explicit evidence or an applicable
owner tariff. Subscription allocation requires the fixed amount, `allocationBasis`, complete
`[billingPeriodFrom, billingPeriodTo)`, positive `billingPeriodQuotaUnits`, and compatible task
quota units; it is only an allocation and never a confirmed payment saving. Unsuccessful
attempts, retries, cancellations, rework, and attributed children count once; copied prefixes,
ambiguous attempts, unlinked children, and work outside episodes remain explicit separate
categories. Effectiveness uses `CostPerVerifiedResult` over comparable seven- to thirty-day
cohorts with a completed episode and verified `done` checkpoint; zero verified results or
incompatible bases stay unknown. Cohort efficiency and component coverage use the same start-time
eligible episodes, so incomplete crossing work stays a separate window diagnostic. Confirmed charge
populations and measured routes or attributed attempts must match in both directions before monetary
effectiveness is complete; an extra unmatched charge leaves monetary effectiveness unknown beside
native resource metrics. Overlapping general and route-detail charges that reference the same
expenses count once; when references and totals cannot prove duplication or independence, monetary
effectiveness stays unknown and no combined total is fabricated.

Initial policy is one tested constant: 1 current observation, 3 independent direct observations
within seven days, 10 per side for comparative claims, 20 per side for statistical claims, 80%
coverage, at most 25% relative uncertainty, 7- to 30-day effectiveness horizons, a 30-minute
investigation budget, one isolated experiment, up to three repetitions, and a five-minute
combined experiment budget. Ranking uses current exposure and conservative daily saving within
comparable populations, counts actual current-window eligible firings (not matched sample size) for
confirmed current exposure, and sums comparative per-episode cost differences over those current
executions while keeping the median difference as the comparative metric. Comparability uses the
actual measured population and basis rather than signal id, so different signals over one measured
population and resource basis rank together while truly different populations remain incompatible. It prefers controlled,
comparable, historical, then demonstrably attainable
budget baselines, and requires preserved verified and overall completion, failures/cuts, active
time p50/p90, verification, owner autonomy, and process effort. Scorecards establish association
only; unavailable material guardrails block a verified optimization. Research sessions,
descendants, and experiment activity are excluded from every workload window and accounted
separately through their own cutoff with a partial flag. The investigation never installs
dependencies, edits production files or configuration, adds instrumentation, starts production
workflows, rebuilds live, creates a change, commits, or approves work, and skips experiments when a
live review or production intervention would be needed. Calibration status: representative
independent workload samples are not yet available, only synthetic fixtures; thresholds remain
unchanged and unsupported comparisons stay unknown.

The canonical public titles are `[Tokenomics][Optimize] <component> - <stable mechanism>` and
`[Tokenomics][Measure] <component> - <missing measurement>`. Both finding types use the
owner-provisioned `tokenomics` label and an eight-section body in fixed order: expected daily
impact, selection rationale and anonymized comparison, measurement evidence, mechanism or
measured gap, direction or smallest measurement, acceptance criteria and verification,
quality/speed/verification/autonomy/privacy guardrails, and related work. Recurrence preserves
that order with previous/current/delta metrics. Measurement gaps require measured exposure, the
exact missing relationship or measurement, a specific blocked decision, checked existing
sources, bounded acceptance criteria, and explicitly unknown recoverable savings; missing
tariffs or telemetry alone create no issue. Existing issues, pull requests, active changes,
private records, and performance findings with a different fingerprint are reconciled before
selection. Reconcile with the latest confirmed follow-up verdict for the identity before merged,
archived, or implemented flags: improved suppresses action, pending keeps the existing issue
unchanged, and missed-target or regressed findings stay eligible even after a merged implementing
pull request. Measurement requests apply reconciliation eligibility after original ranking, preserve
the next eligible request's actual rank, and return quiet when none is eligible. The commercial disclosure check runs before the publisher sanitizer and rejects
private identifiers, machine paths, session material, secrets, hidden markers, tariffs, billing
records, and reconstructible combinations; public bodies use disclosure-safe resource or relative
values and never include a tariff table.

Private state lives only in the automation checkout under `.dsh/backlog/tokenomics/` with
`YYYYMMDDTHHMMSSZ.json` occurrence records and `.dsh/backlog/publications/tokenomics.json`. Only the
live claim holder freezes or completes; the complete frozen intent includes bounds, mode, type,
identity, canonical title, fingerprint, occurrence, run identity, body/metadata digests, body, and
labels. At most one finding is published per fixed window, independently of a configured new-issue
cap; a canonical comment or reopen with its occurrence comment consumes the same allowance. A
definitive pre-send sanitizer or commercial rejection becomes terminal `withheld`, keeps the
draft and diagnostics private, sends nothing, and permits neither retry nor substitute for that
occurrence; the next daily occurrence may start. An uncertain GitHub result stays `pending` and
replays the same intent. Recovery reconciles a claimed or pending window without selecting a new
candidate, and `withheld` never reopens that occurrence. To stop the job, disable `tokenomics` and
run sync, preserving issues, publication records, window history, and owner tariffs; package
downgrade follows the rollback procedure. Never close issue #55, enable the row, or create the
label from the automation.

Optional `.dsh/tokenomics.json` in the bound main checkout is owner-managed, git-ignored, and
independent of `.dsh/backlog.json`; no commercial rates ship with the setup. It contains
`{ "tariffs": [ ... ] }`. Each entry has non-empty `provider` and `model`, `billingMode`
(`metered`, `subscription`, `quota`, or `unknown`), optional `currency`, inclusive
`effectiveFrom`, optional exclusive `effectiveTo`, optional finite non-negative
`inputPerMillion`, `cacheReadPerMillion`, `cacheWritePerMillion`, `outputPerMillion`,
`subscriptionAmount`, optional non-empty `quotaUnit`, `allocationBasis`, `billingPeriodFrom`,
`billingPeriodTo`, and positive `billingPeriodQuotaUnits`. Monetary values require a currency;
inverted or overlapping intervals, invalid timestamps, negative/non-finite values, unknown keys,
and unsupported modes are rejected with field-path diagnostics that never echo private values.
Resolution uses provider, model, and consumption time at inclusive start/exclusive end boundaries;
no route inherits another provider's or model's rate. Missing configuration or an unmatched route
permits resource-only operation; read or format errors affect only the affected monetary
calculation. Removing the file disables estimates without altering provider configuration,
billing arrangements, or published findings. Privacy requires keeping the tariff table and
commercial calculations out of prompts, tool responses, and public findings.
### Dependency updates

The `dependency-update` job kind ships **disabled** by default with skill
`backlog-dependency-update`, rrule `DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY` (`00:00Z`, `03:00`
Europe/Moscow), and cap `1`. Enabling it requires the `labels.dependencies` label (default
`dependencies-updates`), a readable inventory in the fetched target checkout, and the GitHub App
installation; a missing label stops before any write with the remedy
`gh label create "dependencies-updates"`. The bootstrap creates one `Backlog: dependency-update`
task and sync edits or removes only that task. The periodic monitor also ticks at `00:00Z`; the
existing checkout lock serializes a coincident run.

Each run fetches `origin/main`, checks every row of `packages/plugin-dependencies/dependencies.yml`
in the automation checkout through the shared read-only check, and selects only admissible
updates: stable releases inside the declared range, commit rows whose release tag is a descendant
of the pin, and fork rows whose upstream package is newer. Every inventory row has one Host-owned
procedure: repository pin and owning-document edits (packages, `package.json`, `NOTICE`,
`dsh.json`, `install.ps1`, `defaults.yml`, docs, and the lockfile only where that row manages it),
the linked OpenSpec asset/CLI rows and `pnpm ponytail:update` script,
the machine-effect commands (`openspec-cli` npm global install and `pnpm` npm global install) only
for a confirmed allowed target, and the `huashu-design` and configured fork-row repository
procedures. The
OpenSpec updater stages and validates the complete generated asset set and lock before atomically
replacing the live pair, preserves user and unrelated files, and keeps the previous set on any
preparation failure. The running DeepSeek Harness application, the `hindsight-embed` installer, and
documentation-only `uv`, `rtk`, `python`, `playwright`, and `ffmpeg` rows are reported as owner
actions and never guessed or run by the session; `latest` never executes a command and a missing
owner tool never blocks publication of independent routine rows. Every script or machine command
runs as fixed argv, its result is recorded, and a failure stops the batch with the command and
first error.

Before any routine edit or machine command, the skill's research assessments bind the fetched SHA,
row, current value, and target; each selected row records its source references and explicit
`no-overlap` or a justified `retire`/`retain` decision per finding. Missing, stale, or incomplete
evidence blocks preparation, publication, merge, and completion even without a pull request.
Retirements and their dependent rows are deferred to the normal OpenSpec process with a separate
change and implementation pull request, reused when one already exists; the job never uninstalls a
plugin.

Publication runs the ordered gate in the automation checkout: `pnpm gen`, `pnpm check`,
`pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`,
`pnpm validate:installer`, then each selected row's verification. The first non-zero exits leaves
the edits uncommitted, records the failed command and first error, and opens nothing. After the
gate passes the Host commits only dependency-owned paths, pushes the normal branch, and opens at
most one app-authored pull request on `automation/dependencies/<YYYY-MM-DD>` (UTC report date) with
the configured labels (defaults `automation` and `dependencies-updates`), base `main`, title
`chore(deps): update plugin dependencies — <date>`, and body sections `## Updated`, `## Checks`,
`## Machine actions`, `## Skipped`, and `## Risks`. The read-back verifies the app author, labels,
branch, base, and body; a lost create response is reconciled through the publication journal
without a duplicate, and the verified commit is journaled before push so a failed push retries
without a second commit. The shared setup version is never bumped and no release notes or
issue-closing references such as `Fixes #N`/`Closes #N` are added; ordinary technical prose is
allowed. A body carrying private local paths, credentials, or session data is refused before commit
and publication, and public skipped reasons carry state only rather than local executable paths.

The existing monitor recognizes `automation/dependencies/` as a third pull-request kind. It
presents the head and merges only after the owner's `APPROVED` review on that presented head and
green CI, using the app token; no receipt and no whole-spec `PASS` are required, a new head
invalidates the approval, a refreshed head is rebound to intact saved evidence under the checkout
lock before presentation or merge through a report write authorized by the monitor's live lease
attempt and compare-and-set under that lease's state lock, recording its writer identity with
post-write evidence proof, and app or foreign reviews are ignored. A remark requiring a change
updates the branch while an answer-only question keeps the head, routed to the original issue
session only when the pull request carries an issue binding and through the monitor's owner-reply
confirmation for a standalone dependency pull request; a conflict is resolved by
merging the base with a normal push and re-running checks, never with a force-push. A stall or two
consecutive failed attempts escalates once. The owner board
lists every open dependency pull request outside the change rows with its state and next owner
action (`awaiting owner review`, `approved; merge pending`, or `checks failed; monitor waiting`).
A merged dependency pull request never by itself opens a managed release pull request; the shared
release planner includes merged compatible dependency updates in the unreleased window as
compatible maintenance classified as a patch together with implementation commits, and an enabled
daily release job may prepare that patch from the shared plan. Run state, target SHA, selection,
assessments, applied edits, gate results, machine and owner actions, and the pull-request number
live in the automation checkout under `.dsh/backlog/dependency/`.

Rollback is disabling `dependency-update` in `.dsh/backlog.json` and running `sync`; its owned task
is removed while unrelated schedules and history remain, and an already open dependency pull
request stays open for the owner to close or merge. The shipped `dsh-studio-backlog` row stays
`disabled`; enabling the job, creating the label, and installing a future release remain owner
decisions.

## Goal Controller

[`packages/plugin-goal-controller`](../packages/plugin-goal-controller) is the
Host-only execution owner that replaces the stock driver for accepted goals.
The shipped setup enables it, disables `goal-round-driver`, and runs the legacy
`goal-continuity` plugin in checkpoint-only mode (`supervise: false`), keeping
`work_checkpoint` and its close gates for Workflows. The controller provides
the production independent completion/blocker evaluator services (fresh-context
read-only subagent on the `goal-evaluator` preset) and the owner-configured
dependency resolution probes; the generated setup also mounts the evaluator
preset. The controller extends the existing `/goal` status output with
execution state, next automatic attempt time, and required owner action. See
[docs/goal-controller.md](goal-controller.md) for the six states, ordered
policy, structured blocker validation, verified completion, durable execution
record, migration/rollback, and recorded feasibility evidence.

## Goal continuity (legacy standalone and rollback)

The shipped setup mounts this package with `supervise: false` for its
`work_checkpoint` tool and close gates; standalone or rollback installs may set
`supervise: true`. When the Goal Controller is mounted, this package yields
execution to it automatically: continuation, Stop, assumption and block-review
rules apply only to standalone legacy operation; under the controller, Stop
persists until explicit owner resume, ordinary messages never resume it, and the
Goal Controller validates model blocker and completion proposals without this
supervisor.

[`packages/plugin-goal-continuity`](../packages/plugin-goal-continuity) is the Host-only supervisor
for a root-agent goal. It adopts a goal for an eligible substantial turn that has none, reconciles an
active but disarmed goal after recoverable harness stops, re-arms an idle goal from a watchdog,
prevents the goal driver's pause and hands a loop-guard reset to the guard's own follow-up, extends a
reached round cap under a bounded budget, and records a visible `continuity-stopped` block on real
stops. It carries the authenticated decision outcomes and the work checkpoint with it. Notices are
non-waking (`agent.inject`); the supervisor forks nothing and calls the model only for one bounded
compaction recovery and the question/block reviewer. It starts no turn except the one wall-question
follow-up at the changed-route retry bound: that `agent.followup` wakes the driver to ask the required
question, the documented exception to the otherwise non-waking notices.

Automatic continuation is a decision, not a reflex. A user Stop writes a durable marker that only a
later direct message clears, and the supervisor otherwise reads the session's latest successful
`work_checkpoint` plan before it resumes:

- adoption is eligibility first: no current goal, no user abort, no `done` checkpoint, no marker or
  withholding, and either a `continue` checkpoint or the substantial threshold (the configured call
  count, writes under two path groups, and an open todo); a worker start alone never qualifies, and a
  one-line or done turn adopts nothing;
- a fresh plan (recorded in the settled turn or the one before it, and after the most recent direct
  user message) that declares `outcome: done`, or names a `user_decision` bottleneck with no
  authenticated `answered` or eligible `assumed` decision, stops the run: an armed goal is
  **disarmed** so the driver admits no further round, a disarmed one is not resumed, and one bounded
  notice names the plan. The goal phase never changes, so a message or `/goal resume` continues;
- a timed `ask_user_question` that returns `pending` on a single-question, goal-scoped,
  agent-initiated ask is settled by a host-recorded assumption when the effective
  `assumptionPolicy` admits the review's `resource`: `workspace` under either policy, `granted` only
  under `reversible` with an unchanged structured grant. The record is
  `.dsh/goal-continuity/<hashed-session>/assumptions/<safe-ask-id>.json`, where `<safe-ask-id>` is the
  filesystem-safe form of the ask call id (unsupported characters become `_`, truncated to 80
  characters); the host confirmation notice prints the exact relative path; only the in-process
  confirmation releases the next round, so the file alone never does. The next checkpoint merges it
  as an `assumed` decision with the goal epoch, its turn, and the ask call id. A direct user message
  after the assumption revokes it; there is no status-query exception. An ask with no admissible
  default writes the `pending-decision` withholding and holds only the next round; the current turn
  continues its independent lane and closes withheld with the visible UNCHECKED notice. When the
  pending ask is the final tool result, the `retro` close is skipped for that turn (no checkpoint
  request or refusal) and the next round is still withheld. The same decision is denied
  at dispatch while its reservation or outcome is current, including across goal rounds and a
  restart; after a restart the restored agent-initiated ask is re-reviewed once, charged to the
  review bound, and an armed goal is disarmed until that review succeeds. One fresh re-ask is allowed
  after the earlier question settled: the new call supersedes it for the close and the supervisor,
  the earlier answer is recorded as superseded, and a re-ask that returns `pending` is never
  auto-assumed. A restored direct-user ask consumes no review and stays withheld for the user's
  answer;
- two consecutive no-effect goal rounds — no write, no worker start, no checkpoint — stop the run;
  an effective round or a direct user message resets the count;
- a loop-guard reset stops the run: the goal stays active and disarmed, one notice names the guard
  follow-up, and the follow-up's resumable settlement releases the suppression and lets the ordinary
  rules resume. A below-threshold follow-up with no checkpoint records one visible stop;
- a `loop-guard` final stop, an unrecognized hook cancellation, `max-tokens`, an agent error, or an
  exhausted transport claims one compaction recovery; when compaction is unavailable or the resume
  fails the supervisor retries with a changed-route directive up to `recovery.maxContinuityStops`
  (0-10, default 3; 0 blocks as before). The count is keyed by goal id and reset by an effective
  round; at the bound the supervisor steers one wall question with 2-4 options and a recommended
  reversible default. A done plan, an outstanding decision without an authenticated outcome, a user
  Stop, a spent budget or round cap, and `recovery.enabled: false` are never retried and follow their
  own block, withholding, or marker;
- a user-aborted goal round is the exception: it already ends through the driver's durable pause, so
  the supervisor never disarms it.

The durable local state sits under `.dsh/goal-continuity/state/<hashed-session>/`: the versioned
`known-clear` record, the user-stop marker, the per-reason withholding, the consumed resume and
extension counters, the recovery claim, and the bounded `status.json` lines. The
`.dsh/goal-continuity/<hashed-session>/assumptions/<safe-ask-id>.json` records the host writes for
confirmed defaults sit beside that `state/` directory, not inside it. A restored session
with missing state withholds rather than resuming. `resumeAfterRestart` is `false`, `true`, or
`unattended` (the shipped default); origin does not affect it.

**Structured standing grants.** A `granted` classification is authorized only by a complete entry
in `.dsh/goal-continuity/grants.json`, an array of objects:

```json
[
  {
    "date": "2026-01-01",
    "question": "Switch the stand to fixture mode?",
    "option": "Switch to fixture mode (Recommended)",
    "resource": "stand",
    "action": "switch the stand to fixture mode and restore it after the test"
  }
]
```

`date` is `YYYY-MM-DD`; `resource` (or the `scope` alias) must appear as a whole token in the
question; `action` is a required description and never widens the authorization; `question` is
exactly the dispatched `questions[0].question`; and `option` is exactly the recommended option
label. The option `description` is bound too when the entry sets it, so a changed description no
longer matches the old grant. Matching compares case/whitespace-normalized text; a malformed entry,
a missing field, a different question or option, or more than one entry matching the same question
and option (with any bound description equal) authorizes nothing; an entry for a different option is
a separate authorization. The host re-reads the same entry immediately before confirming an
assumption and the close re-checks every saved `assumed` decision live, so
a withdrawn or changed entry keeps the `pending-decision` withholding. Prose grants in `AGENTS.md`
are reviewer context and never authorize a `granted` assumption; migrate each one to a `grants.json`
entry (the `workspace` resource path is unaffected).

`resumeAfterUserStop: never` (the shipped default) applies the first rule to a Stop on any turn;
`non-goal` stays an opt-in that submits the same Stop to the evidence rules.

The same row makes one bounded, read-only review call and delivers the work-checkpoint capability:

- a **user-decision review** gates both a proposed `blocked` update and an `ask_user_question` call
  through a `tools/pre-execute` decision, using the shared `goal-reviewer` preset: a `blocker`
  verdict allows the call, and a `not-blocker` verdict denies it with the reviewer's next action, so
  an unjustified question never holds the turn open. It reviews any agent-initiated turn of an active
  goal, not only a goal round; a direct-user turn, a subagent call, and an ask before the first
  adoption are not reviewed. An allowed operational question carries the reviewer's `classification`
  (the declared default and its `resource`, `workspace` or `granted`), persisted under
  `.dsh/goal-continuity/block-review/<goal-id>/questions/<safe-ask-id>.json` for the checkpoint
  tool's write-time authentication; the block and the question share the digest-bound record (which
  keeps the `block` or `question` subject), the per-goal review bound, and the error, unavailable,
  and exhausted policies. A question review that allowed the question unverified never authorizes an
  assumption;
- a **work checkpoint** requires one structured `work_checkpoint` decision at a substantial root
  turn close: it steers a bounded request naming the turn's tool calls, written paths, last shell
  result, failed tool, and worker starts, refuses the close until a successful checkpoint exists for
  the turn (at most `maxBlocks` refusals, then a visible UNCHECKED notice), and, when the decision
  declares parallel remaining work, requires a tagged worker start. The request is non-waking, and the
  record stays local under `.dsh/work-checkpoints/`. A checkpoint may carry authenticated `decisions`
  (`answered` or `assumed`); the tool merges an in-process trusted assumption the model omitted,
  requires the same trust for a model-supplied `assumed` entry, and records the goal epoch with a
  decision written under an active goal. An `answered` entry may record an outstanding first
  amendment in a later turn of the same epoch, while automatic answer merges stay in the turn that
  received the reply and an already recorded reply is not replayed. An `answered` receipt covers
  its question only with the full ask/question key and the observed `answerSeq`/`answerDigest`
  pair; a keyless or partial receipt needs a fresh checkpoint, while the pre-v2 keyless path remains
  only for `assumed` decisions. A changed answer during deferred rollback cleanup leaves the
  previous confirmed record and journal valid; the new answer stays uncovered until a new
  checkpoint. The workflows close refuses a
  checkpoint whose answer was revoked; a revoked or epoch-stale answer releases its amendment hold
  with a visible reason, while an ordinary `user_decision` plan still waits for a current decision. A
  `user_decision` remedy needs one of them, never a dispatched or pending question alone; a
  `resource: granted` entry under `operational` is rejected at write time, so the close never sees it.

How long a question may hold the turn is a preset setting, not the review's: the setup's
`dsh-studio-question-timeout` row derives the timed `ask_user_question` of every preset, its watched
settings file is the supported knob, and the policy for a pending result is in
[autonomy.md](autonomy.md).

The row ships enabled with `resumeAfterRestart: unattended`, `resumeAfterUserStop: never`,
`autoGoal: substantial`, `autoGoalMinToolCalls: 20`, `watchdogSeconds: 30`,
`watchdogGraceSeconds: 60`, `defaultOnPending: true`, `assumptionPolicy: reversible` in the setup
bundle (the standalone plugin default is `operational`), `recovery.enabled: true`,
`recovery.maxContinuityStops: 3`, `maxSessionResumes: 20`, `roundExtension: 1000`,
`maxRoundExtensions: 2`, `hardMaxGoalRounds: 5000`, `blockReview.enabled: true`,
`blockReview.reviewQuestions: true`, and `checkpoint.enabled: true`. The
checkpoint defaults to `minToolCalls: 4`, `requireWrite: true`, `maxBlocks: 3`, `enforceParallel:
true`, `stepInterval: 40`, `maxMessageChars: 1200`, and `periodic: false`. The setup ships
`checkpoint.automation: false` with `checkpoint.periodic: true`: the `retro` definition owns the
close, and the plugin keeps the bounded mid-turn request. Set `resumeAfterRestart: false` to keep a
restored goal disarmed, `autoGoal: off` to supervise only user-created goals, `defaultOnPending:
false` to forbid assumptions, `assumptionPolicy: operational` to admit only workspace defaults,
`recovery.maxContinuityStops` to `0` for the immediate block instead of the shipped changed-route
ladder, or `recovery.enabled: false` to block terminal stops instead
of compacting. Set `blockReview.reviewQuestions: false` to review
only blocks and leave questions unexamined, set `checkpoint.periodic: false` to silence only the
mid-turn request, set `checkpoint.enabled: false` to keep continuity and the review while disabling
only the checkpoint, or set `enabled: false`/disable the row to restore stock DSH goal behavior with
no adoption, watchdog, recovery, disarm, resume, extension, block, suppression, notice, question
review, or checkpoint.

The checkpoint was added by the `replace-rare-triggers-with-work-checkpoints` change, which removed
the earlier goal-round speed review; a leftover `speedReview` object in a profile is accepted, warns
once, and runs nothing. The row `dsh-studio-goal-continuity` and the accepted requirements in the
`goal-continuity` and `work-checkpoints` specs describe the behavior. The shipped observability map
attributes the checkpoint request through the `goal-continuity` source kind and the tool call through
a `tool: work_checkpoint` match.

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
workspace or another Host never count as peers, produce a notice, or share the lease table. The plugin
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
or when none of its coordinated roots is live (generation turnover), rotation waits for the board to
close its open topics; when the board already has none, it turns over immediately. The hard pressure
threshold rotates immediately, including with topics open; the consecutive-failure threshold retires
a manager whose failed turn has already settled its topics. The successor is a fresh pinned root with
the next number that reads the durable board, including open topics, decisions, and lease holders;
the predecessor's transcript is not copied. Retirement leaves the predecessor readable, does not
archive it, and a retired manager can no longer publish an outcome. Every live board read by an agent
or tool, including dynamic system context, handover, and `decide` results, requires the recipient to
be the workspace's current manager with a live agent in that workspace on the same Host. A moved or
retired manager loses live board data even if it returns to the workspace, while its earlier chat
history stays intact and readable. An unauthorized `decide` call receives a generic refusal without
topic or decision details and changes nothing; a decision already processed before a quiet rotation
returns a neutral confirmation without board data.

**Autonomous decisions.** The coordinator's scoped prompt carries the board on every model step and
tells it to decide and publish without asking the user. Its scoped `tools.guard` denies
`ask_user_question` for that agent only. The coordinator publishes with
`action: "decide"`, the `topicId`, an optional `holder`, and a short `outcome`; the plugin records the
decision, applies the lease outcome, closes the topic, and only then notifies the participating roots.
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

**Authority.** Decisions are advisory except for the plugin's own lease table. A coordination decision
never authorizes a destructive action: approval stays with the acting Session's ordinary approval
path, and the outcome notice says so.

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
Host restart applies an already-due deadline. The board lives in a per-Host storage domain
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
read route `/api/coordinator/sessions` and matching the returned IDs, never by parsing titles.

**Configuration.** The setup row ships `quietPressurePercent: 60`, `immediatePressurePercent: 85`,
`quietTurns: 40`, `idleMinutes: 120`, `consecutiveFailures: 2`, and `answerMinutes: 30`. These are the
owner defaults in `packages/setup/defaults.yml`; a profile patch replaces the whole object, so it must
restate every value it wants to keep. Disabling the row restores stock behavior and keeps existing
coordinator chats and board records readable.

## Session notifications

[`packages/plugin-notifications`](../packages/plugin-notifications) is a client-only bundle mounted as
row `dsh-studio-notifications`; it adds no Host service, no network call, and no stored session text.
It reads the client `uiSession` status that already drives the sidebar state dot (the `sessions.list`
catalog is the fallback for a finished turn) and delivers on both the Web GUI and the Desktop app.

**Two triggers.** A root session that goes from running to not running signals after a 2 s debounce.
Every observed restart cancels the pending signal and the next stop gets a new full window, so a turn
continued inside the window stays quiet; a goal resumed only after the 60 s `goal-continuity` watchdog
can signal again, which bounds the finished guarantee. A pending approval, question, or plan review
signals immediately, keyed by the session and the interaction key; replacing one interaction with
another keeps one actionable notification, and answering it in another tab or client closes the
notification and its title contribution without a new signal. Only catalog roots signal: a session with a parent or a
subagent origin is ignored, while a seeded fork carries no lineage and is therefore treated as a
root.

**Three channels with one job each.** A system notification, a synthesized two-tone sound, and an
`(n)` page-title counter; the plugin renders no in-app card. A session counts as viewed only while
the document is visible and focused, the main panel shows a conversation, and that conversation is
the affected session — a new question, approval, plan review, or finished turn there delivers nothing
at all. Anywhere else — another chat, another panel such as Settings, an unfocused window, or a
hidden document (`document.visibilityState === 'hidden'` counts as hidden even when the platform
still reports focus) — posts one system notification; on Windows Desktop a question in chat A while B
or Settings is focused shows one native toast for A and leaves B selected. When the browser
permission is unset or denied, the system switch is off, the interface is missing, or the post fails,
only that attempt is dropped: the title trace, and the sound when it is enabled, unlocked, and within
its rate limit, carry the signal. A short finished turn plays no sound when its toast was posted; a
failed post sounds, and a turn longer than 15 s sounds even when posted (a turn already running when
the page loaded counts as long). Waiting notifications are sticky and survive viewing until the
interaction is answered or gone; dismissing one clears neither the pending state nor the title trace,
and answering the interaction closes its tagged notification. A finished notification may expire
while its title trace remains. With no toast and no sound left, the title alone carries the signal.

**Session title and fixed event body.** The system notification uses the session title as its title
— the same title the window already shows — and one fixed event line as its body: approval, question,
plan review, or turn finished. A summary uses only an integer count. The body never adds message
text, tool output, a path, or a credential; a generated title can repeat prompt content, the same
exposure as the window title. The session id travels in the activation handler, not in the visible
payload. A click calls `window.focus()`; for a single-session signal it then opens that session when
the client's `uiWorkspace.openSession` service is available, and fronts only the window otherwise. A
summary click only fronts the window and opens nothing. Showing a replacement for the same tag closes
the previous notification, so a duplicated signal yields one notification. On the Desktop, a window
hidden in the tray is restored by the tray, not by the page, so activation changes what the window
shows when it returns.

**Coalescing and rechecks.** Finished signals inside 5 s coalesce into one summary; waiting signals
never coalesce. One sound plays per 5 s rate-limit window when at least one member qualifies, and a
mixed burst shows one finished summary plus separate waiting notifications. A session observed as viewed is
removed from a queued burst immediately, and before any coalesced burst is emitted the master switch
and the visible conversation are rechecked, sessions now viewed are dropped, the count is recomputed,
and an empty batch delivers nothing.

**Preferences.** Settings → General gets one row with the master, sound, and system switches, plus
one control that requests the browser permission while it is unset and the denied reason when it is
blocked. Turning the system switch off leaves a signal that fires while the window is away to the
sound and the title trace. All three default on and persist in the page under `dsh-setup-notifications`; a malformed
value resets, and a blocked or missing page store falls back to the three in-memory defaults so
delivery and changes keep working for the current page. The sound stays silent until the first click
or key press unlocks the audio context.

**Limits.** Clients of one origin are not coordinated: each open tab decides and delivers
independently, so two tabs may notify for the same event; keep one client open. A closed page
delivers nothing, and remote or phone delivery belongs to the [Telegram bridge](telegram.md). The row
is enabled by default and needs no configuration; disabling it is the rollback.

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
no longer registered. The `workflows` row covers the `workflows` tool and `workflows-gate` messages.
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

## Workflows view

[`packages/plugin-workflows`](../packages/plugin-workflows) adds a **Workflows** conversation view
(order 30, directly after Observability), a **Workflow design** page in the right sidebar (opened from
the Start guide card when the sidebar services exist), and a read-only Host recorder. The session tab
has two segments, `Workflows` and `Runs`. `Workflows` groups the installed definitions by trigger kind
with each definition's own mode and filter, the group's firing count (`matched/total` summed over the
bound definitions' own evaluations) and each workflow's `completed / total` runs with separate
`failed`, `running`, `cancelled` and `interrupted` counts; selecting a workflow opens its page with the
definition's description, a read-only node canvas of its ordered steps and a run-overlay selector, the
ordered step table as the fallback, its trigger binding, its runs and its evaluation history. `Runs` is
the session's all-runs feed with one run's detail page. The design page is a workbench: a left rail
with the workflow list and the engine's building blocks, the editor canvas, the inspector, and a
secondary `Diagnostics` disclosure for the trigger catalog and the receipts. Neither surface steers,
injects, blocks, or runs a workflow. The overview renders each engine-owned gate (work-progress, lane
assignment, goal completion, and archive) as a read-only contract card with its trigger condition,
evidence, record path, and steer payload, and the workflow page renders each review step's contract
card with its instruction, scope and phase, digest scope, verdict schema, reuse policy, and record
path; neither kind is drawn as a definition. **Breaking:** the `Journal` segment is removed; its
content moved to the workflow page's evaluation history.

The Host records `agent/pre-step`, `agent/turn-stopping`, `tools/result`, `subagent/start` and
`subagent/end` events as one bounded JSONL record per event under
`.dsh/workflows/events/<sessionId>.jsonl`. A record is capped at 4 KB with a 600-character summary;
secret-shaped keys, bearer tokens and private-key blocks are redacted, and the append is atomic. The
workspace keeps at most 30 days and 50 MB total, pruning the oldest sessions first. A session file
rotates to `<sessionId>.jsonl.1` at 5 MiB and the rotation is retained beside the current file until a
later write prunes it; a failed write leaves the previous records intact. The shipped shadow catalog
lives in
`packages/plugin-workflows/assets/triggers/` (turn start/stop, subagent start/end)
and the OpenSpec plugin contributes the four OpenSpec entries from its `assets/workflows/` (below);
both are evaluated by a pure function whose reasons are exactly `would-fire`, `event-mismatch`,
`filter-mismatch`, `dedupe`,
`disabled`, `not-ready` and `error`. `matched` means the trigger would have fired in shadow mode; it
does not mean anything acted.

The pre-step recorder also appends one bounded `agent/step-phases` record per measured step with
paired timestamps on the journal clock. The Workflows overview renders the newest five measured
steps as a read-only `Step preparation` section and `GET /api/workflows/phases?session=<id>` serves
the same sanitized pairs without prompt text, merging compatible DSH session marks when the host
supplies them: `step/phase` start/end marks are paired by `executionId` within one turn and step
(already-paired `step/phases` records are accepted too), and only allow-listed timing fields are
kept. Its plugin boundaries are: `queue-wait` waits
behind earlier plugin-recorded events of the same session; `history-seeding` restores trigger
identities; `history-verification` reads and authenticates run history; `shared-wait` and
`shared-hold` span cross-process admission wait and hold; `intent` classifies or prepares an
intent action in the background on its originating step without holding pre-step; `fingerprint`
wraps root first-step implementation fingerprinting; the
`listener:agent/pre-step:workflows:before` and `...:after` pairs cover Workflows' own listener
work on each side of `next()` (legacy `listener:agent/pre-step:before|after` records stay
readable); and `recorder` covers work inside the recorder from entry to return. DSH-owned phases
accepted from a compatible host are `turn-start-to-first-step`, `tool-permission`, `tools-resolve`,
`prompt-assembly`, `after-recorder`, and `request-to-first-chunk`; per-listener marks use
`listener:<event>:<listenerId>:before|after`, with DSH event dispatch owning every other listener's
chain. A missing or unpaired mark shows `Not measured`, while a measured zero stays a duration.
Reading the surface writes nothing and starts no work. The isolated history bench
`scripts/manual/bench-session-responsiveness.mjs` measures plugin-owned cold and warm verification
and revision proofs at small and large fixtures. With a compatible DSH build, captured client/server
samples are supplied per history size with `--dsh-measurements`; the bench checks per-size p95
thresholds (100 ms per button, 1 s Open-to-ready, 5 s first step) so any exceeding group fails
acceptance, keeps old or incompatible builds' DSH intervals explicitly unavailable, and reports
request-to-first-chunk external model latency separately.

The view projects existing records without copying them: checkpoints from
`.dsh/work-checkpoints/<sha256(session) first 16 hex>/<turn>.json`, native review
records from `.dsh/workflows/records/`, and portable `openspec/changes/*/reviews/<taskId>.json`
approvals, merged into one time-ordered run timeline with explicit session attribution
(`unattributed` when no session resolves). Legacy `.dsh/delegation/**` scratch is not read.
Those files are read, never modified. Engine runs project a title composed from the
recorded definition name and the recorded subject (change, checkpoint turn, or task), expose the
recorded trigger and, once terminal, the latest settlement time of their recorded steps. A run row shows
the title, trigger (or legacy source), relative start time with the absolute time on hover, status and
duration; selecting it replaces the list with the detail page, and its back control restores the scroll
position and focus. The workflow page's evaluation history renders only that definition's
evaluations (`definition:<id>`) beside their events, with the event time, matched state and plain
reason, and links only an evaluation that carries a run id.

The read API is carrier-neutral and GET-only: `GET /api/workflows/events?session=<id>`,
`GET /api/workflows/runs?session=<id>`, `GET /api/workflows/triggers?session=<id>`,
`GET /api/workflows/health?session=<id>`, `GET /api/workflows/phases?session=<id>` and
`GET /api/workflows/evidence?session=<id>&path=<relative>` for redacted record links. Every trigger
entry carries `counts: { matched, total }` for the requesting session (`0/0` when it never
evaluated), and the `runs` route accepts `stats=1`, which skips paging and returns
`{ session, stats: { definitions: { <id>: { completed, failed, cancelled, interrupted, running,
blocked, total } } } }` so the overview reads one per-definition summary instead of every run. Each
projected run also carries an additive `lifecycle` field with the stored status behind the lossy
displayed one. Both extensions add reads only: every route resolves the workspace from the session,
scopes reads to it, refuses a path outside the workspace, and returns a bounded error body; a non-GET
method is 405. The `events` and `runs` routes accept `limit` (default 50, max 200) and a `cursor`;
`runs` also accepts `order=newest` (reverse after the source and definition filters, before paging)
and `run=<id>` (one attributed run, resolved after session attribution). `triggers`, `health` and
`evidence` return one unpaginated response. A host without the connection fetch registry registers no
API. The view performs only GET requests and writes nothing.

`health.json` beside the journal carries the listener count (5 expected), last event time, journal
writability, trigger count and last error. A 60-second self-check writes it, and the status line
distinguishes `healthy`, `waiting` (no event yet), `listener-down` (heartbeat older than 10 minutes) and
`journal-readonly`, with the counts and the error available in its tooltip, so silence is never mistaken
for success. The session tab loads on open, on demand and when the window becomes visible again; a
re-read follows the pages already loaded and resolves the open run by id, and only a confirmed lookup
miss says the run is no longer recorded. The plugin is inert when the conversation, resources, locale or
filesystem services are absent; without the right-sidebar services it registers the session view alone
and attempts no design page. It writes only under `.dsh/workflows/`, never steers a turn and never
changes `openspec/`; disabling the `dsh-studio-workflows` row removes both surfaces and the recorder
together.

## Workflow engine

The same bundle also hosts the obligation engine added by `add-workflow-obligations`. It stores JSON
definitions, runs them from a durable run store, evaluates deterministic triggers through the same
journal, executes `main`, `subagent`, `tool`, `human`, `branch`, `loop` and `review` steps, verifies
file, record, tool, check, human and recursive `all` evidence, and enforces the turn-close and
pre-execute gates. A trigger may declare a bounded JSONLogic `condition` over the event, the change's
tasks and lanes, the current records and digests, and the session's involvement; it is evaluated at
every turn close and a false condition starts no run. Every action comes from an owned or explicitly
deferred definition step; shadow triggers never steer. A local definition or override is active only
with a host-signed approval in `.dsh/workflows/approved.json`; the host key is held outside `.dsh` and
gives tamper-evidence against model-mediated writes, while a hostile same-user shell is outside the
threat model. Completed intake and adoption write authenticated receipts under
`.dsh/workflows/receipts/`. The engine ships `spec-review`, `task-review`, `integration-review`,
`retro`, and `verify`: the three review definitions and `verify` are `own` with no legacy source,
while `retro` keeps its `goal-continuity` checkpoint source reference. The three review
definitions run on the `review` executor, and the OpenSpec plugin contributes `change-intake`
(active, see [OpenSpec workflow contribution](#openspec-workflow-contribution)).
The review executor resolves a reviewer from the workflows row's `reviewers` map, starts its provider
with the configured model, effort, and `agentOptions`, accepts one fenced JSON verdict that echoes the
prepared digest, and writes the local record and the portable task approval under
`.dsh/workflows/records/` and `openspec/changes/<change>/reviews/` (see
[workflows](workflows.md#review-executor)). The shipped `codex` reviewer uses the native `codex`
subagent provider from the stock `@deepseek-ai/dsh-subagent-codex` bundle, with `flash` as its
fallback; each review round is a fresh one-shot native Codex activation with no local child or
continuation. A continuable provider, such as the fallback's `spawn`, can keep one reviewer child per
unit across rounds. No refusal
budget ever releases a close for a due review: it delivers at most `maxBlocks` review refusals per
turn, then lets the turn end with the run and completion still open and the archive still blocked,
while an unrelated obligation still applies its own rule. The engine also
owns the work-progress, lane-assignment, goal-complete, and archive gates, each rendered as a
read-only contract card in the Workflows overview rather than a definition; `workflows` is the only
review and gate owner, and the archive gate keeps its intake, open-step, and whole-spec checks. The
`workflows` tool exposes list, start, resume, status, evidence, cancel, adopt and note;
`adopt` asks the user in the question UI and writes the host-authenticated receipt only after a yes.
The `/workflows` command family covers run, resume, install, adopt and status; `/workflows` itself
names the Workflows tab as the session entry and the `Workflow design` card as the editor entry and
opens nothing. The design page holds the definition list, the editor, the trigger catalog with its
last evaluation and the receipts; the session tab keeps the run detail with step state, evidence,
failure class and violations, and renders the engine gate cards and each review step's contract card.
The bundle also contributes a bounded `workflows-active-runs` system-prompt context (at most five
lines, and no section when none). The engine is inert without its host services. Its configuration
includes `checkpointApplicability` (`minToolCalls` default 4, `requireWrite` default true) for the
`retro` definition — the operator must mirror the installed `goal-continuity` checkpoint settings
because one plugin row cannot read another's config — plus `reviewers` (the shipped native `codex`
provider with its `flash` fallback, and the `flash` child route), `reviewQueue` (admission retry and the off
switch; `concurrency`, `maxQueued`, and `waitTimeoutMs` are retired and ignored), and
`timeouts.review` (plugin default 600000 ms; the setup default row
raises it to 1800000 ms). Reviews are admitted immediately and due lane reviews start in parallel;
a provider's active-child limit, where it has one, is the only remaining bound. The setup default row is `- id: dsh-studio-workflows`. The full definition schema, evidence contract, gates, and
intake/adoption flow are documented in [workflows](workflows.md).

### Editor and Workflow design page

The editor lives in the right-sidebar **Workflow design** page, opened from its Start guide-card entry:
a three-pane workbench with a left column (the installed workflows as compact rows with their
description, trigger kind, source, step count and latest run, plus the trigger and executor bricks
with their shipped icons), a React Flow canvas bundled into the single client artifact, an inspector
beside the canvas, an equivalent List form editor (the narrow panel's default surface, below the
shipped 720 px threshold, with the rail stacked above it and the inspector inline), templates and
local definitions opened through the revision-checked host write API, a layout sidecar, and the run
overlay (the latest run per definition with step state, structured evidence references, failure class,
violations, and an orphan badge; the recorded definition name/version, evidence, failure class and
violations stay readable after the definition changes or is deleted). The page opens the selected or
first installed workflow, and shows a blank start surface with the rail when none is installed. A
step brick adds a step on click or drops it at the canvas position; a trigger brick sets the trigger
kind as a single choice. The rail and the inspector are resizable by dragging (or with the arrow keys)
their splitters, with the widths remembered in browser storage and a double-click reset; the canvas
keeps at least 360 px. The inspector follows the selection: the third column at a pane width of
at least 980 px, an overlay drawer between the 720 px threshold and that width, and inline under the list
below it. It edits the workflow-level name, description and settings plus the selected node's fields,
ordered by importance: title, executor, prompt and id first; ownership and flag checkboxes next;
connections and evidence after that; the raw JSON records and the workflow-wide fields behind
disclosures; delete last. Booleans use the shipped themed checkbox, and the definition view shows the
workflow and its settings as separate cards. The header has one primary `Save`, the
definition name with trigger and source tags, the dirty state and version, the run overlay as a popup
menu (the latest runs with status and version, or an explicit no-run entry),
and an overflow menu holding `New definition`, templates, drafts, reload, the list/canvas switch, and
delete (confirmed in an in-page banner). The trigger catalog and receipts are behind a
closed-by-default `Diagnostics` disclosure, not on the default surface. The tab type is kept mounted,
so hiding the sidebar or switching tabs does not discard a draft; an explicit tab close with unsaved
edits asks first through the sidebar's close-handler seam, and a declined prompt keeps the tab open.
The graph stays a projection of the definition: create is create-only, updates and deletes send the
revision from the last read, a mismatch returns 409 and leaves the file unchanged (reload or
save-as-copy), and every save goes through the host-signed install/approve path, so an editor save is
an authorized install. The session workflow page renders the same canvas read-only with the
deterministic auto-layout and the selected run's overlay, while the ordered step table remains the
accessible fallback; opening that page writes no definition or layout. Keyboard editing, the brick
buttons, focus order, a screen-reader summary, and the List fallback cover the canvas; the editor is
inert without the host write API, and the page is not registered when the right-sidebar services are
absent.

## OpenSpec apply picker

[`packages/plugin-openspec`](../packages/plugin-openspec) adds one Client command, `/openspec-apply`.
Typing it opens the native `popupSelect` shell with one row per unfinished change in the open
session's workspace, labeled with the change name and its `completed/total` task progress. Completed
changes are omitted, so a root whose changes are all closed shows the shell's empty state. The rows
come from `GET /api/plugins/dsh-studio-openspec/changes?session=<id>`: a read-only, session-scoped Host
fetch route registered on the carrier-neutral `connection.fetch` registry, so the Web `/api` bridge
and the desktop shell carrier both serve it. It runs the documented `openspec list --json` CLI in the
session's workspace under a 60-second process-tree timeout. A workspace without its own `openspec/`
root, or one whose CLI resolution returns an ancestor root or a store, reports the no-root error
instead of another root's changes; an absent CLI, a timeout, and unreadable output report their own
readable errors. The shell owns the search field, keyboard handling, empty state, error strip, and
styling.

Picking a row writes `/openspec-apply-change <name>` into the composer draft and never submits; the
user sends the line and the ordinary skill-invocation path runs it. The picker itself adds no React,
CSS, icons, bundle row, or install script, and a host without the Web services or without the Client
command service stays skills-only. The package's panel (below) uses the shipped component library as a
host-provided external module; a host without the right-sidebar services keeps the picker and the six
skills.

## OpenSpec panel

[`packages/plugin-openspec`](../packages/plugin-openspec) also contributes one OpenSpec tab type to the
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
`Changes` lists the workspace's active changes, unfinished first. Each card sets a fixed readiness
gutter beside the body: the percentile, centred in the free space above the two counts it
is made of — `58%` over `4/12 implemented` and `10/12 reviewed by AI`, each with a status dot and
aligned with the body row it answers (`implemented` with the facts row, `reviewed by AI` with the
navigation row) — or the plain `4/12` over `tasks` when this clone has no task-review state, or a
dash before any task is written. Every task counts twice in that percent: once for being checked in
`tasks.md` and once for carrying a task-review `PASS`, so only a fully implemented and fully reviewed
change reads 100%; the reviewed line names its missing task numbers in a tooltip. The body holds the
change name with its relative last-modified time, the proposal's `## Why` clamped to two lines with the
full text on its title, one facts row, and one navigation row. Every fact in that row is a static
status dot plus a neutral label: the colour lives in the dot alone, and it names one disposition —
green for a done state, amber for one that waits on the reader, red for a failed one, neutral for a
running or waiting one. The derived status (`planning`, `ready to apply`, `applying` or `complete`)
keeps its own dot and label. The whole-spec record reads `AI spec review passed` while the record
still matches the change artifacts, `AI spec review outdated` after a plan edit, `AI spec review: N
findings`, `AI spec review failed`, or `AI spec review not run` when this clone has no local record.
Every fact with the warning or error dot is a button whose tooltip names its click action; the click
fills the composer with a repair request for that change, without submitting it: `planning` asks for
the plan to be finished, `AI spec review outdated` for the review to be refreshed, `AI spec review:
N findings` for the findings to be fixed and the review re-run, `AI spec review failed` for the
review to be retried, and `AI spec review not run` for it to be started (archive still needs that
review). A passed review and the informational statuses stay plain facts. After the whole-spec unit,
the integration record reads `AI integration review passed`, `AI integration review not run`,
`AI integration review outdated`, `AI integration review: N findings`, or
`AI integration review failed`: passed carries the green success dot, not run and outdated the amber
warning dot, and findings and failed the red error dot. The unit appears only while the change's task
list is non-empty and fully checked and the workspace's `integration-review` definition is installed
and owned; an open task, an empty plan, or a missing, foreign, or disabled definition omits it.
Warning and error integration facts are buttons whose click fills the composer with a draft naming
`integration-review` for the start, refresh, fix-findings-and-re-run, or retry request, without
starting or submitting it; their tooltip names the action, and not run and outdated also state that
archive needs the review. A passed integration review is not a button. While an integration review
is live its unit keeps the existing `AI code review · N` name (or `Waiting for the AI reviewer` while
waiting), replaces only that integration unit, and the settled integration fact returns when the
live review ends. The row keeps one uniform gap between facts. The navigation row holds one text
button per artifact
the change carries (`proposal`, `design`, `specs N`, `tasks N`) beside both actions: `Apply` while the
change is not complete and `Archive` once every task is done, with the inapplicable one disabled and
its reason on the control. An active row states no commit fact — the change detail header carries it —
and draws no progress bar: the readiness percent is the progress fact. An archived card wears the same
skeleton — the gutter, the two-line purpose, the neutral `archived` dot and label, and the artifact
entries as text buttons — with its last commit where the actions sit, and shows no review state. The
line reads the workflows engine's `workflowsReviewStatus` service: a profile
without the engine, or a failed read, renders the card from the change list alone, and a commit-backed
audit of the approvals stays with `pnpm reviews:check`. While a review of one of the workspace's
changes is live, the facts row replaces that unit with its own label beside the shipped loading
spinner (`AI spec review running · N`, `AI task review · <unit>`, `AI code review · N`, or `Waiting
for the AI reviewer`), truncated to one line with the full label in its tooltip. The panel reads the
engine's live route every four seconds while `Changes` is visible, stops when that route is absent,
and performs one debounced change-list re-read when a previously live review settles so the new
verdict replaces the spinner without a manual refresh; that settlement forces fresh review summaries
for the affected row rather than joining a cached verdict. A visible change detail shares the same
four-second session poll when no visible list is polling, and its fast response reports engine
availability so a directly opened card can start the poll without a prior list load. The change
list itself is never polled. An empty change list repeats both actions, shows the
workspace totals, and lists the three most recently archived changes with a link to the full archive.
The `Specs` segment (`dsh-resource://openspec/specs`, the address that opens the same root on that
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
submitting. `Archive` is the click-as-authorization write: the panel POSTs one request for that
change, the Host refuses a change that is not complete, and the workflows engine's
`workflowsArchiveGate` service (when the engine is installed) verifies the change artifacts — the
three plan files plus a delta spec or the `skip_specs: true` marker — and the
current whole-spec `PASS`, writes the host-signed adoption receipt for the click, and reports
success. The click is the final authorization: an open run step, a missing portable task approval,
or a deferred/malformed review marker does not block it; the agent's chat command still passes the
full archive gate (authenticated completed intake run or receipt, current whole-spec `PASS`, an
eligible artifact set, no open required run step, and portable task-review coverage). A refusal
names its cause inline, the action stays available for a retry, and the change stays active; a
success clears the busy state, opens the CLI-reported archived tab when the Host can identify the
new row, and otherwise refreshes the list without opening a fabricated address. The same action appears on each active change card in the
`Changes` list (the card's click still opens the change), and a successful archive re-reads the list
so the change leaves `Changes` and appears in `Archive`. Its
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
with active `changes`, additive `archived`, `counts` and `pending`; an active row carries the optional
`review` field when the workflows engine is installed; `row=<name>` rechecks one affected active row,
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
change whose tasks are all done, asks the engine gate when present, and runs the bounded
`openspec archive <name> --yes` CLI (no shell built from the name) before returning the CLI-reported
archived name. A CLI-reported name that a Windows `cmd.exe` could re-parse (`%VAR%`, quotes, other
punctuation outside the slug grammar) is refused before the CLI runs, with or without the engine.
After the CLI succeeds the route names only a row that was not in the pre-archive archive list and
whose date-stripped name matches; when it cannot identify one, the response is a success without an
address. All routes stay additive: the `changes` array keeps its active-only legacy contract
and `status` values, so the `/openspec-apply` picker and an already-loaded older client keep working.
Like the change list they resolve the workspace from the session, refuse a workspace without its own
`openspec/` root, and read artifact bodies only for items the CLI reports. Commit facts come from a
bounded read-only `git log` in the Host; when the workspace is not a git repository or git is
unavailable, rows and details render without commit facts and no error is shown. The DSH component
library is consumed as a host-provided external module, and a host without the right-sidebar services
registers no panel and keeps the picker and the six skills.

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
connection confirms that identity. A picker read started while the panel was closed grants no paint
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
a picker check, reconciles the list once and re-requests only the still-missing reads instead of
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

## OpenSpec workflow contribution

[`packages/plugin-openspec`](../packages/plugin-openspec) also contributes the `change-intake` workflow
definition and the four OpenSpec shadow triggers (`openspec-tasks-checked`, `openspec-review-recorded`,
`openspec-change-created`, `openspec-change-archived`) from its own read-only `assets/workflows/`. The
engine dependency is optional: the host half waits for the `workflowsDefinitions` host service through
`ctx.inject` and registers `{ source: '@dsh-studio/plugin-openspec', definitions, triggers }`; the
design page lists them with the source `plugin:@dsh-studio/plugin-openspec`. There is no bundle or
package dependency on the workflows engine, and a profile without it registers nothing while the
picker, panel and six skills keep working. The assets are read-only: editing the definition creates a
workspace-local copy through the engine's editor and approval flow, the plugin asset stays unchanged,
and the plugin never writes `.dsh/workflows/`.

The packaged `openspec-propose`, `openspec-update-change`, and `openspec-apply-change` skills append
the plugin-owned task-lane guidance from `assets/guidance/task-lanes.md`. Besides lane planning, the
guidance requires every change plan to end with a final serial implementation-conformance task:
compare the delivered tree with proposal goals, design decisions, and every delta-spec requirement
and scenario; record concrete code and test/check evidence; and fix every discrepancy before closing.
Spec-less changes (`skip_specs: true`) still need that final task. The rule lives outside
`assets/openspec`, needs no project-local `openspec/config.yaml` entry, and remains in place across
pinned OpenSpec asset refreshes. The contributed `change-intake` definition keeps its read-only
seven steps, and its `spec` step prompt requires generated `tasks.md` to include the final serial
conformance task, including for `skip_specs: true`.

The bundle also registers the always-on `dsh-studio:change-delegation` section (order 130, bounded at
400 estimated tokens) for OpenSpec change work only: research, proposals, designs, delta specs, and
tasks go to the native Codex subagent through `subagent_codex`, while implementing a change's tasks
stays with the lead. The section requires credentials, tokens, keys, and secret values to be
replaced with a synthetic marker (the lead names the redacted value), a facts-only pack, and the
child's read-only boundary; the lead writes the returned text verbatim and adds no idea of its own.
When the Codex child fails, is not signed in, names an unknown model, hits a limit or timeout, or
returns no usable answer, the lead does that stage itself, states the fallback, and may analyze and
propose a design preserving the stated requirements and facts. Reviews stay on `workflows`: a
retryable reviewer failure hands the round to the configured fallback, while a terminal ERROR such
as invalid output is reported and stays unapproved. The rule names no model: the model is the
native `subagent-codex` row or native Codex configuration, not the rule. Because the native tool
executes one task per call, a substantive follow-up starts a fresh `subagent_codex` call carrying
the prior answer and the new request; it does not resume a local child. `alwaysOn: false` drops
only this section and keeps the six skills. The registered text measures 1,594 bytes (398 estimated
tokens), checked by the package budget test; say `stop change delegation` or `normal mode` to
suspend it.

The intake also captures an owner-approved design mockup. The change-intake interface draft
(`.dsh/workflows/drafts/<name>/interface.md`) records `mockup: <path>` or `mockup: none`, and that draft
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
The spec step's evidence requires `pnpm design:mockups:check <name>` for every change. The definition keeps its
seven steps and its review-executor-owned `spec-review` step.

The validator is the repository script, not a tool the plugin installs, and the spec step's evidence
still requires a `pnpm design:mockups:check <name>` result. A project that installs the plugin without
providing that repository command therefore cannot complete the step. Moving the validator into the
plugin, or making the spec-step evidence project-conditional, is deferred to a follow-up issue.

## Worktrees panel

[`packages/plugin-worktrees`](../packages/plugin-worktrees) contributes one right-sidebar tab type
(`sidebar://worktrees`) with a Start-page guide card. It opens on the current workspace's
cleanup-first view: a measured linked size with a safe/review/in-use bar, a protected primary strip,
selectable rows, and a bulk bar. `All workspaces` opens a vertical overview with per-workspace sizes
and counts; `History` holds the sweep log and `Sweep now`; there is no peer `Report` segment and no
horizontal workspace tab strip. `View changes` opens a read-only review of the commits outside the
base branch and the working-tree changes, capped at 256 KiB / 2000 lines / 50 files across the
response. The Host reads `git worktree list --porcelain` plus each checkout's status, merge-base,
log, and birth time for the panel; the flagged-file, submodule, ignored-file, and nested-checkout
proof is the deferred deep read. A per-workspace cache answers `list` and `overview` from a display
snapshot, refreshed in the background after 30 s, and a deep snapshot, refreshed after 5 min, so a
row carries `deep: false` until the deep facts land; such a row is review-only and never safe,
eligible, or confirmable. The deep refresh excludes the display snapshot's paths that its fresh
registration no longer lists, and a checkout containing one keeps `deep: false` without being read; it
keeps the paths captured when the request answered, the paths an earlier list replacement dropped, the
paths a reset after another removal or a manual sweep cleared, and the tombstones of every other
repository that owns a checkout nested in this one; it reconciles those other registrations before its
walk, so neither a list refresh landing during its identity check nor a replacement, reset, or
cross-repository move that already dropped the snapshot can unlearn an old path. Reconciliation compares the fresh registration with every
saved record, keeps `prunable` paths excluded, temporarily excludes an unreadable registration's whole
last-known set (cleared only when a registration read re-confirms it, never by a display snapshot), and
re-measures only the roots whose walk bounds moved. Agent pre-step admission only registers the workspace
identity with no full facts read, and the routes-host list fallback without the inventory view reads fresh
facts on every call; only the inventory cache serves `list` and `overview`. When the display snapshot is newer than the deep one, its
status inventory is
overlaid on the deep row, so a stale deep read cannot hide a detected edit; a deep row measured against
another base is not merged. Every removal route verifies
the path against a fresh registration read and reads its one candidate completely, and a turn that
starts during the fingerprint withholds the confirmation, so the cached list is only a hint. No
plugin-owned registry is authoritative, so a checkout changed outside DSH is reflected on the next
read. It never modifies the existing workflow or OpenSpec plugins.

The short version is here; the exact configuration, protection matrix, report format, delete
contract, size cache, and routes are in [DETAIL.md](DETAIL.md).

| Key              | Default   | Meaning                                                        |
| ---------------- | --------- | -------------------------------------------------------------- |
| `staleDays`      | `7`       | Days without activity after which unfinished work is `stalled` |
| `sweepAt`        | `"04:00"` | Local wall-clock time of the daily sweep                       |
| `autoRemove`     | `managed` | `managed` (lane worktrees), `all`, or `off`                    |
| `minIdleMinutes` | `15`      | Coupling window after creation or last activity                |

**Disk usage.** The scan takes its checkout list from the workspace's cached display snapshot,
verifies each path against a fresh registration read, and drops a moved path before the walk. The
walk's roots and exclusions come from the one final listing the identity proof read, and a path the
fresh registration no longer lists — including one nested inside a checkout the scan still measures, one
an earlier list replacement dropped, one a reset after another removal cleared, or one another saved
repository's tombstone remembers (its registration reconciliation also compares the saved display
snapshot, and the record exists even for an enrolled repository without a list read) — is excluded
from the parent walk, so its old directory is never opened. The walk records its last verified
registration list, so a path that vanishes before any snapshot or reconciliation names it, or one
first seen `prunable`, stays excluded on the next measurement. Every final-registration path is
excluded too, so a checkout moved into the parent between the
reads is counted once, and a path the final listing marks `prunable` is never a root and its old
directory is never opened. The Host measures each checkout without following symlinks or junctions. It
stops descending into another registered checkout root (that subtree belongs to its own workspace) and
continues with the remaining files; a file count, elapsed-time limit, or unreadable directory marks the
scan partial with its reason and never reports it as zero. Nested ownership alone does not. Measurements
are cached per repository, so a pathname another repository measured neither serves nor retires them. The
last value stays visible until `Rescan sizes` replaces it. Per-workspace totals sum linked checkouts
only — the primary checkout has its own size and is never part of a reclaimable total.

**Safe automatic removal.** A sweep removes a checkout only when every commit of its branch is
reachable from the base branch (`main`, else the primary checkout's branch), the status read is
complete (`--untracked-files=all`, a bounded read that proves exhaustion, a per-command timeout),
there is no uncommitted or untracked file, no populated submodule, and no `assume-unchanged` or
`skip-worktree` file that differs from the index. It re-reads every condition immediately before each
`git worktree remove`, never passes `--force`, and leaves the branch and its commits in place. A
timed-out or truncated read, a populated submodule, and an unverified flagged file are unsafe: the
checkout is kept, never treated as clean. Ignored files (for example a local `.env` or database) are
not part of the status read and are not fingerprinted; an automatic sweep keeps a checkout that
contains one, and removing it requires an explicitly acknowledged force delete. The default
`managed` scope limits that exposure to agent-created lane worktrees, while `autoRemove: all`
extends it to manual worktrees.

**Permanent versus advisory protection.** Permanent protections refuse every removal, including a
confirmed manual delete: the primary checkout, a checkout under `.agents/worktrees/`, a Git-locked
checkout, a workflow review snapshot under `.dsh/workflows/snapshots/` (detached ones included), a
checkout whose directory contains another registered worktree or an independent Git checkout,
including one under an ignored directory (an incomplete containment scan also refuses), and a
workspace where an agent is executing a turn in this Host. A turn that starts after a confirmation
was issued also refuses the removal; the check runs again before every direct removal. Advisory
protections block only the automatic sweep and leave the explicit manual path: the `minIdleMinutes`
window, a detached checkout, and the `managed` scope for a non-`lane-` branch.

**Report path.** Every sweep attempts one report under the machine-local Host state directory
`~/.dsh-setup/worktree-reports/<stable repository id>/<YYYYMMDDTHHMMSSmmmZ>.json` (the full local
timestamp is in `at`, so the name is valid on Windows) with the trigger, base, and the removed, kept,
and failed worktrees with the reason for each. The stable id combines the enrolled Git common
directory's canonical path and filesystem identity; the Host writes no report files inside a checkout,
so no checkout path or junction can redirect publication, pruning, or History. The last 14 recognized
regular files are retained; a repository whose identity cannot be established writes nothing. A
failed write is logged, never changes a removal
decision, and stays in memory for the Host lifetime; History shows it even when no report file exists.

**Review and delete.** `View changes` lists the commits outside the base branch and the working-tree
changes with file stats and a unified diff, separates staged from unstaged content, marks truncated
output, and names files it cannot review (a binary, a submodule, or a path that escapes the checkout
through a symlink or junction). The review never writes to the checkout and stays readable when the
loss set cannot be fingerprinted (unknown base, over-limit content, or an unverifiable file); force
delete is then unavailable. A safe row — merged, clean, and outside every advisory protection — is
preselected in the cleanup preview and removed by its final Remove action. A review row whose cached
facts carry no deep read is resolved by the same complete candidate read; when it proves safe, the
preview leads to the unconfirmed removal. Any other removable row
opens the preview too: selecting it loads its review loss, the owner acknowledges the named loss, and
the final action is the fingerprint-bound force delete. A row with no changed files or unmerged
commits (for example a clean manual checkout) has no `View changes` control; select it in the preview
and acknowledge the loss there. The confirmation names its commits outside the base branch and its
uncommitted files, states that ignored files are also deleted, and warns when a detached checkout has
no branch to keep its commits. The Host recomputes the fingerprint and refuses a mismatch with
refreshed details. A permanent protection is applied before the confirmation and refuses even a
matching one. The preview preselects safe rows, leaves review rows explicit, disables in-use and
permanently protected rows, and reports each row's outcome for a partial bulk removal.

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
running runtime; and a presence row against its declared installation locations. `usedBy` is display
metadata for the table, the Environment, the prompt, and the detail; the owning document stays the pin
authority. The installer-owned Hindsight row moves `$ToolVersion` and `$ApiVersion` together, because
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

**The Environment.** DeepSeek Harness, Node.js, uv, rtk, Python, Playwright, and ffmpeg
are reported in the separate **Environment** section (`reported, not updated ·
N missing`), two columns wide and one column narrow. Each item shows its name, used-by chip, state, and
a subline: `running X · window Y` for a range row, and `presence · found at <path>`, `presence · not
found at the declared locations`, or `presence · could not check the declared locations` for a presence
row. The copy never claims a command is on `PATH` unless the resolved path proves it. Environment items
carry no checkbox, enter neither the selection nor the announced count, and offer no update action.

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
## Setup settings page

[`packages/plugin-settings`](../packages/plugin-settings) contributes one Settings section (id
`dsh-studio`) that lists every `dsh-studio-*` row the settings mirror exposes, grouped as live settings
and profile-file rows. It is the setup's own surface: rows outside the id prefix are never listed,
exported, or written, and a profile without the Harness settings stack never shows the section.

**Page anatomy.** The page is one column at most 880px wide with a `DSH setup` title row: the
description and, when the host exposes it, a ghost `Open configuration file` action. Live rows are
cards under `Live settings`, one card per row: the display name in bold, the monospace row id
truncated with the full id on hover, an `Editable` or `Read-only` chip, one quiet hint line, and the
schema fields as labeled controls in a grid capped at two columns and one column below 640px. Each
field shows its inherited value as a muted inline `Inherited …` hint; an explicit profile value adds
only an inline marker. A card's footer is one compact line with a ghost `Reset values` action and its
reset-note disclosure, with no nested fieldset or full-width bordered sub-strip. Editing a field
writes its row immediately: a checkbox or choice on change, a text or number field on blur. The card
shows an inline saving, saved, conflict, or error status, with Retry where the write failed; the row's
controls are disabled while its write is in flight. There is no sticky footer, `Apply changes`,
`Discard`, staged batch, or whole-page save, and the page keeps a normal viewport scroll.

Every other known setup row is a flat row under the collapsed `Managed in the profile file` section
with a `Profile file` chip and a one-line reason; that section also names the file-only categories and
opens itself when a search matches a row in it, and it keeps the category guidance when the profile
exposes no profile-file row at all. A toolbar holds Export and Import (a labeled button over a hidden
file input that shows the chosen filename). Search shows `Showing X of Y rows`, and an empty match
offers Clear search. `How import and export work` is a collapsed help disclosure. Loading, an
initial-read failure with Retry, a read-only profile, and a per-row conflict all render as visible
text.

**Visible-layer limit.** The settings seam projects only the volatile subtrees of a row; ordinary
configuration never reaches the browser. The page therefore edits, resets, and exports only the
exposed fields and cannot see or directly edit ordinary overrides. A reset can still cause the Host
to drop the whole stored row: when every remaining value equals the inherited configuration, unnamed
explicit defaults may be removed with it, so a later change to the inherited value would take effect.
Three rows expose live fields:

- worktrees: `staleDays`, `minIdleMinutes`, `autoRemove` (the sweep reads them per plan and again in
  the final removal re-check; `sweepAt` stays file-only because changing it cannot re-arm the timer).
- goal-continuity: `defaultOnPending`, `checkpoint.maxMessageChars`,
  `checkpoint.laneStaleCheckpoints` (read per ask answer and checkpoint request). `checkpoint.maxBlocks`
  stays file-only: the shipped composition sets `checkpoint.automation: false`, so the active close
  is the workflows retro, whose `settings.maxBlocks` owns the refusal budget.
- workflows: `reviewQueue.maxAttempts`, `reviewQueue.baseDelayMs`, `reviewQueue.maxDelayMs`,
  `timeouts.review` (read per admission, retry, and review attempt).

Everything else stays in the profile file, and the page lists every such row the mirror exposes with
a `Profile file` chip and a one-line reason, then names the categories: the question timeout
and its preset switch; the Hindsight server address, server mode, autostart, and export timers; the
goal-continuity checkpoint enable, automation, and periodic switches; the goal-continuity
`checkpoint.maxBlocks` refusal cap (the shipped `automation: false` makes the workflows retro's
`settings.maxBlocks` the active budget); the goal-continuity watchdog
timers; the mirrored checkpoint thresholds (`checkpoint.minToolCalls`, `requireWrite`,
`stepInterval`, `bottleneckAge`, `enforceParallel`, and the workflows `checkpointApplicability`
copies); the workflow checkpoint mirror and verify commands and reviewers; the worktree sweep time;
the MCP server fleet; and the observability rows and hypotheses.

**Immediate writes and the value reset.** A committed field edit writes only its changed leaf path
as one revision-fenced row mutation; there is no page-level batch. A text or number field carries the
revision read on its first local change, so a concurrent writer produces a conflict instead of being
overwritten, and a field that was focused and blurred without a change writes nothing (an absent
optional value stays absent and never appears in an export). A conflict refreshes the mirror and
shows the conflict line; a refused or unconfirmed write keeps the attempted value visible with Retry,
which obeys the same read-only and importing guard as the field. A read-only profile disables every
field, reset, import, and field-write Retry action, with a read-only line on each card; export
remains available, and a lost reset acknowledgement keeps its Retry reachable because it only
re-reads the row and reports the outcome.

`Reset values` submits one mutation immediately, with `unset` operations naming every editable path
the Host reports as non-secret that carries an explicit value. The Host resolves each path against the
current inherited configuration, so the effective value becomes the current inherited value (a base
change masked by an active override is adopted) or absent when the inherited layer has no value. A path
the Host reports as secret is never named, so a configured secret stays configured. A reset conflict
refreshes the mirror and shows the conflict. When a reset's acknowledgement is lost, its Retry
re-reads the row and reports whether inherited values are now in effect, without issuing another
mutation or claiming a cause. Reset is a value reset, not a row removal: the profile entry can remain,
and a field still recorded equal to its inherited value is labelled
`Explicit default (same as inherited)`.

**Export and apply-only import.** Export downloads `dsh-setup-settings.json`, a deterministic
version-1 document:

```json
{
  "version": 1,
  "settings": {
    "<row id>": {
      "<field>": "<portable value>"
    }
  }
}
```

Entries and keys are sorted, repeated exports are byte-identical, and the file carries only portable
explicit values: scalars, scalar literal choices (for example the worktree cleanup policy), and
scalar leaves of nested plain-object groups. Secrets the Host reports, unevaluated `!!js` expressions,
arrays, maps, object unions, timestamps, and host names never appear; non-portable values are counted
and reported as excluded. With no explicit portable value, the document is
`{ "version": 1, "settings": {} }` and the page states that no value exists.

**Accepted Host exceptions (owner decision, issue #29).** On the supported DSH 0.2.2-rc.5 the Host
drops an ancestor `role: secret` when it rebuilds a non-volatile parent around volatile children, so
a child under a secret-declared parent can be displayed, exported, imported, or named by a reset as a
non-secret field; and `SettingsForms.write` rebuilds every volatile object from the projected fields,
so a sparse import can drop an unnamed sibling property of a volatile object. The page keeps every
secret role the Host preserves and refuses nothing it cannot preserve. Both exceptions are tracked in
[issue #29](https://github.com/sergey-akhalkov/dsh-studio/issues/29) and are removed when a supported
Host preserves ancestor secret roles and untouched sibling properties respectively.

Import validates the whole document (`version` exactly 1, a `settings` object) and then each named
row: every supplied path must be an editable field the Host reports as non-secret and portable;
expressions, `null`, wrong scalar types, wrong literals, arrays, maps, and object unions are rejected
before any write. Only `set` operations for values that differ from the current effective value are
submitted, one atomic revision-fenced mutation per row. Import never emits `unset` and never touches a
row or value the document does not name, so re-importing an export is a no-op and a sparse document
cannot erase configuration, except the accepted volatile-sibling rebuild exception above. Before
reporting a row unchanged, import re-reads its named values from the current snapshot and reports a
conflict if another writer changed them while an earlier row's write was pending. Each named row is
reported as applied, unchanged, missing, rejected (a conflict when the revision advanced, a refusal
otherwise), or unconfirmed; the page renders one compact result with a count per status and a line for
every missing, rejected, or unconfirmed row, and a rejected row does not block the others.

Import preserves **effective values**, not stored override records. When a write makes a row equal to
its inherited config, the Host may drop explicit defaults recorded equal to the default; their
effective values stay the inherited ones and the row is reported as applied. Imported values are real
configuration: they can change worktree cleanup, review retry budgets, and checkpoint limits, so
treat the file as untrusted input.

A setup installation already ships this bundle: update the setup bundle and do not also select
`@dsh-studio/plugin-settings` for the same profile, because both mount the `dsh-studio-settings` row.
Disabling the row or downgrading the set turns the page off while written values stay valid. The
exact record shape, refusal matrix, and file semantics are in
[packages/plugin-settings/docs/DETAIL.md](../packages/plugin-settings/docs/DETAIL.md).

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
development usable. This makes `answer-me-with-html` and `huashu-design` available by default
without running `install.ps1` or writing the live home.

Session and runtime state is never copied. `sessions/`, `storages/`, `attachments/`, `cache/`,
`logs/`, `llm-deepseek/`, `.dsh-studio-backups/`, `.anonymous-user-id`, `.dsh-setup-telegram.json`,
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
the profile presents no second Host reload path: only the runner's trigger applies Host changes. Before
a Host rebuild, the runner reads `.dsh/workflows/runs` in its checkout and holds the update while any
`task-review`, `spec-review`, or `integration-review` run there is `running` or `blocked` — from any
session, and including the review and owner-approval steps of a `change-intake` run. A held update logs
`host rebuild deferred` and applies nothing, while a Client-only or mixed rebuild still publishes its
Client half to the open page. When the last review settles, the runner scans once more and appends one
`# dev rebuild <n>` comment with the latest Host output, logged as `deferred host rebuild applied`. The
run records are a scheduling signal only, never approval evidence.

The restart path is the fallback when the trigger cannot be written; a review that appears before that
fallback still defers it. If a run file or the run directory cannot be read, the update stays pending
and the command retries, with the log naming the blocking run or file. A failed `pnpm gen` also leaves
the update pending and never applies stale output.

A failed Host replacement stays inactive until the next successful rebuild; the host keeps running and
does not print the failure itself, so watch the page, fix the error, and let the next rebuild recover it.
A Client swap drops the plugin's React state. Interrupting the command stops its host and watcher trees;
to reset the development sandbox, close it and rename the development home (for example
`Rename-Item ~/.dsh-dev ~/.dsh-dev.bak-<timestamp>`). Never delete the live `~/.dsh`.

### Performance evidence round-four/five hardening

- performance_evidence accepts optional structured confirmations keyed by measured candidate ids to supply investigation evidence fragments; the Host recomputes verified optimizations in confirmed/estimated modes and explicit D8 measurement gaps without accepting prebuilt candidates. Raw durations alone never trigger a gap, and exposure is the measured duration sum.
- Performance research excludes Vitest runs with matching session origin (unknown-origin reports are skipped while exclusions exist) and fails closed when session hierarchy lookup fails. Repeat reviews match runId.
- Performance freeze validates canonical title and label structure, stores label order, and publisher guards recheck window owner/lease before every external write. Ambiguous accepted creates and lost comments with incomplete author data remain pending instead of duplicating. Reconciliation checks full coverage across all work sources before partial remainders, requires distinguishing mechanism tokens and numeric token boundaries, and suppresses conflicting canonical PR criteria.

### Performance round-six hardening

- Publisher authorization now reads the clock at every external write (not once at tool entry), so an expired lease refuses create/reopen/label/comment even if it expires during GitHub reads.
- Performance evidence confirmations require proven critical-path impact, bind each owner wait to its engineering task and cap it by that task's critical-path reduction before unioning intervals (unbound waits stay unknown), preserve interval/acceptance with explicit conflicts, clip owner waits to the window, count recent direct repeats against confirmed baselines, and ignore unconfirmed gap exposure numbers. Registered Vitest evidence applies expanded session exclusions and unknown-origin reports fail closed when exclusions exist. Canonical titles use ASCII - consistently and freeze rejects date/version/percent suffixes; numeric boundaries include decimals; remainder reconciliation updates gap criteria; minimum phrases accept E2E/p95 modifiers.


### Performance section3 follow-through

- Marker-lost pending creates survive for app or unknown authors (only confirmed foreign authors are ignored), and incomplete body/author comments keep pendingEvents without duplicates. Remainder reconciliation updates gap missingMeasurement/acceptance and checks PRs and foreign measurement issues. Freeze rejects dates, ranks, durations, versions, and percentages in either title part. Minimum parsing handles shared/mixed operators across digits and words (minimum 3 observations and 5 runs, t least 3 observations and no fewer than five runs).


### Performance final section3 hardening

- Incomplete app/ and bare app-login authors stay unknown until confirmed; comments with viewerDidAuthor confirm the original CLI app login, unknown pending comments are preserved, and confirmed foreign comments remain foreign. Expired pending recovery and terminal completion preserve report references and merge researchSessions. Measurement-gap remainders require non-blank acceptance/mechanism and re-check D8 materiality against all existing-work sources. Minimum parsing supports no fewer than/not less than, minimum:, and mixed digit/word coordinated counts.
