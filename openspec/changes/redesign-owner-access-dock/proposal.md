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
usage, limits, note, and `Revoke access` in place.

## What Changes

- Replace the narrow chip + floating popover with a full-width owner-access dock card on the shared
  composer-dock column: the same width/max-width/margin geometry and elevated menu surface used by
  the shipped Goal, Timeline, Todo and OpenSpec dock cards.
- Render a compact header row with the status dot, `Spawn access` title, remaining time and usage,
  and a `Details` / `Collapse` disclosure button (chevron rotates). No floating layer, no popover,
  no close button.
- Expand the details inline inside the same card: a two-column detail grid (target, remaining time,
  used / total, fixed limits), the descendant note, and the `Revoke access` button. Collapse to the
  single header row when closed. Auto-expand when access polling fails, revoke starts, or revoke
  fails; keep the panel open while that feedback is shown and let the owner collapse it afterwards.
- Keep every existing behavior unchanged: polling cadence, session-change reset, local expiry
  countdown, last-known-state on poll error, confirmed revocation hiding the panel, revoke error
  keeping the panel with Retry, stale-response protection, localization, and accessibility.
- Add the small localized labels needed by the new disclosure (`Details`, `Collapse`, `Used` in
  English and Russian) and reuse existing target/limits/descendants/revoke/error copy.
- Update the CSS/DOM contract regression test and rendered evidence for the new dock.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `owner-spawn-consent`: the existing "Active access visibility and recovery" requirement already
  requires active access near the composer with remaining time, usage, target scope, and revoke.
  This change changes only the presentation of that existing surface (full-width dock with inline
  disclosure instead of chip + floating details); no scenario's observable behavior contract,
  Host route, grant rule, polling/revocation semantics, or error recovery changes. The archived
  owner consent spec stays authoritative; this change declares `skip_specs: true` as a UI
  presentation polish covered by the existing requirement.

## Impact

- `packages/plugin-session-tools/src/client/index.tsx` (dock CSS, component markup/state, EN/RU
  dictionaries), `packages/plugin-session-tools/test/client/client.test.ts`, generated
  `packages/plugin-session-tools/lib/client.js` and the setup-vendored copy.
- `packages/plugin-session-tools/README.md` if it names the popover interaction.
- No Host route, tool, grant, persisted state, configuration, dependency, or manifest change.
