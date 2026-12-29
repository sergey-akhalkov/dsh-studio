# Design

## Context

The OpenSpec panel is one client module (`packages/plugin-openspec/src/client/index.tsx`) with its
style block and the shared helpers in `panel.ts`. `ChangeCard` renders active and archived change
rows from `ChangeRow`; the task counts and phases are already present, so the change is presentational
and needs no Host or wire change. The owner supplied a screenshot of the current Changes list and
directly asked for a completion percentage on the left and removal of the `applying`/`complete`
labels. No separate prototype or direction choice was requested; the implementation keeps the
existing card silhouette and house tokens.

## Goals / Non-Goals

**Goals**

- Make task completion readable at a glance as a percentage in the same fixed gutter.
- Remove derived status labels and dots from change cards and active detail headers.
- Keep the planning repair path and every existing navigation/action callback intact.
- Improve hierarchy with shipped tokens and primitives only.

**Non-Goals**

- No new Host field, read, persisted value, configuration, dependency, locale, or progress bar on a
  change card.
- No change to the change-detail progress bar, task checklist, capability views, history rows, or
  archive semantics.

## Decisions

**D1 — Percentage in the existing gutter, floored.** The gutter shows `Math.floor(done / total *
100)%` without a visible label, or a dash for no tasks. It keeps `completed/total tasks` in the
visible gutter's native title and in a visually hidden span inside the same gutter, while the
visible percentage is `aria-hidden`; a focused row therefore announces the exact counts through
its accessible name as well as showing the percentage. *Why:* the owner asked for the percentage
on the left and later asked to drop the `TASKS` caption; flooring guarantees that work in progress
never reads as 100%, while 100% appears only when every task is done. Percentages use
`--dsw-alias-state-business-primary` while in progress,
`--dsw-alias-state-success-primary` at 100%, and `--dsw-alias-label-tertiary` for the dash.

**D2 — No derived status words or dots on change cards.** Active cards no longer render a status
dot/label row; archived cards no longer render an `archived` row. Group headings (`In progress`,
`Complete`) and the enabled action already communicate the state, and the actions keep their
disabled-reason titles. *Why:* the owner asked to remove the status labels; removing the redundant
archived row keeps the card skeleton consistent across segments.

**D3 — Active detail headers drop the derived status tag.** The detail header keeps its progress
bar, purpose, update/commit facts, and action; an archived detail header keeps its `archived` tag
and archive date. *Why:* `applying`/`complete` should not reappear after opening a card, while the
archived tag and date remain useful provenance in a read-only tab.

**D4 — Planning is an action, not a status.** When tasks are not written, the only facts row shows
`tasks not written yet` beside a `Finish plan` text button using the existing repair callback and
warning tone. *Why:* the repair path stays discoverable without inventing another status label.

**D5 — Token-only polish.** The gutter becomes a centred 72px column with the shipped
`--dsw-font-m-18` token (16px/28px in the installed DSH host), no visible caption, and the
existing hairline divider. Card body
spacing stays on the existing padding/gap scale. Apply and Archive use the shipped `Button` with
`outline` for the enabled action and `ghost` for the disabled action. The `tasks` navigation entry
keeps its total count (`tasks N`) so the total remains visible after the caption is removed.
*Why:* aligns the card with the rest of the host, emphasizes the next action, and keeps the task
count discoverable without a caption under the percentage.

**D6 — Shared percentage gutter helper.** Active and archived cards call one helper for the
percentage markup and title; `phaseTone`/`phaseDot` stop being used and are removed with their
tests. `derivePhase`/`phaseOf`/`isComplete` stay because grouping, planning repair, and action
gating still need them.

## Risks / Trade-offs

- **Floored percentages understate progress by up to 1 point** → never falsely report completion;
  the exact fraction remains in the gutter title.
- **Removing detail status tags hides a quick status word** → the progress bar and enabled action
  still state the state, and the archived tag/date remain for archived detail.
- **A 0% change could look idle** → the informational colour still marks a ready-to-apply row, and
  its enabled `Apply` action is outlined.
- **Existing tests pinned the old labels and fraction** → tests are rewritten around percentage
  rounding, absence of status labels, and the planning action.

## Migration Plan

UI-only client change in a normal release. Rollback is reverting the commit; no data or stored
state is involved.

## Open Questions

None.
