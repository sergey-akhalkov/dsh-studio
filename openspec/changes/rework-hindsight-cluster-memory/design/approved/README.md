# Approved settings prototype

- **Change**: `rework-hindsight-cluster-memory`
- **Selected variant**: C — status-first Hindsight memory page with a three-step setup wizard
- **Revision**: `c-2026-12-30.4`
- **Approval**: owner selected C on 2026-12-30T12:46:21+03:00, approved the credential-entry revision on 2026-12-30T12:53:22+03:00, approved the owner-confirmation/validation/draft revision on 2026-12-30T13:04:40+03:00, and approved the credential-bearing URL rejection revision on 2026-12-30T13:13:08+03:00
- **Self-contained prototype**: [index.html](index.html)
- **SHA-256**: `63191DA15F00D4BD80AAFA11CFB13EA89002727401F55E252072A136A54A5EE1`
- **Verification**: [verification.json](verification.json) records 19/19 passed automated browser checks for the three prototypes, including the complete variant C flow, strict repository/branch validation, rejection of password-bearing ssh and query-token URLs before owner confirmation, draft/Cancel preservation, missing credentials, owner-confirmed write-only save/replace, owner waiting/browser/deny/cancel/expiry, outage/restore retries, narrow layout, and zero runtime errors.

## Approved states and flows

- Status page: Ready, First run (Not set up), Remote outage (Backup delayed), Restore blocked.
- Reconfigure: separate draft and saved values; Back retains the draft; Cancel restores the last saved settings; Save changes commits only after owner confirmation and keeps memory available.
- Guided setup and validation: Repository → Credentials → Initialize, with only `https://`, `ssh://git@host/path`, or `git@host:path`; embedded credentials, query, fragment, http, file/local paths, empty or invalid branches are rejected with inline errors preserving the entered value, and Back/Continue retaining the draft. In tests, synthetic password-bearing ssh and query-token URLs never reach owner confirmation or rendered text.
- Credentials: configured summary, missing credentials, write-only entry with masked inputs, empty-value validation, Save/Replace requiring owner confirmation, cancel discarding the secret draft, and returning to the wizard with repository draft kept.
- Owner confirmation: waiting state with exact operation summary, simulated system-browser approval page, Cancel, Deny, single-use approval, expired state and retry; secret values never appear in the owner prompt.
- Recovery: Check remote now, Back up locally now, Retry restore, Review settings, busy states, failure preservation, and success feedback.
- Narrow layout at 390×844: status page and wizard step remain readable without horizontal clipping.

The approved captures are committed under [shots/](shots/). All repository names, keys, configured states, and status values are synthetic demo data; no credential value exists in the prototype.

Variants A (dedicated Hindsight Settings page) and B (Hindsight tab inside Remote agents) were the two rejected alternatives shown before this selection. Only variant C and its captures are tracked as the approved reference.
