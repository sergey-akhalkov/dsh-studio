---
name: github-cli
description: >
  Use for GitHub work through the plugin's gh_status, gh_help, and gh_run tools: discover installed
  GitHub CLI commands, choose safe non-interactive invocations, review pull requests, inspect
  Actions, target repositories, authenticate through the owner's terminal, and recover uncertain writes.
---

# GitHub CLI

Use the plugin tools instead of guessing a `gh` binary or flags:

- `gh_status` checks runtime selection and sanitized authentication state. Call it first for login
  questions or when a runtime failure is unclear.
- `gh_help` reads help from the installed `gh` version without running the command. Use it before
  using flags you are unsure about.
- `gh_run` runs a non-interactive `gh` argv. It refuses credential disclosure, sign-in/account
  changes, interactive browser/editor flows, aliases, and extension execution.

Run the ordinary command directly; do not prefix it with `rtk`. `gh_run` accepts argv without the
program name. For example:

```json
{ "argv": ["pr", "view", "123", "--json", "title,state,reviews,statusCheckRollup"] }
```

If `gh_status` reports missing login, offer the owner the returned terminal command. Never ask for
a personal access token in chat, and never try to read `gh auth token`.

## Capability map

Discover exact subcommands and flags with `gh_help`; this map is the starting point, not a full
option reference.

| Area | Common work |
|---|---|
| Repositories | `repo list`, `repo view`, `repo clone`, `repo create`, `repo fork`, `repo edit`, `repo sync` |
| Issues | `issue list`, `issue view`, `issue create`, `issue comment`, `issue edit`, `issue close`, `label list` |
| Pull requests | `pr list`, `pr view`, `pr diff`, `pr checks`, `pr status`, `pr create`, `pr review`, `pr comment`, `pr merge` |
| Actions | `run list`, `run view`, `run rerun`, `run cancel`, `run watch`, `workflow list`, `workflow view`, `cache list` |
| Releases | `release list`, `release view`, `release create`, `release upload`, `release download` |
| Projects and search | `project list`, `project view`, `project item-list`, `search repos`, `search issues`, `search prs`, `search code` |
| Gists and organizations | `gist list`, `gist view`, `gist create`, `org list` |
| API | `api repos/{owner}/{repo}`, `api graphql -f query=...`, `--jq`, `--paginate` |
| Administration | `secret list`, `variable list`, `variable get`, `ssh-key list`, `gpg-key list`, `ruleset list` |

Repository administration that changes secrets or account authentication stays in the owner's
terminal. `secret set`, `auth` commands, aliases, and extension install/exec paths are not available
through `gh_run`.

## Workflow

1. Call `gh_status` when runtime or login state matters.
2. Call `gh_help` with a command path to check the installed syntax, for example
   `["pr", "create"]` or `["api"]`.
3. Call `gh_run` with an explicit, non-interactive argv. Pass `cwd` for a subdirectory only when
   needed; by default the tool uses the session workspace.
4. Read `exitCode`, `stdout`, `stderr`, truncation flags, and timeout/cancellation state. Exit codes
   are results, not tool failures.

Prefer explicit context over depending on the checkout:

- Pass `repo: "owner/name"` or `hostname` when the command must target another repository or host.
- Do not also pass `--repo`/`-R` or `--hostname` in argv when the same context option is supplied.
- Use `--json` for structured fields, then `--jq` or a small selection. Use `--paginate` only when
  the result truly needs every page; keep the returned page bounded.

## Pull request review

1. Read metadata, changed files, and checks with `pr view` and `pr diff`.
2. Read the actual diff before approving, requesting changes, or merging.
3. Post a review with an explicit event and body. Use `--comment` for a plain review, `--approve`
   only with owner authority, or `--request-changes` with actionable feedback.
4. Verify the resulting review with `pr view` or the API before reporting success.

## Actions diagnosis

1. Use `run list` to identify the run and `run view --log-failed` to read failures.
2. Check job and step names before rerunning.
3. Rerunning or cancelling changes remote state. Report the run URL and result after the call.

## Login and recovery

- Login is owner-operated. `gh_status` returns the selected executable path and an
  `auth login --hostname <host> --web --git-protocol https` command to run in the owner's terminal.
  Ask the owner to complete it, then call `gh_status` again. Do not create a second credential store.
- Plaintext credential storage is reported, never enabled automatically.
- A timeout or cancellation may happen after a mutation reached GitHub. Read remote state before
  retrying. A truncated JSON prefix is not valid JSON; request a smaller `--json`/`--jq` result or
  re-read the object instead of parsing the prefix.
