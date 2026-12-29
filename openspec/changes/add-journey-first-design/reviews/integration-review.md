# Integration Review

- **Change**: `add-journey-first-design`
- **Reviewers**: independent read-only Codex sessions `integration-reviewer-journey-design` and
  `integration-reviewer-journey-design-2`; implementation author is `lead`
- **Amended plan**: `66bc5e8f7203282c6d433b7f892f3e0b5461d379`
- **Initial reviewed commit**: `c65fa1f549fd6119b9df55e64c5f5fa374614b97`
- **Refreshed reviewed commit**: `91e9181a8f5c4863521a7e2106c5fcad0dc9d3b5`
- **Verdict**: PASS

## Findings

No blocking finding, contradiction or regression was found.

The reviewer inspected proposal, design, all five delta specs, tasks, conformance, spec and lane
reviews, full-gate record, changed source, guidance, tests, manifests, locale, lockfile, README
and generated outputs. It checked all 38 scenarios of the nine requirements:

- **packaged-skills**: registration is independent of upstream and local override; opt-out removes
  only the section; the guard keeps the catalog provider usable without the prompt service;
  upstream body remains unchanged after frontmatter removal and precedes the directive then the
  interface contract.
- **session-guidance**: suspension phrase is present; the rule measures 675 UTF-8 bytes / 169
  estimated tokens, within 800/200, and tests enforce the budget.
- **openspec-explore**: three complete structurally different variants, user choice, journey
  fields, handoff, feasibility and pre-approval defect repair are explicit; scratch/report limits
  and the no-implementation boundary remain.
- **openspec-delivery-flow**: journey and choice are fixed before spec review, including direct
  Propose/Update; DMMT/product consistency, integration audit, live/saved-GIF audit and the
  repair → checks → re-review → re-record loop are present with the UX approval boundary intact.
- **openspec-skills**: loading, separation, manifest and freshness rules remain; the delivery
  asset measures 11,263 / 11,264 UTF-8 bytes, LF-only, with no loss of required original policy
  found against the original asset.

Rulebook summaries and metadata match the implementation. The seven changed setup copies were
compared byte-for-byte with package sources and match. Registration, opt-out and guard checks were
run in memory without file writes; `git diff --check` passed and the worktree was clean.

## Limits

The reviewer did not rerun builds, generation, Vitest, typecheck, Biome or installer validators
under its read-only boundary; the 520-test result and other gate results rely on the lead's
`reviews/full-gate.md` evidence. The documented DSH rc.2 registry-marker drift is outside this
diff and accepted as provided; full installer validation passed on the pinned rc.1 target.

This is a prompt/guidance and plugin-registration change: no product UI, approved prototype states
or flows, or synthetic GIF applies. Task 3.6 records that boundary; task 3.7 remains open until
owner-authorized branch refresh, publication and mergeability confirmation.

## Branch refresh review

After the owner authorized release preparation, `origin/main` at
`8239670675578a99ca4f49c08025d18bb86c5e14` (`release: v11.0.0-rc115`) was merged into the change
branch at `c42131ac7`; `91e9181a8f5c4863521a7e2106c5fcad0dc9d3b5` adds only the refreshed
full-gate record. A fresh independent read-only reviewer `integration-reviewer-journey-design-2`
reviewed this combined tree against the same amended plan and returned **PASS**.

No blocking gap, contradiction or regression was found. The reviewer confirmed all 9 requirements
and 38 scenarios retain implementation and test/check evidence; delivery guidance remains 11,263
of 11,264 UTF-8 bytes with the full original policy; the always-on rule remains 675 bytes / 169
estimated tokens with registration, missing-prompt guard, opt-out, upstream and local-override
behavior intact. The two manifest conflicts correctly keep `11.0.0-rc115` with the new description,
all seven changed vendor copies match their sources byte-for-byte, and main's changes are
preserved. UI/GIF audit remains not applicable for this prompt/guidance-only change.

The reviewer inspected history, diffs, `--remerge-diff`, `diff --check`, plan, specs, reviews,
sources and tests, and ran in-memory size, copy, registration and transpilation checks without
writes. It did not rerun builds, generation, Vitest or the installer; those rely on the refreshed
full-gate record for `c42131ac7` (520 tests, all validators passing on pinned DSH 0.4.0-rc.1, with
the documented rc.2 registry-marker drift unchanged). This refresh covers the merged base and
precedes the mechanical `11.0.0-rc116` version bump.

## Publication record

After this refresh PASS, the `11.0.0-rc116` release bump was prepared, verified and committed, the
branch was pushed, and [PR #90](https://github.com/sergey-akhalkov/dsh-studio/pull/90) was opened
against `main` with the change links, review records, gate results, GIF-not-applicable statement
and deferred finding. GitHub reported the PR `MERGEABLE` with `mergeStateStatus: CLEAN`; task 3.7
was marked complete after that confirmation. Merging, spec sync and archive remain human-owned;
no merge or auto-merge was performed.
