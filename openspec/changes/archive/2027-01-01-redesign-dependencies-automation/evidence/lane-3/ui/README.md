# Dependencies settings UI evidence

Captured from a real throwaway DSH Web Host (installed CLI, DSH 0.4.0-rc.1) with the built
Dependencies bundle linked into an isolated profile. Browser: Playwright Chromium (Edge channel),
locale `ru-RU`, viewport 1280×1150/1300 and 900×1150. Only synthetic fixture workspaces and fake
placement/escalation state were used; no real credentials, sessions, or private data.

Screenshots were captured from the final tree after the settings page fixes (no duplicate hero,
localized placement reasons, draft sync when config arrives after status, and removal of path
literals from tracked tests):

- `first-run-1280.png` / `first-run-900.png` — first run, all local Git repositories selected,
  non-Git disabled, standalone banner, weekly default and computed next run.
- `saved-1280.png` / `saved-900.png` — subset selection and every-two-weeks frequency saved.
- `status-error-1280.png` / `status-recovered-1280.png` — status HTTP 500 error with retry, then
  recovery without losing the saved selection.
- `placement-unavailable-1280.png` / `placement-unavailable-900.png` — configured cluster without
  placement service, blocked with reason.
- `placement-unknown-1280.png` — corrupt durable placement record, fail-closed unknown banner.
- `placement-removed-1280.png` / `placement-confirmed-1280.png` — previously configured removal
  requires explicit standalone confirmation; confirmed state switches to standalone.
- `escalations-1280.png` — pending proven missed-run escalation visible from settings.
- `keyboard-saved-1280.png` — Space toggled a repository, keyboard changed frequency, Enter saved.

`interaction-notes.md` records the interaction sequence. `first-time-flow.gif` records the
sanitized first-time-user flow: Plugins → Dependencies → Configure → select one repository →
choose every two weeks → Save → reload showing persisted selection and frequency.
