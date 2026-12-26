# Working principles

`@dsh-studio/plugin-working-principles` contributes the working contract this setup follows on top of
the Harness's own prompt and the packaged lazy-dev ruleset. Unlike [Ponytail](ponytail.md), the text
is not vendored from another project: it is authored and edited here, and the adaptations are recorded
instead of pinned.

## What the plugin ships

- **An always-on working contract, enabled by default.** The contract is registered as an always-on
  system-prompt section, so every session in a profile where the row is active follows it without
  invoking anything. It also states the delegation default: one agent with its skills, and a subagent
  or teammate only for independent parallel work or fresh-context verification. The section appends a
  short footer that says how to suspend it for a session and how to turn it off for good.
- **Three on-demand skills.** `working-principles` carries the reasoning behind each rule,
  `verify-change` carries the procedure for proving a change works, and `instruction-budget` audits
  a workspace instruction file against its byte budget and proposes where the detail should move.
  All three are listed in the catalog and cost nothing until invoked.

The plugin makes no network request at installation or at runtime and executes no code: it registers
one prompt section and one skill provider over the Markdown files that ship inside the package.

## Prompt cost

| Contribution                            | Size        | Cost per model step |
| --------------------------------------- | ----------- | ------------------- |
| Packaged lazy-dev full skill (Ponytail) | 3,496 bytes | ~0.9k tokens        |
| This working contract (with footer)     | 6,300 bytes | ~1.6k tokens        |
| **Both, active (this page)**            |             | **~2.5k tokens**    |

The setup also ships the [Serena code guidance](serena.md) trigger and the
[answer-page](answer-pages.md) trigger, which add about 0.2k and 0.15k tokens per step. The
[RTK token workflow](rtk.md) now compresses shell output after execution and adds no default
prompt cost; its legacy routing rule is opt-in (`alwaysOn: true`) and then adds about 0.2k. The
table above counts only the two contributions this page owns.

The contract is a hard budget, not a preference: `packages/plugin-working-principles/test/budget.test.ts`
fails when the registered section (contract plus its footer) exceeds 1,575 estimated tokens (6,300
UTF-8 bytes), where a token is estimated as one quarter of the byte count. The longest of the three
policy renderings (operational, reversible, disabled) measures 6,300 bytes, or 1,575 estimated
tokens, so the contract sits inside that ceiling. Raise the budget only as a deliberate decision,
because it is paid on every step of every session.

The three skills cost only their catalog descriptions. `working-principles` is 15,754 bytes,
`verify-change` is 5,079 bytes, and `instruction-budget` is 2,241 bytes, and all load only when
invoked.

## Laser focus

Laser focus keeps a stable set of changes in progress until delivery.
Select the smallest set of authorized changes that uses available
capacity productively.

For example, when ten changes are ready and capacity productively
supports four changes in parallel, choose four and keep working on those
same four across checkpoints, implementation, reviews and integration.
The other six remain outside the selected set and can receive temporary
assignments when the selected four cannot use all available capacity. A
single change whose ready independent tasks already saturate capacity is
the selected set on its own.

Parallelize independent work within the selected set. As individual
changes reach delivery, redirect available capacity toward completing
the remaining changes. Release independently deliverable results as
soon as their quality gates pass and publication is authorized.

### Use all available capacity

The target is zero avoidable idle time. Continuously reassess available
workers, review capacity and other execution resources. Give the selected
changes first priority whenever compatible work is ready.

Avoidable idle time is an anti-pattern regardless of its cause.
Whenever an available worker, reviewer or execution resource can safely
advance useful, authorized work, direct it to that work.

A dependency, reservation or operational restriction applies only to
the resources and activities it actually affects. Reassess the remaining
capacity independently. Waiting for one operation never justifies
leaving compatible work unattended.

For example, a running background check may prevent live review while
independent analysis or implementation remains possible. Repeatedly
waiting for its output while compatible workers remain idle violates
this principle.

If a resource cannot advance any selected change, assign it to the
smallest useful piece of other authorized work. Prefer continuing an
existing temporary assignment before opening another change. Only
expand temporary work as far as necessary to use available capacity.

A temporary assignment leaves the selected set unchanged. Return the
resource at the first safe handoff when the selected work can use it
again, never while it is busy with an active review. Preserve unfinished
work, review evidence and existing obligations.

A running check occupies the resources it actually needs. Other compatible
work should continue. Reserved capacity, conflicting operations and
resources without useful authorized work are unavailable for reassignment.

Measure success by verified delivery, time to delivery and avoidable
idle time. Activity counts alone cannot establish productive utilization.

The intended outcome is frequent, verified delivery with fewer
unfinished changes and less time spent switching between them.

## Plan before the edit

The working contract asks for a written plan and the user's nod before the first edit when a request
touches more than one file or its cause is not yet known. For a multi-file or multi-step task the
plan names its independent lanes, their owners, and scopes before the first edit and is refreshed at
each checkpoint: each independent lane gets a tagged worker; a single owner is at most one runnable
lead lane, and the serial form is a shared `resource:` group, not a serial-reason sentence. The
always-on default stays one agent;
only an independent lane gets a worker, and a fresh context verifies rather than repeats the work.
The rationale is cost: a wrong assumption caught in a paragraph costs a sentence to fix, and caught
after the edits it costs a refactor plus a re-review. A single localized fix is exempt because
reading the file _is_ the plan; demanding approval there spends the user's attention without buying
anything.

The rule deliberately names no command or mode: plan mode is the user's control, not a Harness feature
the contract can switch on, so the contract must not pretend otherwise. The clause is small (about 200
bytes) because it joins the always-on section, whose size is checked by the plugin's budget test.

## Worktree switching

The contract requires code changes to happen in a fresh sibling Git worktree entered through the
Harness `enter_worktree` tool before the first edit. The tool creates and enters a new worktree or
enters an existing handoff worktree by name, and it moves the session's working directory so tool
paths, hooks, and the Environment panel follow the checkout on every project that installs the
setup. Shell `workdir` or `git -C` changes only that command and leaves the session and panel in the
old checkout; the rationale skill explains this behavior.

## Checkpoints

The contract ends a substantial pause with a `work_checkpoint` call, and the
[goal-continuity bundle](goal-continuity.md) requests the same check at each configured step interval
(`stepInterval`, 40 steps by default). That request names the steps since the last worker start and
the groups of written paths, and adds one conditional sentence: when no worker started and two groups
were written, a worker for one of them "if they are independent", serial otherwise. The sentence is
advice, not an obligation; the close-time lane and remedy rules stay the only enforcement. Every
checkpoint carries the lane plan, the current `bottleneck` with its owner and blocking lanes, its
remedy, and the `next` action: independent lanes start a worker before the turn closes, integrated in
the main agent, and serial work is a shared `resource:` group. The remedy is executed before
the close and the plugin checks for it; a bottleneck that survives a second checkpoint needs a route
change (a new owner, a changed blocking lane, or a user decision), not another wait. A long run thus
keeps surfacing what stands between the agent and done instead of waiting for the turn to end.

## Review dispatch

The contract also fixes how due reviews start. Once per due wave, one selector-free
`workflows(action: "start", all: true)` call starts every review unit due for the calling session in
its workspace; a deliberately targeted unit or a fresh round
keeps the selector form. A lane's task or section review starts from the session rooted in that
lane's own worktree before merge, so a merge into the integration checkout cannot change the
reviewed inputs. The local run record stays in that worktree while the engine-produced
`openspec/changes/<change>/reviews/<taskId>.json` approvals commit with the lane; the combined
revision still needs its integration review.

Apply laser focus when selecting work. Use available review capacity for eligible work within the
selected set first wherever scheduling discretion exists. Preserve all due review obligations and
existing dispatch coverage, including obligations outside the selected set. A valid review already
in progress completes under its existing lifecycle rules. Never cancel a valid review merely to
rearrange priorities.

## Install

The plugin is part of the full setup bundle, so `install.ps1` or installing `@dsh-studio/setup` from
Discover enables it. To install only this plugin, use its own entry in the Discover tab, or install a
commit-pinned git specification with the application fully quit:

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-working-principles"
```

Use either the full setup or the individual plugin for this package, never both: installing both mounts
the same row twice.

## Turn off the always-on mode

Keep all three skills but drop the system-prompt section by overriding the row in the profile's
`cordis.patch.yml`:

```yaml
- id: dsh-studio-working-principles
  config:
    alwaysOn: false
```

A patch replaces the whole `config` object for the row, so restate every option the row needs; this row
only has `alwaysOn`. Restart DeepSeek Harness after editing the profile patch.

## Remove the plugin

Disable the row in the profile patch:

```yaml
- id: dsh-studio-working-principles
  disabled: true
```

or uninstall the plugin bundle. Either removes the contract and all three skills; no other
configuration changes.

## Precedence and overrides

The skill names are `working-principles`, `verify-change`, and `instruction-budget`. A project or user
skill with the same name (for example a workspace `.dsh/skills/verify-change/SKILL.md`) takes
precedence over the packaged one. The always-on contract is governed by the row configuration, not by
skill-name precedence.

## Adaptation and what is deliberately not shipped

The contract is adapted from `global/principles-of-work.md` and the `.agents/skills/` directory of
<https://github.com/sergey-akhalkov/codex-harness>, which this setup's author also maintains. The source
is guidance for Codex, and roughly a third of it describes tools this Harness does not have, so the
text is edited rather than copied. Both repositories share one owner, so the reuse carries no upstream
license obligation and no provenance pin; the full cut list with a reason per section lives in
`openspec/changes/archive/2026-10-26-add-working-ruleset-plugins/design.md`.

The delegation rule is adapted from Anthropic's
[Building agents: When to fold subagents into your main agent loop](https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop),
checked 2026-10-26. The conditions, the divide-by-context rule, and the handoff cost are kept; the
platform-specific migration and eval tooling is dropped. The text is paraphrased, not copied, so no
upstream license obligation applies.

Not shipped, and why:

| Source content                                                                                                                   | Why it is not here                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team-lead`, `board-workflow`, `self-improvement-loop`, `director-self-reflection`, `executor-self-reflection`, `executor-model` | They document executor tabs, a board, quotas and a dispatch transport. This Harness has teammates, shared tasks and `wait_agent` instead                        |
| `skill-evolution`, `skills-usage-analysis`                                                                                       | They wrap a skill-lifecycle service and an invocation ledger that do not exist here                                                                             |
| `harness-deploy`, `windows-disk-reclaim`, `serena-setup`                                                                         | Each wraps a command or helper crate of the source project; the prose without the mechanism is unsafe                                                           |
| `token-efficient-workflow` (five references), `tokenomics`                                                                       | Shell-output and tool-result rules for another runtime's output fitter and Code Mode; its bundled-session and busy-poll advice is already in the Harness prompt |
| `structured-codex-run`, `project-memory`                                                                                         | One wraps a source-run CLI; the other duplicates `session_search` and project `AGENTS.md`                                                                       |
| `global/roles/*`                                                                                                                 | Role personas for a fixed director/lead/executor hierarchy that this Harness does not use                                                                       |
| `cargo-fast` delivery receipts and benchmark numbers                                                                             | Another project's measurements presented as facts                                                                                                               |
| The source's Rust and PowerShell defaults                                                                                        | One owner's language policy, wrong for a TypeScript repository                                                                                                  |

The Rust guidance that did survive ships separately, in [rust.md](rust.md).
