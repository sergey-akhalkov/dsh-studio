# Integration Review

- **Change**: `add-journey-first-design`
- **Reviewer**: independent read-only Codex session `integration-reviewer-journey-design`;
  implementation author is `lead`
- **Amended plan**: `66bc5e8f7203282c6d433b7f892f3e0b5461d379`
- **Reviewed commit**: `c65fa1f549fd6119b9df55e64c5f5fa374614b97`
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
