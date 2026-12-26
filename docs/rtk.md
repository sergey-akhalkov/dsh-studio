# RTK token workflow

`@dsh-studio/plugin-rtk` manages its own fresh [RTK](https://github.com/rtk-ai/rtk) CLI and compresses
shell output **after the command has run**. Commands are never rewritten: `pwsh` and `bash` execute
exactly what the model requested and what approval admitted. The plugin only replaces clean successful
stdout before it enters model context.

## Managed RTK runtime

On row activation and every six hours the plugin checks the latest stable `rtk-ai/rtk` release in the
background. A newer version is downloaded only when its exact asset and SHA-256 are listed in the
release's `checksums.txt`; the archive must contain the RTK executable, and the staged binary must
answer `rtk --version` with the release version. It is then published to an immutable version
directory and becomes the current runtime. A failure leaves the last good version in place.

The private cache is:

- Windows: `%LOCALAPPDATA%\dsh-studio\rtk`;
- Linux: `$XDG_CACHE_HOME/dsh-studio/rtk`, or `~/.cache/dsh-studio/rtk`;
- macOS: `~/Library/Caches/dsh-studio/rtk`.

No administrator rights, system `PATH` change, `winget`, Scoop, or install script is involved. A
system RTK already on `PATH` is left untouched and is not used by the managed compression path. On the
first run without a cached copy, shell calls stay native while installation runs; output compression
starts as soon as a ready binary exists. Only `win32/x64`, `darwin/x64|arm64`, and
`linux/x64|arm64` have mapped official assets; unsupported platforms get no automatic install.

The published checksum detects a corrupt or swapped download relative to the same release. It does
not authenticate the publisher: auto-update executes newly published GitHub code under the DSH user.
Set `autoInstall: false` to keep a pre-provisioned copy, or `executable` to pin a specific RTK binary.
`rtk init`, `rtk trust`, and edits to Claude/Codex configuration are never run.

## What gets compressed

A `tools/post-execute` listener acts only when all of these hold for a foreground `pwsh` or `bash`
call:

- the tool result is not an error and the command exited `0`, with no signal, timeout, abort, stop,
  or sandbox denial;
- stdout and stderr are untruncated, stderr is empty, and stdout is at least 512 bytes;
- the final model-facing content is one unchanged text block equal to stdout;
- the command does not already start with `rtk` and `RTK_DISABLED=1` is not set.

The plugin pipes stdout through `rtk pipe` in the managed runtime. A simple command whose leading
tokens identify a built-in filter selects it explicitly: `git status|diff|log`, `cargo test`,
`pytest`, `go test`, `vitest`, `tsc`, `prettier`, `mypy`, `ruff check`, `grep`/`rg`, `find`/`fd`,
`phpunit`, `pest`/`paratest`, and `ctest`, including the `pnpm`/`npm`/`npx` runner forms for
`vitest`, `tsc`, and `prettier`. Compound commands and unknown commands use `rtk pipe`'s
content-based auto-detection. The pipe call has a five-second timeout and a 4 MiB output bound.

The replacement is used only when it is **strictly smaller after adding a recovery marker**. Before
replacing, the original stdout is written to
`<cache>/outputs/rtk-output-<uuid>.txt` and the model gets:

```text
<compressed output>
[rtk compressed output; original: <path to original stdout>]
```

The model can read that file when the compact form lacks a needed detail. The newest 100 spill files
are kept; older ones are pruned best-effort. If the spill cannot be written, compression is skipped.

The following are deliberately left unchanged: non-zero exits, any stderr, truncated streams,
timeouts, aborts, sandbox denials, background-job handles (`run_in_background`), later `job_output`
reads, `terminal_*` sessions, and every non-shell tool. If RTK is missing, fails, times out, overflows,
returns empty/larger output, or the call is already aborted, the original text is returned. Once the
command has started, this hook never reruns it.

## Configuration

The defaults need no profile patch. To turn off only compression while keeping the managed runtime:

```yaml
- id: dsh-studio-rtk
  config:
    compressOutput: false
```

To turn off automatic installation and use only an already cached or explicit binary:

```yaml
- id: dsh-studio-rtk
  config:
    autoInstall: false
    executable: <absolute path to rtk>
```

A patch replaces the whole `config` object, so restate every option the row needs. The row accepts:

| Option           | Default       | Meaning                                                                                            |
| ---------------- | ------------- | -------------------------------------------------------------------------------------------------- |
| `compressOutput` | `true`        | Compress clean successful shell stdout after execution                                             |
| `autoInstall`    | `true`        | Download/refresh the latest stable RTK in the private cache                                        |
| `alwaysOn`       | `false`       | Opt into the legacy system-prompt rule that asks the model to prefix supported commands with `rtk` |
| `cacheDir`       | OS cache path | Override the private runtime/output directory                                                      |
| `executable`     | unset         | Use this RTK path instead of the managed copy and disable auto-install                             |

## Optional guidance

The `rtk` skill remains available on demand for recovery and safety notes, but costs nothing until
invoked. When compression is active, the model should run native commands: it no longer needs to
remember RTK syntax. `alwaysOn: true` restores the old prompt rule for users who also put RTK on
`PATH` and want explicit `rtk ...` invocations. That explicit path is separate from managed output
compression and is not required for it.

## Security and measurement

- The compression path uses only built-in pipe filters with no `rtk trust`; project-local TOML
  filters are not loaded. Telemetry is disabled for the plugin's pipe process.
- RTK only transforms stdout after execution; exit codes, stderr, approval, command logs, and
  process ownership are DSH-owned and unchanged.
- `rtk gain` measures explicit filtered commands; the managed `rtk pipe` call does not add savings to
  that dashboard. Use the DSH token meter or session logs to measure model-visible reduction.
- A pre-existing system `rtk` may answer `rtk --version` with an older release. Inspect
  `<cache>/versions` to see the managed copies the plugin will use.
