# Design

## Context

See `proposal.md` — Why. The plan is based on `main` at `eb78eab4d` (`11.0.0-rc123`) with pinned DSH `0.4.0-rc.2`; the machine's hosted runtime remains DSH `0.4.0-rc.1`.

Current verified state:

- `@dsh-studio/plugin-working-principles` registers one default-on system-prompt section, `dsh-studio:working-principles`, at order 110. `alwaysOn: false` omits that section while keeping `verify-change`.
- Its asset `assets/working-principles/contract.md` is 1,198 bytes; the footer adds 138 bytes, so the rendered section is 1,336 bytes against the documented 1,600-byte and 400-token limit.
- The existing line `On material ambiguity ask one options question, recommended first, costs; verify facts.` is 89 bytes. The contract declares itself fallback-only; active workflow guidance wins.
- `explore-context.md` and `delivery-guidance.md` reach different subsets of workflows. After the owner's choice, the Explore-only draft is replaced by this universal rule; neither file is changed here.

### Platform evidence (DSH 0.4.0-rc.2 and installed 0.4.0-rc.1)

The mechanism is verified against the pinned DSH 0.4.0-rc.2 package sources fetched read-only for review and the installed 0.4.0-rc.1 runtime; the same symbols and question-card contract are present in both:

- `@deepseek-ai/dsh-tool-ask-user@0.4.0-rc.2` `src/index.ts` and `src/timed.ts`: `ask_user_question` accepts `id`, `question`, `header`, `options[{label, description}]`, `multi_select` and `timeout`; the schema imposes no maximum option count. The description tells the model to put a recommended option first with `(Recommended)`, describes a skipped answer, and says a timed `pending` result is not an answer.
- `@deepseek-ai/dsh-user-questions@0.4.0-rc.2` `src/types.ts`: single-select `custom` replaces the selected label; multi-select `custom` may supplement selections; a skipped item has empty `selected` and no `custom`. The service type has an optional `detail` field, but the tool schema does not expose it, so the recommendation rationale must fit in `question`.
- `@deepseek-ai/dsh-client-ui-user-questions@0.4.0-rc.2` `src/client/QuestionComposer.tsx`: `parseRecommendedLabel` recognizes `(Recommended)` and `(推荐)`; `recommendedOptions` preselects the marked first single-select option or marked multi-select options; the Web card renders descriptions, accepts free text and skip, requires submission, and shows a timed countdown. Its README documents these states.
- `packages/plugin-question-timeout/src/host/index.ts` derives the timed ask-user row; `packages/setup/defaults.yml` sets the foreground wait to 300 seconds.

Unresolved assumption: live model compliance with prompt text cannot be proven by repository tests; a manual smoke check is still required. No missing platform capability was found.

## Owner decisions

Recorded from the session's DSH `ask_user_question` card answers on 2026-12-30:

- **Scope:** the owner selected the option to replace the Explore-only draft with the general always-on `working-principles` contract.
- **UX reference:** the owner selected the option to accept the existing DSH question card as the approved reference, with no new journey variants or GIF for this guidance-only change. The existing shipped card is the reference; no UI code changes.
- **Budget:** the owner selected raising the working-principles rendered budget from 1,600 bytes and 400 estimated tokens to 2,000 bytes and 500 estimated tokens.

## Goals / Non-Goals

**Goals:**

- Give the owner options, consequences and a grounded recommendation whenever a necessary question offers choices, in every workflow.
- Deliver the rule through the existing always-on section, with one source of truth and no duplicated rules in individual workflows.
- Express precedence and open-ended cases explicitly in the delivered text and keep it within the owner-approved budget.

**Non-Goals:**

- No runtime enforcement, new tool, UI design change or upstream DSH change.
- No new plugin or second always-on section.
- No change to OpenSpec Explore, Propose, Update, Apply, Sync or Archive guidance.
- No requirement to ask additional questions or obtain extra approvals for already-authorized work.
- No claim that prompt text guarantees model compliance.

## Decisions

### D1. Put one universal rule in the working-principles contract

`plugin-working-principles` already delivers an always-on section to every session with the row active. Updating its question line costs no new wiring and reaches ordinary sessions and active workflows. A short rule in Explore only would leave the reported gap elsewhere; duplicating the rule across every workflow would drift; a new plugin or second section is unnecessary for one paragraph.

### D2. State precedence and open cases in the delivered text

The first line becomes:

```text
Active workflow guidance wins; fallback, except the decision-question rule below applies in every workflow and governs presentation of allowed questions.
```

The delivered bullet itself requires one focused question when an unverifiable choice changes scope or acceptance, and states that the active workflow decides whether a question is allowed while the universal rule governs its presentation. The design does not rely on an unstated exception.

When no verified options exist, the question is asked through the card without options; when no grounded recommendation exists, the recommendation is omitted and the guidance may state why the user must choose. A free-text answer can cover an unlisted option. No option or recommendation is invented.

### D3. Define the rule contents and markers

The replacement bullet is:

```text
- Decisions: an unverifiable choice changing scope or acceptance requires one focused question. Use `ask_user_question` when callable; self-contained card (user-requested batches may carry several). For real options, list usually 2–3 verified options with benefit/cost; if a recommendation is grounded, put it first with `(Recommended)` and rationale; omit ungrounded options or recommendation and invent neither. `multi_select` only for combinable choices; free text for unlisted. Unsubmitted preselection, skip or `pending` is not an answer or consent. Text fallback keeps the same structure; no new approvals.
```

- `(Recommended)` stays English because the installed Web client recognizes that marker and its Chinese equivalent, not a localized Russian marker.
- Recommendation rationale lives in `question` because the installed tool schema exposes no separate detail field; each option description carries its benefit and cost.
- A material ambiguity explicitly triggers one focused question; known options without a grounded recommendation are still listed with their benefit and cost, while the recommendation is omitted; open-ended questions omit ungrounded parts.
- `multi_select` is limited to combinable choices, a user-requested batch may carry several questions, and `pending` is explicitly neither an answer nor consent.
- The final clause prevents the rule from turning already-authorized technical choices into approval gates.

### D4. Use the owner-approved budget and update both budget specifications

Replace the old first line (40 bytes) and question line (89 bytes) with the new precedence line and 614-byte rule. The raw contract becomes 1,836 bytes; with the 138-byte footer the rendered section is 1,974 bytes (493.5 estimated tokens), within the owner-approved 2,000 bytes and 500 tokens.

- Update both `working-contract-fallback` and `session-guidance` requirements to document the 2,000-byte/500-token budget.
- Raise the raw-contract test cap in `budget.test.ts` from 1,200 to 1,860 bytes and the rendered check in `skill-provider.test.ts` from 1,600 to 2,000 bytes.
- Update `package.json` and `locale/en.json` descriptions to mention the universal decision-question rule alongside the fallback contract.
- Regenerate the setup-vendored package with `pnpm gen`.

### D5. Verify the delivered text and budget

Update `prompt.test.ts`, `budget.test.ts` and `skill-provider.test.ts` to assert the explicit precedence line, universal scope, the material-ambiguity trigger, one focused question, options with benefit/cost, conditional `(Recommended)` recommendation and rationale, known options without a grounded recommendation, open-ended/ungrounded questions without invented choices, `multi_select` restriction, pending as neither an answer nor consent, text fallback, no extra approvals, the raw 1,860-byte cap, the rendered 2,000-byte/500-token cap and opt-out behavior. No runtime source changes are planned.

## Risks / Trade-offs

- **Prompt-only compliance** → The rule is explicit in the always-on section; a live session in ordinary work, Explore and another active workflow is still required. A stronger guarantee would need a DSH mechanism outside this change.
- **Standalone OpenSpec or disabled general guidance** → A standalone `plugin-openspec` install without `plugin-working-principles`, `alwaysOn: false`, or `stop working principles` does not receive the rule. This is the cost of one centralized source; direct plugin packaging is unchanged.
- **Budget growth** → The owner approved +400 bytes/+100 tokens per session; 1,974/2,000 bytes and 493.5/500 tokens leave limited headroom. Tests report measured sizes.
- **Over-asking** → The rule applies only to decision questions that are needed and explicitly adds no approvals; it does not require confirming routine technical choices.
- **Long cards** → Usually 2–3 options with one-sentence benefit/cost descriptions and a short rationale keep the card compact.
- **Timed wait** → A 300-second timeout returns `pending`; the rule states it is not an answer or consent and the card stays answerable.

## Migration Plan

No data or API migration. The updated asset ships in the plugin release and the setup-vendored copy is regenerated. Rollback restores the previous contract text and budget numbers only. The owner-approved UX reference exception and budget choice are recorded above; no prototype or GIF is produced for this change.
