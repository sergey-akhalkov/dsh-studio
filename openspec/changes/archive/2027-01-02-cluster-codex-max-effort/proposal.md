# Proposal

## Why

The owner does not run `install.ps1` on cluster members and needs Codex reasoning effort
forced to `max` on every member automatically, even when a member already has an explicit
lower value in its native Codex config. The cluster plugin is active on every member, so its
Host already runs on every node and can own this local policy.

## What Changes

- Add a cluster policy in `plugin-remote-agents` that ensures the top-level native Codex
  settings `model_reasoning_effort = "max"` and `plan_mode_reasoning_effort = "max"` on every
  active cluster member, overwriting any explicit lower top-level values.
- Apply the policy when the plugin activates and re-check it periodically so a later local
  edit is corrected automatically. No installer run, profile patch, new plugin row, owner
  approval, or manual per-machine action is required after updating the setup bundle.
- Resolve the config through `CODEX_HOME` or `$HOME/.codex`, preserve unrelated TOML bytes,
  comments, tables, and line endings, and commit changes through an OS-exclusive handle with a
  previous-bytes backup. Log and continue on config write errors so the cluster service still
  starts.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `remote-agents`: adds the automatic cluster-wide Codex reasoning effort policy.

## Impact

- `packages/plugin-remote-agents/src/host/codex-effort.ts` (new),
  `packages/plugin-remote-agents/src/host/index.ts`, plugin README, generated `lib/**` and the
  vendored setup copy via `pnpm build` / `pnpm gen`.
- Tests: new `packages/plugin-remote-agents/test/codex-effort.test.ts`.
- Specs: `openspec/specs/remote-agents/spec.md` via the change delta.
