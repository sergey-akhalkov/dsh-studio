# GIF and delivery evidence

## Recording

- **Recording ID:** `252a172c-86a0-43cb-89d7-d30e591ddf3a`
- **Local file:** `D:\sa-gh\dsh-setup\.dsh\design\recordings\252a172c-86a0-43cb-89d7-d30e591ddf3a\recording.gif`
- **Metadata:** `1710×1390`, 24 fps requested, `21.71 s`, `5,080,370` bytes, native DSH
  window capture (`captureMethod: wgc-dsh-window`), presented cadence 17.19 fps
  (max gap 380 ms).
- **PR attachment:** [PR #79 visual evidence](https://github.com/sergey-akhalkov/dsh-studio/pull/79)
  embeds the uploaded asset at
  `https://github.com/user-attachments/assets/1be2c957-6df8-4157-bd9d-06ba8b7642cc`.

## What the GIF shows

Recorded on the live DSH Desktop after `@dsh-studio/setup` `11.0.0-rc66` was installed
in-process from the released commit `90a2ef7d7af5a8b9ea936576b885c3fe2fc88a05`.

- The Session row in the left sidebar is the invoking session
  (`Визуальные подсказки PR в OneDev`); the sidebar is filtered to that session so other
  session titles are not exposed.
- The real **Change requests** card in the Session panel contains the GitHub PR #79 and
  two live OneDev pull requests from `dev.mekhatronika.ru`.
- The live open OneDev PR #1 (`Application-Software/controller-gateway-service`) is expanded
  during the take and shows `No checks`, `Review required`, `No conflicts`, and
  `+15,882 −108`.
- A live merged OneDev PR (`Application-Software/MNC-Studio#1`, «Первая версия редактора PLC»)
  is shown as `Merged into main`.
- Pointer travel and a click open the card details; the right-sidebar preview of the invoking
  session remains visible throughout.

The open OneDev PR is existing live acceptance data. This change did not create a OneDev pull
request; its pull request is GitHub #79 (`sergey-akhalkov/dsh-studio`).

## Sanitization inspection

Frames at 0.5 s, 3 s, 6 s, 9 s, 14 s, and 21 s were inspected at full size. The GIF shows only
the invoking session and its task-related UI: no access tokens, credentials, private keys,
unrelated sessions, or unrelated workspaces. The change-request titles and diffstat are the
live OneDev evidence requested by task 2.4; no source-code diff was opened in the recording.
The sidebar search filter hides other session titles. The attached URL was verified in the PR
body after upload.

## Release and rollout

- PR #79 merged into `main` as `7a4a521cfcf4d56273b88ec1e5bbe0b2936dadf2`.
- Release commit `90a2ef7d7af5a8b9ea936576b885c3fe2fc88a05` (`release: v11.0.0-rc66`);
  tag `v11.0.0-rc66`; GitHub Release and published market index verified.
- `pnpm dogfood` passed on a copy of the live Desktop profile.
- Live profile backup:
  `C:\Users\Sergey\.dsh\.dsh-studio-backups\release-v11.0.0-rc66-20261228-032437\`.
- `plugin_manager` `install_bundle` reported `applied`; live profile dependency points to the
  release commit, `@dsh-studio/setup` is last in `dsh.profile.bundles`, installed
  `@dsh-studio/setup` and vendored OneDev plugin versions are `11.0.0-rc66`, and
  `plugin_manager` `list_bundles` reports `@dsh-studio/setup` enabled at `11.0.0-rc66`.
- The running Desktop loaded the new OneDev plugin in-process after
  `plugin_manager` `set_plugin` with `enabled: true`; the plugin's tools returned and the live
  OneDev PR binding record was written (`forge-session/binding`, `action: track`).
