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
