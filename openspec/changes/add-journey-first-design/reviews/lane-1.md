# Lane 1 Review

- **Change**: `add-journey-first-design`
- **Reviewer**: fresh read-only Codex session `lane-reviewer-journey-design-1`; plan author is `lead`
- **Base commit**: `a914f7ec2`
- **Reviewed commits**: `5be9c7906` (always-on interface rule) and `6775046ee` (DSH interface
  contract)
- **Verdict**: PASS
- **Scope**: `specs/packaged-skills/spec.md`, `specs/session-guidance/spec.md`, `design.md`
  D1/D2/D5 and Feasibility, the lane diff, metadata, lockfile, tests and the installed
  prompt/skill contracts.

## Findings and closure

No blocking findings. The reviewer confirmed the injected services, the single default
`dsh-studio:huashu-design` section at order 150 with `interpolate: false`, its required content
and suspension phrase, and its measured size of **675 UTF-8 bytes / 169 estimated tokens**.
It confirmed that `alwaysOn: false` removes only the section and that registration remains
independent of upstream availability and local skill precedence.

It also confirmed that the unchanged upstream body precedes the language directive and the
separate DSH interface contract, that the contract covers the journey, three complete variants,
user selection, Don't Make Me Think, product-consistent visual precision, inspection and repair
in use, and the report-embed boundary, and that no network access, upstream assets, runtime
dependency or generated `lib/**` changes were added. Metadata and lockfile are consistent and the
tests contain meaningful pre-implementation assertions.

Non-blocking test improvement recorded: an explicit loading case with upstream installed under
`alwaysOn: false` and assertions about structural variation beyond contract headings. No code
change was required for PASS.

## Verification note

The reviewer ran read-only checks on registration, opt-out, missing upstream, budget measurement
and `git diff --check`, and confirmed the worktree remained clean. The reviewer did not run
Vitest, build or generation; the lead's 14/14 package-suite result and RED/GREEN sequence were
not independently reproduced by the reviewer.

## Full-gate follow-up

The integrated typecheck required an explicit callback parameter type in the new
`registry-precedence.test.ts` test; commit `d15c74f02` adds `: unknown` only. A fresh read-only
reviewer `lane-reviewer-journey-design-1b` inspected that diff and returned PASS (type-only, no
runtime effect).

The installer validator then exposed that its skills-only probe calls `apply` without
`systemPrompt`. Commit `fc8e97fad` guards section registration on `ctx.systemPrompt` while keeping
required `systemPrompt` injection and default registration in real profiles, adds a regression
test for the skills-only call, and updates the regenerated `lib/index.js`. A fresh read-only
reviewer `lane-reviewer-journey-design-1c` inspected `6775046ee..fc8e97fad` for the huashu package
and returned PASS with no lane-1 regression: upstream bytes, directive/contract order, resource
paths, rank, budget, network-free loading and provider registration remain intact.
