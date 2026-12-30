# Spec review

- **Change:** `require-user-question-rule`
- **Reviewer:** Codex, fresh read-only session (`subagent_codex`, agent-5); preferred reviewer Codex, actual reviewer Codex, no fallback used.
- **Reviewed commit:** `aa149eba469a9cef7290715b8b864a3f0284648e`
- **Base:** `1ddb3249ca889d594f241f55cbf1eb314ab080c5` (`main`, `11.0.0-rc123`)
- **Date:** 2026-12-30
- **Verdict:** PASS

## Must-fix findings and closure

### Round 1 — review of `806bec5002780a7594fd98dbaafe3907f5ce13e7`

1. **UX evidence and variants/GIF were excluded without owner authority.** Closed by recording the owner's explicit DSH question-card decision in `design.md` (accept the existing shipped DSH question card as the approved UX reference; no new journey variants or GIF for this guidance-only change).
2. **Fallback precedence was not explicit in delivered text.** Closed by rewriting the contract's first line and asserting it in `design.md` and the delta specs.
3. **Unknown facts contradicted mandatory options/recommendation.** Closed by adding open-ended/ungrounded scenarios and conditional recommendation rules.
4. **Incomplete traceability for `multi_select`, one question, and `pending`.** Closed by adding these clauses to the delivery rule and tests plan; `pending` is neither an answer nor consent.
5. **Missing verifiable DSH platform references.** Closed by recording concrete `@deepseek-ai/dsh-*@0.4.0-rc.1` package source references, tool/card behavior and the one unresolved prompt-compliance assumption in `design.md`.
6. **Base-change gate was weakened in the PR task.** Closed by requiring the full gate and integration review, plus affected lane review refresh, after base/code changes.

### Round 2 — review of `231aa641c64c342bd6ddc84d0d9611f245aa17e8`

1. **Material-ambiguity trigger was removed.** Closed in `aa149eba469a9cef7290715b8b864a3f0284648e` by restoring the explicit obligation to ask one focused question when an unverifiable choice changes scope or acceptance, updating the plan and recalculating the budget.
2. **Recommendation was unconditional when options were known.** Closed by making the recommendation conditional on grounded evidence, adding a known-options-without-recommendation scenario, and keeping options with benefit/cost.
3. **Optional: `pending` was only covered as non-consent.** Addressed by explicitly requiring both non-answer and non-consent assertions in the task plan.

## Round 3

The reviewer inspected `aa149eba469a9cef7290715b8b864a3f0284648e`, verified the remaining findings and prior closures, and returned **PASS**.

## Notes and limits

- Redaction categories before reviewer calls: credentials, tokens, keys and secrets; none were present in the reviewed request.
- Planning review only: implementation, tests and generation had not run at review time.
- Live model compliance cannot be established from text tests; the plan records a manual smoke check and its limitation.
- The reviewer compared the available DSH source checkout declaring `0.4.0-rc.1`; identity with the installed payload was not checked independently.
