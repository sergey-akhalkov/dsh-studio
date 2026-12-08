# Design

## Context

See `proposal.md` - Why. The setup already ships `@dsh-studio/plugin-openspec` with six packaged
skills, a change panel, and a workflows contribution. The Codex route is read-only: the visible
`codex_subagent` child returns text and writes no files, and its model comes from the
`dsh-studio-codex-subagent` row. The shipped workflows reviewer already names `gpt-6.2-astra` at
`xhigh` with `flash` as its fallback. The setup's guidance bundles register bounded always-on
sections; the OpenSpec bundle currently contributes no section.

## Goals / Non-Goals

**Goals:**

- Deliver the change-delegation rule in every setup profile on every PC, without a local
  instruction file.
- Keep the rule facts-only, read-only, and model-agnostic.
- Make the model a setup default that a profile can override, not a literal in the rule.
- Keep review independence: the lead never writes a verdict.

**Non-Goals:**

- A write route or a writable Codex sandbox for change authoring.
- A new plugin package, tool, or skill.
- Enforcing the delegation in code; the rule is guidance and the workflows gates stay the
  enforcement.
- Changing the six packaged skills, the panel, or the review records and gates.

## Decisions

### D1 - Place the rule in `@dsh-studio/plugin-openspec`

The OpenSpec bundle already owns the workflow that produces changes, is mounted by the setup, and
its setup observability row is already a guidance row. A new plugin would duplicate package,
installer, vendor, market, and README surface for one text rule.

Alternatives: a new `plugin-change-delegation` package (rejected, surface without behavior); a
personal `~/.dsh/AGENTS.md` rule (rejected, not portable); documentation only (rejected, not
delivered to the prompt).

### D2 - A literal always-on section, not a skill

The rule must apply without an invocation, so it is a literal system-prompt section read from
`assets/guidance/change-delegation.md`. The asset sits outside `assets/openspec`, so the pinned
OpenSpec update step never touches it and the provenance lock is unchanged.

### D3 - Model stays configuration

The rule names no model. The setup owner defaults set the `dsh-studio-codex-subagent` row to
`gpt-6.2-astra` / `xhigh`; the workflows reviewer already uses the same values. A profile patch wins.
A swap edits configuration only, never the rule.

Trade-off: authoring and review are two rows, so a swap updates both values in
`packages/setup/defaults.yml` (or a profile patch). A single knob would need a new synchronization
mechanism, which is larger than this change.

### D4 - The lead writes; Codex stays read-only

The Codex child receives only the task text and writes no files. The lead gathers facts, redacts
credentials, tokens, keys, and secret values with a synthetic marker, names the redaction to the
user, and starts `codex_subagent` with the four parts. Research returns a chat answer; an agreed
create or update returns artifact text plus its path and format. The lead writes the returned text
verbatim and fixes only paths or formatting that strict validation rejects. On a child failure the
lead does the stage itself, may analyze and propose a design that preserves the stated requirements
and facts, and names the fallback. Reviews stay on `workflows`; the lead never self-reviews or writes
a PASS. A retryable reviewer failure uses the configured fallback; a terminal ERROR is reported and
never becomes a PASS.

### D5 - Budget 400 estimated tokens

The section is a short routing rule plus the four prompt parts. It is bounded at 400 estimated
tokens (1600 UTF-8 bytes), measured by a package test, and the budget list in
`session-guidance` names it.

### D6 - Setup integration

`packages/setup/defaults.yml` adds the `dsh-studio-codex-subagent` row values and extends the
existing `openspec` observability row with the new section. Generated setup output is committed
through `pnpm gen` and `pnpm build`.

## Risks / Trade-offs

- The rule is guidance, not enforcement: a model can ignore it. → The workflows review and approval
  gates still enforce independence, and the rule's wording is reviewed like any other policy.
- Redaction is guidance, not a filter: the lead can miss a secret inside a fact or a command output.
  → The rule names the exact redaction set and requires the lead to name the redacted value; a
  missed secret remains a process failure the review can flag.
- The fallback exception lets the lead analyze and propose a design when Codex is unavailable. → The
  lead names the fallback in one line, the change-intake review still reviews the result, and no
  review verdict is self-written.
- A review fallback is bounded by the workflows retry policy, so a terminal ERROR stays unapproved.
  → The docs and tasks name the retryable/terminal split instead of promising a fallback for every
  failure.
- The child sees only the prompt and its own repo reads: a missing fact becomes a bad artifact. →
  The rule requires the lead to put paths, ranges, command output, and constraints in the facts
  pack; the review catches a missing context.
- A model swap can leave a live review child on its old thread. → The rule names no model, the setup
  defaults are the portable knob, and a new change or unit starts a fresh child; the docs state the
  limit.
- Authoring and review are two configuration rows. → Both are in `packages/setup/defaults.yml`, and
  the docs name them together; a profile patch overrides either.
- Prompt cost grows for every session. → The rule is bounded at 400 tokens and a test fails above
  the budget; `alwaysOn: false` removes it per profile.

## Migration Plan

- Deploy with the setup release; an existing profile receives the rule on upgrade unless its patch
  sets `alwaysOn: false`.
- Rollback is the row switch for the rule and a downgrade for the setup default.
- No data migration and no change to stored sessions or review records.

## Risk posture

- Deployment model: every dsh-studio profile on every supported PC; one always-on section; no new
  service, process, or network path.
- Threat model: the change request and repository facts go to the Codex service the setup already
  uses for reviews. The lead redacts credentials, tokens, keys, and secret values before the child
  starts; the rule is guidance, so a missed secret remains possible and is a process failure. A
  malicious repository fact can steer the child's text; the child is read-only and the workflows
  review plus the owner approval gate the result.
- Data loss: none. The change adds a prompt asset and a setup default; no existing artifact is
  rewritten.
- Security exposure: no new credential, write route, or MCP server; the child keeps its fixed
  read-only sandbox, and MCP servers configured in `~/.codex` stay outside this rule.
- P1 defect budget: none; this is a bounded guidance and configuration change.
