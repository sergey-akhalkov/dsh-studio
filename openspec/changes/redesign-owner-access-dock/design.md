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
The owner chose **variant C** ("C — Раскрывающаяся панель") and then asked for links to spawned
sessions inside `Details` ("в Подробнее не хватает ссылок на заспавненные сессии"). The chosen
prototype was extended with a `Заспавненные сессии` list in the expanded body; the compact header
and dock height remain those of variant C (matching Goal/Timeline rows).
`design/approved/index.html` is a copy of `variant-c.html`; `direction-approved.md` records the
choice and the follow-up addition. Because a variant was chosen by the owner before
implementation, the plan does not proceed with other variants.

## Goals / Non-Goals

**Goals**

- Render the owner-access dock as a full-width composer-dock card aligned with Goal/Timeline
  geometry (width/max-width/margin) and the house elevated menu surface.
- Put revoke, target/remaining/usage/limits, and the descendant note inside the same inline card,
  revealed by a keyboard-accessible disclosure; remove the floating popover entirely.
- Keep the compact default to one header row (title, remaining, usage, Details toggle) and
  auto-expand for error/revoking feedback; keep error feedback visible outside the collapsible
  body.
- List the sessions spawned under this owner consent in the expanded details, with local sessions
  opening through DSH's `uiWorkspace.openSession`.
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

`open` state defaults to false per session and resets when the session changes. The toggle flips
it and sets `aria-expanded` / `aria-controls` (id from `useId`); while `revoking` is true the
toggle is disabled and the panel stays expanded. Escape while open and not revoking collapses the
body and returns focus to the toggle. An effect auto-expands the body when revocation starts and
when a new poll failure or revoke failure is observed; it does not auto-expand again on every
timer tick while the same error persists. For `stale` and revoke-error states the owner may
collapse the body, but the inline alert row (`role="alert"`, message and `Retry` action) is
rendered inside the card **outside** the collapsible body, so the error and recovery action stay
visible. Clicking `Retry` on a revoke error starts revocation, which auto-expands the body and
disables the toggle; successful polling clears the stale error and a later new failure expands
the body again. The body, when expanded, renders inside the same card below a 1px
`--dsw-alias-border-l2` divider: a two-column detail grid (`.owner-b-details`, one column at
max-width 720px via a media rule with sufficient specificity to beat `.owner-c-body
.owner-b-details`) with `Target` (workspace · node), `Remaining`, `Used` (total / max), and
`Limits` (up to 3 launches, up to 2 active, 10 minutes); the spawned-sessions list (D6); the
existing descendant note; and a footer with the right-aligned `Revoke access` button
(danger-outline style; disabled with `Revoking…` while in flight). The old
`.dsh-owner-access-popover`, close button and `right: 0` popover positioning are removed.

### D4 — Keep behavior and APIs intact

`OwnerAccessDock` keeps the same slot registration (id `dsh-studio-session-tools-owner-access`,
order 40, session injection), `createOwnerAccessPoller`, `ownerAccessUrl`/revoke routes, polling
cadence, local countdown, stale-response protection, and error/revoke state machine. Only the
component's disclosure state, rendered markup/CSS, and link navigation change. Existing
English/Russian copy keys stay; add `details.expand`, `details.collapse`, `details.used`
(`Details`/`Collapse`/`Used`; `Подробнее`/`Свернуть`/`Использовано`), `details.sessions`
(`Spawned sessions`/`Заспавненные сессии`), `details.sessionUntitled`
(`New session`/`Новая сессия`), and `details.openSession` (`Open session`/`Открыть сессию`).

### D5 — Spawned-session links from the Host view to the client

Extend `OwnerAccessView` (`packages/plugin-session-tools/src/host/types.ts`) with
`spawnedSessions: readonly OwnerAccessSpawnedSession[]`, where each entry has only `sessionId`,
`nodeId`, `workspaceId`, and `createdAt`. `OwnerConsentService.view(sessionId)` builds the list
from `authority.lineageChildren(grant.sessionId)` filtered to direct children with
`campaign === OWNER_CONSENT_CAMPAIGN` (so automation/child grants and other sessions are never
exposed). The existing owner-only owner-access route returns it in the same `grant` object; no new
route or mutation is added. The client resolves a local session's title from DSH's session list
when available; otherwise it displays the localized `New session` fallback plus a short id suffix
(last four characters) so several untitled children stay distinguishable. Local entries render as
keyboard-accessible buttons styled as links; clicking calls `uiWorkspace.openSession(sessionId)`
obtained optionally through `ctx.get('uiWorkspace')` (not added to the plugin's required
`inject` list; if the service is unavailable, render the title as plain text rather than a dead
link). Children whose `nodeId !== 'local'` render as non-clickable text with the node label,
because paired-PC sessions are not in the local session list. If the list is empty, the
`Spawned sessions` block is omitted.

### D6 — Tests and evidence

Extend `packages/plugin-session-tools/test/client/client.test.ts` with a built-bundle contract
regression asserting the new dock geometry (`--dsh-composer-side-clearance`,
`--dsh-composer-dock-inset`, card max-width, centered), elevated menu surface/`::before`,
presence of the inline disclosure/revoke markup, new dictionary labels (including `Использовано`),
the spawned-session list rendering (local link calls injected `openSession`, untitled fallback,
remote child non-link, hidden when empty), and absence of the old popover layer. Extend
`test/host/owner-access.test.ts` and/or `test/host/owner-consent.test.ts` to assert the route view
includes only the selected session's direct owner-consent children with sanitized fields and
excludes automation/child-campaign children. Existing registration, approval-card, poller, revoke
and grant tests must stay green. Rendered evidence: live DSH Desktop capture of the fixed dock in
collapsed and expanded states (including the spawned-session links) plus required narrow-width
evidence (local fixture with real viewport emulation is acceptable if live narrow capture is
unavailable), and a sanitized GIF of toggle → expanded → revoking/revoked and error/retry.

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
