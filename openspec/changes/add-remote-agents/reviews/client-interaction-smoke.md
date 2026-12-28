# Client local Workspaces interaction smoke

- Tree: `add-remote-agents` after the local parity implementation.
- Driver: installed DSH Web `0.4.0-rc.1` with a throwaway `DSH_HOME` and built plugin bundle, driven by headless Chromium through CDP (Chrome DevTools Protocol), with a virtual WebAuthn authenticator only for initial cluster setup.
- Evidence screenshots: [`screenshots/live-workspace-renamed.png`](../screenshots/live-workspace-renamed.png), [`screenshots/live-local-parity.png`](../screenshots/live-local-parity.png).

## Observed in the live browser

- Experimental Workspaces override mounted with the local workspace and real session; `data-ra-nav` rows were present.
- ArrowDown on the focused first tree row moved focus to the second row (`before: 0`, `after: 1`).
- Right-click on the local workspace opened `role=menu` with `New Session`, `Rename`, `Edit workspace`, `Delete`; choosing Rename opened a focused inline input (`present: true, focused: true`), submitting `Renamed workspace` updated the live row and persisted to the Host workspaces registry.
- Right-click on the local session opened `role=menu` with `Open`, `Rename`, `Pin session`, `Archive session`; choosing Rename opened a focused inline input and submitting `Renamed live session` renamed the real Host session through `sessions.using(...).binding.session.rename()`.
- Opening the local session and selecting it kept the override mounted; disabling the experimental flag returned native Workspaces and the renamed workspace remained visible.
- No browser console errors were reported after the flow.

## Limits of this run

- The throwaway profile had one workspace and one reusable blank session, so a two-row drag-and-drop gesture was skipped in this browser run; `localDropAction` mapping and workspace/session reorder operations are covered by `test/client/workspace-actions.test.ts`, and the Client calls public `workspaces.insertBefore` / `workspaces.insertSessionBefore` methods.
- Native context menu extras outside this plugin's local action set (fork, copy session id, read-state marking, content-search stream) were not reimplemented; the experimental override remains off by default.
- This is not the real Windows Hello/hardware-key or two-PC acceptance required by 4.8.

## Fresh rerun on the current build (code through 002b1a2ff)

- Isolated throwaway DSH Web profile with the rebuilt plugin and virtual WebAuthn only for setup; browser driven by headless Chromium CDP.
- Observed: Workspaces override mounted; 2 nav rows; ArrowDown focus moved 0 -> 1; workspace menu items New Session / Rename / Edit workspace / Delete; workspace inline rename input present and focused, rename persisted; session menu items Open / Rename / Pin session / Archive session; session inline rename input present and focused, rename persisted; local session selected; override unmounted after flag disable and native workspace returned; no console errors.
- Drag/drop was again skipped live because the fresh profile had one workspace and one session; two-session drag/drop remains under G3. Remote PC tree/main panel was not mounted in this profile (no second paired Host); G2 remains open.
