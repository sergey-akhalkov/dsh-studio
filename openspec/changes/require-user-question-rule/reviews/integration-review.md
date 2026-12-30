# Integration review

- **Change:** `require-user-question-rule`
- **Reviewer:** Codex, fresh read-only sessions (`subagent_codex`, agent-8 then agent-9); preferred reviewer Codex, actual reviewer Codex, no fallback used.
- **Reviewed tree commit:** `9c2ef522dfe9eba9d2149a17aebec491c3b1b229`
- **Code/generated/test commit and full-gate commit:** `7eab39db5cf7721072a9945d7fa76d3b5071f48e`
- **Base:** `1ddb3249ca889d594f241f55cbf1eb314ab080c5`
- **Date:** 2026-12-30
- **Verdict:** PASS

## First round

One must-fix finding: `design.md` D2 and `reviews/conformance.md` stated that the agent must
explain why the user must choose when no grounded recommendation exists, while the delta spec and
delivered `contract.md` only permit that explanation and do not require it.

Closure: commit `9c2ef522dfe9eba9d2149a17aebec491c3b1b229` aligned both documents to the permissive
wording. No code, tests, delta specs or generated outputs changed; the full gate remained valid.

## Confirming round

The reviewer confirmed:

- the previous must-fix is closed and design, delta specs, contract and conformance are aligned;
- the conformance matrix has no gaps within its stated verification boundaries;
- `spec-review.md`, `lane-1.md`, `conformance.md`, `full-gate.md` and `gif-evidence.md` are consistent;
- the full gate passed on `7eab39db5` with **181/181 tests passed** (not rerun by the reviewer);
- vendored files match their sources and no unrelated changes exist; the worktree was clean;
- the owner UX waiver, budget decision and live-model verification limitation are recorded;
- task 2.8 (PR) correctly remains pending owner authorization and is not an implementation defect.

No must-fix or optional findings remain.
