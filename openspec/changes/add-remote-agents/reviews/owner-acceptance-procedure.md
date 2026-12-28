# Owner-run authenticator acceptance procedure (task 4.8)

This procedure closes task 4.8 with real Windows Hello/platform-authenticator and hardware security-key user verification. Virtual WebAuthn in headless Chromium does not count as acceptance. Do not use the production DSH home or profile; use a throwaway `DSH_HOME` under the system temp directory and a fresh profile for every acceptance host.

## Evidence rules

- Results go in `openspec/changes/add-remote-agents/reviews/owner-acceptance.md`.
- Sanitized screenshots go in `openspec/changes/add-remote-agents/screenshots/` with names `owner-<step>-<host>.png`.
- Record the date, PC label, OS version, DSH version, host type (installed Web or Desktop), authenticator kind/model, and observed result. Never include invite JSON, tokens, cookies, private keys, credential public-key blobs, unrelated session text, or personal paths.
- Leave 4.8 open until real evidence for every required row is reviewed.

## Part A — single-PC real authenticator (Web host)

1. On the test PC, create a throwaway profile with the built plugin and `@dsh-studio/mesh-core` under a temp `DSH_HOME` (the same isolated profile preparation used for the Web smoke). Do not edit the production profile.
2. Start the installed DSH Web CLI with `web --no-open --port 0`; open the printed localhost URL in Chrome or Edge.
3. Open **Settings → Remote agents**. Confirm the loopback owner page is running at `http://localhost:47823` with RP ID `localhost`.
4. Choose **Configure cluster with this owner device**. The system browser opens the loopback page; choose **Verify with this device** and complete real Windows Hello or the hardware key's user verification. Confirm the page reports enrollment and Settings shows `configured`, a generated node id, fingerprint, and one owner device.
5. Enroll an already-trusted owner action (for example add a second owner device or change a node role) with real user verification; confirm the settings update and the owner device list/metadata contain only public data. Never copy a private key or credential secret into evidence.
6. Exercise failure states with the real authenticator:
   - cancel the OS prompt: page/settings show cancellation and no trust change;
   - let the owner request time out: page/settings show timeout and no trust change;
   - use an unsupported/unavailable authenticator: page shows unsupported/unavailable and owner authority remains closed;
   - occupy `localhost:47823` before starting a fresh host: settings show busy-port/unavailable;
   - present an assertion/registration from another origin or RP ID (or run a second host with a changed origin after enrollment): refused as origin/RP mismatch.
7. This PC alone cannot prove remote bind/replace or remote approval; those require Part B or an actual remote helper awaiting approval.

## Part B — Desktop host and two-PC flow

1. Prepare two test PCs (A and B) with throwaway homes/profiles, installed DSH Desktop and/or Web, and the same generated plugin build. Confirm both hosts can run DSH without touching production data.
2. For the two-PC cluster, pre-seed both profiles with the documented static multi-PC configuration in the `dsh-studio-remote-agents` profile patch: the same `clusterId`, a fixed listener host/port, the same TLS material or shared PSK key file, explicit peer endpoints, and the initial `voters`/`workers` roster. Use the documented `network`, `voters`, `workers`, `clusterId`, `nodeId`, and `profileId`/`instanceId` fields.
3. Configure PC A first with its real platform authenticator through the loopback page. Then on PC B choose **Configure as an additional member** in Settings → Remote agents (implemented in `8a2dc9f16`; it sends `configure` without `bootstrapOwner`) so B joins the pre-seeded cluster without creating a new owner bootstrap; B must receive owner trust and roster state from the replicated cluster. Record the result or any blocker rather than forcing a second genesis.
4. Verify Workspaces on each PC shows the other PC with online/offline reachability, its real workspaces/sessions, and remote rows open in the plugin-owned session view.
5. On a real lead session (or by binding an existing session), verify binding and replacement confirmation naming the current leader/session; sign the owner action with real Windows Hello/hardware-key UV. Confirm a cancel/missing proof changes nothing.
6. Trigger a real pending question/approval on a remote helper, approve and deny through the loopback page with real user verification. Confirm approval applies only that request, denial does not stop the helper, refusal/failure leaves the request pending, and no success is reported without Host confirmation.
7. Repeat owner enrollment on a worker-role PC with a real portable hardware key or platform authenticator; record whether the existing owner-trust proof ceremony succeeds or where it is blocked.
8. Capture sanitized evidence for each row and mark unavailable/cancelled/timed-out/origin-mismatch/busy-port outcomes explicitly.

## Acceptance checklist (to append to owner-acceptance.md)

| Check | Host/PC | Real authenticator | Result | Evidence |
|---|---|---|---|---|
| First owner enrollment | Web/Desktop, PC A | Windows Hello or hardware key | pending | — |
| Cancel / timeout / unsupported | PC A | same authenticator | pending | — |
| Origin mismatch / busy port | PC A | — | pending | — |
| Additional member configure | PC B | — | pending | — |
| Two-PC Workspaces remote tree/session | PC A/B | — | pending | — |
| Bind/replace lead with real UV | PC A/B | Windows Hello or hardware key | pending | — |
| Remote approval allow/deny with real UV | PC B or A | Windows Hello or hardware key | pending | — |
| Worker-role PC owner enrollment | worker PC | hardware key | pending | — |

Do not write a PASS or mark task 4.8 complete from synthetic/virtual evidence.
