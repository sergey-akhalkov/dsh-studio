# Proposal

## Why

The owner wants a general communication rule: when a question to the user offers choices, show realistic options with their consequences and a grounded recommendation with rationale. DSH's native `ask_user_question` card already supports this, but the setup's always-on `working-principles` contract only says "On material ambiguity ask one options question, recommended first, costs; verify facts" and is explicitly fallback-only. Explore-specific guidance reaches only Explore; Propose/Update/Apply receive a separate delivery rule; other sessions and workflows get neither. The owner chose one universal always-on rule in place of the Explore-only draft.

## What Changes

- Replace the question line in `packages/plugin-working-principles/assets/working-principles/contract.md` and state in the delivered text that the decision-question rule applies in every workflow and governs presentation of questions that the active workflow allows. The rule requires `ask_user_question` when callable, a self-contained card, one focused question (or a user-requested batch), verified realistic options with benefit/cost when real options exist, a grounded recommended first option with `(Recommended)` and rationale when supported, `multi_select` only for combinable choices, free text for unlisted choices, no invented options or recommendation, no answer or consent from unsubmitted preselection, skip or `pending`, the same structure as text without the tool, and no new approvals. Open-ended or ungrounded questions omit options or recommendation instead of inventing them.
- Update `working-contract-fallback` and `session-guidance` requirements to distinguish the universal question rule from the fallback guardrails and to raise the working-principles rendered budget from 1,600 bytes and 400 estimated tokens to 2,000 bytes and 500 estimated tokens (owner-approved on 2026-12-30).
- Update the working-principles prompt, budget and delivery tests, refresh plugin metadata descriptions, and regenerate the setup-vendored asset.
- Record the owner's explicit UX exception: the existing DSH question card is the approved reference, no new journey variants or GIF are required for this guidance-only change, and no UI code changes. Record the owner's scope and budget choices in `design.md`.
- Remove the Explore-only scope: do not edit `explore-context.md` or `delivery-guidance.md`. No runtime, UI, dependency or upstream DSH change. No BREAKING changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `working-contract-fallback`: the always-on section carries a universal decision-question rule for every workflow, with the remaining working contract still acting as fallback and within the updated budget.
- `session-guidance`: the documented working-principles always-on budget becomes 2,000 UTF-8 bytes and 500 estimated tokens with footer.

## Impact

- `packages/plugin-working-principles/assets/working-principles/contract.md`
- `packages/plugin-working-principles/test/prompt.test.ts`, `budget.test.ts`, `skill-provider.test.ts`
- `packages/plugin-working-principles/package.json`, `packages/plugin-working-principles/locale/en.json`
- Regenerated `packages/setup/node_modules/@dsh-studio/plugin-working-principles/` files
- `openspec/specs/working-contract-fallback/spec.md` and `openspec/specs/session-guidance/spec.md` after spec sync
- Verification limit: text assertions prove the delivered guidance, its placement and its budget; they do not prove live model compliance. A manual check in a normal session, Explore and another active workflow remains necessary.
- Standalone `plugin-openspec` installations without `plugin-working-principles` do not receive this rule; `alwaysOn: false` and the session suspension also disable it.
