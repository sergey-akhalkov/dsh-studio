## MODIFIED Requirements

### Requirement: Native right-sidebar tab

The plugin SHALL contribute one tab type to the DSH right sidebar through the host's own tab registry and SHALL let the host own the whole frame: chips, docking, split panes, floating windows, fullscreen, close, and refresh. The panel MUST NOT ship its own window, dock, tab strip, or popup, and MUST NOT define a colour, type size, spacing, or control where the shipped component library already provides one. Panel integration MUST NOT contribute a separate client workflow command.

#### Scenario: Contributed as a host tab type

- **WHEN** the Web client loads the plugin and the right-sidebar services exist
- **THEN** the panel opens like a shipped tab, with the host's chip, dock, split, fullscreen, and close

#### Scenario: Inert without the right sidebar

- **WHEN** the host provides no right-sidebar services
- **THEN** no panel is registered and no panel error reaches the user
- **AND** runtime management and optional Host context synchronization remain independent of the Web panel

#### Scenario: House chrome only

- **WHEN** the panel is docked, split, floated, or fullscreened
- **THEN** every frame, control, and focus ring comes from the host, not from the panel

#### Scenario: Discoverable from the Start page

- **WHEN** the right sidebar shows its Start page
- **THEN** an OpenSpec entry there opens the panel in one activation

### Requirement: Read-only with one composer handoff

The panel SHALL read only, with one exception: the `Archive` action on a completed change is an authorized write after the Host verifies the user-clicked authorization, completion, the change's artifacts, and current whole-spec PASS. The click SHALL be the final authorization, and the agent's archive command MUST retain its archive gate.

Workflow actions SHALL place literal command drafts in the composer without submitting: `/openspec-explore ` for Explore, `/openspec-propose ` for Propose, and `/openspec-apply-change <name>` for Apply on a change that is not complete. Browsing, status observation, and draft insertion MUST NOT trigger context writes, synchronization, validation, task ticking, file edits, project initialization, skill installation, or non-authorized CLI writes. The panel MUST NOT archive a change that is not complete.

#### Scenario: Apply fills the draft

- **WHEN** the user activates Apply on an incomplete change named `add-auth`
- **THEN** the composer draft becomes `/openspec-apply-change add-auth`
- **AND** no message is sent and no file is changed

#### Scenario: Explore fills the draft

- **WHEN** the user activates Explore
- **THEN** the composer draft becomes `/openspec-explore `, including its trailing space
- **AND** no message is sent and no context synchronization is triggered

#### Scenario: Propose fills the draft

- **WHEN** the user activates Propose, including from the empty change list
- **THEN** the composer draft becomes `/openspec-propose `, including its trailing space
- **AND** no message is sent and no project setup is performed

#### Scenario: Empty state offers the next step

- **WHEN** a successful workspace read reports no changes
- **THEN** the empty state offers Explore and Propose
- **AND** both actions fill their literal drafts without submitting

#### Scenario: Browsing has no write side effects

- **WHEN** the user browses changes, archives, capabilities, artifacts, and history or closes the panel
- **THEN** no workspace file changes and no CLI command that writes project data is run
- **AND** observing context status does not invoke context validation or synchronization

#### Scenario: Nothing else mutates

- **WHEN** the user browses changes, archived changes, capabilities, and history, and closes the panel
- **THEN** no workspace file changes and no OpenSpec command that writes project data is run

#### Scenario: Authorized completed-change Archive

- **WHEN** the user clicks Archive for a completed change and the Host confirms authorization, current artifacts, whole-spec PASS, and the retained safety conditions
- **THEN** the guarded archive operation may execute once
- **AND** the panel invalidates affected workspace data after success

#### Scenario: Archive is ineligible

- **WHEN** a change is incomplete or its required authorization, artifacts, current whole-spec PASS, or safety conditions are missing
- **THEN** the Host rejects the archive request before the write command runs

### Requirement: Designed states and recovery

Every read SHALL distinguish loading, empty, unavailable prerequisites, error, and success. Runtime installation in progress, unavailable selected runtime, runtime or project-configuration error, missing official workflow skill, higher-precedence local override, context conflict or unavailability, missing local root, timeout, and unreadable CLI output MUST have distinguishable causes and guidance rather than being represented as an empty result.

A failure MUST identify its cause and next action and offer Retry. Retry SHALL reobserve or reread the affected state within its existing read bounds without implicitly synchronizing context, initializing a project, installing skills, or authorizing a project write. Any explicit runtime recovery request MUST follow the runtime capability's opt-out and override rules.

A recoverable background failure SHALL retain and mark the last successful content for the confirmed workspace. Loss of access or a root change MUST clear that content immediately.

#### Scenario: Loading

- **WHEN** the selected segment has no available successful snapshot and its first read has not settled
- **THEN** the panel shows that segment's loading state without a flash of empty content or another segment's rows

#### Scenario: Runtime installation is pending

- **WHEN** the runtime manager has no usable selected executable and installation is in progress
- **THEN** the panel identifies installation progress rather than showing an empty project
- **AND** it reports workflow-skill and context availability independently

#### Scenario: CLI absent

- **WHEN** no usable OpenSpec runtime is selected
- **THEN** the panel names the runtime prerequisite and its recovery guidance
- **AND** it does not silently run an ambient global CLI or show another workspace's content

#### Scenario: Runtime or configuration failure

- **WHEN** the selected runtime is unavailable or runtime or project configuration is invalid
- **THEN** the panel identifies the relevant cause, next action, and Retry
- **AND** it does not silently execute an ambient global CLI

#### Scenario: Local root is missing

- **WHEN** the confirmed workspace has no local OpenSpec root
- **THEN** the panel reports the missing root and explicit initialization guidance
- **AND** it does not create the root or show another workspace's data

#### Scenario: Workflow skill is missing

- **WHEN** an official workflow skill is absent from the effective catalog
- **THEN** the panel identifies the affected workflow beside its action
- **AND** it does not represent that absence as runtime failure or an empty change list

#### Scenario: Context conflict or unavailability

- **WHEN** observed context status reports a manual conflict, unsupported configuration, or unavailable synchronization service
- **THEN** the panel identifies the context-specific cause, next action, and Retry
- **AND** it does not overwrite the configuration or claim that the official skill is absent solely because synchronization failed

#### Scenario: Timeout or unreadable output

- **WHEN** a read times out or the selected CLI returns unreadable output
- **THEN** the panel distinguishes the timeout from the output failure and provides the corresponding recovery action and Retry

#### Scenario: Retry after the cause is fixed

- **WHEN** the user retries after repairing the relevant prerequisite
- **THEN** the panel rereads or reobserves the affected state without being reopened
- **AND** context observation remains read-only

#### Scenario: Narrow panel

- **WHEN** the right sidebar is at its narrowest supported width
- **THEN** rows, tabs, and rendered Markdown remain readable without horizontal scrolling of the panel

#### Scenario: First read fails

- **WHEN** the first read fails and the view has no authorized successful content to show
- **THEN** a full error card identifies the cause, gives the next action, and offers Retry

#### Scenario: Background verification fails

- **WHEN** a background read fails for a view that still has authorized content
- **THEN** the panel retains its rows or artifact, filter, and scroll position
- **AND** it marks the content as last known and shows the cause and Retry
- **AND** a successful later read clears the error and confirms or replaces the content

#### Scenario: Access or root changes

- **WHEN** the session loses workspace access or its root changes
- **THEN** the panel immediately clears the prior workspace's content and associated workflow and context status
- **AND** a late response for the old binding cannot restore them

### Requirement: Bundle integration

The panel SHALL ship inside the existing `@dsh-studio/plugin-openspec` package and its single bundle row, with no new package, row, market entry, or install script. Runtime-management and context-management dependencies MAY ship in that package. The DSH client component library MUST be consumed as a host-provided external module. Generated setup files MUST carry the panel, and browsing MUST add no prompt text or model tokens.

#### Scenario: One package and row

- **WHEN** the repository is validated
- **THEN** the panel still mounts through its existing package and single bundle row
- **AND** required runtime-management and context-management dependencies are declared and included in generated setup delivery

#### Scenario: One row, no new runtime dependency

- **WHEN** the repository is validated
- **THEN** the package still mounts through its single row and adds no new package, row, market entry, or install script

#### Scenario: Generated setup carries the panel

- **WHEN** the setup bundle is regenerated
- **THEN** the vendored package includes the panel and generated-file consistency checks pass

#### Scenario: No model surface

- **WHEN** the user browses changes, capabilities, artifacts, or diagnostic status
- **THEN** no message, prompt text, or model token is produced
- **AND** browsing does not load guidance into a model prompt

#### Scenario: Plugin settings rulebook preserves the sidebar

- **WHEN** the user opens the OpenSpec plugin row's configure page
- **THEN** the existing package renders the rulebook defined by `openspec-skills` without replacing or changing the right-sidebar panel
- **AND** the settings page adds no package, bundle row, install script, or model prompt text and cannot invoke panel draft or Archive actions

## ADDED Requirements

### Requirement: Selected runtime for every CLI operation

Every panel CLI operation SHALL acquire and use one immutable selection of the runtime manager's absolute executable, including membership, status, spec, detail, and archive operations. Successful selection changes MUST invalidate affected CLI verification. Responses from an obsolete runtime generation MUST NOT become current cached results or verify the new generation.

#### Scenario: Global npm copy coexists

- **WHEN** the global npm OpenSpec 1.15.0 installation coexists with a usable private managed runtime
- **THEN** panel reads and archive operations use the selected absolute executable
- **AND** external command resolution and npm files remain unchanged

#### Scenario: DSH shell resolves another copy

- **WHEN** an existing or customized DSH shell resolves a different OpenSpec command
- **THEN** panel operations continue to use their selected absolute executable independently of that shell's PATH

#### Scenario: Runtime changes during a read

- **WHEN** a new validated executable replaces the selection while an earlier read is in flight
- **THEN** the earlier result cannot mark the new runtime generation verified
- **AND** affected views reconcile using the new selection

#### Scenario: Runtime changes during Archive

- **WHEN** runtime selection changes during an authorized archive operation
- **THEN** the operation may finish with its retained executable
- **AND** the selection change does not restart or duplicate the mutation

### Requirement: Compatible host routes and archive safeguards

The retained `changes`, `change`, `specs`, and `archive` routes SHALL preserve authorization, session-derived workspaces, containment, bounded execution, response compatibility, and archive safeguards. Runtime, workflow, and context metadata MUST be additive, and removing former workflow integration MUST NOT weaken review or archive gates.

#### Scenario: Existing panel client

- **WHEN** a client ignores newly added runtime, workflow, or context metadata
- **THEN** existing successful route fields remain usable

#### Scenario: Unauthorized archive

- **WHEN** an archive request lacks required authorization, completion, review, or safety conditions
- **THEN** it is rejected before the archive command runs regardless of runtime availability

#### Scenario: Workspace membership or containment fails

- **WHEN** a requested item is not a member of the confirmed workspace and requested family or resolves outside its authorized root
- **THEN** the Host rejects access before reading or mutating that item

#### Scenario: Independent sessions

- **WHEN** sessions browse different workspaces
- **THEN** their data, authorization, workflow availability, and context status remain bound to their respective workspaces
- **AND** shared runtime availability does not grant cross-workspace access

### Requirement: Official workflow availability guidance

The panel SHALL observationally report the effective provenance of official `openspec-explore`, `openspec-propose`, and `openspec-apply-change`, distinguishing available, missing, and locally overridden workflows without changing resolution. Missing-skill guidance SHALL explain explicit upstream setup; runtime, skill, and context states remain independent.

#### Scenario: Official skills available

- **WHEN** effective resolution selects the official Explore, Propose, or Apply skill
- **THEN** the panel reports the corresponding workflow as available
- **AND** it preserves that workflow's literal composer draft

#### Scenario: Official skill absent

- **WHEN** a required workflow skill is absent from the effective catalog
- **THEN** the panel explains the upstream setup requirement beside the relevant action
- **AND** browsing and otherwise eligible guarded Archive remain available

#### Scenario: Higher-precedence local override

- **WHEN** a local skill overrides an official workflow
- **THEN** the panel identifies the override and its effective provenance
- **AND** it neither changes precedence nor claims that the official workflow policy controls the override

#### Scenario: Draft inserted without setup

- **WHEN** the user activates a workflow draft action while its official skill is missing or overridden
- **THEN** the documented literal draft can be inserted without submission
- **AND** the panel performs no project setup, skill installation, or context synchronization

#### Scenario: Explore handoff remains consistent

- **WHEN** the panel offers Explore alongside the dependency dashboard's existing Explore handoff
- **THEN** both entry points retain `/openspec-explore`
- **AND** this panel change does not alter the dashboard's prompt-handoff behavior

### Requirement: Observational runtime and context diagnostics

The panel SHALL display the selected runtime's identity, availability, lifecycle, and recovery or exposure warnings, and separately the workspace context status `not-checked`, `updated`, `unchanged`, `skipped`, `error`, or `unavailable`. Observation and Retry MUST NOT trigger context validation or writes.

#### Scenario: Context has not been checked

- **WHEN** the current workspace has no synchronization result
- **THEN** the panel displays `not-checked`
- **AND** opening the panel does not initiate synchronization

#### Scenario: Context status changes independently

- **WHEN** an eligible Host pre-step completes context synchronization
- **THEN** the panel can display the resulting status on its next observation
- **AND** receiving that status does not trigger another synchronization

#### Scenario: Manual conflict is reported

- **WHEN** context metadata reports a manually edited or unowned managed block
- **THEN** the panel identifies the conflict and its next action
- **AND** neither browsing nor Retry overwrites the configuration

#### Scenario: Runtime and context outcomes differ

- **WHEN** the runtime is unavailable but context synchronization succeeded, or the runtime is usable but context synchronization failed
- **THEN** the panel presents both outcomes independently
- **AND** it does not collapse them into one success or failure state

### Requirement: Runtime warning does not erase usable content

The panel SHALL distinguish failed background runtime updates and DSH child-environment exposure warnings from failure of its selected absolute executable. A usable runtime MUST continue serving reads while warnings identify the cause and recovery action. A different external CLI version alone MUST NOT be presented as a runtime failure.

#### Scenario: Update failure with last-good executable

- **WHEN** runtime refresh fails but the selected executable still serves valid reads
- **THEN** the panel keeps its successful content available and reports the update warning without presenting total CLI unavailability

#### Scenario: DSH command exposure warning

- **WHEN** the selected executable serves valid reads but managed command exposure to a DSH launcher fails
- **THEN** the panel keeps its usable content and distinguishes the launcher limitation from panel runtime availability

#### Scenario: Existing shell retains an older version

- **WHEN** a DSH terminal predates runtime readiness or a successful runtime update
- **THEN** guidance explains that newly launched DSH children inherit the current Host-process PATH contribution
- **AND** it does not claim that the existing shell's environment changed

#### Scenario: External version differs

- **WHEN** an external terminal still resolves the existing npm CLI while the panel uses the private runtime
- **THEN** that expected coexistence does not produce an installation failure or require persistent PATH or shell-profile changes

### Requirement: Preserved browsing and snapshot behavior

The panel SHALL preserve segment browsing, artifact and task views, review presentation, history, provenance, live updates, visual language, and workspace-confirmed snapshots. Readers SHALL share current results per workspace, view, source version, and runtime generation; writes invalidate affected data; obsolete or unstored responses MUST NOT restore cleared or newer content.

#### Scenario: Reopening with confirmed content

- **WHEN** the panel reopens with a successful snapshot for its confirmed workspace and view
- **THEN** it can paint that content with a refreshing indicator while currency is checked
- **AND** unrelated views and workspaces contribute no rows

#### Scenario: Access has not been confirmed

- **WHEN** a session has not yet confirmed its workspace and root
- **THEN** the panel shows no cached workspace content, even briefly

#### Scenario: Recoverable background read failure

- **WHEN** verification fails while the workspace binding remains valid
- **THEN** the last successful content stays visible and marked as last known
- **AND** the failure is not stored as a successful snapshot

#### Scenario: Authorized Archive invalidates snapshots

- **WHEN** an authorized archive operation succeeds
- **THEN** affected Changes, Archive, Specs, and history data are invalidated across sessions of that workspace
- **AND** a pre-archive response cannot restore the removed active row or overwrite the new archive state

#### Scenario: Root changes with a read in flight

- **WHEN** the workspace root changes while an earlier read is pending
- **THEN** prior content is cleared immediately
- **AND** the late result cannot repopulate the display or authorize an old path
