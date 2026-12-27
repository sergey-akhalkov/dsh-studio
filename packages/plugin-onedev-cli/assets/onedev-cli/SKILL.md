---
name: onedev-cli
description: >
  Use for OneDev work through the plugin's tod_status, tod_help, and tod_run tools: discover installed
  tod commands, choose safe non-interactive invocations, query and edit issues, pull requests and
  builds, run CI jobs, configure the tod config file through the owner's terminal, and recover
  uncertain writes.
---

# OneDev CLI

Use the plugin tools instead of guessing a `tod` binary or flags:

- `tod_status` checks runtime selection and sanitized tod configuration state. Call it first for
  authentication or configuration questions and when a runtime failure is unclear.
- `tod_help` reads help from the installed `tod` version without running the command. Use it before
  using subcommands or flags you are unsure about.
- `tod_run` runs a non-interactive `tod` argv. It refuses configuration and credential commands,
  all `tod download` commands, unknown commands, and flags before the subcommand
  path is complete.

Run the ordinary command directly; do not prefix it with `rtk`. `tod_run` accepts argv without the
program name. For example:

```json
{ "argv": ["issue", "get", "PROJ-123"] }
```

If `tod_status` reports missing or invalid configuration, ask the owner to open **Settings →
Plugins → OneDev CLI** and enter the server URL, write-only personal access token, and optional
trust-certs path there. The token is stored in the DSH credentials store; the server URL and
trust-certs path stay in profile settings. The returned `tod config set` terminal command remains
a fallback for the `~/.config/tod/config` file. Never ask for an access token in chat, never pass
a token to `tod_run`, and never try to read either credential file yourself.

## Capability map

Discover exact subcommands and flags with `tod_help`; this map is the starting point, not a full
option reference. OneDev entity references are `<project>#<number>` or `<PROJECTKEY>-<number>`
(for example `PROJ-123`); bare numbers need a current project.

| Area | Common work |
|---|---|
| Issues | `issue list`, `issue get`, `issue get-comments`, `issue create`, `issue edit`, `issue add-comment`, `issue change-state`, `issue create-branch`, `issue checkout` |
| Pull requests | `pr list`, `pr get`, `pr get-patch`, `pr get-comments`, `pr get-code-comments`, `pr create`, `pr edit`, `pr approve`, `pr request-changes`, `pr merge`, `pr discard`, `pr checkout` |
| Builds | `build list`, `build get`, `build get-log`, `build get-code-problems`, `build run`, `build cancel`, `build check-spec` |
| Projects and helpers | `project list`, `project get`, `project current`, `remote`, `get-login-name`, `get-valid-labels`, `get-commit-message-requirement` |
| Local branch stacks | `stack list`, `stack view`, `stack add`, `stack rebase`, `stack remove`, `stack trunk list` |
| Configuration | Owner-operated: `tod config set`; sanitized state in `tod_status` |

## Workflow

1. Call `tod_status` when runtime or configuration state matters.
2. Call `tod_help` with a command path to check the installed syntax, for example
   `["pr", "create"]` or `["issue", "list"]`.
3. Call `tod_run` with an explicit, non-interactive argv. Pass `cwd` for a subdirectory only when
   needed; by default the tool uses the session workspace.
4. Read `exitCode`, `stdout`, `stderr`, truncation flags, and timeout/cancellation state. Exit codes
   are results, not tool failures. OneDev API commands return raw JSON on stdout.

Targeting and content:

- Pass `--project <project>` or a qualified reference when the command runs outside a checkout or
  targets another project. `--project` cannot be combined with `build run --local`.
- Use `--description-file -`, `--file -`, or `--comment-file -` only when stdin content is actually
  provided; `tod_run` closes stdin, so pass inline Markdown, a workspace file path, or leave the
  field out. Inline `-` is literal text.
- Lists return up to `--count` results (25 by default, maximum 100) from `--offset`. A stderr hint
  shows the next offset; repeat the same query until a page is smaller than `--count`. Keep the
  returned page bounded.
- Use `tod issue get-query-description`, `tod pr get-query-description`, or
  `tod build get-query-description` to learn the query DSL before building filters.

## Pull request review

1. Read the PR metadata with `pr get`, then the patch with `pr get-patch` and the comments and code
   comments with `pr get-comments` and
   `pr get-code-comments`.
2. Read the actual diff before approving, requesting changes, or merging.
3. Run `tod_help ["pr", "approve"]`, `["pr", "request-changes"]`, or `["pr", "merge"]` first: the
   reviewed update number and any merge-plan token required by the installed version are positional
   arguments, and flags differ between tod versions.
4. Post the review with an explicit comment, use approval only with owner authority, and verify the
   resulting review with `pr get` before reporting success.

## Builds

1. Use `build list` to identify the build, then `build get` and `build get-log` to diagnose it.
   `build get-code-problems` and `build get-unit-test-report` read structured diagnostics or
   report data; `--artifact` prints the artifact bytes to stdout rather than writing a file.
2. `build run` streams the log for a branch, tag, or local changes; it requires exactly one of
   `--branch`, `--tag`, or `--local`. `build cancel` changes remote state; report the build
   reference and result after the call.

## Configuration, downloads, and recovery

- Configuration is owner-operated. The Settings → Plugins → OneDev CLI page saves the server URL
  and optional trust-certs file into volatile machine-local plugin settings, and the personal
  access token (write-only; leave the field blank to keep the current token) as the DSH credentials
  record `dsh-studio-onedev-cli/access-token`. Saved values apply to later `tod` calls without
  restarting. Unset fields fall back per field to `~/.config/tod/config`. The DSH local credentials
  provider stores its records in plaintext `~/.dsh/.credentials.yaml`; there is no encryption or
  shipped OS keychain. A legacy `accessToken` in the row config migrates into that record and is
  removed after the record is established. The plugin removes inherited `ONEDEV_*` variables and
  pins `XDG_CONFIG_HOME` to the owner's `~/.config`, so ambient overrides stay ignored. When
  `tod_status` reports `loginRequired`, ask the owner to configure the plugin settings (or run the
  returned `tod config set` command in their terminal for the fallback file), then call
  `tod_status` again. The DSH record token takes precedence over the file, so an invalid stored
  token must be replaced in the plugin settings. Do not create another credential store or write
  the credentials file yourself.
- `tod` stores the access token in its config file with mode 0600. `tod_run` blocks every `config`
  command; never try to read the token through the terminal or another tool.
- `tod download` sends the configured OneDev access token to the resource URL and follows
  redirects, so every `tod download` command is refused in `tod_run`; ask the owner to download
  resources in their terminal. All output is bounded and redacted; a truncated JSON prefix is not
  valid JSON, so request a smaller page or re-read the object instead of parsing the prefix.
- A timeout or cancellation may happen after a mutation reached OneDev. Read remote state before
  retrying. Local `stack` and `checkout` commands change the working tree; inspect status before
  retrying them.
