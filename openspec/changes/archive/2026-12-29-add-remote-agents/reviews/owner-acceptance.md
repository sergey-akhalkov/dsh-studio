# Owner-run real-authenticator acceptance results (task 4.8)

Status: **in progress — task 4.8 remains open.** This record contains only sanitized observations; it omits tokens, credential ids, public-key blobs, fingerprints, cluster/node ids and local paths.

## Environment

- Date: 2026-12-28 (local time, evening).
- Host used: installed DSH Web `0.4.0-rc.1` in the isolated throwaway `DSH_HOME` profile created for the owner run, on the owner's Windows PC (PC A).
- Trigger page: plugin-owned loopback owner page at `http://localhost:47823/` opened from Settings → Remote agents → Configure cluster with this owner device.
- Authenticator: owner reports completing the Windows verification prompt; the screenshots and profile show a newly enrolled owner device. The exact authenticator class (Windows Hello platform authenticator vs. hardware key) was not independently recorded; treat it as the owner's real platform prompt on PC A, not as a virtual WebAuthn test.
- The running DSH Web test instance was reachable on loopback (HTTP 200) and was left running for further checks.

## Observed — Part A first owner enrollment

| Check | Result | Evidence |
| --- | --- | --- |
| Configure cluster with this owner device | **Passed** | Owner completed the flow and reported success; screenshots show `Activation: configured`, a local node, a leader, loopback owner page `http://localhost:47823` (running), and the success notice naming the configured owner device. |
| Real user verification at the loopback page | **Passed per owner report and resulting enrollment** | The owner completed the verification prompt; the profile gained owner-trust state at the same time the settings screenshot shows one owner device added on 2026-12-28 7:03:46 PM. A virtual authenticator would also produce this state, so this row relies on the owner's confirmation of a real Windows prompt; no synthetic WebAuthn was driven in this run by the agent. |
| Owner trust persisted in the isolated profile | **Observed** | The throwaway profile now contains cluster configuration, node identity, replicated raft state and trust state created at 19:03:46–19:03:49 local time. Contents were not copied into this record. |
| No second owner genesis / Workspaces flag default | **Observed** | The same screenshot shows the owner list with one device and the experimental Workspaces integration checkbox still off by default. |

## Not yet verified (4.8 stays open)

- Enroll owner device cancel/deny, timeout, unsupported/unavailable authenticator, origin-mismatch and busy-port outcomes with a real authenticator/host.
- Lead bind and replace with real user verification, including cancel changing nothing.
- Remote approval allow/deny with real user verification and refusal/failure leaving the request pending.
- Hardware security key on a worker-role PC with existing owner-trust proof.
- Two-PC flow (PC A + PC B): additional-member configuration without a second owner genesis, replicated owner trust, Workspaces remote PC tree, remote session open/prompt, relation rows and offline behavior.
- Desktop host acceptance (only installed Web was used here).

Do not mark task 4.8 complete from this single-PC enrollment record. The next owner action is to continue with the remaining Part A failure states and, if a second PC with DSH is available, Part B of `owner-acceptance-procedure.md`.

## UX acceptance gap found during two-PC preparation (owner feedback)

The owner rejected console-driven setup as a user-facing workflow: a normal user must be able to create a cluster on one PC and attach a discovered LAN PC from DSH settings/UI only, with no PowerShell, scripts, manual IPs or hand-edited config.

Current rc80 status: discovery lists LAN candidates in Settings, but forming/joining a cluster still requires a pre-seeded `clusterId`, shared PSK and peer endpoints (only exposed through the throwaway `Start-TwoPc.cmd` acceptance harness). The harness is test scaffolding, not an approved user flow, and does not close G5 or any UX requirement. A proper LAN flow needs a UI action to create a cluster, have a discovered PC request to join, exchange cluster parameters only through the human-confirmed pairing channel, and preserve explicit confirmation of the matching code on both PCs plus owner Windows Hello user verification. Automatic discovery must still never enroll or grant trust by itself. This is an open implementation gap for follow-up.

## Console-free onboarding follow-up — mounted Web automated evidence only

- Date: 2026-12-28. Hosts: installed DSH Web `0.4.0-rc.1` (`dsh web --no-open --port 0`, isolated throwaway `DSH_HOME` per host) with the built linked `@dsh-studio/plugin-remote-agents` bundle; driver: headless Chrome through CDP with a virtual WebAuthn authenticator.
- Observed in the mounted Settings UI: host A created a cluster with a virtual owner device and showed `configured`; host B explicitly chose **Find clusters on this LAN**, listed only host A's join target, requested to join, showed the matching code, confirmed it and showed `Waiting for approval on the trusted PC…`; host A listed the pending request with `Code confirmed on the joining PC`, approved it through the loopback owner page; host B showed configured-but-syncing with `Cluster parameters received. Syncing membership and owner trust…` and then `This PC joined the cluster.`, with the replicated owner device, worker role and leader replicated from host A.
- Evidence screenshots: [`reviews/ui/lan-onboarding-a-configured.png`](ui/lan-onboarding-a-configured.png), [`reviews/ui/lan-onboarding-b-joined.png`](ui/lan-onboarding-b-joined.png). These are automated two-local-host loopback evidence with a virtual authenticator, not real two-PC or real-owner acceptance.
- Limits: both local hosts share one machine and the default loopback owner origin `http://localhost:47823`; host B's local owner page therefore reports `busy-port` while host A owns that port (on separate physical PCs each has its own loopback port). No physical second PC, DSH Desktop, Windows Hello/hardware-key failure-state acceptance, bind/replace, or remote approval was exercised here. Task 4.8 remains open; the throwaway two-PC launcher is not user-facing evidence and is not used as a feature.

## Live owner smoke test of rc81 (dark theme) — UI bug found

- Date: 2026-12-28. On rc81 the owner opened the new Remote agents settings (both in Settings and on the plugin's detail page) and saw the new console-free cluster creation and LAN join controls. Primary buttons rendered as blank white boxes because `.ra-primary` paired the theme-dependent `--dsw-alias-button-primary-fill` background with the always-white `--dsw-alias-label-on-color` text; hover made the label only barely visible. The fix uses the theme-aware `--dsw-alias-label-primary-foreground` (matching native DSH primary buttons) and is released in the next rc.
- This is an owner-reported visual smoke finding only; the two-PC physical test and task 4.8 acceptance remain open.

## Live owner test of rc82 (DSH Desktop) — owner page marked inactive

- Date: 2026-12-28. On the first real cluster-creation attempt in DSH Desktop, `window.open` handed the loopback owner page to the system browser and returned `null` (Electron's window-open handler denies the popup after `shell.openExternal`). The client treated `null` as "could not open" and immediately failed the verification request, so the browser tab showed that the request was no longer active.
- Fixed by accepting a `null` popup result when the Desktop bridge (`dshDesktop`) is present; plain browsers still report a blocked popup. Added a Client regression test. Both cluster creation and join approval/remote approval use this helper. Task 4.8 remains open; this was a blocking live-test bug, not acceptance evidence.

## Live owner test of rc83 — Workspaces override rejected (UI rework)

- Date: 2026-12-29. After the first real two-PC LAN pairing and a DSH restart on both PCs, PC A reported PC B as an online worker over mesh. Enabling **Enable Workspaces integration (experimental)** on PC A replaced the native Workspaces tree with the plugin override, which made the owner's real profile unusable (dense flat local list without native grouping/show-more, and a blocking red RPC timeout error for PC B at 1500 ms). The owner rejected the override and required the native Workspaces UI to stay unchanged, with only informative icons/status lamps as in the approved mockups.
- Reworked: removed the `sidebar.workspaces` override and the custom local tree; native `ui-workspace` remains sole owner. The plugin now adds one status-lamp action per paired PC in `sidebar.workspaces.header.action`; a lamp opens a compact popover with that PC's status and its workspaces/sessions, and selecting a session opens the plugin-owned remote session panel. Remote catalog titles now use DSH list projections instead of folding every cold session log, eliminating the 1500 ms timeout on real profiles.
- This is owner-reported live evidence; the reworked UI still needs live visual acceptance and task 4.10/4.8 remain open.

## Live owner review of rc84 — popover rejected; restore approved mockup

- Date: 2026-12-29. The owner rejected the rc84 header status-lamp popover ("No workspaces reported") as not matching the approved mockups and pointed to the approved prototype at `.dsh/design/remote-agents-workspaces/index.html`.
- Reworked to match that mockup: the plugin inserts remote PC groups into a plugin-owned node above the native Workspaces tree (PC row with monitor icon, name, role badge and green/gray status lamp; workspace folder rows with counts; session rows with check/attention/running/offline state marks and relative time), followed by a `Local` divider and the untouched native `ui-workspace` tree. The native `sidebar.workspaces` component is never replaced. Catalog titles come from DSH list projections, so the 1500 ms timeout is gone.

## Live iterations rc85–rc94 and owner rework request

- Date: 2026-12-29. Owner feedback across rc85–rc94 drove: native-row appearance for remote groups, computer names (`PC`/`NEURO`), removal of routine-refresh lamp flicker, offline details moved to tooltip, larger mesh response limit (16 MiB), longer catalog probe timeout (15 s) and late-bound Host read-model services. Those fixes remain valid prerequisites.
- rc94 introduced a first client bridge that opens remote sessions in the stock native Conversation and aligned remote rows closer to native DSH. Owner review found blocking gaps: remote Chat rendered only `Completed in Ns` separators without messages/tool blocks; native Environment showed `Unavailable` / `Status updates stopped`; remote workspace folders were flush-left rather than at the native indent; the NEURO PC group could not be drag-reordered below/between local workspaces; and remote folders were hard to distinguish from local ones.
- Owner then set the target for this change: from any PC, create and work in ordinary DSH sessions on any other paired PC through native DSH Workspaces/Conversation, in existing remote workspaces only (manual remote workspace add/edit/delete excluded; target-side agent may add its own); keep mesh lead/helper orchestration for delegating tasks; all visible UI is stock DSH components/tokens; allow a version-pinned plugin-side adapter for missing Workspaces grouping/cloud/DnD seams without changing DSH source; include full native parity immediately (attachments, fork/archive, cross-PC search, queue/steer, rename, presets/models, approvals/questions, Subagents, Environment/worktree status); persist PC-group order per Desktop profile; New Session without an explicit folder continues the active remote workspace, otherwise stays local. Orca is UX inspiration only; no Orca visual language is copied.
- Owner approved updating `add-remote-agents` in place with these decisions. This revision replaces the superseded override/plugin-panel plan; old reviews/screenshots remain history and do not constitute acceptance of the native remote-session scope.
