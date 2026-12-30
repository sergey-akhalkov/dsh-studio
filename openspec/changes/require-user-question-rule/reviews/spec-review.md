# Spec review

- **Change:** `require-user-question-rule`
- **Reviewer:** Codex, fresh read-only sessions (`subagent_codex`, agents 3, 4, 5 and 10); preferred reviewer Codex, actual reviewer Codex, no fallback used.
- **Reviewed commit:** `7a7bcb0ef6fe3446a71e78b3d2fafe60a2615e57`
- **Base:** `eb78eab4d7c531c752b3b8f950002825719c4cf0` (`main`, `11.0.0-rc123`, pinned DSH `0.4.0-rc.2`)
- **Date:** 2026-12-30
- **Verdict:** PASS

## Must-fix findings and closure

### Round 1 — review of `a67084787effd431924a8a0883100394f2268a00`

1. **UX evidence and variants/GIF were excluded without owner authority.** Closed by recording the owner's explicit DSH question-card decision in `design.md` (accept the existing shipped DSH question card as the approved UX reference; no new journey variants or GIF for this guidance-only change).
2. **Fallback precedence was not explicit in delivered text.** Closed by rewriting the contract's first line and asserting it in `design.md` and the delta specs.
3. **Unknown facts contradicted mandatory options/recommendation.** Closed by adding open-ended/ungrounded scenarios and conditional recommendation rules.
4. **Incomplete traceability for `multi_select`, one question, and `pending`.** Closed by adding these clauses to the delivery rule and tests plan; `pending` is neither an answer nor consent.
5. **Missing verifiable DSH platform references.** Closed by recording concrete DSH package source references, tool/card behavior and the unresolved prompt-compliance assumption in `design.md`.
6. **Base-change gate was weakened in the PR task.** Closed by requiring the full gate and integration review, plus affected lane review refresh, after base/code changes.

### Round 2 — review of `119e82d16c14c298bff851a97482312f01ec9f1e`

1. **Material-ambiguity trigger was removed.** Closed in `be61d418402215aab5709dbda8e83442e96e0ddc` by restoring the explicit obligation to ask one focused question when an unverifiable choice changes scope or acceptance, updating the plan and recalculating the budget.
2. **Recommendation was unconditional when options were known.** Closed by making the recommendation conditional on grounded evidence, adding a known-options-without-recommendation scenario, and keeping options with benefit/cost.
3. **Optional: `pending` was only covered as non-consent.** Addressed by explicitly requiring both non-answer and non-consent assertions in the task plan.

### Round 3 — confirming review

The reviewer inspected `be61d418402215aab5709dbda8e83442e96e0ddc`, verified the remaining findings and prior closures, and returned **PASS**.

### Round 4 — base/platform refresh

After the working branch was rebased onto `eb78eab4d7c531c752b3b8f950002825719c4cf0` (pinned DSH `0.4.0-rc.2`, TypeScript 7.1.2), `design.md` at `7a7bcb0ef6fe3446a71e78b3d2fafe60a2615e57` recorded platform evidence for the pinned DSH `0.4.0-rc.2` sources and the installed `0.4.0-rc.1` runtime. Requirements, delta specs and tasks did not change. A fresh Codex spec review returned **PASS** on `7a7bcb0ef6fe3446a71e78b3d2fafe60a2615e57`.

## Notes and limits

- Redaction categories before reviewer calls: credentials, tokens, keys and secrets; none were present in the reviewed requests.
- Planning review only: implementation, tests and generation are covered by the separate lane and integration reviews.
- Live model compliance cannot be established from text tests; the plan records a manual smoke check and its limitation.
- Pinned DSH `0.4.0-rc.2` package sources were fetched read-only for the review; the machine's hosted runtime remains `0.4.0-rc.1`. The relevant tool/card symbols and contract are present in both.
