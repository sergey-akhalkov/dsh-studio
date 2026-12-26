# openspec-skills Specification

## Purpose
Defines how the setup delivers the upstream OpenSpec core skills to every session of a profile from
one pinned bundle, with the OpenSpec CLI as a documented machine prerequisite and specs kept in each
workspace's own `openspec/` root.

## Requirements

### Requirement: Profile-global core skill set

The bundle SHALL register the six OpenSpec core skills (explore, propose, apply-change, update-change,
sync-specs, archive-change) in the profile's global skill layer as on-demand catalog entries. It MUST
NOT write skill files into the workspace, the Harness home, or a user skill root, and installing it
MUST expose the same six skills in every session of that profile.

#### Scenario: Installation through the native bundle mechanism

- **WHEN** a user installs the plugin through the market, a commit-pinned git specification, or the setup bundle
- **THEN** the running profile's skill catalog lists the six core skills

#### Scenario: No manual file placement

- **WHEN** a user installs only through the native bundle mechanism
- **THEN** the plugin writes no files into the workspace, the Harness home, or any user skill root

#### Scenario: Catalog entry only

- **WHEN** a session starts and a packaged skill is not invoked
- **THEN** the catalog advertises its description and the full skill body is absent from the assembled prompt

#### Scenario: Row removal

- **WHEN** the profile patch disables the plugin's row or the bundle is uninstalled
- **THEN** none of the six packaged skills is present in the catalog

### Requirement: Local skill precedence

A project or user skill with the same name SHALL take precedence over the packaged definition, so a
workspace that already generated OpenSpec skills keeps its local copy without uninstalling the bundle.

#### Scenario: Local copy wins

- **WHEN** `<project>/.dsh/skills/openspec-explore/SKILL.md` exists and the packaged skill has the same name
- **THEN** the catalog resolves the local definition and loading the skill returns the local body

#### Scenario: Other packaged names unaffected

- **WHEN** one name is overridden locally
- **THEN** the other five packaged skills remain cataloged and loadable

### Requirement: Immutable OpenSpec release pin

The packaged files MUST come from one OpenSpec release recorded in a committed provenance lock:
repository, version, tag, 40-hex-digit commit, npm tarball integrity, generator command, and generator
profile. The bundle MUST NOT fetch, generate, or update skill content at installation or at runtime.

#### Scenario: Pin record

- **WHEN** the repository is inspected
- **THEN** the lock names the upstream release, the generator command and profile, the six-workflow set, and a record for every packaged file

#### Scenario: Immutable identity

- **WHEN** the update step resolves a release
- **THEN** it records the registry metadata for that exact version and integrity, not a mutable branch reference

#### Scenario: No implicit fetch

- **WHEN** a session runs without the explicit update step
- **THEN** the provider reads only the committed assets and the lock and makes no request to the upstream repository

### Requirement: Reproducible generated assets

The lock SHALL record each vendored file's size and SHA-256, and refreshing the pinned version MUST
reproduce byte-identical assets and lock. Repository validation MUST verify those hashes offline and
fail on any mismatch.

#### Scenario: Offline verification

- **WHEN** repository validation runs without network access
- **THEN** every asset matches its recorded size and hash and the set contains exactly the six core skills plus the license

#### Scenario: Reproducible refresh

- **WHEN** the update step runs again for the already pinned version
- **THEN** it leaves the working tree unchanged

#### Scenario: Drift rejection

- **WHEN** a packaged file no longer matches its recorded size or hash
- **THEN** repository validation fails and names the mismatched file

### Requirement: Adapter note at the point of use

Every loaded packaged skill MUST append a DeepSeek Harness adapter note that names the pinned OpenSpec
version and license, states the `openspec` CLI prerequisite with the exact pinned global-install
command, and directs a workspace without `openspec/` to `openspec init --tools none`. The note MUST
NOT appear in the catalog description or in the idle prompt.

#### Scenario: Loaded body carries the note

- **WHEN** the model or a user loads any packaged skill
- **THEN** the content ends with the adapter note naming the version, license, install command, and `--tools none`

#### Scenario: Catalog stays clean

- **WHEN** the skill catalog is listed
- **THEN** the descriptions contain no adapter note text

### Requirement: External CLI is a prerequisite, never installed

The setup MUST NOT install, vendor, download, or add the `openspec` CLI to `PATH`, and the bundle MUST
remain loadable with the six skills cataloged when the CLI is absent. The locale description and the
installation documentation MUST name the CLI and its pinned install command as a machine prerequisite.

#### Scenario: CLI absent

- **WHEN** the Harness runs on a machine where `openspec` is not on `PATH`
- **THEN** the bundle mounts and the catalog lists the six skills

#### Scenario: No install-time action

- **WHEN** the bundle is installed
- **THEN** it executes no package script and performs no network request

#### Scenario: Prerequisite documented

- **WHEN** a user reads the market card or `docs/install.md`
- **THEN** the CLI and the pinned `npm install -g @fission-ai/openspec@<version>` command are stated

### Requirement: Project-local spec root model

The packaged presentation MUST direct users to the workspace-local `openspec/` root and, when none
exists, to create it with `openspec init --tools none`. It MUST NOT recommend stores, `defaultStore`,
`--store`, or `--tools dsh`, and the bundle MUST NOT create or modify an `openspec/` directory.

#### Scenario: Existing root

- **WHEN** a workspace already contains `openspec/` and a packaged skill runs
- **THEN** commands operate on that root and the presentation adds no store flag

#### Scenario: Fresh workspace

- **WHEN** no `openspec/` root exists and the user asks for OpenSpec work
- **THEN** the guidance is `openspec init --tools none` in the workspace root and the bundle creates no root itself

#### Scenario: No store guidance

- **WHEN** the packaged skill presentation or the plugin documentation is inspected
- **THEN** it does not recommend a store or `defaultStore`

### Requirement: Stale generated project copies

Adoption guidance MUST instruct users to delete project-local `openspec-*` skill directories under
`.dsh/skills` that `openspec init --tools dsh` created, so the packaged definitions are the only
copies. The bundle MUST NOT delete workspace files itself.

#### Scenario: Adoption guidance names the copies

- **WHEN** a workspace already contains `.dsh/skills/openspec-*` and a packaged skill is loaded or the installation documentation is read
- **THEN** the guidance names those directories and tells the user to delete them

#### Scenario: No automatic deletion

- **WHEN** the bundle mounts
- **THEN** it creates, modifies, and deletes no workspace files

#### Scenario: Packaged set after cleanup

- **WHEN** the local `openspec-*` copies are removed and the row is active
- **THEN** each of the six names resolves to the packaged definition

#### Scenario: New roots write no skills

- **WHEN** a user creates a project-local root after adopting the bundle
- **THEN** the documented command is `openspec init --tools none`, which writes no skills

### Requirement: Release-pinned update contract

Moving to a newer OpenSpec version SHALL be an explicit repository release: regenerate the six core
skills and license from the new pin, rewrite the lock, regenerate the setup bundle, and publish a new
set version. The running plugin MUST NOT replace or extend its vendored upstream content; it MAY
append its adapter note and plugin-owned guidance to a loaded skill body at runtime.

#### Scenario: New upstream version

- **WHEN** a release pins a newer OpenSpec version
- **THEN** the market lists the new plugin version alongside previously published versions and all assets come from the new pin

#### Scenario: No self-update

- **WHEN** the plugin runs
- **THEN** it never fetches or writes replacement skill content

#### Scenario: Plugin-owned runtime additions

- **WHEN** a packaged skill is loaded
- **THEN** the plugin may append its adapter note and plugin-owned guidance to the loaded body while the vendored upstream files and the lock stay unchanged

### Requirement: Task-lane guidance addendum

The bundle SHALL append plugin-owned task-lane guidance to the loaded bodies of the propose,
update-change, and apply-change skills, after the vendored body and before the adapter note. The
addendum MUST be a plugin asset outside `assets/openspec`; it MUST NOT change the vendored bytes,
the lock, the catalog descriptions, or the idle prompt, and it MUST survive the pinned update step.

#### Scenario: Loaded task skills carry the addendum

- **WHEN** the model or a user loads `openspec-propose`, `openspec-update-change`, or
  `openspec-apply-change`
- **THEN** the loaded body contains the plugin-owned task-lane guidance before the adapter note

#### Scenario: Other packaged skills stay unchanged

- **WHEN** the model or a user loads `openspec-explore`, `openspec-sync-specs`, or
  `openspec-archive-change`
- **THEN** the loaded body contains no task-lane guidance

#### Scenario: Catalog and idle prompt stay clean

- **WHEN** the skill catalog is listed or the idle prompt is assembled
- **THEN** neither contains the task-lane guidance text

#### Scenario: Guidance defines an executable lane

- **WHEN** an implementer reads the guidance
- **THEN** it defines a lane as a top-level task group with disjoint owned paths and no dependency
  on another group except the serial integration tail, requires either a lane cut with the owned
  paths named in each heading or one explicit single-lane reason about the work (shared hot file,
  generated output, or serial gate), rejects a review or archive process as a single-lane reason,
  and directs independent lanes to parallel writers in separate worktrees with a serial final lane

#### Scenario: Apply starts with a lane check

- **WHEN** the model starts applying a change whose plan has at least two independent lanes
- **THEN** the guidance directs one lane check before the first implementation task: assign each
  independent lane to a worker or record a per-lane serial decision, without a new tool or state

#### Scenario: Pinned refresh preserves the addendum

- **WHEN** the pinned update step regenerates the vendored assets and the lock
- **THEN** the task-lane guidance asset remains in the package outside the regenerated directory and
  the vendored bytes still match the lock

### Requirement: Explore handoff guidance is scoped to the loaded skill

The bundle SHALL append plugin-owned explore-handoff guidance only to the loaded `openspec-explore` body, after the vendored body and before the adapter note. Other packaged skills, catalog descriptions, and the idle prompt MUST NOT carry this guidance.

#### Scenario: Explore loads with the adapter note last

- **WHEN** the model or a user loads the packaged `openspec-explore` skill
- **THEN** the loaded text starts with the frontmatter-stripped vendored body, followed by the explore-handoff guidance, and ends with the adapter note

#### Scenario: Other skills and idle surfaces exclude the addendum

- **WHEN** another packaged skill is loaded, the skill catalog is listed, or the idle prompt is assembled
- **THEN** the resulting text contains no explore-handoff guidance

### Requirement: Pinned updates preserve the explore handoff asset

The bundle SHALL ship the guidance as `assets/guidance/explore-handoff.md`, outside `assets/openspec`, so a pinned upstream update preserves the plugin-owned asset.

#### Scenario: Refreshing the upstream pin

- **WHEN** a pinned update regenerates the vendored OpenSpec assets and lock
- **THEN** the packaged explore-handoff asset retains its contents at `assets/guidance/explore-handoff.md`

### Requirement: Delegate the first substantive explore answer

Unless the user has suspended delegation, the addendum SHALL direct the selected model to gather evidence and start `subagent_codex` for the first substantive answer, passing the user’s request verbatim in its original language subject to secret redaction, together with the evidence pack. It SHALL request a read-only chat answer in the user’s language. For this handoff it SHALL override “The Stance” and “Planning a Change” and preserve every other explore guardrail.

#### Scenario: A user asks for a preliminary solution

- **WHEN** a user asks explore how a change could work and has not suspended delegation
- **THEN** the selected model gathers evidence and sends the request and pack to Codex before offering a solution
- **AND** the deliverable is a chat answer in the user’s language, and neither model implements the change

#### Scenario: A pure fact lookup can be answered directly

- **WHEN** the user asks only for a fact that can be checked in the workspace
- **THEN** the selected model may answer directly without starting a Codex child

### Requirement: Explore evidence packs contain only sourced material

The addendum SHALL require three sections in the pack. `Facts` MUST contain one claim per line, anchored to `path:line-line`, a command with its observable output, or a quote. Each `Constraints` entry MUST name its source. `Open questions` MUST contain questions only. The pack MUST exclude analysis, recommendations, preferences, rankings, option comparisons, proposed designs, and claims that cannot be rechecked from the workspace.

#### Scenario: Evidence leaves a design choice unresolved

- **WHEN** workspace evidence establishes the current behavior and the user has left a design choice open
- **THEN** the pack records the behavior with its anchor, lists any constraints with their sources, and expresses the unresolved choice as a question without suggesting or ranking answers

### Requirement: Attribute explore answers to their author

The addendum SHALL direct the selected model to present the returned Codex answer verbatim beneath one line naming Codex. If Codex fails or returns no usable answer, the addendum itself SHALL direct the selected model to report the failure and give its own answer in the user’s language, including when `alwaysOn: false`. It MUST forbid attributing fallback work to Codex.

#### Scenario: Codex returns a usable answer

- **WHEN** the Codex child returns its final answer
- **THEN** the user sees one line naming Codex followed by the exact returned text

#### Scenario: The selected model supplies a fallback answer

- **WHEN** the child returns no usable answer
- **THEN** the selected model reports the failure, identifies the answer it gives as its own, and gives no Codex attribution

#### Scenario: Codex fails with the always-on section disabled

- **GIVEN** `alwaysOn: false` and the explore addendum is loaded
- **WHEN** the Codex child fails
- **THEN** the selected model reports the failure in one line and gives its own answer in the user’s language without attributing it to Codex

### Requirement: Continue substantive explore follow-ups with a fresh Codex call

Unless the user has suspended delegation, the addendum SHALL direct the selected model to start a fresh `subagent_codex` call with the prior answer and the new request for a substantive follow-up to a delegated answer, because the native Codex tool executes one task per call and accepts no continuation. After `stop change delegation` or `normal mode`, it SHALL direct the selected model to answer for the rest of the session without calling `subagent_codex`.

#### Scenario: The user asks Codex to revise its answer

- **WHEN** the user supplies a new constraint and asks how it changes the preliminary solution without suspending delegation
- **THEN** the selected model starts a fresh `subagent_codex` call carrying the prior answer and the new request

#### Scenario: The user suspends delegation after the first Codex answer

- **GIVEN** Codex has returned the first substantive answer
- **WHEN** the user says `stop change delegation` or `normal mode` and then asks a substantive follow-up
- **THEN** the selected model gives its own answer without starting another `subagent_codex` call

### Requirement: Redact secrets on every explore handoff message

The addendum SHALL require redaction before every `subagent_codex` call, including the initial prompt and every fresh follow-up call. The selected model MUST replace credentials, tokens, keys, and secret values with synthetic markers wherever they occur in the outgoing message and identify each redaction to the user without revealing the value.

#### Scenario: A token first appears in a follow-up

- **GIVEN** the initial handoff contained no token
- **WHEN** the user includes an API token for the first time in a substantive follow-up and delegation has not been suspended
- **THEN** the fresh `subagent_codex` call contains a synthetic marker in place of every occurrence of the token and otherwise preserves the user’s wording
- **AND** the selected model tells the user that it redacted the API token without repeating its value

### Requirement: Final implementation-conformance task in packaged guidance

The task-lane guidance appended to `openspec-propose`, `openspec-update-change`, and
`openspec-apply-change` SHALL require every change plan to end with a serial task that checks the
delivered implementation against proposal goals, design decisions, and every delta-spec
requirement and scenario, records concrete code and test/check evidence, and fixes discrepancies
before the task closes.

#### Scenario: Loaded task skills require the final task

- **WHEN** the model or a user loads `openspec-propose`, `openspec-update-change`, or
  `openspec-apply-change`
- **THEN** the loaded plugin guidance requires a final serial conformance task covering proposal
  goals, design decisions, every delta-spec requirement and scenario, code and test/check evidence,
  and repair of every discrepancy

### Requirement: Packaged conformance rule is portable

The conformance rule MUST remain in the plugin-owned task-lane guidance asset outside
`assets/openspec` and MUST NOT require a project-local `openspec/config.yaml` entry. A pinned
OpenSpec asset update MUST preserve the rule while keeping vendored bytes matched to the lock.

#### Scenario: Works without project-local config

- **WHEN** a workspace has no custom rule in `openspec/config.yaml` for implementation conformance
- **THEN** the packaged guidance still states the mandatory final task

#### Scenario: Pinned refresh preserves the rule

- **WHEN** the pinned OpenSpec update step regenerates the vendored assets and the lock
- **THEN** the task-lane guidance asset remains outside `assets/openspec`, keeps the conformance
  rule, and the vendored bytes still match the lock
