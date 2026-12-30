# Integration review

- **Change:** `require-user-question-rule`
- **Reviewed tree commit:** `49d66ce273c2de70c51c54b31f01a8bf4a541230` (post-rebase bookkeeping)
- **Code commit:** `20fda805803c28189402aafb63496b79caf27faa`
- **Gate commit:** `7a7bcb0ef6fe3446a71e78b3d2fafe60a2615e57`
- **Base:** `eb78eab4d7c531c752b3b8f950002825719c4cf0` (`11.0.0-rc123`, pinned DSH `0.4.0-rc.2`)
- **Reviewer:** Codex, fresh read-only sessions (`subagent_codex`, agents 8, 9, 12 and 13); preferred Codex, actual Codex, no fallback used.
- **Date:** 2026-12-30
- **Verdict:** PASS

## Historical pre-rebase rounds

On the earlier base `1ddb3249` (DSH `0.4.0-rc.1`), a must-fix in design/conformance wording was
closed by aligning the open-ended explanation to the permissive text, and Codex returned PASS at
`9c2ef522` with full gate at `7eab39db5`. That round is historical; the branch was later rebased
onto `eb78eab4` and the gate rerun at `7a7bcb0`.

## Post-rebase round

Initial finding (agent-12): `integration-review.md` still named the pre-rebase tree, gate and base
without marking them historical, while task 2.6 was checked. Closure in `49d66ce`: the old round is
explicitly historical, the record names the post-rebase code/gate/base, and task 2.6 was reopened
until the confirming review returned.

The confirming reviewer (agent-13) verified the closure and returned **PASS**. It confirmed:

- the conformance matrix has no gaps within its stated verification boundaries;
- spec-review, lane-1, conformance, full-gate and gif-evidence records agree, with no stale
  references lacking historical context;
- the gate at `7a7bcb0` passed with **181/181 tests** (the reviewer relied on the record and did
  not rerun tests);
- only review records and bookkeeping changed after the gate;
- vendored files match their sources;
- DSH rc.2 platform evidence, installed rc.1 runtime note, owner UX waiver, budget decision and
  live-model limitation are aligned;
- task 2.8 correctly awaits owner authorization for publication and is not an implementation defect.

No must-fix or optional findings remain.
