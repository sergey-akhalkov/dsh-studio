## MODIFIED Requirements

### Requirement: Local skill precedence

The plugin SHALL rely on the Host's effective official OpenSpec skill catalog and preserve normal user/project precedence. It MUST NOT register competing definitions, change provider rank, overwrite local skills, or bypass an effective local override. Panel availability MUST distinguish missing workflows and observable local overrides from the official workflow and from context synchronization status.

#### Scenario: Local copy wins

- **WHEN** a project or user skill overrides `openspec-explore`
- **THEN** the Host resolves that local definition normally
- **AND** the plugin leaves it intact and reports its effective provenance where observable

#### Scenario: Other official names unaffected

- **WHEN** one OpenSpec workflow has a local override
- **THEN** the plugin does not change resolution of the other official workflow names

#### Scenario: Other packaged names unaffected

- **WHEN** one official workflow name is overridden locally
- **THEN** the other official workflow names remain resolvable and loadable

#### Scenario: Context does not prove override behavior

- **WHEN** a managed Explore context block is present and the effective Explore skill is locally overridden
- **THEN** availability distinguishes the override from context synchronization success
- **AND** it does not claim that the override consumes or enforces the managed guidance

### Requirement: Project-local spec root model

The plugin SHALL resolve OpenSpec projects within the current session's authorized workspace and operate only on an existing project-local OpenSpec root. Context synchronization MUST use an existing `openspec/config.yaml`, or `openspec/config.yml` only when the preferred file is absent. It MUST NOT create a missing root or config, initialize a project, migrate stores, or install workflow skills.

#### Scenario: Existing root and preferred config

- **WHEN** an eligible project has both configuration filenames
- **THEN** synchronization selects `openspec/config.yaml`
- **AND** it leaves `openspec/config.yml` untouched

#### Scenario: Fallback filename

- **WHEN** `openspec/config.yaml` is absent and an eligible `openspec/config.yml` exists
- **THEN** synchronization uses the existing fallback file

#### Scenario: Invalid preferred config

- **WHEN** the preferred config exists but fails validation
- **THEN** synchronization reports the failure without modifying it or falling through to the other filename

#### Scenario: Missing root or config

- **WHEN** the workspace has no OpenSpec root or its root has neither configuration file
- **THEN** synchronization reports a skipped result with the reason
- **AND** it creates no root, config, or skill file

#### Scenario: Existing root

- **WHEN** a workspace already contains `openspec/` and context synchronization runs
- **THEN** it operates only on that root and adds no store flag or store configuration

#### Scenario: Fresh workspace

- **WHEN** no `openspec/` root exists and the user asks for OpenSpec work
- **THEN** the guidance remains explicit upstream setup and the plugin creates no root itself

#### Scenario: No store guidance

- **WHEN** the plugin documentation is inspected
- **THEN** it does not recommend a store or `defaultStore`

## ADDED Requirements

### Requirement: Official workflows without plugin-owned registration

The plugin SHALL reuse official default OpenSpec skills, including `openspec-explore`, and SHALL NOT provide workflow skills, a skill provider, aliases, or replacement namespaced workflows. It MUST NOT register an always-on OpenSpec prompt section or load root guidance into the prompt. Upstream skill installation and refresh MUST remain explicit operations.

#### Scenario: Plugin mounts

- **WHEN** the rebuilt plugin mounts
- **THEN** it registers no six-skill provider, replacement Explore provider, alias, or OpenSpec prompt section
- **AND** it does not load root guidance into the assembled prompt

#### Scenario: Official skills absent

- **WHEN** official Explore, Propose, or Apply skills are absent from the effective catalog
- **THEN** availability reports the missing workflows and explicit setup guidance
- **AND** mounting and panel browsing do not install them

#### Scenario: Literal panel drafts

- **WHEN** the panel offers Explore, Propose, or Apply
- **THEN** its drafts remain `/openspec-explore `, `/openspec-propose `, and `/openspec-apply-change <name>`
- **AND** it introduces no replacement command or picker

### Requirement: Supported project-context customization

The plugin SHALL maintain Explore customization only in the supported project `context` string. The managed text MUST state that it applies only when running the official Explore workflow or explicitly asking for Explore, supplements official instructions, and does not authorize implementation. The plugin MUST NOT substitute per-artifact `rules`, `operations`, lifecycle hooks, presets, or global `config.json` fields as an Explore integration.

#### Scenario: Official Explore reads project context

- **WHEN** official Explore reads an eligible project's synchronized configuration
- **THEN** it receives the managed Explore guidance through `context`

#### Scenario: Another workflow reads context

- **WHEN** Propose, Apply, Archive, or another workflow receives the project-wide context
- **THEN** the managed wording does not activate Explore collaboration or report behavior for that workflow

#### Scenario: No unsupported configuration hook

- **WHEN** customization is synchronized
- **THEN** no Explore operation, lifecycle hook, preset, global context field, or per-artifact rule is created

### Requirement: Managed block identity and ownership

The managed context block SHALL use exactly `<!-- dsh-studio:openspec-explore:begin -->` and `<!-- dsh-studio:openspec-explore:end -->` and include `policy-revision: 1`. Synchronization MUST preserve decoded user context outside the block, track managed ownership, and be idempotent. It MUST reject duplicate, incomplete, unrecognized, or manually edited managed blocks rather than overwriting them.

#### Scenario: First insertion

- **WHEN** an eligible config has no managed markers
- **THEN** synchronization preserves existing decoded user context and inserts one revision-1 managed block with only the needed separators

#### Scenario: Context field absent

- **WHEN** an otherwise eligible config mapping has no `context` field
- **THEN** synchronization may add a string field containing the managed block without rewriting unrelated fields

#### Scenario: Matching block

- **WHEN** the recognized managed block already matches the expected content
- **THEN** synchronization reports unchanged and does not rewrite the config

#### Scenario: Manual edit

- **WHEN** the managed block differs from its recognized owned content
- **THEN** synchronization reports a conflict and leaves the config unchanged

#### Scenario: Duplicate or incomplete markers

- **WHEN** markers are duplicated, unmatched, nested, or otherwise ambiguous
- **THEN** synchronization rejects the candidate without selecting a block to overwrite

### Requirement: Source-preserving bounded YAML edits

The context manager SHALL use validated source-range edits rather than whole-document serialization. It MUST preserve comments, field order, unrelated value kinds, untouched bytes, BOM, EOL convention, and decoded user context. It MUST limit source input to 1 MiB and resulting decoded context to 50,000 UTF-8 bytes. Invalid UTF-8 or YAML, duplicate keys, aliases, merged context, non-string context, custom tags, and unsafe ambiguous structures MUST be rejected.

#### Scenario: Existing scalar style

- **WHEN** valid user context uses a supported quoted, folded, or literal scalar
- **THEN** the resulting decoded user text remains intact
- **AND** bytes outside the required scalar edit remain unchanged

#### Scenario: Unrelated configuration

- **WHEN** a config contains comments and unrelated scalar, mapping, or sequence values
- **THEN** synchronization preserves their comments, order, value kinds, and untouched source bytes

#### Scenario: Encoding and line endings

- **WHEN** an eligible config uses a UTF-8 BOM or CRLF line endings
- **THEN** the edit preserves that BOM and EOL convention

#### Scenario: Invalid or unsupported YAML

- **WHEN** the source contains invalid UTF-8, invalid YAML, duplicate keys, aliases, merged context, a non-string context, or custom tags
- **THEN** synchronization reports an error without writing a replacement config

#### Scenario: Size limit

- **WHEN** the source exceeds 1 MiB or the proposed decoded context exceeds 50,000 UTF-8 bytes
- **THEN** synchronization rejects the update without truncating user content

#### Scenario: Candidate verification

- **WHEN** a candidate source edit is prepared
- **THEN** it is reparsed and checked for the intended context and preservation of unrelated values before publication

### Requirement: Safe filesystem identity and cross-cache serialization

The context manager SHALL validate workspace/config containment and filesystem identity and reject unsafe symlink or reparse targets, non-regular configuration files, and ambiguous hard-linked configs. Writes to the same canonical project/config identity MUST share serialization across Host processes even when their runtime cache roots differ.

#### Scenario: Unsafe target

- **WHEN** the selected config or its resolution involves an unsafe link, reparse target, non-regular file, or ambiguous hard link
- **THEN** synchronization reports the unsafe target and performs no config replacement

#### Scenario: Differing cache roots

- **WHEN** two Hosts with different `cacheDir` values synchronize the same config
- **THEN** they share the project/config lock and recheck source state after acquiring it

#### Scenario: Separate projects

- **WHEN** sessions synchronize different projects
- **THEN** each attempt remains bound to its own authorized workspace and config
- **AND** no project's content or status is published as the other's result

### Requirement: Backup before atomic context publication

Before replacing a config, the context manager SHALL preserve its exact original bytes in a content-addressed backup at `<cacheRoot>/project-context/<workspace-key>/<config-key>/backups/<content-hash>.yaml` and maintain ownership metadata. It MUST validate backup ownership and content, stage safely, and replace atomically after rechecking source bytes, target identity, containment, cancellation, and session binding. A changed source MUST be revalidated rather than overwritten from stale input.

#### Scenario: Successful update

- **WHEN** a validated context change is published
- **THEN** the original config bytes have a verified content-addressed backup and ownership metadata
- **AND** the config replacement is atomic

#### Scenario: Existing backup

- **WHEN** the expected backup path already exists
- **THEN** synchronization verifies its ownership and content before reuse
- **AND** conflicting or unrelated content is not overwritten

#### Scenario: Backup or metadata failure

- **WHEN** the required backup or ownership metadata cannot be safely preserved
- **THEN** the config remains unchanged and synchronization reports the failure

#### Scenario: Concurrent user edit

- **WHEN** source bytes or target identity change before replacement
- **THEN** the manager rereads and revalidates within the remaining bound or reports a retryable failure
- **AND** it does not replace the changed config using the stale candidate

#### Scenario: Atomic replacement unavailable

- **WHEN** the filesystem cannot safely complete replacement
- **THEN** the original config remains intact
- **AND** the manager does not delete it first to emulate an atomic write

### Requirement: Bounded optional pre-step synchronization

The plugin SHALL use an optional Host `agent/pre-step` hook to await one context synchronization attempt bounded to five seconds before `next()`. It MUST re-resolve the session's workspace for each step, perform no CLI or network operation for context sync, and continue the agent step after every synchronization failure. Timeout, cancellation, workspace switching, and disposal MUST prevent stale or late publication.

#### Scenario: Eligible step

- **WHEN** an agent step begins in an eligible project
- **THEN** the hook awaits one bounded synchronization attempt before calling `next()`

#### Scenario: Timeout or failure

- **WHEN** lock waiting, reading, validation, backup, or publication cannot finish within five seconds or fails
- **THEN** the hook reports the result and calls `next()` without blocking the agent step
- **AND** detached work cannot later publish the abandoned candidate

#### Scenario: CLI unavailable or offline

- **WHEN** no OpenSpec runtime is selected or network access is unavailable
- **THEN** an otherwise eligible context synchronization can proceed without invoking the CLI or contacting a network service

#### Scenario: Optional hook absent

- **WHEN** the Host does not expose the optional pre-step hook
- **THEN** the plugin remains mounted and reports synchronization unavailable
- **AND** it does not replace the hook with panel-driven writes or prompt loading

#### Scenario: Workspace switch

- **WHEN** a session switches workspaces before its next step or during pending synchronization
- **THEN** the next attempt resolves the new workspace
- **AND** the obsolete binding cannot publish a late config change or current status

#### Scenario: Cancellation or disposal

- **WHEN** an attempt is cancelled or the plugin is disposed before publication
- **THEN** that attempt cannot subsequently replace the config or publish successful completion

### Requirement: Observable context status without panel writes

The plugin SHALL expose context synchronization status as `updated`, `unchanged`, `skipped`, `error`, `unavailable`, or `not-checked`, bound to the relevant session/project/config and accompanied by a reason where needed. Panel reads, browsing, Retry, and composer draft insertion MUST remain observational with respect to context.

#### Scenario: Before first attempt

- **WHEN** no synchronization attempt has occurred for the current binding
- **THEN** status is not-checked rather than an inferred success

#### Scenario: Result observed

- **WHEN** a bounded attempt finishes
- **THEN** the panel can display its corresponding status and reason independently of runtime and skill availability

#### Scenario: Panel browsing or draft insertion

- **WHEN** the user browses, retries a read, or fills an Explore, Propose, or Apply draft
- **THEN** no context synchronization write is triggered

#### Scenario: Context conflict

- **WHEN** a config has a manually edited managed block
- **THEN** the panel distinguishes the context conflict from missing skills and runtime failure
- **AND** recovery guidance does not authorize overwriting it

### Requirement: Explore draft collaboration through managed context

The managed block SHALL require two independent drafts for substantive Explore investigations with collaboration active. The lead MUST form its own draft while no Codex answer is present, then start a fresh read-only, text-only `subagent_codex` call with the redacted user task verbatim in its original language and only minimal user-visible context, without lead research or drafts, then merge both drafts against verified evidence.

#### Scenario: Substantive investigation

- **WHEN** official Explore receives a substantive request with collaboration active
- **THEN** the guidance directs the lead to form its own draft before starting a fresh Codex call or offering a solution
- **AND** both models independently investigate the repository and form their own drafts
- **AND** the lead forms its draft while no Codex answer is present

#### Scenario: User-request-only assignment

- **WHEN** the lead prepares the Codex assignment
- **THEN** it supplies the same user task verbatim in its original language except for secret redaction, framed directly as the user's request
- **AND** it includes only minimal user-visible conversation context needed to understand the request
- **AND** it excludes lead-gathered facts, evidence packs, research conclusions, preferred options, rankings, analysis, and the lead's draft

#### Scenario: Independent Codex deliverable

- **WHEN** Codex investigates the request
- **THEN** it independently inspects the repository and returns its own text draft in the user's language
- **AND** the draft covers inspected evidence, a proposed solution, alternatives, risks, and unanswered questions

#### Scenario: Read-only boundary

- **WHEN** Codex receives the investigation
- **THEN** the assignment explicitly prohibits implementation, file writes, installation, report generation, and review verdicts
- **AND** neither the assignment nor agreement between models authorizes implementation or review approval

#### Scenario: Evidence-based merge

- **WHEN** both independent drafts exist
- **THEN** the lead compares them against verified evidence and adopts stronger ideas and useful parts from both into one lead-owned proposal
- **AND** it does not merely average the drafts or defer to either model
- **AND** material disagreements, trade-offs, and unresolved questions remain visible

#### Scenario: Simple lookup

- **WHEN** the request is a pure fact lookup or minor clarification that leaves the draft unchanged
- **THEN** the guidance permits a direct lead answer without a Codex call

### Requirement: Fresh redacted handoffs and attributed synthesis

The managed block SHALL require fresh `subagent_codex` calls for substantive follow-ups with the new user request and only minimal user-visible context, redacted on every call. It MUST forbid accumulated lead research, drafts, and `send_message` continuation; require independent lead revision before merging; and present the complete usable Codex draft verbatim before separately identified lead synthesis and adopted Codex ideas. Model selection MUST remain native-route configuration.

#### Scenario: Substantive follow-up

- **WHEN** a new user request materially changes the draft and collaboration remains active
- **THEN** the guidance requires a fresh call carrying that request verbatim in its original language after secret redaction and only minimal user-visible context needed to understand it
- **AND** it excludes accumulated lead facts, evidence packs, research conclusions, preferred options, rankings, analysis, and drafts
- **AND** the lead first independently revisits its own draft while no new Codex answer is present, then starts the fresh call and compares and merges after both revised drafts exist

#### Scenario: No continuation messaging

- **WHEN** collaboration continues with another substantive request
- **THEN** the guidance requires a fresh `subagent_codex` call and prohibits continuation through `send_message`

#### Scenario: Secret in request or minimal context

- **WHEN** an initial or follow-up request or its minimal conversation context contains credentials, tokens, keys, or secrets
- **THEN** every outgoing occurrence is replaced with a synthetic marker
- **AND** the visible reply explicitly tells the user which categories were redacted without exposure of their values

#### Scenario: Usable contribution

- **WHEN** both independent drafts exist and Codex's draft is usable
- **THEN** the complete Codex draft is presented verbatim in chat beneath a line naming Codex
- **AND** the lead's separately identified merged proposal or report introduction follows and states which material Codex ideas were adopted
- **AND** verified evidence, proposals, and open questions remain distinct
- **AND** lead synthesis and reports are never attributed to Codex

#### Scenario: Unavailable Codex

- **WHEN** Codex fails, is unavailable, times out, or returns unusable text
- **THEN** the guidance directs a brief explanation and an evidence-based lead-only fallback
- **AND** fallback work is not attributed to Codex

#### Scenario: Native model selection

- **WHEN** the managed guidance requests a Codex call
- **THEN** it leaves model selection to native route configuration

### Requirement: Explore collaboration suspension and scope

The managed block SHALL recognize `stop explore collaboration`, `stop change delegation`, and `normal mode` as session suspension phrases until explicit resumption. Reinvoking Explore MUST NOT silently resume collaboration. Leaving Explore MUST end the guidance's scope, and page controls MUST remain independent.

#### Scenario: Suspended follow-up

- **WHEN** the user suspends collaboration and later asks a substantive Explore follow-up
- **THEN** the guidance directs a lead-authored answer without another Codex call

#### Scenario: Reinvocation

- **WHEN** Explore is invoked again during suspension
- **THEN** collaboration remains suspended until an explicit resume request

#### Scenario: Another workflow

- **WHEN** the user moves from Explore to implementation or another workflow
- **THEN** the context block does not authorize collaboration or report writes for that work

### Requirement: Optional reports respect effective answer-page policy

The managed block SHALL describe optional report/prototype use through the effective `answer-me-with-html` skill, preserving local precedence and independent page controls. Report writes MUST require compatible offline, confined-write, bounded-prototype behavior. Missing or incompatible rendering MUST preserve the chat answer without bypass writes or missing or stale report links.

#### Scenario: Compatible report

- **WHEN** a report is eligible and the effective answer-page skill is compatible
- **THEN** the lead follows that skill's rendering policy and presents the merged proposal as lead-authored synthesis
- **AND** the report may distinguish Codex's draft contribution without attributing the synthesis or report to Codex
- **AND** a permitted lead-only fallback remains identified as lead-authored

#### Scenario: Incompatible local override

- **WHEN** a local answer-page override lacks the required boundaries
- **THEN** its precedence is preserved
- **AND** the lead answers in chat without invoking the renderer to bypass it

#### Scenario: Suspended pages

- **WHEN** automatic pages are suspended
- **THEN** an ordinary follow-up remains in chat without rewriting or presenting the report
- **AND** an explicit one-reply report request does not resume automatic pages

#### Scenario: Later substantive reply after a one-reply report

- **WHEN** automatic pages are suspended after an explicit one-reply report and a later substantive reply does not request a page
- **THEN** the reply remains text-only in chat
- **AND** the report files, card, and links are not updated or presented

#### Scenario: Rendering failure

- **WHEN** permitted rendering attempts fail
- **THEN** the current answer remains in chat
- **AND** an earlier report is not presented as the current result

### Requirement: Persistent page suspension through managed context

The managed block SHALL persist an acknowledged `stop answer pages` control in a session-scoped marker under `<workspace>/.tmp/answers/.controls/`, keyed by `DSH_SESSION_ID`, and MUST consult it before every later report write, card, or link. An explicit one-reply page request renders only that reply and leaves the marker intact.

#### Scenario: Context reset keeps suspension

- **WHEN** a later reply in the same session no longer has the original control message in context
- **THEN** the lead checks the session-scoped marker before planning a report
- **AND** an existing marker keeps the reply text-only without report rewrites, cards, or links

#### Scenario: One-reply request does not clear suspension

- **WHEN** an explicit one-reply page request is served during suspension
- **THEN** the marker remains and later replies still obey the suspension

### Requirement: Confined verified illustrative reports

The managed report guidance SHALL restrict lead-authored drafts, HTML, and renderer state to `<workspace>/.tmp/answers/`, with containment checks and sanitization of visible and embedded source. It MUST require project-faithful, synthetic, labelled prototypes with bounded predetermined states where useful, and verification before claiming successful presentation. It MUST NOT authorize implementation or Codex writes.

#### Scenario: Report preparation

- **WHEN** an eligible report is prepared
- **THEN** paths are checked against escaping symlinks, renderer state stays under `.tmp/answers/.am`, update checks are disabled, input/output are explicit, and automatic opening is disabled

#### Scenario: Visible proposal

- **WHEN** interaction helps assess a proposal
- **THEN** the lead inspects existing components and tokens and uses standard report components or at most one bounded HTML/CSS prototype
- **AND** prototype states use synthetic data, proposal labels, keyboard access, scoped animation, and reduced-motion support without authored scripts, external resources, requests, persistence, or real actions

#### Scenario: Internal proposal

- **WHEN** the investigation has no meaningful visible interaction
- **THEN** the report uses diagrams or text without inventing an interface

#### Scenario: Verification

- **WHEN** inspection capabilities are available
- **THEN** the lead checks opening, readability, fidelity, clipping, overlap, demonstrated states, and the return path and corrects and rechecks defects

#### Scenario: Limited verification

- **WHEN** interaction cannot be verified
- **THEN** the lead prefers a verified static storyboard and discloses remaining limits
- **AND** file generation alone is not claimed as visual acceptance

#### Scenario: Refinement

- **WHEN** the same investigation materially changes
- **THEN** an eligible report reuses its paths and is verified again
- **AND** staged replacement preserves earlier successful output on failure without presenting it as current

### Requirement: Removal preserves context and user ownership

Disabling or uninstalling the plugin SHALL stop context synchronization and prevent late writes while preserving managed project context, content-addressed backups, ownership metadata, and user/project skills. It MUST NOT perform automatic context rollback or blanket skill cleanup.

#### Scenario: Plugin removed

- **WHEN** the plugin is disabled or uninstalled
- **THEN** existing managed blocks and backups remain
- **AND** pending synchronization cannot publish after disposal

#### Scenario: Existing user skills

- **WHEN** migration finds project or global `openspec-*` skills
- **THEN** it preserves them and reports relevant availability or overrides without deleting them

### Requirement: Plugin settings rulebook

The plugin SHALL expose a read-only rulebook on its DSH Plugins row configuration page for setup and direct-bundle installations. It SHALL show plugin-owned rules for Explore, Propose, Apply, and Archive, the exact managed Explore block, synchronization policy, and current runtime values. Reads and retries MUST require no live session, cause no side effects, and report missing or unavailable data.

#### Scenario: Settings available for both installation forms

- **WHEN** the user opens the OpenSpec row's configure page through either supported bundle
- **THEN** `plugins.row.config` renders the rulebook for `@dsh-studio/setup#dsh-studio-openspec` and `@dsh-studio/plugin-openspec#dsh-studio-openspec`
- **AND** it reads `/api/plugins/dsh-studio-openspec/rules` without requiring a live session

#### Scenario: Explore exact block and scope

- **WHEN** the rulebook displays Explore
- **THEN** it identifies `openspec-explore`, `custom=true`, source `managed project context`, and target `openspec/config.yaml context (openspec/config.yml only when config.yaml is absent)`
- **AND** it displays the full exact block used by synchronization, including `<!-- dsh-studio:openspec-explore:begin -->`, `policy-revision: 1`, and `<!-- dsh-studio:openspec-explore:end -->`
- **AND** it explains Explore-only scope, existing-project eligibility, source preservation and rejections, bounded pre-step synchronization, backups and removal, and independent lead and Codex drafts merged by the lead
- **AND** it identifies the literal draft `/openspec-explore ` including its trailing space without inserting or submitting it
- **AND** it identifies the block as managed policy rather than the current contents of a project's entire configuration file or proof of synchronization

#### Scenario: Propose remains official-only

- **WHEN** the rulebook displays Propose
- **THEN** it identifies `openspec-propose`, `custom=false`, source `none`, and literal draft `/openspec-propose ` including its trailing space
- **AND** it states that there are no plugin-owned workflow instructions and the Explore block is inactive
- **AND** it explains preserved official workflow behavior, normal user/project skill precedence, and draft non-submission

#### Scenario: Apply remains official-only

- **WHEN** the rulebook displays Apply
- **THEN** it identifies `openspec-apply-change`, `custom=false`, source `none`, and literal draft `/openspec-apply-change <name>`
- **AND** it states that there are no plugin-owned workflow instructions and the Explore block is inactive
- **AND** it explains preserved official workflow behavior and normal user/project skill precedence, draft availability only for incomplete changes, non-submission, and retained archive gates

#### Scenario: Archive remains official-only with retained safeguards

- **WHEN** the rulebook displays Archive
- **THEN** it identifies `openspec-archive-change`, `custom=false`, source `none`, and the Panel Archive action without a composer draft
- **AND** it states that there are no plugin-owned workflow instructions and the Explore block is inactive, preserving official workflow behavior and normal user/project skill precedence
- **AND** it explains that Archive is the only panel-initiated project write and requires a completed change, current artifacts, current whole-spec PASS, and user-clicked authorization
- **AND** it states that the agent archive gate remains in force

#### Scenario: Synchronization policy is visible

- **WHEN** the rulebook data is available
- **THEN** it shows policy revision 1 and the optional Host `agent/pre-step` synchronization hook before `next()`
- **AND** it shows the five-second timeout, five-minute success recheck, and 30-second failure backoff

#### Scenario: Runtime summary is observational

- **WHEN** the rulebook displays current runtime state
- **THEN** it shows phase, selected executable, version, source, private cache path, `autoInstall`, `updateIntervalHours`, exposure, and `lastError`
- **AND** it offers no runtime configuration editing and does not acquire or refresh the runtime

#### Scenario: Reading and retrying have no triggers

- **WHEN** the user opens or retries the settings page, or the rules route is read directly
- **THEN** the operation requires no live session and does not read or write project configuration, edit rules, install or update skills or runtime, or trigger context synchronization
- **AND** it neither inserts nor submits composer drafts, executes Archive, nor adds model prompt text

#### Scenario: Rulebook data is missing or unavailable

- **WHEN** the rules route or required rulebook data is missing or unavailable
- **THEN** the page shows an explicit error with Retry rather than an empty rulebook or a claim that no custom instructions exist
- **AND** Retry repeats only the read-only request without runtime acquisition, refresh, setup, or synchronization

## REMOVED Requirements

### Requirement: Profile-global core skill set

**Reason**: The plugin no longer supplies the six bundled workflow skills or a skill provider.
**Migration**: Use explicitly installed official default OpenSpec skills with normal local precedence.

#### Scenario: Replacement package mounts

- **WHEN** the rebuilt plugin mounts
- **THEN** it registers none of the former six bundled skills

### Requirement: Immutable OpenSpec release pin

**Reason**: Vendored upstream skill assets and their release lock are retired.
**Migration**: Runtime versions follow `openspec-runtime`; official skills remain independently managed.

#### Scenario: Package inspected

- **WHEN** the rebuilt package is inspected
- **THEN** the former upstream skill provenance lock is absent

### Requirement: Reproducible generated assets

**Reason**: The former generated upstream skill set no longer ships.
**Migration**: Remove its asset-hash validation while preserving normal build and setup generation checks.

#### Scenario: Repository validation

- **WHEN** repository validation runs
- **THEN** it does not require the removed six-skill assets or their hashes

### Requirement: Adapter note at the point of use

**Reason**: The provider no longer assembles upstream bodies with plugin adapter notes.
**Migration**: Use runtime diagnostics and explicit official-workflow setup guidance.

#### Scenario: Official skill loaded

- **WHEN** an official OpenSpec skill is loaded
- **THEN** this plugin appends no pinned global-install adapter note

### Requirement: External CLI is a prerequisite, never installed

**Reason**: Private official standalone runtime management becomes a plugin responsibility.
**Migration**: Follow `openspec-runtime` for installation, updates, overrides, opt-out, and process-local exposure.

#### Scenario: CLI absent

- **WHEN** automatic management is enabled and no managed executable exists
- **THEN** installation follows the runtime capability without requiring global npm

### Requirement: Stale generated project copies

**Reason**: Official and local skills remain user-owned; blanket deletion guidance is obsolete.
**Migration**: Preserve existing copies and report effective availability and local precedence.

#### Scenario: Legacy copies found

- **WHEN** project or global `openspec-*` directories exist
- **THEN** migration neither deletes them nor directs blanket cleanup

### Requirement: Release-pinned update contract

**Reason**: CLI freshness no longer depends on repository releases of vendored skills.
**Migration**: Runtime updates follow `openspec-runtime`; official skill updates remain explicit and managed policy changes follow repository releases.

#### Scenario: Upstream CLI release

- **WHEN** a newer complete stable CLI release is available
- **THEN** runtime management can adopt it without regenerating bundled skills

### Requirement: Task-lane guidance addendum

**Reason**: Plugin-owned task-workflow addenda are removed.
**Migration**: Follow official workflows and independently applicable repository instructions.

#### Scenario: Task workflow loaded

- **WHEN** Propose, Update, or Apply is loaded
- **THEN** this plugin appends no former task-lane guidance

### Requirement: Explore handoff guidance is scoped to the loaded skill

**Reason**: The old upstream-body handoff assembly is removed.
**Migration**: Official Explore receives conditional guidance through managed project context.

#### Scenario: Official Explore loaded

- **WHEN** `openspec-explore` is loaded
- **THEN** this plugin appends no former Explore-handoff asset to its body

### Requirement: Pinned updates preserve the explore handoff asset

**Reason**: The pinned updater and old handoff asset are retired.
**Migration**: Maintain the project-context policy through ordinary plugin source releases.

#### Scenario: Runtime refresh

- **WHEN** the CLI updates
- **THEN** it does not regenerate a handoff asset or rewrite project context

### Requirement: Delegate the first substantive explore answer

**Reason**: The old courier-only addendum is replaced by independent contribution and lead synthesis.
**Migration**: Use the conditional managed-context collaboration contract.

#### Scenario: Substantive exploration

- **WHEN** official Explore receives a substantive request with collaboration active
- **THEN** the managed guidance requires both Codex's draft contribution and the lead's synthesis

### Requirement: Explore evidence packs contain only sourced material

**Reason**: The removed addendum's evidence-pack handoff is replaced by independent investigation from the user's request.
**Migration**: Use the redacted user request and only minimal user-visible context; do not send lead-gathered facts, evidence packs, conclusions, preferences, rankings, analysis, or drafts.

#### Scenario: Context-guided handoff

- **WHEN** the lead prepares a Codex assignment during Explore
- **THEN** managed context requires the user task verbatim in its original language after secret redaction and only minimal user-visible context needed to understand it
- **AND** Codex independently inspects the repository rather than receiving the lead's research or draft

### Requirement: Attribute explore answers to their author

**Reason**: Attribution moves from the removed addendum into managed Explore context.
**Migration**: Preserve complete Codex attribution and separately identified lead synthesis.

#### Scenario: Contributions returned

- **WHEN** Codex returns a usable draft
- **THEN** managed context governs its attribution and the distinction from lead-authored synthesis

### Requirement: Continue substantive explore follow-ups with a fresh Codex call

**Reason**: Follow-up lifecycle and suspension are no longer supplied by the old addendum.
**Migration**: Use fresh calls with the new user request and only minimal user-visible context, independent lead revision, subsequent merging, and the session controls defined in managed Explore context.

#### Scenario: Substantive refinement

- **WHEN** a user substantively refines an Explore investigation with collaboration active
- **THEN** managed context requires a fresh call without accumulated lead research, drafts, or `send_message` continuation
- **AND** the lead revisits its own draft independently before comparing and merging both drafts again

### Requirement: Redact secrets on every explore handoff message

**Reason**: The old handoff asset is removed.
**Migration**: Preserve every-handoff redaction through the managed-context contract.

#### Scenario: Sensitive follow-up

- **WHEN** an Explore follow-up contains a secret
- **THEN** managed context requires redaction before transmission

### Requirement: Final implementation-conformance task in packaged guidance

**Reason**: The packaged task-lane addendum is removed.
**Migration**: Preserve independently applicable repository and workflow conformance obligations.

#### Scenario: Task workflow invoked

- **WHEN** an official task workflow is invoked
- **THEN** this plugin appends no former final-conformance-task instruction

### Requirement: Packaged conformance rule is portable

**Reason**: The task-lane asset and embedded conformance rule no longer ship.
**Migration**: Keep conformance obligations in their independently owned policies; do not recreate them as Explore context.

#### Scenario: Package regenerated

- **WHEN** setup delivery is regenerated
- **THEN** it contains no former task-lane asset carrying the conformance rule
