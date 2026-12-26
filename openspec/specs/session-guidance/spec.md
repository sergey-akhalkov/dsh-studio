# session-guidance Specification

## Purpose
Defines the first-party guidance the setup delivers to sessions: bounded always-on contributions, the
on-demand skill bodies beside them, independently installable domain packs, and the adaptation and
freshness rules that keep that content honest.

## Requirements

### Requirement: Always-on ruleset contribution

Installing a guidance bundle that declares an always-on contribution SHALL register its rules as an always-on system-prompt section, so a session started while the row is active receives them without invoking any skill. A configuration switch MUST disable only that bundle's always-on contribution, while disabling or uninstalling the row MUST remove both that bundle's rules and its skills. A guidance bundle without an always-on contribution is unaffected.

#### Scenario: Fresh installation

- **WHEN** a session starts in a profile where a guidance bundle with an always-on contribution is active with default configuration
- **THEN** the assembled system prompt contains that bundle's rules and the catalog lists that bundle's skills

#### Scenario: Configuration opt-out

- **WHEN** the profile patch sets a bundle's `alwaysOn` configuration to false
- **THEN** the assembled prompt omits only that bundle's rules, its skills remain cataloged and loadable, and any other bundle's always-on rules remain present

#### Scenario: Row removal

- **WHEN** the row is disabled or the plugin is uninstalled
- **THEN** neither that bundle's rules nor its skills are present in the session

#### Scenario: Two guidance bundles

- **WHEN** two guidance bundles with always-on contributions are active
- **THEN** both rulesets appear in their declared order, and disabling or removing one leaves the other in place

### Requirement: Bounded prompt cost

Each always-on contribution SHALL NOT exceed the estimated-token budget documented for it: the
working-principles contract is bounded at 1575 estimated tokens, the RTK rule at 300, the Serena rule
at 200, the change-delegation rule at 400, and the answer-page trigger at 150. One estimated token is
one quarter of the packaged text's UTF-8 byte count. Repository validation MUST fail when a
contribution exceeds its budget, reporting the owning plugin and the measured size, so a later edit
cannot silently raise the cost of every session.

#### Scenario: Within budget

- **WHEN** repository validation reads each packaged always-on contribution
- **THEN** it passes, and the plugin documentation states the measured size of each contribution

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size

### Requirement: On-demand skill bodies

Skill bodies and their reference files MUST stay out of the assembled prompt until the model or user
invokes them; the catalog SHALL advertise only each skill's name and description. Installing the
bundle MUST NOT place skill files outside the bundle.

#### Scenario: Catalog entry only

- **WHEN** a session starts and no packaged skill is invoked
- **THEN** the catalog advertises the skills and their bodies are absent from the prompt

#### Scenario: Explicit invocation

- **WHEN** the model or the user invokes a packaged skill
- **THEN** its body is rendered as skill content for that session

#### Scenario: Reference on demand

- **WHEN** an invoked skill points at a reference file
- **THEN** that file loads only when it is read, not with the body

#### Scenario: Row disabled

- **WHEN** the profile patch disables the bundle's row
- **THEN** its skills are absent from the catalog

### Requirement: Independent domain packs

A domain skill bundle MUST be usable on its own: composing or loading it SHALL NOT require another
`@dsh-studio` bundle, a shared runtime module, or a row contributed by a sibling bundle.

#### Scenario: Standalone install

- **WHEN** a user installs only a domain bundle
- **THEN** its skills list and load, and its own checks pass

#### Scenario: Absent sibling

- **WHEN** the guidance bundle is not installed
- **THEN** a domain bundle still composes and its rows mount

### Requirement: Recorded adaptation of source content

Guidance adapted from another source MUST record what was removed or rewritten, and why, in the owning
change or documentation. Adapted text MUST NOT be presented as verbatim upstream content and MUST NOT
carry a provenance pin or an upstream license obligation.

#### Scenario: Adaptation record

- **WHEN** a reader follows the guideline text to its owning documentation
- **THEN** it names the source and lists the removals with their reason

#### Scenario: No verbatim claim

- **WHEN** a user reads the plugin's market card or skill text
- **THEN** the content is described as adapted for this setup, not as pinned upstream text

### Requirement: Version-sensitive content freshness

Guidance that names tool versions, the release that stabilized a language feature, or "new in
release" facts SHALL NOT assert a specific version as current; it MUST omit the version or state the
date it was checked and defer to the installed tool's own version report.

#### Scenario: Omitted versions

- **WHEN** guidance maps a newer standard feature to the code it replaces
- **THEN** the mapping names the replacement without claiming the release that introduced it

#### Scenario: Checked date

- **WHEN** guidance must name a version-sensitive fact
- **THEN** it states the date it was checked and directs the reader to query the installed tool

### Requirement: Session suspension

The always-on section SHALL state how a user suspends it for the rest of the session, and MUST NOT
direct the reader to a command the Harness does not provide.

#### Scenario: Suspend in conversation

- **WHEN** the user asks to stop the ruleset for this session
- **THEN** the agent stops applying it for the remainder of the session

#### Scenario: No phantom command

- **WHEN** a reader searches the section for an invocation the Harness does not have
- **THEN** it finds none, and the section relies on plain wording instead

### Requirement: RTK automatic output compression

The setup SHALL ship a Host-only RTK bundle that, with default configuration, registers no always-on system-prompt rule and compresses shell output after a command has run natively. A `tools/post-execute` listener MUST replace at most clean, successful, foreground `pwsh` or `bash` stdout with smaller output from the built-in RTK pipe filters. It MUST leave stderr, non-zero exits, timeouts, aborts, truncated streams, sandbox denials, background-job handles, and other tools unchanged, and SHALL save the original stdout to a recovery file named by the replacement marker. Before replacing, the listener MUST require the final result to be strictly smaller, the spill write to succeed, and no other post-execute listener to have changed the content. Any unavailable runtime, filter error, timeout, or unexpected output MUST return the original text and MUST NOT rerun the command.

#### Scenario: Fresh installation

- **WHEN** a session starts in a profile where the RTK bundle row is active with default configuration
- **THEN** the assembled system prompt contains no RTK routing rule, the catalog lists the `rtk` skill, and the post-execute listener is registered

#### Scenario: Clean bulky command

- **WHEN** a foreground `pwsh` or `bash` command exits zero without stderr or truncation and its stdout is at least 512 bytes
- **THEN** the listener may replace the model-visible stdout with a strictly smaller `rtk pipe` result followed by a marker naming the saved original stdout

#### Scenario: Failure or unsafe shape

- **WHEN** the command exits non-zero, writes stderr, times out, is aborted, is sandbox-denied, has truncated output, runs in the background, or another listener changed the result
- **THEN** the listener leaves the model-visible result unchanged

#### Scenario: Runtime or filter failure

- **WHEN** no RTK binary is ready, the filter exits non-zero, overflows, times out, returns empty or larger output, or the spill cannot be written
- **THEN** the listener returns the original output and the command is not rerun

### Requirement: RTK skill body

The `rtk` skill body MUST load only when the model or user invokes the skill and MUST explain automatic output-only compression, the optional nature of explicit `rtk` prefixes, recovery from the saved-original marker without rerunning a mutating command, and the boundary against project-local filters. The catalog SHALL advertise only the skill's name and description until invocation.

#### Scenario: Catalog entry only

- **WHEN** a session starts and the `rtk` skill is not invoked
- **THEN** the catalog advertises its description and the skill body is absent from the assembled prompt

#### Scenario: Explicit invocation

- **WHEN** the model or the user invokes the `rtk` skill
- **THEN** its body is rendered as skill content for that session

#### Scenario: Untrusted project filters

- **WHEN** the agent works in a repository it does not trust
- **THEN** the skill directs it not to run `rtk trust` or load project-local filters and to use the built-in filters only

#### Scenario: Full detail recovery

- **WHEN** the compact output is insufficient to diagnose a failure
- **THEN** the skill directs the model to read the original path in the `[rtk compressed output; original: ...]` marker and warns it not to rerun a mutating command to recover detail

### Requirement: RTK managed runtime

The bundle SHALL manage its own RTK executable under the user's private cache without administrator rights, system `PATH` changes, package-manager installation, or running upstream install scripts. On activation and periodically it SHALL check the latest stable official release in the background and, when newer than the ready copy, download the exact platform asset and `checksums.txt`, verify the asset's SHA-256, safely extract only the executable, require a matching `rtk --version` probe, and publish it atomically in an immutable version directory. Failures MUST leave the last good copy in place; first-run and offline commands MUST continue natively. The bundle MUST NOT vendor an rtk binary or depend on an rtk npm package. Documentation MUST state that same-release checksums do not authenticate the publisher.

#### Scenario: Installation and refresh

- **WHEN** a newer stable official release exists for the current OS/architecture and passes checksum, extraction, and version-probe checks
- **THEN** it is published under the private cache and becomes the managed binary, without changing system tools

#### Scenario: Failed refresh

- **WHEN** lookup, download, checksum, extraction, or probing fails
- **THEN** the previous ready copy remains usable and the failure is reported without blocking shell calls

#### Scenario: Not bundled

- **WHEN** the plugin package is inspected
- **THEN** it contains no rtk binary and no rtk package dependency, and does not run `rtk init` or `rtk trust`

#### Scenario: Disabled or absent runtime

- **WHEN** `autoInstall` is false, the platform is unsupported, the network is unavailable, or no binary is ready
- **THEN** the profile composes and starts and shell calls execute and return their original output

### Requirement: RTK execution boundary

The RTK bundle MUST NOT rewrite tool arguments, patch `ctx.shell`, register a pre-execute or execute hook, block a result, or change a command's execution. Its only result transformation is the post-execute stdout compression above. It MUST remain installable without any sibling `@dsh-studio` bundle. The legacy always-on routing rule SHALL be opt-in through `alwaysOn: true` and, when enabled, MUST name a plain-language phrase that suspends only that rule for the rest of the session.

#### Scenario: No command interception

- **WHEN** the RTK bundle is active
- **THEN** `pwsh` and `bash` run the original approved command, and only a clean successful stdout may be replaced after dispatch

#### Scenario: Default prompt

- **WHEN** the bundle is active with default configuration
- **THEN** it registers no system-prompt section, so the model needs no RTK instructions

#### Scenario: Standalone install

- **WHEN** only the RTK bundle is installed
- **THEN** its runtime manager, output listener, and skill work without any other `@dsh-studio` bundle

#### Scenario: Suspension

- **WHEN** the user opted into `alwaysOn: true` and asks to stop rtk routing for the rest of the session
- **THEN** the agent stops applying only that optional rule, other guidance remains in force, and the section names no command the Harness does not provide

### Requirement: Delegation guidance

The always-on working contract SHALL state that one agent with its on-demand skills is the default, and SHALL name the conditions for handing work to a subagent or teammate: an independent piece with little shared context that runs in parallel and returns a compact result, or verification that needs a fresh context. For sequential or shared-context work, the contract SHALL keep one agent as the default and MUST NOT require a team or subagent.

When the live root is in Team mode, the contract SHALL direct the session to record the owner and progress of each delegated lane on the shared task board. This direction MUST NOT apply while the root has Team mode off. The delegation guidance SHALL remain in the existing working-principles section. Every policy rendering of that section, including its footer, SHALL stay within 6,300 UTF-8 bytes and 1,575 estimated tokens at four bytes per token.

#### Scenario: Default single loop

- **WHEN** a session starts with the working-principles row active with default configuration
- **THEN** the assembled prompt states the single-agent default and the delegation conditions

#### Scenario: Independent parallel piece

- **WHEN** a piece is independent, can run in parallel, and returns a compact result
- **THEN** the guidance permits a subagent or teammate for that piece

#### Scenario: Sequential work

- **WHEN** the work is sequential or shares evolving context
- **THEN** the guidance does not require a team or subagent and keeps the work in the main loop

#### Scenario: Single section

- **WHEN** the contract is assembled
- **THEN** the delegation guidance is part of the existing working-principles section, not a second always-on section

#### Scenario: Delegated lanes in Team mode

- **WHEN** the root has Team mode on and the agent delegates independent lanes
- **THEN** the contract directs the agent to record each delegated lane's owner and track its progress on the shared task board

#### Scenario: Root has Team mode off

- **WHEN** the root starts with Team mode off or turns it off during the session
- **THEN** the board direction does not apply and the contract does not direct the agent to use team tools

#### Scenario: Every policy rendering stays within budget

- **WHEN** the assembled working-principles section is measured after policy substitution and with its footer included for `enabled (operational)`, `enabled (reversible)`, and `disabled`
- **THEN** each rendering is at most 6,300 UTF-8 bytes and the largest byte count divided by four is at most 1,575 estimated tokens

### Requirement: Serena always-on code-surface rule

The setup SHALL ship the Serena guidance bundle with its single guidance row enabled and the `serena` server configured in the shipped lazy row, not as a static adapter row. The always-on section SHALL be a narrow trigger that limits Serena to large-file or cross-file refactor work, directs the agent to load the `serena-discipline` skill before the first call, and keeps ordinary source reads, literal text, regex, configuration, documents and generated files on the `grep`, `glob`, `read` and `edit` tools. The skill MUST carry the lazy invocation, project activation, bounded symbol operations, and the unavailable-server fallback.

#### Scenario: Fresh installation

- **WHEN** the setup is installed and no profile patch overrides the Serena rows
- **THEN** the lazy row lists `serena`, no static `@deepseek-ai/dsh-mcp-client` row for Serena is mounted, the guidance row is enabled, the assembled system prompt contains the trigger, and the catalog lists `serena-discipline`

#### Scenario: Enabled by the owner

- **WHEN** the owner keeps the shipped Serena guidance row enabled (the default)
- **THEN** the assembled system prompt contains the trigger and the catalog lists `serena-discipline`

#### Scenario: Lazy invocation

- **WHEN** the agent follows the rule for a large-file or cross-file refactor
- **THEN** the rule directs it to the `serena` lazy server through `mcp_tools`/`mcp_call` and to the skill, and the session does not require the static `mcp__serena__*` tool names

#### Scenario: Activation before symbol calls

- **WHEN** the lazy Serena server reports no active project before symbol work
- **THEN** the skill directs `activate_project` on the session's working directory through `mcp_call`, then the bounded symbol operations

#### Scenario: Large-file and refactor scope

- **WHEN** the task is an ordinary source read, a literal text edit, regex, configuration or a document
- **THEN** the rule keeps that work on the `grep`, `glob`, `read` and `edit` tools, and limits Serena to large files and cross-file refactors

#### Scenario: Text search stays with the file tools

- **WHEN** the task is literal text, regex, configuration or a document edit
- **THEN** the skill names `search_for_pattern` only as a fallback and keeps the search on the `grep`, `glob` and `read` tools

#### Scenario: Symbol edit still verifies

- **WHEN** the agent changes code through a Serena symbol operation
- **THEN** the rule still requires the repository's own checks, because the call proves the edit and not the callers

#### Scenario: Unavailable server

- **WHEN** the lazy Serena server is unreachable or the language has no language server
- **THEN** the skill directs the agent to state that once and continue with the ordinary tools

#### Scenario: Always-on opt-out

- **WHEN** the profile sets `alwaysOn: false` on the guidance row
- **THEN** the assembled system prompt contains no Serena trigger and the catalog still lists `serena-discipline`

#### Scenario: Suspend in conversation

- **WHEN** the user asks to stop the rule for this session
- **THEN** the agent stops applying it for the remainder of the session while the lazy Serena server and the skill keep working

### Requirement: Goal-round wait handling

The always-on working contract SHALL state that a goal round MUST NOT end only to wait for
background work: the agent SHALL use `job_output(wait: true)` or do independent work in the same
round. A timeout MUST NOT be treated as a blocker; the same job handle is rechecked.

#### Scenario: Pending background job

- **WHEN** a goal round has a pending background job
- **THEN** the assembled contract directs the agent to wait with `job_output(wait: true)` or to do independent work instead of ending the round

#### Scenario: Timeout is not a blocker

- **WHEN** a job observation times out
- **THEN** the contract directs the agent to recheck the same handle rather than report a blocker

### Requirement: Goal blocker and completion evidence

The always-on working contract SHALL state that `blocked` requires both the runtime round threshold and a user-only obstacle: a next step that only the user can perform, or knowledge only the user has. It SHALL state that difficulty, uncertainty, remaining work, a library or sibling-repository change, a testability or instrumentation change, and a permission the runtime already grants are not blockers. It SHALL state that a blocker names exactly one user-only action and that a menu containing an authorized alternative is not a blocker. It SHALL state that `complete` requires current evidence for every requirement of the objective.

#### Scenario: Premature blocker

- **WHEN** the agent considers reporting `blocked` before three consecutive rounds or with a changed obstacle
- **THEN** the contract rejects that report and keeps the goal active

#### Scenario: Completion audit

- **WHEN** the agent considers reporting `complete`
- **THEN** the contract requires each requirement of the objective to be checked against current evidence

#### Scenario: Authorized means

- **WHEN** the obstacle is a library, sibling-repository, test, or testability change within the agent's authority
- **THEN** the contract rejects the block and directs the agent to make that change

#### Scenario: Permission already granted

- **WHEN** the runtime grants full file access or a standing grant covers the action
- **THEN** the contract rejects a permission block for that action

#### Scenario: Menu of alternatives

- **WHEN** the block reason lists a code or tool option beside a user-only option
- **THEN** the contract rejects the block as a menu and selects the authorized option

#### Scenario: User-only obstacle

- **WHEN** the next step is a restart, a credential, a product decision, a publication, or data only the user has
- **THEN** the contract permits the block and requires the exact user-only action

### Requirement: Goal round-cap discipline

The always-on working contract SHALL state that goal creation omits `max_goal_rounds` unless the
user explicitly asked for a round limit, so the deployment default governs the budget.

#### Scenario: Default budget

- **WHEN** a goal is created without a user-requested round limit
- **THEN** the contract omits `max_goal_rounds` and the deployment default applies

#### Scenario: Explicit limit

- **WHEN** the user explicitly asks for a round limit
- **THEN** the contract passes that limit

### Requirement: Goal guidance stays in the bounded contract

The goal guidance SHALL be part of the existing working-principles always-on section, not a second
section, and the contract MUST remain within its documented 1575 estimated-token budget.

#### Scenario: Single bounded section

- **WHEN** the contract is assembled and repository validation measures it
- **THEN** the goal guidance appears in the working-principles section and the measured size stays within the documented budget

### Requirement: Standing grant ledger

The always-on working contract SHALL state that a standing user grant is recorded durably in the workspace `AGENTS.md` or a machine-local grant record with its date and scope, and that the agent MUST NOT ask again for an action the grant covers. A grant SHALL cover means only and SHALL NOT authorize a new product requirement, a destructive action, a credential, or a publication unless it names it.

#### Scenario: Grant is recorded

- **WHEN** the user says not to ask for permission and to do what the goal needs
- **THEN** the agent records the dated grant and its scope in the workspace instruction file or the local grant record, then proceeds

#### Scenario: Covered action

- **WHEN** a block proposal asks for permission for an action the grant covers
- **THEN** the contract treats the action as authorized and rejects the permission block

#### Scenario: Scope limit

- **WHEN** a destructive action, credential, publication, or new product requirement is outside the grant
- **THEN** it remains a user decision

#### Scenario: Foreign or stale grant

- **WHEN** the grant belongs to another workspace, task, or an earlier scope that the user narrowed
- **THEN** the contract does not apply it

### Requirement: Means versus scope

The always-on working contract SHALL distinguish a scope change from a means. A new feature or requirement, a changed public contract, destroyed data, a changed access or credential, and a publication SHALL be user decisions. Editing another repository, adding a helper, a test harness, instrumentation, or test-only activation to achieve the requested outcome SHALL be a means that the agent performs and discloses.

#### Scenario: Sibling repository

- **WHEN** the requested outcome needs a change in a sibling repository
- **THEN** the contract treats the change as a means, performs it, and discloses it in the report

#### Scenario: Testability

- **WHEN** the requested evidence needs a test-only activation, accessibility hook, or instrumentation
- **THEN** the contract treats it as a means and prefers a test-only flag without a production behavior change

#### Scenario: Production behavior

- **WHEN** the only route changes production behavior
- **THEN** the contract treats it as a product decision

#### Scenario: New feature

- **WHEN** the proposed work adds a feature or requirement the user did not ask for
- **THEN** the contract treats it as a scope change and requires the user's decision

### Requirement: Block review guidance

The always-on working contract SHALL state that a model-proposed goal block is independently reviewed before it takes effect, that a denied block means the agent continues with the review's next action, and that an allowed block names exactly one user-only action. The contract MUST NOT present the review as a reason to ask the user for permission.

#### Scenario: Denied block

- **WHEN** the review rejects a proposed block
- **THEN** the contract directs the agent to continue with the review's next action and keep the goal active

#### Scenario: Verified block

- **WHEN** the review confirms a blocker
- **THEN** the closing message names the exact user-only action and what it unblocks

#### Scenario: No permission request

- **WHEN** the review is available
- **THEN** the contract does not turn the review into a request for the user's approval

### Requirement: Plan checkpoint guidance

The always-on working contract SHALL state that a request which touches more than one file, or whose cause is not yet known, gets a written plan and the user's nod before the first edit, and that a one-line fix needs none. It MUST NOT claim a command or mode the Harness does not provide, and the clause MUST keep the contract within its documented budget.

#### Scenario: Multi-file request

- **WHEN** the assembled contract is read before a request that spans several files
- **THEN** it directs the agent to write the plan and wait for approval before editing

#### Scenario: One-line fix

- **WHEN** the request is a single localized fix
- **THEN** the contract does not require a plan

#### Scenario: Plan mode belongs to the user

- **WHEN** the user has plan mode enabled
- **THEN** the contract directs the agent not to edit while it is active and names no way to enter or leave it

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1,575 estimated-token budget

### Requirement: Second-mistake rule

The `verify-change` skill SHALL state that a correction needed twice is a durable gap and MUST direct the agent to propose the durable fix — an edit to the workspace instruction file or a hook — naming which one, instead of promising more care.

#### Scenario: Repeated correction

- **WHEN** the agent notices that the same correction was applied twice in a session
- **THEN** the skill directs it to propose the instruction-file edit or the hook and name the choice

#### Scenario: A single correction

- **WHEN** a correction happened once
- **THEN** the skill does not require a durable change

### Requirement: Workspace instruction budget

The repository's workspace instruction file SHALL NOT exceed a documented budget of 16,000 bytes, roughly 4,000 estimated tokens at the repository's bytes-per-four convention, and `validate:repo` MUST fail above that budget, reporting the owning file and the measured size. The `instruction-budget` skill SHALL report a workspace instruction file against the same budget and MUST propose moving detail out instead of deleting it.

#### Scenario: Within budget

- **WHEN** `validate:repo` runs with the workspace instruction file at or below the budget
- **THEN** the check passes and the documentation states the budget and the measured size

#### Scenario: Over budget

- **WHEN** the workspace instruction file grows past the budget
- **THEN** `validate:repo` fails and names the file and the measured size

#### Scenario: Audit reports duplication

- **WHEN** the `instruction-budget` skill is invoked for a workspace instruction file
- **THEN** it reports the measured size against the budget and lists the lines that duplicate the repository, its documentation, or its architecture

#### Scenario: Audit moves instead of deleting

- **WHEN** the audit proposes removing a line that carries a fact found nowhere else
- **THEN** it proposes the destination that will hold the fact and moves it there

#### Scenario: Catalog entry only

- **WHEN** the session starts without invoking `instruction-budget`
- **THEN** the catalog advertises its description and its body is absent from the assembled prompt

### Requirement: Interface design skill

The guidance bundle SHALL ship an on-demand `interface-design` skill in the skill catalog, with a
description that names the trigger and the covered surfaces, and the full body MUST stay out of the
assembled prompt until the skill is invoked.

#### Scenario: Catalog entry only

- **WHEN** a session starts and the skill is not invoked
- **THEN** the catalog advertises its name and description and the body is absent from the prompt

#### Scenario: Explicit invocation

- **WHEN** the model or the user invokes `interface-design`
- **THEN** the body is rendered as skill content for that session

#### Scenario: Description matches the asset

- **WHEN** the provider lists the skill
- **THEN** its catalog description is identical to the asset's frontmatter description

#### Scenario: Offline load

- **WHEN** the machine has no network access after installation
- **THEN** the skill lists and loads from the installed package

### Requirement: Interface design content contract

The skill body SHALL state the first-time test (what this is, the one next action, what will happen,
what happened, how to recover) and SHALL apply one cost model — recall, decision, prediction,
interpretation, recovery — to client UI, CLI or installer, API or signature, code, and skill or tool
definitions. It SHALL give each surface concrete rules, red flags, and the repository patterns to
reuse.

#### Scenario: First-time test present

- **WHEN** the body is read
- **THEN** it asks what the interface is, the one next action, what will happen, what happened, and how to recover

#### Scenario: Cross-surface coverage

- **WHEN** the body is read
- **THEN** it contains a rule or check for every covered surface and does not stop at visual design

#### Scenario: Repository anchors

- **WHEN** the skill is used inside this repository
- **THEN** it points to the client primitives and tokens, the installer contract, and the skill packaging rules instead of inventing a new design system

### Requirement: Interface design review output

The skill SHALL end with a review output that rates severity and Thinking Cost and gives a one-line
problem, impact, fix, and location for each finding.

#### Scenario: Actionable review

- **WHEN** the skill is used to review an interface
- **THEN** the result rates severity and Thinking Cost and names a concrete fix and location for each finding

### Requirement: Interface design skill boundaries

The change MUST NOT add or alter an always-on contribution, so the bundle keeps exactly one
always-on section within its documented budget. Detailed references SHALL load only when read. The
skill SHALL record its sources and what was removed or rewritten, and MUST NOT present adapted text
as verbatim upstream content or carry a provenance pin.

#### Scenario: One always-on section

- **WHEN** the bundle is assembled
- **THEN** it registers one always-on section and the interface design skill contributes none

#### Scenario: Budget unchanged

- **WHEN** the always-on contract is measured
- **THEN** it stays within the documented estimated-token and byte limits

#### Scenario: References on demand

- **WHEN** the skill body is loaded
- **THEN** its reference files are not loaded until the model reads them

#### Scenario: Recorded adaptation

- **WHEN** a reader follows the skill to its source record
- **THEN** it names the sources and the removed or rewritten parts, and the skill is not described as pinned upstream content

### Requirement: Goal as the work unit

The always-on working contract SHALL state that a multi-step task runs under an active goal: the
agent creates a goal before the first step and treats each pause as a goal round. A substantial turn
that records a `continue` checkpoint or reaches the configured work threshold with writes under two
groups plus a `continue` checkpoint or an open todo SHALL be adopted by the supervisor only when the
turn was not aborted, not a done or one-line fix, and no withholding is current. A worker start alone
MUST NOT qualify. A single-turn, one-line, or purely informational request MUST NOT create a goal. The
clause MUST stay in the existing section and within the 1500 estimated-token budget.

#### Scenario: Multi-step task

- **WHEN** a request needs more than one working turn
- **THEN** the contract directs the agent to create a goal before the first step

#### Scenario: Adoption covers an omitted goal

- **WHEN** an eligible substantial turn records a continue checkpoint and the agent created no goal
- **THEN** the supervisor adopts the goal and the contract does not require a restart of the work

#### Scenario: Stopped or finished work is not adopted

- **WHEN** the user aborts the turn or the turn records a done checkpoint or completes a one-line fix
- **THEN** no goal is adopted and the contract does not reopen the work

#### Scenario: Single-turn request

- **WHEN** the request is a one-line fix or an informational answer
- **THEN** the contract does not require a goal

#### Scenario: Pause is a goal round

- **WHEN** a goal round ends
- **THEN** the contract treats the pause as a goal round rather than a silent stop

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1500 estimated-token budget

### Requirement: Work checkpoint guidance

The always-on working contract SHALL state that a substantial pause and each step interval end with a
`work_checkpoint` call carrying the lane plan, the current bottleneck, and the action that removes it.
It SHALL state that at most one runnable lane is owned by the lead, every other independent lane starts
a tagged worker carrying exactly one `lane-tag: <change>#<n>` for a plan-bound lane or one
`checkpoint-lane: <checkpointId>/<laneId>` for an ad-hoc lane without a heading in its name or
description, a `mode: write` lane (including a new file) runs in its own worktree, a `mode: read` lane
may share the lead's root, and the last serial heading with a shared `resource:` is the plan tail. The clause MUST
stay in the existing section and within the 1575 estimated-token budget.

#### Scenario: Pause checkpoint

- **WHEN** the assembled contract is read before a substantial pause
- **THEN** it directs a checkpoint call with the lane plan, the verified work, the bottleneck, and
  its remedy

#### Scenario: Parallel lane

- **WHEN** the lane plan computes independent lanes
- **THEN** the contract directs one tagged worker per non-lead lane before closing and keeps
  integration in the main agent

#### Scenario: Serial reason

- **WHEN** the remaining work is serial because the stand, the build, or the commit is shared
- **THEN** the contract directs the plan's last serial heading to name the shared `resource:` entry,
  not a single owner or a prose reason

#### Scenario: Code lane worktree

- **WHEN** a non-lead lane is `mode: write` or creates a new file
- **THEN** the contract directs its worker to a worktree checkout outside the lead's tree, while a
  `mode: read` lane may share

#### Scenario: No second section

- **WHEN** the contract is assembled
- **THEN** the guidance is part of the existing working-principles section, not a second always-on
  section

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1575 estimated-token budget

### Requirement: Plan work streams

The always-on working contract SHALL state that a multi-file or multi-step task names its independent
lanes with owners and scopes in the plan before the first edit, and refreshes that plan at each work
checkpoint. It SHALL direct one tagged worker per independent non-lead lane, reserve at most one lane
for the lead, name a shared `resource:` tail when the stand, build, or commit serializes the end, and
use a worktree for every `mode: write` lane while a `mode: read` lane may share. A single localized fix
MUST NOT require this, and the clause MUST keep the contract within its documented 1575 estimated-token
budget.

#### Scenario: Independent streams in the plan

- **WHEN** a multi-file task has independent work streams
- **THEN** the contract directs the plan to name each lane, its owner, and its owned files, and to
  start one tagged worker per independent non-lead lane

#### Scenario: One lead lane

- **WHEN** the plan reserves the lead for integration
- **THEN** the contract limits the lead to one runnable lane and assigns the other lanes to workers

#### Scenario: Serial reason

- **WHEN** the planned work has no independent streams because a shared resource serializes it
- **THEN** the contract directs one shared `resource:` tail instead of a worker for that group

#### Scenario: Plan refreshed at a checkpoint

- **WHEN** the work reaches a substantial pause or a step interval
- **THEN** the contract directs the checkpoint to refresh the lane plan rather than restate it

#### Scenario: One-line fix

- **WHEN** the task is a single localized fix
- **THEN** the contract does not require a plan or work streams

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1575 estimated-token budget

### Requirement: Bottleneck reflection guidance

The always-on working contract SHALL state that the checkpoint names the current bottleneck and that
its remedy must be executed before the turn closes, and that a bottleneck surviving a second
checkpoint requires a route change: a new owner, a changed blocking lane, or a user decision. It
MUST keep the contract within its documented 1575 estimated-token budget.

#### Scenario: Bottleneck named

- **WHEN** the contract is read before a checkpoint
- **THEN** it directs naming the current bottleneck, its owner, and the blocking lanes

#### Scenario: Remedy executed

- **WHEN** the checkpoint names a remedy
- **THEN** the contract directs executing it before the turn closes and states that the plugin checks
  for it

#### Scenario: Aged bottleneck

- **WHEN** the same bottleneck survives a second checkpoint
- **THEN** the contract directs a route change rather than another wait

#### Scenario: Interval request

- **WHEN** the plugin requests a checkpoint at the configured step interval
- **THEN** the contract states that the request applies to a substantial pause and to the interval

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1575 estimated-token budget

### Requirement: Pending question policy

The always-on working contract SHALL state that a goal-round question with a default marks the
declared default and a reversibility statement, and that a timed `ask_user_question` result of
`pending` authorizes that declared default only for a reversible **operational** choice: the agent
continues, records the assumption with the question's `askCallId` and declared default in its next
checkpoint, and does not ask the same decision again; a late answer supersedes the assumption. A
question without a reversible default MUST use `timeout: -1` and block. Scope, product, new-feature,
publication, credential, physical, and destructive choices never take a default. The effective
`defaultOnPending` policy SHALL be visible to the agent before the call.

#### Scenario: Reversible operational pending keeps the work moving

- **WHEN** a timed question with a reversible operational default returns `pending` and independent work remains
- **THEN** the agent continues independent work until the authenticated assumption checkpoint succeeds; it does not use the default before that and does not re-ask

#### Scenario: Reversible operational choice takes the recommendation

- **WHEN** a pending question declared a reversible operational default such as an equivalent tool, order, or retry timing
- **THEN** the agent records the authenticated assumption before acting on the default and may do independent work while the question remains pending

#### Scenario: Grant-covered fixture takes the recommendation under reversible

- **WHEN** the policy is `reversible` and a pending question declared a `resource: granted` reversible restore-after fixture on a grant-covered resource
- **THEN** the host records the default and the agent continues the work

#### Scenario: No host confirmation withholds

- **WHEN** the question is on a direct-user turn, a turn without an active goal, or the assumption
  record write failed
- **THEN** the agent continues independent work but does not take the default for dependent work

#### Scenario: Scope decision stays open after pending

- **WHEN** a pending question changes scope, product behavior, or adds a feature outside the request
- **THEN** the agent leaves the dependent action unauthorized and the question stays answerable

#### Scenario: Destructive or credential choice stays open

- **WHEN** the question asks for a destructive action, a credential, a physical intervention, or a publication
- **THEN** the agent uses `timeout: -1`, waits, and leaves the action unauthorized until the answer

#### Scenario: No-default question does not use the timed path

- **WHEN** a question has no reversible default
- **THEN** the agent asks with `timeout: -1` and the turn blocks instead of returning `pending`

#### Scenario: Duplicate ask is refused

- **WHEN** the same decision was asked before and its outcome is assumed or pending
- **THEN** the agent does not ask it again and uses the recorded outcome

#### Scenario: Multi-question ask takes no default

- **WHEN** the agent wants to ask a reversible question together with a user-only question
- **THEN** it asks them as separate calls and the reversible one is the only one that can take a default

#### Scenario: Late answer supersedes the assumption

- **WHEN** the user answers a pending question after its default was assumed, including custom text or a multi-selection
- **THEN** the next checkpoint records the actual answer form and it overrides the assumption

#### Scenario: Contradictory answer changes the next route

- **WHEN** the late answer selects a different option and the reversible work already restored itself
- **THEN** the next round performs the selected route as a new action and records the correction

#### Scenario: Policy is visible before the call

- **WHEN** `defaultOnPending` is disabled
- **THEN** the contract and the prompt variable direct the agent to ask with `timeout: -1` and withhold the dependent work

#### Scenario: Indefinite wait is chosen before the call

- **WHEN** the agent knows before asking that the decision has no reversible default and no independent work can proceed
- **THEN** it asks with `timeout: -1` and waits for the answer or cancellation

### Requirement: A question never ends a turn

The always-on working contract SHALL state that a question is not a way to end a turn and that the agent never asks whether to continue. The policy MUST remain in the existing working-principles section and within its documented 1 575 estimated-token budget.

#### Scenario: Continue-or-pause question is refused by the contract

- **WHEN** the agent considers asking the user whether to continue or pause
- **THEN** the contract directs it to continue, because a question is for a decision it cannot take

#### Scenario: Policy stays in the bounded contract

- **WHEN** the assembled always-on contract is measured
- **THEN** the pending policy is part of the working-principles section and the section stays within 1 575 estimated tokens

### Requirement: Configurable question wait

The setup SHALL ship a Host bundle that makes the question foreground wait configurable through a
watched profile settings file: `timed` (default on) and `timeout` in seconds (default 300). The
watched file SHALL keep the name `.dsh-setup-question-timeout.json` after the identity change, so an
installation upgraded from the legacy identity keeps the owner's values and the records that
authorize rewriting derived presets; the filename is persisted-state compatibility, not a package
identity. On activation and on every save of that file it SHALL derive the `tool-ask-user` row from
the installed declaration, never from its own persisted row, and SHALL leave a preset with a
different profile override untouched. A saved value SHALL apply to the next session without a
restart.

#### Scenario: Fresh installation

- **WHEN** the setup is installed in a profile and no configuration overrides the bundle
- **THEN** every preset declaration that ships a `tool-ask-user` row composes the timed tool with a 300-second wait, and the watched settings file carries `timed: true`

#### Scenario: Changed wait

- **WHEN** the owner changes `timeout` or sets `timed: false` in the watched settings file
- **THEN** the bundle re-commits the derived row and the next session uses the new value, without a Harness restart

#### Scenario: Timed off

- **WHEN** `timed` is false
- **THEN** the shipped row is restored and a new session blocks on the question as before

#### Scenario: Upgrade keeps the watched file

- **WHEN** a legacy 1.x profile with a custom `timeout` and already-managed preset records is upgraded to the new setup
- **THEN** the same settings file is read, no default file is created, and an already-managed preset override is still recognized as owned

#### Scenario: Later edit still applies

- **WHEN** the owner changes the timeout after the upgrade
- **THEN** the derived row re-commits and the next session uses the new value without a Harness restart

### Requirement: Configuration over hard-coded knobs

The always-on working contract SHALL state that a decision with real operational knobs — how long to
wait, how often to retry, which limit applies — is exposed as a configuration value with a documented
default instead of a hard-coded constant, while unrelated behavior is not made configurable.

#### Scenario: A real knob is exposed

- **WHEN** the agent implements a wait, retry, or limit whose value an operator could reasonably change
- **THEN** the contract directs it to expose that value as configuration with a default, not as a constant

#### Scenario: No knob inflation

- **WHEN** the value has no operational reason to change
- **THEN** the contract does not require a configuration option for it

#### Scenario: Rule stays bounded

- **WHEN** the assembled working contract is measured
- **THEN** the configurability rule is part of the existing section and the section stays within 1 575 estimated tokens

### Requirement: Verification cost per round

The always-on working contract SHALL direct a narrow check for each intermediate commit and lane
handoff, and one full repository gate per integration batch on its pinned revision. A check SHALL
cover the revision to which its result is attributed. A longer check SHALL be launched once and
observed on the same handle; that handle SHALL belong to the session that launched the job, and
another session MUST NOT be required to obtain or reuse it. A recorded verification outcome SHALL
name the pinned commit, the command, and its result. A configured verification command SHALL take
precedence over this cadence.

#### Scenario: Narrow check per intermediate commit

- **WHEN** a turn commits an intermediate fix inside one lane
- **THEN** the contract directs the check for that lane's touched paths

#### Scenario: Handoff gate matches the handoff

- **WHEN** a shared-code or plugin-only lane is handed to review or integration
- **THEN** the contract directs the scoped check for the touched paths and affected callers on the handoff revision
- **AND** passing scoped evidence for that revision satisfies the handoff

#### Scenario: The gate covers its revision

- **WHEN** code or a shipped asset changes after its applicable check passed
- **THEN** the next lane handoff needs current scoped evidence and the changed integrated revision needs a full batch gate
- **AND** a verdict-only round reuses the result for the revision already checked and runs nothing

#### Scenario: Configured command wins

- **WHEN** a profile requires a specific verification command to complete in the foreground after a code write
- **THEN** the contract directs that command as written and does not substitute a narrow check or a background run for it

#### Scenario: Long check is launched once

- **WHEN** a check is expected to outlast the interactive tool timeout
- **THEN** the contract directs launching it once as a background job and observing that job handle, not a blocking call that times out and is then relaunched

#### Scenario: Background check still running

- **WHEN** the awaited check has not finished at an observation timeout
- **THEN** the contract allows another observation of the same handle and MUST NOT direct a second launch of that check

#### Scenario: A timed-out check is not a failure

- **WHEN** a blocking check reaches the tool timeout and moves to a background job
- **THEN** the contract treats the move as an in-progress check rather than a failed verification

#### Scenario: A configured command moves to the background

- **WHEN** a configured verification command starts in the foreground and the executor moves it to a background job at the tool timeout
- **THEN** the agent observes that job to completion, keeps the gate unsatisfied by the background result, and allows one foreground retry with a sufficient timeout, or reports the gate unmet when no foreground run can complete

#### Scenario: One full gate covers the integration batch

- **WHEN** the integrator closes a batch after one or more changes have merged to `main`
- **THEN** one local `pnpm check` runs on the pinned combined commit and its result names that commit
- **AND** the batch includes every merge through that commit, including merges made by another session

#### Scenario: A merge lands during a batch gate

- **WHEN** another session advances `main` after the batch commit was pinned
- **THEN** the existing run finishes against the pinned commit and the later merge awaits the next batch gate
- **AND** only the session that launched the existing job observes or reuses its handle

#### Scenario: A second session has no job handle

- **WHEN** a session other than the one that launched the batch gate checks the same pinned commit without a recorded outcome naming the commit, command, and result
- **THEN** it cannot obtain or reuse the running job handle and does not treat the batch as verified
- **AND** it relies on the recorded outcome or leaves the batch unverified until the owning session reports it

#### Scenario: The batch gate fails

- **WHEN** the full gate fails on the pinned combined revision
- **THEN** the batch remains unverified and release is blocked
- **AND** the integrator reports the failing step, uses scoped checks to isolate the cause, and obtains a full pass on the corrected combined revision

#### Scenario: Release validation supplies the full gate

- **WHEN** an authorized release closes the batch and `pnpm validate` runs on the prepared release tree
- **THEN** its included `pnpm check` supplies the full gate for that tree without a separate invocation
- **AND** the remaining release checks still apply

### Requirement: Effective default policy in the prompt

The setup SHALL render the effective `defaultOnPending` value into the always-on working contract
through the prompt registration, including when goal-continuity is absent, and the rendered section
MUST stay within the 1500 estimated-token budget. With the policy disabled, the contract SHALL direct
the agent to use `timeout: -1` and withhold dependent work.

#### Scenario: Policy enabled is rendered

- **WHEN** the profile enables `defaultOnPending` and the question review and checkpoint tool are available
- **THEN** the assembled contract names the enabled policy before the agent asks

#### Scenario: Prerequisites disabled render false

- **WHEN** `defaultOnPending` is configured true but the question review or checkpoint tool is disabled or absent
- **THEN** the assembled contract names the effective disabled policy and the `timeout: -1` route

#### Scenario: Policy disabled is rendered

- **WHEN** the profile disables `defaultOnPending`
- **THEN** the assembled contract names the disabled policy and the `timeout: -1` route

#### Scenario: Goal continuity is absent

- **WHEN** goal-continuity is not installed
- **THEN** the working-principles section still renders the policy without the plugin

#### Scenario: Budget preserved

- **WHEN** the rendered section is measured
- **THEN** it stays within the documented 1500 estimated-token budget

### Requirement: Change-delegation section

The OpenSpec guidance bundle SHALL register a literal always-on section named
`dsh-studio:change-delegation` that applies only to OpenSpec change work and not to implementing a
change's tasks. The section SHALL name how a user suspends it for the session, and the row's
`alwaysOn: false` switch MUST remove only this section while the six packaged skills remain
available.

#### Scenario: Fresh session

- **WHEN** a session starts in a profile where the OpenSpec row is active with default configuration
- **THEN** the assembled prompt contains the change-delegation section and the catalog still lists
  the six packaged skills

#### Scenario: Row switch

- **WHEN** the profile patch sets `alwaysOn: false` on the OpenSpec row
- **THEN** the prompt omits only the change-delegation section and the six skills remain cataloged
  and loadable

#### Scenario: Suspension

- **WHEN** the user says "stop change delegation" or "normal mode"
- **THEN** the section states that the rule is suspended for the rest of the session and names no
  command the Harness does not provide

### Requirement: Credential redaction

The section SHALL direct the lead to replace credentials, tokens, keys, and secret values in the
user's request and the gathered facts with a synthetic marker before starting `subagent_codex`, and
to tell the user which value was redacted. The request SHALL be otherwise verbatim.

#### Scenario: Request carries a token

- **WHEN** the user's request or the gathered facts contain a credential or a secret value
- **THEN** the child prompt carries a synthetic marker in its place and the lead names the redacted
  value to the user

### Requirement: Change-delegation prompt contract

The section SHALL direct the lead to gather facts and start `subagent_codex` with four parts: the
user's request in its own language (verbatim after credential redaction), a facts-only context pack,
the exact deliverable, and the Codex read-only boundary. For research the deliverable is the answer
in chat; for an agreed create or update it is the artifact text with its OpenSpec path and format.

#### Scenario: Research

- **WHEN** the user asks only for change research
- **THEN** the deliverable is a chat answer and no file path is required

#### Scenario: Artifact authoring

- **WHEN** the user agrees to create or update a change artifact
- **THEN** the deliverable is the artifact text with its OpenSpec path and format

### Requirement: Facts-only authorship

The section SHALL forbid the lead from adding its own analysis, recommendations, or design
preferences to the delegation or the returned text, and SHALL direct the lead to write that text
verbatim, fixing only paths or formatting that strict validation rejects.

#### Scenario: Artifact writing

- **WHEN** the Codex child returns change artifact text
- **THEN** the lead writes that text to the change files verbatim and adds no idea of its own

### Requirement: Delegation fallback

The section SHALL direct the lead to do the stage itself when the Codex child fails, is not signed
in, names an unknown model, hits a limit or timeout, or returns no usable answer, and to state the
fallback in one line. In the fallback the lead MAY analyze and propose a design that preserves the
user's stated requirements and the gathered facts, and MUST NOT attribute that work to Codex.

#### Scenario: Codex unavailable

- **WHEN** the child fails, is not signed in, names an unknown model, hits a limit or timeout, or
  returns no usable answer
- **THEN** the lead does the stage itself, states the fallback, and may propose a design that
  preserves the stated requirements and facts

#### Scenario: Codex unavailable before architecture

- **WHEN** no Codex answer exists before the design decision
- **THEN** the fallback design keeps the user's stated requirements and facts and the lead names the
  fallback

### Requirement: External review boundary

The section SHALL route every change review through the workflows engine and SHALL forbid the lead
from self-reviewing or writing a PASS. A retryable reviewer failure SHALL use the configured
reviewer fallback; a terminal ERROR, such as invalid output, SHALL leave the change unapproved, be
reported, and not be retried on the fallback. An unavailable reviewer chain SHALL stop the work with
a report instead of a self-approval.

#### Scenario: Review

- **WHEN** a change reaches review
- **THEN** the lead starts or resumes the workflows review and writes no verdict itself

#### Scenario: Retryable failure

- **WHEN** the reviewer fails with a retryable error
- **THEN** the workflows engine hands the round to the configured fallback reviewer

#### Scenario: Terminal error

- **WHEN** the reviewer returns a terminal ERROR or invalid output
- **THEN** the change stays unapproved, the failure is reported, and no fallback or self-approval
  writes a PASS

### Requirement: Change-delegation model stays configuration

The section SHALL NOT name a model. It SHALL say that the model is the one configured for the native
Codex route, so changing the native `subagent-codex` row or Codex settings does not edit the rule.

#### Scenario: Model swap

- **WHEN** the native Codex model changes in the `subagent-codex` row configuration or native Codex settings
- **THEN** the rule text is unchanged and the next delegation uses the new model

### Requirement: Always-on batch review dispatch

The existing `dsh-studio:working-principles` system-prompt section SHALL direct the agent
to issue one `workflows(action: "start", all: true)` call per wave of review units due for
the calling session in its workspace.

The instruction MUST be available with the default installed setup without loading a skill,
starting a workflow, or adding project-local instructions. The contribution SHALL retain
its existing opt-out and suspension behavior and its 1,575 estimated-token budget.

#### Scenario: An unrelated project receives both tactics

- **WHEN** a session starts with the default installed setup in a project without repository-specific review guidance and with no active workflow runs
- **THEN** the assembled working contract contains the batch invocation and the instruction to start a lane's task or section review in its own worktree before merge
- **AND** neither instruction requires a skill invocation

#### Scenario: Several units are due together

- **WHEN** the calling session has several review units due in the same workspace
- **THEN** the contract directs one `workflows(action: "start", all: true)` call for that wave
- **AND** it does not direct a sequence of individually awaited starts

#### Scenario: The working contract is disabled

- **WHEN** the working-principles row has `alwaysOn: false`
- **THEN** the working contract contributes neither instruction to the assembled prompt
- **AND** its on-demand skills remain available under the existing rules

#### Scenario: The registered contribution stays bounded

- **WHEN** the registered section is rendered with the operational, reversible, or disabled assumption policy
- **THEN** each rendering including its footer occupies at most 6,300 UTF-8 bytes
- **AND** the dispatch guidance adds no separate always-on section

### Requirement: Always-on lane worktree review

The same `dsh-studio:working-principles` section SHALL direct the agent to start a lane's
task or section review from that lane's own worktree before merging the lane.

The instruction MUST reach a session with the default installed setup without loading a
skill or adding project-local instructions.

#### Scenario: A lane has its own checkout

- **WHEN** a lane's task or section becomes eligible for review while its changes remain in its own worktree
- **THEN** the contract directs the review start from that worktree before integration
- **AND** it does not wait for the lane to be merged into the integration checkout

### Requirement: Laser focus

The existing always-on working contract SHALL direct the agent to select the smallest set of
authorized changes that uses available capacity, keep that selected set stable through delivery,
and release verified results when authorized. It MUST NOT impose a fixed single-change limit,
rotate unfinished changes merely to occupy capacity, or relax owner priorities, review
obligations, gates, publication authorization, or the prompt budget.

#### Scenario: Capacity supports several changes

- **WHEN** ten authorized changes are ready and available capacity productively supports four changes in parallel
- **THEN** the guidance favors selecting four changes and keeping those same four in focus through delivery
- **AND** the remaining changes stay outside the selected set and may receive temporary assignments when spare capacity cannot help the selected set

#### Scenario: One change saturates capacity

- **WHEN** two authorized changes are ready, the first already has enough independent ready tasks to use all available capacity, and no other capacity is free
- **THEN** the guidance favors selecting only the first change
- **AND** does not add the second change merely to match the number of available executors

#### Scenario: Checkpoint reassessment

- **WHEN** a checkpoint reassesses independent lanes and bottlenecks
- **THEN** the guidance favors improving execution within the selected set
- **AND** reassessment alone does not justify rotating unfinished changes

#### Scenario: A selected change reaches delivery

- **WHEN** one selected change is independently ready for delivery
- **THEN** the guidance favors prompt release when authorized
- **AND** available capacity is redirected toward the remaining selected changes

#### Scenario: An external dependency blocks one change

- **WHEN** a selected change is externally blocked and other selected changes can advance
- **THEN** the guidance favors advancing those other selected changes

#### Scenario: The entire selected set is blocked

- **WHEN** a verified external dependency prevents all authorized progress across the selected set
- **THEN** the guidance permits temporary work on another authorized item
- **AND** preserves verified progress and outstanding obligations
- **AND** directs a return when the selected work can resume

#### Scenario: Reviews are already due

- **WHEN** review obligations exist inside or outside the selected set
- **THEN** existing dispatch and coverage rules remain in force
- **AND** valid reviews are never cancelled merely to rearrange priorities

#### Scenario: Publication requires authorization

- **WHEN** a selected change passes its required delivery gates
- **THEN** the guidance favors prompt release when authorized
- **AND** grants no publication permission by itself

### Requirement: Productive use of available capacity

The always-on working contract SHALL direct productive use of all available compatible capacity,
prioritizing the selected changes. If a resource cannot advance them, assign it temporarily to
ready, authorized work and return it at the first safe handoff when they can use it again. Preserve
owner authority, reservations, review obligations, verification boundaries, gates, publication
authorization and the prompt budget; never require artificial work, duplicate checks or review
cancellation.

#### Scenario: Partial capacity is available

- **WHEN** the selected changes can use five of eight available workers and three compatible authorized tasks are ready elsewhere
- **THEN** the guidance directs all five workers toward the selected set
- **AND** directs the remaining three toward useful temporary work
- **AND** preserves the selected changes

#### Scenario: A long check is running

- **WHEN** a long verification job is running and independent compatible work remains ready
- **THEN** the guidance directs that work to continue alongside the job
- **AND** preserves the pinned revision and original job handle

#### Scenario: Selected work becomes runnable again

- **WHEN** temporary work occupies a resource that can now advance the selected set
- **THEN** the guidance directs its return at the first safe handoff, not while it is busy with an active review
- **AND** preserves temporary progress and outstanding obligations

#### Scenario: Additional capacity becomes available repeatedly

- **WHEN** temporary work remains unfinished and spare capacity returns
- **THEN** the guidance favors resuming compatible existing work before starting another unrelated change

#### Scenario: No useful compatible work exists

- **WHEN** a resource has no ready, authorized and compatible assignment
- **THEN** the guidance permits the resource to remain idle
- **AND** does not direct speculative work or repeated checks

#### Scenario: A resource is reserved or incompatible

- **WHEN** reassignment would consume required review headroom, invalidate verification evidence or conflict with a running operation
- **THEN** the guidance preserves the reservation or exclusion

#### Scenario: An active review holds capacity

- **WHEN** the selected set could use capacity occupied by a valid review
- **THEN** the guidance preserves the review and does not interrupt it
- **AND** directs return of that capacity at the first safe handoff after the review finishes

### Requirement: Avoidable idle time

The working-principles guidance SHALL identify avoidable idle time as an anti-pattern whenever an
available resource can safely advance ready, authorized work. It SHALL apply restrictions only to
the affected resources and activities; waiting for one operation MUST NOT justify leaving other
compatible capacity unused. Preserve reservations, ownership, review obligations, verification
boundaries, gates and publication authorization; never require artificial work or duplicate
checks.

#### Scenario: Avoidable idle capacity

- **WHEN** an available resource can advance ready, authorized and compatible work
- **THEN** the guidance directs its productive assignment
- **AND** identifies leaving it idle as an anti-pattern

#### Scenario: A restriction affects only part of the work

- **WHEN** a dependency, pending operation or resource restriction prevents some activities while others remain compatible
- **THEN** the guidance preserves the restriction
- **AND** directs available capacity toward unaffected work

#### Scenario: No productive assignment exists

- **WHEN** all remaining work is blocked, incompatible, unauthorized or already adequately staffed
- **THEN** the guidance permits unused capacity
- **AND** requires reassessment when conditions change
- **AND** requires no artificial work or duplicate execution
