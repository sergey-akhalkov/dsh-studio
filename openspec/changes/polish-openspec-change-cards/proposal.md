# Proposal

## Why

The OpenSpec changes list currently puts a `33/53 tasks` fraction in each card gutter and repeats
derived status words (`applying`, `complete`) with coloured dots under every summary. The fraction
is slower to scan than a percentage, the status words duplicate the group headings and the actions,
and the card carries competing visual layers. The owner asked directly for a completion percentage
on the left and for the `applying`/`complete` statuses to be removed.

## What Changes

- Replace the task fraction in active and archived change-card gutters with the percentage of
  completed tasks, rounded down so partial work never reads as 100%, and keep the exact
  completed/total counts in the gutter title and assistive text without a visible label under the
  percentage.
- Remove derived status labels and status dots from change cards and remove the derived status tag
  from active change detail headers; archived detail headers keep their archived tag and date.
- Keep the planning repair action as an explicit `Finish plan` button beside `tasks not written
  yet`, without a planning status label or dot.
- Polish the card with existing tokens and controls: a narrow centred percentage gutter, semantic
  progress colour, calmer spacing, a compact navigation row, and one emphasized enabled action.
- Restore the task total in the `tasks` navigation entry so the total remains visible after the
  gutter label is removed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-panel`: the change-card gutter, change status/summary/provenance, visual hierarchy, and
  change-card body requirements now use completion percentages and omit derived status labels.

## Impact

Only the OpenSpec plugin's client view, its CSS, the English panel label map, its tests, and the
generated client bundle and setup-vendored copy change. No Host route, CLI contract, persisted state,
or configuration changes.
