# Proposal

## Why

The live owner-access surface in `@dsh-studio/plugin-session-tools` is a small chip pinned to the
composer column plus a separate floating popover. The owner reported two problems: the chip was
stuck to the left edge instead of matching the full composer-dock width used by Goal and Timeline,
and the popover overlapped the right session sidebar. The owner asked to redesign the surface as a
full-width dock row with the revoke action inside the panel and no separate floating popover.

Three complete interactive prototypes were shown to the owner under
`design/demos/variant-a.html`, `variant-b.html` and `variant-c.html` (with screenshots and a
comparison page). The owner selected **variant C — a compact, expandable inline panel**: a full-width
row like Goal with a `Details` / `Collapse` disclosure that expands the target, remaining time,
usage, limits, note, and `Revoke access` in place. The owner also asked for the expanded details to
link to the sessions spawned by this session, so the chosen variant adds a `Spawned sessions`
list inside the disclosure.

## What Changes

- Replace the narrow chip + floating popover with a full-width owner-access dock card on the shared
  composer-dock column: the same width/max-width/margin geometry and elevated menu surface used by
  the shipped Goal, Timeline, Todo and OpenSpec dock cards.
- Render a compact header row with the status dot, `Spawn access` title, remaining time and usage,
  and a `Details` / `Collapse` disclosure button (chevron rotates). No floating layer, no popover,
  no close button.
- Expand the details inline inside the same card: a two-column detail grid (target, remaining time,
  used / total, fixed limits; single column at narrow widths), a `Spawned sessions` list, the
  descendant note, and the `Revoke access` button. Collapse to the single header row when closed.
  Auto-expand when revocation starts or when a new poll/revoke failure appears; the error alert
  and its `Retry` action stay visible outside the collapsible body so the owner can collapse the
  details without losing feedback. While revocation is in flight the panel stays open and the
  disclosure is disabled.
- Extend the owner-access view returned by the Host's owner-only owner-access route with the
  sanitized direct child sessions spawned by that session under owner consent (`sessionId`,
  `nodeId`, `workspaceId`, `createdAt`). In the expanded panel, list them under `Spawned sessions`;
  local sessions are keyboard-accessible links that open that session through DSH's
  `uiWorkspace.openSession`, while children on a paired PC are shown with their node label as
  non-clickable entries because they do not exist in the local session list. When the owner has
  not spawned any sessions, the section is hidden.
- Keep every existing behavior unchanged: polling cadence, session-change reset, local expiry
  countdown, last-known-state on poll error, confirmed revocation hiding the panel, revoke error
  keeping the panel with Retry, stale-response protection, localization, and accessibility.
- Add the small localized labels needed by the new disclosure (`Details`, `Collapse`, `Used` in
  English and Russian, Russian `Использовано`), the `Spawned sessions` heading, and a localized
  fallback title for untitled sessions (`New session` / `Новая сессия` with a short id suffix when
  no title is known); reuse existing target/limits/descendants/revoke/error copy.
- Update the CSS/DOM contract regression test and rendered evidence for the new dock.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `owner-spawn-consent`: the delta spec updates "Active access visibility and recovery" (full-width
  inline disclosure dock showing spawned-session links; collapse/error feedback rules) and
  "Owner-wide owner-access routes" (the view includes the sanitized spawned direct child list).
  Grant rules, consent flow, polling/revocation semantics, and error recovery stay unchanged.

## Impact

- `packages/plugin-session-tools/src/client/index.tsx` (dock CSS, component markup/state, EN/RU
  dictionaries, optional `uiWorkspace.openSession` navigation), `packages/plugin-session-tools/src/host/types.ts`
  and `src/host/owner-consent.ts` (`OwnerAccessView.spawnedSessions`),
  `packages/plugin-session-tools/test/client/client.test.ts`,
  `packages/plugin-session-tools/test/host/owner-access.test.ts`,
  `packages/plugin-session-tools/test/host/owner-consent.test.ts`, generated
  `packages/plugin-session-tools/lib/client.js` and the setup-vendored copy.
- `packages/plugin-session-tools/README.md` if it names the popover interaction.
- No Host route, tool, grant, persisted state, configuration, dependency, or manifest change.
