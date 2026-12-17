# Nuphus removal acceptance evidence

Sanitized summary for tasks 4.2, 4.3, 5.4, and 5.5. Machine paths, tokens, and session
identifiers are excluded; raw command logs stay untracked under `raw/`.

## 4.2 — Independent Computer use bundle preservation

Evidence: `4.2-cua-preservation.json`

- Static distribution check passed: `dsh.json`, `install.ps1`, the generated setup manifest
  and patch, and all 29 plugin manifests retain `engines.dsh` `>=0.2.2-rc.2 <0.3.0`; none
  adds `@deepseek-ai/dsh-cua-bundle` or a `ui-cua` row, and the setup has no CUA or Nuphus
  dependency, bundle selection, vendored CUA/Nuphus package, or default server/signal.
  Default lazy MCP servers contain only `serena`.
- Isolated throwaway fixture (`.tmp/nuphus-removal-acceptance/cua-fixture-home`, profile
  `cua-fixture`) used DSH CLI 0.3.0-rc.1, pre-selected `@deepseek-ai/dsh-cua-bundle@0.3.0-rc.1`
  and pinned `huashu-design`, with a fixture patch overriding `ui-cua` configuration to
  `{blockPreview: true, blockAnimations: true}`.
- Setup installation (`install.ps1 -Profile cua-fixture -DshHome <fixture> -NoStopApp -NoRestart
  -NoDesktopShortcut -NoHindsight -SetupSpec <packed setup> -DshCli <DSH 0.3.0-rc.1 wrapper>`)
  exited 0 and verified setup 7.0.0-rc12.
- Before/after `--dump-config` both had exactly one top-level `ui-cua` row with identical
  effective config; the fixture patch was byte-identical (SHA-256
  `ffbec5eb8e9f383c2c91bdb2b423e67faa6587bffb6a3b4116bd39d00f794997`); the pre-existing
  bundle prefix stayed in order and the CUA dependency and selection survived, with the setup
  bundle appended last.

## 4.3 — Windows Workflows-view acceptance

Evidence: `4.3-workflows-acceptance.json`

- Throwaway `DSH_HOME` and throwaway workspace (own local Git repository) contained fake
  OpenSpec change `fake-nuphus-acceptance` with task 1.1 checked and task 1.2 unchecked.
  An isolated Web host ran from the throwaway home with DSH 0.2.2-rc.2 and was stopped after
  capture; no live Desktop profile or dev host was installed into, restarted, or reloaded.
- Computer Use reported Windows, unlocked session, accessibility and screen-recording
  permissions true. After root approval, a dedicated Microsoft Edge (Chromium-family) window
  was opened and inspected at the window accessibility-tree level; the existing user window
  was not touched and the private browser window was closed after capture.
- The Workflows view accessibility tree showed: healthy listener; six active definitions
  (Integration review, Work checkpoint, Whole-spec review, Verification check, Task review,
  OpenSpec change intake); 0/0 runs and “no run yet” on every definition; 0/0 definition
  trigger firings; no continuous execution recorded and zero aggregate pressure; and four
  engine-owned gates (Task progress, Lane assignment, Goal completion, Archive).
- Route data fetched from the isolated host matched the view: `/api/workflows/health` was
  healthy with 6 listeners, writable journal, 8 triggers, execution available and empty;
  `/api/workflows/definitions` returned the same six active names; `/api/workflows/runs?stats=1`
  returned no runs; `/api/workflows/receipts` returned none; definition trigger counts were
  all 0/0; `/api/workflows/reviews/live` was empty.
- The Workflows status summary rendered in the session Chat view reported the fake change
  review state: definitions 6, open runs 0, receipts 0; review unit `fake-nuphus-acceptance`
  section 1 covered 1.1 with missing task-review PASS 1.1; integration merge state
  `fake-nuphus-acceptance: ready` with incomplete task 1.2. No review run was started, so
  the Workflows view's zero-run state is consistent with the run/review routes.

## 5.4 — Isolated synthetic owner-profile dogfood

Evidence: `5.4-dogfood-synthetic.json`

- `pnpm dogfood` exited 0 against synthetic `.tmp/nuphus-removal-acceptance/dogfood-owner-home`
  profile `owner-fixture` with `DSH_CLI` pointing at the DSH 0.3.0-rc.1 wrapper and
  `DSH_KEEP=1`; it never used the live profile as input. All nine dogfood checks passed,
  including the copied patch hash and effective owner-row preservation.
- Synthetic fixture included active owner settings (`agent-default-model` provider
  `deepseek-official`/`deepseek-flash`/`reasoningEffort: high`; `ui-theme` preference `light`;
  `ui-cua` config `{blockPreview: true, blockAnimations: true}`; Nuphus row config
  `{alwaysOn: false}`), owner-only `disabled: true` on `dsh-studio-mcp-lazy` and
  `dsh-studio-observability`, retired overrides for `dsh-setup-nuphus-mcp`,
  `dsh-setup-nuphus-guidance`, `dsh-setup-serena`, and `dsh-setup-delegation-rules`,
  pre-selected `@deepseek-ai/dsh-cua-bundle@0.3.0-rc.1`, and independently selected
  `@dsh-studio/plugin-nuphus-mcp@7.0.0-rc2` from a retained `.dsh-studio-archives` archive.
- Dogfood reported intended retirements only: `dsh-setup-nuphus-mcp`,
  `dsh-setup-nuphus-guidance`, `dsh-setup-serena`, `dsh-setup-delegation-rules`; the active
  `dsh-studio-nuphus-guidance` row from the standalone package was not reported retired.
- After installation: input patch byte-identical; active settings and single effective
  `ui-cua` row unchanged; owner-only `disabled: true` flags survived while inherited lazy
  and observability configs matched the new shipped defaults; standalone Nuphus dependency,
  bundle selection, single active guidance row, and owner config all survived. Existing owner
  bundle prefix order stayed intact (CUA index 2, Nuphus index 3) with setup appended once
  last.
- Live Desktop profile files were unchanged at dogfood evidence capture. A later external
  change was observed in the live Desktop `cordis.patch.yml` hash outside this lane;
  `package.json` and `cordis.yml` still matched the pre-dogfood baseline. This lane never
  wrote the live profile.

## 5.5 — Residual Nuphus content audit

Evidence: `5.5-residual-audit.json`

- `pnpm gen:check` exited 0 (1068 generated files match, 29 plugins); `pnpm validate:repo`
  exited 0 (2565 files scanned, 29 plugin packages, no problems); temporary market generation
  exited 0 with 30 plugins and zero Nuphus references. No existing `market/` directory was
  present. The physical plugin package, tsconfig reference, lockfile importer, setup
  dependencies, and vendored package are absent.
- 101 tracked files (including this change's five sanitized evidence files) contained Nuphus
  references (case-insensitive), all classified with zero unclassified: retirement
  compatibility data/docs (8), focused regression assertions (6), historical records (44),
  this change (30), independently owned active change
  `add-dependency-update-automation` (11), and two accepted main spec files pending this
  change's own archive sync (`openspec/specs/lazy-mcp/spec.md`,
  `openspec/specs/portable-setup/spec.md`).
- Generated dependency inventory is clean. Built runtime and setup distribution residuals are
  only `@dsh-studio/plugin-backlog` files owned by the active
  `add-dependency-update-automation` change (its dependency-update procedure/skill and
  vendored copies); this change does not edit that independently owned active change.
- The separate lazy MCP schema defect (`ctx.tools.schemas is not a function`) was recorded as
  issue https://github.com/sergey-akhalkov/dsh-studio/issues/72. The Serena contract remains
  unchanged and no successful live proxy call is claimed.
