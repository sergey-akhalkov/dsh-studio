## OpenSpec update polish (dsh-studio)

This addendum applies only to `openspec-update-change`. The generic delivery guidance stays the single policy source; this text defines only the update audit and plan polish.

**Trigger and target.** When this skill runs for a selected change, including `/openspec-update-change <name>`, audit before proposing edits. Resolve a change name to an active change; map a named accepted spec under `openspec/specs/` to its related change without editing accepted specs. Ask if the target is ambiguous or missing.

**Audit.** Read artifacts, review records, evidence and implementation state through `openspec status --change "<name>" --json` and the schema's paths. Audit the whole change against current delivery guidance, not only internal coherence. Report a gap matrix with status `met`, `missing`, `stale`, `not applicable` or `blocked` for:
- proposal scope and non-goals;
- design feasibility evidence: base, boundaries, mechanisms, evidence, dependencies, unresolved prerequisites and assumptions;
- a tracked approved prototype reference under `openspec/changes/<name>/design/approved/` when applicable, never invented;
- delta requirements, scenarios and traceability;
- lanes as top-level `## N.` headings with owned paths, `N.x Lane review` for each implementation lane, and verifiable tasks;
- the final serial group: seam pass, conformance, full gate, integration review, conditional GIF and PR branch-freshness/mergeability task;
- review records and their validity against reviewed commits and evidence;
- implementation and checkbox state when it affects remaining plan work.

**Plan-only repair.** Show the matrix and proposed edits before writing. After user confirmation, edit one artifact at a time using schema status and `openspec instructions` templates; leave `skipped` artifacts untouched. For polish you may create missing required planning artifacts, copy an already-approved tracked reference and write the independent spec-review record when the schema allows; never invent approval. Preserve accepted specs, intent and checked implementation history. Add or fix tasks so Apply will produce missing lane reviews, conformance, full gate, integration review, GIF evidence and PR checks; never check a task without its real result.

**Boundary and finish.** Never edit code, run implementation or lane/integration reviews, capture GIF, mark lane/integration PASS or fabricate verdicts or evidence. Record missing execution work as unchecked tasks or findings and hand it to `openspec-apply-change` or a verification pass; for an implemented change, name the checks, reviews and GIF to run now on the real tree and commit. After material edits, obtain a fresh independent spec review and record its true verdict in `reviews/spec-review.md`; repair and re-review findings, and present the plan as ready only with current PASS. End with changes made, remaining gaps and next action.
