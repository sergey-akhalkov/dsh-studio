# GIF Evidence

- **Artifact**: `openspec/changes/add-openspec-reviewers/reviews/reviewer-settings.gif`
- **Artifact metadata**: 880×630, 4 frames (2000/2600/1800/2600 ms, loop 0), 125,364 bytes,
  SHA-256 `25806d5495132d0292ab35946b170db30fbb2a293180d4dce7acf74a60900133`.
- **PR attachment**: [PR #82](https://github.com/sergey-akhalkov/dsh-studio/pull/82) — uploaded UI
  asset `https://github.com/user-attachments/assets/395ae2d4-f0df-46b3-a678-14ab652b5b43` in the
  PR body.
- **Environment**: isolated throwaway `DSH_HOME` under `.tmp/gif-home`, profile created from the web
  template, local setup bundle linked from this worktree, Codex subagent bundle installed; the
  profile patch seeded `reviewers` `spec: codex`, `lane: codex`, `integration: claude` so both the
  initial editable choice and the saved-unavailable fallback state are visible while Claude is not
  installed.
- **Final tree**: captured on commit `c39f66921` (upstream merge `7ddbc1e4e`, including the
  code-first docs change, rc67 guidance and the updated Subagent tool-route settings copy). The
  final commit `197bdb397` only adds the upstream observability test fix outside the visible
  behavior.
- **Capture**: four actual browser frames (no synthetic or edited UI): initial settings page, the
  Lane review dropdown opened to show its options, changed Lane reviewer, and saved result. The GIF
  was assembled from those frames and inspected.

## Steps exercised

1. Opened Plugins → dsh-studio → filtered components to OpenSpec → Configure OpenSpec.
2. The OpenSpec row page showed Reviewer preferences with editable Spec, Lane and Integration
   selects. Opening the Lane review dropdown showed only Codex and Subagent; Claude was absent.
   The Spec and Integration option lists were also verified programmatically as Codex and Subagent
   selectable only.
   Lane started as saved `codex`; Integration showed its saved `claude` preference as disabled
   `Claude (saved, unavailable)` and displayed Host-effective Codex with `fallback from Claude`.
3. Selected Subagent for Lane review. Save became enabled.
4. Clicked Save. The page reported `Reviewer preferences saved.`, disabled Save and Discard, saved
   Lane as `subagent`, retained the saved Integration Claude preference, and refreshed Lane's
   Host-effective line to `Subagent (subagent)`.
5. Verified the reviewer limits note states that routing is guidance, not technical enforcement,
   that the Host does not intercept a wrong reviewer call or enforce a read-only boundary, and
   that Subagent selects the native Subagent tool route, not a fixed model.

No credentials, tokens, session content or unrelated application data are included in the frames.
The temporary host was stopped after capture. The GIF is committed under the change reviews
directory and is attached to PR #82.
