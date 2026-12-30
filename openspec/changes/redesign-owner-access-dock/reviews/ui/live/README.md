# Live DSH Desktop evidence — task 2.2 closure

- **Release**: `v11.0.0-rc137` (interim RC, `Hindsight-Interim-Release: owner-requested`, tag commit
  `2f05282fcd5b19ea421b76b829e38b663c19db38`). Market index lists `11.0.0-rc137` for
  `@dsh-studio/setup`; `pnpm dogfood` passed against a copy of the desktop profile.
- **Rollout**: desktop profile backed up to workspace `.tmp/profile-backup-rc137-20261230-233452`;
  released setup applied in-process via `plugin_manager` `install_bundle` with
  `github:sergey-akhalkov/dsh-studio#2f05282fcd5b19ea421b76b829e38b663c19db38&path:/packages/setup`.
  Live profile now has `@dsh-studio/setup` `11.0.0-rc137`; live
  `plugin-session-tools/lib/client.js` SHA-256
  `7525809588C6DAFA209FCD70BA1C0485D62C11782292EF62B3527076A93BFC76` (identical to the built/tested
  bundle), `dsh-owner-access-session-link` present and old `dsh-owner-access-popover` absent;
  `lib/owner-consent.js` includes `spawnedSessions`.
- **Live session**: existing root session `/openspec-explore Инструмент`
  (`session-0bb518bc-02d6-4aa6-b860-279bbdb6abe3`) called the real `root_sessions_spawn` with
  workspace `9499badb-c729-47af-9db1-fd709ee61510` and request id
  `live-rc137-verification-2026-12-30`; the real Host returned `outcome: accepted` and created
  child `session-ts-ad089e6b6ed0ab252b4e6ccb` (`campaign: owner-consent`, parent the session
  above). The live dock displayed the active grant with launched `1/3` and the real child title
  fallback `New session · 6ccb` (last four characters of the child id).
- **Harness**: DeepSeek Harness Desktop window `71109632` observed/operated through DSH CUA
  (`getApp`/`getWindows`/`getWindow`/`getScreenshot`/`click`) with background window-directed
  clicks. Screenshots were cropped to the composer dock region (600×520, or 640×320 for the child
  session placeholder) to exclude the sidebar and most of the transcript; the enlargement still
  contains a small adjacent conversation/progress fragment above the dock rows and the
  Goal/OpenSpec dock cards, and the child-session transition frame shows only the new-session
  placeholder (the child id is verified by the Host tool response, not visible in that cropped
  frame). Raw frames were removed. No credentials, tokens, or unrelated session content are
  tracked.

## Live frames

| Frame | Action / observation |
| --- | --- |
| `live-collapsed.png` | Real DSH Desktop composer with the new full-width dock aligned with the Goal/OpenSpec dock rows: green dot, `Spawn access`, `09:42 · Launches 1/3`, `Details` toggle; one compact row above the composer, no popover. |
| `live-expanded.png` | Real click on `Details`: toggle becomes `Collapse`; inline elevated card shows `Target dsh-setup · This PC`, `Expires in`, `Used 1 / 3`, `Limits Up to 3 launches · Up to 2 active sessions · 10 minutes`, `Spawned sessions` with local link `New session · 6ccb`, descendant note, and in-panel `Revoke access`. |
| `live-session-link-opened.png` | Real click on the spawned-session link `New session · 6ccb`: DSH navigated to the spawned child session (window title became `DeepSeek Harness`, sidebar selection moved to New Session as observed in the full window before cropping, and the new-session hero is shown in the cropped main area). Confirms real `uiWorkspace.openSession` navigation; returning to the original session restored the collapsed dock with the same active grant. |
| `live-revoking.png` | Real click on `Revoke access`: footer shows `Revoking…`, toggle and revoke buttons disabled, panel kept expanded while the Host revoke request is in flight. |
| `live-revoked.png` | After confirmed revoke: dock absent, normal composer and Goal/OpenSpec rows remain; no floating layer. |

## Feedback states not fault-injected in live Host

Network-fault feedback (`Access status is unavailable. Retry` after poll failure and
`Could not revoke access. Retry` after revoke failure, collapse while keeping alert visible, Retry
recovery/re-expansion) and narrow 390px layout were verified in the interactive production-CSS
fixture `reviews/ui/dock-fixture.html` and its captures (`dock-desktop-stale-expanded.png`,
`dock-desktop-stale.png`, `dock-desktop-recovered.png`, `dock-desktop-revoke-error-expanded.png`,
`dock-desktop-revoke-error.png`, `dock-desktop-revoking-retry.png`, `dock-narrow-*.png`) and
unit/poller tests, rather than by blocking the live Host network. Live revocation feedback
(revoking → revoked) was exercised against the real Host route.
