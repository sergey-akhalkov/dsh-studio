# Working principles

`@dsh-studio/plugin-working-principles` supplies the small always-on fallback used when no active
workflow provides its own execution guidance. It is not a vendored ruleset: the text is authored in
this repository, and its earlier larger contract stays in Git history and the archived
`add-working-ruleset-plugins` change.

## What the plugin ships

- **An always-on fallback contract.** The contract is registered as an always-on system-prompt
  section, so every session in a profile where the row is active follows it without invoking
  anything. It defers to the guidance of an active workflow and keeps four guards: stay within the
  user's request and ask before expanding scope, destructive actions, external publication or
  irreversible choices; ask only about material ambiguity, with one question and options when a real
  choice exists; support claims with observed evidence and report unchecked work; and keep code
  changes in an isolated worktree while protecting secrets and data. A short footer names how to
  suspend the section for a session and how to turn it off. One conditional line tells the agent to
  send finished HTML reports, GIFs, screenshots, and other user-facing files to the user's Telegram
  topic before ending the turn when `telegram_send_file` is available.
- **One on-demand skill.** `verify-change` carries the procedure for proving a fix by its original
  trigger, reducing one dimension at a time and reporting what was actually observed. It is listed
  in the catalog and costs nothing until invoked.

The plugin makes no network request at installation or at runtime and executes no code: it registers
one prompt section and one skill provider over the Markdown files that ship inside the package.

## Prompt cost

| Contribution                               | Size      | Cost per model step    |
| ------------------------------------------ | --------- | ---------------------- |
| This fallback contract (with footer)       | ≤ 1,600 B | ≤ 400 estimated tokens |
| `verify-change` (catalog description only) | —         | 0 until invoked        |

The budget is a hard check, not a preference: the package test fails when the registered section
measures more than 1,600 UTF-8 bytes or 400 estimated tokens, where a token is one quarter of the
byte count. The asset itself is capped at 1,200 bytes. Raise either limit only as a deliberate
decision, because the fallback is paid on every step of every session.

## Where the detailed guidance lives

- **OpenSpec work.** Scope clarification, model spec review before the human handoff, lane review
  tasks, durable review records, conformance, integration review, GIF evidence and the PR task live
  in the OpenSpec plugin's delivery guidance, loaded with `openspec-propose`,
  `openspec-update-change` and `openspec-apply-change`. See [openspec.md](openspec.md).
- **Project configuration.** `openspec/config.yaml` carries repository facts, language and artifact
  rules only; it does not duplicate the plugin-owned Explore or delivery policy.
- **Goals and checkpoints.** Goal loop runtime stays with the goal plugins and their own prompts;
  the universal fallback carries no goal policy.
- **Interfaces.** The first-use and failure/recovery criteria moved into the OpenSpec delivery
  guidance. There is no separate `interface-design` skill in this bundle.

## Install

The plugin is part of the full setup bundle, so `install.ps1` or installing `@dsh-studio/setup` from
Discover enables it. To install only this plugin, use its own entry in the Discover tab, or install a
commit-pinned git specification with the application fully quit:

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-working-principles"
```

Use either the full setup or the individual plugin for this package, never both: installing both
mounts the same row twice.

## Turn off the always-on mode

Keep `verify-change` but drop the system-prompt section by overriding the row in the profile's
`cordis.patch.yml`:

```yaml
- id: dsh-studio-working-principles
  config:
    alwaysOn: false
```

A patch replaces the whole `config` object for the row, so restate every option the row needs; this
row only has `alwaysOn`. Restart DeepSeek Harness after editing the profile patch.

## Remove the plugin

Disable the row in the profile patch:

```yaml
- id: dsh-studio-working-principles
  disabled: true
```

or uninstall the plugin bundle. Either removes the fallback and `verify-change`; no other
configuration changes.

## Precedence and overrides

The only packaged skill name is `verify-change`. A project or user skill with the same name (for
example a workspace `.dsh/skills/verify-change/SKILL.md`) takes precedence over the packaged one. The
always-on fallback is governed by the row configuration, not by skill-name precedence.

## Adaptation

The fallback is adapted from the working principles in
<https://github.com/sergey-akhalkov/codex-harness>, which this setup's author also maintains. The
source is guidance for another harness and includes procedures this Harness does not share, so the
remaining cross-workflow guards are rewritten here rather than copied. Detailed policy now lives
with the workflow that owns it instead of in a universal contract.
