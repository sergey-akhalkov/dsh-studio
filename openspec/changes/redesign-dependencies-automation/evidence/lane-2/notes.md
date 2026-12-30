# Lane 2 implementation notes

## Runtime evidence seam

`HostOptions.runtimeEvidence` is an injectable
`(occurrenceStart, occurrenceEnd) => 'running' | 'offline' | 'unknown'` (sync or async) seam.
When it is absent, the production default reads `journal.hostStartedAt`, written atomically at
plugin `apply`/runtime `start()`:

- `hostStartedAt <= occurrenceStart` → `running` (the current Host process already ran for the
  whole acceptance window);
- `hostStartedAt > occurrenceEnd` → `offline` (the Host process started after the window ended);
- otherwise (started inside the window) → `unknown`;
- missing or unparsable `hostStartedAt` (for example a hand-written journal) → `unknown`, never an
  invented `host-offline`.

How tests cover all three outcomes (`packages/plugin-dependencies/test/host/incidents.test.ts`,
"Standalone missed-occurrence evidence"):

- injected seam: `runtimeEvidence: () => 'running'` records `skipped` / `not-started` /
  `scope: 'proven'` / `provenMiss: true` and a pending escalation; `() => 'offline'` records
  `skipped` / `host-offline` with no escalation; `() => 'unknown'` records `unknown` /
  `insufficient-runtime-evidence` with no escalation;
- production default: the "uses the recorded Host start time as production evidence..." test starts
  a Host before the occurrence (running/proven miss), starts a new Host after the window end
  (offline/no escalation), and starts a new Host inside the window then reconciles after the
  deadline (insufficient evidence/unknown/no escalation).

Cluster mode never auto-escalates. `incidents.test.ts` covers no-local-evidence unknown, all
suppression causes (`non-leader-active-leader`, `no-active-leader`, `no-quorum`, `unknown`),
observation acknowledgment, repeated-observation convergence, an isolated no-quorum node while a
new leader admits and completes the same occurrence, and a leader change before window end. Owner
confirmation promotes only local unknown occurrences to pending escalations.

## Minimal ambiguity resolutions

- `nextRunAt` in the status snapshot is computed from the current frequency and local time zone
  after `now` (rule-based), not from per-binding anchors.
- Standalone proven misses use cause/reason `not-started`; escalation keys and occurrence keys are
  both `${repoId}|${scheduledAt}`.
- `record` keeps the previous escalation URL when a later outcome omits `url`; blocked/dismissed
  notes are retained. `dismiss` is an alias for recording `dismissed`.
- `confirm` is idempotent: repeating it returns the existing escalation record without creating a
  duplicate; only `state: 'unknown'` + `scope: 'local'` occurrences are confirmable.
- `incidents list` returns all escalation records and the local unknown (confirmable) occurrences.
- Admission checks existing journal/escalation records before late recording, so a replay never
  overwrites a recorded occurrence; non-occurrence/late receipts record `skipped` only when their
  key is absent.
- A missing Schedule service still returns a status snapshot (repositories, placement, journal
  escalations, rule-based `nextRunAt`), while task provisioning/journal missed-occurrence work
  degrades conservatively.
- A suppressed reminder observation without `occurrenceAt` or `scheduledAt` is left unacknowledged
  because it cannot be attributed to a scheduled instant; observations with a bound task id and
  occurrence instant are recorded and acknowledged.
- `runtimeStatus`/`start` are serialized with the same per-state-directory promise lock used by
  admission/finish/incidents/teardown; state files are written by temp-file + rename.
