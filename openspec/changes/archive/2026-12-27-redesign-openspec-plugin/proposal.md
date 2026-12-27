# Proposal

## Why

The current OpenSpec plugin combines six pinned bundled skills, plugin-owned workflow addenda, an always-on delegation section, an Apply picker, and an externally installed CLI. Runtime availability and workflow instructions are coupled to different update mechanisms.

The replacement manages the official standalone CLI in a private user cache, retains the existing panel, and reuses the official OpenSpec workflows. Explore customization reaches the official `openspec-explore` skill through a managed block in existing project configuration, without introducing another skill, provider, alias, or always-on prompt section.

## What Changes

- **BREAKING — remove the previous bundled integration:** remove the six bundled skills, their provider, vendored assets and update pipeline, the old Explore-handoff and task-lane guidance, root guidance prompt loading, the always-on change-delegation section and its configuration, and the `/openspec-apply` command and picker.
- Automatically manage official standalone OpenSpec releases in a private user cache. Select the newest complete stable release, verify its archive against `SHA256SUMS`, probe `--version`, retain immutable versioned copies and `lastGood`, and check periodically for updates.
- Make every plugin-owned Host and panel CLI operation use the selected absolute executable. Expose a managed selection to newly launched DSH child processes through the Host-process `process.env.PATH`, including child launchers that construct explicit environments.
- Preserve external terminals, persistent user and machine PATH, shell profiles, and the existing global npm OpenSpec 1.15.0 installation. Already running DSH shells retain their inherited environments and access to retained executable versions.
- Reuse official default OpenSpec skills, including `openspec-explore`, with normal user/project precedence. Keep upstream initialization and skill installation explicit.
- Automatically maintain one marked Explore policy block in the `context` string of an existing project's `openspec/config.yaml`, or `openspec/config.yml` when the preferred file is absent. Never create a missing OpenSpec root or configuration file.
- Preserve decoded user context, comments, field order, unrelated values, untouched bytes, BOM, and line endings. Use validated source-range edits, content-addressed backups, ownership metadata, cross-cache-root locking, and atomic replacement with a pre-replace recheck.
- Reject unsafe filesystem targets, invalid or ambiguous YAML, unsupported context values, duplicate markers, and manually edited managed blocks without overwriting the configuration.
- Scope the managed guidance to the official Explore workflow or an explicit Explore request. For substantive investigations with collaboration active, require independent lead and Codex drafts: give a fresh read-only, text-only `subagent_codex` call the user's task verbatim in its original language after secret redaction, framed as the user's request, with only minimal user-visible context and no lead-gathered facts, evidence pack, conclusions, preferences, rankings, analysis, or draft. The lead investigates and drafts without reading Codex's answer, then compares both drafts against verified evidence and merges their best ideas into one lead-owned proposal with disagreements, trade-offs, and open questions visible. Require the complete usable Codex draft verbatim with attribution, separately identified lead synthesis and adopted Codex ideas, fresh follow-up calls without `send_message`, redaction on every call, suspension controls, direct answers for unchanged-draft lookups or minor clarifications, and explained lead-only fallback. Preserve native model selection and prohibit implementation, Codex writes, installation, report generation by Codex, and review verdicts.

- Expose a read-only rulebook on the OpenSpec plugin row's settings page for both setup and direct-bundle installations. Show all plugin-owned rules for Explore, Propose, Apply, and Archive, including the full exact managed Explore context block, explicit absence of custom instructions for the other workflows, synchronization policy, and current runtime values. Reading or retrying the rulebook requires no live session and triggers no configuration writes, synchronization, runtime acquisition or refresh, skill installation, or composer submission.
- Support optional reports and illustrative prototypes through the effective `answer-me-with-html` skill, respecting local precedence, confined report writes, sanitization, verification, and chat fallback.
- Use an optional Host `agent/pre-step` hook to await one context synchronization attempt bounded to five seconds before `next()`. Re-resolve the project for each session, prevent late publication after cancellation or disposal, and let every agent step continue after failures.
- Retain one right-sidebar panel with existing browsing, routes, workspace isolation, visual language, snapshots, and authorized completed-change Archive. Observe runtime selection, official-skill availability, and context synchronization status.
- Preserve literal composer drafts: `/openspec-explore `, `/openspec-propose `, and `/openspec-apply-change <name>`. Panel browsing and draft insertion never trigger context writes.
- Represent OpenSpec in the dependency dashboard as an unpinned managed-runtime presence record. Observe the runtime without installing or updating it, and keep the existing `/openspec-explore` prompt handoff unchanged.
- Preserve managed context blocks and backups after plugin removal. Removal stops synchronization and runtime lifecycle work and releases only the owned Host-process PATH contribution.

## Capabilities

### New Capabilities

- `openspec-runtime`: Private standalone runtime installation, validation, absolute executable selection, DSH child-process exposure, periodic updates, recovery, opt-out, overrides, and coexistence with external installations.
- `openspec-explore`: Explore-scoped collaboration and optional visual reports delivered through supported project context to the official workflow, without a plugin-owned skill or provider.

### Modified Capabilities

- `openspec-skills`: Retire bundled skill delivery and add official-workflow reliance, preserved local precedence, and safe managed Explore context synchronization for existing projects.
- `openspec-apply-picker`: Remove the command, picker, and picker-specific integration requirements.
- `openspec-panel`: Preserve the sidebar and archive safeguards while observing the selected runtime, effective official workflow availability, and context synchronization status; preserve literal composer drafts.
- `session-guidance`: Remove the seven change-delegation requirements and their prompt-budget entry while preserving all unrelated guidance and budgets.
- `dependencies-dashboard`: Replace the vendored OpenSpec pin and global npm prerequisite with managed-runtime observation, inventory ownership, and corresponding offline pin validation.

## Impact

- **Host implementation:** Separate runtime management, project-context synchronization, and retained panel routes. Remove skill-provider and prompt-section registration. Add bounded, cancellation-aware context synchronization through the optional `agent/pre-step` hook.
- **Project configuration:** Existing eligible configuration files receive only the managed `context` block. Backups and ownership records precede changes. Runtime installation and refresh remain independent of configuration synchronization.
- **Client:** Retain existing panel components, workspace-scoped reads, snapshots, and archive controls. Add observational runtime, workflow, and context diagnostics with recovery guidance.
- **Repository tooling:** Retire the vendored OpenSpec asset updater, provenance lock, asset-specific validation, and obsolete guidance assets. Update handwritten manifests, defaults, inventory inputs, documentation, and tests; regenerate delivery outputs through repository tooling.
- **Dependencies:** Ship the runtime extraction and YAML parsing support required by the implementation through the existing package and bundle row, without install-time scripts.
- **Lifecycle verification:** Reproduce two concurrent sessions using the same project and different projects while runtime refresh, context synchronization, a workspace switch, cancellation, an in-flight archive, and plugin disposal overlap. Verify cross-process synchronization for the same configuration even when runtime cache roots differ, and verify no late write, cross-workspace publication, duplicate archive, or PATH reactivation.
- **Migration:** Preserve user/project skills, project artifacts, archives, reports, external installations, and persistent environment settings. Existing managed context blocks and backups remain after removal; no global installation migration or automatic context rollback is introduced.
