# Design

## Context

The owner supplied a screenshot of the OpenSpec life line directly below the Timeline dock bar in
the composer stack and asked for the OpenSpec block to match Timeline in style and width.

DSH's shipped Timeline dock (`.timeline-dock` / `.timeline-dock-bar`) and the house multi-row
dock cards (GoalBar, TodoPanel, QueueDock, WorktreeProgress) share one geometry and surface
language: outer width `calc(100% - 2 * --dsh-composer-side-clearance - 4 * --dsh-composer-dock-inset)`,
content max-width `calc(--dsh-composer-card-max-width - 4 * --dsh-composer-dock-inset)`,
`margin: 0 auto`, an elevated menu surface (`--dsw-elevation-panel`,
`--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)`, `--dsw-specific-menu` with
`--dsw-menu-backdrop-filter`), and 13px/20px dock typography. The OpenSpec life line currently
computes its width from only the side clearance, uses a flat bordered `bg-layer-1` surface with
12px type, and adds a 6px bottom margin.

**Journey outcome:** unchanged. Entry (Explore/Propose), actors, seven phases, status/next-action
states, waits, handoffs, actions, and recovery are unchanged. Only the outer dock card's width,
surface, and dock typography change.

**Approved reference:** `design/approved/owner-request.png` is the owner's request screenshot
showing the Timeline dock bar directly above the OpenSpec life line; the reference surface is the
shipped Timeline composer dock bar and the house composer-dock family described above. The owner
asked for the OpenSpec block to match Timeline in style and width, which approves matching that
existing surface. This is visual polish without a new UX journey, so no new journey variants or
new approved prototype are required.

## Goals / Non-Goals

**Goals**

- Match Timeline composer-dock width and max-width exactly, including the composer dock insets.
- Match the elevated menu surface, border, radius, shadow, and 13px/20px typography of Timeline.
- Preserve every existing child row, phase mark, badge, action, and state style.

**Non-Goals**

- No change to phase derivation, Host admission, copy, locale, routes, actions, panel, Timeline
  plugin, or other dock cards.
- No new layout, collapse, or single-line redesign of the life line content.

## Decisions

### D1 — Match composer dock geometry exactly

Set `.dsh-openspec-lifeline` to
`width: calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset))`,
`max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset))`, and
`margin: 0 auto`. This matches Timeline's `.timeline-dock` / `.timeline-dock-bar` pair in one
element; the existing 6px stack gap supplies spacing without an extra bottom margin.

### D2 — Adopt the elevated menu surface and dock typography

Use `position: relative; isolation: isolate`, `border: 0`,
`--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)`, `border-radius: var(--dsw-radius-md)`,
`box-shadow: var(--dsw-elevation-panel)`, and a `::before` layer with `position: absolute`,
`content: ''`, `inset: 0`,
`border-radius: inherit`, `z-index: -1`, `background: var(--dsw-specific-menu)`,
`backdrop-filter: var(--dsw-menu-backdrop-filter)`, and `pointer-events: none`. Set the card to
13px/20px and the brand label to weight 500. No new colours or invented tokens.

### D3 — Keep content layout and spacing

Keep the existing `display: flex; flex-direction: column; gap: 6px; padding: 8px 12px` and every
content, action, and state descendant rule unchanged, except the `.dsh-openspec-lifeline-brand`
`font-weight` change from 600 to 500 specified in D2. Multi-row content stays legible and no
behavior changes.

## Risks / Trade-offs

- The multi-row life line remains taller than Timeline's single 36px bar; matching width, surface,
  and typography aligns the family without hiding phases or actions.
- The existing test only checked that the style tag contains `.dsh-openspec-lifeline`; add a focused
  `PANEL_CSS` contract test for the width formula, elevated surface, and typography.

## Migration Plan

No data migration. Rebuild `lib/client.js` and the vendored setup copy. Rollback restores the
previous `.dsh-openspec-lifeline` CSS block and generated bundle.
