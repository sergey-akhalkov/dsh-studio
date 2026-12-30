# Approved settings prototype

- **Change**: `rework-hindsight-cluster-memory`
- **Selected variant**: C — status-first Hindsight memory page with a three-step setup wizard
- **Revision**: `c-2026-12-30.2`
- **Approval**: owner selected C on 2026-12-30T12:46:21+03:00, then approved the credential-entry revision on 2026-12-30T12:53:22+03:00
- **Self-contained prototype**: [index.html](index.html)
- **SHA-256**: `955BD65D5609EFF23B9878EBEE1AF39DF81B416721934BE92C43789461E6768E`
- **Verification**: [verification.json](verification.json) records 18/18 passed automated browser checks for the three prototypes, including the complete variant C flow, missing credentials, write-only save/replace, validation, outage/restore retries, narrow layout, and zero runtime errors.

## Approved states and flows

- Status page: Ready, First run (Not set up), Remote outage (Backup delayed), Restore blocked.
- Reconfigure: current values, Cancel without changes, Save changes while memory stays available.
- Guided setup: Repository → Credentials → Initialize, with Back/Continue and a final explicit Initialize memory action.
- Credentials: configured summary, missing credentials, write-only entry with masked inputs, empty-value validation, save, Replace/Cancel, and returning to the wizard with repository draft kept.
- Recovery: Check remote now, Back up locally now, Retry restore, Review settings, busy states, failure preservation, and success feedback.
- Narrow layout at 390×844: status page and wizard step remain readable without horizontal clipping.

The approved captures are committed under [shots/](shots/). All repository names, keys, configured states, and status values are synthetic demo data; no credential value exists in the prototype.

Variants A (dedicated Hindsight Settings page) and B (Hindsight tab inside Remote agents) were the two rejected alternatives shown before this selection. Only variant C and its captures are tracked as the approved reference.
