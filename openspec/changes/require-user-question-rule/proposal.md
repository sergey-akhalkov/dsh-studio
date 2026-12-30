# Proposal

## Why

The owner wants a general communication rule: when a question to the user offers choices, show realistic options with their consequences and a grounded recommendation with rationale. DSH's native `ask_user_question` card already supports this, but the setup's always-on `working-principles` contract only says "On material ambiguity ask one options question, recommended first, costs; verify facts" and is explicitly fallback-only. Explore-specific guidance reaches only Explore; Propose/Update/Apply receive a separate delivery rule; other sessions and workflows get neither. The owner chose one universal always-on rule in place of the Explore-only draft.

## What Changes

- Replace the question line in `packages/plugin-working-principles/assets/working-principles/contract.md` with one universal decision-question rule that applies in every workflow: use `ask_user_question` when callable, make the card self-contained with usually 2–3 verified options and their benefit/cost, put the recommended option first with `(Recommended)` and a rationale, invent no choices or recommendation, treat unsubmitted preselection, skip or `pending` as non-consent, fall back to the same structure as text when the tool is unavailable, and add no new approvals.
- Update `working-contract-fallback` requirements to distinguish the universal question rule from the fallback guardrails while keeping the existing 1,600-byte and 400-token limit.
- Update the working-principles prompt, budget and delivery tests, refresh plugin metadata descriptions, and regenerate the setup-vendored asset.
- Remove the Explore-only scope: do not edit `explore-context.md` or `delivery-guidance.md`. No runtime, UI, dependency or upstream DSH change. No BREAKING changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `working-contract-fallback`: the always-on section carries a universal decision-question rule for every workflow, with the remaining working contract still acting as fallback and within the existing budget.

## Impact

- `packages/plugin-working-principles/assets/working-principles/contract.md`
- `packages/plugin-working-principles/test/prompt.test.ts`, `budget.test.ts`, `skill-provider.test.ts`
- `packages/plugin-working-principles/package.json`, `packages/plugin-working-principles/locale/en.json`
- Regenerated `packages/setup/node_modules/@dsh-studio/plugin-working-principles/` files
- `openspec/specs/working-contract-fallback/spec.md` after spec sync
- Verification limit: text assertions prove the delivered guidance, its placement and its budget; they do not prove live model compliance. A manual check in a normal session, Explore and another active workflow remains necessary.
- Standalone `plugin-openspec` installations without `plugin-working-principles` do not receive this rule; `alwaysOn: false` and the session suspension also disable it.
