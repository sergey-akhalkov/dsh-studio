# Design

## Context

See `proposal.md` — Why. The plan is based on `main` at `1ddb3249` (`11.0.0-rc123`) and installed DSH `0.4.0-rc.1`.

Current verified state:

- `@dsh-studio/plugin-working-principles` registers one default-on system-prompt section, `dsh-studio:working-principles`, at order 110. `alwaysOn: false` omits that section while keeping `verify-change`.
- Its asset `assets/working-principles/contract.md` is 1,198 bytes; the footer adds 138 bytes, so the rendered section is 1,336 bytes against the documented 1,600-byte and 400-token limit.
- The existing line `On material ambiguity ask one options question, recommended first, costs; verify facts.` is 89 bytes. The contract declares itself fallback-only; active workflow guidance wins.
- DSH `ask_user_question` is available to root agents and accepts `question`, `header`, options with `label` and `description`, and `multi_select`. The Web card renders descriptions, free text and skip, parses `(Recommended)` and its Chinese equivalent, preselects a recommended first option, and requires submission. Timed waits use 300 seconds in setup and return `pending` on expiry.
- The tool schema has no recommendation-detail field; the rationale must fit in `question`, and each option `description` is a one-sentence tradeoff.
- `explore-context.md` and `delivery-guidance.md` reach different subsets of workflows. After the owner's choice, the Explore-only draft is replaced by this universal rule; neither file is changed here.

## Goals / Non-Goals

**Goals:**

- Give the owner options, consequences and a grounded recommendation whenever a necessary question offers choices, in every workflow.
- Deliver the rule through the existing always-on section, with one source of truth and no duplicated rules in individual workflows.
- Keep the rule within the existing rendered budget.

**Non-Goals:**

- No runtime enforcement, new tool, UI change or upstream DSH change.
- No new plugin or second always-on section.
- No change to OpenSpec Explore, Propose, Update, Apply, Sync or Archive guidance.
- No requirement to ask additional questions or obtain extra approvals for already-authorized work.
- No claim that prompt text guarantees model compliance.

## Decisions

### D1. Put one universal rule in the working-principles contract

`plugin-working-principles` already delivers an always-on section to every session with the row active. Updating its question line costs no new wiring and reaches ordinary sessions and active workflows. A short rule in Explore only would leave the reported gap elsewhere; duplicating the rule across every workflow would drift; a new plugin or second section is unnecessary for one paragraph.

The contract is explicitly a fallback today, so the universal clause must be named as such rather than silently hoping workflows read it. Active workflow guidance remains authoritative when it forbids asking the user; otherwise the rule governs any question that is actually needed.

### D2. Separate the universal rule from fallback precedence

The contract starts with `Active workflow guidance wins; fallback.` The new bullet begins `Decision questions (all workflows)` and is referenced by the updated `working-contract-fallback` requirements as the universal exception to fallback precedence. The remaining scope, evidence, worktree, blocker, goal and Telegram rules stay fallback only.

The `alwaysOn: false` requirement is updated to remove the whole section, including the universal rule, while preserving `verify-change`. The footer remains the suspension notice.

### D3. Define the rule contents and markers

The replacement bullet is:

```text
- Decision questions (all workflows): use `ask_user_question` when callable; self-contained card, usually 2–3 verified options with benefit/cost, recommended first `(Recommended)` with rationale; invent no choices or recommendation; unsubmitted preselection/skip/pending is not consent; same structure in text if unavailable; no new approvals.
```

- `(Recommended)` stays English because the installed Web client recognizes that marker and its Chinese equivalent, not a localized Russian marker.
- Recommendation rationale lives in `question` because the installed tool schema exposes no separate detail field; each option description carries its benefit and cost.
- The rule names native cards when callable and preserves the same content as text when unavailable.
- The final clause prevents the rule from turning already-authorized technical choices into approval gates.

### D4. Fit the existing budget without changing the limit

Replace the 89-byte question line with the 345-byte rule. The raw contract becomes 1,454 bytes; with the 138-byte footer the rendered section is 1,592 bytes (398 estimated tokens), within 1,600 bytes and 400 tokens.

- Keep the `session-guidance` and `working-contract-fallback` rendered budget unchanged.
- Raise the raw-contract test cap in `budget.test.ts` from 1,200 to 1,460 bytes and keep the rendered 1,600-byte check in `skill-provider.test.ts`.
- Update `package.json` and `locale/en.json` descriptions to mention the universal decision-question rule alongside the fallback contract.
- Regenerate the setup-vendored package with `pnpm gen`.

### D5. Verify the delivered text and budget

Update `prompt.test.ts`, `budget.test.ts` and `skill-provider.test.ts` to assert the new wording, the universal scope, the non-consent and no-extra-approval clauses, the raw and rendered budgets, and the existing opt-out behavior. No runtime file changes are planned.

## Risks / Trade-offs

- **Prompt-only compliance** → The rule is explicit in the always-on section; a live session in ordinary work, Explore and another active workflow is still required. A stronger guarantee would need a DSH mechanism outside this change.
- **Standalone OpenSpec or disabled general guidance** → A standalone `plugin-openspec` install without `plugin-working-principles`, `alwaysOn: false`, or `stop working principles` does not receive the rule. This is the cost of one centralized source; direct plugin packaging is unchanged.
- **Tight budget** → Only 8 bytes remain under the rendered limit; any future edit must trim or justify a budget change. Tests report measured sizes.
- **Over-asking** → The rule applies only to decision questions that are needed and explicitly adds no approvals; it does not require confirming routine technical choices.
- **Long cards** → Usually 2–3 options with one-sentence benefit/cost descriptions and a short rationale keep the card compact.
- **Timed wait** → A 300-second timeout returns `pending`; the rule states it is not consent and the card stays answerable.

## Migration Plan

No data or API migration. The updated asset ships in the plugin release and the setup-vendored copy is regenerated. Rollback restores the previous contract text only.
