# Rendered UI and interaction evidence

- first-run-1280: standalone banner; two local Git rows selected; non-Git row disabled unchecked; frequency weekly; computed next run shown; Save disabled until dirty.
- first-run-900: narrow layout keeps cards within viewport, no horizontal overflow, actions reachable with scroll.
- saved-1280: uncheck second repository, choose every two weeks, Save -> "Сохранено."; next run uses biweekly binding anchor from the saved rule.
- saved reload: explicit selection and biweekly frequency persisted across page reload; non-Git remains disabled.
- status-error-1280: status request returns HTTP 500 -> self-evident error with Retry button; saved config remains intact.
- status-recovered-1280: Retry after transient error reloads repositories and placement without losing the saved selection.
- placement-unavailable-1280: durable configured status with no placement service -> blocked banner, no local fallback, reason shown.
- placement-unknown-1280: corrupt durable placement record -> fail-closed unknown banner, no local fallback.
- placement-removed-1280: previously configured status without removal confirmation -> warning banner and explicit confirm-standalone action.
- placement-confirmed-1280: owner confirms standalone -> confirmation persisted by stable removal id, banner switches to standalone mode.
- escalations-1280: pending proven missed-run escalation is visible from settings without a later maintenance run, with occurrence, cause and incident key.
- keyboard: focus + Space toggled repository (true->false), ArrowDown changed frequency (monthly), Enter on focused Save persisted and showed "Сохранено."

Browser: Playwright Chromium (Edge channel), locale ru-RU, actual throwaway DSH Web host; fixture workspaces only; no credentials or real user data.
