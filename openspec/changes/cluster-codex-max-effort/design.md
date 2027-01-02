# Design

## Owner

The policy lives in `plugin-remote-agents` because every cluster member already enables and
runs this Host plugin to participate in the cluster. A new plugin row would need another setup
selection on every machine; a host module needs no row or config change. The Host applies it
after the plugin config resolves, and disposes the timer on plugin unload.

## Policy value

The value is a fixed shipped policy, not an owner-approved replicated setting: both
`model_reasoning_effort` and `plan_mode_reasoning_effort` are forced to `"max"`. Replicated
plugin settings require an owner-device proof and manual Settings confirmation, which would
defeat the requirement of automatic application on every member. Every node with the updated
plugin applies the same constant independently; no owner action or network round trip is
needed.

## Local config writer

The target is `$CODEX_HOME/config.toml`, or `$HOME/.codex/config.toml` when `CODEX_HOME` is
unset. A TOML-aware top-level scanner honors bare and quoted keys, comments, basic/literal
strings and their multi-line forms, and multi-line arrays or inline tables. It replaces only
the value token of an existing target key (or inserts missing keys before the first table, or
appends them when there is no table). Other bytes, comments, tables, line endings, and a
missing trailing newline are preserved. Writes use a sibling temporary file and atomic rename.

## Higher-precedence native layers

Codex also reads a selected profile from `$CODEX_HOME/<name>.config.toml` and a trusted
project's `.codex/config.toml`. The policy therefore updates every existing
`$CODEX_HOME/*.config.toml` profile file and every existing `.codex/config.toml` under a
workspace root configured for this Remote agents Host (`allowedWorkspaceRoots`, falling back
to configured workspace paths). It never creates new project or profile files; the base
config is the only file created when absent. An explicit per-invocation `-c` command-line
override remains a transient user choice outside persistent configuration.

## Concurrent edits

Each config file has a `<path>.dsh-studio.lock` exclusive lock so policy checks from
different DSH processes or profiles cannot overlap; a stale lock older than the lease is
removed and retried. When both target keys already exist, the writer replaces only their
value-token byte spans in place (padding `"max"` with trailing spaces to the original span
length when shorter), after verifying the span bytes still match the snapshot. Unrelated
bytes are never rewritten, so an edit to another setting made even after the last check is
preserved. If a span moved or changed, the snapshot is discarded and re-read.

When keys must be inserted, or an existing value token is shorter than `"max"`, the writer
uses a sibling temporary file: it re-reads and compares the destination immediately before
the atomic replace, discards the temporary file and retries up to three times when the
destination changed, and skips with a log when it keeps changing. The deterministic tests
inject an unrelated edit after the last check on the in-place path and a destination change
before replacement on the rewrite path, plus exhaustion leaving the concurrent edit intact.

## Automatic re-application

The Host checks the config at activation and then on a one-second interval (unref'd so it
never keeps the process alive). The check re-reads the file and writes only when the computed
content changes, so steady state is read-only and idempotent. An explicit lower value typed
later is replaced by `"max"` on the next check. Errors are caught and logged without failing
the cluster service. Running Codex threads keep the effort they started with; new threads read
the corrected config.

## Deployment boundary

The policy applies automatically on a member only after that member receives the updated
setup/plugin code. Code distribution to cluster members is still the normal setup update path;
the installer is not involved, and no per-member Codex config edit or profile patch is needed.
