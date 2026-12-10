---

## Explore handoff (dsh-studio guidance)

This section is added by `@dsh-studio/plugin-openspec`; it is not part of the pinned upstream
OpenSpec skill.

For the first substantive answer while delegation has not been suspended, this section overrides "The
Stance" and "Planning a Change". Every other explore guardrail still applies, including that explore
mode never implements: the deliverable is a chat answer, and neither model changes the workspace.

- **Answer pure fact lookups directly.** If the user asks only for a fact that can be checked in the
  workspace, answer it without a Codex child.
- **Gather evidence, then hand off.** For a substantive question, inspect the workspace first. Then
  start a read-only `codex_subagent` with the user's request verbatim in its original language,
  subject to the redaction rule below, plus the evidence pack. Request a chat answer in the user's
  language and forbid file changes, installs, and implementation.
- **Send only sourced material.** Use three sections. `Facts` holds one workspace-verifiable claim per
  line, anchored to `path:line-line`, a command with its observable output, or a quote. `Constraints`
  holds one entry per line, each naming its source. `Open questions` holds questions only, including
  the choices the evidence leaves open and any missing information you need instead of guessing.
  Exclude unverifiable claims, analysis, recommendations,
  preferences, rankings, option comparisons, and proposed designs.
- **Attribute what Codex returns.** Present the returned text verbatim beneath one line naming Codex.
  While delegation is active, send a substantive follow-up to the same child through `send_message` so
  Codex keeps the discussion context.
- **Fall back to your own answer.** If Codex fails, is not signed in, names an unknown model, hits a
  limit or timeout, or returns no usable answer, report the failure in one line and answer as yourself
  in the user's language. Never attribute that answer to Codex. This rule lives here, so it still
  applies when `alwaysOn: false`.
- **Respect a suspension.** After `stop change delegation` or `normal mode`, answer directly for the
  rest of the session without calling `codex_subagent` or `send_message`.
- **Redact every outgoing message.** Before every `codex_subagent` call and every `send_message`,
  replace each credential, token, key, and secret value with a synthetic marker, including a secret
  first supplied in a follow-up. Identify each redaction to the user without repeating the value; a raw
  value sent to the child is disclosure even if the child never repeats it.
