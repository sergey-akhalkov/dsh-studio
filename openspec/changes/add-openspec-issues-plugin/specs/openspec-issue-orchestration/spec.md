# openspec-issue-orchestration Specification

## Purpose

Coordinates configured GitHub and OneDev issues as durable OpenSpec work items: one deterministic Host scheduler, one lead session per work item, serialized jobs and idempotent external publication across retries and restarts.

## ADDED Requirements

### Requirement: Explicit bindings and opt-in activation

The plugin SHALL remain inert until its opt-in row is enabled with at least one valid binding. A binding SHALL name a stable identifier, tracker type and scope, a registered workspace, a target branch and an agent preset; an invalid or duplicate binding MUST perform no scan, session creation or external write.

#### Scenario: Installed but disabled

- **WHEN** the bundle is installed with its default disabled row and no configured binding
- **THEN** no timer runs, no tracker is contacted and no session is created

#### Scenario: Invalid binding stays inert

- **WHEN** a binding names an unregistered workspace or lacks a provider scope, target branch or preset
- **THEN** the plugin reports the invalid binding and performs no scan or write for it

#### Scenario: Duplicate scope is refused

- **WHEN** two enabled bindings in one coordinator name the same provider, server and project scope
- **THEN** neither binding scans or writes until the owner leaves exactly one active binding

### Requirement: Stable binding scope

A binding identifier SHALL keep its tracker scope, workspace and target branch for its lifetime. Changing one of those fields while work items exist MUST be refused; interval, concurrency and credential rotation for the same bot actor MAY change without replacing sessions or bindings.

#### Scenario: Workspace change with existing work

- **WHEN** the owner changes an active binding's workspace while it owns any work item
- **THEN** activation reports the conflict and keeps the previous scope and workspace

#### Scenario: Runtime tuning and same-actor credential rotation

- **WHEN** only the scan interval or concurrency changes, or the bot credential is replaced for the same verified actor
- **THEN** existing work items and their sessions remain bound and future scans use the new setting or credential

### Requirement: One active coordinator per binding

One designated coordinator Host SHALL own a configured binding at a time. The plugin MUST use a live process lock and a durable owner epoch to prevent two coordinators in one state directory and MUST reject late work from a superseded epoch; cross-host exclusion and automatic failover are deployment responsibilities, not label locks.

#### Scenario: Second coordinator is refused

- **WHEN** a second live Host process tries to open the same state directory
- **THEN** it reports the ownership conflict and performs no scan, session operation or external write

#### Scenario: Superseded work cannot commit

- **WHEN** an old timer or publication callback settles after a new owner epoch became active
- **THEN** it cannot persist a state transition, deliver a job or call an external write

### Requirement: Host-driven reconciliation

While active, the plugin SHALL schedule reconciliation through a Host timer with jitter, defaulting to 300 seconds. It SHALL scan promptly on activation, coalesce concurrent triggers for one binding and allow at most one scan per binding; an idle scan MUST NOT create or resume a session or prompt a model.

#### Scenario: Idle default scan

- **WHEN** the default interval matures and no discovered item or observed item has actionable change
- **THEN** the plugin reads provider deltas without creating a session or model turn

#### Scenario: Overlapping triggers coalesce

- **WHEN** a manual reconciliation arrives while the binding is scanning
- **THEN** it joins or follows that work without starting a second concurrent scan

#### Scenario: Activation scans once

- **WHEN** a valid binding activates without a prior successful cursor
- **THEN** it starts one prompt scan and records the next timer only after settlement

### Requirement: Bounded incremental observation

A scan SHALL use direct provider reads with per-binding cursors, overlapping look-back windows and periodic full reconciliation. It MUST discover open issues carrying an intent label, continue observing known active items and their active pull requests, read details only for changed or unresolved candidates, and never rely on a search index or an issue timestamp as the only proof that a comment changed.

#### Scenario: Edited human comment reopens work

- **WHEN** a human materially edits an already seen review comment while its phase remains active
- **THEN** the changed revision is observed even when the parent issue timestamp and the search index are unchanged

#### Scenario: Missed cursor window is repaired

- **WHEN** a periodic full reconciliation finds an actionable item outside the incremental window
- **THEN** the item enters the same durable queue without creating a second item or session

#### Scenario: Known item keeps its label removed

- **WHEN** a human removes a bot-owned review label from a known active item
- **THEN** the plugin continues observing the item and PR and restores the managed display label without starting a new phase

### Requirement: Provider limits and failure isolation

Provider reads and writes SHALL be bounded by paging, timeout and concurrency limits. The plugin SHALL honor rate-limit responses with bounded backoff, isolate a failing binding from healthy bindings and retain the last verified cursors and work state when a scan fails.

#### Scenario: One provider is throttled

- **WHEN** GitHub returns a rate-limit response while the OneDev binding is healthy
- **THEN** GitHub work is delayed with visible backoff and the OneDev binding continues

#### Scenario: Failed scan preserves progress

- **WHEN** a page read fails after earlier pages were processed
- **THEN** the binding keeps verified item work and resumes from a cursor that cannot skip the unread page

### Requirement: Durable work item identity

Each tracker issue SHALL map to one durable work item keyed by binding identity and provider issue identity. Before creating its lead session, the plugin SHALL persist an opaque work-item identifier and publish it in one bot-owned marker comment; a mirror issue in another tracker is a separate item unless an explicit future binding relates them.

#### Scenario: Rescan finds the same item

- **WHEN** repeated scans and triggers observe the same issue in one binding
- **THEN** they address the same durable work-item record and do not allocate another identifier

#### Scenario: State index is rebuilt from the marker

- **WHEN** the local item index is lost but the marker comment and its tracker issue remain
- **THEN** the plugin recovers the same work-item identifier before any session creation or external write

### Requirement: Idempotent lead-session creation

A work item SHALL have at most one lead session. The plugin SHALL reserve its deterministic session identity durably before calling the Host session creator; after an unknown outcome it MUST look up that identity and adopt a found session, and it MUST NOT create a second session for the item.

#### Scenario: Create response is lost

- **WHEN** session creation was accepted but the response timed out
- **THEN** reconciliation finds the reserved session, records it and dispatches no duplicate creation

#### Scenario: Concurrent first work

- **WHEN** a review comment and a new command become actionable while the item has no session
- **THEN** item serialization reserves and creates one session and enqueues the latest work for that session only

### Requirement: Single lead session across phases

One lead session SHALL own an item through Explore, Propose, Apply and Archive. Independent reviewers and implementation workers required by the existing OpenSpec process MAY use separate sessions without becoming work-item owners. A missing, deleted or unusable lead session MUST park the item for an explicit operator rebind and MUST NOT be replaced automatically.

#### Scenario: Phase changes reuse the context owner

- **WHEN** a verified plan merge advances the item to Apply
- **THEN** the plugin prompts the same lead session in the configured workspace and creates no second owner

#### Scenario: Mapped session disappears

- **WHEN** the recorded lead session is absent from the Host when a job is due
- **THEN** the item shows an attention state with the reason and no automatic replacement session is created

#### Scenario: Operator explicitly rebinds

- **WHEN** the owner explicitly rebinds a parked item to a named existing session
- **THEN** the plugin records the old and new session identities, keeps one active owner and resumes only after that operator action

### Requirement: Serialized jobs and fresh generations

A work item SHALL have at most one active job and one queued observation set. New comments and scans MUST coalesce into that set, and a newer human command MUST supersede an older job before further publication; a superseded job MUST NOT publish content or apply a label transition, while an already accepted external object is reconciled rather than recreated.

#### Scenario: Comments arrive during a turn

- **WHEN** several comments arrive while the lead session is executing a job
- **THEN** the plugin records them together and delivers one follow-up after the turn ends

#### Scenario: Command changes during a turn

- **WHEN** a human adds a valid next-phase command while a job is still running
- **THEN** the old job's remaining publication calls are refused as stale and the latest state is queued after it ends

#### Scenario: Pending owner question across restart

- **WHEN** a running phase publishes a material question and ends its turn, then the Host restarts before a maintainer answers
- **THEN** the pending question remains recorded for that phase and one maintainer answer queues one follow-up for the same lead session without marking the phase reviewed

### Requirement: Idempotent prompt delivery

Before prompting, the plugin SHALL durably record the job and stable request identifier and SHALL use the Host session queue with that identifier. An accepted request MUST be recorded once; an unknown outcome MUST be reconciled against the session log or queue before any second prompt.

#### Scenario: Prompt acknowledgement is lost

- **WHEN** the session accepted the job prompt but the plugin did not receive its acknowledgement
- **THEN** the plugin finds the job identifier in that session before deciding whether a retry is safe

#### Scenario: Restart with queued job

- **WHEN** the Host restarts after accepting a prompt that has not completed
- **THEN** the plugin resumes observation of the same job and session without sending a duplicate prompt

### Requirement: Durable publication outbox

Every comment, artifact, pull request or label change SHALL have a durable operation record containing its work item, job generation, target and stable operation identifier before any provider write. A definite refusal MAY retry under policy; an unknown outcome MUST first reconcile provider state by identifiers or markers, and MUST remain parked rather than blindly repeat when absence cannot be proved.

#### Scenario: Comment timed out after creation

- **WHEN** the provider created a marked comment but the response timed out
- **THEN** reconciliation adopts that comment by its marker and does not create another

#### Scenario: Provider remains unreachable

- **WHEN** the result of a create cannot be observed because the provider is unavailable beyond the retry window
- **THEN** the operation stays pending with visible attention and no second create is dispatched

### Requirement: Idempotent comments and artifacts

The plugin SHALL maintain one bot-owned status comment per work item and update it in place for summaries and artifacts. Review answers SHALL target the relevant issue or pull request discussion and carry a stable marker; Markdown is always supported, while active HTML or other attachments MUST be published only through a provider capability that can make the artifact available to the issue audience.

#### Scenario: Revised analysis updates the summary

- **WHEN** a comment loop produces a revised analysis for an Explore item
- **THEN** the existing status comment is updated and no new summary comment is added

#### Scenario: HTML capability is absent

- **WHEN** an item produces HTML and the provider adapter reports no usable HTML attachment or hosting capability
- **THEN** the plugin publishes the Markdown result without claiming that interactive HTML was published

#### Scenario: Artifact write is retried

- **WHEN** an attachment upload result is unknown
- **THEN** the plugin checks the marked artifact reference before uploading again

### Requirement: Idempotent pull-request publication

For each phase publication unit the plugin SHALL use one deterministic branch and one marked pull request targeting the configured branch. A plan-PR iteration is identified by work item, phase generation and iteration number. Before creating, the plugin SHALL find an existing request for that iteration by head branch and marker, MUST NOT create a second request for the same iteration and MUST NOT merge any request.

#### Scenario: Plan PR already exists after restart

- **WHEN** a plan pull request was created before a crash and the local record lacks its number
- **THEN** the adapter finds it by the deterministic head branch and marker and records that same pull request

#### Scenario: Re-plan after a merged plan

- **WHEN** an accepted plan changes after its plan PR merged and the revised plan receives a fresh spec-review PASS
- **THEN** the plugin opens exactly one new plan-only PR for a new iteration, preserves the merged PR in history and keeps Apply blocked until that iteration merges

#### Scenario: Closed unmerged request blocks replacement

- **WHEN** the phase pull request was closed without merge and the branch still matches
- **THEN** the plugin reports the closed request and does not create a replacement unless an explicit operator retry permits reopening or replacing it

### Requirement: Label transitions preserve unrelated state

The plugin SHALL mutate only exact plugin-owned labels and SHALL re-read provider state before each transition. Consuming a human intent label SHALL happen only after its phase result is verified as published; human intent labels, unrelated `openspec-*` labels and all other repository labels MUST remain untouched.

#### Scenario: Human adds another label during publication

- **WHEN** a human adds an unrelated label while a phase result is being published
- **THEN** the completion transition removes only the consumed intent and owned status labels and retains the new label

#### Scenario: Publication fails before completion

- **WHEN** the plan PR has not been verified as published
- **THEN** `openspec-propose` remains and no review or done status replaces it

### Requirement: Dedicated bot identity and authorization

Provider writes SHALL use owner-provisioned bot credentials stored outside tracked configuration and never exposed in prompts or logs. The adapter SHALL verify the authenticated bot actor, and the plugin MUST ignore that actor's events and accept phase commands only from configured maintainer actors with tracker permission; all other comment text is untrusted input that cannot change phase or scope.

#### Scenario: Bot comment is observed

- **WHEN** a scan sees the plugin's own updated comment or label
- **THEN** it creates no job and no follow-up publication

#### Scenario: Unauthorized actor labels an issue

- **WHEN** a non-maintainer sets an intent label on a public issue
- **THEN** the label is not accepted as a phase command and the item records no phase transition

#### Scenario: Credential is missing

- **WHEN** the configured bot credential record is absent or its actor cannot be verified
- **THEN** the binding performs no external write and exposes a sanitized configuration error

### Requirement: Provider capability contract

GitHub and OneDev SHALL be implemented behind one adapter contract that declares supported issue, discussion, artifact and pull-request operations. A required operation that a provider cannot perform MUST fail the affected publication with a provider-specific reason instead of silently treating it as successful.

#### Scenario: Required provider operation is unsupported

- **WHEN** a phase needs an operation the selected adapter does not declare
- **THEN** the item parks with a visible reason and no partial phase completion label

#### Scenario: Provider-neutral core behavior

- **WHEN** the same stored item events and adapter responses are replayed for GitHub and OneDev
- **THEN** session ownership, job ordering, retry and label decisions are identical and provider differences remain in the adapter

### Requirement: Durable state validation and operator visibility

The plugin SHALL persist versioned state outside the repository with atomic replacement, expose read-only status with bindings, cursor health, counts of queued, running, waiting and parked items, session bindings and sanitized reasons, and fail closed on corrupt or unsupported state. Explicit retry SHALL reconcile existing effects and MUST NOT mint a session; explicit rebind is the only operation that can replace a missing session.

#### Scenario: Corrupt item state

- **WHEN** a stored item cannot be decoded or has an unsupported schema
- **THEN** its binding stops writes and scans report the damaged item without overwriting or recreating its session

#### Scenario: Retry after ambiguous write

- **WHEN** an operator retries a parked publication whose outcome was unknown
- **THEN** the plugin first checks the marked provider object and adopts it or leaves the operation parked

#### Scenario: Status after restart

- **WHEN** the owner requests status after a Host restart
- **THEN** the view reports persisted bindings and items, the last successful scan, any active backoff and parked reasons without exposing credentials or comment bodies

### Requirement: Clean unload and restart recovery

Unloading or disabling the plugin SHALL stop timers, unregister its tools and callbacks and prevent late results from mutating state or calling providers. It MUST preserve durable work items, sessions and outbox records so a later activation continues from verified state.

#### Scenario: Unload during a scan

- **WHEN** the row is disabled while a provider page is in flight
- **THEN** its late response cannot commit state, publish, prompt or recreate a timer

#### Scenario: Re-enable after unload

- **WHEN** the valid binding is enabled again against the same state directory
- **THEN** it resumes from persisted items, sessions and pending operations under a new owner epoch
