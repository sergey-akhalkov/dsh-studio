# Design

## Context

`@dsh-studio/plugin-session-tools` currently registers `OwnerAccessDock` into the session-scoped
`conversation.input.dock` slot. Its implementation is a small pill (`.dsh-owner-access-chip`) with
no width or centering, so in the live DSH composer stack it sits at the left edge of the chat
column, and its `.dsh-owner-access-popover` is absolutely positioned against the stretched wrapper
(`right: 0`), which places it over the right session sidebar. The owner wants the surface to read
as the same full-width dock family as Goal and Timeline, with revoke inside the panel and no
floating popover.

DSH's composer stack defines one width axis in `ConversationRoot.module.css`:
`--dsh-composer-side-clearance`, `--dsh-composer-dock-inset`, and
`--dsh-composer-card-max-width`. GoalBar, Timeline's `.timeline-dock-bar`, TodoPanel, QueueDock
and the OpenSpec life line use this axis. The archived owner consent prototype
(`2026-12-30-add-owner-spawn-consent/design/approved/`) shows the chip near the composer and a
popover; this change deliberately supersedes that presentation with the owner-selected inline
disclosure variant.

**Journey outcome:** unchanged. The owner sees active access near the composer, opens its details
to check target/remaining/usage/limits, and can revoke it; expiry or confirmed revocation hides the
dock; polling or revoke errors preserve the last known state with Retry. Only the placement,
disclosure, and action location change.

**Variants shown and owner choice:** three complete, clickable, product-native prototypes were
produced for the same journey and demo data (active, revoking, revoke error, stale/no connection,
revoked, expired):
- `design/demos/variant-a.html` — compact full-width status bar (Goal/Timeline density), inline
  limits subtitle, revoke in the row.
- `design/demos/variant-b.html` — always-expanded full-width details card, revoke at the bottom.
- `design/demos/variant-c.html` — compact full-width header with `Details` / `Collapse` inline
  disclosure; details grid, note, and revoke inside the panel.
The owner chose **variant C** ("C — Раскрывающаяся панель"). `design/approved/index.html` is a
copy of `variant-c.html`; `direction-approved.md` records the choice. Because a variant was chosen
by the owner before implementation, the plan does not proceed with other variants.

## Goals / Non-Goals

**Goals**

- Render the owner-access dock as a full-width composer-dock card aligned with Goal/Timeline
  geometry (width/max-width/margin) and the house elevated menu surface.
- Put revoke, target/remaining/usage/limits, and the descendant note inside the same inline card,
  revealed by a keyboard-accessible disclosure; remove the floating popover entirely.
- Keep the compact default to one header row (title, remaining, usage, Details toggle) and
  auto-expand for error/revoking feedback.
- Preserve all existing poller, revocation, expiry, session-switch, locator, and error-handling
  behavior.

**Non-Goals**

- No change to the owner consent approval card (`OwnerConsentApproval`), Host routes, grant rules,
  polling semantics, component registration/slot id/order, or other dock cards.
- No redesign of copies beyond the few new disclosure/detail labels.
- No new dependency or design-system token; use existing DSH variables and fallbacks.

## Decisions

### D1 — Full-width composer dock geometry and surface

Use the same geometry as the shipped Goal dock (`.dock` in `GoalBar.module.css`) and OpenSpec life
line: `.dsh-owner-access-dock` is `position: relative; isolation: isolate; box-sizing: border-box;
display: flex; flex-direction: column; width: calc(100% - 2 * var(--dsh-composer-side-clearance) -
4 * var(--dsh-composer-dock-inset)); max-width: calc(var(--dsh-composer-card-max-width) - 4 *
var(--dsh-composer-dock-inset)); margin: 0 auto;` with the elevated menu surface
(`border: 0; --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); border-radius:
var(--dsw-radius-md, 10px); box-shadow: var(--dsw-elevation-panel)` plus a `::before` layer with
`position: absolute; z-index: -1; inset: 0; border-radius: inherit; background:
var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); content: '';
pointer-events: none`). This matches the owner's "во всю ширину как Goal и Timeline" request and
the prototype's dock width.

### D2 — Compact header row

Header content follows variant C: a flex row (min-height 28px, gap 8px, padding around the card)
with the status dot (7px, success green; warn color when stale), title `Spawn access` (13px/24px,
weight 500, primary), inline meta showing remaining time and `spent / max` usage with tabular
numbers, a flexible spacer, and a borderless disclosure button at the right labelled `Details`
(RU: `Подробнее`) with a 13px chevron that rotates when open (label becomes `Collapse` / RU:
`Свернуть`). Tokens: secondary/tertiary labels, hover background `--dsw-alias-interactive-bg-hover`.

### D3 — Inline disclosure replaces the popover

`open` state defaults to false per session. The toggle flips it and sets `aria-expanded` /
`aria-controls` (id from `useId`); Escape while open collapses the panel. An effect expands the
panel when polling fails, revocation starts, or revoke fails; the owner can collapse it again and
the next failure/attempt expands it again. The body is rendered inside the same card, below a 1px
`--dsw-alias-border-l2` divider: a two-column detail grid (one column at narrow widths) with
`Target` (workspace · node), `Remaining`, `Used` (total / max), and `Limits` (up to 3 launches,
up to 2 active, 10 minutes), then the existing descendant note, then a footer with the
right-aligned `Revoke access` button (danger-outline style; disabled with `Revoking…` while in
flight). Error feedback (`status.pollError`/`status.revokeError` with a `Retry` link) renders as an
inline alert row with `role="alert"` inside the card, not a floating layer. The old
`.dsh-owner-access-popover`, close button and `right: 0` popover positioning are removed.

### D4 — Keep behavior and APIs intact

`OwnerAccessDock` keeps the same slot registration (id `dsh-studio-session-tools-owner-access`,
order 40, session injection), `createOwnerAccessPoller`, `ownerAccessUrl`/revoke routes, polling
cadence, local countdown, stale-response protection, and error/revoke state machine. Only the
component's disclosure state and rendered markup/CSS change. Existing English/Russian copy keys
stay; add `details.expand`, `details.collapse`, and `details.used` in both dictionaries.

### D5 — Tests and evidence

Extend `packages/plugin-session-tools/test/client/client.test.ts` with a built-bundle contract
regression asserting the new dock geometry (`--dsh-composer-side-clearance`,
`--dsh-composer-dock-inset`, card max-width, centered), elevated menu surface/`::before`,
presence of the inline disclosure/revoke markup and new dictionary labels, and absence of the old
popover layer. Existing registration, approval-card, poller and revoke tests must stay green.
Rendered evidence: live DSH Desktop capture of the fixed dock in both collapsed and expanded states
plus a light/dark or narrow check, and a sanitized GIF of toggle → expanded → revoking/revoked.

## Risks / Trade-offs

- The expanded details add ~140px above the composer while open; default stays one compact row and
  the owner can collapse it, matching the chosen prototype.
- Live DSH may style `conversation.input.dock` children via flex; `flex: none` and explicit width
  keep the card stable across viewport widths (checked in live session and narrow fixture).
- Using `var(--dsh-composer-*, fallback)` is unnecessary because the slot only renders inside the
  conversation composer where these variables are defined; tests can assert the shipped formulas.

## Migration Plan

No data migration. Rebuild `packages/plugin-session-tools/lib/client.js` and the setup-vendored
copy. Rollback restores the previous chip + popover CSS/markup and generated bundle.
