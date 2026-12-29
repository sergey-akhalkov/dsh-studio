# Live DSH Web smoke check

- DSH: installed `0.4.0-rc.1` launcher (`dsh web --no-open --port 0`) with a throwaway `DSH_HOME`, the
  built `@dsh-studio/plugin-remote-agents` bundle and the built `@dsh-studio/mesh-core` library.
- Driver: headless Chrome through the Chrome DevTools Protocol with a virtual WebAuthn authenticator
  (`WebAuthn.addVirtualAuthenticator`, internal platform, resident key, user verification simulated).
  This is not real Windows Hello or hardware-key acceptance.
- Evidence: [`screenshots/live-owner-configured.png`](../screenshots/live-owner-configured.png),
  [`screenshots/live-workspaces-enabled.png`](../screenshots/live-workspaces-enabled.png),
  [`screenshots/live-local-session.png`](../screenshots/live-local-session.png).

## Observed

- DSH Web booted with the plugin bundle and showed no browser console errors during the exercised flow.
- **Settings → Remote agents** appeared and showed `enabled-unconfigured`, the running loopback owner
  page at `http://localhost:47823`, and the first-owner action.
- Clicking **Configure cluster with this owner device** opened the served loopback owner page. With a
  virtual authenticator the page enrolled the credential and reported that the device was enrolled;
  the settings page then showed `configured`, a generated node id and fingerprint, and the owner
  device in the trusted list.
- Enabling **Workspaces integration (experimental)** mounted the plugin Workspaces override in the real
  sidebar: it showed `No paired PCs yet` and the `LOCAL` section with the real `default-workspace`
  folder and its real stored session row.
- Clicking the local session row called the native local session opening path: the row stayed
  selected in the plugin sidebar while the native Conversation area remained mounted.
- Disabling the flag and closing Settings released the override immediately; the native Workspaces
  region returned.

## Fixed from this check

- The Workspaces component passed the native workspace store method without binding `this`, which
  crashed the slot on mount; the snapshot/subscription callbacks now bind the store.
- DSH services needed by the Host read model can become active after plugin `apply`; Host services
  are now resolved lazily when the read model or worker starts, so the live catalog contains real
  workspaces and sessions.
- The DSH `Workspace` registry exposes `title` and `sessionIds` through getters; the read model no
  longer spreads them away and returns the real workspace title and membership.

## Not covered

- Real Windows Hello/hardware security key enrollment and signing (task 4.8).
- A second paired PC, remote PC tree rendering, remote session view, remote prompts/approvals and
  remote owner-page decisions; the live check had one configured PC and no model credentials.
- Full native Workspaces parity (drag-and-drop, context menus, rename and other actions) and lane
  reviews 4 and 5.
