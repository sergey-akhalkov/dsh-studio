# Lane 7 Review — integrated tracker workflows

- **Reviewer**: `lane-review-7d` (final closure)
- **Reviewed commit**: `313139d65`
- **Verdict**: PASS
- **Scope**: provider-neutral integrated Explore → Propose → Apply → Archive scenarios for GitHub and OneDev, phase skill routing, real adapter publication/read-back with scripted HTTP, unconfirmed/wrong merge facts, confirmed merge/done and pending Apply unblock, restart question resumption, one follow-up, same PR, late comments, closed-unmerged, no external closeout, bot events, scope-widening comments and in-place Explore updates.
- **Findings**: earlier test-evidence gaps were closed by checking actual prompt skill names for both provider kinds and adding real-adapter integration scenarios. The existing workflow scenario driver models external OpenSpec gate outcomes; the orchestrator remains free of duplicated workflow rules.
- **Checks**: `workflow-integration.test.ts` 22 passed and `real-adapter-workflow.test.ts` 6 passed; no live provider or credential was used.
