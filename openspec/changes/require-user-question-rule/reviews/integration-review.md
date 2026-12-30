# Integration review

- **Change:** `require-user-question-rule`
- **Current tree commit:** `d3d71e3d6047db03c3912510c062f6c397a2e477` (post-rebase bookkeeping)
- **Code commit:** `20fda805803c28189402aafb63496b79caf27faa`
- **Gate commit:** `7a7bcb0ef6fe3446a71e78b3d2fafe60a2615e57`
- **Base:** `eb78eab4d7c531c752b3b8f950002825719c4cf0` (`11.0.0-rc123`, pinned DSH `0.4.0-rc.2`)
- **Reviewer:** Codex, fresh read-only sessions (`subagent_codex`, agents 8, 9 and 12); preferred Codex, actual Codex, no fallback used.
- **Date:** 2026-12-30

## Historical pre-rebase rounds

On the earlier base `1ddb3249` (DSH `0.4.0-rc.1`), a must-fix in design/conformance wording was
closed by aligning the open-ended explanation to the permissive text, and Codex returned PASS at
`9c2ef522` with full gate at `7eab39db5`. That round is historical; the branch was later rebased
onto `eb78eab4` and the gate rerun at `7a7bcb0`.

## Post-rebase round

Initial finding (agent-12): this record still named the pre-rebase tree, gate and base without
marking them historical, while task 2.6 was checked. Closure: the old round is now explicitly
historical, this record names the post-rebase code/gate/base, and task 2.6 is reopened until the
confirming review returns.

The same reviewer confirmed everything else: the conformance matrix has no gaps within its stated
boundaries, the refreshed spec/lane/conformance/full-gate/gif records agree, the gate at `7a7bcb0`
passed with 181/181 tests, no code or generated outputs changed after the gate, vendored copies
match their sources, DSH rc.2 platform evidence, owner UX waiver, budget and live-model limitation
are aligned, and task 2.8 correctly waits for owner authorization.

**Current status:** confirming review pending after this record update; PASS has not yet been
recorded for the post-rebase round.
