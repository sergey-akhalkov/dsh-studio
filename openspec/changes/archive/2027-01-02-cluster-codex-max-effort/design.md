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
missing trailing newline are preserved. Writes use the exclusive compare-and-write protocol
below rather than an atomic rename.

## Higher-precedence native layers

Codex also reads a selected profile from `$CODEX_HOME/<name>.config.toml` and a trusted
project's `.codex/config.toml`. The policy therefore updates every existing
`$CODEX_HOME/*.config.toml` profile file and every existing `.codex/config.toml` under a
workspace root configured for this Remote agents Host (`allowedWorkspaceRoots`, falling back
to configured workspace paths). It never creates new project or profile files; the base
config is the only file created when absent. An explicit per-invocation `-c` command-line
override remains a transient user choice outside persistent configuration.

## Concurrent edits

Every write goes through a small PowerShell/.NET helper (embedded in the Host module, run
non-interactively) that opens the destination with `FileShare.None`, reads it, compares it
with the exact snapshot the Node writer read, and only then truncates and writes the new
text while the exclusive handle is still held. An external editor cannot open the file for
writing during that check-and-write section: its save fails with a sharing violation instead
of being overwritten by stale bytes. If the snapshot does not match, the helper closes the
handle and returns conflict without writing; Node re-reads, recomputes, and retries up to
three times, then skips with a log. Checks are synchronous and serialized in the Host event
loop.

Before truncation the helper copies the previous bytes to
`<path>.dsh-studio-backup`. A write failure attempts to restore the previous bytes in the
same handle and reports an error; the backup remains for manual recovery if the process is
terminated mid-write. The policy never claims atomic rename: while the helper runs, readers
are blocked by the exclusive handle, and a process crash may leave the backup plus a
partially written file for the next activation/manual recovery. Deterministic tests cover a
conflict injected after the Node check and before the helper commit, an unrelated edit made
under the held exclusive lock failing while the original bytes stay intact, three-attempt
exhaustion with the concurrent edit preserved, and a failed commit being logged without
stopping the Host.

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
