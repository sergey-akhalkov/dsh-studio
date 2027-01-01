# openspec-explore Specification

## Purpose
Safely maintain Explore-conditional project context for the official OpenSpec Explore workflow, preserving user configuration and supplying evidence-based collaboration and optional HTML guidance without introducing skills, aliases, providers, or always-on prompt sections.

## Requirements

### Requirement: Existing project configuration only

Context management SHALL use an existing OpenSpec root's `config.yaml`, or `config.yml` only when absent. It MUST NOT create roots, configs, or projects, or fall back from an unsupported preferred file. A missing `context` field MAY be added; an existing one MUST decode as a string.

#### Scenario: Preferred configuration exists

- **WHEN** both configuration filenames exist
- **THEN** the manager selects `openspec/config.yaml`
- **AND** it leaves `openspec/config.yml` untouched

#### Scenario: Alternate configuration exists

- **WHEN** `openspec/config.yaml` is absent and `openspec/config.yml` exists
- **THEN** the manager considers the existing alternate configuration under the same safety contract

#### Scenario: Preferred configuration is unsupported

- **WHEN** `openspec/config.yaml` exists but fails validation
- **THEN** the manager reports the cause without writing either configuration

#### Scenario: Project is not initialized

- **WHEN** the resolved project lacks an OpenSpec root or either supported configuration file
- **THEN** context synchronization is skipped with the missing prerequisite identified
- **AND** no root, configuration, skill, or project artifact is created

#### Scenario: Context field is absent

- **WHEN** an otherwise supported existing configuration has no `context` field
- **THEN** the manager can insert a string-valued context containing the managed block without altering unrelated configuration

### Requirement: Exact managed block and ownership

The manager SHALL delimit one managed block with the exact begin/end markers and `policy-revision: 1`. Ownership metadata outside the project MUST bind the block digest and policy revision; unowned, duplicate, incomplete, reordered, or manually edited blocks MUST prevent replacement.

#### Scenario: First managed insertion

- **WHEN** a supported context contains neither managed marker
- **THEN** the manager inserts one complete revision-1 block and records its ownership
- **AND** it preserves the decoded user context outside the inserted block and its required separator

#### Scenario: Current block already present

- **WHEN** the block matches its ownership metadata and current policy
- **THEN** synchronization reports `unchanged`
- **AND** it performs no configuration rewrite

#### Scenario: Owned policy upgrade

- **WHEN** a newer policy is available and the existing block matches the recorded prior digest
- **THEN** the manager may replace only that owned block after satisfying the backup and publication requirements
- **AND** it preserves user context outside the block

#### Scenario: Managed block edited manually

- **WHEN** the existing block differs from the recorded owned digest
- **THEN** the manager reports a context conflict and leaves the configuration unchanged
- **AND** it does not treat the edit as permission to regenerate the block

#### Scenario: Markers without ownership

- **WHEN** managed markers exist but matching ownership metadata is unavailable
- **THEN** the manager reports the ownership conflict without adopting or overwriting the block

#### Scenario: Duplicate or incomplete markers

- **WHEN** context contains multiple marker pairs, an unmatched marker, or reversed markers
- **THEN** the manager rejects automatic synchronization and preserves the original bytes

### Requirement: Source-preserving YAML editing

The manager SHALL edit YAML source ranges without serializing the document, preserving decoded user context, comments, order, unrelated values, untouched bytes, BOM, and EOL. It MUST reject invalid UTF-8/YAML, duplicate keys, aliases, merged or non-string context, custom tags, and unsafe edits.

#### Scenario: Existing scalar is extended

- **WHEN** a supported quoted, plain, or block string context requires a managed block
- **THEN** the edited scalar decodes to the original user context plus the managed addition
- **AND** comments and unrelated YAML source remain intact

#### Scenario: Unrelated values retain their kinds

- **WHEN** configuration contains supported mappings, sequences, booleans, numbers, or strings outside context
- **THEN** synchronization preserves their source and value kinds without normalizing or reserializing them

#### Scenario: BOM and line endings

- **WHEN** a valid source file contains a UTF-8 BOM or uses CRLF line endings
- **THEN** synchronization preserves the BOM and the file's line-ending convention

#### Scenario: Unsupported YAML

- **WHEN** the configuration contains a duplicate key, alias, merged context, custom tag, or non-string context
- **THEN** synchronization reports the specific unsupported construct and performs no configuration write

#### Scenario: Invalid encoding or syntax

- **WHEN** source bytes are not valid UTF-8 or the document is not valid YAML
- **THEN** synchronization reports the decoding or parsing failure without repairing or replacing the file

### Requirement: Bounded and safe configuration targets

The manager SHALL limit source configuration files to 1 MiB and the resulting decoded context to 50,000 UTF-8 bytes, including user context, separators, markers, and managed guidance. It MUST reject unsafe symlink or reparse targets, non-regular files, and ambiguous hard-linked configurations. Workspace, root, and configuration identity and containment MUST be established before reading for modification and rechecked before publication.

#### Scenario: Source exceeds the bound

- **WHEN** the configuration exceeds 1 MiB
- **THEN** synchronization reports the size limit and leaves the file unchanged

#### Scenario: Addition exceeds the context bound

- **WHEN** the proposed decoded context would exceed 50,000 UTF-8 bytes
- **THEN** the manager reports the limit without truncating user context or managed guidance

#### Scenario: Unsafe filesystem target

- **WHEN** resolution encounters an unsafe symlink or reparse target, a non-regular file, or ambiguous hard-link ownership
- **THEN** the manager refuses the write and identifies the filesystem safety cause

#### Scenario: Target identity changes

- **WHEN** the workspace, root, or configuration identity changes after inspection
- **THEN** the pending operation cannot publish to the old or substituted target

### Requirement: Backups and atomic publication

Before mutation, the manager SHALL save exact original bytes at a content-addressed backup under `<cacheRoot>/project-context/...` outside the project. It MUST lock by configuration identity across cache roots, revalidate, verify backups, and publish atomically after rechecking current content.

#### Scenario: Original configuration is backed up

- **WHEN** a valid configuration is about to change
- **THEN** its exact pre-edit bytes are preserved under their content hash before replacement
- **AND** no backup or ownership sidecar is added to the project

#### Scenario: Backup cannot be persisted

- **WHEN** the backup destination is unavailable or cannot safely preserve the original bytes
- **THEN** synchronization reports the failure and leaves the configuration unchanged

#### Scenario: Different cache roots share a project

- **WHEN** two Host processes with different runtime cache roots synchronize the same configuration
- **THEN** they serialize through the same configuration lock
- **AND** each rereads the configuration and verifies ownership before considering a write

#### Scenario: Concurrent user edit

- **WHEN** the configuration content changes between inspection and the pre-replace recheck
- **THEN** the pending candidate is not published
- **AND** the user's current content is preserved for a later bounded revalidation

#### Scenario: Replacement cannot complete safely

- **WHEN** atomic replacement fails or the filesystem cannot provide the required safe publication
- **THEN** the manager reports the failure without deleting the original configuration first
- **AND** the backup remains available

#### Scenario: Changed file is observed

- **WHEN** a previously checked configuration changes
- **THEN** the manager revalidates its encoding, YAML, bounds, target safety, markers, and ownership before any subsequent mutation
- **AND** a cached success does not authorize replacement of the changed file

### Requirement: Bounded optional pre-step synchronization

When Host `agent/pre-step` exists, the plugin SHALL await one context sync attempt bounded to five seconds before `next()`, without blocking failures. Missing services MUST NOT block mounting. It SHALL coalesce attempts, back off failures, and prevent stale publication after cancellation, timeout, workspace change, or disposal.

#### Scenario: Eligible agent step

- **WHEN** an agent step begins for a project due for context synchronization
- **THEN** the optional hook awaits one bounded attempt before invoking `next()`
- **AND** it invokes `next()` even when synchronization fails

#### Scenario: Repeated steps within the success window

- **WHEN** another step targets an unchanged configuration within the success retry window
- **THEN** the manager reuses the eligible recorded outcome without rewriting the configuration

#### Scenario: Repeated failure

- **WHEN** synchronization has failed and the failure backoff has not elapsed
- **THEN** subsequent steps retain the observable failure without starting a tight retry loop
- **AND** those agent steps continue

#### Scenario: Synchronization times out

- **WHEN** an attempt reaches five seconds
- **THEN** the hook releases the agent step with a timeout result
- **AND** unfinished work cannot publish later

#### Scenario: Workspace switches during an attempt

- **WHEN** the session switches to a different workspace before publication
- **THEN** the old attempt cannot write using the obsolete binding
- **AND** a subsequent eligible attempt resolves the new project's root and configuration

#### Scenario: Cancellation or disposal

- **WHEN** an attempt is cancelled or the plugin is disposed before publication
- **THEN** pending work cannot later replace configuration or publish a successful synchronization result

#### Scenario: Optional hook unavailable

- **WHEN** the Host does not provide `agent/pre-step`
- **THEN** the plugin remains mounted and reports automatic context synchronization as unavailable
- **AND** panel browsing does not substitute as a write trigger

### Requirement: Independent synchronization and observable status

Context sync SHALL use neither CLI nor network, and runtime or panel activity MUST NOT trigger writes. The manager SHALL expose `not-checked`, `updated`, `unchanged`, `skipped`, `error`, and `unavailable` statuses scoped to the workspace/config with causes, without claiming skill availability.

#### Scenario: Runtime unavailable

- **WHEN** the CLI is unavailable but an eligible pre-step resolves a supported existing configuration
- **THEN** context synchronization can proceed without invoking the CLI or contacting the network

#### Scenario: No attempt yet

- **WHEN** no synchronization result exists for the current binding
- **THEN** status is `not-checked`, not an inferred success

#### Scenario: Successful update or no-op

- **WHEN** synchronization safely publishes a change or confirms the current owned block
- **THEN** status is respectively `updated` or `unchanged`

#### Scenario: Skipped or unavailable synchronization

- **WHEN** a project lacks the required root or configuration, or the synchronization service cannot operate
- **THEN** status distinguishes `skipped` from `unavailable` and explains the prerequisite or service limitation

#### Scenario: Conflict or operational failure

- **WHEN** synchronization encounters unsupported configuration, a manual conflict, timeout, or filesystem failure
- **THEN** status identifies the specific cause and next action without overwriting user edits
- **AND** the agent step remains available

#### Scenario: Status is only observed

- **WHEN** the panel or another consumer requests context status
- **THEN** the manager returns the recorded state without validating or modifying the project as a side effect

### Requirement: Explore collaboration guidance

The block SHALL require two independent drafts for substantive Explore investigations with collaboration active. The lead MUST independently investigate and form its own draft while no Codex answer is present, then start a fresh read-only, text-only `subagent_codex` call with the redacted user task and compare both drafts against verified evidence and merge their best ideas into one lead-owned proposal. Explore MUST NOT authorize implementation or review verdicts.

#### Scenario: Substantive investigation

- **WHEN** official Explore receives a substantive investigation with collaboration active
- **THEN** the lead independently investigates and forms its own draft before starting a fresh Codex call or offering a solution
- **AND** Codex independently inspects the repository after receiving only the redacted user task and minimal context
- **AND** the lead compares and merges only after both independent drafts exist

#### Scenario: Both independent drafts exist

- **WHEN** the lead and Codex have each formed an independent draft
- **THEN** the lead compares both against verified evidence and merges stronger ideas and useful parts from both into one proposal
- **AND** it does not merely average the drafts or defer to either model
- **AND** material disagreements, trade-offs, and unresolved questions remain visible

#### Scenario: Substantive follow-up

- **WHEN** a new user request materially changes an Explore proposal and collaboration remains active
- **THEN** the lead first independently revisits its own draft while no new Codex answer is present
- **AND** it starts a fresh `subagent_codex` call with that request and only minimal user-visible context needed to understand it
- **AND** it sends neither accumulated research nor its draft and never continues through `send_message`
- **AND** it compares and merges after both revised drafts exist

#### Scenario: Lookup or minor clarification

- **WHEN** the user asks for a pure fact lookup or minor clarification that leaves the draft unchanged
- **THEN** the guidance permits a direct answer without a Codex call

#### Scenario: Explore ends

- **WHEN** the user leaves Explore for implementation or another workflow
- **THEN** the managed block's collaboration and report instructions no longer apply to that work

### Requirement: User-request-only redacted read-only handoffs

Each Codex assignment SHALL give the same user task verbatim in its original language after secret redaction, framed directly as the user's request, with only minimal user-visible context needed to understand it. It MUST NOT include lead-gathered facts, evidence packs, research conclusions, preferred options, rankings, analysis, or the lead's draft. Codex MUST independently inspect the repository and return a text-only draft under an explicit read-only boundary.

#### Scenario: Initial assignment

- **WHEN** the lead prepares a substantive Codex investigation
- **THEN** it supplies the user's task verbatim in its original language except for secret redaction, framed directly as the user's request
- **AND** any conversation context is user-visible and limited to what is needed to understand the request
- **AND** it asks for an independent draft in the user's language with inspected evidence, a proposed solution, alternatives, risks, and unanswered questions

#### Scenario: Lead has already gathered material

- **WHEN** the lead has facts, an evidence pack, research conclusions, preferred options, rankings, analysis, or a draft
- **THEN** none of that material is included in the Codex assignment
- **AND** user-visible context is not used to package that material as a brief for the lead's solution
- **AND** Codex establishes its own evidence through independent repository inspection

#### Scenario: Read-only boundary

- **WHEN** Codex receives an investigation
- **THEN** the assignment explicitly prohibits implementation, file writes, installation, report generation, and review verdicts
- **AND** Codex returns text only without creating artifacts
- **AND** agreement between models grants no implementation or review approval

#### Scenario: Redaction on every call

- **WHEN** an initial or follow-up request or its minimal context contains credentials, tokens, keys, or secrets
- **THEN** every occurrence is replaced with a synthetic marker before transmission
- **AND** the lead explicitly identifies the redacted categories in the visible reply without exposing their values

#### Scenario: Follow-up assignment

- **WHEN** a substantive follow-up requires a fresh Codex call
- **THEN** the new user request is supplied verbatim in its original language after secret redaction with only minimal user-visible context needed to understand it
- **AND** the same exclusions and read-only boundary apply without carrying forward accumulated lead research or drafts

### Requirement: Attribution and collaboration controls

The block SHALL require the complete usable Codex draft verbatim beneath a Codex attribution line, followed by the separately identified lead-owned merged proposal and adopted material Codex ideas. It MUST distinguish verified evidence, proposals, and open questions and never attribute lead synthesis or reports to Codex. It SHALL preserve suspension, independent page controls, and an explained lead-only fallback. Model selection MUST remain native-route configuration.

#### Scenario: Both models contribute

- **WHEN** both independent drafts exist and Codex's draft is usable
- **THEN** the lead presents the complete Codex draft verbatim in chat beneath a line naming Codex
- **AND** it follows with its separately identified merged proposal or report introduction and states which material Codex ideas it adopted
- **AND** verified evidence, proposals, open questions, material disagreements, and trade-offs remain distinguishable

#### Scenario: Eligible report

- **WHEN** the unchanged answer-page policy permits a report
- **THEN** the report presents the lead-owned merged proposal and may distinguish Codex's draft contribution
- **AND** neither the merged synthesis nor the report is attributed to Codex

#### Scenario: Collaboration suspended

- **WHEN** the user says `stop explore collaboration`, `stop change delegation`, or `normal mode`
- **THEN** collaboration is suspended for the session until the user explicitly resumes it
- **AND** continuing the discussion or reinvoking Explore does not resume collaboration
- **AND** the lead may answer without another Codex call

#### Scenario: Independent page controls

- **WHEN** collaboration or automatic pages are suspended
- **THEN** the other control retains its independent state
- **AND** an explicit one-reply page request does not resume automatic pages or Codex collaboration

#### Scenario: Codex cannot contribute

- **WHEN** the native route is unavailable, fails, times out, or returns no usable draft
- **THEN** the lead briefly states the limitation and supplies its own evidence-based draft
- **AND** it does not fabricate a Codex contribution or attribution

#### Scenario: Native model selection

- **WHEN** the guidance requests a Codex call
- **THEN** model selection remains with native route configuration rather than being embedded in the guidance

### Requirement: Persistent page suspension control

The block SHALL persist an acknowledged `stop answer pages` control in a session-scoped marker at `<workspace>/.tmp/answers/.controls/<DSH_SESSION_ID>.pages-suspended` so suspension survives context changes or compaction. Every later Explore reply MUST check that marker before planning any report write, card, or link. An explicit one-reply page request renders only that reply and MUST leave the marker in place.

#### Scenario: Suspension is recorded

- **WHEN** the user says `stop answer pages`
- **THEN** the lead creates the session-scoped marker, rejecting path separators or `..` in the session id
- **AND** it acknowledges that automatic pages remain suspended until the session ends

#### Scenario: Earlier suspension survives lost chat context

- **WHEN** a later Explore reply in the same session plans a report while earlier chat turns are no longer in context
- **THEN** the lead reads `DSH_SESSION_ID` and checks the marker before writing, presenting, or linking anything
- **AND** an existing marker keeps that reply text-only without a report rewrite, card, or link

#### Scenario: One-reply page keeps the marker

- **WHEN** automatic pages are suspended and the current reply explicitly requests one page
- **THEN** the lead may render only that reply
- **AND** the marker remains for later replies

### Requirement: Optional compatible HTML reports

The block SHALL permit optional lead-owned `answer-me-with-html` reports and prototypes only when the resolved skill is compatible with offline, confined, bounded rendering. It MUST respect local precedence and page controls, preserve chat on incompatibility, and leave reports untouched for text-only, minor, or suspended-page replies unless the current reply itself explicitly requests a page.

#### Scenario: Compatible report requested

- **WHEN** an Explore answer warrants a report and the resolved rendering skill is compatible
- **THEN** the lead may produce a report presenting its merged proposal and distinguishing verified evidence and open questions
- **AND** the report may distinguish Codex's draft contribution while the complete usable Codex draft remains separately attributed in chat
- **AND** a permitted lead-only fallback remains identified as lead-authored

#### Scenario: Incompatible local override

- **WHEN** a higher-precedence answer-page skill lacks the required safety or rendering contract
- **THEN** its precedence is preserved and the lead makes no report write
- **AND** the answer remains in chat with the limitation stated

#### Scenario: Text-only answer

- **WHEN** the user requests plain text only
- **THEN** the managed guidance authorizes no report generation for that reply

#### Scenario: Explicit page during suspension

- **WHEN** automatic pages are suspended and the user explicitly requests an HTML explanation
- **THEN** the lead may render that reply if compatible support is available
- **AND** automatic pages remain suspended afterward

#### Scenario: Later substantive reply after a one-reply page

- **WHEN** automatic pages remain suspended and a later substantive reply does not itself explicitly request a page
- **THEN** the lead keeps that reply in chat
- **AND** it does not rewrite, present, card, or link the report

### Requirement: Confined illustrative reports and verification

Report artifacts and renderer state SHALL remain under `<workspace>/.tmp/answers/` after symlink resolution, with visible and embedded source sanitized. Prototypes SHALL be labelled, synthetic, bounded, keyboard-operable, reduced-motion aware, and script-free. The lead SHALL verify presentation and disclose limits.

#### Scenario: Report preparation

- **WHEN** a compatible report is produced
- **THEN** all drafts, output, staging files, and renderer state stay within `.tmp/answers`
- **AND** the lead sanitizes visible and embedded content before writing

#### Scenario: User-facing prototype

- **WHEN** a visible interaction helps assess the proposal
- **THEN** the lead may use standard report components or a compatible bounded HTML/CSS prototype with manually navigable demonstration states
- **AND** the prototype identifies its proposed behavior and synthetic data without executing the feature

#### Scenario: Internal investigation

- **WHEN** the proposal has no meaningful user-visible interaction
- **THEN** the report uses explanatory text or diagrams without inventing an application interface

#### Scenario: Escaping destination

- **WHEN** a report path resolves outside the permitted directory
- **THEN** the lead performs no write through that path and preserves the chat answer

#### Scenario: Verification before presentation

- **WHEN** inspection capabilities are available
- **THEN** the lead checks opening, readability, project fidelity, clipping, overlap, every demonstrated state, and the return path
- **AND** it corrects and rechecks defects before claiming success

#### Scenario: Verification is limited

- **WHEN** interactive inspection cannot succeed
- **THEN** the lead prefers a verified static storyboard where possible and discloses remaining limits
- **AND** successful rendering alone is not claimed as visual or interactive acceptance

### Requirement: Report reuse and preservation

The managed guidance SHALL require eligible refinements of the same Explore investigation to reuse its existing report paths and repeat affected verification. Separate investigations MUST use distinct available paths. Failed refinement MUST preserve earlier successful output without presenting it as the current result.

#### Scenario: Material refinement

- **WHEN** new evidence changes an investigation and another report is eligible
- **THEN** the lead updates the existing report paths and verifies the revised content and affected states

#### Scenario: Separate investigation

- **WHEN** the user begins a different investigation
- **THEN** its report uses distinct available paths without overwriting the earlier report

#### Scenario: Rendering fails

- **WHEN** a report or refinement cannot be rendered successfully within the resolved skill's bounds
- **THEN** the current answer remains in chat
- **AND** earlier successful output is preserved without a missing or stale current-result link

### Requirement: Removal preserves context and backups

Disabling or uninstalling the plugin SHALL stop synchronization and prevent late publication without deleting the managed context block, user context, backups, ownership metadata, or reports. The persisted block SHALL remain Explore-conditional after plugin removal. Removal MUST NOT rewrite project configuration or user-owned skills.

#### Scenario: Plugin removed after synchronization

- **WHEN** the plugin is disabled or uninstalled after a successful context update
- **THEN** the managed block and user context remain in the project configuration
- **AND** backups and ownership metadata remain outside the project

#### Scenario: Removal with pending work

- **WHEN** the plugin is removed while synchronization is pending
- **THEN** pending work cannot later publish a configuration change

### Requirement: Official Explore through delivered skill guidance

The plugin SHALL append its Explore-conditional collaboration guidance to the loaded body of the
delivered `openspec-explore` skill, before the adapter note, scoped to official Explore or explicit
Explore requests. It MUST NOT modify cached upstream skill files or any workspace file, including
`openspec/config.yaml`, and MUST NOT register a pre-step context synchronization hook.

#### Scenario: Official Explore loads the delivered guidance

- **WHEN** the model loads the plugin-delivered `openspec-explore` skill
- **THEN** its body includes `## DSH Explore collaboration` before the adapter note
- **AND** the cached upstream `SKILL.md` remains unchanged

#### Scenario: Another workflow loads no Explore guidance

- **WHEN** the model loads Propose, Update, Apply, Sync, or Archive
- **THEN** the delivered body contains no Explore collaboration guidance

#### Scenario: Workspace files stay untouched

- **WHEN** the plugin mounts, serves skills, or an agent step runs
- **THEN** no workspace file, including `openspec/config.yaml`, is created or modified

#### Scenario: User-owned workflow override

- **WHEN** a higher-precedence local skill overrides an official workflow
- **THEN** the plugin preserves its precedence and contents
- **AND** the override receives no plugin-owned Explore guidance

#### Scenario: No independent prompt contribution

- **WHEN** the plugin mounts or a session begins
- **THEN** Explore customization registers no Explore-specific alias, always-on delegation section,
  or root-guidance prompt loader
- **AND** the plugin's general workflow skill delivery and change-delegation pointer remain governed
  by `openspec-skills`

### Requirement: Feasible option verification in Explore

Before offering options, the Explore guidance SHALL require the lead to verify each essential
mechanism against actual source and contracts of the pinned/installed target version and allowed
repositories. Active, available Codex collaboration SHALL independently verify the same. Options
SHALL record checked evidence; missing, future-API or unapproved external dependencies MUST NOT be
selectable.

#### Scenario: Option verified against real contracts

- **WHEN** Explore offers a UI, API, tool or skill option
- **THEN** the lead verifies its essential mechanism against the actual source and contracts of the
  pinned/installed target version and the allowed repositories
- **AND** when collaboration is active and Codex is available, the independent Codex draft verifies
  it too
- **AND** the lead merges material disagreements before offering options
- **AND** the offered option states its mechanism, scope, checked evidence, dependencies,
  unresolved assumptions, status and remaining limits

#### Scenario: Collaboration suspended or Codex unavailable

- **WHEN** Explore collaboration is suspended or Codex is unavailable, fails, times out or returns
  no usable draft
- **THEN** the lead-only draft keeps the same feasibility evidence threshold and discloses the
  limitation without fabricating Codex contribution
- **AND** it does not treat the lead-only check as a review verdict

#### Scenario: Missing or future capability

- **WHEN** an option depends on an API, slot or contract absent from the pinned/installed target
  version or available only in a future release
- **THEN** the guidance requires marking that option blocked and excluding it from the selectable
  variants

#### Scenario: Unapproved external change

- **WHEN** an option requires changing another repository or product, or waiting for its release,
  without explicit user acceptance, allowed scope and verified source/access
- **THEN** the option is a stated blocker and is not shown as implementable

#### Scenario: Unsettled critical assumption

- **WHEN** source and contracts do not confirm a critical property and no permitted bounded
  technical check settles it
- **THEN** the option remains unverified and is not offered for selection
- **AND** Explore performs no implementation to resolve it

#### Scenario: Research boundary preserved

- **WHEN** the feasibility gate completes in Explore
- **THEN** it grants no implementation approval and no review verdict

### Requirement: Verified prototype mechanisms in Explore

Explore prototypes SHALL demonstrate only verified mechanisms, and an illustrative label MUST NOT
excuse an impossible or out-of-scope flow. When only one mechanism is confirmed, visual directions
SHALL stay within it rather than inventing infeasible alternatives. Explore MUST NOT implement to
prove feasibility.

#### Scenario: Prototype shows verified mechanism

- **WHEN** Explore presents a prototype
- **THEN** every demonstrated interaction maps to a verified mechanism
- **AND** an illustrative label does not make an impossible or out-of-scope flow selectable
- **AND** visual directions remain within a confirmed mechanism when only one mechanism is viable

### Requirement: Approved design handoff to the change

Explore SHALL keep prototypes as scratch files under `<workspace>/.tmp/answers/` and MUST NOT write
OpenSpec artifacts or project files. When the user approves a prototype or UX direction, Explore
SHALL report the selected prototype path, approved states/flows and user decision for
Propose/Update to copy into the tracked change reference.

#### Scenario: Approved prototype handoff

- **WHEN** the user approves an Explore prototype direction
- **THEN** the lead reports the selected prototype path, approved states/flows and user decision
  for Propose/Update
- **AND** Explore writes no OpenSpec artifact and leaves project files unchanged

#### Scenario: Scratch prototype remains scratch

- **WHEN** Explore renders or refines a prototype
- **THEN** it remains under `<workspace>/.tmp/answers/` until Propose/Update copies the approved
  reference into the change

### Requirement: Native answer-me-with-html design guidance

For relevant architecture and design investigations, the Explore guidance SHALL direct the lead to explain the solution in the existing HTML report using only native `answer-me-with-html` components. It MUST reuse `explorer` for C4-like levels and `flow` with groups and `steps` for boundaries, roles and technologies. It MUST stay within the existing scratch report lifecycle and MUST NOT require a new renderer, artifact type or upstream change.

#### Scenario: Relevant multi-level architecture

- **WHEN** an eligible Explore investigation needs to explain an architecture with nested levels
- **THEN** the guidance selects `explorer` levels and `flow` diagrams with groups and `steps`
- **AND** it asks for the smallest useful set of levels with roles and technologies explained
- **AND** it does not invent a UI prototype for an internal architecture change

#### Scenario: Report uses only native diagram components

- **WHEN** the guidance asks for an architecture or UML view inside an Explore report
- **THEN** the view uses the installed native components rather than hand-authored HTML, CSS or SVG
- **AND** trivial clarifications and investigations with no design value require no such diagrams

### Requirement: Native diagram change semantics

The guidance SHALL assign green `+` to new, blue `~` to changed and red `-` to removed elements, with unchanged elements neutral, and SHALL apply markers to relationships where the component supports them. It MUST use `state` and `er` where their change markers work, keep `class` and `sequence` neutral, show a replaced relationship as removed plus added, and MUST NOT claim typed C4, validated cross-level consistency or a blue changed relationship.

#### Scenario: Changed elements use the semantic colors

- **WHEN** a native diagram marks entities or relationships for a plan
- **THEN** new items use `+` and green, changed items use `~` and blue, and removed items use `-` and red
- **AND** unchanged or reused items stay neutral rather than receiving a change color
- **AND** a static highlight such as `*` is not presented as a change marker

#### Scenario: C4-like levels are an explicit convention

- **WHEN** `explorer` or `flow` presents a C4-like context, container or component level
- **THEN** groups express boundaries and `steps` or labels explain roles and technologies
- **AND** the guidance states that the renderer does not type or validate C4 elements or cross-level consistency

#### Scenario: Relationship changes have no blue state

- **WHEN** a diagram changes a relationship, including its label or contract
- **THEN** the old relationship is removed with `-` and red and the new relationship is added with `+` and green
- **AND** the guidance does not use `~` on a relationship or present a single blue relationship as supported

#### Scenario: UML views stay honest about markers

- **WHEN** `class` or `sequence` shows types, members or messages
- **THEN** the guidance keeps those views neutral because they have no change markers
- **AND** it uses marker-capable `state` or `er` views when the change semantics must be visible

### Requirement: Design diff theme delivery and installation

The plugin SHALL ship the approved `design-diff` theme asset and append its runtime path to delivered Explore guidance. For a report using change markers, the lead SHALL copy the asset to `<workspace>/.tmp/answers/.am/themes/design-diff.json` within the confined renderer home and select `theme: design-diff`. The guidance SHALL state that this theme also colors warnings blue. If the theme cannot be installed, the report SHALL disclose the default palette instead of claiming the approved colors.

#### Scenario: Delivered guidance names the theme asset

- **WHEN** the plugin delivers the `openspec-explore` skill
- **THEN** its appended guidance names the runtime path of the shipped `design-diff` theme asset
- **AND** the same path is available to the read-only rulebook without changing other workflow skills

#### Scenario: Marker report installs the approved palette

- **WHEN** the lead renders an Explore report with `+`, `~` or `-` markers
- **THEN** it copies the shipped asset into `<workspace>/.tmp/answers/.am/themes/design-diff.json` after confirming that destination stays in the renderer home
- **AND** the draft selects `theme: design-diff` so the self-contained report carries the approved colors

#### Scenario: Blue warnings are not change markers

- **WHEN** a marker report uses the `design-diff` theme and contains a warning callout or note
- **THEN** the guidance explains that the shared `--warn` token makes warnings blue as well as changed elements
- **AND** it does not treat a blue warning as a change marker or rely on color alone for severity

#### Scenario: Theme installation is unavailable

- **WHEN** the theme asset cannot be copied, is rejected by the renderer or leaves the confined renderer home
- **THEN** the report uses the default theme without presenting the palette as approved
- **AND** the reply states the palette limitation while preserving the chat answer and the report if it is otherwise valid

### Requirement: Journey-first prototype selection in Explore

The delivered Explore guidance SHALL require any UX-affecting change to describe one user journey
with entry, actors, handoffs and recovery, then present at least three complete clickable journey
variants that differ structurally while staying product-native and feasible. The user SHALL choose
one variant before handoff; Explore SHALL report the chosen path, states and decision without writing
project artifacts. The report-embed limit SHALL NOT reduce the three standalone prototypes.

#### Scenario: UX-affecting change

- **WHEN** a change affects what a user sees, reads, chooses, does or waits for
- **THEN** Explore guidance requires one user journey from entry through the outcome, including
  actors, handoffs and recovery
- **AND** it requires at least three complete clickable variants, with no exception for small changes
  or a single confirmed mechanism

#### Scenario: Structurally different variants

- **WHEN** the three variants are produced
- **THEN** all share one user story, demonstration data and product visual language
- **AND** they differ in journey structure such as entry point, order of actions, main screen object,
  handoff or disclosure
- **AND** a colour, shadow or typography restyle alone is not a variant
- **AND** each variant exposes the relevant first-entry, waiting, success, error, cancel and return
  states

#### Scenario: User chooses before handoff

- **WHEN** Explore shows the variants
- **THEN** it waits for the user to choose one complete variant
- **AND** it reports the selected path, approved states and user decision for Propose/Update
- **AND** it does not choose for the user or implement the change

#### Scenario: Report embed and standalone files

- **WHEN** an Explore report embeds one bounded illustrative prototype
- **THEN** the report retains its single script-free embed limit
- **AND** the three complete interactive prototypes remain separate scratch files under
  `<workspace>/.tmp/answers/`
- **AND** Explore writes no OpenSpec artifact or project file

#### Scenario: No user-visible effect

- **WHEN** a change is internal and has no effect on a user interface or journey
- **THEN** the journey-variant requirements do not apply

### Requirement: Self-evident path and product fidelity in Explore

The delivered Explore guidance SHALL require journey prototypes to follow Don't Make Me Think and the
product's visual language: each state has an obvious next action and visible result, no unexplained
terminology or noise, and components, spacing, typography and copy follow the existing product. A UI
defect or avoidable friction found in a shown prototype SHALL be repaired before the direction is
offered for approval.

#### Scenario: Self-evident state

- **WHEN** a journey prototype shows a step or wait state
- **THEN** the next action and its result are self-evident without the author's explanation
- **AND** waiting is distinguishable from completion and an error names its cause and recovery

#### Scenario: Product-native visual result

- **WHEN** a prototype is constructed from the captured product interface
- **THEN** it reuses the product's components, tokens, typography, spacing and copy patterns
- **AND** stray, foreign or decorative details do not appear
- **AND** pixel-perfect is treated as visual consistency and precision rather than a fixed matrix of
  themes and window sizes

#### Scenario: Defect before approval

- **WHEN** an author or reviewer finds a visible UI defect or avoidable friction in a shown prototype
- **THEN** the prototype is repaired before the direction is offered for approval
- **AND** a known defect is not carried into handoff

### Requirement: Change capture hands off to Propose

When the user accepts creating an OpenSpec change from Explore, the delivered Explore guidance
SHALL require loading `openspec-propose` and following its complete planning workflow with delivery
guidance. The upstream `references/create-change.md` path MUST NOT terminate the capture or replace
Propose, and every captured change SHALL produce the full plan before review or handoff. Cached
upstream skill files remain unchanged.

#### Scenario: Create accepted from Explore

- **WHEN** the user in official Explore accepts creating an OpenSpec change
- **THEN** the delivered guidance directs the model to load `openspec-propose` and follow its complete planning workflow

#### Scenario: Create-change shortcut is not terminal

- **WHEN** the model has read `references/create-change.md` after user consent
- **THEN** it does not treat artifact `done` status as plan handoff and does not present the plan before an independent spec-review PASS

#### Scenario: Upstream cache stays untouched

- **WHEN** the plugin delivers the Explore handoff guidance
- **THEN** the cached upstream `openspec-explore` skill and its reference files remain unchanged
