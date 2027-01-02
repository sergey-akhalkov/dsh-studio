# Spec Review

- **Change**: `installer-codex-max-effort`
- **Plan author**: `lead`
- **Verdict**: PASS
- **Reviewer**: Codex (`subagent_codex`, round 2)
- **Reviewed commit**: b1343ac98f2736609b0416537427dfda44427436
- **Session**: spec-reviewer-codex-2
- **Findings**: none

## Round 1

Reviewer `spec-reviewer-codex-1` reviewed commit `a91d0c44e1fcafb8b046843eca750490acbb0605`.

1. The line-based TOML scan duplicated quoted keys and mistook `[context]` inside a multi-line
   value for a table, so the plan must require a TOML-syntax-aware top-level scan and matching
   regression tests.
2. Isolation was incomplete: the acceptance installer invocation inherited `CODEX_HOME` and the
   owner home; it needs its own throwaway `CODEX_HOME` covered by the plan and checks.
3. The installer could overwrite a config edited during installation because it wrote an early
   snapshot; it must re-read and re-merge or abort, with a regression scenario.
4. Rebuilding the whole file normalized mixed line endings and added a trailing newline; only new
   bytes may be inserted.

## Round 2

Reviewer `spec-reviewer-codex-2` reviewed commit
`b1343ac98f2736609b0416537427dfda44427436` and returned PASS with no findings: the revised plan
covers the syntax-aware scan, byte-preserving insertion, concurrent-edit re-merge, and
`CODEX_HOME` isolation for all installer callers.
