# Proposal

## Why

`pnpm dev` replaces the development profile patch from the Desktop patch on every launch. The Web
page writes its language preference and the preview-notice acknowledgement into that development
patch, so the next launch erases both: the page falls back to the browser language and the notice
appears again. Desktop cannot seed these two values because its native shell does not register the
Web welcome notice and has no explicit locale value to copy. The owner wants Desktop settings to
keep flowing into the Web host without losing these browser-owned choices.

## What Changes

- Keep the current Desktop patch as the base on every start and let an explicit Desktop value win.
- When the Desktop patch has no value for the browser-owned `locale.preference` or
  `ui-settings-general.welcomeNoticeVersion`, carry that single field from the previous development
  patch into the new base.
- Carry only those exact row/name/field pairs. Other development-only entries and configuration are
  still replaced by the Desktop copy; without a Desktop profile the existing fallback is unchanged.
- Add unit coverage and update the development-loop documentation.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-loop`: the fresh Desktop settings mirror retains two browser-owned Web fields when Desktop
  supplies no value for them.

## Impact

- `scripts/lib/dev-loop.ts`, `scripts/test/dev-loop.test.ts`.
- `docs/plugins.md`.
- No change to Desktop files, plugin packages, setup composition, or dependencies.
