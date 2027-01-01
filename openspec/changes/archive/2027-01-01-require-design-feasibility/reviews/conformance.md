# Conformance

- **Change**: `require-design-feasibility`
- **Tree verified**: `2f7563b1b` plus this uncommitted checkpoint note
- **Spec review**: PASS on `42045419c` (`reviews/spec-review.md`)
- **Lane review**: PASS on `fd557b212d4e` (`reviews/lane-1.md`)
- **Delivery guidance size**: 10,222 UTF-8 bytes (limit 10,240)

## Delta requirements and scenarios

| Requirement / scenario | Evidence | Result |
| --- | --- | --- |
| `openspec-explore` — Feasible option verification in Explore | `explore-context.md:6–8` adds conditional Codex verification to the assignment, the feasibility gate requiring source/contracts evidence for each option and mechanism, recording of mechanism/scope/evidence/dependencies/assumptions/status, exclusion of missing capabilities, future APIs, unavailable source and unapproved external changes, and resolution of material feasibility disagreements. | met |
| Option verified against real contracts | `explore-context.md:6–7`; `explore-guidance.test.ts:138` asserts lead and Codex verification, evidence and merge clauses. | met |
| Collaboration suspended or Codex unavailable | `explore-context.md:7` keeps the lead-only evidence threshold and discloses the limitation; `explore-guidance.test.ts:146–148` asserts the fallback clause. | met |
| Missing or future capability | `explore-context.md:7` names missing capability and assumed or future API as blockers; `explore-guidance.test.ts:139–145` asserts blocker wording and selectable-option boundary. | met |
| Unapproved external change | `explore-context.md:7` names unapproved change to another repository/project and approval scope; `explore-guidance.test.ts:142–145,162–164` asserts it. | met |
| Unsettled critical assumption | `explore-context.md:7` requires leaving unsettled options unverified rather than implementing; covers bounded experiments only where permitted. | met |
| Research boundary preserved | `explore-context.md:7` says Explore never implements and grants no review or implementation approval; `explore-guidance.test.ts:165` asserts it. | met |
| `openspec-explore` — Verified prototype mechanisms in Explore | `explore-context.md:7` and `:15` restrict prototypes to verified mechanisms, preserve visual directions within a confirmed mechanism and reject illustrative-label excuses; `explore-guidance.test.ts:155–161` asserts prototype and visual-direction clauses. | met |
| Prototype shows verified mechanism | Same evidence; `explore-context.md:15` makes the feasibility gate precede prototyping and `:7` forbids impossible or out-of-scope flows; `explore-guidance.test.ts:155–161`. | met |
| `openspec-delivery-flow` — Verified design feasibility before options | `delivery-guidance.md:30–37` requires lead verification before options or prototypes, including direct Propose/Update, pinned target source/contracts and allowed repositories, selectable-only implementable options, blocking missing capability/future API/unavailable source/critical assumption/unapproved external change, verification of in-scope tasks, prototype rules, and `design.md` recording base/boundaries/mechanisms/evidence/dependencies/unresolved prerequisites/assumptions with reassessment. | met |
| Option recorded with evidence | `delivery-guidance.md:35–37`; `skill-provider.test.ts:515–547` asserts the recording list including dependencies and prerequisites. | met |
| Direct Propose shows no unverified prototype | `delivery-guidance.md:30–34` explicitly names direct Propose/Update and blocks unverified pieces; `skill-provider.test.ts:515–528` asserts the clauses. | met |
| Out-of-scope or unavailable dependency | `delivery-guidance.md:32–36` blocks unapproved external changes and out-of-scope work; `skill-provider.test.ts:526–528` asserts approval scope and in-scope task feasibility. | met |
| `openspec-delivery-flow` — Prototype mapping and feasibility reassessment | `delivery-guidance.md:36–37` requires verified mechanisms/tasks and reassessment on base/scope/UX change; `:110` invalidates feasibility review on those changes; `skill-provider.test.ts:534,546` asserts both. | met |
| Approved prototype maps to mechanisms | `delivery-guidance.md:35–37`; `skill-provider.test.ts:528–534` asserts approval scope and verified in-scope feasibility. | met |
| Platform base or scope changes | `delivery-guidance.md:37,110`; `skill-provider.test.ts:534,546` asserts reassessment and invalidation wording. | met |
| `openspec-delivery-flow` — Spec review precedes the human handoff (modified) | `delivery-guidance.md:54–62` requires a fresh independent reviewer, platform feasibility against the pinned target's real source/contracts in allowed scope, existing-contract inspection, blocking missing capability/unresolved prerequisite/unapproved or unavailable external change even when recorded upstream; `skill-provider.test.ts:537–544` asserts it. Existing gates remain at `delivery-guidance.md:64–75`. | met |
| Plan reaches the user only after PASS | Existing `delivery-guidance.md:64–75` retained; change's own `reviews/spec-review.md` records PASS before edits. | met |
| Plan edit after PASS | Existing `delivery-guidance.md:70–72` retained (`update` re-review, `apply` refusal). | met |
| Checkbox-only progress does not stale the plan | Existing `delivery-guidance.md:72` retained. | met |
| Spec-less change | `delivery-guidance.md:53–54` retains the `skip_specs: true` rule. | met |
| Review criteria | `delivery-guidance.md:55–61`; `skill-provider.test.ts:537–544` asserts platform feasibility, independent inspection and blocking prerequisites. | met |
| No runtime reproduction required | `delivery-guidance.md:60` states no runtime reproduction of not-yet-built behavior is required but existing contracts are inspected; `skill-provider.test.ts:539–541` asserts it. | met |

## Proposal goals and design decisions

| Item | Evidence | Result |
| --- | --- | --- |
| Proposal why/goal: prevent unapproved external prerequisites from becoming ready plans | `design.md` D1–D3; `delivery-guidance.md:30–37,54–62,110`; `explore-context.md:6–8,15`. | met |
| Design D1: Explore gate, conditional Codex verification, merge disagreements, verified prototypes, no implementation | `explore-context.md:6–8,15`; `explore-guidance.test.ts:138–163`. | met |
| Design D2: verified design and spec review, scope authorization, evidence and reassessment | `delivery-guidance.md:30–37,54–62,110`; `skill-provider.test.ts:515–547`. | met |
| Design D3: rulebook descriptions and delivery tests, no validator promise | `rulebook.ts:71,81,102`; `rulebook.test.ts:40–63`; `skill-provider.test.ts:242–278,494–547`. | met |
| Non-goals: no new reviewer kind/config/registry/validator; no huashu-design, working-principles or non-OpenSpec change | Diff touches only plugin-openspec guidance, rulebook, tests, compiled/vendored copies and this change; `reviewers.ts` and settings unchanged. | met |
| Delivery boundaries and local precedence | `skill-provider.test.ts:242–278` verifies guidance is appended only to the intended skills; `explore-guidance.test.ts` and `skill-provider.test.ts` retain existing scenarios; no provider precedence changes. | met |
| Budget | `skill-provider.test.ts:494–513` enforces ≤10,240 bytes; actual delivery guidance is 10,222 UTF-8 bytes. | met |

## Verification full gate

Run on the tree at `2f7563b1b` after the lane-1 repairs:

- `pnpm exec vitest run packages/plugin-openspec/test scripts/test/openspec.test.ts` — 16 files,
  503 tests passed.
- `pnpm exec tsc -p tsconfig.check.json` — exit 0.
- `pnpm exec biome check .` — exit 0 (existing 126 warnings/31 infos; no errors).
- `node scripts/generate.ts --check` — 811 generated files match, 25 plugins.
- `node scripts/validate-repo.ts` — 1823 files scanned, 25 plugin packages, AGENTS.md 12,923 bytes
  (budget 16,000), no problems.
- `node scripts/build.ts` and `node scripts/generate.ts` ran before the gate; changed vendored
  guidance assets and compiled rulebook match by byte-for-byte/source comparison in lane review.

## Limits

These tests prove delivery of the instructions and the rulebook summary, not that a model obeys
them in every future session. No mechanical check can prove an API claim; the lead and independent
reviewer remain responsible for evidence as encoded in the guidance.

GIF is not applicable: this change alters prompt guidance, rulebook descriptions, specs and tests,
with no visible runtime behavior.
