# Tasks

## 1. Repair the single-Host bridge

- [x] 1.1 Replace `inspectSession` with the installed DSH 0.3.0-rc.5 `readSession` contract in cold history, discovery, replay verification and late question reads; update fakes and add cold-root regressions.
- [x] 1.2 Defer retryable prompts per session so independent sessions and interactive controls continue while prompt order within one session is preserved; add regression coverage.
- [x] 1.3 Correlate `/new` start-notice suppression with the returned session and announce concurrent foreign sessions; cover success, definite/ambiguous failure and missing id.

## 2. Mesh foundation

- [x] 2.1 Implement deterministic replicated Hub state and commands for binding, Telegram/event intake, topics, actions, interactions, drafts and outbox; cover state-machine invariants.
- [x] 2.2 Implement static-member Raft with durable term/vote/log/commit, quorum election, commit-before-ack and monotonic leader leases with epoch fencing; cover failover, minority fencing and lease timing.
- [x] 2.3 Implement mutual-TLS LAN transport with CN-authenticated peers and bounded RPC; cover trusted/untrusted peers, CN mismatch and framing limits.

## 3. Connector and Hub

- [x] 3.1 Implement Connector local status/list/create/prompt/stop, cold `readSession` discovery, durable command ledger, durable event queue and local question/approval authority.
- [x] 3.2 Implement active Hub with gated Telegram poll/outbox, durable inbound pages, `/machines`, machine-grouped `/sessions`, `/new` wizard, prompt/stop routing, `/inbox` and relayed cards.
- [x] 3.3 Wire symmetric runtime: Raft voter, Connector tick, hot-standby Hub, mTLS RPC registration, safe handoff delay and single-node lifecycle; cover with an end-to-end single-node runtime test.

## 4. Integration and documentation

- [x] 4.1 Wire `mesh` configuration into the existing plugin entry and keep local bridge behavior unchanged when absent; document static quorum, shared-token risk, mTLS setup, commands, failover and limitations.
- [x] 4.2 Update OpenSpec deltas, Telegram/plugin/root docs and locale; build and regenerate lib/setup artifacts and verify drift.

## 5. Verification

- [x] 5.1 Run the Telegram package suite, repository static checks and validators; record exact results and any environment-only limits.
- [x] 5.2 Run an independent review against these requirements and fix blocking findings; do not claim live Telegram calibration or a real multi-PC deployment without running it.

## 6. Automatic TLS and profile provisioning

- [x] 6.1 Add an offline cluster PKI generator: normalize the cluster template, create one CA and per-node certificates with CN equal to the node id and host/IP SANs, write `cluster.json`, never retain the CA key, and verify CN, chain, key match and SANs; cover generation, tampering and template validation in tests.
- [x] 6.2 Automate node installation in `install.ps1`: accept `-TelegramMeshBundle` and `-TelegramMeshNode`, resolve the local node by computer name, validate the bundle before changing files, copy only the local identity, create its state directory, write one idempotent managed profile block, refuse an unmanaged manual row, and cover selection, idempotency and generated YAML with a test.
- [x] 6.3 Add a three-node integration test that provisions a loopback bundle, starts three real mesh runtimes over mutual TLS, verifies one active Hub, binds the chat and verifies failover after the leader stops.
- [x] 6.4 Document the one-time bundle workflow and run typecheck, the full Telegram and installer suites, build, `generate`, `gen:check`, `validate-repo`, Biome and `openspec validate --strict`.
