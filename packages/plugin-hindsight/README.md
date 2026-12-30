# Hindsight memory

The plugin owns a private Hindsight runtime and exposes a stable loopback gateway for the official
`@vectorize-io/hindsight-coding-agents` DSH client.

## Gateway and standalone defaults

- The gateway binds only `127.0.0.1` on a private loopback port. Memory requests are limited to the
  allowlisted bank memory routes; administrative, transfer and webhook routes are not proxied.
- The effective upstream config is generated before the official module is imported. Top-level,
  `harnesses.dsh`, `paths` and `banks` connection fields all point at the gateway; legacy API tokens
  and remote endpoints are stripped while non-connection preferences are preserved.
- Without a configured Remote Agents cluster, Hindsight runs standalone against the dedicated
  durable `standalone/home` and `standalone/data` store. A first start creates it once; later starts
  verify and reopen the same store without a Git remote, and a corrupt, locked or unreadable store
  reports unavailable without creating an empty replacement.
- Cluster writers use a fresh isolated per-activation home/data directory and never open, merge or
  fall back to standalone data. Hindsight listens only on loopback; idle timeout and upstream
  automatic updates are disabled.

Machine-local runtime, instance, port and store paths stay outside replicated cluster settings.

## Full backup sanitizer and protected webhook delivery

Full backup requests `include_data=true`, `include_bank_config=true` and `include_history=true`; attachment
rows and `blobs/*` bytes stay in the archive. The sanitizer runs before any archive enters a generation,
Git object, mirror, quarantine, log or report.

The pinned webhook row allowlist is `id`, `bank_id`, `url`, `secret`, `event_types`, `enabled`,
`http_config`, `created_at` and `updated_at`; non-sensitive webhook metadata copied to the generation
manifest is only `id`, `bank_id`, `event_types`, `enabled`, `created_at`, `updated_at` and the opaque
`deliveryRef`. `http_config` accepts only `method`, `timeout_seconds`, `headers` and `params`. The
`url`, `secret` and complete HTTP config are removed from `webhooks.json` and stored only in the
plugin-owned DSH credential record `dsh-studio-hindsight/webhook-delivery` (`kind: "grant"`,
`payload.version: 1`). Its payload holds `{ deliveries: { [deliveryRef]: { clusterId, bankId,
webhookId, url, secret, httpConfig } }, redactionRegistry: string[] }`; the registry contains current
and retired sentinel values and is local-only (never delivered, restored, reported or committed).
An unchanged delivery reuses its ref; changed config gets a new random ref while old entries stay
until unreferenced history is pruned.

`data/async_operations.json` rows accept only the pinned `async_operations` columns and classified
operation types. Webhook delivery payloads/result/error JSON (including nested objects, arrays and
JSON-encoded strings) are recursively stripped of `url`, `secret`, `http_config` and HTTP
headers/params, whether or not a current webhook exists. Finished rows stay in the sanitized
Hindsight archive without `task_payload`. `pending` and `processing` rows are removed from that
archive and preserved with original status, ids, timestamps, `retry_count + 1` attempts,
webhook/event refs and safe redacted summary in the separate `operation-history.json` artifact
(`schemaVersion: 1`, entries deduplicated by `operationId`), whose SHA-256 is recorded in the
generation manifest. It creates no Hindsight queue row, worker task, retry or delivery.

All JSON sections are scanned against the current and retired registry; exact hits in the allowlisted
text/error history files are replaced with `[REDACTED:webhook]`, while hits in unclassified JSON,
manifest data or binary attachments, unknown webhook/HTTP-config/operation fields, unknown operation
types/statuses and missing protected sidecar storage fail closed. Diagnostics name only the field
path/opaque reference, never a value. Checksums are recomputed over the sanitized archive only.

## Ownership, backup diagnostics and privacy

`HindsightDiagnostics` exposes the current writer node and generation, ownership mode, runtime/API
versions, health, last complete remote generation age, mirror synchronization, unpushed queued
generations, remote outage duration, automatic merge outcome and allowlisted webhook status
(`total`, `ready`, `disabled`, missing/mismatched references, reattached refs and `redactedCount`).
No secret values, webhook URLs or HTTP configuration are ever copied into diagnostics or events.
When an outage exceeds the configured escalation threshold, the plugin exposes one external
`hindsight.outage.escalation` event for future Observability; it never sends notifications itself.
Merge outcomes expose `hindsight.conflict.merge` events without a manual conflict queue.

## Hindsight settings schema

Replicated namespace `hindsight-memory` uses schema version 1 with these exact keys and defaults:

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "remote": { "url": null, "branch": null },
  "backup": { "scheduleMinutes": 5 },
  "llm": { "provider": "deepseek", "model": "deepseek-chat" },
  "failover": { "absenceTimeoutMs": 300000 },
  "outage": { "escalationThresholdMs": 10800000 }
}
```

`remote.url` accepts only `https://host[:port]/path`, `ssh://git@host[:port]/path` with the
literal `git` username, or `git@host:path`; embedded passwords/other userinfo, queries, fragments,
whitespace/control characters, `http://`, `file://`, and local paths are rejected before any owner
request or storage. `remote.branch` must be a valid Git branch name; `backup.scheduleMinutes` is
one of `5`, `15`, `60`; provider/model are nonempty; timeout fields are positive integer
milliseconds. Unknown keys, secret-bearing fields, and machine-local keys (runtime root, activation
or standalone directories, mirror path, port) are rejected atomically. Cluster writes require owner
authorization and reject stale revisions with the latest effective settings. Standalone uses the
same local non-secret shape without owner proof or a remote; configuring a cluster switches to
replicated policy and never falls back to the standalone copy.

## Host routes, owner confirmation and secret exclusion

Authenticated same-origin Host routes live under `/plugins/dsh-studio-hindsight/`:
`GET /status`, `GET|POST /credentials`, `POST /settings`, `POST /initialize`,
`POST /repository/verify`, `POST /backup/now`, `POST /check-remote`, `POST /restore/retry`,
`POST /owner/begin`, `GET /owner/status?requestId=...`, `POST /owner/cancel`,
`POST /owner/consume` and `POST /owner/browser-unavailable`. Routes carry DSH required-peer
authentication and same-origin source checks; unauthenticated requests are rejected before any
workflow code runs, and method restrictions return `405` with `Allow`.

Cluster mutations (`settings.save`, `initialize`, `credential.write`) begin an allowlisted owner
ceremony through the lane 1 owner-approval broker for actions `hindsight.settings.update`,
`hindsight.initialize` and `hindsight.credential.write`. Begin binds target node, cluster, canonical
payload hash or credential kind/mode, settings revision and random nonce, and returns only the
handle and a value-free operation summary. Status never returns proof/signing material. Approval is
single-use: the Host validates and consumes the proof atomically with the operation; replay,
mismatch, deny, cancellation, expiry or unavailable owner/browser yields an explicit error and no
mutation. A failed credential-store write after approval leaves the proof burned and requires a new
confirmation. Success and error responses, owner requests and logs contain only credential status
(`configured`, `writable`, source/cause), never values.

Host revalidates repository URLs with the strict credential-free parser before creating an owner
request. Password-bearing URLs, query tokens and fragments are rejected with a generic field error
before any pending operation exists, and the rejected value is never logged or included in an
approval request. Cluster settings writes carry `expectedRevision` and return a conflict with the
latest safe saved settings; drafts stay client-side. Status is reported Ready only after Host
verification; recovery actions expose explicit busy state and duplicate-submission suppression,
and initialization opens memory only after an authorized complete generation is published or an
existing generation is restored.
