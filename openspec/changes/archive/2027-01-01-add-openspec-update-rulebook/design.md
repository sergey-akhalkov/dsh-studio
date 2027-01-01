# Design

## Context

`openspec/changes/add-openspec-update-polish` delivered `assets/guidance/update-polish.md` and
appended it only to the loaded `openspec-update-change` skill after delivery guidance and
reviewer routing. `buildOpenSpecRulebook` in `src/host/rulebook.ts` still returns four workflows
(Explore, Propose, Apply, Archive), and the client-facing `RulebookWorkflowInfo.id` union has the
same four values. The plugin row summary in `src/client/index.tsx` still says
`Managed rules for Explore, Propose, Apply, and Archive · read-only`. The settings UI renders
whatever workflow cards the rules route returns, so the missing section is a data and type gap,
plus the summary copy.

## Goals / Non-Goals

**Goals:**

- Make the Update workflow visible in the plugin's read-only OpenSpec rulebook with its skill,
  command, plugin-managed instructions summary and safeguards.
- Keep the rulebook accurate to the delivered guidance: it describes the customization-derived
  audit and plan-only polish, not a duplicated policy list.
- Update host/client types, row summary and tests without touching skill delivery or adding a
  panel action.

**Non-Goals:**

- No new panel toolbar button, composer draft insertion, archive or apply behavior.
- No change to OpenSpec skill delivery, reviewer routing, runtime acquisition, configuration or
  the update-polish guidance content.
- No change to the `OFFICIAL_WORKFLOWS` panel availability check; Update remains a chat command
  shown by the rulebook rather than a panel button.

## Decisions

### D1. Add Update between Propose and Apply

Extend `RulebookWorkflowId` and the client `RulebookWorkflowInfo.id` union with `update`.
Return the Update entry from `buildOpenSpecRulebook` in lifecycle order: Explore, Propose, Update,
Apply, Archive. Use `label: 'Update'`, `skill: 'openspec-update-change'`, `custom: true`, and
`draft: '/openspec-update-change <name>'`. There is no panel button; a note states that the
command is entered in chat, so the existing "Panel draft" field is informational and not a panel
action.

### D2. Summarize the delivered update-polish rules

Set the Update instructions to a concise summary of the loaded behavior: the official skill
receives delivery guidance, generated reviewer routing and update-polish; for a selected change
including `/openspec-update-change <name>` it audits against the current loaded customizations,
reports `met`/`missing`/`stale`/`not applicable`/`blocked` gaps, and after confirmation polishes
planning artifacts one at a time; it may create missing required planning artifacts, an
already-approved tracked reference and the spec-review record when customizations and schema
allow; it never edits code, runs implementation or execution reviews, captures evidence or
fabricates verdicts, and hands remaining work to Apply; material edits require a fresh
independent spec review with its true verdict recorded. Notes cover load order, the
customization-derived checklist, accepted-spec mapping without accepted-spec edits, no panel
button and the plan-only boundary.

### D3. Client summary, tests and generated output

Change the `rulebook.summary` translation to include Update and synchronize the test translation
stub. Extend `test/rulebook.test.ts` to expect five workflows in lifecycle order, assert every
Update field, instructions clause and note, and update its workflow-length assertions from 4 to
5. Extend the panel rendering test with an Update workflow object and assert the command and
plugin-managed text render, and assert the `view: 'summary'` row summary names Update. Run the
focused rulebook and panel suites, rebuild compiled output and regenerate setup-vendored copies.

### D4. Rendered evidence before review and a real GIF record

Conformance captures and inspects real rendered settings frames of the Update card on the final
tree in a sanitized throwaway `DSH_HOME` or dev host, storing them with commit, viewport/theme and
scenario under the change reviews directory. Integration review verifies that evidence before
PASS. A recorded, inspected GIF of the visible Update card is required for the visible change; if
no genuine GIF can be produced, the GIF task stays open with the concrete reason or an explicit
owner exception instead of substituting a single frame.

## Risks / Trade-offs

- The rulebook labels the field "Panel draft"; for Update it is a chat command with no panel
  button. A note states this explicitly without adding a new UI control.
- The Update summary describes the current delivered procedure; if update-polish changes later,
  this summary may need a follow-up edit. Keeping it close to the delivered guidance and testing
  its key clauses makes drift visible.
- No visible layout change beyond one additional card in the existing workflow list; the GIF
  evidence task exercises the settings page on a throwaway profile.

## Migration Plan

No data migration. Rebuild `lib/client.js`, `lib/rulebook.js` and `lib/rulebook.d.ts`, regenerate
setup-vendored copies, and apply the released setup in-process through `plugin_manager`
`install_bundle` after release so the settings page reads the new workflow entry without a
manual restart or reload.
