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

Each always-on contribution SHALL stay within its documented budget: working-principles contract
with footer 2,000 UTF-8 bytes and 500 estimated tokens; RTK 300; change-delegation 800 bytes and
200 tokens; answer-page 150. One estimated token is one quarter of the rendered UTF-8 byte count.
Validation or the owning plugin's test MUST fail over budget and report the owner and size.

#### Scenario: Within budget

- **WHEN** validation measures each packaged always-on contribution after rendering
- **THEN** it passes and reports each measured size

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

- **WHEN** a reader follows the guideline text to its owning source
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

### Requirement: Second-mistake rule

The `verify-change` skill SHALL state that a correction needed twice is a durable gap and MUST direct the agent to propose the durable fix — an edit to the workspace instruction file or a hook — naming which one, instead of promising more care.

#### Scenario: Repeated correction

- **WHEN** the agent notices that the same correction was applied twice in a session
- **THEN** the skill directs it to propose the instruction-file edit or the hook and name the choice

#### Scenario: A single correction

- **WHEN** a correction happened once
- **THEN** the skill does not require a durable change

### Requirement: Workspace instruction budget

The repository's workspace instruction file SHALL NOT exceed a documented budget of 16,000 bytes,
roughly 4,000 estimated tokens at the repository's bytes-per-four convention, and `validate:repo`
MUST fail above that budget, reporting the owning file and the measured size. The audit that moves
duplicated detail to its owning documentation remains an owner/repository task; the
working-principles bundle no longer ships an `instruction-budget` skill.

#### Scenario: Within budget

- **WHEN** `validate:repo` runs with the workspace instruction file at or below the budget
- **THEN** the check passes and the documentation states the budget and the measured size

#### Scenario: Over budget

- **WHEN** the workspace instruction file grows past the budget
- **THEN** `validate:repo` fails and names the file and the measured size

#### Scenario: Audit reports duplication

- **WHEN** a repository instruction audit is performed for the workspace instruction file
- **THEN** it reports the measured size against the budget and lists the lines that duplicate the repository, its documentation, or its architecture

#### Scenario: Audit moves instead of deleting

- **WHEN** the audit proposes removing a line that carries a fact found nowhere else
- **THEN** it proposes the destination that will hold the fact and moves it there

#### Scenario: Catalog entry only

- **WHEN** the working-principles plugin's skill catalog is listed
- **THEN** it contains `verify-change` and no `instruction-budget` skill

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

### Requirement: Blocker definition in the always-on contract

The fallback contract SHALL define a blocker only as a state where no authorized agent-executable path remains and the next step requires the user's direct physical action or unique user knowledge or authority. It SHALL name review findings, missing tests, FAIL, red CI, technical failures, dependencies, rate limits, owner controls, and round limits as non-blockers.

#### Scenario: Review finding is not a blocker

- **WHEN** a session loads the always-on fallback contract
- **THEN** the contract states that a review finding or missing test is work to perform, not a blocker

#### Scenario: User-only dependency is a blocker

- **WHEN** a session loads the always-on fallback contract
- **THEN** the contract limits a blocker to an exhausted agent route that needs the user's direct action or unique knowledge or authority

#### Scenario: Owner control and technical limit are not blockers

- **WHEN** a session loads the always-on fallback contract
- **THEN** the contract distinguishes an owner pause or round limit and a technical wait from a user-only blocker

### Requirement: Direct-message goal reconciliation in the contract

The fallback contract SHALL instruct an agent to preserve an existing goal for status questions and acknowledgements, edit the objective only when a direct message changes scope or constraints, mark a fully satisfied auto-created goal complete in the same turn, and not resume a validated stop without direct confirmation that its dependency is resolved.

#### Scenario: Status question preserves the goal

- **WHEN** the always-on contract is loaded and the user asks for status
- **THEN** the contract requires the agent to answer without replacing the goal objective

#### Scenario: Scope change updates the goal

- **WHEN** the user adds a constraint or changes the task in a direct message
- **THEN** the contract requires the agent to reconcile the objective while preserving the original request where it still applies

#### Scenario: Fully satisfied auto-created goal completes

- **WHEN** a direct reply fully satisfies a goal created from that message
- **THEN** the contract requires the agent to complete the goal in that turn

#### Scenario: Unresolved validated stop stays waiting

- **WHEN** the goal is `validated-stop` and a direct message does not confirm that the dependency is resolved
- **THEN** the contract requires the agent to keep the goal waiting rather than calling resume
