# Design

## Context

The existing integration supplies six pinned upstream skills with plugin-owned addenda, loads root guidance into the prompt, registers an always-on delegation section, exposes an Apply picker, and uses an externally installed CLI.

The replacement has three responsibilities: manage a private official standalone runtime, maintain Explore guidance through supported project configuration, and preserve the existing panel. It supplies no skill, provider, alias, command, or always-on prompt section.

The runtime follows the finalized `openspec-runtime` capability. The finalized `openspec-apply-picker` delta removes the picker. Neither contract changes here.

OpenSpec 2.4.2 exposes a project-wide `context` string with a 50 KB limit and per-artifact `rules`. Its `operations` guidance covers apply and archive. Lifecycle hooks cover create, apply, archive, and custom operations, not Explore. Presets do not feed official Explore, and `config.json` has no global `context` field. Official Explore reads the effective project's `context` and `rules` directly.

Consequently, project `context` is the supported YAML integration point for this customization. Because other workflows also receive it, the managed text must explicitly limit its instructions to Explore.

## Goals / Non-Goals

**Goals**

- Select and validate an official standalone runtime independently of ambient PATH.
- Expose the managed runtime to future DSH child processes while preserving external installations and environments.
- Retain immutable versions and recover a validated current or last-good selection after failures.
- Reuse official workflows and preserve normal local skill precedence.
- Maintain Explore context automatically and safely in existing eligible project configurations.
- Preserve user-authored context and unrelated configuration bytes.
- Keep context synchronization bounded, observable, independent of CLI/network availability, and nonblocking on failure.
- Support independent Codex draft contributions and lead synthesis within official Explore.
- Preserve panel behavior, route authorization, workspace isolation, archive gates, house controls, and snapshots.

**Non-Goals**

- Install globally, persist PATH changes, edit shell profiles, or change external terminals.
- Replace, wrap, alias, or register official workflow skills.
- Introduce another prompt section or load root guidance into the assembled prompt.
- Create missing OpenSpec roots or configuration files.
- Automatically run `openspec init`, `openspec update`, or upstream skill installation.
- Customize Propose, Apply, Update, Sync, or Archive through the Explore context.
- Implement features or author change artifacts as an effect of Explore customization.
- Remove managed project context or backups automatically when the plugin is removed.
- Change independently owned review policies or weaken panel Archive safeguards.

## Decisions

### 1. Separate runtime, context synchronization, and panel observation

The runtime manager owns executable discovery, installation, validation, selection, refresh, recovery, and process-local command exposure.

The context manager owns eligibility checks, YAML inspection, managed-block reconciliation, backups, ownership metadata, and bounded atomic publication. It does not invoke OpenSpec or require network access.

The panel consumes runtime selection, effective workflow availability, and recorded context status. Its reads and composer actions do not call the context writer.

Remove the previous six-skill provider, upstream-body adapter assembly, old Explore-handoff and task-lane assets, change-delegation section, root guidance prompt loading, and `/openspec-apply` registration. Preserve shared readers and route helpers where the retained panel still uses them.

### 2. Manage official standalone releases in a private cache

Discover official stable releases and select the newest complete release with the matching platform asset and `SHA256SUMS`. Resolve discovery to a fixed tag before downloading. Exclude prereleases and incomplete publications without downgrading an already newer usable managed selection.

Support official Windows and macOS x64/arm64 assets and Linux x64/arm64 assets matching the observed libc. Unknown or indeterminate combinations produce an actionable unsupported state, with no guessed asset or automatic npm fallback.

Use approved official HTTPS sources and bounded redirects. Retain the distribution bounds: 2 MiB discovery/checksum responses, 256 MiB archives, 512 MiB total expansion, 256 entries, five redirects, 60 seconds per network operation, and ten seconds per version probe.

Require exactly one checksum entry for the selected asset. Verify SHA-256 before extraction. Reject traversal, absolute paths, links, special files, ambiguous executable entries, malformed lengths, and expansion beyond limits. Extract only the expected executable and release license. Enforce expansion limits before unbounded allocation.

Probe with fixed arguments and no shell in a disposable non-project directory. The staged and final-path executable must report the selected release version. Do not execute remote installer scripts or automatically invoke upstream installation commands.

Use the platform's private user cache under the OpenSpec namespace, or a valid absolute `cacheDir`. Partition immutable release directories by platform, architecture, libc where applicable, and version. Keep uniquely owned staging on the same filesystem.

Serialize runtime publication with a cache-scoped interprocess lock and reread state after acquiring it. Publish a validated immutable version, then atomically replace selection metadata containing current and `lastGood` identities, digests, and generation. Never delete active metadata first to simulate replacement.

Revalidate recorded state at startup and when relevant files change. Recover a validated last-good version when the current version becomes unusable. Preserve versions without automatic pruning because existing DSH shells can still reference them. Unexpected ownership or conflicting content produces a readable conflict.

### 3. Expose the selected runtime only within DSH

Every plugin-owned CLI operation acquires one immutable selection and invokes its absolute executable path.

For a managed selection, prepend its command directory to Host-process `process.env.PATH` before claiming readiness for newly created children. Integrate the same contribution at child-creation boundaries that construct or cache an explicit environment.

Coordinate one contribution per Host, with ownership tracking. Preserve unrelated entries and their order. Handle Windows environment keys and path identity case-insensitively without creating competing `PATH` and `Path` keys. On selection change or final disposal, replace or remove only the owned contribution.

New DSH commands, agents, and terminal shells inherit the current managed directory. Existing shells retain their previous environments and executable access. Explain that opening a new DSH terminal picks up the current selection; do not restart existing shells or the Host.

Aliases, functions, startup configuration, command caches, and explicit overrides may change shell resolution. Distinguish those observations from the selected absolute runtime and do not edit shell configuration.

Never persist user or machine PATH, modify shell profiles, or remove or overwrite the global npm OpenSpec 1.15.0 installation. A different external CLI version is expected coexistence, not proof of runtime failure.

### 4. Preserve runtime configuration and lifecycle boundaries

Retain the runtime configuration:

- `autoInstall: true` enables automatic installation and refresh.
- `cacheDir` optionally selects an absolute private cache root.
- `executable` optionally selects an absolute native executable in externally managed mode.
- `updateIntervalHours` defaults to six and accepts values from one to 168.

An explicit executable takes precedence. Validate it without silently falling back on failure. External-executable mode performs no automatic installation or replacement and releases any prior managed PATH contribution.

With `autoInstall: false` and no override, select and expose a valid cached runtime without network access, or report unavailability.

Recover local state at startup and refresh asynchronously when enabled. Coalesce refresh requests, use one periodic timer, and stop scheduling on disposal. Cancellation and disposal prevent late activation or PATH reintroduction. Failed updates preserve a usable selection and report their failure separately.

Status identifies source, path, version, generation, lifecycle progress, last failure, recovery, and command-exposure limitations. Runtime Retry respects opt-out and override configuration.

Runtime installation, refresh, and recovery never mutate project configuration, project artifacts, or skills. Context synchronization is a separate lifecycle operation and is not triggered by runtime readiness or update completion.

### 5. Reuse official skills with normal precedence

The plugin registers no workflow skills or providers and creates no alias. Official default OpenSpec workflows remain independently installed and updated.

Resolve the effective catalog entry for `openspec-explore`, `openspec-propose`, and `openspec-apply-change` when reporting availability. Preserve normal user/project precedence and existing files. Report missing skills and observable local overrides without deleting, rewriting, or bypassing them.

Presence of the managed context block does not prove that a local replacement skill reads it. Availability distinguishes effective skill provenance from context synchronization success.

Upstream initialization and instruction refresh remain explicit operations for a deliberately selected workspace. Their documentation must explain project effects, including those of global-scope initialization. Missing skills do not trigger automatic setup.

### 6. Maintain one conditional Explore block in project context

Resolve the session's current project only when it has an existing OpenSpec root. Within that root, prefer `config.yaml`; use `config.yml` only when `config.yaml` is absent. An existing but invalid preferred file is an error, not permission to modify the fallback file.

Never create a missing root or config. An eligible existing YAML mapping may receive a missing `context` field. If `context` already exists, it must decode to a string.

Use these exact decoded-text markers:

```text
<!-- dsh-studio:openspec-explore:begin -->
policy-revision: 1
...
<!-- dsh-studio:openspec-explore:end -->
```

The block states that its guidance applies only when running the official Explore workflow or explicitly asking for Explore. It supplements official instructions and does not authorize implementation. Other workflows may read the project-wide context but must not activate this policy merely because it is present.

Preserve decoded user context outside the managed block. Add only the managed block and the separators needed to keep it distinct. Repeated synchronization of matching content is a no-op.

Keep ownership metadata identifying the managed block and its expected content. A matching recognized block can be reported unchanged. An incomplete, duplicated, unrecognized, or manually edited block is a conflict; do not repair or overwrite it automatically. Policy updates may replace only a recognized unmodified managed block.

There is no global `config.json` context, Explore lifecycle hook, Explore operation guidance, preset injection, or per-artifact rule substitution.

### 7. Use lossless, bounded, defensive configuration edits

Read at most 1 MiB of configuration source and enforce a maximum of 50,000 UTF-8 bytes for the resulting decoded context, including user text, separators, and the managed block.

Require valid UTF-8 and YAML. Reject duplicate keys, aliases, merged context, non-string context, custom tags, and ambiguous structures. Do not coerce values or flatten merges.

Use YAML source ranges to replace only the context scalar, or insert the missing field into the existing mapping. Do not serialize the entire document. Preserve comments, field order, unrelated value kinds, untouched bytes, BOM, and EOL convention. Reparse the candidate and verify the intended decoded context and unchanged unrelated values before publication.

Validate the resolved workspace, OpenSpec root, config, backup locations, and publication targets. Reject unsafe symlinks or reparse points, non-regular configuration files, ambiguous hard-linked configurations, and escaping targets. Recheck filesystem identity and containment before replacement.

Serialize edits by canonical project/config identity using a shared lock namespace independent of runtime `cacheDir`. Two Hosts targeting the same config must share the lock even when their runtime caches differ.

Before any configuration replacement, preserve the original bytes at:

```text
<cacheRoot>/project-context/<workspace-key>/<config-key>/backups/<content-hash>.yaml
```

Use content-addressed identity and ownership metadata. Verify existing backup content before reuse and never overwrite unrelated or conflicting backup data. Backup or metadata failure prevents config replacement.

Stage the candidate safely and use atomic replacement. Immediately before replacement, recheck cancellation, disposal, session binding, target identity, and source content. If the file changed, reread and revalidate it within the remaining time budget or report a retryable result. Never overwrite newer user edits with a stale candidate.

Do not emulate atomic replacement by deleting the config first. A failed operation leaves the original config intact. Keep backups after success and after plugin removal.

### 8. Synchronize before an agent step without blocking failures

Register an optional Host `agent/pre-step` hook. For the current session, resolve its workspace and await one synchronization attempt bounded to five seconds before calling `next()`.

The bound includes waiting for locks and filesystem work. Do not leave a detached writer that can publish after timeout. Invalidate the operation before returning on timeout, cancellation, workspace change, or disposal; recheck validity at publication.

A successful attempt returns `updated` or `unchanged`. Use `skipped` for ineligible cases such as a missing root or config, `error` for a failed or conflicting attempt, `unavailable` when synchronization cannot be supported, and `not-checked` before an attempt. Provide a reason with non-success states.

Failures never block the agent step. A Host without the optional hook remains mountable and reports synchronization unavailable. Do not substitute panel-driven writes or prompt-section loading.

Re-resolve the workspace on every step. Bind results to the session, workspace, and config identity; a result from a previous workspace cannot become the current session's status.

Panel reads and composer drafts observe the recorded status only. Retry can refresh observations and runtime/read recovery, but cannot bypass a context conflict or invoke configuration mutation from the panel. A subsequent eligible agent step can retry context synchronization after the cause is resolved.

### 9. Scope collaborative drafting to official Explore

The managed block directs the current DSH model to lead the conversation and own the final proposal. For a substantive Explore investigation with collaboration active, the lead and Codex independently investigate the repository and each produce a draft before reconciliation.

Before offering a solution, start a fresh read-only, text-only `subagent_codex` call. Supply:

1. The same task the user gave, verbatim in its original language except for secret redaction, framed directly as the user's request.
2. Only minimal user-visible conversation context needed to understand that request.
3. A request for an independent draft in the user's language covering inspected evidence, the proposed solution, alternatives, risks, and unanswered questions.
4. A read-only boundary prohibiting implementation, file writes, installation, report generation, and review verdicts.

Do not send lead-gathered facts, an evidence pack, research conclusions, preferred options or rankings, analysis, or the lead's draft. Minimal conversation context must not become a brief for the lead's solution. Codex independently inspects the repository to establish its own evidence.

The lead independently investigates and forms its own draft before any Codex answer is present, then starts the read-only Codex call so an early reply cannot enter the conversation before the lead's draft exists. While Codex works, the lead keeps checking its own evidence independently. After both independent drafts exist, compare them against verified evidence and merge the best ideas from both into one lead-owned proposal. Adopt stronger ideas and useful parts rather than averaging the drafts or deferring to either model. Keep material disagreements, trade-offs, and unresolved questions visible. Model agreement is not review approval.

Present the complete usable Codex draft verbatim in chat beneath a line naming Codex, followed by the lead's separately identified merged proposal or report introduction. State which material ideas from Codex were adopted. Never attribute lead synthesis or reports to Codex. Keep verified evidence, proposals, and open questions distinct. An eligible report presents the merged proposal and may distinguish Codex's draft contribution under the unchanged report policy.

Each substantive follow-up first has the lead independently revisit its own draft while no new Codex answer is present, then uses a fresh `subagent_codex` call with the new user request, verbatim in its original language except for secret redaction, and only minimal user-visible context needed to understand it. Do not send accumulated research or the lead's draft. The lead compares and merges again after both revised drafts exist. Never continue through `send_message`. Pure fact lookups and minor clarifications that leave the draft unchanged may be answered directly.

Before every call, replace credentials, tokens, keys, and secrets throughout the request and minimal conversation context with synthetic markers. In the visible reply, explicitly identify which categories were redacted without exposing values; saying only that a value is unchanged or not discussed is not a redaction notice. Model selection remains native-route configuration.

If Codex is unavailable, fails, times out, or returns no usable draft, briefly explain the limitation and provide an evidence-based lead-only draft without fabricated Codex attribution.

The phrases `stop explore collaboration`, `stop change delegation`, and `normal mode` suspend collaboration for the session until explicitly resumed. Continuing the discussion or reinvoking Explore alone does not clear suspension. Leaving Explore ends the policy's scope. Page controls remain independent.

### 10. Use the effective answer-page policy for optional reports

Resolve `answer-me-with-html` normally and preserve local precedence. Use its compatible offline, confined-write, bounded-prototype policy for eligible reports. Do not change `plugin-answer-page`, introduce another renderer policy, or bypass an incompatible override.

Report eligibility respects user requests, text-only answers, minor clarifications, and page suspension. An explicit one-reply page request renders only that reply and does not resume automatic pages; every later substantive reply without its own explicit page request stays text-only and leaves report files, cards, and links untouched while suspension remains in effect. Because automatic context compaction or reset can remove earlier turns from the model's context, acknowledging `stop answer pages` writes a session-scoped marker under `<workspace>/.tmp/answers/.controls/<DSH_SESSION_ID>.pages-suspended`; the lead validates the session id and checks this marker before planning every later report write, card, or link. An explicit one-reply page request leaves the marker intact. Collaboration suspension or Codex failure does not itself disable an otherwise eligible report.

For visible interaction proposals, inspect existing components and tokens and use synthetic, visibly labelled demonstration data. Prefer standard report components. Where needed, use at most one bounded HTML/CSS prototype with manually navigable predetermined states, keyboard operation, scoped animation, and reduced-motion support. Include no prototype-authored scripts, external resources, requests, persistence, or real application actions. Internal changes use diagrams or explanatory text without inventing an interface.

Only the lead writes report drafts, rendered HTML, and renderer state under `<workspace>/.tmp/answers/`. Resolve containment and reject escaping symlinks. Keep `AM_HOME` under `.tmp/answers/.am`, disable update checks, provide explicit input and output paths, and use `--no-open`. Sanitize visible content and retained embedded source.

Inspect opening, readability, project fidelity, clipping, overlap, every demonstrated state, and the return path using available capabilities. Correct and recheck defects. Prefer a verified static storyboard when interaction cannot be verified, and disclose remaining limitations.

Reuse report paths within one investigation and use distinct available paths for separate investigations. Stage refinements so failed rendering preserves earlier successful output without presenting it as current. Missing or incompatible rendering preserves the chat answer and produces no missing or stale report link.

The report exception does not authorize implementation, project-artifact edits, or Codex writes.

### 11. Preserve the panel and literal workflow drafts

Retain one native right-sidebar tab, its segments, detail/artifact views, task presentation, history, provenance, live updates, narrow layout, and house components. Preserve the existing snapshot contract.

Retain the four routes under `/api/plugins/dsh-studio-openspec/`: `changes`, `change`, `specs`, and `archive`. Preserve request authorization, session-derived workspace binding, membership checks, realpath containment, bounded processes, and compatible successful response fields.

Every CLI consumer acquires the selected absolute executable. Associate CLI-derived caches and verification with runtime generation. An old-generation result cannot verify a new generation. An in-flight operation may finish with its acquired immutable executable.

Keep composer drafts exactly:

- `/openspec-explore `
- `/openspec-propose `
- `/openspec-apply-change <name>`

Insertion does not submit, install skills, initialize projects, or synchronize context. Register no new command or picker.

Observe runtime state, official workflow availability and local overrides, and context synchronization status. Distinguish selected-runtime unavailability, installation, configuration failure, missing root, missing workflow skills, local overrides, context conflict or unavailability, timeout, and unreadable CLI output. Provide causes, next actions, and Retry without making panel reads write context.

Retain authorized content on recoverable background failures, marked as last known. Clear it immediately when access or root binding changes. Late responses cannot restore a previous workspace's content.

Archive remains the sole authorized project mutation initiated by the panel. Preserve clicked authorization, completed tasks, current whole-spec checks, review presentation, the agent archive gate, mutation serialization, rollback journals, and cache invalidation. Runtime refresh must not restart or duplicate Archive.

### 12. Limit dependency-dashboard changes to observation and inventory

Replace the obsolete vendored-assets/global-CLI relationship with one unpinned OpenSpec runtime presence record owned by runtime documentation. Identify the OpenSpec plugin as consumer and the official standalone distribution as source.

Observe the runtime manager's selection, including a configured external executable, within existing dashboard budgets. Do not infer readiness from ambient npm. Report source, version, availability, and independent update warnings where known.

Display the item in Environment without an update checkbox or repository pin target. A runtime update can become observable without a setup release.

Dashboard reads, checks, refreshes, and handoffs do not install or update OpenSpec, change runtime selection, mutate PATH, or synchronize project context. Runtime startup and periodic refresh remain independently owned.

Remove only obsolete OpenSpec asset/CLI pin-agreement checks. Preserve unrelated inventory completeness, registry, fork, owner, and pin validation.

Keep the dashboard's `/openspec-explore` prompt handoff, assessment behavior, preview, copy, composer preservation, non-submission, and row-state semantics unchanged.

### 13. Remove only obsolete session guidance and delivery surfaces

Remove the seven change-delegation requirements and the 400-estimated-token delegation budget. Preserve working-principles, RTK, answer-page, review-dispatch guidance, and their existing budgets.

Retire vendored OpenSpec skill assets, their provenance lock, the old three guidance assets, provider assembly, root guidance loading, updater scripts and root command, and asset-specific tests and validators. Preserve historical archives.

Update metadata, configuration locales, setup defaults, observability references, publishable file lists, dependency inventory inputs, documentation, and applicable repository instructions. Generate compiled files, bundle patches, setup manifests, and vendored delivery through normal repository tooling.

Keep the existing package, bundle row, package-version policy, and setup composition. Add no install-time scripts.

### 14. Show the managed rulebook in plugin settings

Make plugin-owned workflow rules inspectable from the OpenSpec row's configure page in DSH Plugins. Register the existing `plugins.row.config` slot for both installation keys:

- `@dsh-studio/setup#dsh-studio-openspec`
- `@dsh-studio/plugin-openspec#dsh-studio-openspec`

Render this client UI inside the existing plugin package using house components. Preserve the existing right-sidebar panel. Introduce no package, bundle row, capability, install script, or model prompt text.

Fetch the rulebook through the read-only Host route `/api/plugins/dsh-studio-openspec/rules`. The route requires no live session and observes current state without acquiring or refreshing the runtime, reading or writing project configuration, or triggering context synchronization. Return policy revision 1, synchronization facts, the current runtime summary, and four workflow entries.

Show the synchronization contract explicitly: the optional Host `agent/pre-step` hook attempts synchronization before `next()`, with a five-second timeout, five-minute success recheck, and 30-second failure backoff.

Show each workflow's identity, custom-instruction status, source, applicable rules, and draft semantics:

- **Explore (`openspec-explore`):** `custom=true`, source `managed project context`, target `openspec/config.yaml context (openspec/config.yml only when config.yaml is absent)`, and literal draft `/openspec-explore ` including its trailing space. Display the full exact managed block, including `<!-- dsh-studio:openspec-explore:begin -->`, `policy-revision: 1`, and `<!-- dsh-studio:openspec-explore:end -->`. Obtain that text from the same authoritative block used by synchronization so the displayed instructions cannot drift from the managed policy. Explain Explore-only scope, existing-project eligibility, source preservation and rejection conditions, bounded pre-step synchronization, backups and removal behavior, and independent lead and Codex drafts merged by the lead.
- **Propose (`openspec-propose`):** `custom=false`, source `none`, and literal draft `/openspec-propose ` including its trailing space. State that the plugin adds no instructions and the Explore block is inactive here; preserve official workflow behavior, normal skill precedence, and draft non-submission.
- **Apply (`openspec-apply-change`):** `custom=false`, source `none`, and literal draft `/openspec-apply-change <name>`. State that the plugin adds no instructions, the Explore block is inactive here, and the panel offers the draft only for incomplete changes, without submission. Preserve official workflow behavior, normal skill precedence, and archive gates.
- **Archive (`openspec-archive-change`):** `custom=false`, source `none`, and no composer draft; identify the Panel Archive action. State that the plugin adds no instructions and the Explore block is inactive here. Preserve official workflow behavior and normal skill precedence. Explain that Archive is the only panel-initiated project write and requires a completed change, current artifacts, current whole-spec PASS, and user-clicked authorization; the agent archive gate remains in force.

Distinguish workflow instructions from plugin integration safeguards: `custom=false` means no plugin-owned workflow instructions, not absence of panel authorization or draft restrictions. The exact Explore block represents the plugin's managed policy, not a readback of a particular project's entire YAML file or proof of successful synchronization. Preserve the distinction between plugin policy and user/project instructions or higher-precedence skills.

The runtime section displays current phase, selected executable, version, source, private cache path, `autoInstall`, `updateIntervalHours`, exposure, and `lastError`. It is observational; runtime configuration editing and runtime recovery actions are outside this page.

Opening the page and retrying its read never edit rules, write configuration, install or update skills or runtime, trigger context synchronization, insert or submit composer drafts, or execute Archive. Missing or unavailable rulebook data produces a visible retryable error rather than an empty rulebook or an assertion that no custom instructions exist. Retry only repeats the observational route request.

## Risks / Trade-offs

- Project context reaches several workflows; explicit Explore-only wording prevents accidental delegation or report behavior in other workflows.
- A local skill override may ignore context; report effective provenance without claiming policy enforcement.
- YAML source preservation requires stricter acceptance than a generic parser; reject unsupported or ambiguous input instead of normalizing it.
- Concurrent Hosts may use different runtime caches; project/config locks must not be scoped solely to `cacheDir`.
- A timeout does not cancel every filesystem primitive; publication must independently check operation validity and must not run as detached late work.
- Automatic CLI updates can change command behavior; validate versions, retain last-good selections, and preserve opt-out and external-executable modes.
- Existing shells retain older environments; preserve cached versions and explain new-shell behavior.
- Managed context persists after removal; document that persistence and retain backups rather than silently reverting project configuration.
- A successfully written block does not prove model compliance; verify both context integrity and representative official-Explore behavior.

## Migration Plan

1. Implement runtime management and absolute executable consumption under the finalized runtime contract.
2. Remove old skill/provider/section registration, root guidance loading, old addenda, and picker registration.
3. Add the source-preserving context manager, cross-cache-root locks, backups, ownership metadata, and optional bounded pre-step hook.
4. Preserve official workflow names and local precedence. Update panel availability and context diagnostics without changing composer strings.
5. Update only dashboard runtime observation, inventory, and related pin validation; preserve prompt handoff behavior.
6. Remove obsolete assets and updater infrastructure through source changes and repository generation. Preserve user/project skills and existing global installations.
7. Document configuration safety, synchronization triggers, conditional Explore behavior, independent report controls, persistent blocks/backups, and runtime recovery.
8. Verify runtime lifecycle, YAML source preservation, rejected inputs, concurrent edits, backup failures, lock contention across differing cache roots, timeout, cancellation, workspace switching, and disposal using disposable fixtures.
9. Verify panel routes, authorization, generation isolation, snapshots, literal drafts, missing-skill and context states, and archive safeguards without weakening existing expectations.
10. Reproduce the full multi-session lifecycle: same-project and different-project sessions, runtime refresh success/failure, concurrent pre-step sync, workspace switch, cancellation, an in-flight archive, and disposal. Confirm no cross-workspace result, late configuration write, duplicate mutation, or PATH reactivation.
11. Verify actual new DSH terminal and agent-command resolution in the dev host while preserving old-shell behavior and external-terminal/global npm state.
12. Exercise official Explore with managed context, local overrides, fresh follow-ups, suspension/resumption, Codex failure, compatible/incompatible answer-page policies, and verification fallback.
13. After source inputs settle, run the repository's required formatting, build, generation, affected checks, drift checks, setup validation, and strict OpenSpec validation. Record concrete conformance evidence before release.

Runtime rollback uses a validated retained selection. Plugin rollback uses the normal corrective-release procedure. Context restoration and cache cleanup remain separate explicit actions; plugin removal leaves context blocks, backups, cached releases, project files, and user skills intact.
