# openspec-skills Specification

## Purpose
Defines how the setup delivers the upstream OpenSpec core skills to every session of a profile from
one pinned bundle, with the OpenSpec CLI as a documented machine prerequisite and specs kept in each
workspace's own `openspec/` root.

## Requirements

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

### Requirement: Automatic official skill delivery

The plugin SHALL materialize the six official workflow skills from the selected managed CLI into
`<cacheDir>/skill-cache/<version>/` using an isolated private staging directory and
`openspec init --tools dsh --scope project`. It SHALL validate and publish them atomically, serve
them as bundled-rank catalog entries, refresh on selection changes, keep the previous catalog on
failure, and never write user or project skill files.

#### Scenario: First materialization

- **WHEN** a selected managed CLI version has no cached skill catalog
- **THEN** the plugin runs the selected executable with isolated HOME in a private staging directory,
  validates all six skills, publishes the cache, and lists all six candidates

#### Scenario: Runtime update refreshes skills

- **WHEN** the runtime selection changes to a newer CLI version
- **THEN** the plugin materializes the new version's skills and serves that version's descriptions
  and bodies

#### Scenario: Cached catalog is reusable

- **WHEN** the plugin starts with a valid cached catalog for the selected version
- **THEN** the six skills are listed without running the CLI again

#### Scenario: Failed refresh preserves usable skills

- **WHEN** skill materialization fails or times out
- **THEN** the plugin logs the failure and continues serving the previous catalog

### Requirement: Delivery guidance addendum

The bundle SHALL ship `assets/guidance/delivery-guidance.md` outside vendored upstream skill assets
and append it to loaded `openspec-propose`, `openspec-update-change` and `openspec-apply-change`
bodies before the adapter note. It SHALL contain no Workflows reference, be listed in the manifest,
and stay within 11,264 UTF-8 bytes.

#### Scenario: Three skills load the delivery guidance

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body starts with the materialized upstream body, then the delivery guidance,
  and ends with the adapter note

#### Scenario: Other skills stay separate

- **WHEN** the model loads `openspec-explore`, `openspec-sync-specs` or `openspec-archive-change`
- **THEN** its body contains no delivery guidance

#### Scenario: Idle prompt stays clean

- **WHEN** the skill catalog is listed or the idle prompt is assembled
- **THEN** neither contains the delivery guidance body

#### Scenario: Runtime update does not stale guidance

- **WHEN** the managed CLI version updates and a skill body is reloaded
- **THEN** the guidance body is the current plugin asset and is appended to the new upstream body

#### Scenario: Delivery guidance budget

- **WHEN** the delivery guidance asset is measured
- **THEN** it is at most 11,264 UTF-8 bytes and contains no Workflows instruction

#### Scenario: PR branch freshness rule

- **WHEN** the delivery guidance is read
- **THEN** it requires fetching the target branch, merging or rebasing it, resolving conflicts,
  rerunning required checks when code or the base changed, and verifying the PR is mergeable with no
  merge conflicts
- **AND** it requires the final tasks serial group of future changes to include that update and
  mergeability check

### Requirement: Plugin settings rulebook with plugin-managed workflows

The plugin SHALL expose a read-only rulebook on its DSH Plugins row configuration page for setup and
direct-bundle installations. It SHALL show plugin-owned rules for Explore, Propose, Update, Apply,
and Archive, the exact Explore, update-polish and archive guidance appended to delivered skills, and
current runtime values. Reads and retries MUST require no live session, cause no side effects, and
report missing or unavailable data.

#### Scenario: Settings available for both installation forms

- **WHEN** the user opens the OpenSpec row's configure page through either supported bundle
- **THEN** `plugins.row.config` renders the rulebook for `@dsh-studio/setup#dsh-studio-openspec` and
  `@dsh-studio/plugin-openspec#dsh-studio-openspec`
- **AND** it reads `/api/plugins/dsh-studio-openspec/rules` without requiring a live session

#### Scenario: Explore delivered guidance and scope

- **WHEN** the rulebook displays Explore
- **THEN** it identifies `openspec-explore`, `custom=true`, and the complete Explore collaboration
  guidance appended at load time
- **AND** it identifies the literal `/openspec-explore ` draft and that cached and workspace files
  are never modified

#### Scenario: Propose shows delivery guidance

- **WHEN** the rulebook displays Propose
- **THEN** it identifies `openspec-propose`, `custom=true`, the literal `/openspec-propose ` draft,
  and the plugin-owned delivery guidance including the PR branch-freshness and mergeability rule

#### Scenario: Apply shows delivery guidance

- **WHEN** the rulebook displays Apply
- **THEN** it identifies `openspec-apply-change`, `custom=true`, the literal
  `/openspec-apply-change <name>` draft, and the plugin-owned delivery guidance including the
  three-PR completion flow

#### Scenario: Update shows polish rules and command

- **WHEN** the rulebook displays Update
- **THEN** it identifies `openspec-update-change`, `custom=true`, the literal
  `/openspec-update-change <name>` command, and the plugin-owned delivery guidance, generated
  reviewer routing and update-polish procedure
- **AND** it explains that the audit checklist comes from the current loaded customizations,
  accepted-spec targets map to the related active change without editing accepted specs, and
  polish is plan-only with execution work handed to Apply
- **AND** it states that no panel button inserts the command

#### Scenario: Archive remains official-only with retained safeguards

- **WHEN** the rulebook displays Archive
- **THEN** it identifies `openspec-archive-change`, `custom=true`, the literal
  `/openspec-archive-change <name>` draft, and the plugin-owned archive completion guidance
- **AND** it explains preflight, sync, evidence-backed task closure, archive PR creation and
  owner-only merge

#### Scenario: Runtime summary is observational

- **WHEN** the rulebook displays current runtime state
- **THEN** it shows phase, selected executable, version, source, private cache path, `autoInstall`, `updateIntervalHours`, exposure, and `lastError`
- **AND** it offers no runtime configuration editing and does not acquire or refresh the runtime

#### Scenario: Reading and retrying have no triggers

- **WHEN** the user opens or retries the settings page, or the rules route is read directly
- **THEN** the operation requires no live session and does not read or write project configuration, edit rules, install or update skills or runtime
- **AND** it neither inserts nor submits composer drafts, executes Archive, nor adds model prompt text

#### Scenario: Rulebook data is missing or unavailable

- **WHEN** the rules route or required rulebook data is missing or unavailable
- **THEN** the page shows an explicit error with Retry rather than an empty rulebook or a claim that no custom instructions exist
- **AND** Retry repeats only the read-only request without runtime acquisition, refresh, or setup

### Requirement: Reviewer preferences and defaults

The OpenSpec plugin SHALL accept `reviewers.spec`, `reviewers.lane` and `reviewers.integration` in
its profile configuration. Each value MUST be `codex`, `claude` or `subagent`; a missing
`reviewers` object or field SHALL default to `codex`. An unknown value MUST fail configuration
validation rather than select another reviewer. Setup defaults SHALL explicitly select `codex` for
all three kinds.

#### Scenario: Existing profile has no reviewer config

- **WHEN** a profile mounts a plugin version with no `reviewers` object
- **THEN** the effective preferences for spec, lane and integration reviews are all `codex`

#### Scenario: Each review kind has its own preference

- **WHEN** configuration sets spec to `claude`, lane to `codex` and integration to `subagent`
- **THEN** each review kind resolves its own saved preference first

#### Scenario: Unknown reviewer ID is rejected

- **WHEN** configuration sets a review kind to a value other than `codex`, `claude` or `subagent`
- **THEN** configuration validation rejects it and the plugin does not silently select a different
  reviewer

#### Scenario: Fresh setup receives explicit Codex defaults

- **WHEN** the setup bundle installs the OpenSpec plugin row with its owner defaults
- **THEN** the row config names `codex` for spec, lane and integration review

### Requirement: Reviewer tool mapping and availability

The plugin SHALL map reviewer IDs to DSH tools: `codex` to `subagent_codex`, `claude` to
`subagent_claude_code` and `subagent` to `subagent`. Available reviewers MUST be those whose
reviewer tool is registered in the Host, or for the native `subagent` backend whose `spawn`
provider is registered when its tool is preset-scoped. Package presence, login state and
Agent-preset allowlists MUST NOT be reported as host availability. Selectable settings options
SHALL include only available reviewer IDs.

#### Scenario: Current profile without Claude

- **WHEN** the Host registers `subagent_codex` and the native Subagent `spawn` provider, but not
  `subagent_claude_code`
- **THEN** Codex and Subagent are available and Claude is not offered as a selectable option
- **AND** the plugin does not install or enable a Claude provider

#### Scenario: Registered reviewer is not logged in

- **WHEN** `subagent_codex` is registered in the Host but Codex authentication is incomplete
- **THEN** Codex remains listed as available in the profile
- **AND** a technical failure at review time is handled by the fallback rule, not by hiding Codex

#### Scenario: Tools service is unavailable

- **WHEN** the Host cannot read its tool registry for the settings view
- **THEN** the reviewer view reports an unavailable state with an error rather than an empty list
  that claims no reviewer exists

### Requirement: Effective reviewer resolution and fallback order

The resolver SHALL order candidates as the saved preference, then `codex`, `claude` and `subagent`,
without duplicates. The Host-effective reviewer MUST be the first registered candidate; a missing
preferred tool MUST NOT change the saved preference, and the Host view MUST NOT claim per-session
callability. A valid verdict, including findings, SHALL keep the reviewer; only unavailability or a
technical failure before a verdict permits another candidate.

#### Scenario: Default Codex is available

- **WHEN** spec and integration both prefer `codex` and `subagent_codex` is registered
- **THEN** both resolve to the Host-effective Codex tool

#### Scenario: External fallback precedes Subagent

- **WHEN** the preference is `codex`, Codex is unavailable and Claude is registered
- **THEN** the Host-effective reviewer is Claude
- **AND** when Claude is also unavailable, the Host-effective reviewer is Subagent

#### Scenario: Saved preference survives a temporary outage

- **WHEN** the saved preference is Claude, Claude is unavailable and Codex is registered
- **THEN** the Host-effective reviewer is Codex and the saved preference remains Claude
- **AND** resolving the fallback does not rewrite plugin configuration

#### Scenario: Native Subagent is available through its spawn provider

- **WHEN** no Codex or Claude reviewer tool is registered, the native `subagent` tool is
  preset-scoped, and the Host registers the `spawn` provider
- **THEN** Subagent is available and is the Host-effective reviewer when it is the first fallback
- **AND** Codex and Claude are not made available by a provider alone

#### Scenario: No reviewer backend is registered in the Host

- **WHEN** none of the three reviewer tools is registered and the native `spawn` provider is not
  registered
- **THEN** the Host view reports no Host-effective reviewer and the review cannot start
- **AND** when a review is attempted it remains incomplete with no PASS, and the lead does not
  review its own work as a substitute

#### Scenario: Host-effective tool is hidden in the session

- **WHEN** the Host registers `subagent_codex` but the current session preset hides it and every
  fallback tool as well
- **THEN** the Host view still reports Codex as Host-effective, without claiming it is callable
- **AND** the guidance reports the review incomplete with no PASS instead of treating the Host view
  as proof of a completed review

#### Scenario: Findings do not change the reviewer

- **WHEN** the configured reviewer returns blocking findings
- **THEN** the author repairs the cause and the same reviewer checks the repair round
- **AND** the agent does not switch to another reviewer to seek PASS

### Requirement: Reviewer secret redaction

The delivered reviewer guidance SHALL require credentials, tokens, keys and secret values to be
replaced with synthetic markers before every reviewer call, including Claude and Subagent calls,
fallback calls and repeated review rounds. It MUST require naming each redacted category without
exposing the value.

#### Scenario: Non-Codex reviewer receives a request

- **WHEN** work is assigned to Claude or Subagent for review
- **THEN** the outgoing prompt replaces every credential, token, key and secret value with a
  synthetic marker
- **AND** the agent names the redacted categories without repeating their values

#### Scenario: Fallback or repeated round carries changed inputs

- **WHEN** a fallback reviewer starts or a repaired round is sent to a reviewer
- **THEN** redaction is applied again to the changed inputs and prior findings
- **AND** no secret value appears in the outgoing request

### Requirement: Generated reviewer routing in delivered guidance

The plugin SHALL append a generated routing block to loaded `openspec-propose`,
`openspec-update-change` and `openspec-apply-change` bodies after the static guidance and before
the adapter note. It MUST name spec, lane and integration reviewers with concrete tools and
preferred/fallback order from current config, direct fallback on unavailability or technical
failure, disclose fallback, forbid self-review/PASS for incomplete review, and stay at most 2,048
UTF-8 bytes measured on the block alone.

#### Scenario: Default routing names the concrete tools

- **WHEN** all preferences are the default `codex` and a task skill is loaded
- **THEN** its generated block names `subagent_codex` for spec, lane and integration review
- **AND** the fallback order is `subagent_codex`, then `subagent_claude_code`, then `subagent`

#### Scenario: Custom preference changes the first tool

- **WHEN** the integration preference is `claude`
- **THEN** the generated integration order starts with Claude's tool and continues with Codex,
  then Subagent
- **AND** the saved preferences for spec and lane do not change

#### Scenario: Fallback is disclosed, not silently attributed

- **WHEN** the preferred reviewer is unavailable or fails technically and another reviewer completes
  the round
- **THEN** the guidance requires the result and review record to name the preferred reviewer, the
  actual reviewer and the reason for the fallback
- **AND** the completed work is not attributed to the reviewer that was not used

#### Scenario: No tool is callable in the session

- **WHEN** the preferred and fallback tools cannot be called in the current session
- **THEN** the guidance requires reporting the review as not completed rather than treating a
  lower-priority reviewer as a guaranteed substitute
- **AND** it forbids self-review and writing PASS

#### Scenario: Routing block stays bounded

- **WHEN** any combination of reviewer preferences is rendered
- **THEN** the generated routing block alone is at most 2,048 UTF-8 bytes before concatenation
- **AND** the static delivery guidance keeps its existing 10,240-byte limit

#### Scenario: Guidance applies only to the task skills

- **WHEN** `openspec-explore` or `openspec-archive-change` is loaded
- **THEN** it carries no generated reviewer-routing block
- **AND** the skill catalog descriptions and idle prompt do not carry the routing block

#### Scenario: A later load sees a preference change

- **WHEN** the reviewer preference changes and the skill is loaded again or a new session starts
- **THEN** the newly delivered body carries the new routing order
- **AND** an already loaded skill body in another conversation is not rewritten

### Requirement: Editable reviewer settings

The OpenSpec plugin's existing row configuration page SHALL provide editable Spec review, Lane
review and Integration review controls for both setup and direct-bundle installations. It SHALL use
the Host configuration form to save only changed reviewer fields, preserve unrelated configuration,
require an explicit save, and report saved or rejected outcomes. A saved unavailable preference
MUST remain visible as unavailable with its effective fallback shown.

#### Scenario: Reviewer controls show available choices

- **WHEN** the settings page loads with Codex and Subagent registered and no Claude
- **THEN** it shows three reviewer controls, each defaulting to Codex
- **AND** each selectable list contains Codex and Subagent but not Claude

#### Scenario: Saved unavailable preference stays visible

- **WHEN** the saved integration preference is Claude and Claude is currently unavailable
- **THEN** the page shows Claude as the saved but unavailable preference and shows the effective
  fallback separately
- **AND** loading the page or saving another reviewer field does not replace the saved Claude value

#### Scenario: Save writes only reviewer changes

- **WHEN** the user changes only the lane reviewer and saves
- **THEN** the Host configuration form writes the lane reviewer and preserves unrelated runtime
  options and the other reviewer preferences
- **AND** success is reported only after the Host accepts the write

#### Scenario: A stale write is rejected

- **WHEN** the configuration revision changes before the save is accepted
- **THEN** the page reports the conflict or rejection without overwriting the newer configuration
- **AND** the user can discard or retry from the current values

#### Scenario: Profile or form is not writable

- **WHEN** the profile is read-only or the Host provides no configuration form
- **THEN** the reviewer section is read-only with the reason
- **AND** the read-only rulebook remains available

### Requirement: Reviewer settings preserve read-only rulebook behavior

The settings page SHALL keep the read-only rulebook and runtime summary available independently of
reviewer availability. Reviewer reads MUST require no live session and MUST NOT acquire or refresh
the runtime, edit project configuration, trigger context synchronization, insert drafts or archive
a change. Missing or failed reviewer data SHALL show a retryable error, never an empty availability
claim.

#### Scenario: Reviewer availability fails

- **WHEN** the Host reports that reviewer availability cannot be read
- **THEN** the reviewer section shows an explicit error with Retry
- **AND** the rulebook and runtime summary still render from their own read

#### Scenario: Reading settings has no side effects

- **WHEN** the user opens or retries the OpenSpec settings page with reviewer configuration present
- **THEN** no project or profile file is written, no runtime is acquired or refreshed, and no
  panel draft or Archive action runs
- **AND** opening the page does not change any reviewer preference

#### Scenario: Settings work without a live session

- **WHEN** the Host reads the rulebook and reviewer availability with no live session
- **THEN** the read succeeds without requiring a session id or workspace

### Requirement: Approved design obligations in the rulebook

The read-only rulebook SHALL describe the approved-design obligations for Explore, Propose and
Apply: Explore hands off the selected prototype and approved states for tracking; Propose records
the tracked approved reference before spec review; Apply and integration review compare final
rendered and interaction evidence with that reference. The rulebook SHALL describe workflow
obligations without claiming automatic validation.

#### Scenario: Propose rulebook names the tracked reference

- **WHEN** the rulebook displays Propose
- **THEN** its description names the tracked approved prototype reference and the independent
  spec review of it

#### Scenario: Apply rulebook names the final comparison

- **WHEN** the rulebook displays Apply
- **THEN** its description names the final rendered and interaction comparison against the
  approved prototype reference

#### Scenario: Explore rulebook names the handoff

- **WHEN** the rulebook displays Explore
- **THEN** its behavior notes name the approved prototype handoff to Propose/Update
- **AND** they preserve the rule that Explore writes no OpenSpec artifacts

### Requirement: Update-change polish guidance

The bundle SHALL ship `assets/guidance/update-polish.md` outside vendored upstream skill assets
and append it only to the loaded `openspec-update-change` body, after the delivery guidance and
reviewer routing and before the adapter note. The asset SHALL stay within 4,096 UTF-8 bytes and
define only the audit-and-polish procedure; it MUST reference the current loaded customization
guidance as the checklist instead of restating or enumerating its policy.

#### Scenario: Update loads polish guidance

- **WHEN** the model or user loads `openspec-update-change`
- **THEN** the loaded body starts with the materialized upstream body, then the delivery guidance,
  the generated reviewer routing and the update polish guidance, and ends with the adapter note
- **AND** the cached upstream `SKILL.md` remains unchanged

#### Scenario: Other skills stay separate

- **WHEN** the model loads `openspec-propose`, `openspec-apply-change`, `openspec-explore`,
  `openspec-sync-specs` or `openspec-archive-change`
- **THEN** its body contains no update polish guidance

#### Scenario: Polish guidance budget and non-duplication

- **WHEN** the update polish guidance asset is measured
- **THEN** it is at most 4,096 UTF-8 bytes and contains no carriage returns
- **AND** it points to the current loaded customization guidance for the checklist without copying
  concrete policy requirements such as lane tasks or the final serial group

### Requirement: Customization-driven audit before update polish edits

When `openspec-update-change` runs for a selected change, including
`/openspec-update-change <name>`, the delivered guidance SHALL require an audit against the current
plugin-owned customizations before proposing edits. It MUST derive the checklist from the
customization guidance loaded with the skill rather than restating policy, map a named accepted
spec to its related change without editing accepted specs, and report each obligation as `met`,
`missing`, `stale`, `not applicable` or `blocked`.

#### Scenario: Target change is audited on invocation

- **WHEN** the user invokes `/openspec-update-change <name>` or selects a change for update
- **THEN** the guidance requires an audit of the whole change against the current plugin-owned
  customizations loaded with the skill before artifact edits, not only internal coherence
- **AND** the checklist comes from those current customization texts, so a customization change
  applies without editing the update polish guidance
- **AND** the gap report cites the customization requiring each obligation

#### Scenario: Accepted spec is named

- **WHEN** the user names an accepted spec under `openspec/specs/` as the target
- **THEN** the guidance requires resolving it to the related active change first and never
  silently editing accepted specs
- **AND** an ambiguous or missing target leads to a clarifying question

#### Scenario: Gap matrix is reported

- **WHEN** the audit finds unmet obligations
- **THEN** the guidance requires reporting each gap with `met`, `missing`, `stale`,
  `not applicable` or `blocked` status before proposing edits

### Requirement: Plan-only update polish and handoff

After user confirmation, update polish SHALL edit planning artifacts one at a time. It may create
missing required planning artifacts, an already-approved tracked reference and the spec-review
record when the current customizations and schema allow. It MUST NOT edit code, run implementation,
perform execution reviews, capture evidence or fabricate verdicts. It SHALL obtain and truthfully
record a fresh independent spec review after material edits and leave execution work to Apply.

#### Scenario: Missing execution work is not fabricated

- **WHEN** the audit finds work assigned to Apply or a verification pass is missing
- **THEN** the guidance requires recording it as unchecked tasks or findings and handing it to
  Apply or a verification pass
- **AND** it forbids editing code, running implementation, performing execution reviews or
  capturing evidence during Update
- **AND** only the actual verdict of the independent spec review required after material plan edits
  may be recorded

#### Scenario: Missing plan artifact or review record

- **WHEN** a required planning artifact, an already-approved tracked reference or the spec-review
  record is missing and the current customizations and schema allow it
- **THEN** the guidance permits creating or updating it after user confirmation without inventing
  approval and leaves `skipped` artifacts untouched
- **AND** checked implementation history stays truthful

#### Scenario: Fresh review after material edits

- **WHEN** polish changes proposal, design, delta specs or tasks materially
- **THEN** the guidance requires a fresh independent spec review as the customizations require and
  recording its true verdict in `reviews/spec-review.md`
- **AND** findings require repair and re-review before the plan is presented as ready

### Requirement: Archive completion guidance asset

The bundle SHALL ship `assets/guidance/archive-guidance.md` outside vendored upstream skill assets
and append it only to the loaded `openspec-archive-change` body before the adapter note. It SHALL
own the plugin archive completion procedure, contain no Workflows reference or reviewer-routing
block, be listed in the manifest, and stay within 4,096 UTF-8 bytes.

#### Scenario: Archive skill loads archive guidance

- **WHEN** the model or user loads `openspec-archive-change`
- **THEN** the loaded body starts with the materialized upstream body, then the archive guidance,
  and ends with the adapter note
- **AND** it contains neither the delivery guidance body nor a reviewer-routing block

#### Scenario: Archive guidance owns completion rules

- **WHEN** the archive guidance is read
- **THEN** it defines the owner command confirmation, merge and release verification, evidence-based
  task closure, spec sync, archive move, final delivery facts, archive PR creation, owner-only
  merge, idempotent retry and stop conditions on gaps

#### Scenario: Archive guidance budget

- **WHEN** the archive guidance asset is measured
- **THEN** it is at most 4,096 UTF-8 bytes, uses LF endings and contains no reviewer-routing block

#### Scenario: Archive guidance stays out of other skills

- **WHEN** `openspec-propose`, `openspec-update-change`, `openspec-apply-change`, `openspec-explore`
  or `openspec-sync-specs` is loaded
- **THEN** its body contains no archive guidance
