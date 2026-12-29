# GIF Evidence

- **Artifact**: `openspec/changes/add-openspec-update-rulebook/reviews/rulebook-update.gif`
- **Artifact metadata**: 1424×849, 2 frames (1,400 ms and 2,600 ms, loop 0), 164,443 bytes,
  SHA-256 `5641040a277a1a396f7809d74a492ed53048a4a824205d401f0406f66a7101e2`.
- **Frames**: `reviews/ui/rulebook-update-context.png`,
  `reviews/ui/rulebook-update.png` (opened and inspected before assembly).
- **Environment**: isolated dev host using throwaway `DSH_HOME` and `DSH_DEV_HOME` under `.tmp/`;
  dev profile created from the web template with the local setup bundle linked from this
  checkout. Chromium headless viewport 1424×849, dark theme. The live profile and running Desktop
  session were not modified.
- **Final tree**: captured on commit `b10970480b28eb08ed433e3f1d0ca8e11f5abc0a` (implementation and
  generated outputs); subsequent change commits contain records and the release bump only.
- **Capture**: two actual browser frames captured through the Chrome DevTools Protocol from the
  rendered plugin settings page, not synthetic or edited UI. Frame 1 shows the end of the Propose
  card and the Update card header, command, custom instructions and start of safeguards; frame 2
  shows the complete Update card between Propose and Apply.

## Steps exercised

1. Opened `Plugins → dsh-studio → OpenSpec`.
2. Closed the sign-in `Get started` prompt; no account or credential was needed or used.
3. Scrolled to the Update workflow card; confirmed it appears between Propose and Apply and shows
   `Update`, `openspec-update-change`, `/openspec-update-change <name>`, the plugin-managed rules
   badge, custom instructions and all four behavior notes (load order, non-duplicated checklist,
   no panel button, plan-only handoff).
4. Confirmed the card is fully readable, not clipped or overlapped, and that the page contains no
   sign-in dialog, secrets, session content or unrelated application data.

The temporary dev host and headless browser were stopped after capture. The GIF is committed under
the change reviews directory for inspection alongside the change records.
