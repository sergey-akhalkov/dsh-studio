# Design

## Context

See [proposal.md](proposal.md) for motivation. Current guidance is split across three carriers:

- OpenSpec Explore guidance (`packages/plugin-openspec/assets/guidance/explore-context.md`)
  requires prototypes and screenshots, but says "typically three visual directions"; it applies
  only inside Explore.
- The OpenSpec delivery guidance (same package) already has a first-use check, approved-prototype
  reference and integration comparison. It has no journey contract, no explicit three-variant gate
  and no GIF-stage quality loop. It is 10,225 UTF-8 bytes against a 10,240-byte limit enforced by
  `packages/plugin-openspec/test/skill-provider.test.ts`; this change raises that ceiling to
  11,264 bytes because required existing policy cannot be dropped to make room for the new rules.
- The pinned third-party `huashu-design` body is installed outside this repository. The
  `plugin-huashu-design` wrapper only replaces its catalog description and language directive;
  upstream three-direction behavior is not a general rule for non-design work. A local skill with
  the same name outranks the adapter at rank 550.

The owner's decisions are binding: the standard applies to any interface work; every change that
affects user experience needs at least three complete design/user-journey variants; pixel-perfect
means precise, aligned and product-consistent rather than a fixed matrix of window sizes and
themes; Don't Make Me Think is the governing principle; integration review and GIF recording must
audit the finished UI and journey and fix real issues before the final GIF and PR. Remote agents is
only a reference example and is not part of this change.

`bake-approved-design` and `require-design-feasibility` are still-active changes on `main`. They do
not modify the requirements this change edits, but their rules must remain intact when both changes
are eventually synced.

## Goals / Non-Goals

**Goals:**

- Make the interface standard unavoidable for ordinary interface edits as well as OpenSpec work,
  without a new plugin, skill or artifact format.
- Put the detailed design workflow beside the existing `huashu-design` skill while keeping
  upstream bytes untouched and local skill overrides winning.
- Carry one user-approved journey and one selected variant from Explore or direct Propose/Update
  into implementation, review and final evidence.
- Turn integration review and GIF recording into real Don't Make Me Think and visual-consistency
  reviews that repair concrete defects before final GIF and PR.

**Non-Goals:**

- No new product entity, screen, plugin, skill, guidance row, reviewer, validator or mandatory
  design-document format.
- No change to the upstream `huashu-design` package, its cache, pin or license, and no change to
  Remote agents, its change or its design demos.
- No automatic pixel diff, UI-quality score or semantic enforcement; tests protect delivered
  instructions and plugin registration, not design judgement.
- No retroactive reopening of closed changes or replacement of existing PRs; the new GIF rules
  apply to a PR opened or updated after this change is in effect.
- No new observability row, setup default or central prompt section.

## Decisions

### D1. A universal trigger owned by the existing huashu-design bundle

`@dsh-studio/plugin-huashu-design` gains a compact always-on system-prompt section named
`dsh-studio:huashu-design`, ordered after the existing guidance sections at order 150. It is
registered through `ctx.systemPrompt.section`, so `inject` becomes `['skills', 'systemPrompt']`.
The registration is enabled by default and only `alwaysOn: false` removes the section; the skill
provider is left untouched. The plugin ships this rule without new files or network access.

The section is registered whether or not the upstream package is installed. If upstream is absent
the catalog still lists nothing, but the interface standard remains in force. Registering before
or without `huashu-design` is intentional: an ordinary request to fix an existing screen must see
the rule even if no skill is invoked. The same independence preserves the rule when a local
user/project skill overrides the adapter's catalog entry.

The rule is at most 800 UTF-8 bytes and 200 estimated tokens (the repository's quarter-byte
estimate). Its obligations are: apply to any interface work; Don't Make Me Think; at least three
complete product-native journey variants chosen by the user before implementation; product-aligned
pixel-perfect consistency; inspect the finished UI and path in use and fix visible defects and
avoidable friction before presenting or shipping; load `huashu-design` when available for the full
workflow; and name the suspension phrase `"stop interface rules"`. The detailed text lives in the
plugin test as the rendered section, so the budget is measured rather than estimated.

Alternatives rejected: adding the rule to `plugin-working-principles` fails because its contract is
explicitly a fallback when an active workflow applies; adding it only to `AGENTS.md` is local to
one repository; relying on the skill catalog misses non-prototype interface edits and local
overrides; a new always-on plugin adds a package and row for one short rule.

### D2. A plugin-owned DSH interface contract beside the skill body

`createSkillProvider` currently returns `stripFrontmatter(upstream) + ADAPTER_NOTE`. It will append
a separate, clearly labelled English `DSH interface contract` after the existing language
directive. The upstream bytes remain an unchanged prefix; no vendored copy, pin change or upstream
edit is introduced. The plugin-owned contract governs interface practice in DSH where it is
stricter than the upstream manual; the upstream manual remains the design-method source and the
local override still wins.

The contract defines:

- one user journey: actor, goal, entry, steps, cross-screen/device/actor handoffs, waits, completion
  and recovery, with feasibility checked before it is shown;
- one `user story` as the shared scenario, then at least three complete clickable journey variants
  with the same scenario, demonstration data and product visual language, differing in entry,
  sequence, main screen object, handoff, disclosure or density; colour/decor restyling alone is not
  a variant;
- a mandatory human choice before implementation, never an agent choice; a new three-variant cycle
  only when the proposed interaction changes, not for polish inside the chosen variant;
- Don't Make Me Think as self-evidence of location, next action, result, waiting, errors and
  recovery, without raw technical terms or noise; necessary confirmation, accessibility and error
  explanation remain;
- pixel-perfect as precision and product consistency: existing components, tokens, typography,
  spacing and copy; no foreign details; check the real viewport/theme when inspecting, without
  turning this into a required matrix;
- final inspection in the working UI and path; fix visible defects and justified simplifications
  before presenting or shipping; don't mask rough steps in a demo/GIF.

The adapter's catalog description, package description, locale and README entry are updated to
mention the interface contract and its always-on rule without claiming to implement production
systems. The catalog keeps its English trigger words and upstream attribution.

### D3. Explore owns journey-first prototypes and human selection

In `explore-context.md`, the prototype bullet stops saying "typically three visual directions". For
any UX-affecting change it requires:

1. one described journey from entry through outcome, with actors, handoffs, waits and recovery;
2. at least three complete, clickable, structurally different variants using existing product
   components, tokens, copy and captured screenshots;
3. all variants checked for feasibility and shown to the user, with the choice left to the user;
4. a handoff reporting the selected path, approved states, decision and the fact that three
   variants were available.

The same journey and product-native DMMT/pixel-perfect criteria apply to each variant. A small
change may scope variants to the affected fragment but cannot drop below three. Internal changes
with no user-visible effect do not require prototypes. The report may show a journey map, screenshots
and at most one bounded script-free illustrative prototype; that report limit never reduces the
three standalone interactive scratch prototypes under `<workspace>/.tmp/answers/`. Explore still
writes no project or OpenSpec artifact.

### D4. Delivery records, audits and repairs before final GIF and PR

The delivery guidance keeps its existing single-asset model and gets four connected obligations:

- **Record the approved result.** For UX-affecting changes, `design.md` links the tracked reference
  and records the approved journey, states, selected variant and user selection. At least three
  complete variants must have been shown and one chosen before spec review and implementation,
  including direct Propose/Update. The existing feasibility and reference gates apply to the
  selected variant.
- **Spec review verifies the record.** The reviewer checks the journey, evidence of three variants
  and human selection, reference and feasibility; missing or contradictory evidence blocks PASS.
- **Integration review audits the product result.** Beyond conformance and approved-prototype
  comparison, the independent reviewer records a UI and journey verdict against Don't Make Me Think
  and product consistency, with evidence. Concrete visible defects and unjustified journey friction
  block PASS; the author repairs them and any code change requires re-review.
- **GIF recording is a final first-time-user audit.** While recording and reviewing the saved GIF,
  the author checks alignment, spacing, typography, states, copy, feedback, steps, waits, handoffs
  and recovery. A concrete UI defect or justified simplification inside the approved scope must be
  fixed before the final GIF and PR. Affected checks rerun, code changes invalidate integration
  PASS and require re-review, and the GIF is re-recorded from the final reviewed tree. Rough steps
  must not be edited out and a stale GIF must not be attached. The same applies to an update of an
  open PR.

The order stays integration review → GIF → PR. Existing PASS-invalidation rules already make
post-PASS code changes stale; the GIF-stage requirement uses that loop and requires the author to
rerun checks and integration review instead of publishing around them. Existing requirement text
is left intact; the new requirements are additive. A material change to the approved journey,
reference or UX still needs renewed user approval and spec review; polishing the chosen variant
does not require a new design cycle. An internal change with no visible behavior records why GIF
evidence is not applicable. Rulebook summaries describe these obligations without adding a new gate
or claiming mechanical enforcement.

Alternatives rejected: a new reviewer or mandatory UI gate duplicates existing integration review
and GIF evidence tasks; a separate mandatory UI audit artifact adds a new entity; relying only on
the GIF task leaves integration review checking conformance but not product usability.

### D5. Budgets, metadata and generated outputs

`session-guidance` documents the 800-byte/200-token budget for the always-on interface rule and
applies its existing opt-out and suspension requirements to it. The plugin test renders the
section and fails above the documented budget with the owner and measured size. The delivery
guidance ceiling rises from 10,240 to 11,264 UTF-8 bytes in `openspec-skills` and its enforcing
test. The complete existing policy plus the new journey, DMMT, variant and final audit rules must
fit that ceiling; no existing clause is dropped for space, and tests reject a larger asset.
Explore guidance has no hard byte test but stays concise and keeps its existing feasibility,
reporting, confinement and scratch rules.

The huashu package needs the already-available `@deepseek-ai/dsh-system-prompt` type package as a
dev dependency, matching `plugin-answer-page`; no new runtime dependency or external service is
introduced. Package versions stay at the repository version; the normal release flow bumps them.
Compiled `lib/**` outputs and `packages/setup` vendored copies are regenerated with the existing
build/generate scripts. Tests in both plugin packages and rulebook tests cover delivery,
registration, opt-out, budgets and preserved boundaries; no code adds semantic UI validation.
Parallel lanes run in separate worktrees with disjoint package paths. Lane 1 alone owns the
lockfile change for the dev-only type package; lane 2 uses the unchanged dependency set. Lane 1
uses a package-local TypeScript compile only for its tests and restores generated output before
handoff; the repository-wide build, merged dependency install and committed generated outputs
happen once in the serial tail.

## Feasibility

- **Base:** planning is on this worktree from `main` commit `a26fed6f0`; target DSH packages are
  pinned to `0.4.0-rc.1` by the repository manifests. Only this repository is in scope.
- **Verified mechanisms:** `plugin-answer-page/src/host/index.ts` already injects
  `['skills', 'systemPrompt']`, registers a named section with an order and `interpolate: false`,
  and accepts `{ alwaysOn: false }` while keeping its skill provider. `plugin-working-principles`
  and `plugin-ponytail` use the same prompt-section API. The huashu adapter already appends
  exported text after the stripped upstream body and its tests verify byte-preserving content and
  skill-rank precedence. `plugin-openspec/src/host/skills.ts` delivers the Explore and delivery
  guidance separately at skill load. These are existing APIs and tests, not assumed future seams.
- **Boundaries and dependencies:** changes stay within the two plugin packages, their tests,
  metadata, the top-level README plugin row and generated copies. The only added declaration is a
  dev-only dependency on an already installed DSH package. Upstream `huashu-design`, the
  Remote agents package/change/demos and the project-level OpenSpec config are untouched.
- **Unresolved prerequisites:** none critical. The final wording must fit the 800-byte always-on
  rule and the raised 11,264-byte delivery guidance ceiling; implementation verifies both with
  tests, and no unverified mechanism is promised.
  The two active design changes already present on the branch must be preserved; if either is
  archived first, the apply branch is refreshed and the delta requirements are reconciled.

## Risks / Trade-offs

- **Every prompt pays for the interface rule** → keep it under 800 UTF-8 bytes and leave detailed
  methods to the on-demand skill contract; provide `alwaysOn: false`.
- **A local `huashu-design` override hides the detailed contract** → the always-on rule carries the
  minimum universal requirements independently of the skill and local overrides still win.
- **Guidance is not semantic enforcement** → user selection, independent integration audit and
  recorded GIF audit provide the human/quality gates; tests protect only delivery and budgets.
- **Mandatory three variants can become ceremonial or expensive** → one shared journey, scope
  variants to the affected fragment, require structural difference, and do not demand new variants
  for polish inside the chosen variant.
- **Delivery guidance already used 10,225 of 10,240 bytes** → raise its documented ceiling to
  11,264 bytes, restore the complete existing policy and new rules, and fail a test above the new
  ceiling; the asset loads only with the three task skills.
- **A defect found during GIF recording invalidates an earlier PASS** → treat that as the intended
  loop: repair, rerun checks, obtain a fresh integration PASS and re-record the final GIF before
  PR; never publish a known defect or stale recording.
- **Concurrent, unarchived design changes touch the same guidance** → apply on a fresh target
  branch, preserve their requirements, and refresh reviews whenever the reviewed base changes.

## Migration Plan

No persisted data or profile configuration migrates. Merge the source, generated and test changes
through the normal release flow; profiles receive them when the setup is updated. The new
always-on section can be disabled with `alwaysOn: false` (the skill remains available) or removed
by disabling/uninstalling the plugin row. Reverting the change restores the prior adapter text
and removes the section; no upstream bytes are changed by deployment or rollback.
