## MODIFIED Requirements

### Requirement: Native right-sidebar tab

The plugin SHALL contribute one tab type to the DSH right sidebar through the host's own tab registry
and SHALL let the host own the whole frame: chips, docking, split panes, floating windows, fullscreen,
close, and refresh. The panel MUST NOT ship its own window, dock, tab strip, or popup, and MUST NOT
define a colour, type size, spacing, or control where the shipped component library already provides
one.

#### Scenario: Contributed as a host tab type

- **WHEN** the Web client loads the plugin and the right-sidebar services exist
- **THEN** the panel opens like a shipped tab, with the host's chip, dock, split, fullscreen, and close

#### Scenario: Inert without the right sidebar

- **WHEN** the host provides no right-sidebar services
- **THEN** no panel is registered, no error reaches the user, and runtime management and the replacement Explore skill remain available

#### Scenario: House chrome only

- **WHEN** the panel is docked, split, floated, or fullscreened
- **THEN** every frame, control, and focus ring comes from the host, not from the panel

#### Scenario: Discoverable from the Start page

- **WHEN** the right sidebar shows its Start page
- **THEN** an OpenSpec entry there opens the panel in one activation

### Requirement: Read-only with one composer handoff

The panel SHALL read only, with one exception: the `Archive` action on a completed change is an
authorized write that archives that change after the Host verifies the user-clicked authorization and
the change's artifacts and current whole-spec PASS; the click is the final authorization, and the
agent's archive command keeps the archive gate. Every other outward action SHALL place a command draft in the composer without
submitting: `/openspec-apply-change <name>` for a change that is not complete, `/dsh-openspec-explore `
for exploration, and `/openspec-propose ` for a new proposal. The panel MUST NOT sync, validate, tick
a task, edit any file, or archive a change that is not complete.

#### Scenario: Apply fills the draft

- **WHEN** the user activates the apply action on a change that is not complete, named `add-auth`
- **THEN** the composer draft becomes `/openspec-apply-change add-auth` and no message is sent

#### Scenario: Explore fills the draft

- **WHEN** the user activates Explore
- **THEN** the composer draft becomes `/dsh-openspec-explore ` and no message is sent

#### Scenario: Propose fills the draft

- **WHEN** the user activates Propose, including from the empty change list
- **THEN** the composer draft becomes `/openspec-propose ` and no message is sent

#### Scenario: Empty state offers the next step

- **WHEN** the workspace reports no changes
- **THEN** the empty state offers the Explore and Propose actions, both of which fill their composer draft without submitting

#### Scenario: Nothing else mutates

- **WHEN** the user browses changes, archived changes, capabilities, and history, and closes the panel
- **THEN** no workspace file changes and no OpenSpec command that writes project data is run

### Requirement: Designed states and recovery

Every read SHALL distinguish loading, empty, unavailable prerequisite, error and success. A failure MUST identify the cause and next action and offer Retry. Unavailable selected runtime, installation in progress, missing local root, timeout and unreadable CLI output MUST be distinguishable. A recoverable background failure SHALL retain and mark the last successful content for the confirmed workspace. Loss of access or a root change MUST clear that content immediately.

#### Scenario: Loading

- **WHEN** the selected segment has no available successful snapshot and its first read has not settled
- **THEN** the panel shows that segment's loading state without a flash of empty content or another segment's rows

#### Scenario: CLI absent

- **WHEN** the runtime manager has no usable selected executable
- **THEN** the panel identifies installation in progress or the runtime failure and its recovery action
- **AND** the replacement Explore skill remains available

#### Scenario: Retry after the cause is fixed

- **WHEN** the user retries after installing or repairing the selected runtime or initialising the root
- **THEN** the panel loads content without being reopened

#### Scenario: Narrow panel

- **WHEN** the right sidebar is at its narrowest supported width
- **THEN** rows, tabs, and rendered Markdown remain readable without horizontal scrolling of the panel

#### Scenario: First read fails

- **WHEN** the first read fails and the view has no authorized successful content to show
- **THEN** a full error card identifies the cause, gives the next action and offers Retry

#### Scenario: Background verification fails

- **WHEN** a background read fails for a view that still has authorized content
- **THEN** the panel retains its rows or artifact, filter and scroll position, marks the content as last known, and shows the cause and Retry
- **AND** Retry checks the selected view against its source and clears the error after success

#### Scenario: Access or root changes

- **WHEN** the session loses workspace access or its root changes
- **THEN** the panel immediately clears the prior workspace's content and a late response for the old binding cannot restore it

### Requirement: Bundle integration

The panel SHALL ship inside the existing `@dsh-studio/plugin-openspec` package and its single bundle
row, with no new package, row, market entry, or install script. Runtime-management dependencies MAY
ship in that package. The DSH client component library MUST be consumed as a host-provided external
module. Generated setup files MUST carry the panel, and browsing MUST add no prompt text or model tokens.

#### Scenario: One row, no new runtime dependency

- **WHEN** the repository is validated
- **THEN** the package still mounts through its single row with no new package, row, or market entry
- **AND** its runtime-management dependencies are declared and included in generated setup delivery

#### Scenario: Generated setup carries the panel

- **WHEN** the setup bundle is regenerated
- **THEN** the vendored package includes the panel and `pnpm gen:check` passes

#### Scenario: No model surface

- **WHEN** the user browses changes, capabilities, and artifacts
- **THEN** no message, prompt text, or model token is produced

## ADDED Requirements

### Requirement: Selected runtime for every CLI operation

Every panel CLI operation SHALL use the runtime manager's selected absolute executable, including membership, status, spec, detail, and archive operations. Successful selection changes MUST invalidate affected CLI verification. Responses from an obsolete runtime generation MUST NOT become current cached results.

#### Scenario: Global npm copy coexists

- **WHEN** the global npm OpenSpec 1.15.0 installation coexists with a usable private managed runtime
- **THEN** panel reads and archive operations use the selected absolute executable
- **AND** external command resolution and npm files remain unchanged

#### Scenario: DSH shell resolves another copy

- **WHEN** an existing or customized DSH shell resolves a different OpenSpec command
- **THEN** panel operations continue to use their selected absolute executable independently of that shell's PATH

#### Scenario: Runtime changes during a read

- **WHEN** a new validated executable replaces the selection while an earlier read is in flight
- **THEN** that earlier result cannot mark the new runtime generation verified
- **AND** affected views reconcile using the new selection

### Requirement: Compatible host routes and archive safeguards

The retained `changes`, `change`, `specs`, and `archive` routes SHALL preserve existing request authorization, workspace binding, membership and containment checks, response compatibility, and archive safeguards. Runtime metadata MUST be additive. Removing delegation and picker code MUST NOT weaken review or archive checks.

#### Scenario: Existing panel client

- **WHEN** a client ignores newly added runtime metadata
- **THEN** existing successful route fields remain usable

#### Scenario: Unauthorized archive

- **WHEN** an archive request lacks required authorization, completion, review, or safety conditions
- **THEN** it is rejected before the archive command runs regardless of runtime availability

### Requirement: Upstream workflow availability guidance

The panel SHALL distinguish its replacement Explore skill from externally installed upstream Propose and Apply skills. Missing upstream skills MUST receive explicit setup guidance without automatic initialization, skill installation, or removal of user-owned copies. Draft actions MUST remain non-submitting.

#### Scenario: Upstream skills absent

- **WHEN** Propose or Apply is not available in the effective skill catalog
- **THEN** the panel explains the upstream setup requirement beside the relevant action
- **AND** browsing, replacement Explore, and eligible guarded Archive remain available

#### Scenario: Draft inserted without setup

- **WHEN** the user activates a workflow draft action while its upstream skill is absent
- **THEN** the documented draft can be inserted without submission
- **AND** the panel performs no project or skill setup

### Requirement: Runtime warning does not erase usable content

The panel SHALL distinguish failed background runtime updates and DSH child-environment exposure warnings from failure of its selected absolute executable. A usable runtime MUST continue serving reads while warnings identify the cause and recovery action. A different external CLI version alone MUST NOT be presented as a runtime failure.

#### Scenario: Update failure with last-good executable

- **WHEN** runtime refresh fails but the selected executable still serves valid reads
- **THEN** the panel keeps its successful content available and reports the update warning without presenting total CLI unavailability

#### Scenario: DSH command exposure warning

- **WHEN** the selected executable serves valid reads but managed command exposure to a DSH launcher fails
- **THEN** the panel keeps its usable content and distinguishes the launcher limitation from panel runtime availability

#### Scenario: External version differs

- **WHEN** an external terminal still resolves the existing npm CLI while the panel uses the private runtime
- **THEN** that expected coexistence does not produce an installation failure or require global PATH repair
