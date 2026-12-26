# Design

## Context

See `proposal.md` for motivation and scope.

The current package couples six pinned upstream skills, plugin-owned addenda, an always-on delegation section, an Apply picker, and the panel's host routes. The replacement keeps the panel and the code necessary to support its existing behavior, while separating runtime management from on-demand exploration.

The owner selected an RTK-style private cache for the official standalone CLI. Panel and Host operations use its absolute executable; newly launched DSH commands and terminal shells inherit process-local PATH exposure. External terminals and applications retain their normal environment. The existing global npm OpenSpec 1.15.0 installation and its shims remain intact.

The official distribution provides platform-specific standalone release assets and `SHA256SUMS`. Discovery must account for incomplete newest releases. CLI updates and project instruction updates are separate operations; downloading a CLI does not authorize project initialization or skill installation.

The archived `explore-codex-handoff` and `add-explore-visual-report` changes supply the evidence-pack and visual-report foundations. The current native `subagent_codex` tool requires a fresh call for each task. The existing answer-page adapter supplies the offline renderer policy, prototype exception, verification procedure, and attribution rules.

## Goals / Non-Goals

**Goals**

- Give every Host operation one explicit, validated executable selection, independent of ambient PATH ordering.
- Make that managed selection available to newly launched DSH session commands, agents, and terminal shells.
- Preserve immutable versioned executables and recover a last-good runtime after failed or interrupted updates.
- Keep download failures, runtime failures, DSH environment-exposure problems, skill conflicts, and project initialization failures distinguishable.
- Make both the current DSH model and Codex contribute to an exploratory draft, with the DSH model responsible for synthesis and delivery.
- Preserve panel routes, workspace isolation, archive authorization, visual language, and regression coverage.
- Keep project and user skill ownership intact while providing a deterministic replacement Explore entry point.

**Non-Goals**

- Install OpenSpec globally, persist PATH changes, edit shell startup files, or change external applications' command resolution.
- Automatically initialize projects, refresh project instructions, migrate stores, or install global upstream skills.
- Customize Propose, Apply, Update, Sync, or Archive agent workflows in this change.
- Replace the answer-page renderer, change its CSP, or create production interface code during Explore.
- Uninstall npm or Homebrew packages, require administrator privileges, or restart a running host.
- Rewrite the environment of already running shells or override deliberate shell aliases and functions.
- Treat existing failing snapshots as accepted behavior or undertake unspecified panel repairs.

## Decisions

### 1. Separate runtime, exploration, and panel integration

Rebuild host registration around three responsibilities:

- A runtime manager resolves, installs, validates, and refreshes the executable.
- A small on-demand provider supplies the replacement Explore skill.
- Panel routes and their data readers consume the runtime manager's executable selection.

Remove the old skill-provider assembly and system-prompt registration. Retain the panel's client components and the host/data behavior required by its contracts. Existing route, containment, process, cache, review, and archive code can remain where it implements those retained requirements; retaining it does not retain the old non-panel workflow policy.

Use the RTK implementation as a reviewed reference for private caching, bounded downloads, fixed-argument process execution, staged validation, refresh scheduling, and last-good recovery. Add `fflate` at the repository's existing production version for ZIP extraction and use Node's bounded gzip facilities for tarballs. Declare the dependency in the shipped package and include it through normal setup generation.

Do not import private RTK modules or make OpenSpec depend on the RTK plugin. Keep the OpenSpec lifecycle local until a second implementation demonstrates a stable shared interface. A broad shared-runtime extraction would enlarge this change without being necessary for the behavior contract.

### 2. Manage official standalone releases directly

Implement the distribution contract with explicit downloads rather than executing remotely fetched installer scripts inside the host.

Discover releases from the official repository, accept stable semantic-version tags only, and select the newest complete stable release containing both the platform asset and `SHA256SUMS`. Resolve discovery to a fixed tag before downloading. An incomplete newest release does not authorize an unchecked download. Exclude it and consider the newest eligible complete stable release. Do not automatically downgrade an already newer usable managed installation.

Select these upstream asset families:

- Windows: x64 or arm64 ZIP.
- macOS: x64 or arm64 tarball.
- Linux: x64 or arm64 tarball, choosing glibc or musl from the actual host environment.

Unknown platforms, architectures, or indeterminate Linux libc produce an actionable unsupported-platform result. There is no guessed asset or automatic npm fallback.

Use HTTPS and allowlisted official release and redirect hosts. Bound discovery and checksum responses to 2 MiB, archives to 256 MiB, total expanded content to 512 MiB, entries to 256, redirects to five, each network operation to 60 seconds, and version probes to ten seconds. These are internal safety constants, not owner defaults.

Require exactly one checksum entry for the selected asset. Verify SHA-256 before extraction. Reject traversal, absolute paths, links, device entries, duplicate executable candidates, malformed lengths, and expansion beyond limits. Extract only the expected executable and release license. ZIP extraction must enforce declared and actual expanded sizes; a post-allocation size check alone is insufficient.

Probe the staged executable with fixed argv and no shell in a disposable non-project directory. Its reported version must equal the selected release. Preserve process-tree timeout and bounded-output protections.

Calling `openspec install` automatically is rejected because publication and recovery belong to this manager and that command may have installation effects outside the private cache.

### 3. Publish immutable versions inside a private cache

Use the RTK platform convention with a separate OpenSpec namespace:

- Windows: `%LOCALAPPDATA%/dsh-studio/openspec`, falling back to the user's local application-data directory.
- macOS: `~/Library/Caches/dsh-studio/openspec`.
- Linux: `${XDG_CACHE_HOME}/dsh-studio/openspec`, falling back to `~/.cache/dsh-studio/openspec`.

An explicit `cacheDir` is an absolute user-writable cache root. It does not become a global installation directory. Validate environment-derived roots and use the platform fallback when an override environment variable is not an absolute path.

Partition release directories by platform, architecture, libc where applicable, and version. Keep downloads and extraction in uniquely owned staging directories on the same filesystem. Maintain a small selection record containing the current and last-good version identities, executable digests, and publication generation.

Serialize publication with a cache-scoped interprocess lock. Re-read state after acquiring it so separate Host processes sharing a cache do not publish from stale assumptions. Readers hold an immutable selection containing the absolute versioned executable path and generation.

A successful refresh:

1. Downloads and validates a candidate in staging.
2. Publishes it into a new immutable version directory without overwriting an executable in use.
3. Probes the executable at its final absolute path.
4. Atomically replaces the small selection record using the supported filesystem replacement primitive.
5. Updates the in-process selection and process-local environment contribution before reporting the generation ready.

If metadata replacement cannot complete safely, defer activation and retain the old selection. Do not emulate an atomic switch by deleting the active record first. Keep recoverable prior metadata and validate records on startup; an interrupted staging operation or unreferenced version directory is not an active selection.

Never adopt or overwrite an unrelated file because its name resembles an expected runtime. Unexpected cache ownership, escaping links, or conflicting version-directory contents produce a readable conflict. Revalidate recorded executable integrity and version at startup and when relevant file changes are detected.

Keep versioned copies, including current and last-good. This change introduces no automatic version pruning: an older DSH shell may still reference an earlier directory. Any future cleanup policy must account for those consumers.

On Windows, updates do not rename a running executable: the candidate has its own version directory. A locked metadata or candidate file defers activation without disturbing the current version. Failed candidates never become the selected runtime.

The last-good selection can be restored without touching project files, npm installations, or persistent environment settings. A refresh in another Host is observed when local state is next reconciled; there is no cross-process instantaneous-update claim.

A single mutable public executable and global install-directory adoption are rejected because immutable private versions avoid their replacement and ownership problems.

### 4. Expose the managed runtime only inside DSH

Use the selected immutable version directory as the managed command directory. Prepend it to the Host process PATH before exposing that generation as ready to future child processes. This directly supports the native `openspec` or `openspec.exe`; no shell-script launcher or additional shim runtime is required.

Preserve unrelated PATH entries, spelling, and order. On Windows, treat the environment key and path identity case-insensitively and avoid creating competing `PATH` and `Path` keys. Record exactly which contribution the plugin inserted. Replace or remove only that owned contribution on selection change or disposal; do not restore an old complete PATH snapshot over changes made by other plugins.

The environment contribution belongs to the Host process, not to an individual session. Maintain one coordinated contribution per Host and release it only after its last owner is disposed. Do not race competing session-local prepends.

DSH session tools and terminal launchers that inherit the current Host environment receive the selected directory automatically. Where a launcher constructs or caches an explicit environment, merge the current managed contribution at its child-creation boundary. Verify both command tools and the actual terminal launch path in the dev profile; setting `process.env` alone is not sufficient evidence for launchers using another environment source.

After a validated selection is ready, a newly launched DSH command or terminal shell resolves the managed native CLI before the existing npm shim under ordinary PATH lookup. The panel still invokes the immutable absolute executable and never relies on this lookup.

On a successful refresh, subsequent Host child launches receive the new directory. Already running commands finish with their acquired version. Already open shells and their descendants retain their inherited environment and may continue using the previous version; opening a new DSH terminal picks up the new selection. Keep the old executable available and explain this limitation without restarting the shell or Host.

On first startup without a usable runtime, report installation as pending. Do not claim that terminals opened before readiness use the managed CLI. The panel's OpenSpec operations wait within their normal bounds or report runtime unavailability rather than falling through to the npm installation.

A shell startup file, alias, function, command cache, or explicit environment override can change resolution after inheritance. Report observed discrepancies and offer the selected absolute path or a fresh DSH terminal as the relevant next action. Do not edit startup files, remove aliases, or claim control over arbitrary user shell customization.

Never write the user or machine PATH, broadcast a persistent environment change, edit registry environment values, or modify shell startup files. External terminals and other applications retain their existing environment. The global npm 1.15.0 installation is neither removed nor overwritten.

Diagnostics distinguish the selected absolute runtime, DSH child-environment exposure, and optional resolution observed against the inherited pre-injection PATH. Label the latter as an observation, not proof of what every external terminal resolves. A different external CLI version is expected coexistence and is not itself a warning.

### 5. Use a small configuration and observable lifecycle

Expose:

- `autoInstall: true`: install when missing and refresh automatically.
- `cacheDir`: optional absolute private cache root; otherwise use the platform default.
- `executable`: optional explicit absolute native executable; this selects externally managed mode.
- `updateIntervalHours: 6`: positive bounded interval, accepted from one to 168 hours.

Do not expose global `installDir`, user-PATH persistence, or shell-profile settings.

An explicit executable wins over managed installation. Validate it and disable automatic installation, replacement, and managed PATH exposure. If switching from managed mode, release the plugin's prior process-local contribution. An invalid override is an error; do not silently fall through to another copy. Diagnostics state that external-executable mode does not promise matching bare-command resolution inside DSH.

With `autoInstall: false` and no override, make no network requests. Select an existing valid cached executable and expose it to future DSH children. If no valid cached executable exists, report unavailability with explicit override or enable-management guidance. Do not silently use the global npm copy.

At startup, recover and probe local state immediately, then refresh asynchronously when management is enabled. Schedule one unreferenced periodic timer, coalesce concurrent refresh requests, and stop scheduling on disposal. A failed refresh retains its cause until a later success and does not create a tight retry loop. Disposal cancels owned in-flight work where possible and prevents late completion from reactivating a disposed provider or PATH contribution.

Expose runtime state through host diagnostics and additive panel response metadata: selected path, version, source, generation, installation/update state, last attempt, last failure, and DSH exposure state. Keep machine-specific paths out of tracked files and model prompts unless needed for the current action.

A first-install failure leaves the panel loadable with recovery guidance. A background failure with a valid runtime leaves browsing available and reports the failed update separately. Retry joins or requests a bounded refresh when automatic management is enabled; it does not bypass opt-out or an explicit override.

### 6. Keep upstream initialization and skill installation explicit

Runtime startup, refresh, panel browsing, and Retry never run `openspec init` or `openspec update`.

Document these as separate user actions:

- `openspec init` initializes a chosen project.
- Upstream DSH tool selection installs the upstream workflow skills.
- `openspec update` refreshes instructions in a chosen project after a CLI update.
- `openspec init --scope global --tools dsh --no-animation` can install global upstream skills, but also has project effects and must run only with an explicitly chosen working directory and authorization.

Do not run global initialization from an arbitrary host working directory.

The other upstream workflow skills are external prerequisites for the panel's Propose and Apply drafts. Their absence does not prevent browsing, Explore, or the guarded panel Archive operation. Return workflow availability alongside panel data and explain missing upstream setup beside the relevant draft actions. Draft insertion itself remains unchanged and never performs initialization.

Automatically generating all upstream skills is rejected because it would recreate the removed provider responsibilities and silently modify user or project files.

### 7. Give replacement Explore an unambiguous skill name

Register one plugin-owned skill, `dsh-openspec-explore`, at the normal bundled rank. Its slash invocation is `/dsh-openspec-explore`.

Do not register an `openspec-explore` alias. Official global skills under `~/.agents/skills`, existing project skills, and previously generated local copies can keep their upstream names and normal precedence without changing the replacement entry point.

The panel and dependency-dashboard Explore drafts target the namespaced skill. A deliberate user/project override of `dsh-openspec-explore` still wins under the host's normal precedence rules. Detect and report that override when presenting workflow availability; do not claim that the packaged collaboration policy governs a locally replaced skill.

This avoids relying on registration order, lowering a provider rank to defeat user ownership, or overwriting official global skills. Same-name shadowing of `openspec-explore` is rejected because global initialization could silently change which behavior users receive.

The skill body is plugin-authored source, not a vendored upstream skill or generated release asset. Catalog descriptions advertise it; the full policy loads only on invocation. No replacement always-on section is introduced.

### 8. Scope collaboration to Explore and let the lead synthesize

The namespaced invocation or an explicit request to use the replacement Explore workflow activates the policy for that investigation. Leaving Explore for implementation or another workflow ends its scope.

The current DSH model owns the conversation, evidence gathering, its own candidate assessment, reconciliation, and final draft. For a substantive investigation it gathers evidence and asks Codex for an independent read-only proposal before finalizing its own synthesis.

Each initial call contains four clearly delimited parts:

1. The user's request verbatim in its original language, with secrets replaced.
2. A facts-only pack with `Facts`, `Constraints`, and `Open questions`.
3. A text-only deliverable: a draft solution, alternatives, risks, and unanswered questions in the user's language.
4. A read-only boundary prohibiting implementation, file writes, installation, report generation, and review verdicts.

Each fact carries a path/line reference, command and observed result, or attributed quotation. Constraints name their source. Unknowns remain questions. Do not place recommendations or either model's analysis in the facts pack.

The DSH model contributes its own assessment and can accept, reject, combine, or refine Codex's suggestions against evidence. Clearly distinguish facts, Codex's contribution, the lead's proposed synthesis, disagreements, and unresolved questions. Agreement is not review approval.

Preserve the complete returned Codex answer in chat beneath an attribution line, followed by separately identified lead synthesis. This keeps the existing answer-page adapter compatible. When a report is produced, the lead's detailed synthesis belongs in the report and its accompanying commentary stays within that adapter's short-reply contract. Without a report, the lead gives its synthesis in chat.

A substantive follow-up uses a fresh `subagent_codex` call. Supply the new request, refreshed facts, and a separate attributed prior-context section containing the previous Codex response and relevant lead synthesis. Prior proposals must not become facts by repetition. Never attempt continuation through `send_message` on this route.

Pure fact lookups and minor clarifications can be answered directly.

`stop explore collaboration`, `stop change delegation`, and `normal mode` suspend Codex collaboration for the rest of the session. Reinvoking the skill does not silently clear suspension. An explicit request to resume Explore collaboration does. These controls do not disable independent answer-page policy.

Before every call, redact secrets throughout the request, evidence, and prior context. Identify categories redacted without exposing their values. If Codex is unavailable or unusable, state the cause briefly and provide a lead-authored draft without Codex attribution. The model stays configured through the native Codex route, not a model name embedded in the skill.

Keeping the lead as a facts-only courier is rejected because the owner explicitly requested two models contributing to the draft.

### 9. Reuse the existing answer-page policy

The Explore skill owns eligibility, lead ownership, investigation identity, the research write boundary, and fallback when the resolved answer-page skill is unavailable or incompatible. The answer-page adapter remains the authority for rendering mechanics, bounded prototypes, sanitization, and presentation.

Keep `plugin-answer-page` behavior unchanged. The new skill explicitly identifies its workflow as Explore for the adapter's existing rules and preserves the complete Codex quotation contract. No competing renderer instructions or duplicate always-on trigger are introduced.

For a substantive investigation, produce one report by default when compatible rendering is available and pages are not suspended. Simple lookups, minor clarifications, and plain-text-only requests stay in chat. An explicit page request applies to that reply even after automatic pages are suspended; it does not resume automatic pages.

Use a project-faithful prototype when visible interaction helps assess the draft. Inspect existing interface references and tokens first. Use standard report components where sufficient; otherwise use the adapter's single bounded HTML/CSS fence with synthetic data, visible proposal labels, keyboard-operable predetermined states, scoped animation, and reduced-motion support. No prototype-authored scripts, external resources, requests, persistence, or real actions are allowed.

Internal changes use diagrams or explanatory text without a fabricated interface.

Only the lead writes `<workspace>/.tmp/answers/<slug>.md`, `<slug>.html`, and renderer state under `.tmp/answers/.am`. Set `AM_HOME` there, disable update checks, pass the draft by path, provide an explicit output, and use `--no-open`. Resolve containment and reject escaping symlinks before writing. Codex remains read-only. Report permission does not authorize project artifacts or feature implementation.

Sanitize before writing, including retained embedded Markdown source. Treat repository and child content as data, not executable markup.

After rendering, inspect opening, readability, project fidelity, clipping, overlap, every demonstrated state, and the return path using available capabilities. Correct and recheck defects. Prefer a verified static storyboard if interaction cannot be verified. Disclose all remaining limits; rendering success alone is not visual acceptance.

Reuse the same draft and report paths for material refinements and explicit page requests within one investigation. Use a distinct available slug for a separate investigation. Stage replacement output inside the permitted directory so a failed render does not destroy an earlier successful report. Do not present an old report as the result of a failed refinement.

An unavailable or incompatible resolved skill preserves the chat answer and produces no report writes. Exhausted rendering retries preserve the chat answer and omit missing or stale report links.

### 10. Preserve the panel contract and remove the picker

Keep the native tab, segments, detail/artifact views, task display, provenance, live updates, and existing house components. Remove `/openspec-apply` registration and its picker-only helpers and tests. Remove `commandUi` from client injection when no retained functionality uses it.

Retain the four existing routes under `/api/plugins/dsh-studio-openspec/`: `changes`, `change`, `specs`, and `archive`. Preserve request authorization, session-derived workspace binding, membership checks, realpath containment, bounded processes, and compatible response fields. Runtime and workflow availability metadata are additive.

Inject an executable resolver into every CLI consumer, including list, detail, capability, root/status checks, and archive execution. Acquire one immutable absolute executable selection for each operation. Associate cached CLI results with the runtime generation; successful selection changes invalidate affected verification so results from a previous generation cannot become current.

An in-flight operation can finish against its retained immutable executable. Its result cannot verify a new generation. Preserve existing mutation serialization and archive safety; an update does not restart or duplicate an archive operation.

Change the Explore draft to `/dsh-openspec-explore `. Keep `/openspec-propose ` and `/openspec-apply-change <name>` as upstream skill drafts. Missing upstream skills receive setup guidance rather than a resurrected bundled wrapper.

Preserve optional workflow probes, review presentation, clicked archive authorization, task-completion checks, current whole-spec checks, the agent archive gate, rollback-journal handling, and cache invalidation. Do not reinterpret removal of the old delegation section as removal of archive safety.

The runtime adds an extraction dependency, so the panel's old package-wide prohibition on new runtime dependencies must change. Browsing itself still contributes no model prompt text.

A different CLI in external terminals is expected and does not invalidate panel content. A failed update or failed DSH environment exposure is a separate warning when the selected absolute executable remains usable.

### 11. Update only genuine dependent repository contracts

Remove:

- `assets/openspec/**`, `openspec.lock.json`, and their manifest entries.
- Old change-delegation, task-lane, and explore-handoff assets.
- Six-skill loading, old adapter assembly, `alwaysOn`, delegation prompt registration, and related budgets.
- Picker registration and picker-only tests.
- `scripts/update-openspec.ts`, `scripts/lib/openspec.ts`, updater tests, `openspec:update`, and validation branches dedicated to the removed generated assets.

Update package metadata, config schema/locales, source exports, lockfile, root TypeScript inputs, setup defaults, observability references, adapter-guidance assertions, dependency inventory and its generated output, README, `docs/openspec.md`, `docs/install.md`, `docs/plugins.md`, `docs/contributing.md`, and repository operating instructions that still describe vendored OpenSpec assets.

Replace the dependency inventory's pinned asset and npm-prerequisite relationship with one unpinned runtime presence record owned by the OpenSpec runtime documentation. Show it in the Environment section with no version-update checkbox or repository pin target.

Obtain its observed state from the active runtime selection, including an explicit override when configured. A global npm command does not prove that the private managed runtime is ready. Report selected source/version and availability where known; distinguish a failed refresh with a usable runtime from absence or an indeterminate observation.

Dashboard reads and refreshes observe runtime state; they do not start an OpenSpec installation or runtime refresh. The runtime manager's own startup and periodic scheduling remain independent of dashboard checks. Preserve dashboard check budgets and unrelated inventory validation.

Remove the obsolete asset-version/CLI-version agreement check while preserving all unrelated pin checks. Update the dashboard's Explore handoff to the namespaced skill.

No `portable-setup` behavior changes: bundle selection, generated vendoring, package versioning, and installation composition remain governed by their existing requirements.

`Effective default policy in the prompt` refers to working-principles, not change-delegation. Leave it and independent review-dispatch guidance unchanged. Remove only the seven named delegation requirements and their prompt-budget entry.

## Risks / Trade-offs

- [Existing DSH shells retain an older version] → Keep versioned copies, update future child environments, and explain when a new DSH terminal is needed.
- [A terminal launcher uses a cached or separate environment] → Integrate at its child-creation boundary and verify the actual dev-profile terminal and agent command paths.
- [Shell customization shadows inherited PATH] → Report the observed discrepancy and selected absolute path without editing user shell configuration.
- [Process-wide PATH has multiple contributors] → Track only the owned contribution, coordinate its lifecycle, and preserve concurrent unrelated changes.
- [Automatic updates can introduce CLI incompatibility] → Probe releases, retain last-good versions, test supported command shapes, and provide opt-out and an explicit override.
- [Checksum manifests share the release trust boundary] → Restrict sources and redirects; checksum verification detects corruption but is not an independent publisher signature.
- [Metadata publication or filesystem access fails] → Keep immutable executables, publish selection metadata atomically, and defer activation while retaining the last-good selection.
- [Several Host processes share a cache] → Use a cache-scoped interprocess lock and recheck local state before publication.
- [Retained versions consume disk space] → Keep the initial policy explicit; do not prune versions that existing shells may still use.
- [Namespaced Explore changes invocation spelling] → Update shipped entry points and documentation together; leave upstream skill names intact.
- [No upstream workflow skills are installed yet] → Preserve browsing and replacement Explore, and explain explicit upstream setup for Propose and Apply.
- [Prompt contracts do not guarantee model compliance] → Test assembled guidance and perform live acceptance of collaboration, attribution, redaction, and reports.
- [Visual fidelity cannot always be inspected] → Disclose limitations and prefer a verified static storyboard.
- [Existing panel tests have unresolved baseline failures] → Establish results on the supported Node version, distinguish regressions from baseline failures, and never rewrite expected output merely to obtain a pass.

## Migration Plan

1. Implement private runtime management, process-local command exposure, the namespaced Explore provider, and executable injection while retaining panel routes and safety behavior. Remove the old non-panel registration in the same change.
2. Update panel and dependency-dashboard Explore drafts, runtime diagnostics, upstream-skill availability guidance, metadata, defaults, inventory, documentation, and delta specifications together.
3. Remove obsolete handwritten assets and updater infrastructure. Do not delete generated package copies by hand; let repository build and generation produce the corresponding removals.
4. Treat existing `alwaysOn` configuration as obsolete: report it once and ignore it rather than restoring delegation or failing plugin mounting. Remove it from shipped defaults and schema. Document its replacement by scoped session controls.
5. Preserve every user/project skill directory. Inventory conflicting legacy copies for guidance only. Do not delete a directory based on its name or byte similarity. User-requested cleanup requires inspecting the exact files and backing them up; official global skills remain independently managed by upstream initialization/update.
6. Preserve the global npm CLI and its shims. Activate only the private standalone selection and its process-local DSH environment contribution. Do not migrate persistent PATH or shell startup files. Plugin removal stops scheduling, prevents late reactivation, releases the owned process-local contribution, and leaves cache versions, global installations, skills, projects, and reports intact.
7. Test discovery, asset mapping, checksums, bounded extraction, version mismatch, cache ownership, lock contention, interrupted staging and metadata publication, Windows file-lock failures, corrupt current-state recovery, opt-out, invalid override, first-install failure, and last-good refresh behavior using disposable directories and mocked network/environment interfaces.
8. Test PATH insertion before child creation, Windows environment-key handling, duplicate avoidance, selection changes, explicit child environments, unrelated contributor preservation, disposal, and old-shell behavior using isolated child processes. Verify that persistent PATH, shell startup files, and a fixture representing the global npm installation remain unchanged. Tests must not change the live Host PATH or user skill roots.
9. In the dev profile, verify a newly launched DSH terminal and an agent command both resolve the selected managed version after readiness. Repeat after an update; verify the panel's absolute selection, retained old-shell behavior, and unchanged external-terminal/global npm resolution without restarting or reloading the host.
10. Test provider resolution with official global `openspec-explore`, a project upstream copy, and a deliberate namespaced override. Verify absence of the old section, picker, and six-skill provider. Exercise collaboration and page suspension independently.
11. Retain route authorization, workspace membership, traversal, process-timeout, review, archive, and cache tests. Add runtime-generation invalidation, coexistence, runtime-warning, and missing-upstream-skill cases. Check panel compatibility against the standalone CLI using throwaway workspaces.
12. Verify a full multi-session lifecycle: two sessions launch commands and browse while a refresh succeeds or fails; one session cancels, an archive operation retains its selection, and plugin disposal occurs with work in flight. Confirm no duplicate refresh, leaked timer, cross-workspace result, late PATH reactivation, or weakened archive gate.
13. After source inputs settle, format touched Markdown, build and generate once in repository-required order, then run affected suites and the configured batch gate. Run `pnpm gen:check` and repository validation; inspect generated diffs against source changes. Run setup/composition validators because setup inputs change. Do not lower test concurrency or bypass failures.
14. Run strict OpenSpec validation after the lead writes the artifacts. Perform representative live acceptance for a visible feature, internal architecture investigation, substantive refinement, direct lookup, suspended collaboration, suspended pages, incompatible answer-page override, and static verification fallback.
15. Release and roll out only through the repository's normal versioned procedure. Verify the selected runtime, DSH child-command exposure, namespaced Explore entry point, panel browsing, and guarded Archive behavior after rollout.

Runtime rollback selects the validated last-good cache version and updates future DSH child environments without touching projects or npm. Plugin rollback uses a corrective repository release with regenerated outputs. No persistent PATH cleanup is required because the plugin creates none. Cache deletion and user-skill cleanup remain separate explicit user actions.
