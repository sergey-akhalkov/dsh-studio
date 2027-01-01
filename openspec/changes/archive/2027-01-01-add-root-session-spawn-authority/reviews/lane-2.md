# Lane 2 review record

Scope: tasks 2.1-2.4 (`packages/plugin-remote-agents` transport, owner proof, cross-plugin tests,
README, generated vendor output). Reviewer backend: fresh read-only Codex sessions.
Redaction: source/tests/docs only; no credentials, tokens, private keys, PSKs, cookies, or session
dumps were transmitted.

## Rounds

- `lane2-review` on `34343d33bef5cb1836b8c0f19e2bcb5eea7ea16e`: **FAIL**. P1 findings: owner-proof
  replay set was memory-only, evicted active proofs at 10k and reset on restart; `childPolicy`
  descriptor broke remote prompt/wait/stop; prompt/wait/stop skipped target workspace access
  checks. P2: integration gaps (plugin entry wiring, no-leader/quorum, combined Schedule lifecycle,
  original restored task next occurrence, real board/lead/UI exercise, extra owner-proof cases).
- Fixes in `6696c9f13ab287a90f445d37b4e1a0b66c75d8ab`: durable proof store at
  `<stateDir>/root-session-owner-proofs.json` with atomic reserve before verify, expiry pruning,
  no active eviction, corrupt-state fail closed; lifecycle assertions accept childPolicy without
  granting child rights; target workspace check against current registered+allowed workspace on
  prompt/wait/stop; new overlap tests including unload/reload, original task next occurrence, and
  childPolicy prompt/wait/stop.
- `lane2-final` on `6696c9f13ab287a90f445d37b4e1a0b66c75d8ab`: **FAIL**. P1 1-3 confirmed closed.
  Remaining blocking task 2.3 coverage gaps: real entry/lifecycle of both plugins is not loaded
  together (Remote agents uses direct runtime factory/service publication); ordinary sessions
  without leader/quorum and board refusal in the same scenario are not exercised; combined
  lifecycle still lacks real Schedule-issued grant, pending tool, retarget, and full Host restart;
  board/helper/native UI operations are not exercised beyond state comparison; expired owner proof
  transport test missing (mesh-core suite covers expiry but was not run in lane check).
- Test typecheck annotations fixed in `87828acb3a633f07915c31072b72e0256ca9fcc8`; no production
  behavior change. Final quota fix `879b9f368` is lane 1 only.
- Coverage expansion in `9197817ee69506cc5942547bbc0817edf66852e1`; `lane2-final2` **FAIL**:
  full Host restart still reused the old Context/promises and helper adapter remained synthetic.
- `lane2-final3` on `a06b5775ea6ba2c23c3934b296fe21b1fdba0e30`: **FAIL**. Full Host Context
  restart verified with persisted storage/session logs and fresh authorities; helper still used
  `makeNodeServices`-backed synthetic events despite real `NodeAdapter`.
- `lane2-final4` on `c88b65807243179d9c3e7cfc49d909e31fa3a0e6`: **PASS**. Fresh read-only Codex
  review confirmed both blockers closed: both Hosts mount on the real DSH base harness and the
  live `WorkerSupervisor`/`NodeAdapter` use real AgentLoop, SessionStore, SessionData and workspace
  services; the real helper agent executes the prompt, returns its assistant response and records
  `turn/end`. Full Context restart, active pre-restart grants loss, persisted suspension, cold
  pinned-session resume, no-quorum ordinary sessions with board refusal, native routes, real
  board/lead operations, owner-proof expiry/persist failure/workspace-root/access-change cases all
  verified. Command: transport 13 + integration 13 + API 19 = 45/45 PASS on `c88b65807`.
- Integration follow-up fixes in `43a5e2f83`, `e5722c7cf`, `c1079b161` (shared session-tools
  guard/catalog only; `plugin-remote-agents` production unchanged). `lane2-final5`, `lane2-final6`,
  and `lane2-final8` each confirmed **PASS** with transport 13 + integration 13 + API 19 = 45/45
  PASS on the respective HEAD, including shared combined Schedule/restart/helper/no-quorum tests.

## Verdict

**PASS.** Tasks 2.1-2.4 and task 2.5 are satisfied on `c1079b161`; all P1 and blocking coverage
findings are closed.
